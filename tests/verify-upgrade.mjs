import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  COLLECTION_BUCKETS,
  IMAGES_SHEET_HEADERS,
  PROJECT_TOTAL_TARGET
} from '../js/constants.js';
import {
  allocateFromDeviceRange,
  mergeClientDecisions,
  mergeCoordinatorReturn,
  reserveSetIdRange
} from '../js/coordinator.js';
import { sha256Hex } from '../js/crypto-utils.js';
import { parseImageBinary, verifyHeicToJpgConversion } from '../js/exif-parser.js';
import {
  buildGovernedDeliveryPackage,
  buildManifestRows,
  buildVerifiedBatchBackupZip,
  parseAndVerifyBatchBackupZip
} from '../js/exporter.js';
import {
  computeSetFolderName,
  computeSetImageNames,
  getSecondReviewState,
  reopenReviewOnEdit,
  runDeliveryPreflight,
  validateSet
} from '../js/naming.js';
import { computeQuotaMetrics } from '../js/quotas.js';

function makeExifJpgBytes(tagByte = 0x11) {
  const parts = [];
  parts.push(Buffer.from([0xff, 0xd8]));

  const tiffBuf = Buffer.alloc(400);
  const w16 = (off, val) => tiffBuf.writeUInt16LE(val, off);
  const w32 = (off, val) => tiffBuf.writeUInt32LE(val, off);

  tiffBuf[0] = 0x49;
  tiffBuf[1] = 0x49;
  w16(2, 42);
  w32(4, 8);

  const ifd0Start = 8;
  w16(ifd0Start, 3);
  let dataCursor = ifd0Start + 2 + 3 * 12 + 4;

  const writeAscii = (off, tag, str) => {
    const b = Buffer.from(`${str}\0`, 'ascii');
    w16(off, tag);
    w16(off + 2, 2);
    w32(off + 4, b.length);
    w32(off + 8, dataCursor);
    b.copy(tiffBuf, dataCursor);
    dataCursor += b.length;
  };
  writeAscii(ifd0Start + 2, 0x010f, 'Apple');
  writeAscii(ifd0Start + 14, 0x0110, 'iPhone 15 Pro');

  const exifIfdOffset = 180;
  w16(ifd0Start + 26, 0x8769);
  w16(ifd0Start + 28, 4);
  w32(ifd0Start + 30, 1);
  w32(ifd0Start + 34, exifIfdOffset);
  w32(ifd0Start + 38, 0);

  w16(exifIfdOffset, 5);
  let exifDataCursor = exifIfdOffset + 2 + 5 * 12 + 4;
  const writeRat = (off, tag, [num, den]) => {
    w16(off, tag);
    w16(off + 2, 5);
    w32(off + 4, 1);
    w32(off + 8, exifDataCursor);
    w32(exifDataCursor, num);
    w32(exifDataCursor + 4, den);
    exifDataCursor += 8;
  };
  writeRat(exifIfdOffset + 2, 0x829a, [1, 120]);
  writeRat(exifIfdOffset + 14, 0x829d, [18, 10]);

  w16(exifIfdOffset + 26, 0x8827);
  w16(exifIfdOffset + 28, 3);
  w32(exifIfdOffset + 30, 1);
  w16(exifIfdOffset + 34, 100);

  const dt = Buffer.from('2026:12:08 10:15:00\0', 'ascii');
  w16(exifIfdOffset + 38, 0x9003);
  w16(exifIfdOffset + 40, 2);
  w32(exifIfdOffset + 42, dt.length);
  w32(exifIfdOffset + 46, exifDataCursor);
  dt.copy(tiffBuf, exifDataCursor);
  exifDataCursor += dt.length;

  writeRat(exifIfdOffset + 50, 0x920a, [68, 10]);
  w32(exifIfdOffset + 62, 0);

  const usedTiff = tiffBuf.subarray(0, exifDataCursor);
  const app1 = Buffer.alloc(4 + 6 + usedTiff.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(2 + 6 + usedTiff.length, 2);
  Buffer.from('Exif\0\0', 'ascii').copy(app1, 4);
  usedTiff.copy(app1, 10);
  parts.push(app1);

  parts.push(Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x0b, 0xd0, 0x0f, 0xc0, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]));
  parts.push(Buffer.from([0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00, tagByte, 0x22, 0x33, 0xff, 0xd9]));
  return new Uint8Array(Buffer.concat(parts));
}

