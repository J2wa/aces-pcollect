import {
  BLUR_EXTENTS,
  BLUR_SEVERITIES,
  BOKEH_SOURCE_CODES,
  BOKEH_STRENGTHS,
  BUCKET_CODES,
  CONSENT_REQUIRED_SUBJECTS,
  IMAGE_TYPE_CODES,
  LIGHTING_CODES,
  MIN_SET_IMAGES,
  SUBJECT_CODES,
  SUBJECT_TO_DEFAULT_BUCKET,
  TARGET_SET_IMAGES
} from './constants.js';

export function formatSetId(num) {
  const n = Math.max(1, Math.floor(Number(num) || 1));
  return `Set${String(n).padStart(4, '0')}`;
}

export function parseSetIdNumber(setId) {
  if (typeof setId !== 'string') return null;
  const m = setId.match(/^Set(\d{4,})$/);
  return m ? Number(m[1]) : null;
}

export function allocateNextSetId(nextSetNumber, usedSetIds = []) {
  const used = new Set(Array.isArray(usedSetIds) ? usedSetIds : []);
  let candidate = Math.max(1, Math.floor(Number(nextSetNumber) || 1));
  while (used.has(formatSetId(candidate))) {
    candidate++;
  }
  return {
    setId: formatSetId(candidate),
    assignedNumber: candidate,
    nextSetNumber: candidate + 1
  };
}

export function isValidClientSubject(code) {
  return Boolean(code && SUBJECT_CODES.includes(code));
}

export function computeSetFolderName(set) {
  if (!set) return '';
  const subj = isValidClientSubject(set.subjectCategory) ? set.subjectCategory : 'UNRESOLVED_SUBJECT';
  const lighting = LIGHTING_CODES.includes(set.lightingCategory) ? set.lightingCategory : 'UNRESOLVED_LIGHT';
  const dev = set.deviceId || 'D01';
  return `${set.setId}_${subj}_${lighting}_${dev}`;
}

export function sortSetImages(images) {
  return [...(images || [])].sort((a, b) => {
    const ao = typeof a.sortOrder === 'number' ? a.sortOrder : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.sortOrder === 'number' ? b.sortOrder : Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    const at = a.importedAt || '';
    const bt = b.importedAt || '';
    if (at !== bt) return at.localeCompare(bt);
    return String(a.id).localeCompare(String(b.id));
  });
}

export function isDeliveryJpeg(img) {
  const fmt = img?.exif?.format;
  if (fmt === 'JPEG') return true;
  if (fmt === 'HEIC' || fmt === 'PNG' || fmt === 'WebP' || fmt === 'Unknown') return false;
  const name = (img?.originalFileName || '').toLowerCase();
  return name.endsWith('.jpg') || name.endsWith('.jpeg');
}

export function isHeicUnconverted(img) {
  return img?.exif?.format === 'HEIC';
}

export function isImageSuperseded(img) {
  return Boolean(img?.supersededByImageId);
}

export function isImageTestFixture(img) {
  return Boolean(img?.isTestFixture);
}

export function isImageInternallyApproved(img) {
  return img?.qaStatus === 'Internally Approved' ||
    img?.qcStatus === 'Pass' ||
    img?.qcStatus === 'Double-Reviewed';
}

export function isImageRejectedOrHeld(img) {
  return img?.qaStatus === 'Needs Reshoot' ||
    img?.qaStatus === 'Hold - Review' ||
    img?.qcStatus === 'Needs Re-shoot';
}

export function requiresSecondReview(img) {
  if (!img) return false;
  return img.blurSeverity === 'Mild' ||
    img.imageType === 'Combined' ||
    Boolean(img.borderline);
}

