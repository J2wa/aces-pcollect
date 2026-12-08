import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEVICE_REGISTER_HEADERS,
  IMAGES_SHEET_HEADERS
} from '../js/constants.js';
import { sha256Hex } from '../js/crypto-utils.js';
import { parseImageBinary } from '../js/exif-parser.js';
import { buildDeliveryPackageZip } from '../js/exporter.js';
import {
  allocateNextSetId,
  computeSetFolderName,
  computeSetImageNames,
  validateSet
} from '../js/naming.js';
import { computeBlurTargets, computeQuotaMetrics } from '../js/quotas.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function nodeSha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

// Helper: builds a genuine JPEG with SOF0, optional XMP APP1, and a valid TIFF/Exif APP1 block
function buildSyntheticExifJpeg({
  littleEndian = true,
  includeXmpBeforeExif = false,
  make = 'Apple',
  model = 'iPhone 15 Pro',
  fNumber = [178, 100],
  exposureTime = [1, 125],
  iso = 160,
  focalLength = [676, 100],
  dateTimeOriginal = '2026:05:14 16:42:10',
  width = 4032,
  height = 3024,
  stripped = false
} = {}) {
  const parts = [];
  // SOI
  parts.push(Buffer.from([0xff, 0xd8]));

  if (!stripped) {
    if (includeXmpBeforeExif) {
      const xmpPayload = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'ascii');
      const xmpSeg = Buffer.alloc(4 + xmpPayload.length);
      xmpSeg[0] = 0xff;
      xmpSeg[1] = 0xe1;
      xmpSeg.writeUInt16BE(2 + xmpPayload.length, 2);
      xmpPayload.copy(xmpSeg, 4);
      parts.push(xmpSeg);
    }

    // Build TIFF block
    const tiffBuf = Buffer.alloc(1024);
    const w16 = (off, val) => (littleEndian ? tiffBuf.writeUInt16LE(val, off) : tiffBuf.writeUInt16BE(val, off));
    const w32 = (off, val) => (littleEndian ? tiffBuf.writeUInt32LE(val, off) : tiffBuf.writeUInt32BE(val, off));

    // TIFF Header
    tiffBuf[0] = littleEndian ? 0x49 : 0x4d;
    tiffBuf[1] = littleEndian ? 0x49 : 0x4d;
    w16(2, 42);
    w32(4, 8); // IFD0 at offset 8

    // IFD0: 3 entries (Make, Model, ExifIFDPointer)
    const ifd0Start = 8;
    w16(ifd0Start, 3);
    let dataCursor = ifd0Start + 2 + 3 * 12 + 4;

    const writeAsciiEntry = (entryOffset, tag, str) => {
      const strBytes = Buffer.from(`${str}\0`, 'ascii');
      w16(entryOffset, tag);
      w16(entryOffset + 2, 2); // ASCII
      w32(entryOffset + 4, strBytes.length);
      if (strBytes.length <= 4) {
        strBytes.copy(tiffBuf, entryOffset + 8);
      } else {
        w32(entryOffset + 8, dataCursor);
        strBytes.copy(tiffBuf, dataCursor);
        dataCursor += strBytes.length;
      }
    };

    writeAsciiEntry(ifd0Start + 2, 0x010f, make);
    writeAsciiEntry(ifd0Start + 14, 0x0110, model);

    const exifIfdOffset = 220;
    w16(ifd0Start + 26, 0x8769);
    w16(ifd0Start + 28, 4); // LONG
    w32(ifd0Start + 30, 1);
    w32(ifd0Start + 34, exifIfdOffset);
    w32(ifd0Start + 38, 0); // next IFD = 0

    // ExifIFD: 5 entries
    w16(exifIfdOffset, 5);
    let exifDataCursor = exifIfdOffset + 2 + 5 * 12 + 4;

    const writeRationalEntry = (entryOffset, tag, [num, den]) => {
      w16(entryOffset, tag);
      w16(entryOffset + 2, 5); // RATIONAL
      w32(entryOffset + 4, 1);
      w32(entryOffset + 8, exifDataCursor);
      w32(exifDataCursor, num);
      w32(exifDataCursor + 4, den);
      exifDataCursor += 8;
    };

    writeRationalEntry(exifIfdOffset + 2, 0x829a, exposureTime);
    writeRationalEntry(exifIfdOffset + 14, 0x829d, fNumber);

    // ISOSpeedRatings (SHORT inline)
    w16(exifIfdOffset + 26, 0x8827);
    w16(exifIfdOffset + 28, 3); // SHORT
    w32(exifIfdOffset + 30, 1);
    w16(exifIfdOffset + 34, iso);

    // DateTimeOriginal (ASCII)
    const dtBytes = Buffer.from(`${dateTimeOriginal}\0`, 'ascii');
    w16(exifIfdOffset + 38, 0x9003);
    w16(exifIfdOffset + 40, 2);
    w32(exifIfdOffset + 42, dtBytes.length);
    w32(exifIfdOffset + 46, exifDataCursor);
    dtBytes.copy(tiffBuf, exifDataCursor);
    exifDataCursor += dtBytes.length;

    writeRationalEntry(exifIfdOffset + 50, 0x920a, focalLength);
    w32(exifIfdOffset + 62, 0);

    const usedTiff = tiffBuf.subarray(0, exifDataCursor);
    const app1 = Buffer.alloc(4 + 6 + usedTiff.length);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1.writeUInt16BE(2 + 6 + usedTiff.length, 2);
    Buffer.from('Exif\0\0', 'ascii').copy(app1, 4);
    usedTiff.copy(app1, 10);
    parts.push(app1);
  }

  // SOF0 segment (width x height)
  const sof0 = Buffer.from([
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01
  ]);
  parts.push(sof0);

  // SOS + deterministic scan payload + EOI
  const sosAndPayload = Buffer.from([
    0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00,
    0xaa, 0xbb, 0xcc, 0xdd, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0,
    0xff, 0xd9
  ]);
  parts.push(sosAndPayload);

  return new Uint8Array(Buffer.concat(parts));
}

