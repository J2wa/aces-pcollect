import { BUCKET_MAP, MIN_SET_IMAGES, TARGET_SET_IMAGES } from './constants.js';
import {
  evaluateImageConsent,
  getSecondReviewState,
  isImageRejectedOrHeld,
  isImageSuperseded,
  isImageTestFixture,
  validateSet
} from './naming.js';

export const COLLECTOR_WORKFLOW_STEPS = [
  {
    step: 1,
    who: 'Collector',
    title: 'Start a Set',
    summary: 'Confirm assigned category & phone, view capture instructions, and reserve a unique Set ID.'
  },
  {
    step: 2,
    who: 'Collector',
    title: 'Take the sharp reference',
    summary: 'Use your phone native Camera app to take 1 crisp photo keeping subject and background sharp where practical.'
  },
  {
    step: 3,
    who: 'Collector',
    title: 'Capture the variations',
    summary: 'Photograph the same scene with natural blur effects (aim for 8 total, minimum 5). Collect consent for people or pets.'
  },
  {
    step: 4,
    who: 'App',
    title: 'Import and check',
    summary: 'App checks format, EXIF, duplicates, count, and sharp reference; AI suggests subject, image type, Bokeh strength & T/F.'
  },
  {
    step: 5,
    who: 'Collector',
    title: 'Fix flagged photos',
    summary: 'Correct label, replace file, retake photo, or send to QA. Intentionally blurred photos pass; AI uncertainty goes to QA.'
  },
  {
    step: 6,
    who: 'Collector',
    title: 'Confirm and submit',
    summary: 'Review Set preview (sharp reference, thumbnails, suggested labels, consent status, flags) and tap Confirm & Upload Set.'
  },
  {
    step: 7,
    who: 'App',
    title: 'Name and upload',
    summary: 'Auto-name client folder & files while preserving original bytes. Shows Submitted for QA only after confirmed upload.'
  }
];

export function computeDuplicateShaIds(items = []) {
  const counts = new Map();
  for (const item of items) {
    if (item.superseded || item.testFixture) continue;
    const sha = item.image?.sha256;
    if (!sha) continue;
    counts.set(sha, (counts.get(sha) || 0) + 1);
  }
  const dupIds = new Set();
  for (const item of items) {
    const sha = item.image?.sha256;
    if (sha && (counts.get(sha) || 0) > 1) {
      dupIds.add(item.imageId);
    }
  }
  return dupIds;
}

