import { computeCollectorWorkflowState } from './collector-workflow.js';
import {
  BLUR_DISTRIBUTION_CATEGORIES,
  MIN_SET_IMAGES,
  TARGET_SET_IMAGES
} from './constants.js';
import { computeSetFolderName, isImageRejectedOrHeld, isImageSuperseded } from './naming.js';

export const COLLECTOR_TABS = [
  { id: 'capture', label: 'Capture' },
  { id: 'sets', label: 'My Sets' },
  { id: 'guide', label: 'Guide & Phone' }
];

export const ADMIN_TABS = [
  { id: 'dashboard', label: 'QA & Gallery' },
  { id: 'sets', label: 'All Sets' },
  { id: 'quotas', label: 'Quotas' },
  { id: 'devices-export', label: 'Ops & Export' }
];

export function isWorkspaceAuthenticated(auth) {
  return Boolean(auth?.authenticated);
}

export function isAdminUser(auth) {
  return Boolean(auth?.authenticated && (!auth.role || auth.role === 'admin'));
}

export function isEmployeeUser(auth) {
  return Boolean(auth?.authenticated && auth.role === 'employee');
}

export function getEffectiveRole(adminAuth, adminPreviewAsCollector = false) {
  if (isAdminUser(adminAuth) && !adminPreviewAsCollector) {
    return 'admin';
  }
  return 'collector';
}

export function getTabsForRole(role) {
  return role === 'admin' ? ADMIN_TABS : COLLECTOR_TABS;
}

export function normalizeTabForRole(tab, role) {
  const allowed = getTabsForRole(role);
  if (allowed.some((t) => t.id === tab)) {
    return tab;
  }
  if (role === 'collector') {
    if (tab === 'new-set' || tab === 'dashboard') return 'capture';
    return 'capture';
  }
  if (tab === 'capture' || tab === 'guide') {
    return 'dashboard';
  }
  return 'dashboard';
}

