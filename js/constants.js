export const SUBJECT_CATEGORIES = [
  { code: 'People', label: 'People', desc: 'Individual people — faces and full bodies', consentRequired: true },
  { code: 'PeopleGroup', label: 'PeopleGroup', desc: 'Groups of people', consentRequired: true },
  { code: 'Animal', label: 'Animal', desc: 'Animals and pets', consentRequired: true },
  { code: 'Vehicle', label: 'Vehicle', desc: 'Vehicles and other moving objects', consentRequired: false },
  { code: 'DailyObject', label: 'DailyObject', desc: 'Food, products, and everyday objects', consentRequired: false },
  { code: 'Text', label: 'Text', desc: 'Objects containing text', consentRequired: false },
  { code: 'Plant', label: 'Plant', desc: 'Plants, flowers, and leaves', consentRequired: false },
  { code: 'DetailObject', label: 'DetailObject', desc: 'Transparent/reflective & fine-detail objects', consentRequired: false },
  { code: 'Distant', label: 'Distant', desc: 'Distant scenes', consentRequired: false }
];

export const SUBJECT_CODES = SUBJECT_CATEGORIES.map((s) => s.code);
export const SUBJECT_MAP = Object.fromEntries(SUBJECT_CATEGORIES.map((s) => [s.code, s]));
export const CONSENT_REQUIRED_SUBJECTS = new Set(['People', 'PeopleGroup', 'Animal']);

// Monthly 28,000-image Collection Buckets (3,500 planning Sets @ 8/Set)
export const COLLECTION_BUCKETS = [
  {
    code: 'FoodDaily',
    label: 'Food, products, and daily necessities',
    targetImages: 5600,
    planningSets: 700,
    defaultClientSubject: 'DailyObject',
    allowedSubjects: ['DailyObject'],
    guidance: 'Foods, drinks, packaged products, and household items. Maps to DailyObject.'
  },
  {
    code: 'Plants',
    label: 'Plants, flowers, and leaves',
    targetImages: 4000,
    planningSets: 500,
    defaultClientSubject: 'Plant',
    allowedSubjects: ['Plant'],
    guidance: 'Trees, potted plants, blooms, and foliage. Maps to Plant.'
  },
  {
    code: 'Vehicles',
    label: 'Vehicles and other moving objects',
    targetImages: 3200,
    planningSets: 400,
    defaultClientSubject: 'Vehicle',
    allowedSubjects: ['Vehicle'],
    guidance: 'Cars, bikes, buses, trains, scooters, and moving objects. Maps to Vehicle (link likeness consent if passengers/drivers are recognizable).'
  },
  {
    code: 'Architecture',
    label: 'Architecture',
    targetImages: 3200,
    planningSets: 400,
    defaultClientSubject: '',
    allowedSubjects: ['Distant', 'DetailObject', 'Text', 'DailyObject'],
    guidance: 'Never use Architecture as a folder code. Pick the actual client subject: Distant (skyline/exterior view), DetailObject (stone carving/glass facade/fine detail), Text (signage/lettering as primary subject), or hold unresolved images for clarification.'
  },
  {
    code: 'TextObjects',
    label: 'Objects containing text',
    targetImages: 3200,
    planningSets: 400,
    defaultClientSubject: 'Text',
    allowedSubjects: ['Text'],
    guidance: 'Books, signs, menus, labels, receipts, and printed displays. Maps to Text.'
  },
  {
    code: 'Animals',
    label: 'Animals and pets',
    targetImages: 2400,
    planningSets: 300,
    defaultClientSubject: 'Animal',
    allowedSubjects: ['Animal'],
    guidance: 'Pets (requires pet-owner consent) and wildlife/animals. Maps to Animal.'
  },
  {
    code: 'DistantViews',
    label: 'Distant views and landscapes',
    targetImages: 2400,
    planningSets: 300,
    defaultClientSubject: 'Distant',
    allowedSubjects: ['Distant'],
    guidance: 'Landscapes, cityscapes, horizons, and wide vistas. Maps to Distant.'
  },
  {
    code: 'DetailObjects',
    label: 'Transparent, reflective, and fine-detail objects',
    targetImages: 2400,
    planningSets: 300,
    defaultClientSubject: 'DetailObject',
    allowedSubjects: ['DetailObject'],
    guidance: 'Glassware, mirrors, water, metal, jewelry, intricate crafts. Maps to DetailObject.'
  },
  {
    code: 'PeoplePlan',
    label: 'People',
    targetImages: 1600,
    planningSets: 200,
    defaultClientSubject: 'People',
    allowedSubjects: ['People', 'PeopleGroup'],
    guidance: 'Individuals map to People; groups (2+) map to PeopleGroup. Link anonymous consent per identifiable person.'
  }
];

