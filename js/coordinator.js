import { generateUid } from './crypto-utils.js';
import { formatSetId, isImageSuperseded, parseSetIdNumber } from './naming.js';

export function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return Math.max(aStart, bStart) <= Math.min(aEnd, bEnd);
}

export function reserveSetIdRange({
  allocations = [],
  usedSetIds = [],
  retiredSetIds = [],
  collectorId = '',
  deviceId = '',
  bucket = 'FoodDaily',
  startNumber,
  endNumber,
  batchLabel = 'Batch 1',
  notes = ''
}) {
  const start = Math.floor(Number(startNumber));
  const end = Math.floor(Number(endNumber));
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) {
    throw new Error('Range start and end must be valid positive integers with end >= start.');
  }

  for (const al of allocations) {
    if (rangesOverlap(start, end, Number(al.startNumber), Number(al.endNumber))) {
      throw new Error(
        `Range ${formatSetId(start)}-${formatSetId(end)} overlaps existing allocation ${formatSetId(al.startNumber)}-${formatSetId(al.endNumber)} (${al.collectorId || al.deviceId}).`
      );
    }
  }

  const lockedNums = new Set();
  for (const id of [...usedSetIds, ...retiredSetIds]) {
    const n = parseSetIdNumber(id);
    if (n) lockedNums.add(n);
  }
  for (let n = start; n <= end; n++) {
    if (lockedNums.has(n)) {
      throw new Error(`Set ID ${formatSetId(n)} in requested range is already used or retired.`);
    }
  }

  return {
    id: generateUid('alloc'),
    collectorId: collectorId.trim() || 'Collector-1',
    deviceId: deviceId.trim() || 'D01',
    bucket,
    startNumber: start,
    endNumber: end,
    nextNumber: start,
    batchLabel: batchLabel.trim() || 'Batch 1',
    notes: notes.trim(),
    status: 'active',
    createdAt: new Date().toISOString()
  };
}

export function allocateFromDeviceRange(allocation, usedSetIds = [], retiredSetIds = []) {
  if (!allocation) {
    return { exhausted: true, reason: 'No active Set ID range assigned to this device.' };
  }
  const locked = new Set([...usedSetIds, ...retiredSetIds]);
  let cursor = Math.max(Number(allocation.startNumber) || 1, Number(allocation.nextNumber) || 1);
  const end = Number(allocation.endNumber) || 0;

  while (cursor <= end) {
    const candidate = formatSetId(cursor);
    if (!locked.has(candidate)) {
      return {
        exhausted: false,
        setId: candidate,
        assignedNumber: cursor,
        nextNumber: cursor + 1,
        remainingInRange: end - cursor
      };
    }
    cursor++;
  }

  return {
    exhausted: true,
    reason: `Assigned range ${formatSetId(allocation.startNumber)}-${formatSetId(allocation.endNumber)} is exhausted. Save a draft Set until a new range is assigned.`
  };
}

export function buildAssignmentFile({ campaign, devices = [], allocation, notes = '' }) {
  return JSON.stringify(
    {
      schemaVersion: 2,
      kind: 'ACES_Assignment_Package',
      issuedAt: new Date().toISOString(),
      campaign: {
        campaignName: campaign?.campaignName || 'ACES 1-Month Smartphone Blur Collection',
        startDate: campaign?.startDate || '',
        endDate: campaign?.endDate || '',
        plannedDays: campaign?.plannedDays || 30
      },
      allocation,
      devices: devices.filter((d) => !allocation?.deviceId || d.deviceId === allocation.deviceId),
      allDevices: devices,
      notes
    },
    null,
    2
  );
}

export function parseAssignmentFile(jsonText) {
  const data = JSON.parse(jsonText);
  if (!data || data.kind !== 'ACES_Assignment_Package' || !data.allocation) {
    throw new Error('Invalid ACES Assignment Package JSON.');
  }
  return data;
}

