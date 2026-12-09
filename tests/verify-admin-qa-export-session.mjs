import assert from 'node:assert/strict';
import { buildDeliveryPackageZip } from '../js/exporter.js';
import {
  computeAdminSetQaSummary,
  inspectSessionForClose,
  planBatchSetApproval
} from '../js/role-workflow.js';
import { readStoreZipEntries } from '../js/zip-writer.js';

function makeImg({
  id = 'img_1',
  setId = 'Set0001',
  name = 'IMG_001.JPG',
  tf = 'T',
  imageType = 'Sharp',
  qaStatus = 'Awaiting QA',
  qcStatus = 'Pending',
  aiAnalysis = null,
  superseded = false,
  shaSeed = 'a'
} = {}) {
  return {
    id,
    setId,
    originalFileName: name,
    byteLength: 4096,
    sha256: shaSeed.repeat(64).slice(0, 64),
    sortOrder: 1,
    importedAt: '2026-12-09T08:00:00.000Z',
    tf,
    imageType,
    bokehStrength: null,
    bokehSource: null,
    blurSeverity: imageType === 'Sharp' ? 'Not Applicable' : 'Moderate',
    blurExtent: imageType === 'Sharp' ? 'Not Applicable' : 'Global',
    zoomUsedAtCapture: imageType === 'Zoom',
    qaStatus,
    qcStatus,
    aiAnalysis,
    superseded,
    revision: 1,
    exif: {
      format: 'JPEG',
      status: 'OK',
      make: 'Apple',
      model: 'iPhone 15 Pro',
      aperture: 'f/1.8',
      exposureTime: '1/120 s',
      iso: '100',
      focalLength: '26.0 mm',
      width: 4032,
      height: 3024
    }
  };
}

