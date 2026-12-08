import {
  BUCKET_MAP,
  IMAGE_TYPE_MAP,
  MIN_SET_IMAGES,
  TARGET_SET_IMAGES
} from './constants.js';
import {
  computeSetFolderName,
  computeSetImageNames,
  isDeliveryJpeg,
  isImageSuperseded,
  isImageTestFixture,
  isValidClientSubject,
  sortSetImages
} from './naming.js';
import { computeSimilarityScore } from './ui-helpers.js';

export function imageNeedsCurationAi(img) {
  const ai = img?.aiAnalysis;
  if (!ai) return true;
  if (typeof ai.fitsSetSubject !== 'boolean') return true;
  if (typeof ai.sharpnessScore !== 'number') return true;
  if (typeof ai.qualityScore !== 'number') return true;
  return false;
}

export function evaluateSubjectFit(set, img) {
  const protectedFromDelete = Boolean(
    img?.clientStatus === 'Accepted' ||
    img?.clientStatus === 'Delivered - Pending' ||
    img?.qaStatus === 'Internally Approved' ||
    img?.qcStatus === 'Pass' ||
    img?.qcStatus === 'Double-Reviewed'
  );

  const ai = img?.aiAnalysis;
  if (!ai) {
    return {
      fits: true,
      analyzed: false,
      reason: 'Pending Gemini AI check',
      confidence: 0,
      isGarbage: false,
      protectedFromDelete
    };
  }

  const confidence = Number.isFinite(Number(ai.confidence)) ? Number(ai.confidence) : 0.75;
  if (ai.isUnusableGarbage) {
    return {
      fits: false,
      analyzed: true,
      reason: ai.subjectFitReason || 'Unusable accidental or obstructed frame.',
      confidence,
      isGarbage: true,
      protectedFromDelete
    };
  }

  const bucketCode = set?.collectionBucket || '';
  const bucketDef = bucketCode ? BUCKET_MAP[bucketCode] : null;
  const allowedSubjects = bucketDef?.allowedSubjects || [];

  if (ai.fitsSetSubject === false) {
    return {
      fits: false,
      analyzed: true,
      reason: ai.subjectFitReason || 'Does not fit assigned set subject.',
      confidence,
      isGarbage: false,
      protectedFromDelete
    };
  }

  if (
    bucketDef &&
    ai.collectionBucket &&
    ai.collectionBucket !== bucketCode &&
    ai.clientSubject &&
    !allowedSubjects.includes(ai.clientSubject) &&
    confidence >= 0.72
  ) {
    return {
      fits: false,
      analyzed: true,
      reason: ai.subjectFitReason || `Detected ${ai.clientSubject} instead of assigned ${bucketDef.label}`,
      confidence,
      isGarbage: false,
      protectedFromDelete
    };
  }

  return {
    fits: true,
    analyzed: true,
    reason: ai.subjectFitReason || 'Matches assigned set subject.',
    confidence,
    isGarbage: false,
    protectedFromDelete
  };
}

function getEffectiveSharpnessScore(img) {
  const ai = img?.aiAnalysis;
  if (typeof ai?.sharpnessScore === 'number') return ai.sharpnessScore;
  if (img?.imageType === 'Sharp') return 88;
  if (img?.tf === 'T') return 76;
  if (img?.blurSeverity === 'Mild') return 52;
  if (img?.blurSeverity === 'Moderate') return 35;
  return 18;
}

function getEffectiveQualityScore(img) {
  const ai = img?.aiAnalysis;
  if (typeof ai?.qualityScore === 'number') return ai.qualityScore;
  if (ai?.isUnusableGarbage) return 10;
  return img?.tf === 'T' ? 80 : 72;
}