export function computeFlaggedPhotoItems(set, validation, consents = []) {
  const activeItems = (validation?.computedNames || []).filter((it) => !it.superseded && !it.testFixture);
  const dupShaIds = computeDuplicateShaIds(activeItems);
  const flagged = [];

  for (const item of activeItems) {
    const img = item.image || {};
    const blockerReasons = [];
    const reviewReasons = [];
    const advisoryReasons = [];
    const escalatedToQa = Boolean(img.collectorEscalatedToQa);

    // Hard file & rule errors
    if (item.unconvertedHeic) {
      blockerReasons.push('HEIC file detected — replace with EXIF-verified .JPG (HEIC original stays preserved).');
    } else if (!item.deliveryJpeg) {
      blockerReasons.push('Unsupported file format — client delivery requires genuine .JPG.');
    }

    if (item.imageType === 'Bokeh') {
      if (!item.bokehStrength) blockerReasons.push('Bokeh requires selecting Weak or Strong strength.');
      if (!item.bokehSource) blockerReasons.push('Bokeh requires Optical or Software source.');
    }

    if (!item.subjectResolved) {
      if (item.effectiveBucket === 'Architecture') {
        reviewReasons.push('Architecture photo needs client subject code (Distant, DetailObject, Text) or Send to QA.');
      } else {
        blockerReasons.push('Unresolved client Subject category.');
      }
    }

    for (const err of (item.errors || [])) {
      if (
        !blockerReasons.includes(err) &&
        !err.includes('HEIC detected') &&
        !err.includes('Unsupported format') &&
        !err.includes('Bokeh requires') &&
        !err.includes('Architecture bucket') &&
        !err.includes('Unresolved client Subject')
      ) {
        blockerReasons.push(err);
      }
    }

    // Explicit QA reshoot (only from human reviewer or explicit reshoot request, never auto AI)
    if (img.qaStatus === 'Needs Reshoot' || img.qcStatus === 'Needs Re-shoot') {
      blockerReasons.push(img.reshootReason ? `Reshoot requested: ${img.reshootReason}` : 'Reshoot requested by reviewer.');
    }

    // Consent blocker when identifiable people or pets lack linked consent
    const consentState = evaluateImageConsent(set, item, consents);
    if (consentState.required && !consentState.satisfied) {
      blockerReasons.push(consentState.missingReason || 'Signed likeness/pet consent required before submission.');
    }

    // AI off-subject or unusable garbage -> hard Step 5 blocker with Delete Permanently action
    const ai = img.aiAnalysis;
    const offSubject = Boolean(ai?.fitsSetSubject === false || ai?.isUnusableGarbage === true);
    if (offSubject) {
      blockerReasons.push(
        ai?.subjectFitReason
          ? `Off-subject: ${ai.subjectFitReason}`
          : 'Photo does not fit assigned Set subject — delete permanently or replace.'
      );
    }

    // AI uncertainty or borderline / mild blur -> Reviewer QA flag, NOT an automatic reshoot!
    const secondState = getSecondReviewState(img);
    if (ai?.needsManualReview || (ai?.complianceFlags || []).some((f) => f === 'low_confidence_review' || f === 'architecture_clarification_required')) {
      reviewReasons.push(
        ai?.rationale
          ? `AI uncertain (${Math.round((Number(ai.confidence) || 0.7) * 100)}%): ${ai.rationale}`
          : 'AI uncertain — assign label or Send to QA for human review (does not require reshoot).'
      );
    } else if (!secondState.resolved || img.borderline) {
      reviewReasons.push('Mild blur / borderline / Combined type — reviewer will verify during QA.');
    }

    // EXIF / duplicate advisories
    if (dupShaIds.has(item.imageId)) {
      advisoryReasons.push('Exact duplicate file hash inside this Set — replace if accidental duplicate.');
    } else if (img.similarityWarning) {
      advisoryReasons.push(img.similarityWarning);
    }
    if (img.exif?.status === 'Missing') {
      advisoryReasons.push('EXIF metadata missing — replace with unstripped original from Files or Options → Current.');
    } else if (img.exif?.status === 'Partial') {
      advisoryReasons.push('EXIF metadata partial — verify shot in native Camera app.');
    }

    const reasons = [...blockerReasons, ...reviewReasons, ...advisoryReasons];
    if (reasons.length === 0) continue;

    let severity = 'advisory';
    if (blockerReasons.length > 0) severity = 'blocker';
    else if (reviewReasons.length > 0) severity = 'review';

    const blocksSubmission = severity === 'blocker' || (severity === 'review' && !escalatedToQa && !item.subjectResolved);

    let suggestedAction = 'correct';
    if (offSubject) {
      suggestedAction = 'delete_permanent';
    } else if (item.unconvertedHeic || !item.deliveryJpeg || dupShaIds.has(item.imageId) || img.exif?.status === 'Missing') {
      suggestedAction = 'replace';
    } else if (img.qaStatus === 'Needs Reshoot' || img.qcStatus === 'Needs Re-shoot') {
      suggestedAction = 'retake';
    } else if (severity === 'review' && blockerReasons.length === 0) {
      suggestedAction = 'send_to_qa';
    }

    flagged.push({
      imageId: item.imageId,
      item,
      reasons,
      blockerReasons,
      reviewReasons,
      advisoryReasons,
      severity,
      blocksSubmission,
      escalatedToQa,
      offSubject,
      suggestedAction
    });
  }

  return flagged;
}