export function getSecondReviewState(img) {
  const required = requiresSecondReview(img);
  if (!required) {
    return { required: false, resolved: true, needsEscalation: false, reason: null };
  }

  const firstId = (img.qaReviewerId || '').trim();
  const secondId = (img.secondReviewerId || '').trim();
  const decision = img.secondReviewDecision || 'Pending';

  if (!secondId) {
    return {
      required: true,
      resolved: false,
      needsEscalation: false,
      reason: 'Awaiting second reviewer ID & decision (mild blur / Combined / borderline).'
    };
  }
  if (firstId && secondId.toLowerCase() === firstId.toLowerCase()) {
    return {
      required: true,
      resolved: false,
      needsEscalation: false,
      reason: 'Second reviewer ID must differ from primary QA reviewer.'
    };
  }
  if (decision === 'Disagree - Escalate') {
    const leadId = (img.leadReviewerId || '').trim();
    const leadDecision = (img.leadDecision || '').trim();
    if (!leadId || !leadDecision) {
      return {
        required: true,
        resolved: false,
        needsEscalation: true,
        reason: 'Disagreement escalated — awaiting lead reviewer final decision.'
      };
    }
    return { required: true, resolved: true, needsEscalation: true, reason: null };
  }
  if (decision === 'Agree - Approve' || decision === 'Agree - Reshoot') {
    return { required: true, resolved: true, needsEscalation: false, reason: null };
  }

  return {
    required: true,
    resolved: false,
    needsEscalation: false,
    reason: 'Second review decision is Pending.'
  };
}

const SUBSTANTIVE_REVIEW_FIELDS = [
  'tf',
  'imageType',
  'bokehStrength',
  'bokehSource',
  'overrideSubject',
  'overrideBucket',
  'overrideLighting',
  'overrideDeviceId',
  'blurSeverity',
  'blurExtent',
  'sha256',
  'referenceImageId'
];

export function reopenReviewOnEdit(prevImg, nextImg) {
  if (!prevImg || !nextImg) return nextImg;
  const wasReviewed = prevImg.qaStatus && prevImg.qaStatus !== 'Awaiting QA';
  const legacyReviewed = prevImg.qcStatus && prevImg.qcStatus !== 'Pending';
  if (!wasReviewed && !legacyReviewed) {
    return {
      ...nextImg,
      revision: Math.max(1, Number(nextImg.revision) || 1)
    };
  }

  const changed = SUBSTANTIVE_REVIEW_FIELDS.some((k) => (prevImg[k] ?? null) !== (nextImg[k] ?? null));
  if (!changed) return nextImg;

  return {
    ...nextImg,
    qaStatus: 'Awaiting QA',
    qcStatus: 'Pending',
    secondReviewerId: '',
    secondReviewDecision: 'Pending',
    leadReviewerId: '',
    leadDecision: '',
    reviewReopenedAt: new Date().toISOString(),
    revision: (Number(prevImg.revision) || 1) + 1
  };
}

export function resolveEffectiveBucket(set, img) {
  if (img?.overrideBucket && BUCKET_CODES.includes(img.overrideBucket)) {
    return img.overrideBucket;
  }
  if (set?.collectionBucket && BUCKET_CODES.includes(set.collectionBucket)) {
    return set.collectionBucket;
  }
  const subj = img?.overrideSubject || set?.subjectCategory;
  return SUBJECT_TO_DEFAULT_BUCKET[subj] || 'FoodDaily';
}

export function resolveEffectiveSubject(set, img) {
  if (img?.overrideSubject !== undefined && img?.overrideSubject !== null) {
    if (img.overrideSubject === '') return set?.subjectCategory || '';
    return img.overrideSubject;
  }
  return set?.subjectCategory || '';
}

export function consentAppliesToSet(consent, setId) {
  if (!consent || !setId) return false;
  if (consent.setId === setId) return true;
  if (Array.isArray(consent.setIds) && consent.setIds.includes(setId)) return true;
  return false;
}

export function consentAppliesToImage(consent, setId, imageId) {
  if (!consent) return false;
  if (Array.isArray(consent.imageIds) && consent.imageIds.length > 0) {
    return consent.imageIds.includes(imageId);
  }
  return consentAppliesToSet(consent, setId);
}

