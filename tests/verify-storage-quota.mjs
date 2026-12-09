import assert from 'node:assert/strict';
import configHandler from '../api/config.js';
import {
  DEFAULT_STORAGE_BLOCK_PCT,
  DEFAULT_STORAGE_WARN_PCT,
  DEFAULT_SUPABASE_STORAGE_LIMIT_MB,
  evaluateSupabaseStorageQuota,
  fetchSupabaseStorageUsage,
  isSupabaseStorageQuotaError,
  pushWorkspaceToSupabase
} from '../js/supabase-client.js';

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(k, v) {
      headers[String(k).toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

async function runTests() {
  console.log('--- Running Supabase Storage Quota Warning & Upload Stop Verification ---');

  // -------------------------------------------------------------------------
  // Test 1: evaluateSupabaseStorageQuota status transitions & batch overflow
  // -------------------------------------------------------------------------
  const unconf = evaluateSupabaseStorageQuota({ configured: false });
  assert.equal(unconf.configured, false);
  assert.equal(unconf.status, 'unconfigured');
  assert.equal(unconf.isFull, false);
  assert.equal(unconf.uploadBlocked, false);

  const limit10Mb = 10 * 1024 * 1024;
  const okRes = evaluateSupabaseStorageQuota({
    usedBytes: 5 * 1024 * 1024,
    limitBytes: limit10Mb,
    warnPct: 80,
    blockPct: 95
  });
  assert.equal(okRes.status, 'ok');
  assert.equal(okRes.usedPct, 50);
  assert.equal(okRes.isNearFull, false);
  assert.equal(okRes.isFull, false);
  assert.equal(okRes.uploadBlocked, false);

  const warnRes = evaluateSupabaseStorageQuota({
    usedBytes: 8.2 * 1024 * 1024,
    limitBytes: limit10Mb,
    warnPct: 80,
    blockPct: 95
  });
  assert.equal(warnRes.status, 'warning');
  assert.equal(warnRes.isNearFull, true);
  assert.equal(warnRes.isFull, false);
  assert.equal(warnRes.uploadBlocked, false);
  assert.ok(warnRes.reason.includes('nearly full'));

  // Incoming batch pushing over 95% block limit must block without marking storage idle-full
  const incomingBlockRes = evaluateSupabaseStorageQuota({
    usedBytes: 8.5 * 1024 * 1024,
    pendingLocalBytes: 0.5 * 1024 * 1024,
    incomingBytes: 1.0 * 1024 * 1024,
    limitBytes: limit10Mb,
    warnPct: 80,
    blockPct: 95
  });
  assert.equal(incomingBlockRes.isFull, false);
  assert.equal(incomingBlockRes.wouldExceedOnIncoming, true);
  assert.equal(incomingBlockRes.uploadBlocked, true);
  assert.equal(incomingBlockRes.status, 'warning');

  const blockedRes = evaluateSupabaseStorageQuota({
    usedBytes: 9.6 * 1024 * 1024,
    limitBytes: limit10Mb,
    warnPct: 80,
    blockPct: 95
  });
  assert.equal(blockedRes.status, 'blocked');
  assert.equal(blockedRes.isFull, true);
  assert.equal(blockedRes.uploadBlocked, true);

  const serverFullRes = evaluateSupabaseStorageQuota({
    usedBytes: 1 * 1024 * 1024,
    limitBytes: limit10Mb,
    serverReportedFull: true
  });
  assert.equal(serverFullRes.status, 'blocked');
  assert.equal(serverFullRes.isFull, true);
  assert.equal(serverFullRes.uploadBlocked, true);

  // Freed space recovers to healthy status
  const freedRes = evaluateSupabaseStorageQuota({
    usedBytes: 4 * 1024 * 1024,
    limitBytes: limit10Mb,
    serverReportedFull: false
  });
  assert.equal(freedRes.status, 'ok');
  assert.equal(freedRes.uploadBlocked, false);

  console.log('[PASS] Test 1: evaluateSupabaseStorageQuota transitions & incoming-batch block verified.');

  // -------------------------------------------------------------------------
  // Test 2: isSupabaseStorageQuotaError detection vs generic server errors
  // -------------------------------------------------------------------------
  assert.equal(isSupabaseStorageQuotaError(507, 'Insufficient Storage'), true);
  assert.equal(isSupabaseStorageQuotaError(402, 'Payment Required'), true);
  assert.equal(isSupabaseStorageQuotaError(413, 'Payload exceeds storage quota limit'), true);
  assert.equal(isSupabaseStorageQuotaError(413, 'Single object size too large'), false);
  assert.equal(isSupabaseStorageQuotaError(400, '{"statusCode":"403","error":"Storage quota exceeded"}'), true);
  assert.equal(isSupabaseStorageQuotaError(500, 'err'), false);

  console.log('[PASS] Test 2: isSupabaseStorageQuotaError classification verified.');

  // -------------------------------------------------------------------------
  // Test 3: fetchSupabaseStorageUsage 3-tier resolution (RPC -> Storage BFS -> Metadata fallback)
  // -------------------------------------------------------------------------
  const origFetch = globalThis.fetch;
  try {
    // 3a. Tier 1: RPC fast path
    globalThis.fetch = async (url) => {
      if (String(url).includes('/rest/v1/rpc/aces_storage_usage')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return [{ total_bytes: 85 * 1024 * 1024, object_count: 14 }];
          }
        };
      }
      throw new Error(`Unexpected URL ${url}`);
    };
    const rpcUsage = await fetchSupabaseStorageUsage({
      url: 'https://demo.supabase.co',
      anonKey: 'anon-key',
      limitMb: 100
    });
    assert.equal(rpcUsage.source, 'rpc');
    assert.equal(rpcUsage.objectCount, 14);
    assert.equal(rpcUsage.status, 'warning');
    assert.equal(rpcUsage.isNearFull, true);

    // 3b. Tier 2: Nested storage.list BFS across buckets
    globalThis.fetch = async (url, init = {}) => {
      const sUrl = String(url);
      if (sUrl.includes('/rest/v1/rpc/aces_storage_usage')) {
        return { ok: false, status: 404, async json() { return {}; } };
      }
      if (sUrl.includes('/storage/v1/object/list/aces-originals')) {
        const body = JSON.parse(init.body || '{}');
        if (body.prefix === '') {
          return {
            ok: true,
            status: 200,
            async json() {
              return [{ name: 'ws1', id: null }];
            }
          };
        }
        if (body.prefix === 'ws1') {
          return {
            ok: true,
            status: 200,
            async json() {
              return [
                { name: 'img1.jpg', id: 'id-1', metadata: { size: 9 * 1024 * 1024 } },
                { name: 'img2.jpg', id: 'id-2', metadata: { size: 512 * 1024 } }
              ];
            }
          };
        }
      }
      if (sUrl.includes('/storage/v1/object/list/aces-consents')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return [{ name: 'c1.png', id: 'c-1', metadata: { size: 256 * 1024 } }];
          }
        };
      }
      throw new Error(`Unexpected fetch ${sUrl}`);
    };
    const listUsage = await fetchSupabaseStorageUsage({
      url: 'https://demo.supabase.co',
      anonKey: 'anon-key',
      limitMb: 10
    });
    assert.equal(listUsage.source, 'storage-list');
    assert.equal(listUsage.objectCount, 3);
    assert.equal(listUsage.usedBytes, (9 * 1024 + 512 + 256) * 1024);
    assert.equal(listUsage.status, 'blocked');
    assert.equal(listUsage.uploadBlocked, true);

    // 3c. Tier 3: Metadata estimate fallback when RPC & storage list fail
    globalThis.fetch = async (url) => {
      const sUrl = String(url);
      if (sUrl.includes('/rest/v1/aces_images')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return [
              { id: 'i1', byte_length: '5000000', storage_path: 'default/Set0001/i1.jpg', thumb_path: null },
              { id: 'i2', byte_length: '4000000', storage_path: 'default/Set0001/i2.jpg', thumb_path: 'default/_thumbs/i2.jpg' },
              { id: 'i3', byte_length: '2000000', storage_path: null, thumb_path: null }
            ];
          }
        };
      }
      return { ok: false, status: 403, async json() { return {}; } };
    };
    const estUsage = await fetchSupabaseStorageUsage({
      url: 'https://demo.supabase.co',
      anonKey: 'anon-key',
      limitMb: 10,
      pendingLocalBytes: 2000000
    });
    assert.equal(estUsage.source, 'metadata-estimate');
    assert.equal(estUsage.objectCount, 2);
    assert.equal(estUsage.usedBytes, 9000000 + 45 * 1024);
    assert.equal(estUsage.status, 'blocked');

    console.log('[PASS] Test 3: fetchSupabaseStorageUsage 3-tier fallback verified.');

    // -------------------------------------------------------------------------
    // Test 4: pushWorkspaceToSupabase pre-flight block & mid-batch abort
    // -------------------------------------------------------------------------
    let networkCalls = 0;
    globalThis.fetch = async () => {
      networkCalls++;
      return { ok: true, status: 201, async text() { return ''; } };
    };

    const dummyImgs = [
      { id: 'img1', setId: 'Set0001', originalFileName: 'a.jpg', byteLength: 500 },
      { id: 'img2', setId: 'Set0001', originalFileName: 'b.jpg', byteLength: 500 }
    ];
    const dummyRaw = new Map([
      ['img1', new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer],
      ['img2', new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer]
    ]);

    await assert.rejects(
      () =>
        pushWorkspaceToSupabase({
          url: 'https://demo.supabase.co',
          anonKey: 'anon-key',
          sets: [{ setId: 'Set0001', deviceId: 'D01' }],
          images: dummyImgs,
          rawBuffersByImageId: dummyRaw,
          uploadOriginals: true,
          storageStatus: blockedRes
        }),
      (err) => err?.code === 'SUPABASE_STORAGE_FULL' && err?.storageFull === true
    );
    assert.equal(networkCalls, 0, 'Pre-flight blocked push must not issue any upload request');

    const storageCalls = [];
    globalThis.fetch = async (url) => {
      storageCalls.push(String(url));
      if (String(url).includes('/storage/v1/object/')) {
        return {
          ok: false,
          status: 507,
          async text() {
            return 'Insufficient Storage: bucket quota exceeded';
          }
        };
      }
      return { ok: true, status: 201, async text() { return ''; } };
    };

    await assert.rejects(
      () =>
        pushWorkspaceToSupabase({
          url: 'https://demo.supabase.co',
          anonKey: 'anon-key',
          sets: [{ setId: 'Set0001', deviceId: 'D01' }],
          images: dummyImgs,
          consents: [{ id: 'c1', participantId: 'P1', setId: 'Set0001', pngBuffer: new Uint8Array([1, 2, 3]) }],
          rawBuffersByImageId: dummyRaw,
          uploadOriginals: true,
          uploadConsents: true,
          strictStorage: false
        }),
      (err) => err?.code === 'SUPABASE_STORAGE_FULL' && err?.storageFull === true
    );
    assert.equal(storageCalls.length, 1, 'Must break immediately after first HTTP 507 quota response');

    console.log('[PASS] Test 4: pushWorkspaceToSupabase pre-flight block & mid-batch stop verified.');
  } finally {
    globalThis.fetch = origFetch;
  }

  // -------------------------------------------------------------------------
  // Test 5: api/config.js default and env-override storage settings
  // -------------------------------------------------------------------------
  const prevLim = process.env.SUPABASE_STORAGE_LIMIT_MB;
  const prevWarn = process.env.SUPABASE_STORAGE_WARN_PCT;
  const prevBlk = process.env.SUPABASE_STORAGE_BLOCK_PCT;
  try {
    delete process.env.SUPABASE_STORAGE_LIMIT_MB;
    delete process.env.SUPABASE_STORAGE_WARN_PCT;
    delete process.env.SUPABASE_STORAGE_BLOCK_PCT;
    const res1 = createMockRes();
    configHandler({}, res1);
    assert.equal(res1.body.supabaseStorageLimitMb, DEFAULT_SUPABASE_STORAGE_LIMIT_MB);
    assert.equal(res1.body.supabaseStorageWarnPct, DEFAULT_STORAGE_WARN_PCT);
    assert.equal(res1.body.supabaseStorageBlockPct, DEFAULT_STORAGE_BLOCK_PCT);

    process.env.SUPABASE_STORAGE_LIMIT_MB = '2048';
    process.env.SUPABASE_STORAGE_WARN_PCT = '75';
    process.env.SUPABASE_STORAGE_BLOCK_PCT = '90';
    const res2 = createMockRes();
    configHandler({}, res2);
    assert.equal(res2.body.supabaseStorageLimitMb, 2048);
    assert.equal(res2.body.supabaseStorageWarnPct, 75);
    assert.equal(res2.body.supabaseStorageBlockPct, 90);

    console.log('[PASS] Test 5: api/config.js storage limit & threshold env configuration verified.');
  } finally {
    if (prevLim === undefined) delete process.env.SUPABASE_STORAGE_LIMIT_MB;
    else process.env.SUPABASE_STORAGE_LIMIT_MB = prevLim;
    if (prevWarn === undefined) delete process.env.SUPABASE_STORAGE_WARN_PCT;
    else process.env.SUPABASE_STORAGE_WARN_PCT = prevWarn;
    if (prevBlk === undefined) delete process.env.SUPABASE_STORAGE_BLOCK_PCT;
    else process.env.SUPABASE_STORAGE_BLOCK_PCT = prevBlk;
  }

  console.log('ALL SUPABASE STORAGE QUOTA WARNING & BLOCK TESTS PASSED.');
}

runTests();
