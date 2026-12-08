const BUCKET_CODES = [
  'FoodDaily',
  'Plants',
  'Vehicles',
  'Architecture',
  'TextObjects',
  'Animals',
  'DistantViews',
  'DetailObjects',
  'PeoplePlan'
];

const SUBJECT_CODES = [
  'People',
  'PeopleGroup',
  'Animal',
  'Vehicle',
  'DailyObject',
  'Text',
  'Plant',
  'DetailObject',
  'Distant'
];

const LIGHTING_CODES = ['Daylight', 'Indoor', 'LowLight', 'Night', 'Mixed'];

const IMAGE_TYPE_CODES = [
  'Sharp',
  'Bokeh',
  'Macro',
  'Defocus',
  'SubjectMotion',
  'CameraMotion',
  'Combined',
  'Environment',
  'Zoom'
];

const BOKEH_STRENGTHS = ['Weak', 'Strong'];
const BOKEH_SOURCE_CODES = ['Optical', 'Software'];
const BLUR_SEVERITIES = ['Not Applicable', 'Mild', 'Moderate', 'Severe'];
const BLUR_EXTENTS = ['Not Applicable', 'Local', 'Global'];

const BUCKET_DEFAULT_SUBJECT = {
  FoodDaily: 'DailyObject',
  Plants: 'Plant',
  Vehicles: 'Vehicle',
  Architecture: '',
  TextObjects: 'Text',
  Animals: 'Animal',
  DistantViews: 'Distant',
  DetailObjects: 'DetailObject',
  PeoplePlan: 'People'
};

const BUCKET_ALLOWED_SUBJECTS = {
  FoodDaily: ['DailyObject'],
  Plants: ['Plant'],
  Vehicles: ['Vehicle'],
  Architecture: ['Distant', 'DetailObject', 'Text', 'DailyObject'],
  TextObjects: ['Text'],
  Animals: ['Animal'],
  DistantViews: ['Distant'],
  DetailObjects: ['DetailObject'],
  PeoplePlan: ['People', 'PeopleGroup']
};

function sanitizePromptField(val, maxLen = 120) {
  return String(val ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, maxLen).trim();
}