function buildSyntheticHeic(brand = 'heic') {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(24, 0);
  buf.write('ftyp', 4, 'ascii');
  buf.write(brand, 8, 'ascii');
  buf.writeUInt32BE(0, 12);
  buf.write('mif1', 16, 'ascii');
  buf.write('heic', 20, 'ascii');
  return new Uint8Array(buf);
}

console.log('--- Running Blur Dataset Companion Automated Verification ---');

// =========================================================================
// CHECK 2: EXIF Parsing Accuracy & HEIC Detection
// =========================================================================
const jpgLE = buildSyntheticExifJpeg({
  littleEndian: true,
  includeXmpBeforeExif: true,
  make: 'Apple',
  model: 'iPhone 15 Pro',
  fNumber: [178, 100],
  exposureTime: [1, 125],
  iso: 160,
  focalLength: [676, 100],
  dateTimeOriginal: '2026:05:14 16:42:10'
});

const parsedLE = parseImageBinary(jpgLE, 'IMG_0001.JPG');
assert.equal(parsedLE.format, 'JPEG');
assert.equal(parsedLE.status, 'OK');
assert.equal(parsedLE.make, 'Apple');
assert.equal(parsedLE.model, 'iPhone 15 Pro');
assert.equal(parsedLE.aperture, 'f/1.78');
assert.equal(parsedLE.exposureTime, '1/125s');
assert.equal(parsedLE.iso, '160');
assert.equal(parsedLE.focalLength, '6.76 mm');
assert.equal(parsedLE.captureTime, '2026-05-14 16:42:10');
assert.equal(parsedLE.width, 4032);
assert.equal(parsedLE.height, 3024);

const jpgMM = buildSyntheticExifJpeg({
  littleEndian: false,
  make: 'Samsung',
  model: 'Galaxy S24 Ultra',
  fNumber: [220, 100],
  exposureTime: [1, 2],
  iso: 800,
  focalLength: [240, 10],
  dateTimeOriginal: '2026:05:15 21:03:04'
});

const parsedMM = parseImageBinary(jpgMM, '20260515_210304.jpg');
assert.equal(parsedMM.format, 'JPEG');
assert.equal(parsedMM.status, 'OK');
assert.equal(parsedMM.endianness, 'MM');
assert.equal(parsedMM.make, 'Samsung');
assert.equal(parsedMM.model, 'Galaxy S24 Ultra');
assert.equal(parsedMM.aperture, 'f/2.2');
assert.equal(parsedMM.exposureTime, '1/2s');
assert.equal(parsedMM.iso, '800');
assert.equal(parsedMM.focalLength, '24 mm');
assert.equal(parsedMM.captureTime, '2026-05-15 21:03:04');

