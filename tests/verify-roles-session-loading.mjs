import assert from 'node:assert/strict';
import geminiHandler, {
  STATIC_SYSTEM_PROMPT,
  buildContextPrompt,
  buildServerPrompt
} from '../api/gemini-analyze.js';
import { applyAiResultToImageRecord } from '../js/gemini-client.js';
import {
  finishAiProgress,
  finishGlobalLoading,
  getAiProgressSnapshot,
  getGlobalLoadingSnapshot,
  isAiRunning,
  isImageAiLoading,
  renderAiLoadingCardHtml,
  renderGlobalLoadingCardHtml,
  startAiProgress,
  startGlobalLoading,
  updateAiProgress,
  updateGlobalLoading
} from '../js/loading-ui.js';
import {
  buildImportTagDefaults,
  computeCollectorSessionStage,
  getEffectiveRole,
  getTabsForRole,
  normalizeTabForRole
} from '../js/role-workflow.js';
import { pushWorkspaceToSupabase } from '../js/supabase-client.js';

function makeExifJpg({ name = 'IMG_001.JPG', focal = '26.0 mm', shaSeed = 'a' } = {}) {
  return {
    id: `img_${name.replace(/[^a-z0-9]/gi, '_')}`,
    setId: 'Set0001',
    originalFileName: name,
    byteLength: 2048,
    sha256: shaSeed.repeat(64).slice(0, 64),
    sortOrder: 1,
    importedAt: '2026-12-01T10:00:00.000Z',
    tf: 'T',
    imageType: 'Sharp',
    bokehStrength: null,
    bokehSource: null,
    blurSeverity: 'Not Applicable',
    blurExtent: 'Not Applicable',
    zoomUsedAtCapture: false,
    qaStatus: 'Awaiting QA',
    qcStatus: 'Pending',
    revision: 1,
    exif: {
      format: 'JPEG',
      status: 'OK',
      make: 'Apple',
      model: 'iPhone 15 Pro',
      aperture: 'f/1.8',
      exposureTime: '1/120 s',
      iso: '100',
      focalLength: focal,
      width: 4032,
      height: 3024
    }
  };
}

console.log('--- Running Roles, Sharp-First Session & Loading UI Verification Suite ---');

// 1. Role routing & Admin Preview toggle
assert.equal(getEffectiveRole(null, false), 'collector');
assert.equal(getEffectiveRole({ authenticated: false }, false), 'collector');
assert.equal(getEffectiveRole({ authenticated: true }, false), 'admin');
assert.equal(getEffectiveRole({ authenticated: true }, true), 'collector', 'Admin preview switches effective role to collector');

assert.deepEqual(
  getTabsForRole('collector').map((t) => t.id),
  ['capture', 'sets', 'guide']
);
assert.deepEqual(
  getTabsForRole('admin').map((t) => t.id),
  ['dashboard', 'sets', 'quotas', 'devices-export']
);

assert.equal(normalizeTabForRole('dashboard', 'collector'), 'capture');
assert.equal(normalizeTabForRole('quotas', 'collector'), 'capture');
assert.equal(normalizeTabForRole('devices-export', 'collector'), 'capture');
assert.equal(normalizeTabForRole('new-set', 'collector'), 'capture');
assert.equal(normalizeTabForRole('sets', 'collector'), 'sets');
assert.equal(normalizeTabForRole('capture', 'admin'), 'dashboard');
assert.equal(normalizeTabForRole('guide', 'admin'), 'dashboard');
assert.equal(normalizeTabForRole('quotas', 'admin'), 'quotas');
console.log('[PASS] Test 1: Role routing, tab lists, and Admin Collector Preview normalization verified.');

// 2. Sharp-first 3-stage Collector workflow
const baseSet = {
  setId: 'Set0001',
  collectionBucket: 'FoodDaily',
  subjectCategory: 'DailyObject',
  lightingCategory: 'Daylight',
  deviceId: 'D01',
  createdAt: '2026-12-01T10:00:00.000Z'
};

const stageEmpty = computeCollectorSessionStage(baseSet, [], []);
assert.equal(stageEmpty.stage, 1);
assert.equal(stageEmpty.hasSharpReference, false);
assert.equal(stageEmpty.readyToSubmit, false);

const sharp1 = makeExifJpg({ name: 'IMG_001.JPG', shaSeed: '1' });
const stageSharp = computeCollectorSessionStage(baseSet, [sharp1], []);
assert.equal(stageSharp.stage, 2);
assert.equal(stageSharp.hasSharpReference, true);
assert.equal(stageSharp.sharpRefItem.imageId, sharp1.id);
assert.equal(stageSharp.eligibleTotal, 1);
assert.equal(stageSharp.readyToSubmit, false);

