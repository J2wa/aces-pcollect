import {
  CAMPAIGN_DEFAULTS,
  DEFAULT_DEVICES,
  GOVERNANCE_DEFAULTS,
  SUBJECT_TO_DEFAULT_BUCKET
} from './constants.js';
import { allocateFromDeviceRange } from './coordinator.js';
import { generateUid } from './crypto-utils.js';
import { allocateNextSetId, formatSetId, isValidClientSubject, parseSetIdNumber } from './naming.js';

const DB_NAME = 'blur_photo_organizer_v1';
const DB_VERSION = 2;

let dbPromise = null;

function openDatabase() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('devices')) {
        db.createObjectStore('devices', { keyPath: 'deviceId' });
      }
      if (!db.objectStoreNames.contains('sets')) {
        db.createObjectStore('sets', { keyPath: 'setId' });
      }
      if (!db.objectStoreNames.contains('images')) {
        const imgStore = db.createObjectStore('images', { keyPath: 'id' });
        imgStore.createIndex('by_setId', 'setId', { unique: false });
      }
      if (!db.objectStoreNames.contains('rawFiles')) {
        db.createObjectStore('rawFiles', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('heicOriginals')) {
        db.createObjectStore('heicOriginals', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('thumbnails')) {
        db.createObjectStore('thumbnails', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('consents')) {
        const conStore = db.createObjectStore('consents', { keyPath: 'id' });
        conStore.createIndex('by_setId', 'setId', { unique: false });
      }
      // v2 stores
      if (!db.objectStoreNames.contains('allocations')) {
        db.createObjectStore('allocations', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('deliveryRevisions')) {
        db.createObjectStore('deliveryRevisions', { keyPath: 'revisionId' });
      }
      if (!db.objectStoreNames.contains('conflicts')) {
        db.createObjectStore('conflicts', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB.'));
  });

  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request error'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

async function migrateLegacyDataIfNeeded(db) {
  const tx = db.transaction(['meta', 'devices', 'sets', 'images', 'consents'], 'readwrite');
  const metaStore = tx.objectStore('meta');
  const devStore = tx.objectStore('devices');
  const setStore = tx.objectStore('sets');
  const imgStore = tx.objectStore('images');
  const conStore = tx.objectStore('consents');

  const seeded = await reqToPromise(metaStore.get('seeded'));
  if (!seeded) {
    const existingDevices = await reqToPromise(devStore.getAll());
    if (existingDevices.length === 0) {
      for (const dev of DEFAULT_DEVICES) devStore.put(dev);
    }
    metaStore.put({ key: 'nextSetNumber', value: 1 });
    metaStore.put({ key: 'usedSetIds', value: [] });
    metaStore.put({ key: 'retiredSetIds', value: [] });
    metaStore.put({ key: 'zoomTargetPct', value: 10 });
    metaStore.put({ key: 'preflightDismissed', value: false });
    metaStore.put({ key: 'quotaMode', value: 'batch' });
    metaStore.put({ key: 'approvalBasis', value: 'all_eligible' });
    metaStore.put({ key: 'campaign', value: { ...CAMPAIGN_DEFAULTS } });
    metaStore.put({ key: 'governance', value: { ...GOVERNANCE_DEFAULTS } });
    metaStore.put({ key: 'supabaseConfig', value: { url: '', anonKey: '', workspaceId: 'default' } });
    metaStore.put({ key: 'schemaVersion', value: 2 });
    metaStore.put({ key: 'seeded', value: true });
    await txDone(tx);
    return;
  }

  const verRec = await reqToPromise(metaStore.get('schemaVersion'));
  if (verRec && Number(verRec.value) >= 2) {
    await txDone(tx);
    return;
  }

  // Non-destructive v1 -> v2 migration: preserve all originals, reviews & consent links!
  const [sets, images, consents, retiredRec, campRec, govRec, supaRec] = await Promise.all([
    reqToPromise(setStore.getAll()),
    reqToPromise(imgStore.getAll()),
    reqToPromise(conStore.getAll()),
    reqToPromise(metaStore.get('retiredSetIds')),
    reqToPromise(metaStore.get('campaign')),
    reqToPromise(metaStore.get('governance')),
    reqToPromise(metaStore.get('supabaseConfig'))
  ]);

  if (!retiredRec) metaStore.put({ key: 'retiredSetIds', value: [] });
  if (!campRec) metaStore.put({ key: 'campaign', value: { ...CAMPAIGN_DEFAULTS } });
  if (!govRec) metaStore.put({ key: 'governance', value: { ...GOVERNANCE_DEFAULTS } });
  if (!supaRec) metaStore.put({ key: 'supabaseConfig', value: { url: '', anonKey: '', workspaceId: 'default' } });
  metaStore.put({ key: 'approvalBasis', value: 'all_eligible' });

  for (const s of sets) {
    const inferredBucket = s.collectionBucket || SUBJECT_TO_DEFAULT_BUCKET[s.subjectCategory] || '';
    const unresolved = !inferredBucket || !isValidClientSubject(s.subjectCategory);
    setStore.put({
      ...s,
      collectionBucket: inferredBucket,
      revision: s.revision || 1,
      needsLegacyReview: unresolved ? true : Boolean(s.needsLegacyReview)
    });
  }

  for (const img of images) {
    const mappedQa = img.qaStatus || (
      img.qcStatus === 'Pass' || img.qcStatus === 'Double-Reviewed'
        ? 'Internally Approved'
        : (img.qcStatus === 'Needs Re-shoot' ? 'Needs Reshoot' : 'Awaiting QA')
    );
    const isSharpOrMacroClear = img.imageType === 'Sharp' || (img.imageType === 'Macro' && img.tf === 'T');
    const missingSeverity = !isSharpOrMacroClear && !img.blurSeverity;
    const missingExtent = !isSharpOrMacroClear && !img.blurExtent;
    const unresolvedPeople = img.hasIdentifiablePeople === undefined;

    imgStore.put({
      ...img,
      qaStatus: mappedQa,
      clientStatus: img.clientStatus || 'Not Delivered',
      blurSeverity: img.blurSeverity || (isSharpOrMacroClear ? 'Not Applicable' : ''),
      blurExtent: img.blurExtent || (isSharpOrMacroClear ? 'Not Applicable' : ''),
      zoomUsedAtCapture: Boolean(img.zoomUsedAtCapture || img.imageType === 'Zoom'),
      revision: img.revision || 1,
      needsLegacyReview: Boolean(img.needsLegacyReview || missingSeverity || missingExtent || unresolvedPeople)
    });
  }

  for (const con of consents) {
    conStore.put({
      ...con,
      participantId: con.participantId || con.signerName || `LEGACY_${con.setId}`,
      consentCategory: con.consentCategory || (con.signerRole === 'Pet Owner' ? 'Pet' : 'Person'),
      setIds: Array.isArray(con.setIds) ? con.setIds : (con.setId ? [con.setId] : []),
      imageIds: Array.isArray(con.imageIds) ? con.imageIds : []
    });
  }

  metaStore.put({ key: 'schemaVersion', value: 2 });
  await txDone(tx);
}

export async function initDb() {
  const db = await openDatabase();
  await migrateLegacyDataIfNeeded(db);
  return db;
}

export async function getMeta() {
  const db = await initDb();
  const tx = db.transaction('meta', 'readonly');
  const rows = await reqToPromise(tx.objectStore('meta').getAll());
  const map = {
    nextSetNumber: 1,
    usedSetIds: [],
    retiredSetIds: [],
    zoomTargetPct: 10,
    preflightDismissed: false,
    quotaMode: 'batch',
    approvalBasis: 'all_eligible',
    campaign: { ...CAMPAIGN_DEFAULTS },
    governance: { ...GOVERNANCE_DEFAULTS },
    supabaseConfig: { url: '', anonKey: '', workspaceId: 'default' },
    activeReviewerId: 'Reviewer-1',
    activeCollectorId: 'Collector-1',
    activeSession: null,
    sessionHistory: [],
    aiConfig: {
      autoCheckOnImport: false,
      autoCurateAfterImport: false,
      autoDeleteHighConfOffSubject: false,
      targetBestPerSet: 8,
      model: 'gemini-3.5-flash-lite'
    },
    pendingQaUploadSessionIds: [],
    pendingQaUploadSetIds: [],
    pendingCloudDeleteImages: []
  };
  for (const row of rows) {
    map[row.key] = row.value;
  }
  if (!Array.isArray(map.usedSetIds)) map.usedSetIds = [];
  if (!Array.isArray(map.retiredSetIds)) map.retiredSetIds = [];
  if (!Array.isArray(map.sessionHistory)) map.sessionHistory = [];
  if (!Array.isArray(map.pendingQaUploadSessionIds)) map.pendingQaUploadSessionIds = [];
  if (!Array.isArray(map.pendingQaUploadSetIds)) map.pendingQaUploadSetIds = [];
  if (!Array.isArray(map.pendingCloudDeleteImages)) map.pendingCloudDeleteImages = [];
  const rawAi = map.aiConfig && typeof map.aiConfig === 'object' ? map.aiConfig : {};
  const rawTarget = Number(rawAi.targetBestPerSet);
  map.aiConfig = {
    autoCheckOnImport: Boolean(rawAi.autoCheckOnImport),
    autoCurateAfterImport: Boolean(rawAi.autoCurateAfterImport),
    autoDeleteHighConfOffSubject: Boolean(rawAi.autoDeleteHighConfOffSubject),
    targetBestPerSet: Number.isFinite(rawTarget) ? Math.max(5, Math.min(16, Math.round(rawTarget))) : 8,
    model: !rawAi.model || rawAi.model === 'gemini-2.5-flash' ? 'gemini-3.5-flash-lite' : rawAi.model
  };
  return map;
}

export async function setMetaKey(key, value) {
  const db = await initDb();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key, value });
  await txDone(tx);
}

export async function getAllDevices() {
  const db = await initDb();
  const tx = db.transaction('devices', 'readonly');
  const list = await reqToPromise(tx.objectStore('devices').getAll());
  return list.sort((a, b) => String(a.deviceId).localeCompare(String(b.deviceId)));
}

export async function saveDevice(device) {
  const db = await initDb();
  const tx = db.transaction('devices', 'readwrite');
  tx.objectStore('devices').put({
    deviceId: device.deviceId.trim(),
    manufacturer: device.manufacturer.trim(),
    model: device.model.trim(),
    active: device.active !== false
  });
  await txDone(tx);
}

export async function deleteDevice(deviceId) {
  const db = await initDb();
  const tx = db.transaction('devices', 'readwrite');
  tx.objectStore('devices').delete(deviceId);
  await txDone(tx);
}

export async function getAllAllocations() {
  const db = await initDb();
  const tx = db.transaction('allocations', 'readonly');
  const list = await reqToPromise(tx.objectStore('allocations').getAll());
  return list.sort((a, b) => (a.startNumber || 0) - (b.startNumber || 0));
}

export async function saveAllocation(allocation) {
  const db = await initDb();
  const tx = db.transaction('allocations', 'readwrite');
  tx.objectStore('allocations').put(allocation);
  await txDone(tx);
}

export async function deleteAllocation(id) {
  const db = await initDb();
  const tx = db.transaction('allocations', 'readwrite');
  tx.objectStore('allocations').delete(id);
  await txDone(tx);
}

export async function getAllSets() {
  const db = await initDb();
  const tx = db.transaction('sets', 'readonly');
  const list = await reqToPromise(tx.objectStore('sets').getAll());
  return list.sort((a, b) => String(b.setId).localeCompare(String(a.setId)));
}

export async function getSet(setId) {
  const db = await initDb();
  const tx = db.transaction('sets', 'readonly');
  return reqToPromise(tx.objectStore('sets').get(setId));
}

export async function createSet({
  collectionBucket,
  subjectCategory,
  lightingCategory,
  deviceId,
  notes = '',
  allocationId = null,
  saveAsDraftIfExhausted = true,
  createdByEmail = null,
  createdByName = null,
  deviceLabel = '',
  submittedFromClient = ''
}) {
  const db = await initDb();
  const tx = db.transaction(['meta', 'sets', 'allocations'], 'readwrite');
  const metaStore = tx.objectStore('meta');
  const setsStore = tx.objectStore('sets');
  const allocStore = tx.objectStore('allocations');

  const [nextRec, usedRec, retiredRec, existingSets, allAllocs] = await Promise.all([
    reqToPromise(metaStore.get('nextSetNumber')),
    reqToPromise(metaStore.get('usedSetIds')),
    reqToPromise(metaStore.get('retiredSetIds')),
    reqToPromise(setsStore.getAll()),
    reqToPromise(allocStore.getAll())
  ]);

  const usedSet = new Set(Array.isArray(usedRec?.value) ? usedRec.value : []);
  const retiredSet = new Set(Array.isArray(retiredRec?.value) ? retiredRec.value : []);
  for (const s of existingSets) {
    if (!s.isDraft) usedSet.add(s.setId);
  }

  let assignedSetId = null;
  let isDraft = false;

  // Check if device has an assigned Set ID range (or explicit allocationId)
  const matchingAlloc = allocationId
    ? allAllocs.find((a) => a.id === allocationId)
    : allAllocs.find((a) => a.deviceId === deviceId && a.status !== 'completed');

  if (matchingAlloc) {
    const rangeAlloc = allocateFromDeviceRange(matchingAlloc, Array.from(usedSet), Array.from(retiredSet));
    if (rangeAlloc.exhausted) {
      if (!saveAsDraftIfExhausted) {
        throw new Error(rangeAlloc.reason);
      }
      isDraft = true;
      assignedSetId = `Draft_${Date.now().toString(36).toUpperCase()}`;
      allocStore.put({ ...matchingAlloc, status: 'exhausted' });
    } else {
      assignedSetId = rangeAlloc.setId;
      allocStore.put({
        ...matchingAlloc,
        nextNumber: rangeAlloc.nextNumber,
        status: rangeAlloc.remainingInRange === 0 ? 'exhausted' : 'active'
      });
      usedSet.add(assignedSetId);
      metaStore.put({ key: 'usedSetIds', value: Array.from(usedSet) });
    }
  } else {
    const nextSetNumber = Number(nextRec?.value) || 1;
    const allLocked = new Set([...usedSet, ...retiredSet]);
    const allocation = allocateNextSetId(nextSetNumber, Array.from(allLocked));
    assignedSetId = allocation.setId;
    usedSet.add(assignedSetId);
    metaStore.put({ key: 'nextSetNumber', value: allocation.nextSetNumber });
    metaStore.put({ key: 'usedSetIds', value: Array.from(usedSet) });
  }

  const nowIso = new Date().toISOString();
  const newSet = {
    setId: assignedSetId,
    isDraft,
    collectionBucket: collectionBucket || SUBJECT_TO_DEFAULT_BUCKET[subjectCategory] || 'FoodDaily',
    subjectCategory: subjectCategory || '',
    lightingCategory,
    deviceId,
    notes: notes.trim(),
    allocationId: matchingAlloc?.id || null,
    ...(createdByEmail ? { createdByEmail: String(createdByEmail).trim().toLowerCase() } : {}),
    ...(createdByName ? { createdByName: String(createdByName).trim() } : {}),
    ...(deviceLabel ? { deviceLabel: String(deviceLabel).trim() } : {}),
    ...(submittedFromClient ? { submittedFromClient: String(submittedFromClient).trim() } : {}),
    revision: 1,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  setsStore.put(newSet);
  await txDone(tx);
  return newSet;
}

export async function promoteDraftSet(draftSetId, allocationId = null) {
  const db = await initDb();
  const tx = db.transaction(['meta', 'sets', 'images', 'consents', 'allocations'], 'readwrite');
  const metaStore = tx.objectStore('meta');
  const setsStore = tx.objectStore('sets');
  const imgStore = tx.objectStore('images');
  const conStore = tx.objectStore('consents');
  const allocStore = tx.objectStore('allocations');

  const draftSet = await reqToPromise(setsStore.get(draftSetId));
  if (!draftSet || !draftSet.isDraft) {
    throw new Error('Draft Set not found.');
  }

  const [nextRec, usedRec, retiredRec, allAllocs, draftImgs, allConsents] = await Promise.all([
    reqToPromise(metaStore.get('nextSetNumber')),
    reqToPromise(metaStore.get('usedSetIds')),
    reqToPromise(metaStore.get('retiredSetIds')),
    reqToPromise(allocStore.getAll()),
    reqToPromise(imgStore.index('by_setId').getAll(draftSetId)),
    reqToPromise(conStore.getAll())
  ]);

  const usedSet = new Set(Array.isArray(usedRec?.value) ? usedRec.value : []);
  const retiredSet = new Set(Array.isArray(retiredRec?.value) ? retiredRec.value : []);

  let newSetId = null;
  const matchingAlloc = allocationId
    ? allAllocs.find((a) => a.id === allocationId)
    : allAllocs.find((a) => a.deviceId === draftSet.deviceId && a.status !== 'completed');

  if (matchingAlloc) {
    const res = allocateFromDeviceRange(matchingAlloc, Array.from(usedSet), Array.from(retiredSet));
    if (res.exhausted) throw new Error(res.reason);
    newSetId = res.setId;
    allocStore.put({ ...matchingAlloc, nextNumber: res.nextNumber });
  } else {
    const nextNum = Number(nextRec?.value) || 1;
    const alloc = allocateNextSetId(nextNum, Array.from(new Set([...usedSet, ...retiredSet])));
    newSetId = alloc.setId;
    metaStore.put({ key: 'nextSetNumber', value: alloc.nextSetNumber });
  }

  usedSet.add(newSetId);
  metaStore.put({ key: 'usedSetIds', value: Array.from(usedSet) });

  setsStore.delete(draftSetId);
  const promoted = {
    ...draftSet,
    setId: newSetId,
    isDraft: false,
    updatedAt: new Date().toISOString()
  };
  setsStore.put(promoted);

  for (const img of draftImgs) {
    imgStore.put({ ...img, setId: newSetId });
  }
  for (const con of allConsents) {
    if (con.setId === draftSetId || (Array.isArray(con.setIds) && con.setIds.includes(draftSetId))) {
      const nextSetIds = (con.setIds || []).map((id) => (id === draftSetId ? newSetId : id));
      if (!nextSetIds.includes(newSetId)) nextSetIds.push(newSetId);
      conStore.put({
        ...con,
        setId: con.setId === draftSetId ? newSetId : con.setId,
        setIds: nextSetIds
      });
    }
  }

  await txDone(tx);
  return promoted;
}

export async function updateSet(set) {
  const db = await initDb();
  const tx = db.transaction('sets', 'readwrite');
  const updated = {
    ...set,
    revision: (Number(set.revision) || 1) + 1,
    updatedAt: new Date().toISOString()
  };
  tx.objectStore('sets').put(updated);
  await txDone(tx);
  return updated;
}

export async function deleteSet(setId) {
  const db = await initDb();
  const tx = db.transaction(
    ['meta', 'sets', 'images', 'rawFiles', 'heicOriginals', 'thumbnails', 'consents'],
    'readwrite'
  );

  const metaStore = tx.objectStore('meta');
  const usedRec = await reqToPromise(metaStore.get('usedSetIds'));
  const retiredRec = await reqToPromise(metaStore.get('retiredSetIds'));
  const usedSet = new Set(Array.isArray(usedRec?.value) ? usedRec.value : []);
  const retiredSet = new Set(Array.isArray(retiredRec?.value) ? retiredRec.value : []);
  if (!String(setId).startsWith('Draft_')) {
    usedSet.add(setId);
    retiredSet.add(setId);
  }
  metaStore.put({ key: 'usedSetIds', value: Array.from(usedSet) });
  metaStore.put({ key: 'retiredSetIds', value: Array.from(retiredSet) });

  tx.objectStore('sets').delete(setId);

  const imgIdx = tx.objectStore('images').index('by_setId');
  const images = await reqToPromise(imgIdx.getAll(setId));
  for (const img of images) {
    tx.objectStore('images').delete(img.id);
    tx.objectStore('rawFiles').delete(img.id);
    tx.objectStore('heicOriginals').delete(img.id);
    tx.objectStore('thumbnails').delete(img.id);
  }

  const conIdx = tx.objectStore('consents').index('by_setId');
  const consents = await reqToPromise(conIdx.getAll(setId));
  for (const con of consents) {
    tx.objectStore('consents').delete(con.id);
  }

  await txDone(tx);
}

export async function discardEmptySessionSets(setIds = []) {
  const uniqueIds = Array.from(new Set((setIds || []).filter(Boolean)));
  if (uniqueIds.length === 0) return { discardedIds: [] };

  const db = await initDb();
  const tx = db.transaction(
    ['meta', 'sets', 'images', 'rawFiles', 'heicOriginals', 'thumbnails', 'consents'],
    'readwrite'
  );

  const metaStore = tx.objectStore('meta');
  const [nextRec, usedRec, retiredRec] = await Promise.all([
    reqToPromise(metaStore.get('nextSetNumber')),
    reqToPromise(metaStore.get('usedSetIds')),
    reqToPromise(metaStore.get('retiredSetIds'))
  ]);

  const usedSet = new Set(Array.isArray(usedRec?.value) ? usedRec.value : []);
  const retiredSet = new Set(Array.isArray(retiredRec?.value) ? retiredRec.value : []);
  const imgIdx = tx.objectStore('images').index('by_setId');
  const conIdx = tx.objectStore('consents').index('by_setId');
  const setsStore = tx.objectStore('sets');

  const discardedIds = [];
  const releasedSetIds = new Set();

  for (const setId of uniqueIds) {
    const [set, images, consents] = await Promise.all([
      reqToPromise(setsStore.get(setId)),
      reqToPromise(imgIdx.getAll(setId)),
      reqToPromise(conIdx.getAll(setId))
    ]);

    const activeImgs = (images || []).filter((i) => !i.superseded && !i.supersededAt);
    if (activeImgs.length > 0) {
      continue;
    }

    if (set) {
      setsStore.delete(setId);
    }
    for (const img of (images || [])) {
      tx.objectStore('images').delete(img.id);
      tx.objectStore('rawFiles').delete(img.id);
      tx.objectStore('heicOriginals').delete(img.id);
      tx.objectStore('thumbnails').delete(img.id);
    }
    for (const con of (consents || [])) {
      tx.objectStore('consents').delete(con.id);
    }

    discardedIds.push(setId);

    if (
      !String(setId).startsWith('Draft_') &&
      !set?.submittedForQaAt &&
      !set?.remoteSyncedAt &&
      !retiredSet.has(setId)
    ) {
      usedSet.delete(setId);
      if (parseSetIdNumber(setId) !== null) {
        releasedSetIds.add(setId);
      }
    }
  }

  let nextNum = Number(nextRec?.value) || 1;
  while (
    nextNum > 1 &&
    releasedSetIds.has(formatSetId(nextNum - 1)) &&
    !usedSet.has(formatSetId(nextNum - 1)) &&
    !retiredSet.has(formatSetId(nextNum - 1))
  ) {
    nextNum--;
  }

  metaStore.put({ key: 'usedSetIds', value: Array.from(usedSet) });
  metaStore.put({ key: 'nextSetNumber', value: nextNum });

  await txDone(tx);
  return { discardedIds };
}

export async function getAllImages() {
  const db = await initDb();
  const tx = db.transaction('images', 'readonly');
  return reqToPromise(tx.objectStore('images').getAll());
}

export async function getImagesForSet(setId) {
  const db = await initDb();
  const tx = db.transaction('images', 'readonly');
  return reqToPromise(tx.objectStore('images').index('by_setId').getAll(setId));
}

export async function addImageWithBinary({ imageRecord, rawBuffer, thumbnailDataUrl }) {
  const db = await initDb();
  const tx = db.transaction(['images', 'rawFiles', 'thumbnails'], 'readwrite');
  tx.objectStore('images').put(imageRecord);
  tx.objectStore('rawFiles').put({ id: imageRecord.id, buffer: rawBuffer });
  if (thumbnailDataUrl) {
    tx.objectStore('thumbnails').put({ id: imageRecord.id, dataUrl: thumbnailDataUrl });
  }
  await txDone(tx);
}

export async function replaceRejectedImageWithTraceability({
  rejectedImage,
  replacementRecord,
  replacementRawBuffer,
  replacementThumbnailDataUrl
}) {
  const db = await initDb();
  const tx = db.transaction(['images', 'rawFiles', 'thumbnails'], 'readwrite');
  const imgStore = tx.objectStore('images');

  imgStore.put({
    ...rejectedImage,
    supersededByImageId: replacementRecord.id,
    revision: (Number(rejectedImage.revision) || 1) + 1
  });
  imgStore.put({
    ...replacementRecord,
    replacesImageId: rejectedImage.id
  });
  tx.objectStore('rawFiles').put({ id: replacementRecord.id, buffer: replacementRawBuffer });
  if (replacementThumbnailDataUrl) {
    tx.objectStore('thumbnails').put({ id: replacementRecord.id, dataUrl: replacementThumbnailDataUrl });
  }
  await txDone(tx);
}

export async function updateImage(imageRecord) {
  const db = await initDb();
  const tx = db.transaction('images', 'readwrite');
  tx.objectStore('images').put(imageRecord);
  await txDone(tx);
}

export async function updateImagesBatch(imageRecords) {
  const db = await initDb();
  const tx = db.transaction('images', 'readwrite');
  const store = tx.objectStore('images');
  for (const rec of imageRecords) store.put(rec);
  await txDone(tx);
}

export async function replaceImageWithConvertedJpg({
  imageId,
  updatedImageRecord,
  newRawBuffer,
  newThumbnailDataUrl,
  preservedHeicFileName,
  preservedHeicBuffer
}) {
  const db = await initDb();
  const tx = db.transaction(['images', 'rawFiles', 'heicOriginals', 'thumbnails'], 'readwrite');
  if (preservedHeicBuffer) {
    tx.objectStore('heicOriginals').put({
      id: imageId,
      fileName: preservedHeicFileName,
      buffer: preservedHeicBuffer
    });
  }
  tx.objectStore('rawFiles').put({ id: imageId, buffer: newRawBuffer });
  if (newThumbnailDataUrl) {
    tx.objectStore('thumbnails').put({ id: imageId, dataUrl: newThumbnailDataUrl });
  }
  tx.objectStore('images').put(updatedImageRecord);
  await txDone(tx);
}

export async function deleteImage(imageId) {
  const db = await initDb();
  const tx = db.transaction(['images', 'rawFiles', 'heicOriginals', 'thumbnails'], 'readwrite');
  tx.objectStore('images').delete(imageId);
  tx.objectStore('rawFiles').delete(imageId);
  tx.objectStore('heicOriginals').delete(imageId);
  tx.objectStore('thumbnails').delete(imageId);
  await txDone(tx);
}

export async function deleteImagesBatch(imageIds = []) {
  const ids = Array.isArray(imageIds) ? imageIds.filter(Boolean) : [];
  if (ids.length === 0) return;
  const db = await initDb();
  const tx = db.transaction(['images', 'rawFiles', 'heicOriginals', 'thumbnails'], 'readwrite');
  const imgStore = tx.objectStore('images');
  const rawStore = tx.objectStore('rawFiles');
  const heicStore = tx.objectStore('heicOriginals');
  const thumbStore = tx.objectStore('thumbnails');
  for (const id of ids) {
    imgStore.delete(id);
    rawStore.delete(id);
    heicStore.delete(id);
    thumbStore.delete(id);
  }
  await txDone(tx);
}

export async function getRawFileBuffer(imageId) {
  const db = await initDb();
  const tx = db.transaction('rawFiles', 'readonly');
  const rec = await reqToPromise(tx.objectStore('rawFiles').get(imageId));
  return rec?.buffer || null;
}

export async function getRawFilesMap(imageIds) {
  const db = await initDb();
  const tx = db.transaction('rawFiles', 'readonly');
  const store = tx.objectStore('rawFiles');
  const map = new Map();
  await Promise.all(
    imageIds.map(async (id) => {
      const rec = await reqToPromise(store.get(id));
      if (rec?.buffer) map.set(id, rec.buffer);
    })
  );
  return map;
}

export async function getHeicOriginalsMap(imageIds) {
  const db = await initDb();
  const tx = db.transaction('heicOriginals', 'readonly');
  const store = tx.objectStore('heicOriginals');
  const map = new Map();
  await Promise.all(
    imageIds.map(async (id) => {
      const rec = await reqToPromise(store.get(id));
      if (rec?.buffer) map.set(id, rec);
    })
  );
  return map;
}

export async function getAllConsents() {
  const db = await initDb();
  const tx = db.transaction('consents', 'readonly');
  return reqToPromise(tx.objectStore('consents').getAll());
}

export async function saveConsent(consent) {
  const db = await initDb();
  const tx = db.transaction('consents', 'readwrite');
  tx.objectStore('consents').put(consent);
  await txDone(tx);
}

export async function deleteConsent(consentId) {
  const db = await initDb();
  const tx = db.transaction('consents', 'readwrite');
  tx.objectStore('consents').delete(consentId);
  await txDone(tx);
}

export async function getAllThumbnailsMap() {
  const db = await initDb();
  const tx = db.transaction('thumbnails', 'readonly');
  const rows = await reqToPromise(tx.objectStore('thumbnails').getAll());
  return new Map(rows.map((r) => [r.id, r.dataUrl]));
}

export async function getAllDeliveryRevisions() {
  const db = await initDb();
  const tx = db.transaction('deliveryRevisions', 'readonly');
  const list = await reqToPromise(tx.objectStore('deliveryRevisions').getAll());
  return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function saveDeliveryRevision(revision) {
  const db = await initDb();
  const tx = db.transaction('deliveryRevisions', 'readwrite');
  tx.objectStore('deliveryRevisions').put(revision);
  await txDone(tx);
}

export async function getAllConflicts() {
  const db = await initDb();
  const tx = db.transaction('conflicts', 'readonly');
  const list = await reqToPromise(tx.objectStore('conflicts').getAll());
  return list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function saveConflictsBatch(conflicts) {
  const db = await initDb();
  const tx = db.transaction('conflicts', 'readwrite');
  const store = tx.objectStore('conflicts');
  for (const c of conflicts) store.put(c);
  await txDone(tx);
}

export async function saveConflict(conflict) {
  const db = await initDb();
  const tx = db.transaction('conflicts', 'readwrite');
  tx.objectStore('conflicts').put(conflict);
  await txDone(tx);
}

export async function applyCoordinatorMergeResult(mergeRes) {
  const db = await initDb();
  const tx = db.transaction(['meta', 'sets', 'images', 'consents', 'conflicts'], 'readwrite');
  const metaStore = tx.objectStore('meta');
  const setStore = tx.objectStore('sets');
  const imgStore = tx.objectStore('images');
  const conStore = tx.objectStore('consents');
  const confStore = tx.objectStore('conflicts');

  metaStore.put({ key: 'usedSetIds', value: mergeRes.usedSetIds });
  metaStore.put({ key: 'retiredSetIds', value: mergeRes.retiredSetIds });

  const campRec = await reqToPromise(metaStore.get('campaign'));
  const nextCampaign = {
    ...(campRec?.value || CAMPAIGN_DEFAULTS),
    lastMergedBatch: mergeRes.summary.batchId,
    lastMergedAt: mergeRes.summary.mergedAt
  };
  metaStore.put({ key: 'campaign', value: nextCampaign });

  for (const s of mergeRes.sets) setStore.put(s);
  for (const i of mergeRes.images) imgStore.put(i);
  for (const c of mergeRes.consents) conStore.put(c);
  for (const cf of mergeRes.conflicts) confStore.put(cf);

  await txDone(tx);
}

export async function restoreBackupData(parsedBackup) {
  const db = await initDb();
  const tx = db.transaction(['meta', 'devices', 'sets', 'images', 'consents', 'thumbnails'], 'readwrite');
  const metaStore = tx.objectStore('meta');

  const currentUsedRec = await reqToPromise(metaStore.get('usedSetIds'));
  const mergedUsed = new Set(Array.isArray(currentUsedRec?.value) ? currentUsedRec.value : []);
  for (const id of (parsedBackup.meta?.usedSetIds || [])) mergedUsed.add(id);
  for (const s of (parsedBackup.sets || [])) {
    if (!s.isDraft) mergedUsed.add(s.setId);
  }

  let maxNum = Number(parsedBackup.meta?.nextSetNumber) || 1;
  for (const id of mergedUsed) {
    const n = parseSetIdNumber(id);
    if (n && n >= maxNum) maxNum = n + 1;
  }

  metaStore.put({ key: 'nextSetNumber', value: maxNum });
  metaStore.put({ key: 'usedSetIds', value: Array.from(mergedUsed) });
  if (parsedBackup.meta?.zoomTargetPct) {
    metaStore.put({ key: 'zoomTargetPct', value: parsedBackup.meta.zoomTargetPct });
  }

  const devStore = tx.objectStore('devices');
  for (const d of parsedBackup.devices) devStore.put(d);

  const setStore = tx.objectStore('sets');
  for (const s of parsedBackup.sets) setStore.put(s);

  const imgStore = tx.objectStore('images');
  for (const img of parsedBackup.images) imgStore.put(img);

  const conStore = tx.objectStore('consents');
  for (const con of parsedBackup.consents) conStore.put(con);

  const thumbStore = tx.objectStore('thumbnails');
  for (const [id, dataUrl] of Object.entries(parsedBackup.thumbnails || {})) {
    if (typeof dataUrl === 'string') {
      thumbStore.put({ id, dataUrl });
    }
  }

  await txDone(tx);
}

export async function restoreVerifiedBatchBackup(verified) {
  const { manifest, rawBuffersByImageId, heicOriginalsByImageId, consents } = verified;
  const db = await initDb();
  const tx = db.transaction(
    ['meta', 'devices', 'allocations', 'sets', 'images', 'rawFiles', 'heicOriginals', 'consents', 'deliveryRevisions', 'conflicts'],
    'readwrite'
  );

  const metaStore = tx.objectStore('meta');
  const currentUsedRec = await reqToPromise(metaStore.get('usedSetIds'));
  const currentRetiredRec = await reqToPromise(metaStore.get('retiredSetIds'));
  const mergedUsed = new Set(Array.isArray(currentUsedRec?.value) ? currentUsedRec.value : []);
  const mergedRetired = new Set(Array.isArray(currentRetiredRec?.value) ? currentRetiredRec.value : []);

  for (const id of (manifest.meta?.usedSetIds || [])) mergedUsed.add(id);
  for (const id of (manifest.meta?.retiredSetIds || [])) mergedRetired.add(id);
  for (const s of (manifest.sets || [])) {
    if (!s.isDraft) mergedUsed.add(s.setId);
  }

  let maxNum = Number(manifest.meta?.nextSetNumber) || 1;
  for (const id of [...mergedUsed, ...mergedRetired]) {
    const n = parseSetIdNumber(id);
    if (n && n >= maxNum) maxNum = n + 1;
  }

  metaStore.put({ key: 'nextSetNumber', value: maxNum });
  metaStore.put({ key: 'usedSetIds', value: Array.from(mergedUsed) });
  metaStore.put({ key: 'retiredSetIds', value: Array.from(mergedRetired) });
  if (manifest.campaign) metaStore.put({ key: 'campaign', value: manifest.campaign });
  if (manifest.governance) metaStore.put({ key: 'governance', value: manifest.governance });

  const devStore = tx.objectStore('devices');
  for (const d of (manifest.devices || [])) devStore.put(d);

  const allocStore = tx.objectStore('allocations');
  for (const a of (manifest.allocations || [])) allocStore.put(a);

  const setStore = tx.objectStore('sets');
  for (const s of (manifest.sets || [])) setStore.put(s);

  const imgStore = tx.objectStore('images');
  for (const i of (manifest.images || [])) imgStore.put(i);

  const rawStore = tx.objectStore('rawFiles');
  for (const [id, buffer] of rawBuffersByImageId.entries()) {
    rawStore.put({ id, buffer });
  }

  const heicStore = tx.objectStore('heicOriginals');
  for (const [id, rec] of heicOriginalsByImageId.entries()) {
    heicStore.put({ id, fileName: rec.fileName, buffer: rec.buffer });
  }

  const conStore = tx.objectStore('consents');
  for (const c of (consents || [])) conStore.put(c);

  const revStore = tx.objectStore('deliveryRevisions');
  for (const r of (manifest.deliveryRevisions || [])) revStore.put(r);

  const confStore = tx.objectStore('conflicts');
  for (const cf of (manifest.conflicts || [])) confStore.put(cf);

  await txDone(tx);
}

export async function saveRawFileAndThumb({ imageId, rawBuffer, thumbnailDataUrl }) {
  const db = await initDb();
  const tx = db.transaction(['rawFiles', 'thumbnails'], 'readwrite');
  if (rawBuffer) {
    tx.objectStore('rawFiles').put({ id: imageId, buffer: rawBuffer });
  }
  if (thumbnailDataUrl) {
    tx.objectStore('thumbnails').put({ id: imageId, dataUrl: thumbnailDataUrl });
  }
  await txDone(tx);
}

export async function applySupabasePull({
  workspace,
  devices,
  allocations,
  sets,
  images,
  consents,
  deliveryRevisions,
  conflicts
}) {
  const db = await initDb();
  const tx = db.transaction(
    ['meta', 'devices', 'allocations', 'sets', 'images', 'consents', 'deliveryRevisions', 'conflicts'],
    'readwrite'
  );
  const metaStore = tx.objectStore('meta');
  if (workspace?.campaign) {
    const cleanCampaign = { ...workspace.campaign };
    const remoteSessions = Array.isArray(cleanCampaign.sessionHistory) ? cleanCampaign.sessionHistory : [];
    delete cleanCampaign.sessionHistory;
    metaStore.put({ key: 'campaign', value: cleanCampaign });

    if (remoteSessions.length > 0) {
      const curHist = await reqToPromise(metaStore.get('sessionHistory'));
      const mergedById = new Map((curHist?.value || []).map((s) => [s.id, s]));
      for (const rs of remoteSessions) {
        if (!rs?.id) continue;
        const local = mergedById.get(rs.id);
        mergedById.set(rs.id, local ? { ...rs, ...local, uploadedForQa: Boolean(local.uploadedForQa || rs.uploadedForQa), uploadedForQaAt: local.uploadedForQaAt || rs.uploadedForQaAt } : rs);
      }
      const combined = Array.from(mergedById.values())
        .sort((a, b) => String(b.endedAt || b.startedAt || '').localeCompare(String(a.endedAt || a.startedAt || '')))
        .slice(0, 60);
      metaStore.put({ key: 'sessionHistory', value: combined });
    }
  }
  if (workspace?.governance) metaStore.put({ key: 'governance', value: workspace.governance });
  if (Array.isArray(workspace?.used_set_ids)) {
    const cur = await reqToPromise(metaStore.get('usedSetIds'));
    metaStore.put({ key: 'usedSetIds', value: Array.from(new Set([...(cur?.value || []), ...workspace.used_set_ids])) });
  }
  if (Array.isArray(workspace?.retired_set_ids)) {
    const cur = await reqToPromise(metaStore.get('retiredSetIds'));
    metaStore.put({ key: 'retiredSetIds', value: Array.from(new Set([...(cur?.value || []), ...workspace.retired_set_ids])) });
  }
  if (workspace?.next_set_number) {
    const cur = await reqToPromise(metaStore.get('nextSetNumber'));
    metaStore.put({ key: 'nextSetNumber', value: Math.max(Number(cur?.value) || 1, Number(workspace.next_set_number)) });
  }

  const devStore = tx.objectStore('devices');
  for (const d of (devices || [])) devStore.put(d);
  const allocStore = tx.objectStore('allocations');
  for (const a of (allocations || [])) allocStore.put(a);
  const setStore = tx.objectStore('sets');
  for (const s of (sets || [])) setStore.put(s);
  const pendingDelRec = await reqToPromise(metaStore.get('pendingCloudDeleteImages'));
  const pendingDelIds = new Set(
    Array.isArray(pendingDelRec?.value)
      ? pendingDelRec.value.map((d) => (typeof d === 'string' ? d : d?.id)).filter(Boolean)
      : []
  );
  const imgStore = tx.objectStore('images');
  for (const i of (images || [])) {
    if (i?.id && pendingDelIds.has(i.id)) continue;
    imgStore.put(i);
  }
  const conStore = tx.objectStore('consents');
  for (const c of (consents || [])) {
    if (!c.pngBuffer) {
      const existing = await reqToPromise(conStore.get(c.id));
      if (existing?.pngBuffer) {
        conStore.put({ ...c, pngBuffer: existing.pngBuffer });
        continue;
      }
    }
    conStore.put(c);
  }
  const revStore = tx.objectStore('deliveryRevisions');
  for (const r of (deliveryRevisions || [])) revStore.put(r);
  const confStore = tx.objectStore('conflicts');
  for (const cf of (conflicts || [])) confStore.put(cf);

  await txDone(tx);
}

export async function getStorageEstimate() {
  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
    try {
      return await navigator.storage.estimate();
    } catch {
      return null;
    }
  }
  return null;
}

export async function exportRawBufferBatch(imageIds) {
  return getRawFilesMap(imageIds);
}

export { generateUid };