function makeImg(id, setId, rawBytes, overrides = {}) {
  const exif = parseImageBinary(rawBytes, `${id}.jpg`);
  return {
    id,
    setId,
    originalFileName: `${id}.jpg`,
    byteLength: rawBytes.length,
    sha256: sha256Hex(rawBytes),
    sortOrder: 1,
    tf: 'F',
    imageType: 'Defocus',
    blurSeverity: 'Moderate',
    blurExtent: 'Global',
    zoomUsedAtCapture: false,
    qaStatus: 'Internally Approved',
    qcStatus: 'Pass',
    qaReviewerId: 'Reviewer-1',
    hasIdentifiablePeople: false,
    hasIdentifiablePets: false,
    revision: 1,
    exif,
    ...overrides
  };
}

console.log('--- Running ACES v2 Upgrade Scenario Suite ---');

// =========================================================================
// SCENARIO 1: Monthly Plan (28,000) & 8-Image Architecture Skyline Set
// =========================================================================
const planTotal = COLLECTION_BUCKETS.reduce((acc, b) => acc + b.targetImages, 0);
const planSetsTotal = COLLECTION_BUCKETS.reduce((acc, b) => acc + b.planningSets, 0);
assert.equal(planTotal, PROJECT_TOTAL_TARGET);
assert.equal(planSetsTotal, 3500);

const archSet = {
  setId: 'Set0001',
  collectionBucket: 'Architecture',
  subjectCategory: 'Distant', // Reviewer chose Distant for skyline
  lightingCategory: 'Daylight',
  deviceId: 'D01'
};
assert.equal(computeSetFolderName(archSet), 'Set0001_Distant_Daylight_D01');

const archImages = Array.from({ length: 8 }, (_, idx) => {
  const raw = makeExifJpgBytes(0x20 + idx);
  return makeImg(`arch_${idx}`, 'Set0001', raw, {
    sortOrder: idx + 1,
    tf: idx === 0 ? 'T' : 'F',
    imageType: idx === 0 ? 'Sharp' : 'Defocus',
    blurSeverity: idx === 0 ? 'Not Applicable' : 'Moderate',
    blurExtent: idx === 0 ? 'Not Applicable' : 'Global'
  });
});

const devices3 = [
  { deviceId: 'D01', manufacturer: 'Apple', model: 'iPhone 15 Pro' },
  { deviceId: 'D02', manufacturer: 'Samsung', model: 'Galaxy S24 Ultra' },
  { deviceId: 'D03', manufacturer: 'Google', model: 'Pixel 8 Pro' }
];

const s1Metrics = computeQuotaMetrics({
  sets: [archSet],
  images: archImages,
  devices: devices3,
  approvalBasis: 'internal_qa'
});
assert.equal(s1Metrics.bucketRows.find((b) => b.code === 'Architecture').count, 8);
assert.equal(s1Metrics.subjectRows.find((s) => s.code === 'Distant').count, 8);
assert.equal(s1Metrics.totalImages, 8); // Never added together (8, not 16!)
console.log('[PASS] Scenario 1: 28,000 plan + 8-image Architecture skyline -> Architecture +8, Distant +8, project +8, folder Distant.');

// =========================================================================
// SCENARIO 2: PeopleGroup under People Plan & Unresolved Architecture Held
// =========================================================================
const peopleSet = {
  setId: 'Set0002',
  collectionBucket: 'PeoplePlan',
  subjectCategory: 'PeopleGroup',
  lightingCategory: 'Indoor',
  deviceId: 'D01'
};
const rawGrp = makeExifJpgBytes(0x41);
const grpImg = makeImg('grp_1', 'Set0002', rawGrp, {
  tf: 'T',
  imageType: 'Sharp',
  blurSeverity: 'Not Applicable',
  blurExtent: 'Not Applicable',
  hasIdentifiablePeople: true,
  identifiablePeopleCount: 2
});
const rawUnres = makeExifJpgBytes(0x42);
const unresolvedArchSet = {
  setId: 'Set0003',
  collectionBucket: 'Architecture',
  subjectCategory: '', // Unresolved!
  lightingCategory: 'Daylight',
  deviceId: 'D01'
};
const unresImg = makeImg('unres_1', 'Set0003', rawUnres);