export function evaluateImageConsent(set, item, allConsents = []) {
  const img = item.image;
  const explicitPeople = img.hasIdentifiablePeople;
  const explicitPets = img.hasIdentifiablePets;

  // Determine whether people or pets consent is required for this specific image
  let needPeopleCount = 0;
  let needPet = false;

  if (explicitPeople === true) {
    const defaultMin = item.effectiveSubject === 'PeopleGroup' ? 2 : 1;
    needPeopleCount = Math.max(defaultMin, Number(img.identifiablePeopleCount) || defaultMin);
  } else if (explicitPeople === undefined && (item.effectiveSubject === 'People' || item.effectiveSubject === 'PeopleGroup')) {
    needPeopleCount = item.effectiveSubject === 'PeopleGroup' ? 2 : 1;
  }

  if (explicitPets === true) {
    needPet = true;
  } else if (explicitPets === undefined && item.effectiveSubject === 'Animal') {
    needPet = true;
  }

  const required = needPeopleCount > 0 || needPet;
  if (!required) {
    return {
      required: false,
      satisfied: true,
      needPeopleCount: 0,
      needPet: false,
      coveredPeopleCount: 0,
      coveredPetCount: 0,
      matchedConsentIds: [],
      missingReason: null
    };
  }

  const applicable = (allConsents || []).filter((c) => consentAppliesToImage(c, set.setId, img.id));
  const petConsents = applicable.filter(
    (c) => c.consentCategory === 'Pet' || c.signerRole === 'Pet Owner'
  );
  const peopleConsents = applicable.filter(
    (c) => c.consentCategory !== 'Pet' && c.signerRole !== 'Pet Owner'
  );

  let coveredPeopleCount = 0;
  for (const c of peopleConsents) {
    coveredPeopleCount += Math.max(1, Number(c.coveredSubjectsCount) || 1);
  }
  const coveredPetCount = petConsents.length;

  // Allow backward-compatible v1 single-set PeopleGroup consent if explicitly saved as PeopleGroup subject consent without coveredSubjectsCount
  const legacyPeopleSatisfied = needPeopleCount > 0 &&
    explicitPeople === undefined &&
    peopleConsents.length >= 1;

  const peopleOk = needPeopleCount === 0 || coveredPeopleCount >= needPeopleCount || legacyPeopleSatisfied;
  const petOk = !needPet || coveredPetCount >= 1;

  const missingParts = [];
  if (!peopleOk) {
    missingParts.push(`Likeness consent needed for ${needPeopleCount} identifiable person(s) (found ${coveredPeopleCount})`);
  }
  if (!petOk) {
    missingParts.push('Pet-owner consent needed for identifiable pet');
  }

  return {
    required: true,
    satisfied: peopleOk && petOk,
    needPeopleCount,
    needPet,
    coveredPeopleCount,
    coveredPetCount,
    matchedConsentIds: applicable.map((c) => c.id),
    missingReason: missingParts.length > 0 ? missingParts.join('; ') : null
  };
}