export function scoreSharpReferenceCandidate(set, img, fitInfo = null) {
  const fit = fitInfo || evaluateSubjectFit(set, img);
  const ai = img?.aiAnalysis || {};
  const exif = img?.exif || {};
  const isPrimarySharpPool = Boolean(fit.fits && isDeliveryJpeg(img) && img?.imageType === 'Sharp' && img?.tf === 'T');

  const sharpnessScore = getEffectiveSharpnessScore(img);
  const qualityScore = getEffectiveQualityScore(img);
  const confidence = Number.isFinite(Number(ai.confidence)) ? Number(ai.confidence) : 0.75;
  const exifBonus = exif.status === 'OK' ? 10 : (exif.status === 'Partial' ? 3 : -12);

  const score =
    sharpnessScore * 0.48 +
    qualityScore * 0.24 +
    (confidence * 100) * 0.14 +
    (isPrimarySharpPool ? 14 : (img?.tf === 'T' ? 4 : -25)) +
    exifBonus +
    (!ai.needsManualReview ? 4 : -4) +
    (isPrimarySharpPool && !img?.zoomUsedAtCapture ? 2 : 0);

  return {
    score: Number(score.toFixed(2)),
    isPrimarySharpPool,
    sharpnessScore,
    qualityScore,
    reason: `Sharpness ${sharpnessScore} • Quality ${qualityScore} • EXIF ${exif.status || 'Unknown'}${isPrimarySharpPool ? ' • T/Sharp' : ' • Fallback'}`
  };
}

export function scoreBestPhotoCandidate(_set, img, selectedImages = [], typeCounts = new Map(), targetCount = TARGET_SET_IMAGES) {
  const ai = img?.aiAnalysis || {};
  const exif = img?.exif || {};
  const qualityScore = getEffectiveQualityScore(img);
  const sharpnessScore = getEffectiveSharpnessScore(img);
  const confidence = Number.isFinite(Number(ai.confidence)) ? Number(ai.confidence) : 0.75;
  const imgType = img?.imageType || 'Defocus';
  const isBlurTarget = Boolean(IMAGE_TYPE_MAP[imgType]?.isBlurTarget);
  const count = typeCounts.get(imgType) || 0;

  const exifBonus = exif.status === 'OK' ? 14 : (exif.status === 'Partial' ? 4 : -15);

  let diversityBonus = 0;
  if (count === 0 && isBlurTarget) diversityBonus = 24;
  else if (count === 0 && imgType === 'Macro') diversityBonus = 12;
  else if (count === 0 && imgType === 'Sharp') diversityBonus = 4;
  else if (count === 1 && isBlurTarget) diversityBonus = 8;
  else if (count >= 2) diversityBonus = -6 * (count - 1);

  const fSelected = (selectedImages || []).filter((s) => s?.tf === 'F').length;
  let tfBonus = 0;
  if (img?.tf === 'F' && fSelected < Math.max(1, targetCount - 2)) {
    tfBonus = 10;
  } else if (img?.tf === 'T' && (imgType === 'Bokeh' || imgType === 'Macro')) {
    tfBonus = 6;
  }

  let maxSimilarity = 0;
  if (img?.thumbFingerprint && Array.isArray(selectedImages)) {
    for (const sel of selectedImages) {
      if (!sel?.thumbFingerprint) continue;
      const sim = computeSimilarityScore(img.thumbFingerprint, sel.thumbFingerprint);
      if (sim > maxSimilarity) maxSimilarity = sim;
    }
  }
  const isNearDuplicate = maxSimilarity >= 0.90;
  const dupPenalty = maxSimilarity >= 0.94 ? -40 : (maxSimilarity >= 0.90 ? -18 : 0);
  const manualReviewPenalty = ai.needsManualReview ? -6 : 0;

  const score =
    qualityScore * 0.50 +
    (confidence * 100) * 0.15 +
    exifBonus +
    diversityBonus +
    tfBonus +
    dupPenalty +
    manualReviewPenalty;

  const reasonParts = [`Quality ${qualityScore}`, imgType];
  if (count === 0 && isBlurTarget) reasonParts.push('unique blur type');
  if (exif.status === 'OK') reasonParts.push('EXIF OK');
  if (maxSimilarity >= 0.90) reasonParts.push(`${Math.round(maxSimilarity * 100)}% similar`);

  return {
    score: Number(score.toFixed(2)),
    qualityScore,
    sharpnessScore,
    maxSimilarity: Number(maxSimilarity.toFixed(3)),
    isNearDuplicate,
    reason: reasonParts.join(' • ')
  };
}