export const BUCKET_CODES = COLLECTION_BUCKETS.map((b) => b.code);
export const BUCKET_MAP = Object.fromEntries(COLLECTION_BUCKETS.map((b) => [b.code, b]));

export const SUBJECT_TO_DEFAULT_BUCKET = {
  DailyObject: 'FoodDaily',
  Plant: 'Plants',
  Vehicle: 'Vehicles',
  Text: 'TextObjects',
  Animal: 'Animals',
  Distant: 'DistantViews',
  DetailObject: 'DetailObjects',
  People: 'PeoplePlan',
  PeopleGroup: 'PeoplePlan'
};

export const ARCHITECTURE_SUBJECT_PROMPTS = [
  {
    code: 'Distant',
    title: 'Distant (Skyline / Wide Building Exterior)',
    hint: 'Choose when the shot frames an architectural skyline, street vista, or distant exterior facade.'
  },
  {
    code: 'DetailObject',
    title: 'DetailObject (Fine Stone Carving / Glass / Texture)',
    hint: 'Choose when photographing intricate facade carvings, reflective glass curtain walls, or structural textures.'
  },
  {
    code: 'Text',
    title: 'Text (Building Signage / Architectural Lettering)',
    hint: 'Choose when storefront lettering, plaques, or architectural typography are the primary visual subject.'
  },
  {
    code: 'DailyObject',
    title: 'DailyObject (Street Furniture / Everyday Fixtures)',
    hint: 'Choose only when an everyday architectural fixture or kiosk object is the clear primary subject.'
  }
];

export const LIGHTING_CATEGORIES = [
  { code: 'Daylight', label: 'Daylight', desc: 'Daylight / bright', minPct: 30, ruleType: 'min' },
  { code: 'Indoor', label: 'Indoor', desc: 'Indoor / artificial light', minPct: 25, ruleType: 'min' },
  { code: 'LowLight', label: 'LowLight', desc: 'Low light', minPct: 25, ruleType: 'min' },
  { code: 'Night', label: 'Night', desc: 'Nighttime / extremely low light', minPct: 15, ruleType: 'min' },
  { code: 'Mixed', label: 'Mixed', desc: 'Mixed / atypical lighting', minPct: 5, ruleType: 'approx' }
];

export const LIGHTING_CODES = LIGHTING_CATEGORIES.map((l) => l.code);
export const LIGHTING_MAP = Object.fromEntries(LIGHTING_CATEGORIES.map((l) => [l.code, l]));

export const IMAGE_TYPES = [
  { code: 'Sharp', label: 'Sharp', desc: 'Clear reference (prefer deep DoF)', isBlurTarget: false },
  { code: 'Bokeh', label: 'Bokeh', desc: 'Background bokeh (Weak/Strong)', isBlurTarget: true },
  { code: 'Macro', label: 'Macro', desc: 'Close-up macro subject', isBlurTarget: false },
  { code: 'Defocus', label: 'Defocus', desc: 'Defocus / out-of-focus blur', isBlurTarget: true },
  { code: 'SubjectMotion', label: 'SubjectMotion', desc: 'Subject-motion blur', isBlurTarget: true },
  { code: 'CameraMotion', label: 'CameraMotion', desc: 'Camera-motion / shake blur', isBlurTarget: true },
  { code: 'Combined', label: 'Combined', desc: 'Combined multi-source blur', isBlurTarget: true },
  { code: 'Environment', label: 'Environment', desc: 'Optical & environmental blur', isBlurTarget: true },
  { code: 'Zoom', label: 'Zoom', desc: 'Zoom blur / telephoto blur (T or F)', isBlurTarget: true }
];

export const IMAGE_TYPE_CODES = IMAGE_TYPES.map((t) => t.code);
export const IMAGE_TYPE_MAP = Object.fromEntries(IMAGE_TYPES.map((t) => [t.code, t]));

export const BOKEH_STRENGTHS = ['Weak', 'Strong'];
export const BOKEH_SOURCES = [
  { code: 'Optical', label: 'Optical (natural shallow DoF)' },
  { code: 'Software', label: 'Software (Portrait Mode)' }
];
export const BOKEH_SOURCE_CODES = BOKEH_SOURCES.map((s) => s.code);

