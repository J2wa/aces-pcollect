// Zero-dependency Supabase PostgREST & Storage REST client using native fetch().

export const DEFAULT_SUPABASE_STORAGE_LIMIT_MB = 1024;
export const DEFAULT_STORAGE_WARN_PCT = 80;
export const DEFAULT_STORAGE_BLOCK_PCT = 95;

export async function fetchPublicVercelConfig() {
  try {
    const res = await fetch('./api/config', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data) {
      const limitRaw = Number(data.supabaseStorageLimitMb);
      const warnRaw = Number(data.supabaseStorageWarnPct);
      const blockRaw = Number(data.supabaseStorageBlockPct);
      const storageWarnPct = Number.isFinite(warnRaw) ? Math.min(98, Math.max(1, warnRaw)) : DEFAULT_STORAGE_WARN_PCT;
      const storageBlockPct = Number.isFinite(blockRaw)
        ? Math.min(100, Math.max(storageWarnPct + 1, blockRaw))
        : Math.min(100, Math.max(storageWarnPct + 1, DEFAULT_STORAGE_BLOCK_PCT));
      return {
        url: data.supabaseUrl ? String(data.supabaseUrl).replace(/\/+$/, '') : '',
        anonKey: data.supabaseAnonKey ? String(data.supabaseAnonKey) : '',
        geminiEnabled: Boolean(data.geminiEnabled),
        geminiModel: data.geminiModel || 'gemini-3.5-flash-lite',
        workspaceDomain: data.workspaceDomain || 'acesintelligence.xyz',
        workspacePasswordRequired: Boolean(data.workspacePasswordRequired),
        storageLimitMb: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : DEFAULT_SUPABASE_STORAGE_LIMIT_MB,
        storageWarnPct,
        storageBlockPct,
        source: 'vercel-env'
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function isSupabaseStorageQuotaError(status, responseText = '') {
  const code = Number(status) || 0;
  const text = String(responseText || '');
  if (code === 507 || code === 402) return true;
  if (code === 413 && /quota|storage|limit|space|exceeded|plan|billing|capacity/i.test(text)) {
    return true;
  }
  if (
    code >= 400 &&
    /storage\s*(quota|limit|full|capacity)|quota\s*(exceeded|limit|reached|full)|exceeded.*(storage|quota|limit)|insufficient\s*storage|out\s*of\s*(storage|space)|billing.*storage/i.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

function formatMbShort(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export function evaluateSupabaseStorageQuota({
  usedBytes = 0,
  limitBytes = DEFAULT_SUPABASE_STORAGE_LIMIT_MB * 1024 * 1024,
  incomingBytes = 0,
  pendingLocalBytes = 0,
  warnPct = DEFAULT_STORAGE_WARN_PCT,
  blockPct = DEFAULT_STORAGE_BLOCK_PCT,
  serverReportedFull = false,
  configured = true,
  objectCount = 0,
  source = 'storage-list',
  checkedAt = null,
  error = null
} = {}) {
  const safeWarnPct = Number.isFinite(Number(warnPct)) ? Math.min(98, Math.max(1, Number(warnPct))) : DEFAULT_STORAGE_WARN_PCT;
  const safeBlockPct = Number.isFinite(Number(blockPct))
    ? Math.min(100, Math.max(safeWarnPct + 1, Number(blockPct)))
    : Math.min(100, Math.max(safeWarnPct + 1, DEFAULT_STORAGE_BLOCK_PCT));
  const safeLimitBytes = Math.max(1024, Number(limitBytes) || DEFAULT_SUPABASE_STORAGE_LIMIT_MB * 1024 * 1024);
  const cloudUsedBytes = Math.max(0, Number(usedBytes) || 0);
  const queuedBytes = Math.max(0, Number(pendingLocalBytes) || 0);
  const addBytes = Math.max(0, Number(incomingBytes) || 0);

  const effectiveUsedBytes = cloudUsedBytes + queuedBytes;
  const projectedUsedBytes = effectiveUsedBytes + addBytes;
  const blockLimitBytes = Math.floor(safeLimitBytes * (safeBlockPct / 100));
  const remainingBytes = Math.max(0, safeLimitBytes - effectiveUsedBytes);
  const remainingBeforeBlockBytes = Math.max(0, blockLimitBytes - effectiveUsedBytes);
  const usedPct = Math.min(100, Number(((effectiveUsedBytes / safeLimitBytes) * 100).toFixed(1)));
  const projectedPct = Number(((projectedUsedBytes / safeLimitBytes) * 100).toFixed(1));

  const isConfigured = Boolean(configured);
  const isFull =
    isConfigured &&
    (Boolean(serverReportedFull) || effectiveUsedBytes >= blockLimitBytes || remainingBytes <= 0);
  const wouldExceedOnIncoming =
    isConfigured && addBytes > 0 && projectedUsedBytes > blockLimitBytes;
  const uploadBlocked = isFull || wouldExceedOnIncoming;
  const isNearFull = isConfigured && !isFull && usedPct >= safeWarnPct;

  let status = 'ok';
  if (!isConfigured) status = 'unconfigured';
  else if (isFull) status = 'blocked';
  else if (isNearFull || wouldExceedOnIncoming) status = 'warning';

  let reason = '';
  if (isFull) {
    reason = serverReportedFull
      ? 'Supabase rejected storage upload (bucket quota exceeded). Uploading more images has been stopped.'
      : `Supabase storage reached ${usedPct}% (${formatMbShort(effectiveUsedBytes)} / ${formatMbShort(safeLimitBytes)}). Uploading more images is disabled until space is freed.`;
  } else if (wouldExceedOnIncoming) {
    reason = `Adding ${formatMbShort(addBytes)} would push Supabase storage to ${projectedPct}% (limit stop at ${safeBlockPct}%). Only ${formatMbShort(remainingBeforeBlockBytes)} left before upload stop.`;
  } else if (isNearFull) {
    reason = `Supabase storage is nearly full (${usedPct}% used — ${formatMbShort(remainingBeforeBlockBytes)} remaining before upload stop at ${safeBlockPct}%).`;
  }

  return {
    configured: isConfigured,
    status,
    usedBytes: cloudUsedBytes,
    pendingLocalBytes: queuedBytes,
    effectiveUsedBytes,
    incomingBytes: addBytes,
    projectedUsedBytes,
    limitBytes: safeLimitBytes,
    blockLimitBytes,
    remainingBytes,
    remainingBeforeBlockBytes,
    usedPct,
    projectedPct,
    warnPct: safeWarnPct,
    blockPct: safeBlockPct,
    isNearFull,
    isFull,
    wouldExceedOnIncoming,
    uploadBlocked,
    serverReportedFull: Boolean(serverReportedFull),
    objectCount: Math.max(0, Number(objectCount) || 0),
    source,
    checkedAt,
    error: error || null,
    reason
  };
}

export async function fetchSupabaseStorageUsage({
  url,
  anonKey,
  limitMb = DEFAULT_SUPABASE_STORAGE_LIMIT_MB,
  warnPct = DEFAULT_STORAGE_WARN_PCT,
  blockPct = DEFAULT_STORAGE_BLOCK_PCT,
  fallbackLocalImages = [],
  pendingLocalBytes = 0,
  maxListFolders = 50
} = {}) {
  const baseUrl = String(url || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  const limitBytes = Math.max(1024, (Number(limitMb) > 0 ? Number(limitMb) : DEFAULT_SUPABASE_STORAGE_LIMIT_MB) * 1024 * 1024);
  const checkedAt = new Date().toISOString();

  if (!baseUrl || !key) {
    return evaluateSupabaseStorageQuota({
      configured: false,
      limitBytes,
      warnPct,
      blockPct,
      pendingLocalBytes,
      source: 'unconfigured',
      checkedAt
    });
  }

  let lastError = null;

  // Tier 1: Optional fast RPC (aces_storage_usage in supabase/schema.sql)
  try {
    const rpcRes = await fetch(`${baseUrl}/rest/v1/rpc/aces_storage_usage`, {
      method: 'POST',
      headers: buildHeaders(key),
      body: '{}'
    });
    if (rpcRes.ok) {
      const rpcJson = await rpcRes.json().catch(() => null);
      const row = Array.isArray(rpcJson) ? rpcJson[0] : rpcJson;
      if (row && (row.total_bytes !== undefined || row.totalBytes !== undefined)) {
        return evaluateSupabaseStorageQuota({
          usedBytes: Number(row.total_bytes ?? row.totalBytes) || 0,
          limitBytes,
          pendingLocalBytes,
          warnPct,
          blockPct,
          configured: true,
          objectCount: Number(row.object_count ?? row.objectCount) || 0,
          source: 'rpc',
          checkedAt
        });
      }
    }
  } catch (err) {
    lastError = err?.message || 'RPC check failed';
  }

  // Tier 2: Breadth-first Storage list scan across ACES buckets
  try {
    let totalBytes = 0;
    let objectCount = 0;
    let folderCalls = 0;
    let truncated = false;
    let listFailed = false;

    for (const bucket of ['aces-originals', 'aces-consents']) {
      if (truncated || listFailed) break;
      const queue = [''];
      while (queue.length > 0) {
        if (folderCalls >= maxListFolders) {
          truncated = true;
          break;
        }
        const prefix = queue.shift();
        let offset = 0;
        while (true) {
          if (folderCalls >= maxListFolders) {
            truncated = true;
            break;
          }
          folderCalls++;
          const listRes = await fetch(`${baseUrl}/storage/v1/object/list/${bucket}`, {
            method: 'POST',
            headers: buildHeaders(key),
            body: JSON.stringify({
              prefix,
              limit: 1000,
              offset,
              sortBy: { column: 'name', order: 'asc' }
            })
          });
          if (!listRes.ok) {
            listFailed = true;
            lastError = `Storage list HTTP ${listRes.status}`;
            break;
          }
          const items = await listRes.json().catch(() => null);
          if (!Array.isArray(items)) {
            listFailed = true;
            break;
          }
          for (const item of items) {
            if (!item || !item.name || item.name === '.emptyFolderPlaceholder') continue;
            if (item.id === null || item.id === undefined) {
              const subPrefix = prefix ? `${prefix}/${item.name}` : item.name;
              queue.push(subPrefix);
            } else {
              totalBytes += Math.max(0, Number(item.metadata?.size) || 0);
              objectCount++;
            }
          }
          if (items.length < 1000) break;
          offset += items.length;
        }
        if (listFailed || truncated) break;
      }
    }

    if (!listFailed && !truncated) {
      return evaluateSupabaseStorageQuota({
        usedBytes: totalBytes,
        limitBytes,
        pendingLocalBytes,
        warnPct,
        blockPct,
        configured: true,
        objectCount,
        source: 'storage-list',
        checkedAt
      });
    }
  } catch (err) {
    lastError = err?.message || 'Storage list failed';
  }

  // Tier 3: Remote PostgREST aces_images estimate -> local fallback estimate
  let estimatedBytes = 0;
  let estimatedCount = 0;
  let gotRemoteRows = false;
  try {
    const qRes = await fetch(
      `${baseUrl}/rest/v1/aces_images?select=id,byte_length:payload->>byteLength,storage_path:payload->>storagePath,thumb_path:payload->>thumbStoragePath`,
      { method: 'GET', headers: buildHeaders(key) }
    );
    if (qRes.ok) {
      const rows = await qRes.json().catch(() => []);
      if (Array.isArray(rows)) {
        gotRemoteRows = true;
        for (const r of rows) {
          if (r?.storage_path) {
            estimatedBytes += Math.max(0, Number(r.byte_length) || 0);
            estimatedCount++;
          }
          if (r?.thumb_path) {
            estimatedBytes += 45 * 1024;
          }
        }
      }
    } else {
      lastError = `Image table query HTTP ${qRes.status}`;
    }
  } catch (err) {
    lastError = err?.message || 'Remote estimate unavailable';
  }

  if (!gotRemoteRows && Array.isArray(fallbackLocalImages)) {
    for (const im of fallbackLocalImages) {
      if (im && !im.superseded && !im.isTestFixture && im.storagePath) {
        estimatedBytes += Math.max(0, Number(im.byteLength) || 0);
        estimatedCount++;
        if (im.thumbStoragePath) estimatedBytes += 45 * 1024;
      }
    }
  }

  return evaluateSupabaseStorageQuota({
    usedBytes: estimatedBytes,
    limitBytes,
    pendingLocalBytes,
    warnPct,
    blockPct,
    configured: true,
    objectCount: estimatedCount,
    source: 'metadata-estimate',
    checkedAt,
    error: gotRemoteRows ? null : lastError
  });
}

function buildHeaders(anonKey, extra = {}) {
  return {
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
    'Content-Type': 'application/json',
    ...extra
  };
}

export async function testSupabaseConnection({ url, anonKey }) {
  const baseUrl = String(url || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!baseUrl || !key) {
    return { ok: false, status: 'Not Configured', detail: 'Enter Supabase Project URL and Anon Key.' };
  }

  try {
    const res = await fetch(`${baseUrl}/rest/v1/aces_devices?select=device_id&limit=1`, {
      method: 'GET',
      headers: buildHeaders(key)
    });

    if (res.ok) {
      return { ok: true, status: 'Connected & Schema Ready', detail: 'Verified aces_devices table via PostgREST.' };
    }
    const text = await res.text();
    if (res.status === 404 || text.includes('PGRST205') || text.includes('does not exist')) {
      return {
        ok: false,
        status: 'Connected (Missing Schema)',
        detail: 'Supabase reachable, but ACES tables are not yet created. Run supabase/schema.sql in Supabase SQL Editor.'
      };
    }
    return {
      ok: false,
      status: `HTTP ${res.status}`,
      detail: text.slice(0, 180) || 'Authentication or CORS error.'
    };
  } catch (err) {
    return {
      ok: false,
      status: 'Offline / Unreachable',
      detail: err.message
    };
  }
}

async function upsertRest(baseUrl, key, table, rows, onConflict) {
  if (!rows || rows.length === 0) return;
  const query = onConflict ? `?on_conflict=${encodeURIComponent(onConflict)}` : '';
  const res = await fetch(`${baseUrl}/rest/v1/${table}${query}`, {
    method: 'POST',
    headers: buildHeaders(key, {
      Prefer: 'resolution=merge-duplicates,return=minimal'
    }),
    body: JSON.stringify(rows)
  });
  if (!res.ok) {
    const msg = await res.text();
    throw new Error(`Supabase ${table} upsert failed (${res.status}): ${msg.slice(0, 180)}`);
  }
}

async function selectRest(baseUrl, key, table, workspaceId) {
  const filter = workspaceId ? `?workspace_id=eq.${encodeURIComponent(workspaceId)}&select=*` : '?select=*';
  const res = await fetch(`${baseUrl}/rest/v1/${table}${filter}`, {
    method: 'GET',
    headers: buildHeaders(key)
  });
  if (!res.ok) {
    const msg = await res.text();
    throw new Error(`Supabase ${table} fetch failed (${res.status}): ${msg.slice(0, 180)}`);
  }
  return res.json();
}

function encodeStoragePath(objectPath) {
  return String(objectPath || '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export function buildOriginalStoragePath(workspaceId = 'default', img) {
  const safeName = String(img?.originalFileName || 'photo.jpg').replace(/[\\/]+/g, '_');
  return `${workspaceId || 'default'}/${img?.setId || 'Unassigned'}/${img?.id || 'img'}_${safeName}`;
}

export function buildThumbStoragePath(workspaceId = 'default', img) {
  return `${workspaceId || 'default'}/_thumbs/${img?.id || 'img'}.jpg`;
}

export function resolveImageStoragePath(workspaceId = 'default', img) {
  return img?.storagePath || buildOriginalStoragePath(workspaceId, img);
}

export function resolveThumbStoragePath(workspaceId = 'default', img) {
  return img?.thumbStoragePath || buildThumbStoragePath(workspaceId, img);
}

function dataUrlToUint8Array(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const idx = dataUrl.indexOf(',');
  const b64 = idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
  if (!b64) return null;
  try {
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(b64, 'base64'));
    }
  } catch {
    return null;
  }
  return null;
}

export async function pushWorkspaceToSupabase({
  url,
  anonKey,
  workspaceId = 'default',
  campaign,
  governance,
  meta,
  devices = [],
  allocations = [],
  sets = [],
  images = [],
  consents = [],
  deliveryRevisions = [],
  conflicts = [],
  sessionHistory = null,
  rawBuffersByImageId = new Map(),
  thumbnailsByImageId = new Map(),
  uploadOriginals = false,
  uploadThumbnails = true,
  uploadConsents = false,
  onlySetIds = null,
  strictStorage = false,
  includeWorkspaceMeta = true,
  storageStatus = null,
  onProgress = null
}) {
  const baseUrl = String(url || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!baseUrl || !key) throw new Error('Supabase URL and Anon Key are required.');

  const emitProgress = (payload) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress(payload);
      } catch {
        // Never allow UI progress handler errors to break sync
      }
    }
  };

  const scopedSetIds = onlySetIds && (Array.isArray(onlySetIds) ? onlySetIds.length > 0 : onlySetIds.size > 0)
    ? new Set(onlySetIds)
    : null;

  const targetSets = scopedSetIds
    ? sets.filter((s) => scopedSetIds.has(s.setId))
    : sets;
  const targetImages = scopedSetIds
    ? images.filter((i) => scopedSetIds.has(i.setId))
    : images;
  const targetConsents = scopedSetIds
    ? consents.filter((c) => scopedSetIds.has(c.setId) || (Array.isArray(c.setIds) && c.setIds.some((sid) => scopedSetIds.has(sid))))
    : consents;

  const origCandidates = uploadOriginals && rawBuffersByImageId && rawBuffersByImageId.size > 0
    ? targetImages.filter((img) => Boolean(rawBuffersByImageId.get(img.id)))
    : [];
  const thumbCandidates = uploadOriginals && uploadThumbnails && thumbnailsByImageId && thumbnailsByImageId.size > 0
    ? targetImages.filter((img) => {
        const b = dataUrlToUint8Array(thumbnailsByImageId.get(img.id));
        return Boolean(b && b.byteLength > 0);
      })
    : [];
  const consentCandidates = (uploadConsents || uploadOriginals)
    ? targetConsents.filter((c) => Boolean(c?.pngBuffer && c.pngBuffer.byteLength))
    : [];

  if (
    uploadOriginals &&
    (origCandidates.length > 0 || consentCandidates.length > 0) &&
    storageStatus?.uploadBlocked
  ) {
    const blockedErr = new Error(
      storageStatus.reason || 'Supabase storage is full — uploading more images has been stopped.'
    );
    blockedErr.code = 'SUPABASE_STORAGE_FULL';
    blockedErr.storageFull = true;
    throw blockedErr;
  }

  const totalSteps = origCandidates.length + thumbCandidates.length + consentCandidates.length + 1;
  let completedSteps = 0;

  let storageUploaded = 0;
  let consentStorageUploaded = 0;
  const storagePathsByImageId = {};
  const thumbPathsByImageId = {};
  const consentPathsById = {};
  const storageErrors = [];
  let storageFull = false;

  if (origCandidates.length > 0 && !storageFull) {
    let idx = 0;
    for (const img of origCandidates) {
      idx++;
      const buf = rawBuffersByImageId.get(img.id);
      if (!buf) continue;
      const label = img.deliveryFileName || img.originalFileName || img.id;
      emitProgress({
        phase: 'originals',
        current: completedSteps,
        total: totalSteps,
        phaseCurrent: idx,
        phaseTotal: origCandidates.length,
        label
      });
      const objectPath = buildOriginalStoragePath(workspaceId, img);
      const upRes = await fetch(`${baseUrl}/storage/v1/object/aces-originals/${encodeStoragePath(objectPath)}`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': img.exif?.format === 'HEIC' ? 'image/heic' : 'image/jpeg',
          'x-upsert': 'true'
        },
        body: buf
      });
      if (upRes.ok) {
        storageUploaded++;
        storagePathsByImageId[img.id] = objectPath;
      } else {
        const errText = typeof upRes.text === 'function' ? await upRes.text().catch(() => '') : '';
        const quotaHit = isSupabaseStorageQuotaError(upRes.status, errText);
        storageErrors.push({
          type: 'original',
          id: img.id,
          status: upRes.status,
          path: objectPath,
          quotaExceeded: quotaHit,
          message: errText.slice(0, 180)
        });
        if (quotaHit) {
          storageFull = true;
          break;
        }
      }
      completedSteps++;
      emitProgress({
        phase: 'originals',
        current: completedSteps,
        total: totalSteps,
        phaseCurrent: idx,
        phaseTotal: origCandidates.length,
        label
      });
    }
  }

  if (thumbCandidates.length > 0 && !storageFull) {
    let idx = 0;
    for (const img of thumbCandidates) {
      idx++;
      const thumbDataUrl = thumbnailsByImageId.get(img.id);
      const thumbBytes = dataUrlToUint8Array(thumbDataUrl);
      if (!thumbBytes || thumbBytes.byteLength === 0) continue;
      const label = img.deliveryFileName || img.originalFileName || img.id;
      emitProgress({
        phase: 'thumbnails',
        current: completedSteps,
        total: totalSteps,
        phaseCurrent: idx,
        phaseTotal: thumbCandidates.length,
        label
      });
      const tPath = buildThumbStoragePath(workspaceId, img);
      try {
        const tRes = await fetch(`${baseUrl}/storage/v1/object/aces-originals/${encodeStoragePath(tPath)}`, {
          method: 'POST',
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            'Content-Type': 'image/jpeg',
            'x-upsert': 'true'
          },
          body: thumbBytes
        });
        if (tRes.ok) {
          thumbPathsByImageId[img.id] = tPath;
        } else {
          const errText = typeof tRes.text === 'function' ? await tRes.text().catch(() => '') : '';
          if (isSupabaseStorageQuotaError(tRes.status, errText)) {
            storageFull = true;
            storageErrors.push({
              type: 'thumbnail',
              id: img.id,
              status: tRes.status,
              path: tPath,
              quotaExceeded: true,
              message: errText.slice(0, 180)
            });
            break;
          }
        }
      } catch {
        // Non-fatal: full original upload still enables thumbnail generation
      }
      completedSteps++;
      emitProgress({
        phase: 'thumbnails',
        current: completedSteps,
        total: totalSteps,
        phaseCurrent: idx,
        phaseTotal: thumbCandidates.length,
        label
      });
    }
  }

  if (consentCandidates.length > 0 && !storageFull) {
    let idx = 0;
    for (const c of consentCandidates) {
      idx++;
      const pngBuf = c?.pngBuffer;
      if (!pngBuf || !pngBuf.byteLength) continue;
      const label = c.participantId || c.id;
      emitProgress({
        phase: 'consents',
        current: completedSteps,
        total: totalSteps,
        phaseCurrent: idx,
        phaseTotal: consentCandidates.length,
        label
      });
      const safeParticipant = String(c.participantId || 'participant').replace(/[\\/]+/g, '_');
      const cPath = `${workspaceId}/consents/${c.id}_${safeParticipant}.png`;
      const bodyBytes = pngBuf instanceof Uint8Array ? pngBuf : new Uint8Array(pngBuf);
      const upRes = await fetch(`${baseUrl}/storage/v1/object/aces-consents/${encodeStoragePath(cPath)}`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': 'image/png',
          'x-upsert': 'true'
        },
        body: bodyBytes
      });
      if (upRes.ok) {
        consentStorageUploaded++;
        consentPathsById[c.id] = cPath;
      } else {
        const errText = typeof upRes.text === 'function' ? await upRes.text().catch(() => '') : '';
        const quotaHit = isSupabaseStorageQuotaError(upRes.status, errText);
        storageErrors.push({
          type: 'consent',
          id: c.id,
          status: upRes.status,
          path: cPath,
          quotaExceeded: quotaHit,
          message: errText.slice(0, 180)
        });
        if (quotaHit) {
          storageFull = true;
          break;
        }
      }
      completedSteps++;
      emitProgress({
        phase: 'consents',
        current: completedSteps,
        total: totalSteps,
        phaseCurrent: idx,
        phaseTotal: consentCandidates.length,
        label
      });
    }
  }

  if (storageFull) {
    const quotaErrInfo = storageErrors.find((e) => e.quotaExceeded) || storageErrors[0] || {};
    const quotaErr = new Error(
      `Supabase storage is full — uploading more images has been stopped (HTTP ${quotaErrInfo.status || 507}).`
    );
    quotaErr.code = 'SUPABASE_STORAGE_FULL';
    quotaErr.storageFull = true;
    quotaErr.httpStatus = quotaErrInfo.status || 507;
    throw quotaErr;
  }

  if (strictStorage && storageErrors.length > 0) {
    throw new Error(`Storage upload failed for ${storageErrors.length} file(s) (HTTP ${storageErrors[0].status}).`);
  }

  emitProgress({
    phase: 'metadata',
    current: completedSteps,
    total: totalSteps,
    phaseCurrent: 1,
    phaseTotal: 1,
    label: `Syncing ${targetSets.length} Set(s) & ${targetImages.length} record(s)`
  });

  if (includeWorkspaceMeta) {
    const hist = Array.isArray(sessionHistory)
      ? sessionHistory
      : (Array.isArray(campaign?.sessionHistory) ? campaign.sessionHistory : []);
    await upsertRest(baseUrl, key, 'aces_workspaces', [
      {
        workspace_id: workspaceId,
        campaign: { ...(campaign || {}), sessionHistory: hist },
        governance: governance || {},
        used_set_ids: meta?.usedSetIds || [],
        retired_set_ids: meta?.retiredSetIds || [],
        next_set_number: meta?.nextSetNumber || 1,
        updated_at: new Date().toISOString()
      }
    ], 'workspace_id');
  }

  await upsertRest(
    baseUrl,
    key,
    'aces_devices',
    devices.map((d) => ({
      workspace_id: workspaceId,
      device_id: d.deviceId,
      manufacturer: d.manufacturer,
      model: d.model,
      active: d.active !== false
    })),
    'workspace_id,device_id'
  );

  await upsertRest(
    baseUrl,
    key,
    'aces_allocations',
    allocations.map((a) => ({
      id: a.id,
      workspace_id: workspaceId,
      collector_id: a.collectorId,
      device_id: a.deviceId,
      bucket: a.bucket,
      start_number: a.startNumber,
      end_number: a.endNumber,
      next_number: a.nextNumber,
      batch_label: a.batchLabel,
      status: a.status || 'active',
      payload: a
    })),
    'id'
  );

  await upsertRest(
    baseUrl,
    key,
    'aces_sets',
    targetSets.map((s) => ({
      workspace_id: workspaceId,
      set_id: s.setId,
      collection_bucket: s.collectionBucket || null,
      subject_category: s.subjectCategory || '',
      lighting_category: s.lightingCategory || '',
      device_id: s.deviceId,
      is_draft: Boolean(s.isDraft),
      revision: Number(s.revision) || 1,
      payload: s,
      updated_at: s.updatedAt || new Date().toISOString()
    })),
    'workspace_id,set_id'
  );

  await upsertRest(
    baseUrl,
    key,
    'aces_images',
    targetImages.map((i) => {
      const recordedPath = storagePathsByImageId[i.id] || i.storagePath || null;
      const recordedThumbPath = thumbPathsByImageId[i.id] || i.thumbStoragePath || null;
      const nextPayload = {
        ...i,
        ...(recordedPath ? { storagePath: recordedPath } : {}),
        ...(recordedThumbPath ? { thumbStoragePath: recordedThumbPath } : {})
      };
      return {
        id: i.id,
        workspace_id: workspaceId,
        set_id: i.setId,
        sha256: i.sha256 || null,
        qa_status: i.qaStatus || i.qcStatus || 'Awaiting QA',
        client_status: i.clientStatus || 'Not Delivered',
        revision: Number(i.revision) || 1,
        payload: nextPayload,
        updated_at: new Date().toISOString()
      };
    }),
    'id'
  );

  await upsertRest(
    baseUrl,
    key,
    'aces_consents',
    targetConsents.map((c) => {
      const pngPath = consentPathsById[c.id] || c.pngStoragePath || null;
      return {
        id: c.id,
        workspace_id: workspaceId,
        participant_id: c.participantId || 'Participant',
        consent_category: c.consentCategory || 'Person',
        set_id: c.setId || (Array.isArray(c.setIds) ? c.setIds[0] : ''),
        signed_at: c.signedAt || new Date().toISOString(),
        payload: { ...c, pngBuffer: undefined, ...(pngPath ? { pngStoragePath: pngPath } : {}) }
      };
    }),
    'id'
  );

  if (!scopedSetIds) {
    await upsertRest(
      baseUrl,
      key,
      'aces_delivery_revisions',
      deliveryRevisions.map((r) => ({
        revision_id: r.revisionId,
        workspace_id: workspaceId,
        mode: r.mode,
        client_ready: Boolean(r.clientReady),
        archive_sha256: r.archiveSha256 || null,
        payload: r,
        created_at: r.createdAt || new Date().toISOString()
      })),
      'revision_id'
    );

    await upsertRest(
      baseUrl,
      key,
      'aces_conflicts',
      conflicts.map((c) => ({
        id: c.id,
        workspace_id: workspaceId,
        kind: c.kind,
        status: c.status || 'Open',
        payload: c
      })),
      'id'
    );
  }

  return {
    pushedSets: targetSets.length,
    pushedImages: targetImages.length,
    pushedConsents: targetConsents.length,
    storageUploaded,
    consentStorageUploaded,
    storagePathsByImageId,
    thumbPathsByImageId,
    consentPathsById,
    storageErrors,
    syncedAt: new Date().toISOString()
  };
}