export function buildSubmissionDeviceLedger({
  sets = [],
  images = [],
  devices = [],
  sessionHistory = []
} = {}) {
  const devMap = new Map(
    (devices || []).map((d) => [d.deviceId, d])
  );

  const sessionBySetId = new Map();
  for (const sess of (sessionHistory || [])) {
    if (!sess || !Array.isArray(sess.setIds)) continue;
    for (const sid of sess.setIds) {
      if (sid && !sessionBySetId.has(sid)) {
        sessionBySetId.set(sid, sess);
      }
    }
  }

  const imgsBySet = new Map();
  for (const img of (images || [])) {
    if (!img || isImageSuperseded(img) || img.isTestFixture) continue;
    if (!imgsBySet.has(img.setId)) imgsBySet.set(img.setId, []);
    imgsBySet.get(img.setId).push(img);
  }

  const submissions = [];
  for (const set of (sets || [])) {
    if (!set) continue;
    const setImgs = imgsBySet.get(set.setId) || [];
    const matchedSession = sessionBySetId.get(set.setId) || null;
    const firstImgWithEmail = setImgs.find((im) => im.uploadedByEmail);
    const firstImgWithName = setImgs.find((im) => im.uploadedByName);

    const submitterEmail =
      set.submittedByEmail ||
      set.createdByEmail ||
      matchedSession?.collectorEmail ||
      firstImgWithEmail?.uploadedByEmail ||
      null;
    const submitterName =
      set.submittedByName ||
      set.createdByName ||
      matchedSession?.collectorId ||
      firstImgWithName?.uploadedByName ||
      submitterEmail ||
      'Unassigned Collector';

    const deviceId = set.deviceId || matchedSession?.deviceId || 'Unknown';
    const regDev = devMap.get(deviceId) || null;
    const regDevLabel = regDev
      ? `${regDev.manufacturer || ''} ${regDev.model || ''}`.trim()
      : '';

    const exifDeviceSet = new Set();
    for (const im of setImgs) {
      const makeModel = [im.exif?.make, im.exif?.model]
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .join(' ');
      if (makeModel) exifDeviceSet.add(makeModel);
    }
    const exifDevices = Array.from(exifDeviceSet);

    const deviceName =
      regDevLabel ||
      set.deviceLabel ||
      matchedSession?.deviceLabel ||
      exifDevices[0] ||
      deviceId;

    let deviceMismatch = false;
    if (regDev?.model && exifDevices.length > 0) {
      const modelNorm = regDev.model.trim().toLowerCase();
      deviceMismatch = !exifDevices.some((ex) => ex.toLowerCase().includes(modelNorm));
    }

    const sharpCount = setImgs.filter((im) => im.imageType === 'Sharp').length;
    const blurCount = Math.max(0, setImgs.length - sharpCount);
    const approvedCount = setImgs.filter((im) => im.qaStatus === 'Internally Approved' || im.qcStatus === 'Pass').length;
    const reshootCount = setImgs.filter((im) => isImageRejectedOrHeld(im)).length;

    const submissionStatus =
      set.submissionStatus ||
      (matchedSession?.uploadedForQa ? 'Submitted for QA' : 'In Progress');

    const submittedAt =
      set.submittedForQaAt ||
      matchedSession?.endedAt ||
      set.updatedAt ||
      set.createdAt ||
      '';

    submissions.push({
      setId: set.setId,
      folderName: computeSetFolderName(set),
      collectionBucket: set.collectionBucket || 'FoodDaily',
      lightingCategory: set.lightingCategory || 'Daylight',
      submissionStatus,
      submittedAt,
      submitterEmail,
      submitterName,
      deviceId,
      deviceName,
      exifDevices,
      deviceMismatch,
      clientPlatform: set.submittedFromClient || matchedSession?.clientDevice || '',
      photoCount: setImgs.length,
      sharpCount,
      blurCount,
      approvedCount,
      reshootCount
    });
  }

  submissions.sort((a, b) => {
    const ta = a.submittedAt ? Date.parse(a.submittedAt) : 0;
    const tb = b.submittedAt ? Date.parse(b.submittedAt) : 0;
    if (Number.isFinite(ta) && Number.isFinite(tb) && tb !== ta) return tb - ta;
    return String(b.setId).localeCompare(String(a.setId));
  });

  const empMap = new Map();
  const devLedgerMap = new Map();

  for (const sub of submissions) {
    const empKey = (sub.submitterEmail || sub.submitterName || 'Unassigned Collector').toLowerCase();
    if (!empMap.has(empKey)) {
      empMap.set(empKey, {
        key: empKey,
        email: sub.submitterEmail,
        name: sub.submitterName,
        setCount: 0,
        submittedCount: 0,
        photoCount: 0,
        devicesUsed: new Set()
      });
    }
    const emp = empMap.get(empKey);
    emp.setCount++;
    if (sub.submissionStatus === 'Submitted for QA') emp.submittedCount++;
    emp.photoCount += sub.photoCount;
    if (sub.deviceId) {
      emp.devicesUsed.add(sub.deviceName && sub.deviceName !== sub.deviceId ? `${sub.deviceId} (${sub.deviceName})` : sub.deviceId);
    }

    const dKey = sub.deviceId || 'Unknown';
    if (!devLedgerMap.has(dKey)) {
      devLedgerMap.set(dKey, {
        deviceId: dKey,
        deviceName: sub.deviceName,
        setCount: 0,
        photoCount: 0,
        submitters: new Set()
      });
    }
    const dl = devLedgerMap.get(dKey);
    dl.setCount++;
    dl.photoCount += sub.photoCount;
    dl.submitters.add(sub.submitterEmail || sub.submitterName);
  }

  const byEmployee = Array.from(empMap.values())
    .map((e) => ({
      email: e.email,
      name: e.name,
      setCount: e.setCount,
      submittedCount: e.submittedCount,
      photoCount: e.photoCount,
      devicesUsed: Array.from(e.devicesUsed)
    }))
    .sort((a, b) => b.setCount - a.setCount || a.name.localeCompare(b.name));

  const byDevice = Array.from(devLedgerMap.values())
    .map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      setCount: d.setCount,
      photoCount: d.photoCount,
      submitters: Array.from(d.submitters)
    }))
    .sort((a, b) => b.setCount - a.setCount || a.deviceId.localeCompare(b.deviceId));

  return {
    submissions,
    byEmployee,
    byDevice
  };
}

const BLUR_EFFECT_META = {
  Bokeh: {
    shortLabel: 'Background Bokeh',
    tip: 'Subject sharp, distant background softly blurred (Portrait or close-up).',
    defaultTf: 'T',
    bokehStrength: 'Weak',
    bokehSource: 'Optical',
    core: true
  },
  Defocus: {
    shortLabel: 'Defocus Blur',
    tip: 'Tap focus closer or farther so the main subject is out of focus.',
    defaultTf: 'F',
    core: true
  },
  CameraMotion: {
    shortLabel: 'Camera Shake',
    tip: 'Move or gently pan your phone while pressing the shutter.',
    defaultTf: 'F',
    core: true
  },
  SubjectMotion: {
    shortLabel: 'Subject Motion',
    tip: 'Hold phone steady while the person, pet, or object moves.',
    defaultTf: 'F',
    core: true
  },
  Combined: {
    shortLabel: 'Combined Blur',
    tip: 'Natural mix of two blur sources (e.g., handshake + moving subject).',
    defaultTf: 'F',
    core: false
  },
  Environment: {
    shortLabel: 'Environment / Glass',
    tip: 'Shoot through rain, mist, steam, frosted glass, or lens haze.',
    defaultTf: 'F',
    core: false
  },
  Zoom: {
    shortLabel: 'Zoom Blur',
    tip: 'Use 3x–10x zoom when zoom adds genuine optical softness/blur.',
    defaultTf: 'F',
    core: false
  }
};