function inferMajoritySubject(set, items = [], sharpRef = null) {
  const bucketCode = set?.collectionBucket || '';
  const bucketDef = bucketCode ? BUCKET_MAP[bucketCode] : null;
  const allowed = bucketDef?.allowedSubjects || [];
  const currentSubject = set?.subjectCategory || '';

  const votes = new Map();
  for (const it of items) {
    const cand = it?.image?.aiAnalysis?.clientSubject || it?.image?.overrideSubject || '';
    if (!isValidClientSubject(cand)) continue;
    if (allowed.length > 0 && !allowed.includes(cand)) continue;
    votes.set(cand, (votes.get(cand) || 0) + 1);
  }

  const sharpCand = sharpRef?.image?.aiAnalysis?.clientSubject || sharpRef?.image?.overrideSubject || '';
  const sharpValid = isValidClientSubject(sharpCand) && (allowed.length === 0 || allowed.includes(sharpCand));

  let topSubject = '';
  let topCount = 0;
  for (const [subj, cnt] of votes.entries()) {
    if (cnt > topCount) {
      topSubject = subj;
      topCount = cnt;
    }
  }

  if (bucketCode === 'PeoplePlan') {
    const groupVotes = votes.get('PeopleGroup') || 0;
    const personVotes = votes.get('People') || 0;
    if (groupVotes > personVotes) return 'PeopleGroup';
    if (personVotes > groupVotes) return 'People';
    if (sharpValid && (sharpCand === 'PeopleGroup' || sharpCand === 'People')) return sharpCand;
    if (isValidClientSubject(currentSubject) && (currentSubject === 'People' || currentSubject === 'PeopleGroup')) {
      return currentSubject;
    }
    return 'People';
  }

  if (!isValidClientSubject(currentSubject)) {
    if (sharpValid) return sharpCand;
    if (isValidClientSubject(topSubject)) return topSubject;
    return bucketDef?.defaultClientSubject || '';
  }

  return currentSubject;
}

