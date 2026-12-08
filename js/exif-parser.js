// Pure-JS binary image format & EXIF parser.
// Read-only over ArrayBuffer / Uint8Array bytes; never mutates input or fabricates missing EXIF tags.

const HEIC_BRANDS = new Set([
  'heic', 'heix', 'hevc', 'hevx',
  'heim', 'heis', 'hevm', 'hevs',
  'mif1', 'msf1'
]);

const TYPE_SIZES = {
  1: 1,  // BYTE
  2: 1,  // ASCII
  3: 2,  // SHORT
  4: 4,  // LONG
  5: 8,  // RATIONAL
  7: 1,  // UNDEFINED
  9: 4,  // SLONG
  10: 8  // SRATIONAL
};

function asciiAt(bytes, start, len) {
  const end = Math.min(bytes.length, start + len);
  let out = '';
  for (let i = start; i < end; i++) {
    const ch = bytes[i];
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out.trim();
}

export function detectImageFormat(buffer, fileName = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const lowerName = (fileName || '').toLowerCase();

  // JPEG magic bytes: FF D8
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'JPEG';
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'JPEG';
  }

  // ISO BMFF / HEIC / HEIF: bytes 4..7 == 'ftyp'
  if (bytes.length >= 12 &&
      bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxSize = Math.min(bytes.length, dv.getUint32(0, false));
    const majorBrand = asciiAt(bytes, 8, 4).toLowerCase();
    if (HEIC_BRANDS.has(majorBrand)) {
      return 'HEIC';
    }
    for (let pos = 16; pos + 4 <= boxSize; pos += 4) {
      const compatBrand = asciiAt(bytes, pos, 4).toLowerCase();
      if (HEIC_BRANDS.has(compatBrand)) {
        return 'HEIC';
      }
    }
  }

  // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'PNG';
  }

  // WebP: RIFF....WEBP
  if (bytes.length >= 12 &&
      asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP') {
    return 'WebP';
  }

  if (lowerName.endsWith('.heic') || lowerName.endsWith('.heif')) {
    return 'HEIC';
  }

  return 'Unknown';
}

function readTagValue(dv, bytes, tiffStart, entryOffset, le) {
  if (entryOffset + 12 > bytes.length) return null;
  const type = dv.getUint16(entryOffset + 2, le);
  const count = dv.getUint32(entryOffset + 4, le);
  const typeSize = TYPE_SIZES[type];
  if (!typeSize || count === 0 || count > 65536) return null;

  const totalBytes = typeSize * count;
  let valueOffset;
  if (totalBytes <= 4) {
    valueOffset = entryOffset + 8;
  } else {
    const rel = dv.getUint32(entryOffset + 8, le);
    valueOffset = tiffStart + rel;
  }

  if (valueOffset < tiffStart || valueOffset + totalBytes > bytes.length) {
    return null;
  }

  if (type === 2) {
    let s = '';
    for (let i = 0; i < count; i++) {
      const c = bytes[valueOffset + i];
      if (c === 0) break;
      if (c >= 32 && c <= 126) s += String.fromCharCode(c);
    }
    const trimmed = s.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (type === 3) {
    if (count === 1) return dv.getUint16(valueOffset, le);
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push(dv.getUint16(valueOffset + i * 2, le));
    }
    return arr;
  }

  if (type === 4) {
    if (count === 1) return dv.getUint32(valueOffset, le);
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push(dv.getUint32(valueOffset + i * 4, le));
    }
    return arr;
  }

  if (type === 9) {
    if (count === 1) return dv.getInt32(valueOffset, le);
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push(dv.getInt32(valueOffset + i * 4, le));
    }
    return arr;
  }

  if (type === 5) {
    const readRat = (off) => {
      const num = dv.getUint32(off, le);
      const den = dv.getUint32(off + 4, le);
      return { num, den, value: den !== 0 ? num / den : null };
    };
    if (count === 1) return readRat(valueOffset);
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push(readRat(valueOffset + i * 8));
    }
    return arr;
  }

  if (type === 10) {
    const readSRat = (off) => {
      const num = dv.getInt32(off, le);
      const den = dv.getInt32(off + 4, le);
      return { num, den, value: den !== 0 ? num / den : null };
    };
    if (count === 1) return readSRat(valueOffset);
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push(readSRat(valueOffset + i * 8));
    }
    return arr;
  }

  return null;
}

function readIfd(dv, bytes, tiffStart, ifdRelOffset, le) {
  const tags = new Map();
  if (ifdRelOffset <= 0) return tags;
  const ifdOffset = tiffStart + ifdRelOffset;
  if (ifdOffset + 2 > bytes.length) return tags;

  const entryCount = dv.getUint16(ifdOffset, le);
  if (entryCount > 512) return tags;

  for (let i = 0; i < entryCount; i++) {
    const entryOffset = ifdOffset + 2 + i * 12;
    if (entryOffset + 12 > bytes.length) break;
    const tagId = dv.getUint16(entryOffset, le);
    const val = readTagValue(dv, bytes, tiffStart, entryOffset, le);
    if (val !== null && !tags.has(tagId)) {
      tags.set(tagId, val);
    }
  }
  return tags;
}

