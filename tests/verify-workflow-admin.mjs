import assert from 'node:assert/strict';

import adminAuthHandler from '../api/admin-auth.js';
import { checkAdminSession, loginAdmin, logoutAdmin } from '../js/admin-auth-client.js';
import {
  COLLECTOR_WORKFLOW_STEPS,
  computeCollectorWorkflowState
} from '../js/collector-workflow.js';
import {
  buildOriginalStoragePath,
  buildThumbStoragePath,
  pushWorkspaceToSupabase,
  resolveImageStoragePath,
  resolveThumbStoragePath
} from '../js/supabase-client.js';

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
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

console.log('--- Running ACES v4 Admin Auth, Cloud Preview Path & 7-Step Collector Workflow Suite ---');

// =========================================================================
// 1. Server-Side Admin Auth Handler (/api/admin-auth.js)
// =========================================================================
const validLoginRes = makeMockRes();
await adminAuthHandler(
  {
    method: 'POST',
    headers: { 'x-forwarded-proto': 'https' },
    body: { email: 'admin@acesintelligence.xyz', password: 'aspiringaces' }
  },
  validLoginRes
);
assert.equal(validLoginRes.statusCode, 200);
assert.equal(validLoginRes.body.authenticated, true);
assert.equal(validLoginRes.body.role, 'admin');
assert.equal(validLoginRes.body.email, 'admin@acesintelligence.xyz');
const setCookie = validLoginRes.headers['set-cookie'];
assert.ok(setCookie && setCookie.includes('aces_admin_session=') && setCookie.includes('HttpOnly'));

const cookieValue = setCookie.split(';')[0];

const getValidRes = makeMockRes();
await adminAuthHandler(
  { method: 'GET', headers: { cookie: cookieValue } },
  getValidRes
);
assert.equal(getValidRes.statusCode, 200);
assert.equal(getValidRes.body.authenticated, true);
assert.equal(getValidRes.body.role, 'admin');

const getTamperedRes = makeMockRes();
await adminAuthHandler(
  { method: 'GET', headers: { cookie: `${cookieValue}tamper` } },
  getTamperedRes
);
assert.equal(getTamperedRes.statusCode, 200);
assert.equal(getTamperedRes.body.authenticated, false);
assert.equal(getTamperedRes.body.role, 'collector');

const badPwdRes = makeMockRes();
await adminAuthHandler(
  {
    method: 'POST',
    body: { email: 'admin@acesintelligence.xyz', password: 'wrongpassword' }
  },
  badPwdRes
);
assert.equal(badPwdRes.statusCode, 401);
assert.equal(badPwdRes.body.authenticated, false);
assert.equal(badPwdRes.headers['set-cookie'], undefined);

const delRes = makeMockRes();
await adminAuthHandler({ method: 'DELETE', headers: {} }, delRes);
assert.equal(delRes.statusCode, 200);
assert.equal(delRes.body.authenticated, false);
assert.ok(delRes.headers['set-cookie'].includes('Max-Age=0'));
console.log('[PASS] Test 1: /api/admin-auth.js (200 login + cookie, valid GET, tampered reject, 401 invalid pwd, DELETE clear).');

// =========================================================================
// 2. Client Admin Auth Offline LAN Fallback
// =========================================================================
const origFetch = globalThis.fetch;
const origStorage = globalThis.localStorage;
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
};
globalThis.fetch = async () => {
  throw new Error('offline LAN');
};

