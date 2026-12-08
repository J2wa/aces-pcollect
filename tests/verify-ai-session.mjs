import assert from 'node:assert/strict';

import geminiHandler from '../api/gemini-analyze.js';
import {
  applyAiResultToImageRecord,
  buildGeminiPromptText,
  validateAndNormalizeAiResult
} from '../js/gemini-client.js';
import {
  downloadOriginalFromSupabaseStorage,
  pushWorkspaceToSupabase
} from '../js/supabase-client.js';

function makeMockRes() {
  const res = {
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
  return res;
}

console.log('--- Running ACES v3 AI & Session Auto-Upload Verification Suite ---');

// =========================================================================
// 1. validateAndNormalizeAiResult & applyAiResultToImageRecord Rules
// =========================================================================
const baseExif = {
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

const sampleImg = {
  id: 'img_ai_1',
  setId: 'Set0100',
  originalFileName: 'IMG_1001.JPG',
  byteLength: 512345,
  sha256: 'deadbeef1234567890abcdef',
  tf: 'F',
  imageType: 'Defocus',
  qaStatus: 'Internally Approved',
  qcStatus: 'Pass',
  revision: 2,
  exif: baseExif
};

// 1a. Reject 'Architecture' as clientSubject -> hold for clarification & flag manual review
const archAi = validateAndNormalizeAiResult(
  {
    tf: 'T',
    imageType: 'Sharp',
    bokehStrength: 'Strong', // must be stripped on non-Bokeh!
    bokehSource: 'Software', // must be stripped on non-Bokeh!
    collectionBucket: 'Architecture',
    clientSubject: 'Architecture',
    lightingCategory: 'Daylight',
    confidence: 0.91,
    rationale: 'Glass building exterior.'
  },
  { setId: 'Set0100', collectionBucket: 'Architecture', subjectCategory: '', lightingCategory: 'Daylight' },
  baseExif
);
assert.equal(archAi.clientSubject, '');
assert.equal(archAi.bokehStrength, null);
assert.equal(archAi.bokehSource, null);
assert.equal(archAi.blurSeverity, 'Not Applicable');
assert.equal(archAi.blurExtent, 'Not Applicable');
assert.equal(archAi.needsManualReview, true);
assert.ok(archAi.complianceFlags.includes('architecture_clarification_required'));

const archUpdated = applyAiResultToImageRecord(
  { setId: 'Set0100', collectionBucket: 'Architecture', subjectCategory: '', lightingCategory: 'Daylight' },
  sampleImg,
  { model: 'gemini-2.5-flash', analysis: archAi }
);
assert.equal(archUpdated.sha256, 'deadbeef1234567890abcdef');
assert.equal(archUpdated.byteLength, 512345);
assert.equal(archUpdated.exif, baseExif);
assert.equal(archUpdated.bokehStrength, null);
assert.equal(archUpdated.qaStatus, 'Awaiting QA'); // Never auto-approves & reopens prior QA!
assert.equal(archUpdated.overrideSubject, null);

// 1b. Preserve Bokeh + T + Weak + Optical (never force Bokeh to F)
const bokehAi = validateAndNormalizeAiResult(
  {
    tf: 'T',
    imageType: 'Bokeh',
    bokehStrength: 'Weak',
    bokehSource: 'Optical',
    blurSeverity: 'Not Applicable',
    blurExtent: 'Local',
    collectionBucket: 'Plants',
    clientSubject: 'Plant',
    lightingCategory: 'Daylight',
    confidence: 0.94,
    rationale: 'Crisp foreground rose with optical shallow depth-of-field background bokeh.'
  },
  { setId: 'Set0101', collectionBucket: 'Plants', subjectCategory: 'Plant', lightingCategory: 'Daylight' },
  baseExif
);
assert.equal(bokehAi.tf, 'T');
assert.equal(bokehAi.imageType, 'Bokeh');
assert.equal(bokehAi.bokehStrength, 'Weak');
assert.equal(bokehAi.bokehSource, 'Optical');

// 1c. Clear Zoom stays Sharp + T + zoomUsedAtCapture=true (never mislabeled Zoom-blur)
const clearZoomAi = validateAndNormalizeAiResult(
  {
    tf: 'T',
    imageType: 'Sharp',
    zoomUsedAtCapture: true,
    collectionBucket: 'DistantViews',
    clientSubject: 'Distant',
    lightingCategory: 'Daylight',
    confidence: 0.89,
    rationale: '3x optical zoom sharp distant mountain crest.'
  },
  {},
  baseExif
);
assert.equal(clearZoomAi.tf, 'T');
assert.equal(clearZoomAi.imageType, 'Sharp');
assert.equal(clearZoomAi.zoomUsedAtCapture, true);
assert.equal(clearZoomAi.blurSeverity, 'Not Applicable');

// 1d. Bystander in Vehicle image triggers consent flag while keeping Vehicle subject
const vehBystanderAi = validateAndNormalizeAiResult(
  {
    tf: 'F',
    imageType: 'SubjectMotion',
    blurSeverity: 'Moderate',
    blurExtent: 'Local',
    collectionBucket: 'Vehicles',
    clientSubject: 'Vehicle',
    lightingCategory: 'Daylight',
    hasIdentifiablePeople: true,
    identifiablePeopleCount: 2,
    confidence: 0.86,
    rationale: 'Moving scooter with 2 identifiable pedestrians near curb.'
  },
  { setId: 'Set0102', collectionBucket: 'Vehicles', subjectCategory: 'Vehicle', lightingCategory: 'Daylight' },
  baseExif
);
assert.equal(vehBystanderAi.collectionBucket, 'Vehicles');
assert.equal(vehBystanderAi.clientSubject, 'Vehicle');
assert.equal(vehBystanderAi.hasIdentifiablePeople, true);
assert.equal(vehBystanderAi.identifiablePeopleCount, 2);
assert.ok(vehBystanderAi.complianceFlags.includes('consent_verification_needed'));
assert.ok(buildGeminiPromptText({ setId: 'Set0102' }, baseExif).includes('Set0102'));
console.log('[PASS] Test 1: Gemini AI result normalization, Architecture hold, Bokeh T/Optical, clear Zoom, Bystander consent, and EXIF/SHA immutability.');

// =========================================================================
// 2. api/gemini-analyze.js Handler Tests (405, 503, 400, 200 w/ mock fetch)
// =========================================================================
const origApiKey = process.env.GEMINI_API_KEY;
const origFetch = globalThis.fetch;

try {
  // 2a. 405 on GET
  const resGet = makeMockRes();
  await geminiHandler({ method: 'GET' }, resGet);
  assert.equal(resGet.statusCode, 405);
  assert.equal(resGet.body.ok, false);

  // 2b. 503 when GEMINI_API_KEY unset
  delete process.env.GEMINI_API_KEY;
  const resUnset = makeMockRes();
  await geminiHandler({ method: 'POST', body: { imageBase64: 'AAAA', mimeType: 'image/jpeg' } }, resUnset);
  assert.equal(resUnset.statusCode, 503);
  assert.equal(resUnset.body.ok, false);
  assert.equal(resUnset.body.configured, false);

  // 2c. 400 when key set & invalid input
  process.env.GEMINI_API_KEY = 'fake-test-key-never-logged';
  const resBad = makeMockRes();
  await geminiHandler({ method: 'POST', body: { imageBase64: '', mimeType: 'text/plain' } }, resBad);
  assert.equal(resBad.statusCode, 400);
  assert.equal(resBad.body.ok, false);

  // 2d. 200 with mocked Gemini REST API returning Architecture -> sanitized server-side
  globalThis.fetch = async (url, init) => {
    assert.ok(String(url).includes('generativelanguage.googleapis.com'));
    assert.equal(init.headers['x-goog-api-key'], 'fake-test-key-never-logged');
    return {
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
                      tf: 'F',
                      imageType: 'CameraMotion',
                      bokehStrength: 'Weak',
                      bokehSource: 'Optical',
                      blurSeverity: 'Moderate',
                      blurExtent: 'Global',
                      collectionBucket: 'Architecture',
                      clientSubject: 'Architecture',
                      lightingCategory: 'Indoor',
                      zoomUsedAtCapture: false,
                      hasIdentifiablePeople: false,
                      identifiablePeopleCount: 0,
                      hasIdentifiablePets: false,
                      needsManualReview: false,
                      borderline: false,
                      confidence: 0.88,
                      complianceFlags: [],
                      rationale: 'Lobby ceiling camera shake.'
                    })
                  }
                ]
              }
            }
          ]
        };
      }
    };
  };

  const resOk = makeMockRes();
  await geminiHandler(
    {
      method: 'POST',
      body: {
        imageBase64: 'data:image/jpeg;base64,/9j/4AAQ',
        mimeType: 'image/jpeg',
        model: 'gemini-2.5-flash',
        setContext: { collectionBucket: 'Architecture', subjectCategory: '' },
        exifSummary: baseExif
      }
    },
    resOk
  );
  assert.equal(resOk.statusCode, 200);
  assert.equal(resOk.body.ok, true);
  assert.equal(resOk.body.model, 'gemini-3.5-flash-lite');
  assert.equal(resOk.body.analysis.clientSubject, '');
  assert.equal(resOk.body.analysis.bokehStrength, null);
  assert.equal(resOk.body.analysis.needsManualReview, true);
  assert.ok(resOk.body.analysis.complianceFlags.includes('architecture_clarification_required'));
  console.log('[PASS] Test 2: api/gemini-analyze.js handler (405, 503 unconfigured, 400 validation, 200 server sanitization).');
} finally {
  globalThis.fetch = origFetch;
  if (origApiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = origApiKey;
}

// =========================================================================
// 3. End-Session Auto-Upload & Remote Original Download via Mocked Fetch
// =========================================================================
const recordedCalls = [];
const storedBlobs = new Map();

globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  recordedCalls.push({ url: u, method: init.method || 'GET', body: init.body });

  if (u.includes('/storage/v1/object/') && init.method === 'POST') {
    const keyPart = u.split('/storage/v1/object/')[1];
    storedBlobs.set(keyPart, init.body);
    return { ok: true, status: 200, async text() { return 'ok'; } };
  }
  if (u.includes('/storage/v1/object/') && (init.method || 'GET') === 'GET') {
    const keyPart = u.split('/storage/v1/object/')[1];
    const buf = storedBlobs.get(keyPart);
    if (!buf) return { ok: false, status: 404 };
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      }
    };
  }
  if (u.includes('/rest/v1/')) {
    return { ok: true, status: 201, async text() { return ''; } };
  }
  return { ok: false, status: 404, async text() { return 'not found'; } };
};

