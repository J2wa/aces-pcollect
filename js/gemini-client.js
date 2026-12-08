import {
  BLUR_EXTENTS,
  BLUR_SEVERITIES,
  BOKEH_SOURCE_CODES,
  BOKEH_STRENGTHS,
  BUCKET_CODES,
  BUCKET_MAP,
  IMAGE_TYPE_CODES,
  LIGHTING_CODES,
  SUBJECT_CODES
} from './constants.js';
import { isValidClientSubject, reopenReviewOnEdit } from './naming.js';

export function buildGeminiPromptText(setContext = {}, exifSummary = {}) {
  return [
    `ACES Collector Set=${setContext.setId || 'Draft'} Bucket=${setContext.collectionBucket || 'FoodDaily'} Subject=${setContext.subjectCategory || ''} Lighting=${setContext.lightingCategory || 'Daylight'} Device=${setContext.deviceId || 'D01'}`,
    `EXIF Make=${exifSummary.make || 'Unknown'} Model=${exifSummary.model || 'Unknown'} Aperture=${exifSummary.aperture || ''} Shutter=${exifSummary.exposureTime || ''} ISO=${exifSummary.iso || ''} Focal=${exifSummary.focalLength || ''}`
  ].join('\n');
}

export function validateAndNormalizeAiResult(rawResult, setContext = {}, _exifSummary = {}) {
  const input = rawResult && typeof rawResult === 'object' ? rawResult : {};
  const flags = new Set(
    Array.isArray(input.complianceFlags)
      ? input.complianceFlags.map((f) => String(f || '').trim()).filter(Boolean)
      : []
  );

  let imageType = IMAGE_TYPE_CODES.includes(input.imageType) ? input.imageType : 'Defocus';
  let tf = input.tf === 'T' ? 'T' : 'F';
  if (imageType === 'Sharp' && input.tf !== 'F') {
    tf = 'T';
  }

  let bokehStrength = null;
  let bokehSource = null;
  let needsManualReview = Boolean(input.needsManualReview);

  if (imageType === 'Bokeh') {
    if (BOKEH_STRENGTHS.includes(input.bokehStrength)) {
      bokehStrength = input.bokehStrength;
    } else {
      bokehStrength = 'Weak';
      needsManualReview = true;
      flags.add('bokeh_strength_inferred');
    }
    if (BOKEH_SOURCE_CODES.includes(input.bokehSource)) {
      bokehSource = input.bokehSource;
    } else {
      bokehSource = 'Optical';
      needsManualReview = true;
      flags.add('bokeh_source_inferred');
    }
  }

  let blurSeverity = BLUR_SEVERITIES.includes(input.blurSeverity)
    ? input.blurSeverity
    : (imageType === 'Sharp' ? 'Not Applicable' : 'Moderate');
  let blurExtent = BLUR_EXTENTS.includes(input.blurExtent)
    ? input.blurExtent
    : (imageType === 'Sharp' ? 'Not Applicable' : 'Global');

  if (imageType === 'Sharp') {
    blurSeverity = 'Not Applicable';
    blurExtent = 'Not Applicable';
  }

  let zoomUsedAtCapture = Boolean(input.zoomUsedAtCapture);
  if (imageType === 'Zoom') {
    zoomUsedAtCapture = true;
  }

  const collectionBucket = BUCKET_CODES.includes(input.collectionBucket)
    ? input.collectionBucket
    : (BUCKET_CODES.includes(setContext.collectionBucket) ? setContext.collectionBucket : 'FoodDaily');

  const hasIdentifiablePeople = Boolean(input.hasIdentifiablePeople);
  const identifiablePeopleCount = hasIdentifiablePeople
    ? Math.max(1, Math.min(50, Math.round(Number(input.identifiablePeopleCount) || 1)))
    : 0;
  const hasIdentifiablePets = Boolean(input.hasIdentifiablePets);

  // Never allow 'Architecture' as a client folder/manifest Subject!
  let clientSubject = '';
  if (input.clientSubject === 'Architecture') {
    clientSubject = '';
    needsManualReview = true;
    flags.add('architecture_clarification_required');
  } else if (isValidClientSubject(input.clientSubject) && SUBJECT_CODES.includes(input.clientSubject)) {
    clientSubject = input.clientSubject;
  } else if (collectionBucket === 'Architecture') {
    clientSubject = '';
    needsManualReview = true;
    flags.add('architecture_clarification_required');
  } else if (collectionBucket === 'PeoplePlan') {
    clientSubject = identifiablePeopleCount >= 2 ? 'PeopleGroup' : 'People';
  } else {
    clientSubject = BUCKET_MAP[collectionBucket]?.defaultClientSubject || 'DailyObject';
  }

  if (collectionBucket === 'Architecture' && !clientSubject) {
    needsManualReview = true;
    flags.add('architecture_clarification_required');
  }

  if (hasIdentifiablePeople || hasIdentifiablePets) {
    flags.add('consent_verification_needed');
  }

  const borderline = Boolean(input.borderline) || blurSeverity === 'Mild' || imageType === 'Combined';
  if (blurSeverity === 'Mild' || imageType === 'Combined' || borderline) {
    flags.add('second_review_required');
  }

  const lightingCategory = LIGHTING_CODES.includes(input.lightingCategory)
    ? input.lightingCategory
    : (LIGHTING_CODES.includes(setContext.lightingCategory) ? setContext.lightingCategory : 'Daylight');

  const rawConf = Number(input.confidence);
  const confidence = Number.isFinite(rawConf)
    ? Math.max(0, Math.min(1, Number(rawConf.toFixed(3))))
    : 0.75;
  if (confidence < 0.72) {
    needsManualReview = true;
    flags.add('low_confidence_review');
  }

  const isUnusableGarbage = Boolean(input.isUnusableGarbage);
  const defaultSharpness = imageType === 'Sharp'
    ? 88
    : (tf === 'T' ? 76 : (blurSeverity === 'Mild' ? 52 : (blurSeverity === 'Moderate' ? 35 : 18)));
  const rawSharp = Number(input.sharpnessScore);
  const sharpnessScore = Number.isFinite(rawSharp)
    ? Math.max(0, Math.min(100, Math.round(rawSharp)))
    : defaultSharpness;

  const defaultQuality = isUnusableGarbage ? 10 : Math.round(55 + confidence * 35);
  const rawQual = Number(input.qualityScore);
  const qualityScore = Number.isFinite(rawQual)
    ? Math.max(0, Math.min(100, Math.round(rawQual)))
    : defaultQuality;

  let fitsSetSubject = true;
  if (isUnusableGarbage) {
    fitsSetSubject = false;
  } else if (typeof input.fitsSetSubject === 'boolean') {
    fitsSetSubject = input.fitsSetSubject;
  } else if (setContext?.collectionBucket && BUCKET_MAP[setContext.collectionBucket]) {
    const allowed = BUCKET_MAP[setContext.collectionBucket].allowedSubjects || [];
    if (
      collectionBucket !== setContext.collectionBucket &&
      clientSubject &&
      !allowed.includes(clientSubject) &&
      confidence >= 0.72
    ) {
      fitsSetSubject = false;
    }
  }

  const defaultFitReason = isUnusableGarbage
    ? 'Unusable accidental or obstructed frame.'
    : (fitsSetSubject ? 'Matches assigned set subject.' : 'Detected subject does not match assigned set category.');
  const subjectFitReason = String(input.subjectFitReason || defaultFitReason).trim().slice(0, 200);

  if (!fitsSetSubject) flags.add('off_subject_mismatch');
  if (isUnusableGarbage) flags.add('unusable_frame');

  return {
    tf,
    imageType,
    bokehStrength,
    bokehSource,
    blurSeverity,
    blurExtent,
    collectionBucket,
    clientSubject,
    lightingCategory,
    zoomUsedAtCapture,
    hasIdentifiablePeople,
    identifiablePeopleCount,
    hasIdentifiablePets,
    needsManualReview,
    borderline,
    confidence,
    fitsSetSubject,
    subjectFitReason,
    sharpnessScore,
    qualityScore,
    isUnusableGarbage,
    complianceFlags: Array.from(flags),
    rationale: String(input.rationale || 'AI classification applied — verify in Split Review.').slice(0, 400)
  };
}