const jpgStripped = buildSyntheticExifJpeg({ stripped: true });
const parsedStripped = parseImageBinary(jpgStripped, 'WhatsApp_Stripped.jpg');
assert.equal(parsedStripped.format, 'JPEG');
assert.equal(parsedStripped.status, 'Missing');
assert.equal(parsedStripped.make, null);
assert.equal(parsedStripped.model, null);
assert.equal(parsedStripped.aperture, null);
assert.equal(parsedStripped.exposureTime, null);
assert.equal(parsedStripped.iso, null);
assert.equal(parsedStripped.focalLength, null);
assert.equal(parsedStripped.captureTime, null);

const heicBytes = buildSyntheticHeic('heic');
const parsedHeic = parseImageBinary(heicBytes, 'IMG_0999.HEIC');
assert.equal(parsedHeic.format, 'HEIC');
assert.equal(parsedHeic.status, 'HEIC');

console.log('[PASS] Check 2: EXIF parsing (II & MM + XMP skip), stripped-EXIF Missing detection, and HEIC magic bytes.');

// =========================================================================
// CHECK 3: Naming Engine, Re-Sequencing, Set ID Non-Reuse & Quotas
// =========================================================================
// Deleted Set ID non-reuse
const alloc1 = allocateNextSetId(1, ['Set0001', 'Set0002']);
assert.equal(alloc1.setId, 'Set0003');
assert.equal(alloc1.nextSetNumber, 4);

const testSet = {
  setId: 'Set0001',
  subjectCategory: 'People',
  lightingCategory: 'Indoor',
  deviceId: 'D01'
};
assert.equal(computeSetFolderName(testSet), 'Set0001_People_Indoor_D01');

const sampleImages = [
  {
    id: 'img1',
    setId: 'Set0001',
    originalFileName: 'IMG_1.JPG',
    sortOrder: 1,
    tf: 'T',
    imageType: 'Sharp',
    bokehStrength: 'Strong', // Must be strictly OMITTED for non-Bokeh!
    bokehSource: 'Optical',
    overrideSubject: 'People', // Same as Set -> must NOT append!
    overrideLighting: null,
    overrideDeviceId: null,
    borderline: false,
    qcStatus: 'Pass',
    qcNotes: '',
    exif: parsedLE
  },
  {
    id: 'img2',
    setId: 'Set0001',
    originalFileName: 'IMG_2.JPG',
    sortOrder: 2,
    tf: 'T',
    imageType: 'Bokeh',
    bokehStrength: 'Weak',
    bokehSource: 'Optical',
    overrideSubject: null,
    overrideLighting: null,
    overrideDeviceId: null,
    borderline: false,
    qcStatus: 'Double-Reviewed',
    qcNotes: 'Natural shallow DoF',
    exif: parsedLE
  },
  {
    id: 'img3',
    setId: 'Set0001',
    originalFileName: 'IMG_3.JPG',
    sortOrder: 3,
    tf: 'F',
    imageType: 'Defocus',
    bokehStrength: null,
    bokehSource: null,
    overrideSubject: null,
    overrideLighting: null,
    overrideDeviceId: null,
    borderline: false,
    qcStatus: 'Pass',
    qcNotes: '',
    exif: parsedLE
  },
  {
    id: 'img4',
    setId: 'Set0001',
    originalFileName: 'IMG_4.JPG',
    sortOrder: 4,
    tf: 'F',
    imageType: 'CameraMotion',
    bokehStrength: null,
    bokehSource: null,
    overrideSubject: null,
    overrideLighting: 'LowLight', // Differs from Set Indoor -> must append _LowLight!
    overrideDeviceId: 'D02',       // Differs from Set D01 -> must append _D02!
    borderline: true,
    qcStatus: 'Double-Reviewed',
    qcNotes: 'Mild handshake',
    exif: parsedMM
  },
  {
    id: 'img5',
    setId: 'Set0001',
    originalFileName: 'IMG_5.JPG',
    sortOrder: 5,
    tf: 'T',
    imageType: 'Zoom', // Zoom allowed on T!
    bokehStrength: null,
    bokehSource: null,
    overrideSubject: null,
    overrideLighting: null,
    overrideDeviceId: null,
    borderline: false,
    qcStatus: 'Pass',
    qcNotes: '',
    exif: parsedStripped
  }
];