function formatFNumber(rat) {
  if (!rat || rat.value === null || !Number.isFinite(rat.value) || rat.value <= 0) return null;
  const rounded = Number(rat.value.toFixed(2));
  return `f/${rounded}`;
}

function formatExposureTime(rat) {
  if (!rat || rat.value === null || !Number.isFinite(rat.value) || rat.value <= 0) return null;
  const sec = rat.value;
  if (sec < 1) {
    const inv = 1 / sec;
    const roundedInv = Math.round(inv);
    if (Math.abs(inv - roundedInv) / inv < 0.03 && roundedInv >= 2) {
      return `1/${roundedInv}s`;
    }
    return `${Number(sec.toFixed(3))}s`;
  }
  if (Number.isInteger(sec)) {
    return `${sec}s`;
  }
  return `${Number(sec.toFixed(2))}s`;
}

function formatFocalLength(rat) {
  if (!rat || rat.value === null || !Number.isFinite(rat.value) || rat.value <= 0) return null;
  const rounded = Number(rat.value.toFixed(2));
  return `${rounded} mm`;
}

function formatIso(val) {
  if (val === null || val === undefined) return null;
  const raw = Array.isArray(val) ? val[0] : val;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return String(Math.round(raw));
}

function formatExifDateTime(str) {
  if (!str || typeof str !== 'string') return null;
  const cleaned = str.trim();
  if (!cleaned || cleaned.startsWith('0000:00:00')) return null;
  const m = cleaned.match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}:\d{2}:\d{2})$/);
  if (m) {
    return `${m[1]}-${m[2]}-${m[3]} ${m[4]}`;
  }
  return cleaned;
}

function parseTiffBlock(dv, bytes, tiffStart) {
  if (tiffStart + 8 > bytes.length) return null;
  const b0 = bytes[tiffStart];
  const b1 = bytes[tiffStart + 1];
  let le;
  if (b0 === 0x49 && b1 === 0x49) {
    le = true;
  } else if (b0 === 0x4d && b1 === 0x4d) {
    le = false;
  } else {
    return null;
  }

  const magic = dv.getUint16(tiffStart + 2, le);
  if (magic !== 42) return null;

  const ifd0Offset = dv.getUint32(tiffStart + 4, le);
  const ifd0 = readIfd(dv, bytes, tiffStart, ifd0Offset, le);

  const exifIfdOffset = ifd0.get(0x8769);
  const exifIfd = typeof exifIfdOffset === 'number'
    ? readIfd(dv, bytes, tiffStart, exifIfdOffset, le)
    : new Map();

  const make = typeof ifd0.get(0x010f) === 'string' ? ifd0.get(0x010f) : null;
  const model = typeof ifd0.get(0x0110) === 'string' ? ifd0.get(0x0110) : null;
  const orientation = typeof ifd0.get(0x0112) === 'number' ? ifd0.get(0x0112) : null;

  const apertureRat = exifIfd.get(0x829d);
  const exposureRat = exifIfd.get(0x829a);
  const isoRaw = exifIfd.get(0x8827) ?? exifIfd.get(0x8833) ?? exifIfd.get(0x8832);
  const focalRat = exifIfd.get(0x920a);
  const focal35Raw = exifIfd.get(0xa405);
  const dtOriginalRaw = exifIfd.get(0x9003) ?? exifIfd.get(0x9004);
  const lensModel = typeof exifIfd.get(0xa434) === 'string' ? exifIfd.get(0xa434) : null;

  return {
    endianness: le ? 'II' : 'MM',
    make,
    model,
    aperture: formatFNumber(apertureRat),
    apertureValue: apertureRat?.value ?? null,
    exposureTime: formatExposureTime(exposureRat),
    exposureSeconds: exposureRat?.value ?? null,
    iso: formatIso(isoRaw),
    focalLength: formatFocalLength(focalRat),
    focalLengthMm: focalRat?.value ?? null,
    focalLength35mm: typeof focal35Raw === 'number' ? `${focal35Raw} mm` : null,
    captureTime: formatExifDateTime(dtOriginalRaw),
    lensModel,
    orientation
  };
}