export function applyAiResultToImageRecord(
  set,
  img,
  aiPayload,
  { overwriteManual = true, model = 'gemini-3.5-flash-lite', preserveUserSlotTag = false } = {}
) {
  if (!img) throw new Error('Image record required.');
  const rawAnalysis = aiPayload?.analysis || aiPayload;
  const normalized = validateAndNormalizeAiResult(rawAnalysis, set || {}, img.exif || {});
  const usedModel = aiPayload?.model || model || 'gemini-3.5-flash-lite';
  const analyzedAt = aiPayload?.analyzedAt || new Date().toISOString();

  const setBucket = set?.collectionBucket || '';
  const setSubject = set?.subjectCategory || '';
  const setLighting = set?.lightingCategory || '';

  const nextOverrideBucket = normalized.collectionBucket && normalized.collectionBucket !== setBucket
    ? normalized.collectionBucket
    : null;

  let nextOverrideSubject = null;
  if (normalized.clientSubject) {
    nextOverrideSubject = normalized.clientSubject !== setSubject ? normalized.clientSubject : null;
  } else if (normalized.collectionBucket === 'Architecture') {
    nextOverrideSubject = null;
  }

  const nextOverrideLighting = normalized.lightingCategory && normalized.lightingCategory !== setLighting
    ? normalized.lightingCategory
    : null;

  const shouldApplyFields = overwriteManual || !img.aiAnalysis;
  const userSlot = preserveUserSlotTag && img.userChosenSlotType ? img.userChosenSlotType : null;
  const slotDiffers = Boolean(
    userSlot && (
      userSlot !== normalized.imageType ||
      (userSlot === 'Sharp' && (normalized.tf !== 'T' || normalized.imageType !== 'Sharp'))
    )
  );

  const patch = shouldApplyFields ? {
    ...(slotDiffers
      ? {
          tf: img.tf,
          imageType: img.imageType,
          bokehStrength: img.imageType === 'Bokeh' ? (img.bokehStrength ?? null) : null,
          bokehSource: img.imageType === 'Bokeh' ? (img.bokehSource ?? null) : null,
          blurSeverity: img.blurSeverity,
          blurExtent: img.blurExtent,
          zoomUsedAtCapture: Boolean(img.zoomUsedAtCapture)
        }
      : {
          tf: normalized.tf,
          imageType: normalized.imageType,
          bokehStrength: normalized.imageType === 'Bokeh' ? normalized.bokehStrength : null,
          bokehSource: normalized.imageType === 'Bokeh' ? normalized.bokehSource : null,
          blurSeverity: normalized.blurSeverity,
          blurExtent: normalized.blurExtent,
          zoomUsedAtCapture: normalized.zoomUsedAtCapture
        }),
    overrideBucket: nextOverrideBucket,
    overrideSubject: nextOverrideSubject,
    overrideLighting: nextOverrideLighting,
    hasIdentifiablePeople: normalized.hasIdentifiablePeople,
    identifiablePeopleCount: normalized.identifiablePeopleCount,
    hasIdentifiablePets: normalized.hasIdentifiablePets,
    borderline: normalized.borderline
  } : {};

  // Always preserve sha256, byteLength, exif, originalFileName, and raw storage identifiers;
  // never let AI auto-approve an image for human QA.
  const merged = {
    ...img,
    ...patch,
    sha256: img.sha256,
    byteLength: img.byteLength,
    exif: img.exif,
    originalFileName: img.originalFileName,
    aiSuggestionDiffers: slotDiffers,
    aiAnalysis: {
      provider: 'gemini',
      model: usedModel,
      analyzedAt,
      ...normalized,
      aiSuggestionDiffers: slotDiffers,
      appliedToImage: shouldApplyFields && !slotDiffers
    }
  };

  if (shouldApplyFields) {
    const reopened = reopenReviewOnEdit(img, merged);
    return {
      ...reopened,
      qaStatus: 'Awaiting QA',
      qcStatus: 'Pending'
    };
  }
  return merged;
}