export async function downloadOriginalFromSupabaseStorage({
  url,
  anonKey,
  objectPath,
  bucket = 'aces-originals'
}) {
  const baseUrl = String(url || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!baseUrl || !key || !objectPath) return null;

  try {
    const res = await fetch(`${baseUrl}/storage/v1/object/${bucket}/${encodeStoragePath(objectPath)}`, {
      method: 'GET',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`
      }
    });
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

export async function downloadConsentPngFromSupabaseStorage({ url, anonKey, objectPath }) {
  return downloadOriginalFromSupabaseStorage({
    url,
    anonKey,
    objectPath,
    bucket: 'aces-consents'
  });
}

export async function deleteImagesFromSupabase({
  url,
  anonKey,
  workspaceId = 'default',
  images = []
}) {
  if (!Array.isArray(images) || images.length === 0) {
    return { deletedIds: [], failedIds: [], storageDeletedCount: 0 };
  }
  const baseUrl = String(url || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!baseUrl || !key) throw new Error('Supabase URL and Anon Key are required.');

  const deletedIds = [];
  const failedIds = [];
  const storagePathSet = new Set();

  for (const img of images) {
    const id = img?.id;
    if (!id) continue;
    try {
      const delRowRes = await fetch(
        `${baseUrl}/rest/v1/aces_images?id=eq.${encodeURIComponent(id)}&workspace_id=eq.${encodeURIComponent(workspaceId)}`,
        {
          method: 'DELETE',
          headers: buildHeaders(key)
        }
      );
      if (delRowRes.ok || delRowRes.status === 404) {
        deletedIds.push(id);
      } else {
        failedIds.push(id);
      }
    } catch {
      failedIds.push(id);
    }

    const rawPath = resolveImageStoragePath(workspaceId, img);
    const thumbPath = resolveThumbStoragePath(workspaceId, img);
    if (rawPath) storagePathSet.add(rawPath);
    if (thumbPath) storagePathSet.add(thumbPath);
  }

  let storageDeletedCount = 0;
  const storagePaths = Array.from(storagePathSet);
  if (storagePaths.length > 0) {
    let batchOk = false;
    try {
      const batchRes = await fetch(`${baseUrl}/storage/v1/object/aces-originals`, {
        method: 'DELETE',
        headers: buildHeaders(key),
        body: JSON.stringify({ prefixes: storagePaths })
      });
      if (batchRes.ok) {
        batchOk = true;
        storageDeletedCount += storagePaths.length;
      }
    } catch {
      batchOk = false;
    }

    if (!batchOk) {
      for (const objPath of storagePaths) {
        try {
          const singleRes = await fetch(
            `${baseUrl}/storage/v1/object/aces-originals/${encodeStoragePath(objPath)}`,
            {
              method: 'DELETE',
              headers: {
                apikey: key,
                Authorization: `Bearer ${key}`
              }
            }
          );
          if (singleRes.ok || singleRes.status === 404) {
            storageDeletedCount++;
          }
        } catch {
          // Best-effort single object cleanup
        }
      }
    }
  }

  return { deletedIds, failedIds, storageDeletedCount };
}

export async function pullWorkspaceFromSupabase({ url, anonKey, workspaceId = 'default' }) {
  const baseUrl = String(url || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!baseUrl || !key) throw new Error('Supabase URL and Anon Key are required.');

  const [wsRows, devRows, allocRows, setRows, imgRows, conRows, revRows, confRows] = await Promise.all([
    selectRest(baseUrl, key, 'aces_workspaces', workspaceId),
    selectRest(baseUrl, key, 'aces_devices', workspaceId),
    selectRest(baseUrl, key, 'aces_allocations', workspaceId),
    selectRest(baseUrl, key, 'aces_sets', workspaceId),
    selectRest(baseUrl, key, 'aces_images', workspaceId),
    selectRest(baseUrl, key, 'aces_consents', workspaceId),
    selectRest(baseUrl, key, 'aces_delivery_revisions', workspaceId),
    selectRest(baseUrl, key, 'aces_conflicts', workspaceId)
  ]);

  const ws = wsRows[0] || {};
  return {
    workspace: ws,
    devices: devRows.map((d) => ({
      deviceId: d.device_id,
      manufacturer: d.manufacturer,
      model: d.model,
      active: d.active !== false
    })),
    allocations: allocRows.map((a) => a.payload),
    sets: setRows.map((s) => s.payload),
    images: imgRows.map((i) => i.payload),
    consents: conRows.map((c) => c.payload),
    deliveryRevisions: revRows.map((r) => r.payload),
    conflicts: confRows.map((c) => c.payload)
  };
}