export const REQUIRED_BLUR_EFFECTS = BLUR_DISTRIBUTION_CATEGORIES.map((cat) => {
  const meta = BLUR_EFFECT_META[cat.code] || {};
  return {
    code: cat.code,
    label: meta.shortLabel || cat.label,
    desc: cat.label,
    tip: meta.tip || cat.label,
    basePct: cat.basePct,
    defaultTf: meta.defaultTf || 'F',
    bokehStrength: meta.bokehStrength || null,
    bokehSource: meta.bokehSource || null,
    core: Boolean(meta.core)
  };
});

export const OPTIONAL_CAPTURE_EFFECTS = [
  {
    code: 'Macro',
    label: 'Macro Close-Up',
    tip: 'Very close-up shot focusing cleanly on fine surface detail.',
    defaultTf: 'T',
    core: false
  }
];

export function computeCollectorSessionStage(set, images = [], consents = []) {
  const safeSet = set || {};
  const workflow = computeCollectorWorkflowState(safeSet, images, consents);
  const activeItems = (workflow.validation?.computedNames || []).filter(
    (it) => !it.superseded && !it.testFixture
  );

  const sharpRefItem =
    activeItems.find((it) => safeSet.primaryReferenceImageId && it.imageId === safeSet.primaryReferenceImageId && it.deliveryJpeg) ||
    activeItems.find((it) => safeSet.primaryReferenceImageId && it.imageId === safeSet.primaryReferenceImageId) ||
    activeItems.find((it) => it.imageType === 'Sharp' && it.deliveryJpeg) ||
    activeItems.find((it) => it.imageType === 'Sharp') ||
    null;

  const sharpRefId = sharpRefItem?.imageId || null;
  const blurItems = activeItems.filter((it) => it.imageId !== sharpRefId);

  const eligibleBlurItems = blurItems.filter(
    (it) => it.deliveryJpeg && !isImageRejectedOrHeld(it.image) && it.subjectResolved
  );

  const effectCounts = {};
  for (const eff of REQUIRED_BLUR_EFFECTS) {
    effectCounts[eff.code] = 0;
  }
  effectCounts.Macro = 0;

  const coveredTypes = new Set();
  for (const it of blurItems) {
    const t = it.imageType;
    if (!t) continue;
    effectCounts[t] = (effectCounts[t] || 0) + 1;
    if (REQUIRED_BLUR_EFFECTS.some((e) => e.code === t)) {
      coveredTypes.add(t);
    }
  }

  const minBlurNeeded = Math.max(0, MIN_SET_IMAGES - 1);
  const targetBlurCount = Math.max(minBlurNeeded, TARGET_SET_IMAGES - 1);
  const blurCount = eligibleBlurItems.length;
  const eligibleTotal = workflow.counts.eligibleCount;
  const hasSharpReference = workflow.hasSharpReference;
  const submissionStatus = workflow.submissionStatus;

  let stage = 1;
  if (submissionStatus === 'Submitted for QA') {
    stage = 'submitted';
  } else if (!hasSharpReference) {
    stage = 1;
  } else if (eligibleTotal < MIN_SET_IMAGES) {
    stage = 2;
  } else {
    stage = 3;
  }

  return {
    stage,
    submissionStatus,
    hasSharpReference,
    sharpRefItem,
    blurItems,
    blurCount,
    minBlurNeeded,
    targetBlurCount,
    eligibleTotal,
    minTotalNeeded: MIN_SET_IMAGES,
    targetTotal: TARGET_SET_IMAGES,
    effectCounts,
    distinctBlurTypesCount: coveredTypes.size,
    consentNeeded: Boolean(workflow.validation?.consentRequired),
    consentSatisfied: workflow.consentSatisfied,
    blockerCount: workflow.blockingFlags.length,
    reviewFlagCount: workflow.unresolvedReviewFlags.length,
    readyToSubmit: workflow.readyToSubmit,
    workflow
  };
}