export function buildReturnPackage({
  collectorId = 'Collector',
  deviceId = 'D01',
  batchId = '',
  sets = [],
  images = [],
  consents = [],
  usedSetIds = [],
  retiredSetIds = [],
  rawBuffersBase64ByImageId = {}
}) {
  return {
    schemaVersion: 2,
    kind: 'ACES_Return_Package',
    batchId: batchId || `BATCH_${new Date().toISOString().replace(/[:.]/g, '-')}`,
    exportedAt: new Date().toISOString(),
    collectorId,
    deviceId,
    usedSetIds,
    retiredSetIds,
    sets,
    images,
    consents: consents.map((c) => ({
      ...c,
      pngBuffer: undefined
    })),
    rawBuffersBase64ByImageId
  };
}

const IMAGE_MERGE_FIELDS = [
  'tf',
  'imageType',
  'bokehStrength',
  'bokehSource',
  'overrideBucket',
  'overrideSubject',
  'overrideLighting',
  'overrideDeviceId',
  'blurSeverity',
  'blurExtent',
  'zoomUsedAtCapture',
  'qaStatus',
  'qcStatus',
  'qaReviewerId',
  'secondReviewerId',
  'secondReviewDecision',
  'leadReviewerId',
  'leadDecision',
  'borderline',
  'qcNotes',
  'reshootReason',
  'supersededByImageId',
  'replacesImageId',
  'hasIdentifiablePeople',
  'identifiablePeopleCount',
  'hasIdentifiablePets',
  'subjectRefId'
];

function imagesHaveFieldDifferences(a, b) {
  return IMAGE_MERGE_FIELDS.some((k) => (a?.[k] ?? null) !== (b?.[k] ?? null));
}

