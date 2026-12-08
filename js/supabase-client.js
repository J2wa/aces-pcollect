// Zero-dependency Supabase PostgREST & Storage REST client using native fetch().

export async function fetchPublicVercelConfig() {
  try {
    const res = await fetch('./api/config', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.supabaseUrl && data.supabaseAnonKey) {
      return {
        url: String(data.supabaseUrl).replace(/\/+$/, ''),
        anonKey: String(data.supabaseAnonKey),
        source: 'vercel-env'
      };
    }
    return null;
  } catch {
    return null;
  }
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
  rawBuffersByImageId = new Map(),
  uploadOriginals = false
}) {
  const baseUrl = String(url || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!baseUrl || !key) throw new Error('Supabase URL and Anon Key are required.');

  await upsertRest(baseUrl, key, 'aces_workspaces', [
    {
      workspace_id: workspaceId,
      campaign: campaign || {},
      governance: governance || {},
      used_set_ids: meta?.usedSetIds || [],
      retired_set_ids: meta?.retiredSetIds || [],
      next_set_number: meta?.nextSetNumber || 1,
      updated_at: new Date().toISOString()
    }
  ], 'workspace_id');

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
    sets.map((s) => ({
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
    images.map((i) => ({
      id: i.id,
      workspace_id: workspaceId,
      set_id: i.setId,
      sha256: i.sha256 || null,
      qa_status: i.qaStatus || i.qcStatus || 'Awaiting QA',
      client_status: i.clientStatus || 'Not Delivered',
      revision: Number(i.revision) || 1,
      payload: i,
      updated_at: new Date().toISOString()
    })),
    'id'
  );

  await upsertRest(
    baseUrl,
    key,
    'aces_consents',
    consents.map((c) => ({
      id: c.id,
      workspace_id: workspaceId,
      participant_id: c.participantId || 'Participant',
      consent_category: c.consentCategory || 'Person',
      set_id: c.setId || (Array.isArray(c.setIds) ? c.setIds[0] : ''),
      signed_at: c.signedAt || new Date().toISOString(),
      payload: { ...c, pngBuffer: undefined }
    })),
    'id'
  );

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

  let storageUploaded = 0;
  if (uploadOriginals && rawBuffersByImageId.size > 0) {
    for (const img of images) {
      const buf = rawBuffersByImageId.get(img.id);
      if (!buf) continue;
      const objectPath = `${workspaceId}/${img.setId}/${img.id}_${img.originalFileName || 'photo.jpg'}`;
      const upRes = await fetch(`${baseUrl}/storage/v1/object/aces-originals/${encodeURIComponent(objectPath).replace(/%2F/g, '/')}`, {
        method: 'POST',
        headers: {
          apikey: key,
          Authorization: `Bearer ${key}`,
          'Content-Type': img.exif?.format === 'HEIC' ? 'image/heic' : 'image/jpeg',
          'x-upsert': 'true'
        },
        body: buf
      });
      if (upRes.ok) storageUploaded++;
    }
  }

  return {
    pushedSets: sets.length,
    pushedImages: images.length,
    pushedConsents: consents.length,
    storageUploaded,
    syncedAt: new Date().toISOString()
  };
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