export function buildImportTagDefaults({ slotType = 'auto', existingHasSharp = false, isJpeg = true } = {}) {
  if (slotType === 'Sharp') {
    return {
      tf: 'T',
      imageType: 'Sharp',
      bokehStrength: null,
      bokehSource: null,
      blurSeverity: 'Not Applicable',
      blurExtent: 'Not Applicable',
      zoomUsedAtCapture: false,
      userChosenSlotType: 'Sharp',
      pinAsPrimaryRef: Boolean(isJpeg)
    };
  }

  if (slotType === 'Bokeh') {
    return {
      tf: 'T',
      imageType: 'Bokeh',
      bokehStrength: 'Weak',
      bokehSource: 'Optical',
      blurSeverity: 'Not Applicable',
      blurExtent: 'Local',
      zoomUsedAtCapture: false,
      userChosenSlotType: 'Bokeh',
      pinAsPrimaryRef: false
    };
  }

  if (slotType === 'Macro') {
    return {
      tf: 'T',
      imageType: 'Macro',
      bokehStrength: null,
      bokehSource: null,
      blurSeverity: 'Not Applicable',
      blurExtent: 'Not Applicable',
      zoomUsedAtCapture: false,
      userChosenSlotType: 'Macro',
      pinAsPrimaryRef: false
    };
  }

  if (slotType === 'Zoom') {
    return {
      tf: 'F',
      imageType: 'Zoom',
      bokehStrength: null,
      bokehSource: null,
      blurSeverity: 'Moderate',
      blurExtent: 'Global',
      zoomUsedAtCapture: true,
      userChosenSlotType: 'Zoom',
      pinAsPrimaryRef: false
    };
  }

  const matchedBlur = REQUIRED_BLUR_EFFECTS.find((e) => e.code === slotType);
  if (matchedBlur) {
    return {
      tf: matchedBlur.defaultTf || 'F',
      imageType: matchedBlur.code,
      bokehStrength: null,
      bokehSource: null,
      blurSeverity: 'Moderate',
      blurExtent: 'Global',
      zoomUsedAtCapture: false,
      userChosenSlotType: matchedBlur.code,
      pinAsPrimaryRef: false
    };
  }

  if (slotType !== 'blur_batch' && !existingHasSharp && isJpeg) {
    return {
      tf: 'T',
      imageType: 'Sharp',
      bokehStrength: null,
      bokehSource: null,
      blurSeverity: 'Not Applicable',
      blurExtent: 'Not Applicable',
      zoomUsedAtCapture: false,
      userChosenSlotType: null,
      pinAsPrimaryRef: true
    };
  }

  return {
    tf: 'F',
    imageType: 'Defocus',
    bokehStrength: null,
    bokehSource: null,
    blurSeverity: 'Moderate',
    blurExtent: 'Global',
    zoomUsedAtCapture: false,
    userChosenSlotType: null,
    pinAsPrimaryRef: false
  };
}

export function computeAdminSetQaSummary(set, images = [], consents = []) {
  const safeSet = set || {};
  const workflow = computeCollectorWorkflowState(safeSet, images, consents);
  const activeItems = (workflow.validation?.computedNames || []).filter(
    (it) => !it.superseded && !it.testFixture
  );

  const isApprovedImg = (im) => Boolean(
    im &&
    !isImageRejectedOrHeld(im) &&
    (im.qaStatus === 'Internally Approved' || im.qcStatus === 'Pass')
  );

  const totalPhotos = activeItems.length;
  const approvedItems = activeItems.filter((it) => isApprovedImg(it.image));
  const reshootItems = activeItems.filter((it) => isImageRejectedOrHeld(it.image));
  const pendingItems = activeItems.filter((it) => !isApprovedImg(it.image) && !isImageRejectedOrHeld(it.image));

  const approvedCount = approvedItems.length;
  const reshootCount = reshootItems.length;
  const pendingCount = pendingItems.length;

  const flaggedItems = workflow.flaggedItems || [];
  const unresolvedFlaggedItems = flaggedItems.filter(
    (f) => f.item?.image?.qaStatus !== 'Internally Approved' && !isImageRejectedOrHeld(f.item?.image)
  );
  const unresolvedFlaggedCount = unresolvedFlaggedItems.length;
  const blockingFlagCount = (workflow.blockingFlags || []).length;

  const unresolvedFlagIds = new Set(
    unresolvedFlaggedItems.map((f) => f.item?.imageId || f.item?.image?.id).filter(Boolean)
  );
  const cleanPendingCount = pendingItems.filter((it) => !unresolvedFlagIds.has(it.imageId)).length;

  const exportableCount = activeItems.filter(
    (it) => it.deliveryJpeg && !isImageRejectedOrHeld(it.image) && it.subjectResolved
  ).length;

  const allFlagsHandled = unresolvedFlaggedCount === 0;
  const readyForSetApproval =
    totalPhotos > 0 &&
    pendingCount > 0 &&
    blockingFlagCount === 0 &&
    unresolvedFlaggedCount === 0;
  const setApproved =
    totalPhotos > 0 &&
    approvedCount > 0 &&
    pendingCount === 0 &&
    blockingFlagCount === 0 &&
    reshootCount === 0;

  let stage = 'empty';
  let stageLabel = 'Awaiting Photos';
  if (totalPhotos === 0) {
    stage = 'empty';
    stageLabel = 'Awaiting Photos';
  } else if (unresolvedFlaggedCount > 0) {
    stage = 'flags';
    stageLabel = 'Needs Flag Review';
  } else if (reshootCount > 0) {
    stage = 'reshoot';
    stageLabel = 'Reshoot Requested';
  } else if (setApproved) {
    stage = 'approved';
    stageLabel = 'Approved & Ready to Export';
  } else if (readyForSetApproval) {
    stage = 'ready-approve';
    stageLabel = 'Ready to Approve Set';
  } else {
    stage = 'flags';
    stageLabel = 'Needs Flag Review';
  }

  return {
    totalPhotos,
    approvedCount,
    reshootCount,
    pendingCount,
    cleanPendingCount,
    exportableCount,
    flaggedItems,
    unresolvedFlaggedItems,
    unresolvedFlaggedCount,
    blockingFlagCount,
    allFlagsHandled,
    readyForSetApproval,
    setApproved,
    stage,
    stageLabel,
    workflow
  };
}

