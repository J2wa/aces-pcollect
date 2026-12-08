import {
  BLUR_DISTRIBUTION_CATEGORIES,
  COLLECTION_BUCKETS,
  DISTINCT_SUBJECT_MIN_GUIDANCE,
  IMAGE_TYPE_CODES,
  LIGHTING_CATEGORIES,
  PLANNING_SETS_BASELINE,
  PROJECT_TOTAL_TARGET,
  SUBJECT_CAP_PCT,
  SUBJECT_CATEGORIES
} from './constants.js';
import {
  computeSetImageNames,
  isImageInternallyApproved,
  isImageRejectedOrHeld,
  isImageSuperseded,
  isImageTestFixture
} from './naming.js';

export function computeBlurTargets(zoomPct = 10) {
  const clampedZoom = Math.min(15, Math.max(10, Number(zoomPct) || 10));
  const remaining = 100 - clampedZoom;
  const nonZoomBase = 90;

  return BLUR_DISTRIBUTION_CATEGORIES.map((cat) => {
    const pct = cat.code === 'Zoom'
      ? clampedZoom
      : (cat.basePct * remaining) / nonZoomBase;
    return {
      code: cat.code,
      label: cat.label,
      targetPct: Number(pct.toFixed(2))
    };
  });
}

function computeRemainingDays(startDateStr, endDateStr, plannedDays = 30, nowDate = new Date()) {
  const planned = Math.max(1, Number(plannedDays) || 30);
  if (!startDateStr || !endDateStr) return planned;
  const start = new Date(`${startDateStr}T00:00:00Z`);
  const end = new Date(`${endDateStr}T23:59:59Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return planned;
  const totalSpanDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000));
  if (nowDate.getTime() <= start.getTime()) return totalSpanDays;
  if (nowDate.getTime() >= end.getTime()) return 0;
  return Math.max(1, Math.ceil((end.getTime() - nowDate.getTime()) / 86400000));
}

export function computeQuotaMetrics({
  sets = [],
  images = [],
  devices = [],
  allocations = [],
  deliveryRevisions = [],
  campaign = {},
  zoomPct = 10,
  mode = 'batch',
  approvalBasis = 'all_eligible', // 'all_eligible' | 'internal_qa' | 'client_accepted'
  nowDate = new Date()
}) {
  const setMap = new Map(sets.map((s) => [s.setId, s]));
  const imagesBySet = new Map();
  for (const img of images) {
    if (!imagesBySet.has(img.setId)) imagesBySet.set(img.setId, []);
    imagesBySet.get(img.setId).push(img);
  }

  const allResolved = [];
  for (const [setId, setImages] of imagesBySet.entries()) {
    const set = setMap.get(setId);
    if (!set) continue;
    const named = computeSetImageNames(set, setImages);
    for (const item of named) {
      allResolved.push({ set, ...item });
    }
  }

  // Separate pipeline counts across all non-superseded, non-fixture images
  const activeImages = allResolved.filter((item) => !isImageSuperseded(item.image) && !isImageTestFixture(item.image));
  const importedCount = activeImages.length;
  let awaitingQaCount = 0;
  let reshootCount = 0;
  let internallyApprovedCount = 0;
  let clientAcceptedCount = 0;
  let clientRejectedCount = 0;
  let clientPendingCount = 0;

  // Unique delivered images across all frozen client delivery revisions
  const uniqueDeliveredIds = new Set();
  for (const rev of (deliveryRevisions || [])) {
    if (rev.mode === 'client_delivery' || rev.mode === 'staging_unencrypted') {
      for (const f of (rev.files || [])) {
        if (f.imageId) uniqueDeliveredIds.add(f.imageId);
      }
    }
  }

  for (const item of activeImages) {
    const img = item.image;
    if (isImageRejectedOrHeld(img)) {
      reshootCount++;
    } else if (isImageInternallyApproved(img)) {
      internallyApprovedCount++;
    } else {
      awaitingQaCount++;
    }

    if (img.clientStatus === 'Accepted') clientAcceptedCount++;
    else if (img.clientStatus === 'Rejected') clientRejectedCount++;
    else if (img.clientStatus === 'Delivered - Pending' || uniqueDeliveredIds.has(img.id)) clientPendingCount++;
  }

  const clientAdjudicated = clientAcceptedCount + clientRejectedCount;
  const clientAcceptancePct = clientAdjudicated > 0
    ? Number(((clientAcceptedCount / clientAdjudicated) * 100).toFixed(2))
    : null;

  // Filter images according to selected approvalBasis for dual-axis / quota charts
  const countedItems = activeImages.filter((item) => {
    const img = item.image;
    if (approvalBasis === 'client_accepted') {
      return img.clientStatus === 'Accepted';
    }
    if (approvalBasis === 'internal_qa') {
      return isImageInternallyApproved(img) && !isImageRejectedOrHeld(img);
    }
    // 'all_eligible': exclude rejected/held/superseded/unresolved subject unless planning
    return !isImageRejectedOrHeld(img);
  });

  const totalImages = countedItems.length;
  const totalTarget = Number(campaign.totalTarget) || PROJECT_TOTAL_TARGET;
  const plannedDays = Math.max(1, Number(campaign.plannedDays) || 30);
  const startingDailyPace = Math.ceil(totalTarget / plannedDays);
  const remainingDays = computeRemainingDays(campaign.startDate, campaign.endDate, plannedDays, nowDate);
  const remainingTarget = Math.max(0, totalTarget - totalImages);
  const requiredDailyPace = remainingDays > 0 ? Math.ceil(remainingTarget / remainingDays) : remainingTarget;

  // Counters
  const typeCounts = Object.fromEntries(IMAGE_TYPE_CODES.map((c) => [c, 0]));
  let tCount = 0;
  let fCount = 0;
  let bokehWeak = 0;
  let bokehStrong = 0;
  let bokehOptical = 0;
  let bokehSoftware = 0;
  let zoomUsedCount = 0;
  let qcPass = 0;
  let qcDoubleReviewed = 0;
  let qcPending = 0;
  let qcReshoot = 0;
  let borderlineCount = 0;
  let exifOkCount = 0;

  const bucketCounts = Object.fromEntries(COLLECTION_BUCKETS.map((b) => [b.code, 0]));
  const bucketSetIds = Object.fromEntries(COLLECTION_BUCKETS.map((b) => [b.code, new Set()]));
  let peopleIndividualCount = 0;
  let peopleGroupCount = 0;

  const subjectCounts = Object.fromEntries(SUBJECT_CATEGORIES.map((s) => [s.code, 0]));
  const subjectSetIds = Object.fromEntries(SUBJECT_CATEGORIES.map((s) => [s.code, new Set()]));
  let unresolvedSubjectCount = 0;

  const lightingCounts = Object.fromEntries(LIGHTING_CATEGORIES.map((l) => [l.code, 0]));
  const lightingByBucket = Object.fromEntries(
    COLLECTION_BUCKETS.map((b) => [b.code, Object.fromEntries(LIGHTING_CATEGORIES.map((l) => [l.code, 0]))])
  );

  const distinctSubjectRefs = {
    People: new Set(),
    PeopleGroup: new Set(),
    Animal: new Set()
  };

  const deviceStatsMap = new Map();
  for (const dev of devices) {
    deviceStatsMap.set(dev.deviceId, {
      deviceId: dev.deviceId,
      manufacturer: dev.manufacturer,
      model: dev.model,
      total: 0,
      tCount: 0,
      fCount: 0,
      bySubject: Object.fromEntries(SUBJECT_CATEGORIES.map((s) => [s.code, 0])),
      byBlurType: Object.fromEntries(IMAGE_TYPE_CODES.map((c) => [c, 0]))
    });
  }

  for (const item of countedItems) {
    const img = item.image;
    if (item.imageType && typeCounts[item.imageType] !== undefined) {
      typeCounts[item.imageType]++;
    }
    if (item.tf === 'T') tCount++;
    else if (item.tf === 'F') fCount++;
    if (img.zoomUsedAtCapture) zoomUsedCount++;

    if (item.imageType === 'Bokeh') {
      if (item.bokehStrength === 'Weak') bokehWeak++;
      if (item.bokehStrength === 'Strong') bokehStrong++;
      if (item.bokehSource === 'Optical') bokehOptical++;
      if (item.bokehSource === 'Software') bokehSoftware++;
    }

    if (img.borderline) borderlineCount++;
    if (img.qcStatus === 'Pass' || img.qaStatus === 'Internally Approved') qcPass++;
    else if (img.qcStatus === 'Double-Reviewed') qcDoubleReviewed++;
    else if (isImageRejectedOrHeld(img)) qcReshoot++;
    else qcPending++;

    if (img.exif?.status === 'OK') exifOkCount++;

    // Collection Bucket (View 1)
    if (bucketCounts[item.effectiveBucket] !== undefined) {
      bucketCounts[item.effectiveBucket]++;
      bucketSetIds[item.effectiveBucket].add(item.set.setId);
      if (item.effectiveBucket === 'PeoplePlan') {
        if (item.effectiveSubject === 'PeopleGroup') peopleGroupCount++;
        else peopleIndividualCount++;
      }
    }

    // Client Subject (View 2 — never summed with Bucket!)
    if (item.subjectResolved && subjectCounts[item.effectiveSubject] !== undefined) {
      subjectCounts[item.effectiveSubject]++;
      subjectSetIds[item.effectiveSubject].add(item.set.setId);
      if (distinctSubjectRefs[item.effectiveSubject] && img.subjectRefId) {
        distinctSubjectRefs[item.effectiveSubject].add(img.subjectRefId);
      }
    } else {
      unresolvedSubjectCount++;
    }

    // Lighting
    if (lightingCounts[item.effectiveLighting] !== undefined) {
      lightingCounts[item.effectiveLighting]++;
      if (lightingByBucket[item.effectiveBucket]) {
        lightingByBucket[item.effectiveBucket][item.effectiveLighting]++;
      }
    }

    // Devices
    if (!deviceStatsMap.has(item.effectiveDeviceId)) {
      deviceStatsMap.set(item.effectiveDeviceId, {
        deviceId: item.effectiveDeviceId,
        manufacturer: 'Unregistered',
        model: 'Unknown',
        total: 0,
        tCount: 0,
        fCount: 0,
        bySubject: Object.fromEntries(SUBJECT_CATEGORIES.map((s) => [s.code, 0])),
        byBlurType: Object.fromEntries(IMAGE_TYPE_CODES.map((c) => [c, 0]))
      });
    }
    const devEntry = deviceStatsMap.get(item.effectiveDeviceId);
    devEntry.total++;
    if (item.tf === 'T') devEntry.tCount++;
    else if (item.tf === 'F') devEntry.fCount++;
    if (item.subjectResolved && devEntry.bySubject[item.effectiveSubject] !== undefined) {
      devEntry.bySubject[item.effectiveSubject]++;
    }
    if (item.imageType && devEntry.byBlurType[item.imageType] !== undefined) {
      devEntry.byBlurType[item.imageType]++;
    }
  }

  // 7 Blur Families with explicit numerator / denominator / excluded / remainder
  const blurTargets = computeBlurTargets(zoomPct);
  const blurDenominatorMode = campaign.blurDenominatorMode === 'all_approved' ? 'all_approved' : 'blur_only';
  const totalBlurEffectImages = blurTargets.reduce((acc, b) => acc + (typeCounts[b.code] || 0), 0);
  const clearNonBlurCount = (typeCounts.Sharp || 0) + (typeCounts.Macro || 0);
  const blurDenominator = blurDenominatorMode === 'all_approved' ? totalImages : totalBlurEffectImages;
  const unexplainedRemainder = Math.max(0, totalImages - totalBlurEffectImages - clearNonBlurCount);

  const blurRows = blurTargets.map((b) => {
    const count = typeCounts[b.code] || 0;
    const sharePct = blurDenominator > 0 ? Number(((count / blurDenominator) * 100).toFixed(1)) : 0;
    const projectTargetCount = Math.round((b.targetPct / 100) * totalTarget);
    const projectProgressPct = projectTargetCount > 0
      ? Number(((count / projectTargetCount) * 100).toFixed(2))
      : 0;
    return {
      code: b.code,
      label: b.label,
      count,
      numerator: count,
      denominator: blurDenominator,
      targetPct: b.targetPct,
      batchSharePct: sharePct,
      projectTargetCount,
      projectProgressPct,
      displayPct: mode === 'project' ? projectProgressPct : sharePct
    };
  });

  // 9 Monthly Collection Buckets (View 1)
  const bucketRows = COLLECTION_BUCKETS.map((b) => {
    const count = bucketCounts[b.code] || 0;
    const remaining = Math.max(0, b.targetImages - count);
    const pctOfBucket = Number(((count / b.targetImages) * 100).toFixed(2));
    return {
      code: b.code,
      label: b.label,
      targetImages: b.targetImages,
      planningSets: b.planningSets,
      count,
      remaining,
      pctOfBucket,
      setIds: Array.from(bucketSetIds[b.code] || [])
    };
  });

  const sortedShortfalls = [...bucketRows].sort((a, b) => b.remaining - a.remaining);
  const largestShortfall = sortedShortfalls[0] || null;
  const upcomingForShortfall = largestShortfall
    ? (allocations || []).filter((al) => al.bucket === largestShortfall.code && al.status !== 'completed')
    : [];

  // 9 Client Subjects (View 2) with 25% cap & early-batch projected risk
  const projectCapCount = Math.round((SUBJECT_CAP_PCT / 100) * totalTarget);
  const subjectRows = SUBJECT_CATEGORIES.map((s) => {
    const count = subjectCounts[s.code] || 0;
    const batchPct = totalImages > 0 ? Number(((count / totalImages) * 100).toFixed(1)) : 0;
    const projectPct = Number(((count / totalTarget) * 100).toFixed(2));
    const activePct = mode === 'project' ? projectPct : batchPct;

    let status = 'ok';
    let projectedRisk = false;
    if (count > projectCapCount) {
      status = 'over-cap';
    } else if (totalImages >= 20 && batchPct > SUBJECT_CAP_PCT) {
      projectedRisk = true;
      status = mode === 'batch' ? 'over-cap' : 'near-cap';
    } else if (batchPct >= 20 || count >= projectCapCount * 0.8) {
      projectedRisk = true;
      status = 'near-cap';
    }

    return {
      code: s.code,
      label: s.label,
      desc: s.desc,
      count,
      batchPct,
      projectPct,
      displayPct: activePct,
      capPct: SUBJECT_CAP_PCT,
      projectCapCount,
      status,
      projectedRisk,
      missingCoverage: count === 0,
      setIds: Array.from(subjectSetIds[s.code] || [])
    };
  });

  const missingClientSubjects = subjectRows.filter((s) => s.missingCoverage).map((s) => s.code);

  // 5 Lighting minimums
  const lightingDenominator = totalImages;
  const lightingRows = LIGHTING_CATEGORIES.map((l) => {
    const count = lightingCounts[l.code] || 0;
    const batchPct = lightingDenominator > 0 ? Number(((count / lightingDenominator) * 100).toFixed(1)) : 0;
    const projectTargetCount = Math.round((l.minPct / 100) * totalTarget);
    const projectPct = Number(((count / totalTarget) * 100).toFixed(2));
    let status = 'ok';
    if (totalImages > 0 && l.ruleType === 'min' && batchPct < l.minPct) {
      status = 'below-min';
    }
    return {
      code: l.code,
      label: l.label,
      minPct: l.minPct,
      ruleType: l.ruleType,
      count,
      numerator: count,
      denominator: lightingDenominator,
      batchPct,
      projectPct,
      projectTargetCount,
      displayPct: mode === 'project' ? projectPct : batchPct,
      status
    };
  });

  // Device diversity check (>=3 distinct models AND >=2 distinct manufacturers)
  const uniqueManufacturers = new Set(
    devices.map((d) => (d.manufacturer || '').trim().toLowerCase()).filter(Boolean)
  );
  const uniqueModels = new Set(
    devices.map((d) => `${(d.manufacturer || '').trim().toLowerCase()}::${(d.model || '').trim().toLowerCase()}`)
  );
  const deviceDiversityOk = uniqueModels.size >= 3 && uniqueManufacturers.size >= 2;

  const acceptedCount = qcPass + qcDoubleReviewed;
  const reviewedCount = acceptedCount + qcReshoot;
  const qcAcceptancePct = reviewedCount > 0
    ? Number(((acceptedCount / reviewedCount) * 100).toFixed(1))
    : 100;

  return {
    mode,
    approvalBasis,
    zoomPct: Math.min(15, Math.max(10, Number(zoomPct) || 10)),
    totalSets: sets.length,
    planningSetsBaseline: Number(campaign.planningSetsBaseline) || PLANNING_SETS_BASELINE,
    totalImages,
    totalTarget,
    unresolvedSubjectCount,
    campaignPace: {
      plannedDays,
      remainingDays,
      startingDailyPace,
      approvedCount: totalImages,
      remainingTarget,
      requiredDailyPace
    },
    pipeline: {
      imported: importedCount,
      awaitingQa: awaitingQaCount,
      reshoot: reshootCount,
      internallyApproved: internallyApprovedCount,
      uniqueDelivered: uniqueDeliveredIds.size,
      clientAccepted: clientAcceptedCount,
      clientRejected: clientRejectedCount,
      clientPending: clientPendingCount,
      clientAdjudicated,
      clientAcceptancePct
    },
    peopleSubcategories: {
      individualCount: peopleIndividualCount,
      groupCount: peopleGroupCount,
      individualSubtarget: campaign.peopleIndividualSubtarget ?? null,
      groupSubtarget: campaign.peopleGroupSubtarget ?? null,
      missingSubcategoryFlag: peopleIndividualCount === 0 || peopleGroupCount === 0
    },
    bucketRows,
    largestShortfall,
    upcomingForShortfall,
    subjectRows,
    missingClientSubjects,
    allNineSubjectsCovered: missingClientSubjects.length === 0,
    lightingRows,
    lightingByBucket,
    blurDenominatorMode,
    totalBlurEffectImages,
    clearNonBlurCount,
    unexplainedRemainder,
    blurRows,
    sharpCount: typeCounts.Sharp || 0,
    macroCount: typeCounts.Macro || 0,
    zoomUsedCount,
    tCount,
    fCount,
    bokehBreakdown: {
      weak: bokehWeak,
      strong: bokehStrong,
      optical: bokehOptical,
      software: bokehSoftware
    },
    deviceRows: Array.from(deviceStatsMap.values()),
    deviceDiversity: {
      modelCount: uniqueModels.size,
      manufacturerCount: uniqueManufacturers.size,
      compliant: deviceDiversityOk
    },
    subjectDiversity: {
      People: distinctSubjectRefs.People.size,
      PeopleGroup: distinctSubjectRefs.PeopleGroup.size,
      Animal: distinctSubjectRefs.Animal.size,
      minGuidance: DISTINCT_SUBJECT_MIN_GUIDANCE
    },
    qcSummary: {
      pass: qcPass,
      doubleReviewed: qcDoubleReviewed,
      pending: qcPending,
      reshoot: qcReshoot,
      borderline: borderlineCount,
      exifOk: exifOkCount,
      acceptancePct: qcAcceptancePct
    }
  };
}