export function computeSetImageNames(set, images) {
  const folderName = computeSetFolderName(set);
  const sorted = sortSetImages(images);
  let tSeq = 0;
  let fSeq = 0;
  const seenNames = new Map();

  return sorted.map((img) => {
    const errors = [];
    const warnings = [];

    const superseded = isImageSuperseded(img);
    const testFixture = isImageTestFixture(img);

    const tf = img.tf === 'F' ? 'F' : (img.tf === 'T' ? 'T' : null);
    if (!tf) {
      errors.push('Select T (True) or F (False).');
    }

    const imageType = IMAGE_TYPE_CODES.includes(img.imageType) ? img.imageType : null;
    if (!imageType) {
      errors.push('Select a valid ImageType.');
    }

    let strengthSegment = '';
    if (imageType === 'Bokeh') {
      if (BOKEH_STRENGTHS.includes(img.bokehStrength)) {
        strengthSegment = `_${img.bokehStrength}`;
      } else {
        errors.push('Bokeh requires Weak or Strong.');
      }
      if (!BOKEH_SOURCE_CODES.includes(img.bokehSource)) {
        errors.push('Bokeh requires Optical or Software source.');
      }
      if (img.bokehSubjectBlurCoexists || img.blurExtent === 'Global') {
        warnings.push('Background bokeh coexists with subject blur — verify T/F and consider Combined or review.');
      }
    }

    const effectiveBucket = resolveEffectiveBucket(set, img);
    const effectiveSubject = resolveEffectiveSubject(set, img);
    const subjectResolved = isValidClientSubject(effectiveSubject);
    if (!subjectResolved) {
      errors.push(
        effectiveBucket === 'Architecture'
          ? 'Architecture bucket requires selecting a valid client Subject (Distant, DetailObject, Text, or hold for clarification).'
          : 'Unresolved client Subject code.'
      );
    }

    const effectiveLighting = (img.overrideLighting && LIGHTING_CODES.includes(img.overrideLighting))
      ? img.overrideLighting
      : set.lightingCategory;
    const effectiveDeviceId = (img.overrideDeviceId && img.overrideDeviceId.trim())
      ? img.overrideDeviceId.trim()
      : set.deviceId;

    const overrideSegments = [];
    if (subjectResolved && effectiveSubject !== set.subjectCategory) {
      overrideSegments.push(effectiveSubject);
    }
    if (effectiveLighting !== set.lightingCategory) {
      overrideSegments.push(effectiveLighting);
    }
    if (effectiveDeviceId !== set.deviceId) {
      overrideSegments.push(effectiveDeviceId);
    }

    const unconvertedHeic = isHeicUnconverted(img);
    const deliveryJpeg = isDeliveryJpeg(img);

    if (unconvertedHeic) {
      errors.push('HEIC detected — convert to EXIF-verified .JPG for client delivery.');
    } else if (!deliveryJpeg) {
      errors.push('Unsupported format — client delivery requires genuine .JPG.');
    }

    if (img.heicConversionStatus && img.heicConversionStatus !== 'Verified' && img.hasPreservedHeic) {
      errors.push(`HEIC->JPG verification failed (${img.heicConversionStatus}).`);
    }

    if (img.blurSeverity && !BLUR_SEVERITIES.includes(img.blurSeverity)) {
      errors.push('Invalid blur severity.');
    }
    if (img.blurExtent && !BLUR_EXTENTS.includes(img.blurExtent)) {
      errors.push('Invalid blur extent.');
    }

    let sequenceCode = '??';
    let fileName = '';
    let relativePath = '';

    if (superseded || testFixture) {
      const safeOrig = (img.originalFileName || `${img.id}.jpg`).replace(/[\\/]/g, '_');
      sequenceCode = superseded ? 'SUP' : 'FIX';
      fileName = safeOrig;
      relativePath = superseded
        ? `Superseded_Originals/${folderName}/${safeOrig}`
        : `Test_Fixtures/${folderName}/${safeOrig}`;
    } else if (deliveryJpeg) {
      if (tf === 'T') {
        tSeq++;
        sequenceCode = `T${String(tSeq).padStart(2, '0')}`;
      } else if (tf === 'F') {
        fSeq++;
        sequenceCode = `F${String(fSeq).padStart(2, '0')}`;
      }
      const typePart = imageType || 'Untagged';
      const overridePart = overrideSegments.length > 0 ? `_${overrideSegments.join('_')}` : '';
      fileName = `${sequenceCode}_${typePart}${strengthSegment}${overridePart}.jpg`;
      relativePath = `${folderName}/${fileName}`;

      const prevCount = seenNames.get(fileName) || 0;
      seenNames.set(fileName, prevCount + 1);
      if (prevCount > 0) {
        errors.push(`Duplicate filename: ${fileName}`);
      }
    } else if (unconvertedHeic) {
      const safeOrig = (img.originalFileName || `${img.id}.heic`).replace(/[\\/]/g, '_');
      sequenceCode = 'HEIC';
      fileName = safeOrig;
      relativePath = `Originals_HEIC/${folderName}/${safeOrig}`;
    } else {
      const safeOrig = (img.originalFileName || `${img.id}.bin`).replace(/[\\/]/g, '_');
      sequenceCode = 'ERR';
      fileName = safeOrig;
      relativePath = `${folderName}/${safeOrig}`;
    }

    return {
      imageId: img.id,
      image: img,
      superseded,
      testFixture,
      tf,
      imageType,
      bokehStrength: imageType === 'Bokeh' ? (img.bokehStrength || null) : null,
      bokehSource: imageType === 'Bokeh' ? (img.bokehSource || null) : null,
      effectiveBucket,
      effectiveSubject,
      subjectResolved,
      effectiveLighting,
      effectiveDeviceId,
      overrideSegments,
      sequenceCode,
      fileName,
      relativePath,
      deliveryJpeg: deliveryJpeg && !superseded && !testFixture,
      unconvertedHeic,
      errors,
      warnings
    };
  });
}