export function computeCollectorWorkflowState(set, images = [], consents = []) {
  const safeSet = set || {};
  const setImages = (images || []).filter((i) => !isImageSuperseded(i) && !isImageTestFixture(i));
  const validation = validateSet(safeSet, images, consents);
  const counts = validation.summaryCounts;
  const dupShaIds = computeDuplicateShaIds(validation.computedNames);
  const flaggedItems = computeFlaggedPhotoItems(safeSet, validation, consents);

  const blockingFlags = flaggedItems.filter((f) => f.blocksSubmission);
  const unresolvedReviewFlags = flaggedItems.filter((f) => f.severity === 'review' && !f.escalatedToQa);
  const exifIssuesCount = setImages.filter((i) => i.exif?.status && i.exif.status !== 'OK').length;
  const aiCheckedCount = setImages.filter((i) => Boolean(i.aiAnalysis)).length;

  const hasSharpReference = counts.sharpCount >= 1;
  const hasMinimumCount = counts.eligibleCount >= MIN_SET_IMAGES;
  const hasTargetCount = counts.eligibleCount >= TARGET_SET_IMAGES;
  const consentSatisfied = !validation.consentRequired || validation.hasConsent;
  const setNotDraft = !safeSet.isDraft;

  const submissionStatus = safeSet.submissionStatus === 'Submitted for QA'
    ? 'Submitted for QA'
    : (safeSet.submissionStatus === 'Queued for upload' ? 'Queued for upload' : 'Draft');

  const readyToSubmit = Boolean(
    setNotDraft &&
    hasSharpReference &&
    hasMinimumCount &&
    consentSatisfied &&
    blockingFlags.length === 0 &&
    counts.heicCount === 0
  );

  let currentStep = 2;
  if (submissionStatus === 'Submitted for QA' || submissionStatus === 'Queued for upload') {
    currentStep = 7;
  } else if (readyToSubmit) {
    currentStep = 6;
  } else if (setImages.length > 0 && (blockingFlags.length > 0 || unresolvedReviewFlags.length > 0)) {
    currentStep = 5;
  } else if (setImages.length > 0 && hasSharpReference && !hasMinimumCount) {
    currentStep = 3;
  } else if (setImages.length > 0 && !hasSharpReference) {
    currentStep = 2;
  } else if (!safeSet.setId) {
    currentStep = 1;
  }

  const folderName = validation.folderName;
  const bucketLabel = BUCKET_MAP[safeSet.collectionBucket]?.label || safeSet.collectionBucket || 'Assigned Category';

  const stepStatuses = [
    {
      step: 1,
      title: 'Start a Set',
      status: safeSet.setId ? 'done' : 'active',
      detail: `${safeSet.setId || 'New'} • ${bucketLabel} • ${safeSet.deviceId || 'D01'}`
    },
    {
      step: 2,
      title: 'Sharp reference',
      status: hasSharpReference ? 'done' : (currentStep === 2 ? 'active' : 'pending'),
      detail: hasSharpReference ? `${counts.sharpCount} sharp ref verified` : 'Take 1 crisp reference photo'
    },
    {
      step: 3,
      title: 'Blur variations',
      status: hasMinimumCount && consentSatisfied
        ? 'done'
        : ((currentStep === 3 || !consentSatisfied) ? 'active' : 'pending'),
      detail: `${counts.eligibleCount}/${TARGET_SET_IMAGES} photos (min ${MIN_SET_IMAGES})${validation.consentRequired ? (consentSatisfied ? ' • Consent OK' : ' • Consent needed') : ''}`
    },
    {
      step: 4,
      title: 'Import & check',
      status: setImages.length > 0 ? 'done' : 'pending',
      detail: setImages.length > 0
        ? `${aiCheckedCount}/${setImages.length} AI checked • ${exifIssuesCount} EXIF warn • ${dupShaIds.size} exact dup`
        : 'Waiting for original camera photos'
    },
    {
      step: 5,
      title: 'Fix flagged photos',
      status: setImages.length === 0
        ? 'pending'
        : (blockingFlags.length > 0
          ? 'warn'
          : (flaggedItems.some((f) => !f.escalatedToQa) ? 'active' : 'done')),
      detail: flaggedItems.length === 0
        ? 'Zero flagged issues'
        : `${blockingFlags.length} blocker(s) • ${flaggedItems.length} total flagged`
    },
    {
      step: 6,
      title: 'Confirm & submit',
      status: submissionStatus === 'Submitted for QA' || submissionStatus === 'Queued for upload'
        ? 'done'
        : (readyToSubmit ? 'active' : 'pending'),
      detail: readyToSubmit ? 'All required checks passed — ready to upload' : 'Resolve checks above to enable upload'
    },
    {
      step: 7,
      title: 'Name & upload',
      status: submissionStatus === 'Submitted for QA'
        ? 'done'
        : (submissionStatus === 'Queued for upload' ? 'warn' : 'pending'),
      detail: submissionStatus === 'Submitted for QA'
        ? `Submitted for QA (${folderName})`
        : (submissionStatus === 'Queued for upload' ? 'Queued for upload (offline/retry)' : `Will name under ${folderName}`)
    }
  ];

  return {
    folderName,
    validation,
    counts,
    activeCount: setImages.length,
    dupShaIds,
    exifIssuesCount,
    aiCheckedCount,
    hasSharpReference,
    hasMinimumCount,
    hasTargetCount,
    consentSatisfied,
    flaggedItems,
    blockingFlags,
    unresolvedReviewFlags,
    readyToSubmit,
    submissionStatus,
    currentStep,
    stepStatuses
  };
}