export const BLUR_SEVERITIES = ['Not Applicable', 'Mild', 'Moderate', 'Severe'];
export const BLUR_EXTENTS = ['Not Applicable', 'Local', 'Global'];

export const QA_STATUSES = [
  'Awaiting QA',
  'Internally Approved',
  'Needs Reshoot',
  'Hold - Review'
];

// Keep legacy compatibility list for v1 records/exports
export const QC_STATUSES = [
  'Pending',
  'Pass',
  'Double-Reviewed',
  'Needs Re-shoot',
  ...QA_STATUSES
];

export const SECOND_REVIEW_DECISIONS = [
  'Pending',
  'Agree - Approve',
  'Agree - Reshoot',
  'Disagree - Escalate'
];

export const CLIENT_STATUSES = [
  'Not Delivered',
  'Delivered - Pending',
  'Accepted',
  'Rejected'
];

export const BLUR_DISTRIBUTION_CATEGORIES = [
  { code: 'Bokeh', label: 'Background bokeh', basePct: 18 },
  { code: 'Defocus', label: 'Defocus blur', basePct: 18 },
  { code: 'SubjectMotion', label: 'Subject-motion blur', basePct: 13.5 },
  { code: 'CameraMotion', label: 'Camera-motion blur', basePct: 13.5 },
  { code: 'Combined', label: 'Combined blur', basePct: 13.5 },
  { code: 'Environment', label: 'Optical & environmental blur', basePct: 13.5 },
  { code: 'Zoom', label: 'Zoom blur', basePct: 10 }
];

export const BLUR_BASE_TARGETS = Object.fromEntries(
  BLUR_DISTRIBUTION_CATEGORIES.map((c) => [c.code, c.basePct])
);

export const PROJECT_TOTAL_TARGET = 28000;
export const PLANNING_SETS_BASELINE = 3500;
export const SUBJECT_CAP_PCT = 25;
export const MIN_SET_IMAGES = 5;
export const TARGET_SET_IMAGES = 8;
export const QC_TARGET_ACCEPTANCE_PCT = 98;
export const DISTINCT_SUBJECT_MIN_GUIDANCE = 5;

export const ENCRYPTION_METHODS = [
  'ZipCrypto (In-App)',
  'AES-256 (Desktop 7-Zip / WinZip Staging)'
];

export const CAMPAIGN_DEFAULTS = {
  campaignName: 'ACES 1-Month Smartphone Blur Collection',
  plannedDays: 30,
  startDate: '2026-12-08',
  endDate: '2027-01-06',
  totalTarget: PROJECT_TOTAL_TARGET,
  planningSetsBaseline: PLANNING_SETS_BASELINE,
  blurDenominatorMode: 'blur_only', // 'blur_only' | 'all_approved'
  lightingDenominatorMode: 'all_approved', // 'all_approved' | 'per_bucket_advisory'
  peopleIndividualSubtarget: null,
  peopleGroupSubtarget: null,
  lastMergedBatch: null,
  lastMergedAt: null
};

export const GOVERNANCE_DEFAULTS = {
  excelTemplateName: 'Delivery_Manifest_v1.xlsx (2-Sheet Client Template)',
  encryptionMethod: '',
  transferChannel: '',
  confirmed: false
};

export const DEFAULT_DEVICES = [
  { deviceId: 'D01', manufacturer: 'Apple', model: 'iPhone 15 Pro', active: true }
];

export const IMAGES_SHEET_HEADERS = [
  'Set ID',
  'Relative File Path',
  'File Name',
  'True/False',
  'Image Type',
  'Bokeh Strength',
  'Bokeh Source',
  'Subject Category',
  'Lighting Category',
  'Device ID',
  'Device Model',
  'Aperture',
  'Exposure Time',
  'ISO',
  'Focal Length',
  'Capture Time',
  'EXIF Status',
  'Borderline Review',
  'QC Status',
  'QC Notes'
];

export const DEVICE_REGISTER_HEADERS = [
  'Device ID',
  'Manufacturer',
  'Model'
];