export function setRequiresConsent(set, computedNames = [], allConsents = []) {
  for (const item of computedNames) {
    if (item.superseded || item.testFixture) continue;
    const c = evaluateImageConsent(set, item, allConsents);
    if (c.required) return true;
  }
  if (set && CONSENT_REQUIRED_SUBJECTS.has(set.subjectCategory) && computedNames.length === 0) {
    return true;
  }
  return false;
}

export function validateSet(set, images = [], consents = []) {
  const folderName = computeSetFolderName(set);
  const computedNames = computeSetImageNames(set, images);

  const activeItems = computedNames.filter((i) => !i.superseded && !i.testFixture);
  const eligibleItems = activeItems.filter((i) => i.deliveryJpeg && !isImageRejectedOrHeld(i.image) && i.subjectResolved);
  const deliveryJpegs = activeItems.filter((i) => i.deliveryJpeg);
  const heicCount = activeItems.filter((i) => i.unconvertedHeic).length;
  const unsupportedCount = activeItems.filter((i) => !i.deliveryJpeg && !i.unconvertedHeic).length;
  const sharpCount = eligibleItems.filter((i) => i.imageType === 'Sharp').length;
  const tCount = deliveryJpegs.filter((i) => i.tf === 'T').length;
  const fCount = deliveryJpegs.filter((i) => i.tf === 'F').length;
  const borderlineCount = activeItems.filter((i) => Boolean(i.image.borderline)).length;
  const reshootCount = activeItems.filter((i) => isImageRejectedOrHeld(i.image)).length;
  const unresolvedSecondReviews = activeItems.filter((i) => !getSecondReviewState(i.image).resolved);
  const legacyReviewItems = activeItems.filter((i) => Boolean(i.image.needsLegacyReview));

  const exifWarningItems = deliveryJpegs.filter((i) => i.image?.exif?.status !== 'OK');
  const ruleErrorItems = activeItems.filter((i) => i.errors.length > 0);
  const unresolvedSubjects = activeItems.filter((i) => !i.subjectResolved);

  const consentStatuses = activeItems.map((item) => ({
    item,
    consent: evaluateImageConsent(set, item, consents)
  }));
  const consentRequired = setRequiresConsent(set, activeItems, consents);
  const missingConsentItems = consentStatuses.filter((x) => x.consent.required && !x.consent.satisfied);
  const hasConsent = Array.isArray(consents) && consents.length > 0 && missingConsentItems.length === 0;

  const minCountPass = eligibleItems.length >= MIN_SET_IMAGES && heicCount === 0 && unsupportedCount === 0;
  const hasSharpPass = sharpCount >= 1;
  const classificationPass = ruleErrorItems.length === 0 &&
    unresolvedSubjects.length === 0 &&
    deliveryJpegs.length > 0 &&
    isValidClientSubject(set?.subjectCategory);
  const exifPass = deliveryJpegs.length > 0 && exifWarningItems.length === 0;
  const consentPass = missingConsentItems.length === 0 && (!consentRequired || consents.length > 0);
  const secondReviewPass = unresolvedSecondReviews.length === 0 && legacyReviewItems.length === 0;

  const checks = [
    {
      id: 'imageCount',
      label: `Minimum ${MIN_SET_IMAGES} eligible .JPG images (target ${TARGET_SET_IMAGES})`,
      pass: minCountPass,
      detail: heicCount > 0
        ? `${eligibleItems.length}/${TARGET_SET_IMAGES} eligible JPGs (${heicCount} HEIC pending conversion)`
        : `${eligibleItems.length}/${TARGET_SET_IMAGES} eligible JPGs (${tCount} True, ${fCount} False${reshootCount > 0 ? `, ${reshootCount} rejected/held` : ''})`
    },
    {
      id: 'hasSharp',
      label: 'At least 1 clear Sharp reference photo',
      pass: hasSharpPass,
      detail: hasSharpPass
        ? `${sharpCount} eligible Sharp photo${sharpCount > 1 ? 's' : ''} — prefer deep DoF where feasible`
        : 'Add or pass at least 1 Sharp image (prefer deep depth of field)'
    },
    {
      id: 'classificationValid',
      label: 'Client naming, subject resolution & Bokeh rules',
      pass: classificationPass,
      detail: deliveryJpegs.length === 0
        ? 'No delivery JPGs imported yet'
        : (classificationPass
            ? 'All T/F, ImageType, Bokeh, Subject & override rules valid'
            : `${ruleErrorItems.length + (isValidClientSubject(set?.subjectCategory) ? 0 : 1)} rule/subject issue(s) to resolve`)
    },
    {
      id: 'exifIntegrity',
      label: 'Genuine camera EXIF verified',
      pass: exifPass,
      detail: deliveryJpegs.length === 0
        ? 'Import photos to verify EXIF'
        : (exifPass
            ? 'All JPGs have verified original EXIF metadata'
            : `${exifWarningItems.length} JPG${exifWarningItems.length > 1 ? 's' : ''} missing/partial EXIF`)
    },
    {
      id: 'consentCheck',
      label: 'Image-level likeness / pet-owner consent',
      pass: consentPass,
      detail: missingConsentItems.length > 0
        ? `${missingConsentItems.length} image(s) missing required people/pet consent`
        : (consentRequired
            ? (consents.length > 0 ? `${consents.length} signed consent record(s) linked` : `Required for ${set.subjectCategory} — capture signature`)
            : 'No identifiable people or pets flagged')
    },
    {
      id: 'secondReview',
      label: 'Double-review & legacy checks resolved',
      pass: secondReviewPass,
      detail: secondReviewPass
        ? 'All borderline / Mild / Combined reviews resolved'
        : `${unresolvedSecondReviews.length} pending 2nd review/escalation${legacyReviewItems.length > 0 ? `, ${legacyReviewItems.length} legacy review` : ''}`
    }
  ];

  const ready = checks.every((c) => c.pass) && reshootCount === 0;

  return {
    folderName,
    ready,
    consentRequired,
    hasConsent,
    checks,
    computedNames,
    consentStatuses,
    summaryCounts: {
      totalImported: activeItems.length,
      supersededCount: computedNames.filter((i) => i.superseded).length,
      deliveryJpegCount: deliveryJpegs.length,
      eligibleCount: eligibleItems.length,
      heicCount,
      unsupportedCount,
      sharpCount,
      tCount,
      fCount,
      exifWarningCount: exifWarningItems.length,
      borderlineCount,
      reshootCount,
      pendingSecondReviewCount: unresolvedSecondReviews.length
    }
  };
}