const s2Metrics = computeQuotaMetrics({
  sets: [peopleSet, unresolvedArchSet],
  images: [grpImg, unresImg],
  devices: devices3,
  approvalBasis: 'internal_qa'
});
assert.equal(s2Metrics.bucketRows.find((b) => b.code === 'PeoplePlan').count, 1);
assert.equal(s2Metrics.peopleSubcategories.groupCount, 1);
assert.equal(s2Metrics.subjectRows.find((s) => s.code === 'PeopleGroup').count, 1);

const s2Preflight = runDeliveryPreflight({
  sets: [unresolvedArchSet],
  imagesBySetId: new Map([['Set0003', [unresImg]]]),
  consents: [],
  devices: devices3,
  governance: { excelTemplateName: 'T', encryptionMethod: 'ZipCrypto (In-App)', transferChannel: 'SFTP', confirmed: true }
});
assert.equal(s2Preflight.readyForClientDelivery, false);
assert.ok(s2Preflight.blockers.some((b) => b.category === 'Subject Resolution' || b.category === 'Naming / Classification'));
const excludedRows = buildManifestRows({
  sets: [unresolvedArchSet],
  imagesBySetId: new Map([['Set0003', [unresImg]]]),
  devices: devices3,
  excludeNonDeliverable: true
});
assert.equal(excludedRows.length, 0);
console.log('[PASS] Scenario 2: PeopleGroup mapped under People plan; unresolved Architecture stayed out of delivery.');

// =========================================================================
// SCENARIO 3: Offline Collector Set ID Ranges, Idempotent Merge & Conflict Queue
// =========================================================================
const allocA = reserveSetIdRange({
  allocations: [],
  usedSetIds: [],
  retiredSetIds: [],
  collectorId: 'C-A',
  deviceId: 'D01',
  bucket: 'FoodDaily',
  startNumber: 10,
  endNumber: 11
});
const allocB = reserveSetIdRange({
  allocations: [allocA],
  usedSetIds: [],
  retiredSetIds: [],
  collectorId: 'C-B',
  deviceId: 'D02',
  bucket: 'Plants',
  startNumber: 20,
  endNumber: 21
});
assert.throws(() => reserveSetIdRange({
  allocations: [allocA, allocB],
  usedSetIds: [],
  retiredSetIds: [],
  collectorId: 'C-C',
  deviceId: 'D03',
  startNumber: 11,
  endNumber: 15
}));

const cA1 = allocateFromDeviceRange(allocA, [], []);
const cB1 = allocateFromDeviceRange(allocB, [], []);
assert.equal(cA1.setId, 'Set0010');
assert.equal(cB1.setId, 'Set0020');

// Exhaustion check
const cA2 = allocateFromDeviceRange({ ...allocA, nextNumber: cA1.nextNumber }, [cA1.setId], []);
assert.equal(cA2.setId, 'Set0011');
const cA3 = allocateFromDeviceRange({ ...allocA, nextNumber: cA2.nextNumber }, [cA1.setId, cA2.setId], []);
assert.equal(cA3.exhausted, true);

const retSetA = { setId: 'Set0010', collectionBucket: 'FoodDaily', subjectCategory: 'DailyObject', lightingCategory: 'Daylight', deviceId: 'D01', revision: 1 };
const retImgA = makeImg('ret_img_a', 'Set0010', makeExifJpgBytes(0x51), { revision: 1 });
const pkgA = {
  schemaVersion: 2,
  kind: 'ACES_Return_Package',
  batchId: 'B-A1',
  sets: [retSetA],
  images: [retImgA],
  consents: [],
  usedSetIds: ['Set0010'],
  retiredSetIds: []
};

const m1 = mergeCoordinatorReturn({ currentSets: [], currentImages: [], currentConsents: [], returnPkg: pkgA });
assert.equal(m1.summary.setsAdded, 1);
assert.equal(m1.summary.imagesAdded, 1);
assert.equal(m1.summary.conflictsCreated, 0);

// Repeat import adds zero!
const m2 = mergeCoordinatorReturn({
  currentSets: m1.sets,
  currentImages: m1.images,
  currentConsents: m1.consents,
  usedSetIds: m1.usedSetIds,
  retiredSetIds: m1.retiredSetIds,
  conflicts: m1.conflicts,
  returnPkg: pkgA
});
assert.equal(m2.summary.setsAdded, 0);
assert.equal(m2.summary.imagesAdded, 0);
assert.ok(m2.summary.skippedDuplicates >= 2);