export function inspectSessionForClose(activeSession, sets = [], images = []) {
  const sessionSetIds = new Set(Array.isArray(activeSession?.setIds) ? activeSession.setIds : []);
  const sessionSets = (sets || []).filter((s) => s && sessionSetIds.has(s.setId));
  const sessionImages = (images || []).filter(
    (i) => i && sessionSetIds.has(i.setId) && !isImageSuperseded(i)
  );
  const emptySets = sessionSets.filter(
    (s) => !(images || []).some((i) => i && i.setId === s.setId && !isImageSuperseded(i))
  );
  const emptySetIds = emptySets.map((s) => s.setId);

  return {
    sessionSets,
    sessionImages,
    emptySets,
    emptySetIds,
    hasUploadedImages: sessionImages.length > 0,
    canDiscardWithoutSaving: sessionImages.length === 0,
    hasEmptySetsToTrim: emptySetIds.length > 0
  };
}

export function planBatchSetApproval(
  sets = [],
  images = [],
  { includeFlagged = true, includeReshoot = false } = {}
) {
  const seenSetIds = new Set();
  const seenImageIds = new Set();
  const targetSetIdSet = new Set();
  const targetImageIds = [];
  let skippedAlreadyApprovedCount = 0;
  let skippedReshootCount = 0;
  let skippedFlaggedCount = 0;

  for (const set of sets || []) {
    if (!set?.setId || seenSetIds.has(set.setId)) continue;
    seenSetIds.add(set.setId);

    const setImages = (images || []).filter(
      (im) => im && im.setId === set.setId && !isImageSuperseded(im) && !im.isTestFixture && !im.testFixture
    );
    if (setImages.length === 0) continue;

    const qa = computeAdminSetQaSummary(set, setImages, []);
    const unresolvedFlagIds = new Set(
      (qa.unresolvedFlaggedItems || [])
        .map((f) => f.item?.imageId || f.item?.image?.id)
        .filter(Boolean)
    );

    for (const im of setImages) {
      if (!im.id || seenImageIds.has(im.id)) continue;
      seenImageIds.add(im.id);

      const isReshoot = isImageRejectedOrHeld(im);
      const isApproved =
        !isReshoot && (im.qaStatus === 'Internally Approved' || im.qcStatus === 'Pass');

      if (isApproved) {
        skippedAlreadyApprovedCount += 1;
        continue;
      }
      if (isReshoot && !includeReshoot) {
        skippedReshootCount += 1;
        continue;
      }

      const isFlagged = unresolvedFlagIds.has(im.id);
      if (isFlagged && !includeFlagged) {
        skippedFlaggedCount += 1;
        continue;
      }

      targetImageIds.push(im.id);
      targetSetIdSet.add(set.setId);
    }
  }

  return {
    targetSetIds: Array.from(targetSetIdSet),
    targetImageIds,
    totalToApprove: targetImageIds.length,
    skippedAlreadyApprovedCount,
    skippedReshootCount,
    skippedFlaggedCount
  };
}