export const CONSENT_CLAUSES = [
  {
    id: 'likeness',
    label: 'Likeness / Pet-Owner Rights (Research & Commercial)',
    text: 'I confirm I am the photographed subject (or legal owner/guardian of the photographed pet/minor) and grant permission for the collected photographs to be used for smartphone imaging research, algorithm training/evaluation, and commercial dataset licensing.'
  },
  {
    id: 'privacy',
    label: 'Personal Data Processing (Minimized Collection)',
    text: 'I acknowledge that personal identifiers collected in this consent record are kept strictly minimal and processed solely to document lawful dataset consent.'
  },
  {
    id: 'thirdParty',
    label: 'Third-Party Provision',
    text: 'I consent to the provision of the dataset images and associated consent confirmation status to the commissioning research/client organization.'
  },
  {
    id: 'crossBorder',
    label: 'Cross-Border Transfer',
    text: 'I acknowledge and consent that the dataset images and associated metadata may be transferred across national borders for research and commercial product development.'
  }
];

export const SHOOTING_GUIDE_RECIPES = [
  {
    code: 'Sharp',
    tf: 'T',
    title: 'Clear Reference (Sharp)',
    steps: [
      'Use your native stock Camera app (Most Compatible .JPG enabled).',
      'Stand steady or brace elbows; tap to focus cleanly on the main subject.',
      'Prefer deep depth of field (standard 1x lens, adequate distance) so both subject and context are crisp.',
      'Take 1-2 clear references per Set before shooting blurred variations.'
    ]
  },
  {
    code: 'Bokeh',
    tf: 'T or F',
    title: 'Background Bokeh (Weak / Strong)',
    steps: [
      'Keep the foreground subject tack-sharp while softly blurring the distant background.',
      'Optical Bokeh: move close to subject (1x/2x/3x lens) with far background separation.',
      'Software Bokeh: use native Portrait Mode (verify natural subject edge cutout; tag Weak or Strong).',
      'If background bokeh coexists with subject motion/softness, flag it for review.'
    ]
  },
  {
    code: 'Defocus',
    tf: 'F',
    title: 'Defocus Blur',
    steps: [
      'Tap focus deliberately onto a closer or farther plane (or use manual AF lock) so the primary subject is genuinely out of focus.',
      'Capture Mild, Moderate, and Severe defocus variations across the Set.',
      'Never apply digital filters or post-capture blur.'
    ]
  },
  {
    code: 'SubjectMotion',
    tf: 'F',
    title: 'Subject-Motion Blur',
    steps: [
      'Hold the phone steady (brace against a rail/table) while a vehicle, pet, person, or foliage moves across the frame.',
      'Best captured in Indoor, LowLight, or shaded conditions where shutter speed drops naturally.',
      'Ensure background static edges remain noticeably sharper than the moving subject.'
    ]
  },
  {
    code: 'CameraMotion',
    tf: 'F',
    title: 'Camera-Motion / Handshake Blur',
    steps: [
      'Shoot handheld on a static scene while gently panning, walking, or pulsing the wrist at press time.',
      'Keep directional streaks genuine; avoid extreme unrecognizable smears unless capturing Severe tier.'
    ]
  },
  {
    code: 'Combined',
    tf: 'F',
    title: 'Combined Multi-Source Blur',
    steps: [
      'Capture natural scenes combining two blur causes (e.g., camera shake + subject motion, or defocus + motion).',
      'Note both blur sources in QC Notes; Combined shots auto-queue for second-reviewer verification.'
    ]
  },
  {
    code: 'Environment',
    tf: 'F',
    title: 'Optical & Environmental Blur',
    steps: [
      'Shoot through real rain droplets on glass, mist/steam, dirty/frosted glass, lens flare/haze, or heat shimmer.',
      'Do not smear grease permanently on phone glass; shoot through physical environmental barriers where possible.'
    ]
  },
  {
    code: 'Zoom',
    tf: 'T or F',
    title: 'Zoom Capture (T/Sharp vs F/Zoom)',
    steps: [
      'Use native optical/digital zoom (3x-10x) on distant architecture, signs, or subjects.',
      'Tag T/Sharp if the zoomed image remains crisp and usable; tag F/Zoom ONLY when zoom magnification causes genuine zoom/telephoto blur or softness.',
      'Always mark "Zoom used at capture" independently of T/F.'
    ]
  },
  {
    code: 'Macro',
    tf: 'T or F',
    title: 'Macro Close-Up',
    steps: [
      'Move close to fine detail, flowers, text, or droplets using native Macro mode or 1x minimum focus distance.',
      'Check focus plane carefully; clear crisp macro shots stay T/Macro.'
    ]
  }
];