export async function createAiPreviewBase64(rawBuffer, mimeType = 'image/jpeg', maxDim = 1024) {
  if (!rawBuffer) throw new Error('Original binary buffer unavailable for AI preview.');
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Browser canvas preview API unavailable in this runtime.');
  }

  const blob = new Blob([rawBuffer], { type: mimeType || 'image/jpeg' });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const imgEl = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image preview for AI inspection.'));
      el.src = objectUrl;
    });

    const w = imgEl.naturalWidth || imgEl.width || maxDim;
    const h = imgEl.naturalHeight || imgEl.height || maxDim;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const targetW = Math.max(1, Math.round(w * scale));
    const targetH = Math.max(1, Math.round(h * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D preview canvas.');
    ctx.drawImage(imgEl, 0, 0, targetW, targetH);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    const commaIdx = dataUrl.indexOf(',');
    return {
      base64: commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl,
      mimeType: 'image/jpeg',
      width: targetW,
      height: targetH
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function analyzeImageWithGemini({
  imageBase64,
  mimeType = 'image/jpeg',
  setContext = {},
  exifSummary = {},
  model = ''
} = {}) {
  const res = await fetch('/api/gemini-analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      imageBase64,
      mimeType,
      setContext,
      exifSummary,
      model
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const err = new Error(data?.error || `Gemini AI request failed (${res.status})`);
    err.status = res.status;
    err.configured = data?.configured !== false;
    throw err;
  }

  return {
    ok: true,
    model: data.model || model || 'gemini-3.5-flash-lite',
    analyzedAt: data.analyzedAt || new Date().toISOString(),
    analysis: validateAndNormalizeAiResult(data.analysis, setContext, exifSummary)
  };
}