export function runDeliveryPreflight({
  sets = [],
  imagesBySetId = new Map(),
  consents = [],
  devices = [],
  governance = {}
}) {
  const blockers = [];
  const deliverables = [];
  const seenHashes = new Map();
  let excludedCount = 0;

  const deviceSet = new Set((devices || []).map((d) => d.deviceId));

  for (const set of sets) {
    const imgs = imagesBySetId.get(set.setId) || [];
    const validation = validateSet(set, imgs, consents);

    if (!isValidClientSubject(set.subjectCategory)) {
      blockers.push({
        setId: set.setId,
        imageId: null,
        fileName: validation.folderName,
        category: 'Subject Resolution',
        reason: `Set ${set.setId} has invalid or unresolved client folder subject (${set.subjectCategory || 'Empty'}). Architecture is never allowed as a folder code.`,
        fixHint: 'Select a valid client Subject code on the Set or its images.'
      });
    }

    if (validation.summaryCounts.eligibleCount < MIN_SET_IMAGES) {
      blockers.push({
        setId: set.setId,
        imageId: null,
        fileName: validation.folderName,
        category: 'Set Completeness',
        reason: `Only ${validation.summaryCounts.eligibleCount} eligible JPG(s); minimum ${MIN_SET_IMAGES} required.`,
        fixHint: 'Import/pass additional JPGs or replace rejected photos.'
      });
    }

    if (validation.summaryCounts.sharpCount < 1) {
      blockers.push({
        setId: set.setId,
        imageId: null,
        fileName: validation.folderName,
        category: 'Sharp Reference',
        reason: 'Missing at least 1 passing Sharp reference image.',
        fixHint: 'Add or approve a clear Sharp photo.'
      });
    }

    for (const item of validation.computedNames) {
      const img = item.image;
      if (item.superseded || item.testFixture) {
        excludedCount++;
        continue;
      }

      if (isImageRejectedOrHeld(img)) {
        excludedCount++;
        blockers.push({
          setId: set.setId,
          imageId: img.id,
          fileName: item.fileName,
          category: 'QA Hold / Reshoot',
          reason: `${img.qaStatus || img.qcStatus}${img.reshootReason ? `: ${img.reshootReason}` : ''}`,
          fixHint: 'Replace rejected image or resolve clarification hold.'
        });
        continue;
      }

      if (img.needsLegacyReview) {
        blockers.push({
          setId: set.setId,
          imageId: img.id,
          fileName: item.fileName,
          category: 'Legacy Migration',
          reason: 'Migrated record has unresolved fields.',
          fixHint: 'Review Bucket, Client Subject, Blur Severity/Extent & Consent, then clear Legacy Review flag.'
        });
      }

      if (!item.subjectResolved || item.errors.length > 0) {
        blockers.push({
          setId: set.setId,
          imageId: img.id,
          fileName: item.fileName,
          category: 'Naming / Classification',
          reason: item.errors.join(' ') || 'Unresolved client subject.',
          fixHint: 'Fix image tags, Bokeh fields, or convert HEIC to verified JPG.'
        });
      }

      if (img.exif?.status !== 'OK') {
        blockers.push({
          setId: set.setId,
          imageId: img.id,
          fileName: item.fileName,
          category: 'EXIF Integrity',
          reason: img.exif?.warningReason || `EXIF status is ${img.exif?.status || 'Missing'}.`,
          fixHint: 'Re-import original file via Files / Options->Current (All Photos Data).'
        });
      }

      if (!deviceSet.has(item.effectiveDeviceId)) {
        blockers.push({
          setId: set.setId,
          imageId: img.id,
          fileName: item.fileName,
          category: 'Device Register',
          reason: `Device ${item.effectiveDeviceId} is not registered centrally.`,
          fixHint: 'Register the smartphone in Device Registry.'
        });
      }

      const second = getSecondReviewState(img);
      if (!second.resolved) {
        blockers.push({
          setId: set.setId,
          imageId: img.id,
          fileName: item.fileName,
          category: 'Second Review',
          reason: second.reason,
          fixHint: 'Record distinct second reviewer ID/decision (or lead escalation decision).'
        });
      }

      const consent = evaluateImageConsent(set, item, consents);
      if (consent.required && !consent.satisfied) {
        blockers.push({
          setId: set.setId,
          imageId: img.id,
          fileName: item.fileName,
          category: 'Consent Missing',
          reason: consent.missingReason,
          fixHint: 'Capture or link an applicable likeness / pet-owner consent record.'
        });
      }

      if (img.sha256) {
        const prev = seenHashes.get(img.sha256);
        if (prev) {
          blockers.push({
            setId: set.setId,
            imageId: img.id,
            fileName: item.fileName,
            category: 'Duplicate Original File',
            reason: `Identical SHA-256 bytes as ${prev.relativePath}.`,
            fixHint: 'Remove duplicate original or mark test copy.'
          });
        } else {
          seenHashes.set(img.sha256, item);
        }
      }

      if (item.deliveryJpeg && item.subjectResolved && item.errors.length === 0) {
        deliverables.push({ set, item, consent });
      }
    }
  }

  const governanceMissing = [];
  if (!governance?.excelTemplateName?.trim()) governanceMissing.push('Excel template');
  if (!governance?.encryptionMethod?.trim()) governanceMissing.push('Archive encryption method');
  if (!governance?.transferChannel?.trim()) governanceMissing.push('Transfer channel');
  if (!governance?.confirmed) governanceMissing.push('Coordinator confirmation');

  return {
    readyForClientDelivery: blockers.length === 0 && governanceMissing.length === 0 && deliverables.length > 0,
    readyForDraft: deliverables.length > 0,
    blockers,
    governanceMissing,
    deliverables,
    excludedCount,
    duplicateHashCount: blockers.filter((b) => b.category === 'Duplicate Original File').length
  };
}