try {
  const okOff = await loginAdmin('admin@acesintelligence.xyz', 'aspiringaces');
  assert.equal(okOff.ok, true);
  assert.equal(okOff.authenticated, true);
  assert.equal(okOff.mode, 'offline-local');

  const sessCheck = await checkAdminSession();
  assert.equal(sessCheck.authenticated, true);

  const badOff = await loginAdmin('admin@acesintelligence.xyz', 'nope');
  assert.equal(badOff.ok, false);
  assert.equal(badOff.authenticated, false);

  await logoutAdmin();
  const afterOut = await checkAdminSession();
  assert.equal(afterOut.authenticated, false);
  console.log('[PASS] Test 2: Offline LAN Admin auth fallback & session cleanup verified.');
} finally {
  globalThis.fetch = origFetch;
  if (origStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = origStorage;
}

// =========================================================================
// 3. 7-Step Collector Workflow State Machine
// =========================================================================
assert.equal(COLLECTOR_WORKFLOW_STEPS.length, 7);

const plantSet = {
  setId: 'Set0042',
  collectionBucket: 'Plants',
  subjectCategory: 'Plant',
  lightingCategory: 'Daylight',
  deviceId: 'D02'
};

// Empty set -> Step 2 active, not ready
const wfEmpty = computeCollectorWorkflowState(plantSet, [], []);
assert.equal(wfEmpty.currentStep, 2);
assert.equal(wfEmpty.readyToSubmit, false);

// Sharp + 4 intentional blurs -> zero errors, ready to submit (Step 6)
const okExif = { format: 'JPEG', status: 'OK' };
const validImgs = [
  { id: 'i1', setId: 'Set0042', originalFileName: 'IMG_1.JPG', sortOrder: 1, sha256: 'h1', tf: 'T', imageType: 'Sharp', exif: okExif },
  { id: 'i2', setId: 'Set0042', originalFileName: 'IMG_2.JPG', sortOrder: 2, sha256: 'h2', tf: 'F', imageType: 'Defocus', exif: okExif },
  { id: 'i3', setId: 'Set0042', originalFileName: 'IMG_3.JPG', sortOrder: 3, sha256: 'h3', tf: 'F', imageType: 'CameraMotion', exif: okExif },
  { id: 'i4', setId: 'Set0042', originalFileName: 'IMG_4.JPG', sortOrder: 4, sha256: 'h4', tf: 'T', imageType: 'Bokeh', bokehStrength: 'Weak', bokehSource: 'Optical', exif: okExif },
  { id: 'i5', setId: 'Set0042', originalFileName: 'IMG_5.JPG', sortOrder: 5, sha256: 'h5', tf: 'F', imageType: 'SubjectMotion', exif: okExif }
];
const wfReady = computeCollectorWorkflowState(plantSet, validImgs, []);
assert.equal(wfReady.readyToSubmit, true);
assert.equal(wfReady.currentStep, 6);
assert.equal(wfReady.flaggedItems.length, 0);

// AI uncertainty flag -> non-reshoot review item; Send to QA escalation preserves readiness
const imgsWithAiUncertain = validImgs.map((im, idx) => (
  idx === 1
    ? {
        ...im,
        aiAnalysis: {
          needsManualReview: true,
          confidence: 0.61,
          complianceFlags: ['low_confidence_review'],
          rationale: 'Soft background blur might also be mild motion.'
        }
      }
    : im
));
const wfUncertain = computeCollectorWorkflowState(plantSet, imgsWithAiUncertain, []);
assert.equal(wfUncertain.flaggedItems.length, 1);
assert.equal(wfUncertain.flaggedItems[0].severity, 'review');
assert.equal(wfUncertain.flaggedItems[0].suggestedAction, 'send_to_qa');
assert.equal(wfUncertain.unresolvedReviewFlags.length, 1);
assert.equal(wfUncertain.readyToSubmit, true); // Uncertain AI does not mark Needs Reshoot or block intentional blur

const imgsEscalated = imgsWithAiUncertain.map((im, idx) => (idx === 1 ? { ...im, collectorEscalatedToQa: true } : im));
const wfEscalated = computeCollectorWorkflowState(plantSet, imgsEscalated, []);
assert.equal(wfEscalated.unresolvedReviewFlags.length, 0);
assert.equal(wfEscalated.flaggedItems[0].escalatedToQa, true);

// HEIC or missing Bokeh strength MUST block Step 6 submission
const imgsBlocked = validImgs.map((im, idx) => (idx === 3 ? { ...im, bokehStrength: null } : im));
const wfBlocked = computeCollectorWorkflowState(plantSet, imgsBlocked, []);
assert.equal(wfBlocked.readyToSubmit, false);
assert.equal(wfBlocked.blockingFlags.length, 1);
assert.equal(wfBlocked.currentStep, 5);

// Step 7 status badges: Submitted for QA vs Queued for upload
const wfSubmitted = computeCollectorWorkflowState({ ...plantSet, submissionStatus: 'Submitted for QA' }, validImgs, []);
assert.equal(wfSubmitted.currentStep, 7);
assert.equal(wfSubmitted.stepStatuses[6].status, 'done');

const wfQueued = computeCollectorWorkflowState({ ...plantSet, submissionStatus: 'Queued for upload' }, validImgs, []);
assert.equal(wfQueued.currentStep, 7);
assert.equal(wfQueued.stepStatuses[6].status, 'warn');
console.log('[PASS] Test 3: 7-Step Collector Workflow, intentional blur pass, AI Send-to-QA escalation & blocker enforcement.');

// =========================================================================
// 4. Storage Fallback Path & Dual Raw + _thumbs Upload Verification
// =========================================================================
const legacyUploadedPhoneImg = {
  id: 'img_mxeicalr_3fb3a8fc34bb1caf',
  setId: 'Set0001',
  originalFileName: 'IMG_4245.jpeg',
  storagePath: null
};
assert.equal(
  resolveImageStoragePath('default', legacyUploadedPhoneImg),
  'default/Set0001/img_mxeicalr_3fb3a8fc34bb1caf_IMG_4245.jpeg'
);
assert.equal(
  buildOriginalStoragePath('default', legacyUploadedPhoneImg),
  'default/Set0001/img_mxeicalr_3fb3a8fc34bb1caf_IMG_4245.jpeg'
);
assert.equal(
  buildThumbStoragePath('default', legacyUploadedPhoneImg),
  'default/_thumbs/img_mxeicalr_3fb3a8fc34bb1caf.jpg'
);
assert.equal(
  resolveThumbStoragePath('default', legacyUploadedPhoneImg),
  'default/_thumbs/img_mxeicalr_3fb3a8fc34bb1caf.jpg'
);

const postedStoragePaths = [];
const upsertedImagesPayloads = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('/storage/v1/object/')) {
    postedStoragePaths.push(u.split('/storage/v1/object/')[1]);
    return { ok: true, status: 200, async text() { return 'ok'; } };
  }
  if (u.includes('/rest/v1/aces_images')) {
    upsertedImagesPayloads.push(...JSON.parse(init.body));
    return { ok: true, status: 201, async text() { return ''; } };
  }
  return { ok: true, status: 201, async text() { return ''; } };
};

