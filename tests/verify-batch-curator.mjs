import assert from 'node:assert/strict';

import geminiHandler from '../api/gemini-analyze.js';
import {
  buildCuratedRecords,
  evaluateSubjectFit,
  imageNeedsCurationAi,
  planBatchCuration
} from '../js/batch-curator.js';
import { computeCollectorWorkflowState } from '../js/collector-workflow.js';
import { validateAndNormalizeAiResult } from '../js/gemini-client.js';
import { deleteImagesFromSupabase } from '../js/supabase-client.js';

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(k, v) {
      this.headers[k] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.body = obj;
      this.ended = true;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    }
  };
}

const okExif = {
  format: 'JPEG',
  status: 'OK',
  make: 'Apple',
  model: 'iPhone 15 Pro',
  aperture: 'f/1.78',
  exposureTime: '1/120s',
  iso: '100',
  focalLength: '6.8 mm',
  captureTime: '2026-12-08 12:00:00',
  width: 4032,
  height: 3024
};

const partialExif = { ...okExif, status: 'Partial', iso: '' };

console.log('--- Running ACES v5 AI Batch Auto-Curator & Permanent Delete Suite ---');

// =========================================================================
// 1. api/gemini-analyze.js & js/gemini-client.js 5 new curation fields
// =========================================================================
const origKey = process.env.GEMINI_API_KEY;
const origFetch = globalThis.fetch;