export function planBatchCuration(
  set,
  images = [],
  { targetCount = TARGET_SET_IMAGES, minKeepCount = MIN_SET_IMAGES } = {}
) {
  const safeTarget = Math.max(1, Math.min(50, Math.round(Number(targetCount) || TARGET_SET_IMAGES)));
  const safeMin = Math.max(1, Math.min(safeTarget, Math.round(Number(minKeepCount) || MIN_SET_IMAGES)));

  const activeImages = sortSetImages(
    (images || []).filter((i) => !isImageSuperseded(i) && !isImageTestFixture(i))
  );

  const offSubjectItems = [];
  const fittingEntries = [];
  let totalAnalyzedCount = 0;

  for (const img of activeImages) {
    const fitInfo = evaluateSubjectFit(set, img);
    if (fitInfo.analyzed) totalAnalyzedCount++;
    if (!fitInfo.fits) {
      offSubjectItems.push({
        imageId: img.id,
        image: img,
        fitInfo,
        reason: fitInfo.reason,
        confidence: fitInfo.confidence,
        isGarbage: fitInfo.isGarbage,
        recommendedDelete: !fitInfo.protectedFromDelete,
        protectedFromDelete: fitInfo.protectedFromDelete,
        sharpnessScore: getEffectiveSharpnessScore(img),
        qualityScore: getEffectiveQualityScore(img)
      });
    } else {
      fittingEntries.push({ image: img, fitInfo });
    }
  }

  const preservedNonJpegs = [];
  const fittingJpegs = [];
  for (const entry of fittingEntries) {
    if (isDeliveryJpeg(entry.image)) {
      fittingJpegs.push(entry);
    } else {
      preservedNonJpegs.push({
        imageId: entry.image.id,
        image: entry.image,
        fitInfo: entry.fitInfo,
        reason: entry.image?.exif?.format === 'HEIC' ? 'Preserved HEIC original (convert to .JPG for delivery)' : 'Non-JPEG file'
      });
    }
  }

  // Exact sha256 deduplication among fitting JPEGs
  const bySha = new Map();
  const unhashedEntries = [];
  for (const entry of fittingJpegs) {
    const sha = entry.image?.sha256;
    if (!sha) {
      unhashedEntries.push(entry);
      continue;
    }
    if (!bySha.has(sha)) bySha.set(sha, []);
    bySha.get(sha).push(entry);
  }

  const overflowItems = [];
  const uniqueJpegs = [...unhashedEntries];

  for (const group of bySha.values()) {
    if (group.length === 1) {
      uniqueJpegs.push(group[0]);
      continue;
    }
    const ranked = group
      .map((entry) => ({
        entry,
        rankScore:
          scoreSharpReferenceCandidate(set, entry.image, entry.fitInfo).score +
          (entry.image?.exif?.status === 'OK' ? 20 : 0)
      }))
      .sort((a, b) => b.rankScore - a.rankScore);

    uniqueJpegs.push(ranked[0].entry);
    for (let k = 1; k < ranked.length; k++) {
      const dup = ranked[k].entry;
      overflowItems.push({
        imageId: dup.image.id,
        image: dup.image,
        fitInfo: dup.fitInfo,
        isExactDuplicate: true,
        isNearDuplicate: false,
        recommendedDelete: !dup.fitInfo.protectedFromDelete,
        protectedFromDelete: dup.fitInfo.protectedFromDelete,
        score: ranked[k].rankScore,
        sharpnessScore: getEffectiveSharpnessScore(dup.image),
        qualityScore: getEffectiveQualityScore(dup.image),
        reason: 'Exact duplicate file hash in batch'
      });
    }
  }

  // Select best Sharp Reference candidate
  let sharpEntry = null;
  let sharpRefScore = null;
  let sharpRefWasFallback = false;

  if (uniqueJpegs.length > 0) {
    const scoredSharp = uniqueJpegs.map((entry) => ({
      entry,
      sharpScore: scoreSharpReferenceCandidate(set, entry.image, entry.fitInfo)
    }));
    const primaryPool = scoredSharp.filter((s) => s.sharpScore.isPrimarySharpPool);
    if (primaryPool.length > 0) {
      primaryPool.sort((a, b) => b.sharpScore.score - a.sharpScore.score);
      sharpEntry = primaryPool[0].entry;
      sharpRefScore = primaryPool[0].sharpScore;
    } else {
      scoredSharp.sort(
        (a, b) =>
          b.sharpScore.sharpnessScore - a.sharpScore.sharpnessScore ||
          b.sharpScore.score - a.sharpScore.score
      );
      sharpEntry = scoredSharp[0].entry;
      sharpRefScore = scoredSharp[0].sharpScore;
      sharpRefWasFallback = true;
    }
  }

  // Greedily select best remaining photos up to safeTarget
  const chosen = [];
  const typeCounts = new Map();
  if (sharpEntry) {
    chosen.push({
      entry: sharpEntry,
      role: 'sharp_ref',
      score: sharpRefScore.score,
      sharpnessScore: sharpRefScore.sharpnessScore,
      qualityScore: sharpRefScore.qualityScore,
      reason: sharpRefScore.reason
    });
    const st = sharpEntry.image?.imageType || 'Sharp';
    typeCounts.set(st, 1);
  }

  const remainingPool = uniqueJpegs.filter((e) => !sharpEntry || e.image.id !== sharpEntry.image.id);
  while (chosen.length < safeTarget && remainingPool.length > 0) {
    const selectedImgs = chosen.map((c) => c.entry.image);
    let bestIdx = 0;
    let bestEval = scoreBestPhotoCandidate(set, remainingPool[0].image, selectedImgs, typeCounts, safeTarget);
    for (let idx = 1; idx < remainingPool.length; idx++) {
      const ev = scoreBestPhotoCandidate(set, remainingPool[idx].image, selectedImgs, typeCounts, safeTarget);
      if (ev.score > bestEval.score) {
        bestEval = ev;
        bestIdx = idx;
      }
    }
    const picked = remainingPool.splice(bestIdx, 1)[0];
    chosen.push({
      entry: picked,
      role: 'best_photo',
      score: bestEval.score,
      sharpnessScore: bestEval.sharpnessScore,
      qualityScore: bestEval.qualityScore,
      reason: bestEval.reason
    });
    const pt = picked.image?.imageType || 'Defocus';
    typeCounts.set(pt, (typeCounts.get(pt) || 0) + 1);
  }

  if (remainingPool.length > 0) {
    const finalSelectedImgs = chosen.map((c) => c.entry.image);
    for (const extra of remainingPool) {
      const ev = scoreBestPhotoCandidate(set, extra.image, finalSelectedImgs, typeCounts, safeTarget);
      overflowItems.push({
        imageId: extra.image.id,
        image: extra.image,
        fitInfo: extra.fitInfo,
        isExactDuplicate: false,
        isNearDuplicate: ev.isNearDuplicate,
        recommendedDelete: false,
        protectedFromDelete: extra.fitInfo.protectedFromDelete,
        score: ev.score,
        sharpnessScore: ev.sharpnessScore,
        qualityScore: ev.qualityScore,
        reason: ev.isNearDuplicate
          ? `Near-duplicate of selected photo (${Math.round(ev.maxSimilarity * 100)}%)`
          : `Lower-ranked extra beyond target ${safeTarget}`
      });
    }
  }

  const sharpItemRaw = chosen.find((c) => c.role === 'sharp_ref') || null;
  const otherTs = chosen
    .filter((c) => c.role !== 'sharp_ref' && c.entry.image?.tf === 'T')
    .sort((a, b) => b.score - a.score);
  const otherFs = chosen
    .filter((c) => c.role !== 'sharp_ref' && c.entry.image?.tf !== 'T')
    .sort((a, b) => b.score - a.score);
  const orderedChosen = [sharpItemRaw, ...otherTs, ...otherFs].filter(Boolean);

  const suggestedSetSubject = inferMajoritySubject(
    set,
    orderedChosen.map((c) => c.entry),
    sharpItemRaw?.entry || null
  );

  const previewSet = {
    ...(set || {}),
    subjectCategory: isValidClientSubject(suggestedSetSubject) ? suggestedSetSubject : (set?.subjectCategory || '')
  };
  const previewFolderName = computeSetFolderName(previewSet);

  const previewInputImages = orderedChosen.map((c, idx) => {
    const im = c.entry.image;
    const cleanOverride = im.overrideSubject && im.overrideSubject === previewSet.subjectCategory
      ? null
      : im.overrideSubject;
    return {
      ...im,
      sortOrder: idx + 1,
      overrideSubject: cleanOverride
    };
  });
  const computedPreviewNames = computeSetImageNames(previewSet, previewInputImages);
  const previewById = new Map(computedPreviewNames.map((n) => [n.imageId, n]));

  const selectedItems = orderedChosen.map((c) => {
    const im = c.entry.image;
    const named = previewById.get(im.id);
    return {
      imageId: im.id,
      image: im,
      fitInfo: c.entry.fitInfo,
      role: c.role,
      score: c.score,
      sharpnessScore: c.sharpnessScore,
      qualityScore: c.qualityScore,
      reason: c.reason,
      sequenceCode: named?.sequenceCode || '??',
      previewFileName: named?.fileName || im.originalFileName,
      previewRelativePath: named?.relativePath || `${previewFolderName}/${im.originalFileName}`
    };
  });

  const sharpRefItem = selectedItems.find((s) => s.role === 'sharp_ref') || null;

  const warnings = [];
  if (selectedItems.length < safeMin) {
    warnings.push(`Only ${selectedItems.length} eligible fitting .JPG(s) found (minimum ${safeMin} required).`);
  }
  if (sharpRefWasFallback) {
    warnings.push('No tagged Sharp/True photo found — highest-sharpness photo picked as fallback Sharp reference (promote to T/Sharp or add a sharp ref).');
  }
  if (offSubjectItems.some((o) => o.protectedFromDelete)) {
    warnings.push('Some off-subject photos are already QA-approved or client-accepted and were left unchecked for safety.');
  }
  if (activeImages.some((i) => isDeliveryJpeg(i) && imageNeedsCurationAi(i))) {
    warnings.push('Some delivery .JPGs have not yet been scored by Gemini Vision — run AI check for complete subject-fit detection.');
  }

  return {
    setId: set?.setId || '',
    targetCount: safeTarget,
    minKeepCount: safeMin,
    previewFolderName,
    suggestedSetSubject,
    sharpRefItem,
    sharpRefWasFallback,
    selectedItems,
    overflowItems,
    offSubjectItems,
    preservedNonJpegs,
    totalAnalyzedCount,
    totalActiveCount: activeImages.length,
    warnings
  };
}