try {
  const rawJpgBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x04, 0x45, 0x78, 0xff, 0xd9]);
  const consentPngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]);

  const s1 = { setId: 'Set0201', collectionBucket: 'FoodDaily', subjectCategory: 'DailyObject', lightingCategory: 'Indoor', deviceId: 'D01' };
  const sOther = { setId: 'Set0202', collectionBucket: 'Plants', subjectCategory: 'Plant', lightingCategory: 'Daylight', deviceId: 'D02' };

  const imgSession = {
    id: 'img_sess_1',
    setId: 'Set0201',
    originalFileName: 'IMG_SESS_1.JPG',
    sha256: 'abc123',
    qaStatus: 'Awaiting QA',
    exif: baseExif
  };
  const imgOther = {
    id: 'img_other_2',
    setId: 'Set0202',
    originalFileName: 'IMG_OTHER_2.JPG',
    sha256: 'def456',
    qaStatus: 'Internally Approved',
    exif: baseExif
  };
  const consentSession = {
    id: 'con_sess_1',
    participantId: 'P-901',
    consentCategory: 'Person',
    setId: 'Set0201',
    setIds: ['Set0201'],
    pngBuffer: consentPngBytes.buffer
  };

  const sessionHistory = [
    {
      id: 'sess_live_1',
      collectorId: 'Collector-1',
      deviceId: 'D01',
      collectionBucket: 'FoodDaily',
      setIds: ['Set0201'],
      uploadedForQa: true
    }
  ];

  const pushRes = await pushWorkspaceToSupabase({
    url: 'https://demo.supabase.co',
    anonKey: 'anon-demo-key',
    workspaceId: 'default',
    campaign: { totalTarget: 28000 },
    meta: { nextSetNumber: 203, usedSetIds: ['Set0201', 'Set0202'], retiredSetIds: [] },
    devices: [{ deviceId: 'D01', manufacturer: 'Apple', model: 'iPhone 15 Pro' }],
    sets: [s1, sOther],
    images: [imgSession, imgOther],
    consents: [consentSession],
    sessionHistory,
    rawBuffersByImageId: new Map([['img_sess_1', rawJpgBytes.buffer]]),
    uploadOriginals: true,
    uploadConsents: true,
    onlySetIds: ['Set0201'],
    strictStorage: true
  });

  assert.equal(pushRes.pushedSets, 1);
  assert.equal(pushRes.pushedImages, 1);
  assert.equal(pushRes.pushedConsents, 1);
  assert.equal(pushRes.storageUploaded, 1);
  assert.equal(pushRes.consentStorageUploaded, 1);
  const expectedPath = 'default/Set0201/img_sess_1_IMG_SESS_1.JPG';
  assert.equal(pushRes.storagePathsByImageId.img_sess_1, expectedPath);
  assert.equal(pushRes.consentPathsById.con_sess_1, 'default/consents/con_sess_1_P-901.png');

  const wsCall = recordedCalls.find((c) => c.url.includes('/rest/v1/aces_workspaces'));
  assert.ok(wsCall);
  const wsBody = JSON.parse(wsCall.body);
  assert.equal(wsBody[0].campaign.sessionHistory[0].id, 'sess_live_1');

  const imgCall = recordedCalls.find((c) => c.url.includes('/rest/v1/aces_images'));
  const imgBody = JSON.parse(imgCall.body);
  assert.equal(imgBody.length, 1);
  assert.equal(imgBody[0].payload.storagePath, expectedPath);

  const conCall = recordedCalls.find((c) => c.url.includes('/rest/v1/aces_consents'));
  const conBody = JSON.parse(conCall.body);
  assert.equal(conBody[0].payload.pngStoragePath, 'default/consents/con_sess_1_P-901.png');

  const downloaded = await downloadOriginalFromSupabaseStorage({
    url: 'https://demo.supabase.co',
    anonKey: 'anon-demo-key',
    objectPath: expectedPath
  });
  assert.ok(downloaded instanceof ArrayBuffer);
  assert.deepEqual(new Uint8Array(downloaded), rawJpgBytes);
  console.log('[PASS] Test 3: End-Session scoped push, sessionHistory persistence, Storage raw/consent uploads, storagePath stamp, and remote download.');
} finally {
  globalThis.fetch = origFetch;
}

console.log('ALL AI & SESSION AUTO-UPLOAD SCENARIOS PASSED.');