const named1 = computeSetImageNames(testSet, sampleImages);
assert.deepEqual(
  named1.map((n) => n.fileName),
  [
    'T01_Sharp.jpg',
    'T02_Bokeh_Weak.jpg',
    'F01_Defocus.jpg',
    'F02_CameraMotion_LowLight_D02.jpg',
    'T03_Zoom.jpg'
  ]
);

// Verify re-sequencing after removing img2 (T02)
const afterRemove = computeSetImageNames(testSet, sampleImages.filter((i) => i.id !== 'img2'));
assert.deepEqual(
  afterRemove.map((n) => n.fileName),
  [
    'T01_Sharp.jpg',
    'F01_Defocus.jpg',
    'F02_CameraMotion_LowLight_D02.jpg',
    'T02_Zoom.jpg'
  ]
);

// Validate Bokeh missing strength error
const badBokeh = validateSet(testSet, [
  ...sampleImages,
  { id: 'img6', setId: 'Set0001', originalFileName: 'b.jpg', sortOrder: 6, tf: 'T', imageType: 'Bokeh', bokehStrength: null, bokehSource: null, exif: parsedLE }
], []);
assert.equal(badBokeh.ready, false);
assert.equal(badBokeh.checks.find((c) => c.id === 'classificationValid').pass, false);
assert.equal(badBokeh.checks.find((c) => c.id === 'consentCheck').pass, false);

// Check dynamic Zoom 10%-15% quota rebalancing always sums to 100%
for (const z of [10, 11, 12.5, 13.5, 15]) {
  const targets = computeBlurTargets(z);
  const sum = targets.reduce((acc, t) => acc + t.targetPct, 0);
  assert.ok(Math.abs(sum - 100) < 0.05, `Zoom ${z}% sum was ${sum}`);
}
const qMetrics = computeQuotaMetrics({
  sets: [testSet],
  images: sampleImages,
  devices: [
    { deviceId: 'D01', manufacturer: 'Apple', model: 'iPhone 15 Pro' },
    { deviceId: 'D02', manufacturer: 'Samsung', model: 'Galaxy S24 Ultra' },
    { deviceId: 'D03', manufacturer: 'Google', model: 'Pixel 8 Pro' }
  ],
  zoomPct: 12.5,
  mode: 'batch'
});
assert.equal(qMetrics.deviceDiversity.compliant, true);
assert.equal(qMetrics.tCount, 3);
assert.equal(qMetrics.fCount, 2);

console.log('[PASS] Check 3: Naming engine, T/F separate sequencing, Bokeh & override rules, Set ID non-reuse, and 10-15% quota rebalance.');

// =========================================================================
// CHECK 1 & CHECK 4: Bit-for-Bit JPEG Preservation + Valid ZIP & XLSX
// =========================================================================
// Verify pure-JS SHA-256 matches Node crypto SHA-256
assert.equal(sha256Hex(jpgLE), nodeSha256(jpgLE));
assert.equal(sha256Hex(jpgMM), nodeSha256(jpgMM));

const devices = [
  { deviceId: 'D01', manufacturer: 'Apple', model: 'iPhone 15 Pro' },
  { deviceId: 'D02', manufacturer: 'Samsung', model: 'Galaxy S24 Ultra' }
];
const rawMap = new Map([
  ['img1', jpgLE.buffer],
  ['img2', jpgLE.buffer],
  ['img3', jpgLE.buffer],
  ['img4', jpgMM.buffer],
  ['img5', jpgStripped.buffer]
]);
const heicOriginalsMap = new Map([
  ['img5', { fileName: 'IMG_0999.HEIC', buffer: heicBytes.buffer }]
]);
const consentsMap = new Map([
  [
    'Set0001',
    [
      {
        id: 'con_1',
        setId: 'Set0001',
        folderName: 'Set0001_People_Indoor_D01',
        signerName: 'A.K.',
        signerRole: 'Subject (Self)',
        subjectCategory: 'People',
        clauses: { likeness: true, privacy: true, thirdParty: true, crossBorder: true },
        signedAt: '2026-05-14T16:45:00.000Z',
        pngBuffer: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).buffer
      }
    ]
  ]
]);