// Idempotent coordinator return merge.
// Never overwrites original bytes or silently counts duplicates; sends collisions/divergences to conflict queue.
export function mergeCoordinatorReturn({
  currentSets = [],
  currentImages = [],
  currentConsents = [],
  usedSetIds = [],
  retiredSetIds = [],
  conflicts = [],
  returnPkg,
  mergedAtIso = new Date().toISOString()
}) {
  if (!returnPkg || returnPkg.kind !== 'ACES_Return_Package') {
    throw new Error('Invalid ACES Return Package.');
  }

  const nextSetsMap = new Map(currentSets.map((s) => [s.setId, { ...s }]));
  const nextImagesMap = new Map(currentImages.map((i) => [i.id, { ...i }]));
  const nextConsentsMap = new Map(currentConsents.map((c) => [c.id, { ...c }]));
  const nextConflicts = [...conflicts];
  const mergedUsed = new Set(usedSetIds);
  const mergedRetired = new Set(retiredSetIds);

  for (const id of (returnPkg.usedSetIds || [])) mergedUsed.add(id);
  for (const id of (returnPkg.retiredSetIds || [])) mergedRetired.add(id);

  let setsAdded = 0;
  let imagesAdded = 0;
  let imagesUpdated = 0;
  let skippedDuplicates = 0;
  let conflictsCreated = 0;

  for (const incSet of (returnPkg.sets || [])) {
    if (!incSet?.setId || incSet.isDraft) continue;
    mergedUsed.add(incSet.setId);
    const existing = nextSetsMap.get(incSet.setId);
    if (!existing) {
      nextSetsMap.set(incSet.setId, { ...incSet, revision: incSet.revision || 1 });
      setsAdded++;
    } else {
      const sameOwner = (existing.deviceId === incSet.deviceId) &&
        (existing.subjectCategory === incSet.subjectCategory) &&
        (existing.lightingCategory === incSet.lightingCategory) &&
        ((existing.collectionBucket || '') === (incSet.collectionBucket || ''));
      if (sameOwner) {
        skippedDuplicates++;
      } else {
        const incRev = Number(incSet.revision) || 1;
        const exRev = Number(existing.revision) || 1;
        const baseRev = Number(incSet.baseRevision) || 0;
        if (incRev > exRev && baseRev === exRev) {
          nextSetsMap.set(incSet.setId, { ...existing, ...incSet, revision: incRev });
        } else {
          nextConflicts.push({
            id: generateUid('conf'),
            kind: 'SetConflict',
            setId: incSet.setId,
            imageId: null,
            batchId: returnPkg.batchId,
            reason: `Set ${incSet.setId} metadata collision between existing (${existing.deviceId}/${existing.subjectCategory}) and incoming (${incSet.deviceId}/${incSet.subjectCategory}).`,
            existingRecord: existing,
            incomingRecord: incSet,
            status: 'Open',
            createdAt: mergedAtIso
          });
          conflictsCreated++;
        }
      }
    }
  }

  for (const incImg of (returnPkg.images || [])) {
    if (!incImg?.id) continue;
    const existing = nextImagesMap.get(incImg.id);

    if (!existing) {
      // Check if another image in same Set already has exact same SHA-256 + originalFileName
      const dupInSet = Array.from(nextImagesMap.values()).find(
        (x) => x.setId === incImg.setId && x.sha256 && incImg.sha256 && x.sha256 === incImg.sha256
      );
      if (dupInSet) {
        skippedDuplicates++;
        continue;
      }
      nextImagesMap.set(incImg.id, {
        ...incImg,
        revision: Number(incImg.revision) || 1
      });
      imagesAdded++;
      continue;
    }

    // Same image ID: protect original SHA-256 bytes!
    if (existing.sha256 && incImg.sha256 && existing.sha256 !== incImg.sha256) {
      nextConflicts.push({
        id: generateUid('conf'),
        kind: 'HashCollision',
        setId: incImg.setId,
        imageId: incImg.id,
        batchId: returnPkg.batchId,
        reason: `Image ID ${incImg.id} has different original file hash (existing ${existing.sha256.slice(0, 10)} vs incoming ${incImg.sha256.slice(0, 10)}). Originals are never overwritten.`,
        existingRecord: existing,
        incomingRecord: incImg,
        status: 'Open',
        createdAt: mergedAtIso
      });
      conflictsCreated++;
      continue;
    }

    const incRev = Number(incImg.revision) || 1;
    const exRev = Number(existing.revision) || 1;
    const baseRev = Number(incImg.baseRevision ?? (incRev - 1));
    const differs = imagesHaveFieldDifferences(existing, incImg);

    if (!differs && incRev <= exRev) {
      skippedDuplicates++;
    } else if (incRev > exRev && baseRev === exRev) {
      nextImagesMap.set(incImg.id, {
        ...existing,
        ...incImg,
        sha256: existing.sha256 || incImg.sha256,
        byteLength: existing.byteLength || incImg.byteLength,
        revision: incRev
      });
      imagesUpdated++;
    } else if (differs) {
      nextConflicts.push({
        id: generateUid('conf'),
        kind: 'RevisionConflict',
        setId: incImg.setId,
        imageId: incImg.id,
        batchId: returnPkg.batchId,
        reason: `Concurrent edit conflict on ${incImg.originalFileName || incImg.id} (existing rev ${exRev}, incoming rev ${incRev}, base ${baseRev}).`,
        existingRecord: existing,
        incomingRecord: incImg,
        status: 'Open',
        createdAt: mergedAtIso
      });
      conflictsCreated++;
    } else {
      skippedDuplicates++;
    }
  }

  for (const con of (returnPkg.consents || [])) {
    if (!con?.id) continue;
    if (!nextConsentsMap.has(con.id)) {
      nextConsentsMap.set(con.id, con);
    }
  }

  return {
    sets: Array.from(nextSetsMap.values()),
    images: Array.from(nextImagesMap.values()),
    consents: Array.from(nextConsentsMap.values()),
    usedSetIds: Array.from(mergedUsed),
    retiredSetIds: Array.from(mergedRetired),
    conflicts: nextConflicts,
    summary: {
      batchId: returnPkg.batchId,
      mergedAt: mergedAtIso,
      setsAdded,
      imagesAdded,
      imagesUpdated,
      skippedDuplicates,
      conflictsCreated
    }
  };
}