// Deliberately conflicting revision -> held in conflict queue!
const conflictPkg = {
  ...pkgA,
  batchId: 'B-A-CONFLICT',
  images: [{ ...retImgA, imageType: 'CameraMotion', revision: 2, baseRevision: 0 }]
};
const m3 = mergeCoordinatorReturn({
  currentSets: m2.sets,
  currentImages: m2.images,
  currentConsents: m2.consents,
  usedSetIds: m2.usedSetIds,
  retiredSetIds: m2.retiredSetIds,
  conflicts: m2.conflicts,
  returnPkg: conflictPkg
});
assert.equal(m3.summary.conflictsCreated, 1);
assert.equal(m3.conflicts[0].status, 'Open');
console.log('[PASS] Scenario 3: Distinct non-overlapping Set ID ranges, idempotent repeat merge (0 added), and conflict queue.');

// =========================================================================
// SCENARIO 4: Clear Zoom vs Mild F/Defocus Second Review
// =========================================================================
const zoomSet = {
  setId: 'Set0030',
  collectionBucket: 'DistantViews',
  subjectCategory: 'Distant',
  lightingCategory: 'Daylight',
  deviceId: 'D01'
};
const clearZoomImg = makeImg('z_sharp', 'Set0030', makeExifJpgBytes(0x61), {
  tf: 'T',
  imageType: 'Sharp',
  zoomUsedAtCapture: true,
  blurSeverity: 'Not Applicable',
  blurExtent: 'Not Applicable'
});
const mildDefocusPending = makeImg('z_mild', 'Set0030', makeExifJpgBytes(0x62), {
  tf: 'F',
  imageType: 'Defocus',
  blurSeverity: 'Mild',
  blurExtent: 'Global',
  qaStatus: 'Internally Approved',
  qaReviewerId: 'Reviewer-1',
  secondReviewerId: '',
  secondReviewDecision: 'Pending'
});
assert.equal(getSecondReviewState(mildDefocusPending).resolved, false);

// Same reviewer blocked!
assert.equal(getSecondReviewState({ ...mildDefocusPending, secondReviewerId: 'Reviewer-1', secondReviewDecision: 'Agree - Approve' }).resolved, false);

// Distinct second reviewer resolves!
const mildDefocusApproved = {
  ...mildDefocusPending,
  secondReviewerId: 'Reviewer-2',
  secondReviewDecision: 'Agree - Approve'
};
assert.equal(getSecondReviewState(mildDefocusApproved).resolved, true);

// Label change reopens review!
const reopened = reopenReviewOnEdit(mildDefocusApproved, { ...mildDefocusApproved, imageType: 'CameraMotion' });
assert.equal(reopened.qaStatus, 'Awaiting QA');
assert.equal(reopened.secondReviewDecision, 'Pending');

const s4Metrics = computeQuotaMetrics({
  sets: [zoomSet],
  images: [clearZoomImg, mildDefocusApproved],
  devices: devices3,
  approvalBasis: 'internal_qa'
});
assert.equal(s4Metrics.blurRows.find((b) => b.code === 'Zoom').count, 0); // Clear zoom contributes 0 Zoom-blur examples!
assert.equal(s4Metrics.blurRows.find((b) => b.code === 'Defocus').count, 1);
assert.equal(s4Metrics.zoomUsedCount, 1);
console.log('[PASS] Scenario 4: Clear zoom = 0 Zoom-blur; Mild F/Defocus second review & reopen-on-edit verified.');

// =========================================================================
// SCENARIO 5: Identifiable Bystander in Vehicle Image & Consent Clearance
// =========================================================================
const vehSet = {
  setId: 'Set0040',
  collectionBucket: 'Vehicles',
  subjectCategory: 'Vehicle',
  lightingCategory: 'Daylight',
  deviceId: 'D02'
};
const vehImages = Array.from({ length: 5 }, (_, idx) => makeImg(`veh_${idx}`, 'Set0040', makeExifJpgBytes(0x70 + idx), {
  sortOrder: idx + 1,
  tf: idx === 0 ? 'T' : 'F',
  imageType: idx === 0 ? 'Sharp' : 'SubjectMotion',
  blurSeverity: idx === 0 ? 'Not Applicable' : 'Moderate',
  blurExtent: idx === 0 ? 'Not Applicable' : 'Local',
  hasIdentifiablePeople: idx === 1, // bystander in veh_1!
  identifiablePeopleCount: idx === 1 ? 1 : 0
}));