const blurA = {
  ...makeExifJpg({ name: 'IMG_002.JPG', shaSeed: '2' }),
  sortOrder: 2,
  tf: 'T',
  imageType: 'Bokeh',
  bokehStrength: 'Weak',
  bokehSource: 'Optical',
  blurExtent: 'Local'
};
const blurB = { ...makeExifJpg({ name: 'IMG_003.JPG', shaSeed: '3' }), sortOrder: 3, tf: 'F', imageType: 'Defocus', blurSeverity: 'Moderate', blurExtent: 'Global' };
const blurC = { ...makeExifJpg({ name: 'IMG_004.JPG', shaSeed: '4' }), sortOrder: 4, tf: 'F', imageType: 'CameraMotion', blurSeverity: 'Moderate', blurExtent: 'Global' };
const blurD = { ...makeExifJpg({ name: 'IMG_005.JPG', shaSeed: '5' }), sortOrder: 5, tf: 'F', imageType: 'SubjectMotion', blurSeverity: 'Moderate', blurExtent: 'Local' };

const stageReadyMulti = computeCollectorSessionStage(baseSet, [sharp1, blurA, blurB, blurC, blurD], []);
assert.equal(stageReadyMulti.stage, 3);
assert.equal(stageReadyMulti.eligibleTotal, 5);
assert.equal(stageReadyMulti.distinctBlurTypesCount, 4);
assert.equal(stageReadyMulti.readyToSubmit, true);

// Single blur effect still allows submission at 5+ eligible photos (soft encouragement model)
const sameEffectBlurs = [2, 3, 4, 5].map((n) => ({
  ...makeExifJpg({ name: `IMG_00${n}.JPG`, shaSeed: String(n) }),
  sortOrder: n,
  tf: 'F',
  imageType: 'Defocus',
  blurSeverity: 'Moderate',
  blurExtent: 'Global'
}));
const stageReadySingleEffect = computeCollectorSessionStage(baseSet, [sharp1, ...sameEffectBlurs], []);
assert.equal(stageReadySingleEffect.stage, 3);
assert.equal(stageReadySingleEffect.distinctBlurTypesCount, 1);
assert.equal(stageReadySingleEffect.readyToSubmit, true);

// Reshoot-flagged photo blocks submission and increments reshootCount
const reshootImg = {
  ...blurD,
  qaStatus: 'Needs Reshoot',
  reshootReason: 'Subject missed framing'
};
const stageBlocked = computeCollectorSessionStage(baseSet, [sharp1, blurA, blurB, blurC, reshootImg], []);
assert.equal(stageBlocked.readyToSubmit, false);
assert.equal(stageBlocked.workflow.counts.reshootCount, 1);
assert.ok(stageBlocked.blockerCount >= 1);

// Submitted status enters 'submitted' stage
const submittedStage = computeCollectorSessionStage(
  { ...baseSet, submissionStatus: 'Submitted for QA' },
  [sharp1, blurA, blurB, blurC, blurD],
  []
);
assert.equal(submittedStage.stage, 'submitted');
console.log('[PASS] Test 2: 3-stage Sharp-first Collector session progression & soft blur-variety rules verified.');

// 3. buildImportTagDefaults
const defSharp = buildImportTagDefaults({ slotType: 'Sharp', existingHasSharp: true, isJpeg: true });
assert.equal(defSharp.tf, 'T');
assert.equal(defSharp.imageType, 'Sharp');
assert.equal(defSharp.userChosenSlotType, 'Sharp');
assert.equal(defSharp.pinAsPrimaryRef, true);

const defBokeh = buildImportTagDefaults({ slotType: 'Bokeh', existingHasSharp: true, isJpeg: true });
assert.equal(defBokeh.tf, 'T');
assert.equal(defBokeh.imageType, 'Bokeh');
assert.equal(defBokeh.bokehStrength, 'Weak');
assert.equal(defBokeh.bokehSource, 'Optical');
assert.equal(defBokeh.userChosenSlotType, 'Bokeh');
assert.equal(defBokeh.pinAsPrimaryRef, false);

const defDefocus = buildImportTagDefaults({ slotType: 'Defocus', existingHasSharp: false, isJpeg: true });
assert.equal(defDefocus.tf, 'F');
assert.equal(defDefocus.imageType, 'Defocus');
assert.equal(defDefocus.userChosenSlotType, 'Defocus');

const defCam = buildImportTagDefaults({ slotType: 'CameraMotion' });
assert.equal(defCam.tf, 'F');
assert.equal(defCam.imageType, 'CameraMotion');
assert.equal(defCam.userChosenSlotType, 'CameraMotion');