export const STATIC_SYSTEM_PROMPT = [
  'You are the QA classification assistant for the ACES Smartphone Blur Image Data Collection project.',
  'Analyze the single smartphone photograph and return strictly valid JSON matching the schema.',
  '',
  'Strict Project Classification Rules:',
  '1. T / F (True vs False):',
  '   - T (True): Primary subject is crisp and sharp in focus (includes Sharp, clean Bokeh with sharp subject, Macro with sharp detail, Environment depth sharp reference, or clean optical/digital Zoom with sharp subject).',
  '   - F (False): Image has unintended/target blur (Defocus, SubjectMotion, CameraMotion, Combined, hazy Zoom blur).',
  '2. ImageType (exact enum): Sharp, Bokeh, Macro, Defocus, SubjectMotion, CameraMotion, Combined, Environment, Zoom.',
  '3. Bokeh rules:',
  '   - Bokeh CAN be T (True) when main subject is sharp and background is nicely defocused — NEVER force Bokeh to F.',
  '   - If imageType is Bokeh, you MUST set bokehStrength to Weak or Strong AND bokehSource to Optical or Software.',
  '   - For all non-Bokeh imageTypes, set bokehStrength="None" and bokehSource="None".',
  '4. Zoom rule:',
  '   - Clear telephoto/zoom framing where the subject is sharp MUST be imageType="Sharp", tf="T", and zoomUsedAtCapture=true (NOT imageType="Zoom").',
  '   - Only use imageType="Zoom" when zoom introduces motion/optical softness or zoom blur.',
  '5. blurSeverity (Not Applicable, Mild, Moderate, Severe) & blurExtent (Not Applicable, Local, Global):',
  '   - If imageType="Sharp", set both to "Not Applicable".',
  '6. Monthly collectionBucket (exact enum): FoodDaily, Plants, Vehicles, Architecture, TextObjects, Animals, DistantViews, DetailObjects, PeoplePlan.',
  '7. Delivery clientSubject (exact enum): People, PeopleGroup, Animal, Vehicle, DailyObject, Text, Plant, DetailObject, Distant, or "Unresolved".',
  '   - NEVER return "Architecture" as clientSubject.',
  '   - If photo belongs to Architecture bucket: pick "Distant" (wide building/skyline), "DetailObject" (stone/glass/facade fine texture), or "Text" (prominent architectural signage/lettering), OR "Unresolved" if ambiguous so human QA holds for clarification.',
  '   - For PeoplePlan: pick "People" for 1 person, "PeopleGroup" for >=2 people.',
  '8. lightingCategory (exact enum): Daylight, Indoor, LowLight, Night, Mixed.',
  '9. Consent check (critical): Set hasIdentifiablePeople=true (plus identifiablePeopleCount >= 1) whenever ANY recognizable human face/person or bystander appears (even in Vehicle, DailyObject, or Street shots). Set hasIdentifiablePets=true if a pet with recognizable features/tag/owner proximity appears.',
  '10. Quality & Escalation flags: Set needsManualReview=true or borderline=true if blur is Mild, Combined, lighting is ambiguous, architecture subject is unclear, or image looks artificially filtered/cropped.',
  '11. Subject Fit Check (fitsSetSubject & subjectFitReason): Compare visual content against Set Collection Bucket and Set Subject Category.',
  '   - CRITICAL: Intentionally blurred photos (Defocus, SubjectMotion, CameraMotion, Combined, Environment, Zoom, Bokeh) where the assigned subject is blurred MUST still have fitsSetSubject=true.',
  '   - For Architecture, skylines (Distant), facade carvings/glass (DetailObject), architectural signage (Text), and fixtures (DailyObject) ALL have fitsSetSubject=true.',
  '   - For PeoplePlan, both individual (People) and group (PeopleGroup) shots have fitsSetSubject=true.',
  '   - Set fitsSetSubject=false ONLY when the photo clearly depicts an unrelated subject (e.g., random floor/ceiling/coffee mug in an Animals or Plants Set) OR is an unusable accidental shot.',
  '   - If Set Collection Bucket is Unassigned or empty, set fitsSetSubject=!isUnusableGarbage.',
  '   - Provide a concise subjectFitReason (<= 140 chars).',
  '12. Quality & Sharpness Scores (0-100 integers):',
  '   - sharpnessScore: 0 = completely unfocused/smeared, 50 = moderate blur, 85-100 = crisp tack-sharp primary subject (highest for deep-DoF sharp reference photos).',
  '   - qualityScore: 0 = unusable accidental garbage, 40-65 = weak framing/exposure, 75-100 = strong, well-framed smartphone photo representing either a crisp T/Sharp reference or a useful natural T/Bokeh or F blur variation.',
  '13. Unusable Frame (isUnusableGarbage): true ONLY for accidental pocket shots, finger blocking lens, solid black/white blown frames, or completely unrecognizable accidental clicks — NEVER true for intentional blur variations.',
  '14. Keep rationale concise (one short sentence <= 140 chars).'
].join('\n');

export function buildContextPrompt(setContext = {}, exifSummary = {}) {
  const bucketHint = sanitizePromptField(setContext.collectionBucket || 'Unassigned');
  const subjectHint = sanitizePromptField(setContext.subjectCategory || 'Unresolved');
  const lightingHint = sanitizePromptField(setContext.lightingCategory || 'Daylight');
  const deviceHint = sanitizePromptField(setContext.deviceId || 'D01');
  const exifMake = sanitizePromptField(exifSummary.make || 'Unknown');
  const exifModel = sanitizePromptField(exifSummary.model || 'Unknown');
  const exifAperture = sanitizePromptField(exifSummary.aperture || 'Unknown');
  const exifShutter = sanitizePromptField(exifSummary.exposureTime || 'Unknown');
  const exifIso = sanitizePromptField(exifSummary.iso || 'Unknown');
  const exifFocal = sanitizePromptField(exifSummary.focalLength || 'Unknown');

  return [
    'Current Set Context & EXIF hints (override if visual content clearly differs):',
    `- Set Collection Bucket: ${bucketHint}`,
    `- Set Subject Category: ${subjectHint}`,
    `- Set Lighting Category: ${lightingHint}`,
    `- Device: ${deviceHint} (${exifMake} ${exifModel})`,
    `- EXIF: Aperture=${exifAperture}, Shutter=${exifShutter}, ISO=${exifIso}, Focal=${exifFocal}`
  ].join('\n');
}