function runTests() {
  console.log('--- Running Admin QA, Quick Export & Empty Session Close Verification ---');

  const baseSet = {
    setId: 'Set0001',
    collectionBucket: 'FoodDaily',
    subjectCategory: 'DailyObject',
    lightingCategory: 'Daylight',
    deviceId: 'D01',
    submissionStatus: 'Submitted for QA'
  };

  // -------------------------------------------------------------------------
  // Test 1: computeAdminSetQaSummary across all 5 workflow stages
  // -------------------------------------------------------------------------
  const emptySum = computeAdminSetQaSummary(baseSet, [], []);
  assert.equal(emptySum.stage, 'empty');
  assert.equal(emptySum.stageLabel, 'Awaiting Photos');
  assert.equal(emptySum.totalPhotos, 0);
  assert.equal(emptySum.exportableCount, 0);

  const img1 = makeImg({ id: 'img_1', tf: 'T', imageType: 'Sharp', shaSeed: '1' });
  const img2 = makeImg({ id: 'img_2', tf: 'F', imageType: 'Defocus', shaSeed: '2' });
  const img3 = makeImg({ id: 'img_3', tf: 'F', imageType: 'CameraMotion', shaSeed: '3' });
  const img4 = makeImg({ id: 'img_4', tf: 'F', imageType: 'SubjectMotion', shaSeed: '4' });
  const img5Flagged = makeImg({
    id: 'img_5',
    tf: 'F',
    imageType: 'Zoom',
    shaSeed: '5',
    aiAnalysis: {
      model: 'gemini-3.5-flash-lite',
      needsManualReview: true,
      fitsSetSubject: true,
      confidence: 0.62,
      rationale: 'Verify zoom vs camera motion'
    }
  });

  // 1b. With 1 flagged photo + 4 clean pending photos
  const flaggedSum = computeAdminSetQaSummary(baseSet, [img1, img2, img3, img4, img5Flagged], []);
  assert.equal(flaggedSum.stage, 'flags');
  assert.equal(flaggedSum.stageLabel, 'Needs Flag Review');
  assert.equal(flaggedSum.unresolvedFlaggedCount, 1);
  assert.equal(flaggedSum.cleanPendingCount, 4);
  assert.equal(flaggedSum.readyForSetApproval, false);
  assert.equal(flaggedSum.allFlagsHandled, false);

  // 1c. After Admin approves the flagged photo -> 4 clean pending remain -> Ready to Approve Set
  const img5Approved = { ...img5Flagged, qaStatus: 'Internally Approved', qcStatus: 'Pass' };
  const readyApproveSum = computeAdminSetQaSummary(baseSet, [img1, img2, img3, img4, img5Approved], []);
  assert.equal(readyApproveSum.unresolvedFlaggedCount, 0);
  assert.equal(readyApproveSum.allFlagsHandled, true);
  assert.equal(readyApproveSum.readyForSetApproval, true);
  assert.equal(readyApproveSum.setApproved, false);
  assert.equal(readyApproveSum.approvedCount, 1);
  assert.equal(readyApproveSum.pendingCount, 4);
  assert.equal(readyApproveSum.stage, 'ready-approve');
  assert.equal(readyApproveSum.stageLabel, 'Ready to Approve Set');

  // 1d. After approving all 5 photos -> Approved & Ready to Export
  const allApprovedImgs = [img1, img2, img3, img4, img5Approved].map((im) => ({
    ...im,
    qaStatus: 'Internally Approved',
    qcStatus: 'Pass'
  }));
  const approvedSum = computeAdminSetQaSummary(baseSet, allApprovedImgs, []);
  assert.equal(approvedSum.setApproved, true);
  assert.equal(approvedSum.approvedCount, 5);
  assert.equal(approvedSum.pendingCount, 0);
  assert.equal(approvedSum.exportableCount, 5);
  assert.equal(approvedSum.stage, 'approved');
  assert.equal(approvedSum.stageLabel, 'Approved & Ready to Export');

  // 1e. Set with 1 Needs Reshoot photo
  const img5Reshoot = {
    ...img5Flagged,
    qaStatus: 'Needs Reshoot',
    qcStatus: 'Needs Re-shoot',
    reshootReason: 'Please reshoot with radial zoom'
  };
  const reshootSum = computeAdminSetQaSummary(baseSet, [img1, img2, img3, img4, img5Reshoot], []);
  assert.equal(reshootSum.stage, 'reshoot');
  assert.equal(reshootSum.stageLabel, 'Reshoot Requested');
  assert.equal(reshootSum.reshootCount, 1);
  assert.equal(reshootSum.setApproved, false);

  console.log('[PASS] Test 1: computeAdminSetQaSummary stages (empty -> flags -> ready-approve -> approved -> reshoot) verified.');

  // -------------------------------------------------------------------------
  // Test 2: inspectSessionForClose across empty and mixed sessions
  // -------------------------------------------------------------------------
  const emptySessionNoSets = inspectSessionForClose({ id: 's1', setIds: [] }, [], []);
  assert.equal(emptySessionNoSets.canDiscardWithoutSaving, true);
  assert.equal(emptySessionNoSets.hasUploadedImages, false);
  assert.deepEqual(emptySessionNoSets.emptySetIds, []);

  const emptySessionOneSet = inspectSessionForClose(
    { id: 's2', setIds: ['Set0001'] },
    [baseSet],
    []
  );
  assert.equal(emptySessionOneSet.canDiscardWithoutSaving, true);
  assert.equal(emptySessionOneSet.hasUploadedImages, false);
  assert.equal(emptySessionOneSet.hasEmptySetsToTrim, true);
  assert.deepEqual(emptySessionOneSet.emptySetIds, ['Set0001']);

  const setTwo = { ...baseSet, setId: 'Set0002' };
  const mixedSession = inspectSessionForClose(
    { id: 's3', setIds: ['Set0001', 'Set0002'] },
    [baseSet, setTwo],
    [img1, img2]
  );
  assert.equal(mixedSession.canDiscardWithoutSaving, false);
  assert.equal(mixedSession.hasUploadedImages, true);
  assert.equal(mixedSession.hasEmptySetsToTrim, true);
  assert.deepEqual(mixedSession.emptySetIds, ['Set0002']);

  console.log('[PASS] Test 2: inspectSessionForClose empty and mixed session detection verified.');

  // -------------------------------------------------------------------------
  // Test 3: buildDeliveryPackageZip bit-for-bit raw JPEG + Delivery_Manifest.xlsx
  // -------------------------------------------------------------------------
  const rawJpgBytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x03,
    0x01, 0x02, 0xff, 0xd9
  ]);
  const imagesBySetId = new Map([['Set0001', [allApprovedImgs[0]]]]);
  const rawMap = new Map([[allApprovedImgs[0].id, rawJpgBytes]]);
  const pkg = buildDeliveryPackageZip({
    sets: [baseSet],
    imagesBySetId,
    rawBuffersByImageId: rawMap,
    consentsBySetId: new Map(),
    devices: [{ deviceId: 'D01', manufacturer: 'Apple', model: 'iPhone 15 Pro' }]
  });

  const zipBytes = pkg.toUint8Array();
  const entries = readStoreZipEntries(zipBytes);
  const manifestEntry = entries.find((e) => e.name === 'Delivery_Manifest.xlsx');
  assert.ok(manifestEntry, 'Expected Delivery_Manifest.xlsx in quick export ZIP');
  assert.ok(manifestEntry.data && manifestEntry.data.length > 100);

  const jpgEntry = entries.find((e) => e.name.toLowerCase().endsWith('.jpg'));
  assert.ok(jpgEntry, 'Expected .jpg photo inside quick export ZIP');
  assert.equal(jpgEntry.name, 'Set0001_DailyObject_Daylight_D01/T01_Sharp.jpg');
  assert.deepEqual(Array.from(jpgEntry.data), Array.from(rawJpgBytes), 'Raw JPEG bytes preserved bit-for-bit');

  console.log('[PASS] Test 3: buildDeliveryPackageZip quick export preserves bit-for-bit raw JPEG & Delivery_Manifest.xlsx.');

  // -------------------------------------------------------------------------
  // Test 4: planBatchSetApproval across multiple Sets with flags & reshoot
  // -------------------------------------------------------------------------
  const batchSet1 = { ...baseSet, setId: 'Set0001' };
  const batchSet2 = { ...baseSet, setId: 'Set0002' };
  const batchImages = [
    makeImg({ id: 'b1_approved', setId: 'Set0001', shaSeed: 'a', imageType: 'Sharp', tf: 'T', qaStatus: 'Internally Approved', qcStatus: 'Pass' }),
    makeImg({ id: 'b1_clean', setId: 'Set0001', shaSeed: 'b', imageType: 'Defocus', tf: 'F', qaStatus: 'Awaiting QA', qcStatus: 'Pending' }),
    makeImg({
      id: 'b1_flagged',
      setId: 'Set0001',
      shaSeed: 'c',
      imageType: 'CameraMotion',
      tf: 'F',
      qaStatus: 'Awaiting QA',
      qcStatus: 'Pending',
      aiAnalysis: { needsManualReview: true, fitsSetSubject: true, confidence: 0.61 }
    }),
    makeImg({ id: 'b1_reshoot', setId: 'Set0001', shaSeed: 'd', imageType: 'SubjectMotion', tf: 'F', qaStatus: 'Needs Reshoot', qcStatus: 'Needs Re-shoot' }),
    makeImg({ id: 'b2_sharp', setId: 'Set0002', shaSeed: 'e', imageType: 'Sharp', tf: 'T', qaStatus: 'Awaiting QA', qcStatus: 'Pending' }),
    makeImg({ id: 'b2_clean', setId: 'Set0002', shaSeed: 'f', imageType: 'Defocus', tf: 'F', qaStatus: 'Awaiting QA', qcStatus: 'Pending' })
  ];

  const cleanOnlyPlan = planBatchSetApproval([batchSet1, batchSet2], batchImages, {
    includeFlagged: false,
    includeReshoot: false
  });
  assert.deepEqual(cleanOnlyPlan.targetSetIds, ['Set0001', 'Set0002']);
  assert.deepEqual(cleanOnlyPlan.targetImageIds, ['b1_clean', 'b2_sharp', 'b2_clean']);
  assert.equal(cleanOnlyPlan.totalToApprove, 3);
  assert.equal(cleanOnlyPlan.skippedAlreadyApprovedCount, 1);
  assert.equal(cleanOnlyPlan.skippedReshootCount, 1);
  assert.equal(cleanOnlyPlan.skippedFlaggedCount, 1);

  const includeFlaggedPlan = planBatchSetApproval([batchSet1, batchSet2], batchImages, {
    includeFlagged: true,
    includeReshoot: false
  });
  assert.deepEqual(includeFlaggedPlan.targetSetIds, ['Set0001', 'Set0002']);
  assert.deepEqual(includeFlaggedPlan.targetImageIds, ['b1_clean', 'b1_flagged', 'b2_sharp', 'b2_clean']);
  assert.equal(includeFlaggedPlan.totalToApprove, 4);
  assert.equal(includeFlaggedPlan.skippedAlreadyApprovedCount, 1);
  assert.equal(includeFlaggedPlan.skippedReshootCount, 1);
  assert.equal(includeFlaggedPlan.skippedFlaggedCount, 0);

  const includeReshootPlan = planBatchSetApproval([batchSet1, batchSet2], batchImages, {
    includeFlagged: true,
    includeReshoot: true
  });
  assert.equal(includeReshootPlan.totalToApprove, 5);
  assert.ok(includeReshootPlan.targetImageIds.includes('b1_reshoot'));

  console.log('[PASS] Test 4: planBatchSetApproval multi-Set, flag, reshoot, and already-approved semantics verified.');
  console.log('ALL ADMIN QA, QUICK EXPORT, BATCH APPROVAL & EMPTY SESSION CLOSE TESTS PASSED.');
}

runTests();