const govReady = {
  excelTemplateName: 'Delivery_Manifest_v1.xlsx',
  encryptionMethod: 'ZipCrypto (In-App)',
  transferChannel: 'SFTP',
  confirmed: true
};

const s5PreMissing = runDeliveryPreflight({
  sets: [vehSet],
  imagesBySetId: new Map([['Set0040', vehImages]]),
  consents: [],
  devices: devices3,
  governance: govReady
});
assert.equal(s5PreMissing.readyForClientDelivery, false);
assert.ok(s5PreMissing.blockers.some((b) => b.category === 'Consent Missing' && b.imageId === 'veh_1'));

const vehConsent = {
  id: 'con_veh',
  participantId: 'P-101',
  consentCategory: 'Person',
  signerRole: 'Subject (Self)',
  setId: 'Set0040',
  setIds: ['Set0040'],
  imageIds: ['veh_1'],
  clauses: { likeness: true, privacy: true, thirdParty: true, crossBorder: true },
  signedAt: '2026-12-08T12:00:00.000Z',
  pngBuffer: Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]).buffer
};

const s5PreResolved = runDeliveryPreflight({
  sets: [vehSet],
  imagesBySetId: new Map([['Set0040', vehImages]]),
  consents: [vehConsent],
  devices: devices3,
  governance: govReady
});
assert.equal(s5PreResolved.readyForClientDelivery, true);
assert.equal(computeSetFolderName(vehSet), 'Set0040_Vehicle_Daylight_D02');
console.log('[PASS] Scenario 5: Identifiable bystander in Vehicle flagged missing consent, cleared on link while keeping Vehicle.');

// =========================================================================
// SCENARIO 6: Replace Rejected Photo in 5-Image Set & Preserve Traceability
// =========================================================================
const plantSet = {
  setId: 'Set0050',
  collectionBucket: 'Plants',
  subjectCategory: 'Plant',
  lightingCategory: 'Daylight',
  deviceId: 'D03'
};
const plantRawBuffers = new Map();
const plantImgs = Array.from({ length: 5 }, (_, idx) => {
  const bytes = makeExifJpgBytes(0x80 + idx);
  const id = `pl_${idx}`;
  plantRawBuffers.set(id, bytes.buffer);
  return makeImg(id, 'Set0050', bytes, {
    sortOrder: idx + 1,
    tf: idx === 0 ? 'T' : 'F',
    imageType: idx === 0 ? 'Sharp' : 'Defocus',
    blurSeverity: idx === 0 ? 'Not Applicable' : 'Moderate',
    blurExtent: idx === 0 ? 'Not Applicable' : 'Global'
  });
});

// Reject pl_4 -> only 4 eligible remain -> Set loses readiness!
plantImgs[4] = { ...plantImgs[4], qaStatus: 'Needs Reshoot', qcStatus: 'Needs Re-shoot', reshootReason: 'Too dark' };
const valAfterReject = validateSet(plantSet, plantImgs, []);
assert.equal(valAfterReject.ready, false);
assert.equal(valAfterReject.summaryCounts.eligibleCount, 4);

// Replace pl_4 keeping rejected original traceable
const replBytes = makeExifJpgBytes(0x89);
plantRawBuffers.set('pl_4_repl', replBytes.buffer);
plantImgs[4] = { ...plantImgs[4], supersededByImageId: 'pl_4_repl' };
plantImgs.push(makeImg('pl_4_repl', 'Set0050', replBytes, {
  sortOrder: 6,
  tf: 'F',
  imageType: 'Defocus',
  blurSeverity: 'Moderate',
  blurExtent: 'Global',
  replacesImageId: 'pl_4'
}));

const valAfterReplace = validateSet(plantSet, plantImgs, []);
assert.equal(valAfterReplace.ready, true);
assert.equal(valAfterReplace.summaryCounts.eligibleCount, 5);
assert.equal(valAfterReplace.summaryCounts.supersededCount, 1);