export function buildServerPrompt(setContext = {}, exifSummary = {}) {
  return `${STATIC_SYSTEM_PROMPT}\n\n${buildContextPrompt(setContext, exifSummary)}`;
}

export function sanitizeServerAiAnalysis(raw, setContext = {}) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const flags = new Set(Array.isArray(input.complianceFlags) ? input.complianceFlags.map((f) => sanitizePromptField(f, 64)).filter(Boolean) : []);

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

  let clientSubject = '';
  if (input.clientSubject === 'Architecture' || input.clientSubject === 'Unresolved') {
    clientSubject = '';
    needsManualReview = true;
    flags.add('architecture_clarification_required');
  } else if (SUBJECT_CODES.includes(input.clientSubject)) {
    clientSubject = input.clientSubject;
  } else if (collectionBucket === 'Architecture') {
    clientSubject = '';
    needsManualReview = true;
    flags.add('architecture_clarification_required');
  } else if (collectionBucket === 'PeoplePlan') {
    clientSubject = identifiablePeopleCount >= 2 ? 'PeopleGroup' : 'People';
  } else {
    clientSubject = BUCKET_DEFAULT_SUBJECT[collectionBucket] || 'DailyObject';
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
  const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(1, Number(rawConf.toFixed(3)))) : 0.75;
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
  } else if (setContext?.collectionBucket && BUCKET_ALLOWED_SUBJECTS[setContext.collectionBucket]) {
    const allowed = BUCKET_ALLOWED_SUBJECTS[setContext.collectionBucket];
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
  const subjectFitReason = sanitizePromptField(input.subjectFitReason || defaultFitReason, 200);

  if (!fitsSetSubject) flags.add('off_subject_mismatch');
  if (isUnusableGarbage) flags.add('unusable_frame');

  const rationale = sanitizePromptField(input.rationale || 'AI classification complete. Verify tags in Split Review.', 400);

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
    rationale
  };
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: [
    'tf',
    'imageType',
    'bokehStrength',
    'bokehSource',
    'blurSeverity',
    'blurExtent',
    'collectionBucket',
    'clientSubject',
    'lightingCategory',
    'zoomUsedAtCapture',
    'hasIdentifiablePeople',
    'identifiablePeopleCount',
    'hasIdentifiablePets',
    'needsManualReview',
    'borderline',
    'confidence',
    'fitsSetSubject',
    'subjectFitReason',
    'sharpnessScore',
    'qualityScore',
    'isUnusableGarbage',
    'complianceFlags',
    'rationale'
  ],
  properties: {
    tf: { type: 'STRING', enum: ['T', 'F'] },
    imageType: { type: 'STRING', enum: IMAGE_TYPE_CODES },
    bokehStrength: { type: 'STRING', enum: ['None', ...BOKEH_STRENGTHS] },
    bokehSource: { type: 'STRING', enum: ['None', ...BOKEH_SOURCE_CODES] },
    blurSeverity: { type: 'STRING', enum: BLUR_SEVERITIES },
    blurExtent: { type: 'STRING', enum: BLUR_EXTENTS },
    collectionBucket: { type: 'STRING', enum: BUCKET_CODES },
    clientSubject: { type: 'STRING', enum: ['Unresolved', ...SUBJECT_CODES] },
    lightingCategory: { type: 'STRING', enum: LIGHTING_CODES },
    zoomUsedAtCapture: { type: 'BOOLEAN' },
    hasIdentifiablePeople: { type: 'BOOLEAN' },
    identifiablePeopleCount: { type: 'INTEGER' },
    hasIdentifiablePets: { type: 'BOOLEAN' },
    needsManualReview: { type: 'BOOLEAN' },
    borderline: { type: 'BOOLEAN' },
    confidence: { type: 'NUMBER' },
    fitsSetSubject: { type: 'BOOLEAN' },
    subjectFitReason: { type: 'STRING' },
    sharpnessScore: { type: 'INTEGER' },
    qualityScore: { type: 'INTEGER' },
    isUnusableGarbage: { type: 'BOOLEAN' },
    complianceFlags: { type: 'ARRAY', items: { type: 'STRING' } },
    rationale: { type: 'STRING' }
  }
};

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed. Use POST.' });
    return;
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    res.status(503).json({
      ok: false,
      configured: false,
      error: 'GEMINI_API_KEY is not configured in Vercel environment variables.'
    });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      res.status(400).json({ ok: false, error: 'Invalid JSON request body.' });
      return;
    }
  }
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, error: 'Request body must be a JSON object.' });
    return;
  }

  let imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const dataUrlPrefix = imageBase64.match(/^data:([^;]+);base64,/i);
  let mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : '';
  if (dataUrlPrefix) {
    if (!mimeType) mimeType = dataUrlPrefix[1];
    imageBase64 = imageBase64.slice(dataUrlPrefix[0].length);
  }
  if (!mimeType) mimeType = 'image/jpeg';

  if (!imageBase64 || imageBase64.length > 10 * 1024 * 1024 || !mimeType.startsWith('image/')) {
    res.status(400).json({ ok: false, error: 'Valid base64 imageBase64 and image/* mimeType are required.' });
    return;
  }

  const defaultModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const requestedModelRaw = typeof body.model === 'string' && /^[a-zA-Z0-9._-]+$/.test(body.model.trim())
    ? body.model.trim()
    : '';
  const requestedModel = requestedModelRaw === 'gemini-2.5-flash' ? '' : requestedModelRaw;
  const model = requestedModel || defaultModel;
  const setContext = body.setContext && typeof body.setContext === 'object' ? body.setContext : {};
  const exifSummary = body.exifSummary && typeof body.exifSummary === 'object' ? body.exifSummary : {};

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const contextText = buildContextPrompt(setContext, exifSummary);

  try {
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: STATIC_SYSTEM_PROMPT }]
        },
        contents: [
          {
            role: 'user',
            parts: [
              { text: contextText },
              {
                inlineData: {
                  mimeType,
                  data: imageBase64
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: RESPONSE_SCHEMA
        }
      })
    });

    const json = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const msg = json?.error?.message || `Gemini API returned HTTP ${upstream.status}.`;
      res.status(upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502).json({
        ok: false,
        configured: true,
        model,
        error: msg
      });
      return;
    }

    const candidateText = json?.candidates?.[0]?.content?.parts
      ?.map((p) => p?.text || '')
      .join('')
      .trim() || '';

    if (!candidateText) {
      res.status(502).json({
        ok: false,
        configured: true,
        model,
        error: 'Gemini API returned an empty response.'
      });
      return;
    }

    let parsedJson;
    try {
      const cleaned = candidateText.replace(/^```json\s*/i, '').replace(/\s*```$/, '').trim();
      parsedJson = JSON.parse(cleaned);
    } catch {
      res.status(502).json({
        ok: false,
        configured: true,
        model,
        error: 'Gemini response could not be parsed as JSON.'
      });
      return;
    }

    const analysis = sanitizeServerAiAnalysis(parsedJson, setContext);
    res.status(200).json({
      ok: true,
      configured: true,
      model,
      analyzedAt: new Date().toISOString(),
      analysis
    });
  } catch (err) {
    res.status(502).json({
      ok: false,
      configured: true,
      model,
      error: `Gemini upstream request failed: ${err?.message || 'network error'}`
    });
  }
}