try {
  const rawBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
  const thumbDataUrl = 'data:image/jpeg;base64,/9j/2w==';
  const pushRes = await pushWorkspaceToSupabase({
    url: 'https://demo.supabase.co',
    anonKey: 'anon-key',
    workspaceId: 'default',
    sets: [plantSet],
    images: [validImgs[0]],
    rawBuffersByImageId: new Map([['i1', rawBytes.buffer]]),
    thumbnailsByImageId: new Map([['i1', thumbDataUrl]]),
    uploadOriginals: true,
    uploadThumbnails: true,
    onlySetIds: ['Set0042'],
    strictStorage: true
  });

  assert.equal(pushRes.storageUploaded, 1);
  assert.ok(postedStoragePaths.includes('aces-originals/default/Set0042/i1_IMG_1.JPG'));
  assert.ok(postedStoragePaths.includes('aces-originals/default/_thumbs/i1.jpg'));
  assert.equal(upsertedImagesPayloads[0].payload.storagePath, 'default/Set0042/i1_IMG_1.JPG');
  assert.equal(upsertedImagesPayloads[0].payload.thumbStoragePath, 'default/_thumbs/i1.jpg');

  // Strict storage failure must throw so UI stays Queued for upload
  globalThis.fetch = async (url) => {
    if (String(url).includes('/storage/v1/object/')) return { ok: false, status: 500, async text() { return 'err'; } };
    return { ok: true, status: 200, async text() { return ''; } };
  };
  await assert.rejects(
    () =>
      pushWorkspaceToSupabase({
        url: 'https://demo.supabase.co',
        anonKey: 'anon-key',
        workspaceId: 'default',
        sets: [plantSet],
        images: [validImgs[0]],
        rawBuffersByImageId: new Map([['i1', rawBytes.buffer]]),
        uploadOriginals: true,
        onlySetIds: ['Set0042'],
        strictStorage: true
      }),
    /Storage upload failed/
  );
  console.log('[PASS] Test 4: Legacy storagePath resolution, dual raw/_thumbs Storage upload & strict failure rejection.');
} finally {
  globalThis.fetch = origFetch;
}

console.log('ALL ADMIN AUTH, WORKFLOW & CLOUD PREVIEW TESTS PASSED.');