const activeNames = computeSetImageNames(plantSet, plantImgs).filter((n) => !n.superseded);
assert.equal(activeNames.length, 5);
assert.deepEqual(activeNames.map((n) => n.fileName), [
  'T01_Sharp.jpg',
  'F01_Defocus.jpg',
  'F02_Defocus.jpg',
  'F03_Defocus.jpg',
  'F04_Defocus.jpg'
]);
console.log('[PASS] Scenario 6: 5-image Set loses readiness on rejection (4 eligible), recovers on replacement with rejected original traceable.');

// =========================================================================
// SCENARIO 7: Merge Client Results (98 Accepted, 2 Rejected, 10 Pending)
// =========================================================================
const clientImgs = Array.from({ length: 110 }, (_, idx) => makeImg(`cimg_${idx}`, 'Set0060', makeExifJpgBytes((idx % 200) + 1), {
  clientStatus: 'Delivered - Pending'
}));
const fakeRev = {
  revisionId: 'REV_0001',
  mode: 'client_delivery',
  files: clientImgs.map((im) => ({ imageId: im.id, sha256: im.sha256, relativePath: `Set0060_Plant_Daylight_D01/${im.id}.jpg` }))
};
const clientDecisions = [
  ...clientImgs.slice(0, 98).map((im) => ({ revisionId: 'REV_0001', imageId: im.id, decision: 'Accepted' })),
  ...clientImgs.slice(98, 100).map((im) => ({ revisionId: 'REV_0001', imageId: im.id, decision: 'Rejected', reason: 'Clipping' }))
];

const cMerged = mergeClientDecisions({
  images: clientImgs,
  deliveryRevisions: [fakeRev],
  decisions: clientDecisions
});
assert.equal(cMerged.summary.accepted, 98);
assert.equal(cMerged.summary.rejected, 2);
assert.equal(cMerged.summary.pending, 10);
assert.equal(cMerged.summary.acceptancePct, 98);

const s7Metrics = computeQuotaMetrics({
  sets: [{ setId: 'Set0060', collectionBucket: 'Plants', subjectCategory: 'Plant', lightingCategory: 'Daylight', deviceId: 'D01' }],
  images: cMerged.images,
  devices: devices3,
  deliveryRevisions: [fakeRev],
  approvalBasis: 'client_accepted'
});
assert.equal(s7Metrics.totalImages, 98);
assert.equal(s7Metrics.pipeline.clientAcceptancePct, 98);
assert.equal(s7Metrics.pipeline.clientPending, 10);

// Also verify "Awaiting client decisions" state (acceptancePct === null when 0 adjudicated)
const zeroDecMetrics = computeQuotaMetrics({
  sets: [plantSet],
  images: plantImgs,
  devices: devices3,
  approvalBasis: 'client_accepted'
});
assert.equal(zeroDecMetrics.pipeline.clientAcceptancePct, null);
console.log('[PASS] Scenario 7: 98 accepted / 2 rejected / 10 pending -> 98/100 = 98%, client progress +98.');

// =========================================================================
// SCENARIO 8: Verified Batch Backup, Restore, Governed Delivery & Re-Export Idempotency
// =========================================================================
const backupPkg = buildVerifiedBatchBackupZip({
  meta: { nextSetNumber: 51, usedSetIds: ['Set0050'], retiredSetIds: [] },
  campaign: { totalTarget: 28000 },
  governance: govReady,
  devices: devices3,
  allocations: [allocA],
  sets: [plantSet],
  images: plantImgs,
  consents: [vehConsent],
  deliveryRevisions: [],
  conflicts: [],
  rawBuffersByImageId: plantRawBuffers,
  heicOriginalsByImageId: new Map()
});

const restored = parseAndVerifyBatchBackupZip(backupPkg.zipBytes);
assert.equal(restored.verifiedCount, 7); // 5 active + 1 superseded original + 1 consent PNG = 7!
assert.equal(restored.manifest.sets.length, 1);
assert.equal(restored.rawBuffersByImageId.get('pl_0').byteLength, plantRawBuffers.get('pl_0').byteLength);

// Verify staging package is NEVER marked clientReady!
const stagingRes = buildGovernedDeliveryPackage({
  sets: restored.manifest.sets,
  imagesBySetId: new Map([['Set0050', restored.manifest.images]]),
  rawBuffersByImageId: restored.rawBuffersByImageId,
  heicOriginalsByImageId: restored.heicOriginalsByImageId,
  consents: restored.consents,
  devices: restored.manifest.devices,
  governance: { ...govReady, encryptionMethod: 'AES-256 (Desktop 7-Zip / WinZip Staging)' },
  deliveryMode: 'staging_unencrypted',
  existingRevisions: []
});
assert.equal(stagingRes.revisionRecord.clientReady, false);