const defSubj = buildImportTagDefaults({ slotType: 'SubjectMotion' });
assert.equal(defSubj.tf, 'F');
assert.equal(defSubj.imageType, 'SubjectMotion');

const defZoom = buildImportTagDefaults({ slotType: 'Zoom' });
assert.equal(defZoom.tf, 'F');
assert.equal(defZoom.imageType, 'Zoom');
assert.equal(defZoom.zoomUsedAtCapture, true);
assert.equal(defZoom.userChosenSlotType, 'Zoom');

const defMacro = buildImportTagDefaults({ slotType: 'Macro' });
assert.equal(defMacro.tf, 'T');
assert.equal(defMacro.imageType, 'Macro');

const defBatch = buildImportTagDefaults({ slotType: 'blur_batch', existingHasSharp: false, isJpeg: true });
assert.equal(defBatch.tf, 'F');
assert.equal(defBatch.imageType, 'Defocus');
assert.equal(defBatch.userChosenSlotType, null);
assert.equal(defBatch.pinAsPrimaryRef, false);

const defAutoFirst = buildImportTagDefaults({ slotType: 'auto', existingHasSharp: false, isJpeg: true });
assert.equal(defAutoFirst.imageType, 'Sharp');
assert.equal(defAutoFirst.pinAsPrimaryRef, true);
const defAutoNext = buildImportTagDefaults({ slotType: 'auto', existingHasSharp: true, isJpeg: true });
assert.equal(defAutoNext.imageType, 'Defocus');
assert.equal(defAutoNext.pinAsPrimaryRef, false);
console.log('[PASS] Test 3: Slot-guided buildImportTagDefaults verified across all slot modes.');

// 4. preserveUserSlotTag behavior & raw hash immutability
const userTaggedImg = {
  ...makeExifJpg({ name: 'IMG_SLOT.JPG', shaSeed: '9' }),
  tf: 'F',
  imageType: 'CameraMotion',
  userChosenSlotType: 'CameraMotion',
  blurSeverity: 'Moderate',
  blurExtent: 'Global'
};
const aiSug = {
  tf: 'F',
  imageType: 'Defocus',
  collectionBucket: 'FoodDaily',
  clientSubject: 'DailyObject',
  bokehStrength: null,
  bokehSource: null,
  bokehSubjectBlurCoexists: false,
  blurSeverity: 'Moderate',
  blurExtent: 'Global',
  zoomUsedAtCapture: false,
  hasIdentifiablePeople: false,
  identifiablePeopleCount: 0,
  hasIdentifiablePets: false,
  confidence: 0.91,
  needsManualReview: false,
  complianceFlags: [],
  fitsSetSubject: true,
  subjectFitReason: 'Matches dish subject.',
  qualityScore: 84,
  sharpnessScore: 30,
  blurScore: 86,
  isUnusableGarbage: false,
  rationale: 'Soft focus without clear directional motion streak.'
};

const preservedRecord = applyAiResultToImageRecord(baseSet, userTaggedImg, aiSug, {
  overwriteManual: true,
  preserveUserSlotTag: true
});
assert.equal(preservedRecord.imageType, 'CameraMotion', 'Collector slot tag must not be overwritten');
assert.equal(preservedRecord.tf, 'F');
assert.equal(preservedRecord.aiSuggestionDiffers, true, 'Conflict pill flag must be set');
assert.equal(preservedRecord.aiAnalysis.imageType, 'Defocus');
assert.equal(preservedRecord.sha256, userTaggedImg.sha256, 'Original SHA-256 hash untouched');
assert.deepEqual(preservedRecord.exif, userTaggedImg.exif, 'Original EXIF untouched');

const autoAppliedRecord = applyAiResultToImageRecord(baseSet, userTaggedImg, aiSug, {
  overwriteManual: true,
  preserveUserSlotTag: false
});
assert.equal(autoAppliedRecord.imageType, 'Defocus');
assert.equal(autoAppliedRecord.aiSuggestionDiffers, false);
console.log('[PASS] Test 4: preserveUserSlotTag keeps collector tag & sets aiSuggestionDiffers cleanly.');