try {
  process.env.GEMINI_API_KEY = 'test-fake-key-never-logged';

  // 1a. Off-subject classification in Animals set -> fitsSetSubject=false + off_subject_mismatch
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    tf: 'T',
                    imageType: 'Sharp',
                    bokehStrength: 'None',
                    bokehSource: 'None',
                    blurSeverity: 'Not Applicable',
                    blurExtent: 'Not Applicable',
                    collectionBucket: 'FoodDaily',
                    clientSubject: 'DailyObject',
                    lightingCategory: 'Indoor',
                    zoomUsedAtCapture: false,
                    hasIdentifiablePeople: false,
                    identifiablePeopleCount: 0,
                    hasIdentifiablePets: false,
                    needsManualReview: false,
                    borderline: false,
                    confidence: 0.94,
                    fitsSetSubject: false,
                    subjectFitReason: 'Coffee mug on table does not fit Animals set.',
                    sharpnessScore: 91,
                    qualityScore: 86,
                    isUnusableGarbage: false,
                    complianceFlags: [],
                    rationale: 'Sharp photo of a ceramic coffee mug indoors.'
                  })
                }
              ]
            }
          }
        ]
      };
    }
  });

  const offRes = makeMockRes();
  await geminiHandler(
    {
      method: 'POST',
      body: {
        imageBase64: '/9j/4AAQ',
        mimeType: 'image/jpeg',
        setContext: { collectionBucket: 'Animals', subjectCategory: 'Animal' },
        exifSummary: okExif
      }
    },
    offRes
  );
  assert.equal(offRes.statusCode, 200);
  assert.equal(offRes.body.analysis.fitsSetSubject, false);
  assert.equal(offRes.body.analysis.sharpnessScore, 91);
  assert.equal(offRes.body.analysis.qualityScore, 86);
  assert.equal(offRes.body.analysis.isUnusableGarbage, false);
  assert.ok(offRes.body.analysis.subjectFitReason.includes('Coffee mug'));
  assert.ok(offRes.body.analysis.complianceFlags.includes('off_subject_mismatch'));

  // 1b. Backward-compatible defaults when 5 new fields omitted + Architecture Distant fits=true
  const archLegacyNormalized = validateAndNormalizeAiResult(
    {
      tf: 'T',
      imageType: 'Sharp',
      collectionBucket: 'Architecture',
      clientSubject: 'Distant',
      lightingCategory: 'Daylight',
      confidence: 0.91
    },
    { collectionBucket: 'Architecture', subjectCategory: '' },
    okExif
  );
  assert.equal(archLegacyNormalized.fitsSetSubject, true);
  assert.equal(archLegacyNormalized.sharpnessScore, 88);
  assert.equal(archLegacyNormalized.qualityScore, Math.round(55 + 0.91 * 35));
  assert.equal(archLegacyNormalized.isUnusableGarbage, false);

  // 1c. Unusable garbage frame -> forces fitsSetSubject=false + unusable_frame flag
  const garbageNormalized = validateAndNormalizeAiResult(
    {
      tf: 'F',
      imageType: 'CameraMotion',
      collectionBucket: 'Plants',
      clientSubject: 'Plant',
      lightingCategory: 'Daylight',
      confidence: 0.89,
      fitsSetSubject: true,
      isUnusableGarbage: true
    },
    { collectionBucket: 'Plants', subjectCategory: 'Plant' },
    okExif
  );
  assert.equal(garbageNormalized.isUnusableGarbage, true);
  assert.equal(garbageNormalized.fitsSetSubject, false);
  assert.ok(garbageNormalized.complianceFlags.includes('off_subject_mismatch'));
  assert.ok(garbageNormalized.complianceFlags.includes('unusable_frame'));

  console.log('[PASS] Test 1: api/gemini-analyze.js & js/gemini-client.js curation fields & backward-compatible defaults.');
} finally {
  globalThis.fetch = origFetch;
  if (origKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = origKey;
}

// =========================================================================
// 2. evaluateSubjectFit
// =========================================================================
const setPlants = { setId: 'Set0010', collectionBucket: 'Plants', subjectCategory: 'Plant', lightingCategory: 'Daylight', deviceId: 'D01' };
const setArch = { setId: 'Set0011', collectionBucket: 'Architecture', subjectCategory: '', lightingCategory: 'Daylight', deviceId: 'D01' };
const setPeople = { setId: 'Set0012', collectionBucket: 'PeoplePlan', subjectCategory: 'People', lightingCategory: 'Indoor', deviceId: 'D01' };

assert.equal(
  evaluateSubjectFit(setPlants, {
    id: 'p1',
    imageType: 'CameraMotion',
    tf: 'F',
    aiAnalysis: { tf: 'F', imageType: 'CameraMotion', collectionBucket: 'Plants', clientSubject: 'Plant', fitsSetSubject: true, confidence: 0.88 }
  }).fits,
  true
);
assert.equal(
  evaluateSubjectFit(setArch, {
    id: 'a1',
    imageType: 'Sharp',
    tf: 'T',
    aiAnalysis: { tf: 'T', imageType: 'Sharp', collectionBucket: 'Architecture', clientSubject: 'Distant', fitsSetSubject: true, confidence: 0.9 }
  }).fits,
  true
);
assert.equal(
  evaluateSubjectFit(setPeople, {
    id: 'pe1',
    imageType: 'Sharp',
    tf: 'T',
    aiAnalysis: { tf: 'T', imageType: 'Sharp', collectionBucket: 'PeoplePlan', clientSubject: 'PeopleGroup', fitsSetSubject: true, confidence: 0.93 }
  }).fits,
  true
);
const mismatchCheck = evaluateSubjectFit(setPlants, {
  id: 'bad1',
  imageType: 'Sharp',
  tf: 'T',
  qaStatus: 'Internally Approved',
  aiAnalysis: { tf: 'T', imageType: 'Sharp', collectionBucket: 'FoodDaily', clientSubject: 'DailyObject', fitsSetSubject: false, subjectFitReason: 'Lunch plate, not plant', confidence: 0.95 }
});
assert.equal(mismatchCheck.fits, false);
assert.equal(mismatchCheck.protectedFromDelete, true);
assert.equal(imageNeedsCurationAi({ id: 'legacy', aiAnalysis: { tf: 'T', confidence: 0.9 } }), true);
console.log('[PASS] Test 2: evaluateSubjectFit (intentional blur, Architecture Distant, PeopleGroup, QA protection).');

// =========================================================================
// 3 & 4. planBatchCuration & buildCuratedRecords on 12-photo mixed batch
// =========================================================================
function fpWithBias(base) {
  return Array.from({ length: 64 }, (_, i) => (base + i * 3) % 255);
}

const animalsSet = {
  setId: 'Set0025',
  collectionBucket: 'Animals',
  subjectCategory: 'Animal',
  lightingCategory: 'Indoor',
  deviceId: 'D01'
};

const batch12 = [
  // Weak partial-EXIF sharp candidate first in sortOrder
  {
    id: 'img_sharp_weak',
    setId: 'Set0025',
    originalFileName: 'IMG_0001.JPG',
    sortOrder: 1,
    byteLength: 1001,
    sha256: 'hash_sharp_weak',
    tf: 'T',
    imageType: 'Sharp',
    exif: partialExif,
    thumbFingerprint: fpWithBias(10),
    aiAnalysis: { tf: 'T', imageType: 'Sharp', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 78, qualityScore: 76, confidence: 0.85 }
  },
  // Superior EXIF-OK sharp candidate later in sortOrder -> MUST be auto-selected as T01_Sharp.jpg
  {
    id: 'img_sharp_best',
    setId: 'Set0025',
    originalFileName: 'IMG_0002.JPG',
    sortOrder: 2,
    byteLength: 2048,
    sha256: 'hash_sharp_best',
    tf: 'T',
    imageType: 'Sharp',
    exif: okExif,
    thumbFingerprint: fpWithBias(35),
    aiAnalysis: { tf: 'T', imageType: 'Sharp', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 97, qualityScore: 95, confidence: 0.99 }
  },
  // Diverse blur variations (#3..#8)
  {
    id: 'img_bokeh_1',
    setId: 'Set0025',
    originalFileName: 'IMG_0003.JPG',
    sortOrder: 3,
    byteLength: 1500,
    sha256: 'hash_bokeh_1',
    tf: 'T',
    imageType: 'Bokeh',
    bokehStrength: 'Strong',
    bokehSource: 'Optical',
    exif: okExif,
    thumbFingerprint: fpWithBias(60),
    aiAnalysis: { tf: 'T', imageType: 'Bokeh', bokehStrength: 'Strong', bokehSource: 'Optical', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 86, qualityScore: 91, confidence: 0.95 }
  },
  {
    id: 'img_defocus_1',
    setId: 'Set0025',
    originalFileName: 'IMG_0004.JPG',
    sortOrder: 4,
    byteLength: 1501,
    sha256: 'hash_defocus_1',
    tf: 'F',
    imageType: 'Defocus',
    blurSeverity: 'Moderate',
    blurExtent: 'Global',
    exif: okExif,
    thumbFingerprint: fpWithBias(85),
    aiAnalysis: { tf: 'F', imageType: 'Defocus', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 34, qualityScore: 88, confidence: 0.94 }
  },
  {
    id: 'img_submot_1',
    setId: 'Set0025',
    originalFileName: 'IMG_0005.JPG',
    sortOrder: 5,
    byteLength: 1502,
    sha256: 'hash_submot_1',
    tf: 'F',
    imageType: 'SubjectMotion',
    blurSeverity: 'Moderate',
    blurExtent: 'Local',
    exif: okExif,
    thumbFingerprint: fpWithBias(110),
    aiAnalysis: { tf: 'F', imageType: 'SubjectMotion', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 42, qualityScore: 87, confidence: 0.92 }
  },
  {
    id: 'img_cammot_1',
    setId: 'Set0025',
    originalFileName: 'IMG_0006.JPG',
    sortOrder: 6,
    byteLength: 1503,
    sha256: 'hash_cammot_1',
    tf: 'F',
    imageType: 'CameraMotion',
    blurSeverity: 'Moderate',
    blurExtent: 'Global',
    exif: okExif,
    thumbFingerprint: fpWithBias(135),
    aiAnalysis: { tf: 'F', imageType: 'CameraMotion', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 30, qualityScore: 84, confidence: 0.91 }
  },
  {
    id: 'img_env_1',
    setId: 'Set0025',
    originalFileName: 'IMG_0007.JPG',
    sortOrder: 7,
    byteLength: 1504,
    sha256: 'hash_env_1',
    tf: 'F',
    imageType: 'Environment',
    blurSeverity: 'Moderate',
    blurExtent: 'Local',
    exif: okExif,
    thumbFingerprint: fpWithBias(160),
    aiAnalysis: { tf: 'F', imageType: 'Environment', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 40, qualityScore: 85, confidence: 0.90 }
  },
  {
    id: 'img_comb_1',
    setId: 'Set0025',
    originalFileName: 'IMG_0008.JPG',
    sortOrder: 8,
    byteLength: 1505,
    sha256: 'hash_comb_1',
    tf: 'F',
    imageType: 'Combined',
    blurSeverity: 'Moderate',
    blurExtent: 'Global',
    exif: okExif,
    thumbFingerprint: fpWithBias(185),
    aiAnalysis: { tf: 'F', imageType: 'Combined', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 28, qualityScore: 82, confidence: 0.89 }
  },
  // Exact SHA-256 duplicate of img_defocus_1 (#9)
  {
    id: 'img_exact_dup',
    setId: 'Set0025',
    originalFileName: 'IMG_0004_DUP.JPG',
    sortOrder: 9,
    byteLength: 1501,
    sha256: 'hash_defocus_1',
    tf: 'F',
    imageType: 'Defocus',
    blurSeverity: 'Moderate',
    blurExtent: 'Global',
    exif: partialExif,
    aiAnalysis: { tf: 'F', imageType: 'Defocus', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 34, qualityScore: 88, confidence: 0.94 }
  },
  // Lower-ranked overflow extra (#10)
  {
    id: 'img_extra_low',
    setId: 'Set0025',
    originalFileName: 'IMG_0009.JPG',
    sortOrder: 10,
    byteLength: 1506,
    sha256: 'hash_extra_low',
    tf: 'F',
    imageType: 'Defocus',
    exif: partialExif,
    thumbFingerprint: fpWithBias(86), // near-duplicate & already represented type
    aiAnalysis: { tf: 'F', imageType: 'Defocus', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: true, sharpnessScore: 20, qualityScore: 48, confidence: 0.78 }
  },
  // Two off-subject photos (#11, #12)
  {
    id: 'img_off_1',
    setId: 'Set0025',
    originalFileName: 'IMG_0010.JPG',
    sortOrder: 11,
    byteLength: 1507,
    sha256: 'hash_off_1',
    tf: 'T',
    imageType: 'Sharp',
    exif: okExif,
    aiAnalysis: { tf: 'T', imageType: 'Sharp', collectionBucket: 'FoodDaily', clientSubject: 'DailyObject', fitsSetSubject: false, subjectFitReason: 'Kitchen toaster instead of animal.', sharpnessScore: 90, qualityScore: 85, confidence: 0.96 }
  },
  {
    id: 'img_off_2',
    setId: 'Set0025',
    originalFileName: 'IMG_0011.JPG',
    sortOrder: 12,
    byteLength: 1508,
    sha256: 'hash_off_2',
    tf: 'F',
    imageType: 'CameraMotion',
    exif: okExif,
    aiAnalysis: { tf: 'F', imageType: 'CameraMotion', collectionBucket: 'Animals', clientSubject: 'Animal', fitsSetSubject: false, isUnusableGarbage: true, subjectFitReason: 'Pocket shot inside dark bag.', sharpnessScore: 5, qualityScore: 6, confidence: 0.97 }
  }
];

const plan = planBatchCuration(animalsSet, batch12, { targetCount: 8, minKeepCount: 5 });
assert.equal(plan.sharpRefItem.imageId, 'img_sharp_best');
assert.equal(plan.sharpRefItem.previewFileName, 'T01_Sharp.jpg');
assert.equal(plan.selectedItems.length, 8);
assert.equal(plan.offSubjectItems.length, 2);
assert.ok(plan.offSubjectItems.every((o) => o.recommendedDelete));
assert.equal(plan.overflowItems.length, 2);
assert.equal(plan.overflowItems.find((o) => o.imageId === 'img_exact_dup')?.isExactDuplicate, true);
assert.equal(plan.overflowItems.find((o) => o.imageId === 'img_exact_dup')?.recommendedDelete, true);
assert.equal(plan.overflowItems.find((o) => o.imageId === 'img_extra_low')?.recommendedDelete, false);
assert.equal(plan.selectedItems.some((s) => s.imageId === 'img_extra_low'), false);

// Architecture auto-naming check: must resolve valid client subject (never 'Architecture')
const archBatch = [
  { id: 'ar1', setId: 'Set0011', originalFileName: 'A1.JPG', sortOrder: 1, tf: 'T', imageType: 'Sharp', exif: okExif, aiAnalysis: { tf: 'T', imageType: 'Sharp', collectionBucket: 'Architecture', clientSubject: 'Distant', fitsSetSubject: true, sharpnessScore: 93, qualityScore: 92, confidence: 0.95 } },
  { id: 'ar2', setId: 'Set0011', originalFileName: 'A2.JPG', sortOrder: 2, tf: 'F', imageType: 'Defocus', exif: okExif, aiAnalysis: { tf: 'F', imageType: 'Defocus', collectionBucket: 'Architecture', clientSubject: 'Distant', fitsSetSubject: true, sharpnessScore: 30, qualityScore: 82, confidence: 0.9 } }
];
const archPlan = planBatchCuration(setArch, archBatch);
assert.equal(archPlan.suggestedSetSubject, 'Distant');
assert.equal(archPlan.previewFolderName, 'Set0011_Distant_Daylight_D01');
assert.ok(!archPlan.previewFolderName.includes('Architecture'));

// Apply curation & verify immutable EXIF/SHA + naming + deleteIds filter
const delIds = [
  ...plan.offSubjectItems.map((o) => o.imageId),
  'img_exact_dup'
];
const curated = buildCuratedRecords(animalsSet, batch12, plan, {
  selectedSharpRefId: plan.sharpRefItem.imageId,
  keepIds: plan.selectedItems.map((s) => s.imageId),
  deleteIds: delIds,
  applySetSubject: true
});
assert.equal(curated.updatedSet.primaryReferenceImageId, 'img_sharp_best');
assert.equal(curated.updatedImages[0].id, 'img_sharp_best');
assert.equal(curated.updatedImages[0].sortOrder, 1);
assert.equal(curated.updatedImages[0].isAutoSelectedSharpRef, true);
assert.equal(curated.updatedImages[0].referenceImageId, null);
assert.equal(curated.updatedImages[0].deliveryFileName, 'T01_Sharp.jpg');
assert.equal(curated.updatedImages[0].sha256, 'hash_sharp_best');
assert.equal(curated.updatedImages[0].exif, okExif);
assert.equal(curated.updatedImages[1].referenceImageId, 'img_sharp_best');
assert.equal(curated.updatedImages.length, 9); // 8 best + 1 non-deleted extra kept safely
assert.equal(curated.deletedImages.length, 3);
assert.deepEqual(
  curated.deletedImages.map((d) => d.id).sort(),
  ['img_exact_dup', 'img_off_1', 'img_off_2']
);
console.log('[PASS] Test 3 & 4: 12-photo batch curation, best-8 selection, T01_Sharp pinning, Architecture auto-name & safe delete.');

// =========================================================================
// 5. deleteImagesFromSupabase (PostgREST DELETE + Storage aces-originals)
// =========================================================================
const origFetch5 = globalThis.fetch;
const deleteCalls = [];
try {
  globalThis.fetch = async (url, init = {}) => {
    deleteCalls.push({ url: String(url), method: init.method, body: init.body || null });
    return { ok: true, status: 200, async text() { return ''; } };
  };
  const resCloud = await deleteImagesFromSupabase({
    url: 'https://demo.supabase.co',
    anonKey: 'anon-key',
    workspaceId: 'default',
    images: [
      { id: 'img_off_1', setId: 'Set0025', originalFileName: 'IMG_0010.JPG', storagePath: 'default/Set0025/img_off_1_IMG_0010.JPG' }
    ]
  });
  assert.deepEqual(resCloud.deletedIds, ['img_off_1']);
  assert.equal(resCloud.failedIds.length, 0);
  assert.equal(resCloud.storageDeletedCount, 2);
  assert.ok(deleteCalls.some((c) => c.method === 'DELETE' && c.url.includes('/rest/v1/aces_images?id=eq.img_off_1')));
  const batchStorageCall = deleteCalls.find((c) => c.method === 'DELETE' && c.url.endsWith('/storage/v1/object/aces-originals'));
  assert.ok(batchStorageCall);
  const parsedPrefixes = JSON.parse(batchStorageCall.body).prefixes;
  assert.ok(parsedPrefixes.includes('default/Set0025/img_off_1_IMG_0010.JPG'));
  assert.ok(parsedPrefixes.includes('default/_thumbs/img_off_1.jpg'));
  console.log('[PASS] Test 5: deleteImagesFromSupabase PostgREST row & Storage raw/_thumbs cleanup.');
} finally {
  globalThis.fetch = origFetch5;
}

// =========================================================================
// 6. computeCollectorWorkflowState surfaces off-subject blocker in Step 5
// =========================================================================
const wfWithOffSubj = computeCollectorWorkflowState(
  animalsSet,
  [
    batch12[1],
    batch12[2],
    batch12[3],
    batch12[4],
    batch12[5],
    batch12[10] // off-subject photo
  ],
  []
);
const offFlag = wfWithOffSubj.flaggedItems.find((f) => f.imageId === 'img_off_1');
assert.ok(offFlag);
assert.equal(offFlag.offSubject, true);
assert.equal(offFlag.blocksSubmission, true);
assert.equal(offFlag.suggestedAction, 'delete_permanent');
assert.equal(wfWithOffSubj.readyToSubmit, false);
assert.equal(wfWithOffSubj.currentStep, 5);
console.log('[PASS] Test 6: computeCollectorWorkflowState surfaces off-subject photo in Step 5 with delete_permanent.');
console.log('ALL AI BATCH AUTO-CURATOR & PERMANENT DELETE TESTS PASSED.');