export function buildCuratedRecords(set, images = [], plan, overrides = {}) {
  const {
    selectedSharpRefId,
    keepIds,
    deleteIds,
    applySetSubject = true,
    promoteSharpRefIfNeeded = false
  } = overrides || {};

  const defaultDeleteIds = [
    ...(plan?.offSubjectItems || []).filter((x) => x.recommendedDelete).map((x) => x.imageId),
    ...(plan?.overflowItems || []).filter((x) => x.recommendedDelete).map((x) => x.imageId)
  ];
  const deleteSet = new Set(deleteIds !== undefined ? deleteIds : defaultDeleteIds);

  const defaultKeepIds = (plan?.selectedItems || []).map((s) => s.imageId);
  const keepList = keepIds !== undefined ? keepIds : defaultKeepIds;
  const keepSet = new Set(keepList.filter((id) => !deleteSet.has(id)));

  const activeImages = sortSetImages(
    (images || []).filter((i) => !isImageSuperseded(i) && !isImageTestFixture(i))
  );
  const inactiveImages = (images || []).filter((i) => isImageSuperseded(i) || isImageTestFixture(i));
  const deletedImages = (images || []).filter((i) => deleteSet.has(i.id));
  const keptActive = activeImages.filter((i) => !deleteSet.has(i.id));

  let finalSharpRefId = null;
  if (selectedSharpRefId && !deleteSet.has(selectedSharpRefId) && keptActive.some((i) => i.id === selectedSharpRefId)) {
    finalSharpRefId = selectedSharpRefId;
  } else if (plan?.sharpRefItem?.imageId && !deleteSet.has(plan.sharpRefItem.imageId) && keptActive.some((i) => i.id === plan.sharpRefItem.imageId)) {
    finalSharpRefId = plan.sharpRefItem.imageId;
  } else {
    const firstSharp = keptActive.find((i) => isDeliveryJpeg(i) && i.imageType === 'Sharp');
    const firstJpg = keptActive.find((i) => isDeliveryJpeg(i));
    finalSharpRefId = (firstSharp || firstJpg || keptActive[0])?.id || null;
  }

  const nextSetSubject =
    applySetSubject && isValidClientSubject(plan?.suggestedSetSubject)
      ? plan.suggestedSetSubject
      : (set?.subjectCategory || '');

  const nowIso = new Date().toISOString();
  const updatedSet = {
    ...(set || {}),
    subjectCategory: nextSetSubject,
    primaryReferenceImageId: finalSharpRefId,
    lastAutoCuratedAt: nowIso,
    updatedAt: nowIso,
    revision: (Number(set?.revision) || 1) + 1
  };

  const scoreById = new Map();
  for (const s of (plan?.selectedItems || [])) {
    scoreById.set(s.imageId, s);
  }
  for (const o of (plan?.overflowItems || [])) {
    scoreById.set(o.imageId, o);
  }

  const sharpImg = keptActive.filter((i) => i.id === finalSharpRefId);
  const keepTs = keptActive.filter((i) => i.id !== finalSharpRefId && keepSet.has(i.id) && i.tf === 'T')
    .sort((a, b) => (scoreById.get(b.id)?.score ?? 0) - (scoreById.get(a.id)?.score ?? 0));
  const keepFs = keptActive.filter((i) => i.id !== finalSharpRefId && keepSet.has(i.id) && i.tf !== 'T')
    .sort((a, b) => (scoreById.get(b.id)?.score ?? 0) - (scoreById.get(a.id)?.score ?? 0));
  const keptExtras = keptActive.filter((i) => i.id !== finalSharpRefId && !keepSet.has(i.id));

  const orderedKept = [...sharpImg, ...keepTs, ...keepFs, ...keptExtras];

  const preNamedKept = orderedKept.map((img, idx) => {
    const isSharpRef = img.id === finalSharpRefId;
    const shouldPromote = isSharpRef && promoteSharpRefIfNeeded && img.imageType !== 'Sharp';
    const nextOverrideSubject = img.overrideSubject && img.overrideSubject === nextSetSubject
      ? null
      : (img.overrideSubject ?? null);
    const metaInfo = scoreById.get(img.id);

    return {
      ...img,
      sha256: img.sha256,
      byteLength: img.byteLength,
      exif: img.exif,
      originalFileName: img.originalFileName,
      storagePath: img.storagePath,
      thumbStoragePath: img.thumbStoragePath,
      sortOrder: idx + 1,
      isAutoSelectedSharpRef: isSharpRef,
      referenceImageId: isSharpRef ? null : (finalSharpRefId || null),
      overrideSubject: nextOverrideSubject,
      ...(shouldPromote
        ? {
            tf: 'T',
            imageType: 'Sharp',
            bokehStrength: null,
            bokehSource: null,
            blurSeverity: 'Not Applicable',
            blurExtent: 'Not Applicable'
          }
        : {}),
      curationMeta: {
        autoCuratedAt: nowIso,
        role: isSharpRef ? 'sharp_ref' : (keepSet.has(img.id) ? 'best_photo' : 'kept_extra'),
        qualityScore: metaInfo?.qualityScore ?? getEffectiveQualityScore(img),
        sharpnessScore: metaInfo?.sharpnessScore ?? getEffectiveSharpnessScore(img),
        fitsSetSubject: true
      }
    };
  });

  const namedList = computeSetImageNames(updatedSet, [...preNamedKept, ...inactiveImages]);
  const namedById = new Map(namedList.map((n) => [n.imageId, n]));

  const updatedImages = preNamedKept.map((img) => {
    const named = namedById.get(img.id);
    if (!named) return img;
    return {
      ...img,
      deliveryFileName: named.fileName,
      deliveryRelativePath: named.relativePath
    };
  });

  return {
    updatedSet,
    updatedImages,
    deletedImages,
    summary: {
      setId: updatedSet.setId,
      folderName: computeSetFolderName(updatedSet),
      sharpRefId: finalSharpRefId,
      keptCount: updatedImages.length,
      deletedCount: deletedImages.length
    }
  };
}