export function parseImageBinary(arrayBuffer, fileName = '') {
  const bytes = arrayBuffer instanceof Uint8Array
    ? arrayBuffer
    : new Uint8Array(arrayBuffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = detectImageFormat(bytes, fileName);

  const presentFields = [];
  const baseResult = {
    format,
    fileSizeBytes: bytes.length,
    width: null,
    height: null,
    hasExifApp1: false,
    make: null,
    model: null,
    aperture: null,
    apertureValue: null,
    exposureTime: null,
    exposureSeconds: null,
    iso: null,
    focalLength: null,
    focalLengthMm: null,
    focalLength35mm: null,
    captureTime: null,
    lensModel: null,
    orientation: null,
    status: 'Missing',
    presentFields,
    missingFields: [],
    warningReason: null
  };

  if (format === 'HEIC') {
    baseResult.status = 'HEIC';
    baseResult.warningReason = 'HEIC/HEIF detected by magic bytes/extension. A renamed HEIC cannot fill a JPG slot; convert outside the app preserving EXIF and retain both files.';
    return baseResult;
  }

  if (format !== 'JPEG') {
    baseResult.status = 'Unsupported';
    baseResult.warningReason = `File format is ${format}; client delivery requires genuine camera .JPG.`;
    return baseResult;
  }

  let pos = 2;
  let parsedTiff = null;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos++;
      continue;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) {
      pos++;
    }
    if (pos >= bytes.length) break;

    const marker = bytes[pos];
    pos++;

    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (pos + 2 > bytes.length) break;
    const segLen = dv.getUint16(pos, false);
    if (segLen < 2) break;

    const payloadStart = pos + 2;
    const payloadEnd = Math.min(bytes.length, pos + segLen);

    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && payloadStart + 5 <= payloadEnd) {
      baseResult.height = dv.getUint16(payloadStart + 1, false);
      baseResult.width = dv.getUint16(payloadStart + 3, false);
    }

    if (marker === 0xe1 && !parsedTiff && payloadStart + 6 <= payloadEnd) {
      if (bytes[payloadStart] === 0x45 &&
          bytes[payloadStart + 1] === 0x78 &&
          bytes[payloadStart + 2] === 0x69 &&
          bytes[payloadStart + 3] === 0x66 &&
          bytes[payloadStart + 4] === 0x00 &&
          bytes[payloadStart + 5] === 0x00) {
        baseResult.hasExifApp1 = true;
        parsedTiff = parseTiffBlock(dv, bytes, payloadStart + 6);
      }
    }

    pos += segLen;
  }

  if (parsedTiff) {
    Object.assign(baseResult, parsedTiff);
  }

  const coreFields = [
    ['Make/Model', Boolean(baseResult.make || baseResult.model)],
    ['Aperture', Boolean(baseResult.aperture)],
    ['Exposure Time', Boolean(baseResult.exposureTime)],
    ['ISO', Boolean(baseResult.iso)],
    ['Focal Length', Boolean(baseResult.focalLength)],
    ['Capture Time', Boolean(baseResult.captureTime)]
  ];

  baseResult.presentFields = coreFields.filter(([, ok]) => ok).map(([name]) => name);
  baseResult.missingFields = coreFields.filter(([, ok]) => !ok).map(([name]) => name);

  const presentCoreCount = baseResult.presentFields.length;
  if (!baseResult.hasExifApp1 || presentCoreCount === 0) {
    baseResult.status = 'Missing';
    baseResult.warningReason = 'No genuine EXIF camera metadata found (possible screenshot, chat-compressed copy, or stripped export).';
  } else if ((baseResult.make || baseResult.model) && presentCoreCount >= 5) {
    baseResult.status = 'OK';
    baseResult.warningReason = baseResult.missingFields.length > 0
      ? `Minor EXIF gap: missing ${baseResult.missingFields.join(', ')}.`
      : null;
  } else {
    baseResult.status = 'Partial';
    baseResult.warningReason = `Incomplete EXIF metadata (missing: ${baseResult.missingFields.join(', ')}).`;
  }

  return baseResult;
}

// Verifies an externally converted JPG against a pre-conversion HEIC record.
// Rejects renamed HEIC masquerading as JPG and validates capture EXIF fields.
export function verifyHeicToJpgConversion(heicExif, jpgExif, jpgFileName = '') {
  if (!jpgExif || jpgExif.format !== 'JPEG') {
    return {
      verified: false,
      status: 'InvalidFormat',
      mismatches: ['Format is not genuine JPEG'],
      missingFields: [],
      note: `${jpgFileName || 'Supplied file'} has magic format ${jpgExif?.format || 'Unknown'}; a renamed HEIC cannot fill a JPG slot.`
    };
  }

  const mismatches = [];
  if (heicExif) {
    const compareKeys = [
      ['make', 'Make'],
      ['model', 'Model'],
      ['aperture', 'Aperture'],
      ['exposureTime', 'Exposure Time'],
      ['iso', 'ISO'],
      ['focalLength', 'Focal Length'],
      ['captureTime', 'Capture Time']
    ];
    for (const [key, label] of compareKeys) {
      if (heicExif[key] && jpgExif[key] && heicExif[key] !== jpgExif[key]) {
        mismatches.push(`${label}: HEIC=${heicExif[key]} vs JPG=${jpgExif[key]}`);
      }
    }
  }

  const missingFields = jpgExif.missingFields || [];
  if (mismatches.length > 0) {
    return {
      verified: false,
      status: 'Mismatch',
      mismatches,
      missingFields,
      note: `EXIF mismatch between original HEIC and converted JPG (${mismatches.join('; ')}).`
    };
  }

  if (jpgExif.status !== 'OK') {
    return {
      verified: false,
      status: jpgExif.status,
      mismatches: [],
      missingFields,
      note: `Converted JPG is missing EXIF fields (${missingFields.join(', ')}). Re-export preserving original EXIF.`
    };
  }

  return {
    verified: true,
    status: 'Verified',
    mismatches: [],
    missingFields,
    note: 'Genuine JPEG verified with intact capture EXIF and original HEIC preserved.'
  };
}