// Verified client delivery (ZipCrypto)
const clientRes1 = buildGovernedDeliveryPackage({
  sets: restored.manifest.sets,
  imagesBySetId: new Map([['Set0050', restored.manifest.images]]),
  rawBuffersByImageId: restored.rawBuffersByImageId,
  heicOriginalsByImageId: restored.heicOriginalsByImageId,
  consents: restored.consents,
  devices: restored.manifest.devices,
  governance: govReady,
  deliveryMode: 'client_delivery',
  existingRevisions: [],
  password: 'AcesClient2026!'
});
assert.equal(clientRes1.revisionRecord.clientReady, true);
assert.equal(clientRes1.revisionRecord.verifiedEncrypted, true);
assert.equal(clientRes1.revisionRecord.jpegCount, 5);
assert.equal(clientRes1.revisionRecord.newlyDeliveredCount, 5);

// Re-export same Set -> unique delivered count increases by ZERO!
const clientRes2 = buildGovernedDeliveryPackage({
  sets: restored.manifest.sets,
  imagesBySetId: new Map([['Set0050', restored.manifest.images]]),
  rawBuffersByImageId: restored.rawBuffersByImageId,
  heicOriginalsByImageId: restored.heicOriginalsByImageId,
  consents: restored.consents,
  devices: restored.manifest.devices,
  governance: govReady,
  deliveryMode: 'client_delivery',
  existingRevisions: [clientRes1.revisionRecord],
  password: 'AcesClient2026!'
});
assert.equal(clientRes2.revisionRecord.newlyDeliveredCount, 0);

// Verify ZIP paths match XLSX rows 1:1 in Python zipfile + xml.etree.ElementTree
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aces-v2-verify-'));
try {
  const zipPath = path.join(tmpDir, clientRes1.fileName);
  fs.writeFileSync(zipPath, clientRes1.zipBytes);
  execFileSync('unzip', ['-t', '-P', 'AcesClient2026!', zipPath], { stdio: 'pipe' });

  const pyScript = `
import io, sys, zipfile, xml.etree.ElementTree as ET
zip_path, pw = sys.argv[1:3]
with zipfile.ZipFile(zip_path, 'r') as zf:
    zf.setpassword(pw.encode('utf-8'))
    names = set(zf.namelist())
    xlsx_bytes = zf.read('Delivery_Manifest.xlsx')
with zipfile.ZipFile(io.BytesIO(xlsx_bytes), 'r') as xz:
    root = ET.fromstring(xz.read('xl/worksheets/sheet1.xml'))
    ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    rows = root.findall('.//s:sheetData/s:row', ns)
    rel_paths = []
    for r in rows[1:]:
        cells = r.findall('s:c', ns)
        t = cells[1].find('s:is/s:t', ns)
        rel_paths.append(t.text)
    assert len(rel_paths) == 5, f"Expected 5 deliverable rows, got {len(rel_paths)}"
    for p in rel_paths:
        assert p in names, f"Manifest path {p} missing from ZIP!"
print('[PASS] 1:1 XLSX-to-ZIP path reconciliation verified.')
`;
  const pyOut = execFileSync('python3', ['-c', pyScript, zipPath, 'AcesClient2026!'], { encoding: 'utf8' });
  process.stdout.write(pyOut);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// Also verify renamed HEIC masquerading as .jpg is rejected by verifyHeicToJpgConversion
const fakeHeicAsJpg = Buffer.alloc(24);
fakeHeicAsJpg.writeUInt32BE(20, 0);
fakeHeicAsJpg.write('ftypheic', 4, 'ascii');
const parsedFake = parseImageBinary(fakeHeicAsJpg, 'renamed_trick.jpg');
const heicCheck = verifyHeicToJpgConversion(null, parsedFake, 'renamed_trick.jpg');
assert.equal(heicCheck.verified, false);
assert.equal(heicCheck.status, 'InvalidFormat');

console.log('[PASS] Scenario 8: Backup/restore hash check, governed delivery, re-export idempotency, and renamed-HEIC rejection verified.');
console.log('--- ALL 8 AUTOMATED UPGRADE SCENARIOS PASSED ---');