// 5. pushWorkspaceToSupabase onProgress telemetry
const origFetch = globalThis.fetch;
const progressEvents = [];
try {
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/storage/v1/object/info/')) {
      return new Response('', { status: 404 });
    }
    if (u.includes('/storage/v1/object/')) {
      return new Response(JSON.stringify({ Key: 'ok' }), { status: 200 });
    }
    if (u.includes('/rest/v1/')) {
      return new Response('[]', { status: 201 });
    }
    return new Response('{}', { status: 200 });
  };

  const pushRes = await pushWorkspaceToSupabase({
    url: 'https://example.supabase.co',
    anonKey: 'test-anon-key',
    workspaceId: 'ws-test',
    sets: [baseSet],
    images: [sharp1],
    consents: [
      {
        id: 'con_1',
        setId: baseSet.setId,
        participantId: 'P-001',
        pngBuffer: new Uint8Array([137, 80, 78, 71])
      }
    ],
    rawBuffersByImageId: new Map([[sharp1.id, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer]]),
    thumbnailsByImageId: new Map([[sharp1.id, 'data:image/jpeg;base64,/9j/4AAQ']]),
    uploadOriginals: true,
    uploadThumbnails: true,
    uploadConsents: true,
    onProgress: (evt) => progressEvents.push(evt)
  });

  assert.equal(pushRes.pushedSets, 1);
  assert.equal(pushRes.pushedImages, 1);
  assert.ok(progressEvents.length >= 4, `Expected multiple onProgress events, got ${progressEvents.length}`);
  const phases = new Set(progressEvents.map((e) => e.phase));
  assert.ok(phases.has('originals'), 'Expected originals progress phase');
  assert.ok(phases.has('thumbnails'), 'Expected thumbnails progress phase');
  assert.ok(phases.has('consents'), 'Expected consents progress phase');
  assert.ok(phases.has('metadata'), 'Expected metadata progress phase');
  for (const ev of progressEvents) {
    assert.ok(typeof ev.current === 'number' && typeof ev.total === 'number');
    assert.ok(ev.current <= ev.total, `current (${ev.current}) <= total (${ev.total})`);
  }
} finally {
  globalThis.fetch = origFetch;
}
console.log('[PASS] Test 5: pushWorkspaceToSupabase emits accurate multi-phase onProgress telemetry.');

// 6. loading-ui.js AI & Global loading state + HTML card helpers
let canceled = false;
startAiProgress({
  title: 'Checking Set0001',
  detail: 'IMG_001.JPG',
  current: 0,
  total: 3,
  phase: 'Sending preview to Gemini',
  imageIds: ['img_1'],
  onCancel: () => { canceled = true; }
});
assert.equal(isAiRunning(), true);
assert.equal(isImageAiLoading('img_1'), true);
assert.equal(isImageAiLoading('img_2'), false);
const aiCardHtml = renderAiLoadingCardHtml({
  ...getAiProgressSnapshot(),
  cancelBtnId: 'btn-cancel-ai-task'
});
assert.match(aiCardHtml, /Checking Set0001/);
assert.match(aiCardHtml, /0 of 3/);
assert.match(aiCardHtml, /btn-cancel-ai-task/);

updateAiProgress({ current: 2, activeImageId: 'img_2', detail: 'IMG_002.JPG' });
assert.equal(getAiProgressSnapshot().current, 2);
assert.equal(isImageAiLoading('img_1'), false);
assert.equal(isImageAiLoading('img_2'), true);

finishAiProgress();
assert.equal(isAiRunning(), false);
assert.equal(isImageAiLoading('img_2'), false);

startGlobalLoading({ kind: 'upload', title: 'Syncing Session', current: 1, total: 4, detail: 'Uploading 1/4' });
assert.equal(getGlobalLoadingSnapshot().active, true);
assert.equal(getGlobalLoadingSnapshot().kind, 'upload');
updateGlobalLoading({ current: 4, detail: 'Finalizing metadata…' });
const globalHtml = renderGlobalLoadingCardHtml(getGlobalLoadingSnapshot());
assert.match(globalHtml, /Syncing Session/);
assert.match(globalHtml, /4 of 4/);
finishGlobalLoading();
assert.equal(getGlobalLoadingSnapshot().active, false);
console.log('[PASS] Test 6: loading-ui.js AI progress, per-card IDs, and global loading cards verified.');

// 7. api/gemini-analyze.js split static system prompt + concise rationale guidance
assert.ok(typeof STATIC_SYSTEM_PROMPT === 'string' && STATIC_SYSTEM_PROMPT.length > 200);
assert.match(STATIC_SYSTEM_PROMPT, /140 chars/i);
const ctxPrompt = buildContextPrompt(baseSet, sharp1.exif);
assert.match(ctxPrompt, /FoodDaily/);
assert.match(ctxPrompt, /DailyObject/);
const combined = buildServerPrompt(baseSet, sharp1.exif);
assert.match(combined, /FoodDaily/);
assert.equal(typeof geminiHandler, 'function');
console.log('[PASS] Test 7: api/gemini-analyze.js systemInstruction split & concise rationale prompt verified.');

console.log('ALL ROLE WORKFLOW, SHARP-FIRST SESSION & LOADING UI TESTS PASSED.');