// Case A: Unencrypted package (without HEIC -> verify no Originals_HEIC folder!)
const pkgPlainNoHeic = buildDeliveryPackageZip({
  sets: [testSet],
  imagesBySetId: new Map([['Set0001', sampleImages]]),
  rawBuffersByImageId: rawMap,
  heicOriginalsByImageId: new Map(),
  consentsBySetId: consentsMap,
  devices,
  password: ''
});

// Case B: Encrypted package (with preserved HEIC original!)
const zipPw = 'BlurTest2026!';
const pkgEncryptedWithHeic = buildDeliveryPackageZip({
  sets: [testSet],
  imagesBySetId: new Map([['Set0001', sampleImages]]),
  rawBuffersByImageId: rawMap,
  heicOriginalsByImageId: heicOriginalsMap,
  consentsBySetId: consentsMap,
  devices,
  password: zipPw
});

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blur-verify-'));
try {
  const plainZipPath = path.join(tmpDir, 'plain.zip');
  const encZipPath = path.join(tmpDir, 'encrypted.zip');
  fs.writeFileSync(plainZipPath, pkgPlainNoHeic.toUint8Array());
  fs.writeFileSync(encZipPath, pkgEncryptedWithHeic.toUint8Array());

  // System unzip integrity tests (both plain and ZipCrypto encrypted)
  execFileSync('unzip', ['-t', plainZipPath], { stdio: 'pipe' });
  execFileSync('unzip', ['-t', '-P', zipPw, encZipPath], { stdio: 'pipe' });

  // Extract encrypted ZIP using system unzip -P to verify real ZipCrypto decryption + bit-exact hashes
  const outEncDir = path.join(tmpDir, 'out_enc');
  fs.mkdirSync(outEncDir);
  execFileSync('unzip', ['-q', '-P', zipPw, encZipPath, '-d', outEncDir], { stdio: 'pipe' });

  const extracted1 = fs.readFileSync(path.join(outEncDir, 'Set0001_People_Indoor_D01', 'T01_Sharp.jpg'));
  const extracted4 = fs.readFileSync(path.join(outEncDir, 'Set0001_People_Indoor_D01', 'F02_CameraMotion_LowLight_D02.jpg'));
  const extracted5 = fs.readFileSync(path.join(outEncDir, 'Set0001_People_Indoor_D01', 'T03_Zoom.jpg'));
  const extractedHeic = fs.readFileSync(path.join(outEncDir, 'Originals_HEIC', 'Set0001_People_Indoor_D01', 'IMG_0999.HEIC'));

  assert.equal(extracted1.length, jpgLE.length);
  assert.equal(nodeSha256(extracted1), nodeSha256(jpgLE));
  assert.equal(extracted4.length, jpgMM.length);
  assert.equal(nodeSha256(extracted4), nodeSha256(jpgMM));
  assert.equal(extracted5.length, jpgStripped.length);
  assert.equal(nodeSha256(extracted5), nodeSha256(jpgStripped));
  assert.equal(nodeSha256(extractedHeic), nodeSha256(heicBytes));

  // Python verification of ZIP compression method (Store = 0), absence of Originals_HEIC in plainZip,
  // and full XML + worksheet validation of Delivery_Manifest.xlsx
  const pyScript = `
import hashlib, sys, zipfile, xml.etree.ElementTree as ET

plain_zip_path, enc_zip_path, pw, expected_img_headers, expected_dev_headers = sys.argv[1:6]
import json
exp_img_h = json.loads(expected_img_headers)
exp_dev_h = json.loads(expected_dev_headers)

with zipfile.ZipFile(plain_zip_path, 'r') as zp:
    names = zp.namelist()
    assert not any(n.startswith('Originals_HEIC/') for n in names), f"Unexpected Originals_HEIC in {names}"
    for info in zp.infolist():
        assert info.compress_type == 0, f"Expected Store mode 0 for {info.filename}, got {info.compress_type}"
    manifest_bytes = zp.read('Delivery_Manifest.xlsx')

with zipfile.ZipFile(enc_zip_path, 'r') as ze:
    ze.setpassword(pw.encode('utf-8'))
    assert 'Originals_HEIC/Set0001_People_Indoor_D01/IMG_0999.HEIC' in ze.namelist()
    assert 'Consent/Set0001_Consent.png' in ze.namelist()
    assert 'Consent/Set0001_Consent.json' in ze.namelist()

import io
with zipfile.ZipFile(io.BytesIO(manifest_bytes), 'r') as xz:
    for part in xz.namelist():
        data = xz.read(part)
        if part.endswith('.xml') or part.endswith('.rels'):
            ET.fromstring(data)

    wb = ET.fromstring(xz.read('xl/workbook.xml'))
    ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    sheet_names = [el.attrib['name'] for el in wb.findall('.//s:sheet', ns)]
    assert sheet_names == ['Images', 'Device_Register'], f"Unexpected sheet names: {sheet_names}"

    def read_rows(sheet_path):
        root = ET.fromstring(xz.read(sheet_path))
        rows = []
        for row_el in root.findall('.//s:sheetData/s:row', ns):
            vals = []
            for c in row_el.findall('s:c', ns):
                t_el = c.find('s:is/s:t', ns)
                vals.append(t_el.text if (t_el is not None and t_el.text is not None) else '')
            rows.append(vals)
        return rows

    img_rows = read_rows('xl/worksheets/sheet1.xml')
    assert img_rows[0] == exp_img_h, f"Headers mismatch: {img_rows[0]}"
    assert len(img_rows) == 6, f"Expected 1 header + 5 image rows, got {len(img_rows)}"
    # Row 5 (img5, stripped EXIF) must have Device Model fallback from Device_Register ('iPhone 15 Pro') and 'Missing' for exposure fields
    r5 = dict(zip(exp_img_h, img_rows[5]))
    assert r5['File Name'] == 'T03_Zoom.jpg'
    assert r5['Device Model'] == 'iPhone 15 Pro', f"Got {r5['Device Model']}"
    assert r5['Aperture'] == 'Missing'
    assert r5['Exposure Time'] == 'Missing'
    assert r5['ISO'] == 'Missing'
    assert r5['Focal Length'] == 'Missing'
    assert r5['Capture Time'] == 'Missing'
    assert r5['EXIF Status'] == 'Missing'

    # Row 1 (img1, Sharp) must have empty Bokeh Strength/Source
    r1 = dict(zip(exp_img_h, img_rows[1]))
    assert r1['File Name'] == 'T01_Sharp.jpg'
    assert r1['Bokeh Strength'] == ''
    assert r1['Bokeh Source'] == ''

    # Row 2 (img2, Bokeh) must have Weak + Optical
    r2 = dict(zip(exp_img_h, img_rows[2]))
    assert r2['File Name'] == 'T02_Bokeh_Weak.jpg'
    assert r2['Bokeh Strength'] == 'Weak'
    assert r2['Bokeh Source'] == 'Optical'

    # Row 4 (img4, overridden LowLight + D02)
    r4 = dict(zip(exp_img_h, img_rows[4]))
    assert r4['File Name'] == 'F02_CameraMotion_LowLight_D02.jpg'
    assert r4['Lighting Category'] == 'LowLight'
    assert r4['Device ID'] == 'D02'
    assert r4['Device Model'] == 'Galaxy S24 Ultra'
    assert r4['Borderline Review'] == 'Yes'

    dev_rows = read_rows('xl/worksheets/sheet2.xml')
    assert dev_rows[0] == exp_dev_h
    assert dev_rows[1] == ['D01', 'Apple', 'iPhone 15 Pro']
    assert dev_rows[2] == ['D02', 'Samsung', 'Galaxy S24 Ultra']

print('[PASS] Python zipfile + OOXML XML verification succeeded.')
`;

  const pyOut = execFileSync(
    'python3',
    [
      '-c',
      pyScript,
      plainZipPath,
      encZipPath,
      zipPw,
      JSON.stringify(IMAGES_SHEET_HEADERS),
      JSON.stringify(DEVICE_REGISTER_HEADERS)
    ],
    { encoding: 'utf8' }
  );
  process.stdout.write(pyOut);
  console.log('[PASS] Check 1 & 4: Bit-for-bit JPEG preservation (Store + ZipCrypto) & valid 2-sheet OOXML .xlsx verified.');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('--- ALL AUTOMATED CHECKS PASSED ---');