export function resolveConflictRecord({ conflict, currentSets, currentImages, action }) {
  const nextSets = [...currentSets];
  const nextImages = [...currentImages];

  if (action === 'accept_incoming') {
    if (conflict.kind === 'SetConflict' && conflict.incomingRecord) {
      const idx = nextSets.findIndex((s) => s.setId === conflict.setId);
      if (idx >= 0) {
        nextSets[idx] = {
          ...conflict.incomingRecord,
          revision: (Number(nextSets[idx].revision) || 1) + 1
        };
      }
    } else if (conflict.incomingRecord) {
      const idx = nextImages.findIndex((i) => i.id === conflict.imageId);
      if (idx >= 0) {
        const existing = nextImages[idx];
        nextImages[idx] = {
          ...existing,
          ...conflict.incomingRecord,
          // Never overwrite original file hash if HashCollision unless explicitly resolved; keep existing bytes safe
          sha256: conflict.kind === 'HashCollision' ? existing.sha256 : conflict.incomingRecord.sha256,
          revision: (Number(existing.revision) || 1) + 1
        };
      }
    }
  }

  return {
    sets: nextSets,
    images: nextImages,
    resolvedConflict: {
      ...conflict,
      status: 'Resolved',
      resolution: action,
      resolvedAt: new Date().toISOString()
    }
  };
}

export function mergeClientDecisions({
  images = [],
  deliveryRevisions = [],
  decisions = []
}) {
  const revMap = new Map((deliveryRevisions || []).map((r) => [r.revisionId, r]));
  const nextImages = images.map((i) => ({ ...i }));
  const imgById = new Map(nextImages.map((i) => [i.id, i]));

  let matched = 0;
  let unmatched = 0;

  for (const dec of decisions) {
    const rev = dec.revisionId ? revMap.get(dec.revisionId) : null;
    let targetId = dec.imageId || null;

    if (!targetId && rev && dec.relativePath) {
      const fileEntry = (rev.files || []).find((f) => f.relativePath === dec.relativePath);
      if (fileEntry) targetId = fileEntry.imageId;
    }

    const img = targetId ? imgById.get(targetId) : null;
    if (!img) {
      unmatched++;
      continue;
    }

    if (rev) {
      const revFile = (rev.files || []).find((f) => f.imageId === img.id);
      if (!revFile) {
        unmatched++;
        continue;
      }
      if (dec.sha256 && revFile.sha256 && dec.sha256 !== revFile.sha256) {
        unmatched++;
        continue;
      }
    }

    const normalizedDecision = dec.decision === 'Accepted'
      ? 'Accepted'
      : (dec.decision === 'Rejected' ? 'Rejected' : 'Delivered - Pending');

    img.clientStatus = normalizedDecision;
    img.clientDecisionReason = dec.reason || '';
    img.clientDecisionRevisionId = dec.revisionId || img.clientDecisionRevisionId || null;
    img.clientDecisionAt = new Date().toISOString();
    matched++;
  }

  const accepted = nextImages.filter((i) => i.clientStatus === 'Accepted' && !isImageSuperseded(i)).length;
  const rejected = nextImages.filter((i) => i.clientStatus === 'Rejected' && !isImageSuperseded(i)).length;
  const pending = nextImages.filter((i) => i.clientStatus === 'Delivered - Pending' && !isImageSuperseded(i)).length;
  const adjudicated = accepted + rejected;
  const acceptancePct = adjudicated > 0 ? Number(((accepted / adjudicated) * 100).toFixed(2)) : null;

  return {
    images: nextImages,
    matched,
    unmatched,
    summary: {
      accepted,
      rejected,
      pending,
      adjudicated,
      acceptancePct
    }
  };
}
