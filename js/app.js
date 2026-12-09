import {
  ARCHITECTURE_SUBJECT_PROMPTS,
  BLUR_EXTENTS,
  BLUR_SEVERITIES,
  BOKEH_SOURCES,
  BOKEH_STRENGTHS,
  BUCKET_MAP,
  COLLECTION_BUCKETS,
  CONSENT_CLAUSES,
  ENCRYPTION_METHODS,
  IMAGE_TYPES,
  LIGHTING_CATEGORIES,
  PROJECT_TOTAL_TARGET,
  QA_STATUSES,
  SECOND_REVIEW_DECISIONS,
  SUBJECT_CATEGORIES,
  TARGET_SET_IMAGES
} from './constants.js';
import {
  ADMIN_EMAIL,
  checkAdminSession,
  classifyWorkspaceEmail,
  deriveDisplayNameFromEmail,
  loginAdmin,
  loginWorkspace,
  logoutAdmin,
  WORKSPACE_DOMAIN
} from './admin-auth-client.js';
import {
  buildCuratedRecords,
  imageNeedsCurationAi,
  planBatchCuration
} from './batch-curator.js';
import {
  COLLECTOR_WORKFLOW_STEPS,
  computeCollectorWorkflowState
} from './collector-workflow.js';
import { SignaturePadController, renderConsentRecordPng } from './consent-pad.js';
import {
  buildAssignmentFile,
  buildReturnPackage,
  mergeClientDecisions,
  mergeCoordinatorReturn,
  parseAssignmentFile,
  reserveSetIdRange,
  resolveConflictRecord
} from './coordinator.js';
import { generateUid, sha256Hex } from './crypto-utils.js';
import * as db from './db.js';
import { parseImageBinary, verifyHeicToJpgConversion } from './exif-parser.js';
import {
  buildDeliveryPackageZip,
  buildGovernedDeliveryPackage,
  buildInternalProgressReport,
  buildJsonBackup,
  buildManifestRows,
  buildVerifiedBatchBackupZip,
  parseAndVerifyBatchBackupZip,
  parseJsonBackup,
  verifyDesktopEncryptedArchive
} from './exporter.js';
import {
  analyzeImageWithGemini,
  applyAiResultToImageRecord,
  createAiPreviewBase64
} from './gemini-client.js';
import {
  allocateNextSetId,
  computeSetFolderName,
  computeSetImageNames,
  evaluateImageConsent,
  getSecondReviewState,
  isImageRejectedOrHeld,
  isImageSuperseded,
  isValidClientSubject,
  reopenReviewOnEdit,
  requiresSecondReview,
  validateSet
} from './naming.js';
import {
  finishAiProgress,
  finishGlobalLoading,
  isAiRunning,
  isImageAiLoading,
  patchImageAiOverlays,
  renderAiLoadingCardHtml,
  renderGlobalActivityBars,
  setButtonLoading,
  startAiProgress,
  startGlobalLoading,
  updateAiProgress,
  updateGlobalLoading
} from './loading-ui.js';
import { computeQuotaMetrics } from './quotas.js';
import {
  buildImportTagDefaults,
  buildSubmissionDeviceLedger,
  computeAdminSetQaSummary,
  computeCollectorSessionStage,
  getEffectiveRole,
  getTabsForRole,
  inspectSessionForClose,
  isAdminUser,
  isEmployeeUser,
  isWorkspaceAuthenticated,
  normalizeTabForRole,
  OPTIONAL_CAPTURE_EFFECTS,
  planBatchSetApproval,
  REQUIRED_BLUR_EFFECTS
} from './role-workflow.js';
import { buildShootingGuideHtml } from './shooting-guide.js';
import {
  buildOriginalStoragePath,
  DEFAULT_STORAGE_BLOCK_PCT,
  DEFAULT_STORAGE_WARN_PCT,
  DEFAULT_SUPABASE_STORAGE_LIMIT_MB,
  deleteImagesFromSupabase,
  downloadConsentPngFromSupabaseStorage,
  downloadOriginalFromSupabaseStorage,
  evaluateSupabaseStorageQuota,
  fetchPublicVercelConfig,
  fetchSupabaseStorageUsage,
  pullWorkspaceFromSupabase,
  pushWorkspaceToSupabase,
  resolveImageStoragePath,
  resolveThumbStoragePath,
  testSupabaseConnection
} from './supabase-client.js';
import {
  computeSimilarityScore,
  computeThumbnailFingerprint,
  createUiThumbnail,
  esc,
  formatBytes,
  formatShortDate,
  showToast,
  triggerDownload
} from './ui-helpers.js';
import { buildDeliveryManifestXlsx } from './xlsx-writer.js';

const state = {
  tab: 'capture', // Collector/Employee: 'capture' | 'sets' | 'guide' ; Admin: 'dashboard' | 'sets' | 'quotas' | 'devices-export'
  exportSubTab: 'delivery', // 'delivery' | 'devices' | 'supabase' | 'coordinator'
  adminDashSubTab: 'review', // 'review' | 'gallery' | 'sessions'
  activeSetId: null,
  lastWorkspaceSetId: null,
  setSearch: '',
  setFilter: 'all',
  collectorSetFilter: 'all',
  photoFilter: 'all',
  qaQueueFilter: 'awaiting',
  adminGallerySetFilter: 'all',
  adminSubmissionEmployeeFilter: 'all',
  adminSubmissionDeviceFilter: 'all',
  adminPreviewAsCollector: false,
  loginMode: 'workspace', // 'workspace' | 'admin'
  workspaceDomain: WORKSPACE_DOMAIN,
  workspacePasswordRequired: false,
  collectorUploadSlotType: 'auto',
  newSetDraft: {
    collectionBucket: 'FoodDaily',
    subjectCategory: 'DailyObject',
    lightingCategory: 'Daylight',
    deviceId: 'D01',
    notes: ''
  },
  meta: null,
  devices: [],
  allocations: [],
  sets: [],
  images: [],
  consents: [],
  deliveryRevisions: [],
  conflicts: [],
  thumbnails: new Map(),
  selectedExportSetIds: new Set(),
  selectedQaSetIds: new Set(),
  selectedPhotoIds: new Set(),
  exportSelectInitialized: false,
  serverStorageLimitMb: DEFAULT_SUPABASE_STORAGE_LIMIT_MB,
  serverStorageWarnPct: DEFAULT_STORAGE_WARN_PCT,
  serverStorageBlockPct: DEFAULT_STORAGE_BLOCK_PCT,
  supabaseStorage: evaluateSupabaseStorageQuota({ configured: false }),
  storageCheckInFlight: false,
  storageServerFull: false,
  supabaseTestResult: null,
  adminAuth: {
    authenticated: false,
    role: 'collector',
    email: null,
    displayName: null,
    mode: null
  },
  cloudThumbLoading: new Set(),
  cloudThumbFailed: new Set(),
  submittingSetId: null,
  lightboxZoom: 1,
  lightboxObjectUrls: [],
  geminiServerEnabled: false,
  geminiModel: 'gemini-3.5-flash-lite',
  aiBusy: false,
  aiCancelRequested: false,
  aiProgressText: '',
  uploadingSession: false,
  renderSeq: 0,
  reviewPane: {
    expanded: true,
    leftId: null,
    rightId: null,
    zoom: 1,
    objectUrls: []
  },
  activeSigPad: null
};

const appHeader = document.getElementById('app-header');
const headerLogo = document.getElementById('header-aces-logo');
const roleBadge = document.getElementById('role-badge');
const brandSub = document.getElementById('brand-sub');
const viewRoot = document.getElementById('view-root');
const storageQuotaBanner = document.getElementById('storage-quota-banner');
const preflightBanner = document.getElementById('preflight-banner');
const modalBackdrop = document.getElementById('modal-backdrop');
const modalPanel = document.getElementById('modal-panel');
const headerSessionBtn = document.getElementById('btn-header-session');
const openGuideBtn = document.getElementById('btn-open-guide');
const adminPreviewToggleBtn = document.getElementById('btn-admin-preview-toggle');
const openSettingsBtn = document.getElementById('btn-open-settings');
const adminAuthBtn = document.getElementById('btn-admin-auth');
const adminPreviewBanner = document.getElementById('admin-preview-banner');
const bottomNav = document.getElementById('bottom-nav');
const bottomNavInner = document.getElementById('bottom-nav-inner');

function getRole() {
  return getEffectiveRole(state.adminAuth, state.adminPreviewAsCollector);
}

function getDeviceDisplayLabel(deviceId) {
  const dev = state.devices.find((d) => d.deviceId === deviceId);
  if (!dev) return deviceId || 'Unknown Device';
  const modelText = `${dev.manufacturer || ''} ${dev.model || ''}`.trim();
  return modelText ? `${dev.deviceId} — ${modelText}` : dev.deviceId;
}

function getCaptureClientLabel() {
  if (typeof navigator === 'undefined') return 'Web Browser';
  const ua = String(navigator.userAgent || '');
  if (/iPhone/i.test(ua)) return 'iPhone (iOS)';
  if (/iPad/i.test(ua)) return 'iPad (iPadOS)';
  if (/Android/i.test(ua)) return 'Android Device';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac Desktop';
  if (/Windows/i.test(ua)) return 'Windows Desktop';
  if (/Linux/i.test(ua)) return 'Linux Browser';
  return 'Web Browser';
}

function getSignedInIdentity() {
  const auth = state.adminAuth || {};
  const email = auth.email || state.meta?.activeCollectorEmail || null;
  const name =
    auth.displayName ||
    state.meta?.activeCollectorId ||
    (email ? deriveDisplayNameFromEmail(email) : 'Collector-1');
  return { email, name };
}

const TAB_ICONS = {
  capture: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
  sets: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  guide: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/></svg>',
  dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
  quotas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  'devices-export': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>'
};

function renderAppChrome() {
  const authed = isWorkspaceAuthenticated(state.adminAuth);
  if (appHeader) appHeader.hidden = !authed;
  if (bottomNav) bottomNav.hidden = !authed;

  if (!authed) {
    if (adminPreviewBanner) adminPreviewBanner.hidden = true;
    if (preflightBanner) preflightBanner.hidden = true;
    return;
  }

  const role = getRole();
  const isAdmin = role === 'admin';
  const adminAccount = isAdminUser(state.adminAuth);
  const employeeAccount = isEmployeeUser(state.adminAuth);
  const normalizedTab = normalizeTabForRole(state.tab, role);
  if (normalizedTab !== state.tab) {
    state.tab = normalizedTab;
  }

  appHeader?.classList.toggle('is-admin', isAdmin);
  headerLogo?.setAttribute('theme', isAdmin ? 'dark' : 'light');

  if (roleBadge) {
    if (isAdmin) {
      roleBadge.textContent = 'Admin Console';
      roleBadge.className = 'badge badge-pass';
    } else if (adminAccount && state.adminPreviewAsCollector) {
      roleBadge.textContent = 'Employee View';
      roleBadge.className = 'badge badge-warn';
    } else {
      roleBadge.textContent = 'Employee';
      roleBadge.className = 'badge badge-info';
    }
  }
  if (brandSub) {
    if (state.adminAuth?.email) {
      brandSub.textContent = state.adminAuth.email;
    } else {
      const colId = state.meta?.activeCollectorId;
      brandSub.textContent = colId ? `ACES • ${colId}` : 'ACES Intelligence';
    }
  }

  if (openGuideBtn) openGuideBtn.hidden = isAdmin;
  if (adminPreviewToggleBtn) {
    adminPreviewToggleBtn.hidden = !isAdmin;
    adminPreviewToggleBtn.textContent = 'Employee View';
  }
  if (openSettingsBtn) {
    openSettingsBtn.textContent = isAdmin ? 'Settings' : 'Profile';
  }

  if (adminAuthBtn) {
    if (adminAccount) {
      adminAuthBtn.textContent = 'Admin ✓';
      adminAuthBtn.className = 'btn btn-pass btn-sm';
      adminAuthBtn.title = `Signed in as ${state.adminAuth.email || 'Admin'}`;
    } else if (employeeAccount) {
      adminAuthBtn.textContent = 'Account';
      adminAuthBtn.className = 'btn btn-secondary btn-sm';
      adminAuthBtn.title = `Signed in as ${state.adminAuth.email}`;
    } else {
      adminAuthBtn.textContent = 'Sign In';
      adminAuthBtn.className = 'btn btn-ghost btn-sm';
      adminAuthBtn.title = 'Sign in with your ACES workspace email';
    }
  }

  if (adminPreviewBanner) {
    adminPreviewBanner.hidden = !(adminAccount && state.adminPreviewAsCollector);
  }

  updateSessionHeaderAndTimers();

  if (bottomNav && bottomNavInner) {
    bottomNav.classList.toggle('is-admin', isAdmin);
    const tabs = getTabsForRole(role);
    bottomNavInner.className = `bottom-nav-inner ${isAdmin ? 'bottom-nav-cols-4' : 'bottom-nav-cols-3'}`;
    bottomNavInner.innerHTML = tabs
      .map((t) => `
        <button class="nav-item ${state.tab === t.id ? 'active' : ''}" type="button" data-tab="${esc(t.id)}">
          ${TAB_ICONS[t.id] || ''}
          <span>${esc(t.label)}</span>
        </button>
      `)
      .join('');
    bottomNavInner.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
    });
  }
}

function updateAdminHeaderUi() {
  renderAppChrome();
}

function formatSessionElapsed(startedAtIso) {
  if (!startedAtIso) return '00:00';
  const startMs = new Date(startedAtIso).getTime();
  if (Number.isNaN(startMs)) return '00:00';
  const totalSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function updateSessionHeaderAndTimers() {
  const active = state.meta?.activeSession || null;
  const elapsed = active ? formatSessionElapsed(active.startedAt) : '';
  if (headerSessionBtn) {
    if (active) {
      headerSessionBtn.hidden = false;
      headerSessionBtn.textContent = `Session · ${elapsed}`;
      headerSessionBtn.className = 'btn btn-pass btn-sm mono';
      headerSessionBtn.title = 'View or end active collection session';
    } else {
      headerSessionBtn.hidden = true;
    }
  }
  document.querySelectorAll('.session-timer-text').forEach((el) => {
    el.textContent = elapsed || '00:00';
  });
}

function getImagesBySetMap() {
  const map = new Map();
  for (const img of state.images) {
    if (!map.has(img.setId)) map.set(img.setId, []);
    map.get(img.setId).push(img);
  }
  return map;
}

function getConsentsBySetMap() {
  const map = new Map();
  for (const c of state.consents) {
    const ids = new Set(Array.isArray(c.setIds) ? c.setIds : []);
    if (c.setId) ids.add(c.setId);
    for (const sid of ids) {
      if (!map.has(sid)) map.set(sid, []);
      map.get(sid).push(c);
    }
  }
  return map;
}

async function refreshData() {
  const [meta, devices, allocations, sets, images, consents, deliveryRevisions, conflicts, thumbs] = await Promise.all([
    db.getMeta(),
    db.getAllDevices(),
    db.getAllAllocations(),
    db.getAllSets(),
    db.getAllImages(),
    db.getAllConsents(),
    db.getAllDeliveryRevisions(),
    db.getAllConflicts(),
    db.getAllThumbnailsMap()
  ]);

  state.meta = meta;
  state.devices = devices;
  state.allocations = allocations;
  state.sets = sets;
  state.images = images;
  state.consents = consents;
  state.deliveryRevisions = deliveryRevisions;
  state.conflicts = conflicts;
  state.thumbnails = thumbs;

  if (!devices.some((d) => d.deviceId === state.newSetDraft.deviceId) && devices.length > 0) {
    state.newSetDraft.deviceId = devices[0].deviceId;
  }

  const validSetIds = new Set(sets.map((s) => s.setId));
  for (const id of Array.from(state.selectedExportSetIds)) {
    if (!validSetIds.has(id)) state.selectedExportSetIds.delete(id);
  }
  if (!state.exportSelectInitialized && sets.length > 0) {
    for (const s of sets) {
      if (!s.isDraft) state.selectedExportSetIds.add(s.setId);
    }
    state.exportSelectInitialized = true;
  }
  updateSessionHeaderAndTimers();
}

function updatePreflightBanner() {
  if (!preflightBanner) return;
  const authed = isWorkspaceAuthenticated(state.adminAuth);
  preflightBanner.hidden = !authed || getRole() === 'admin' || Boolean(state.meta?.preflightDismissed);
}

function getSupabaseStoragePolicy() {
  const cfg = state.meta?.supabaseConfig || {};
  const rawLimit = Number(cfg.storageLimitMb);
  const serverLimit = Number(state.serverStorageLimitMb);
  const storageLimitMb = Number.isFinite(rawLimit) && rawLimit > 0
    ? rawLimit
    : (Number.isFinite(serverLimit) && serverLimit > 0 ? serverLimit : DEFAULT_SUPABASE_STORAGE_LIMIT_MB);
  const warnPct = Number(state.serverStorageWarnPct) || DEFAULT_STORAGE_WARN_PCT;
  const blockPct = Number(state.serverStorageBlockPct) || DEFAULT_STORAGE_BLOCK_PCT;
  return {
    storageLimitMb,
    limitBytes: Math.max(1024, Math.round(storageLimitMb * 1024 * 1024)),
    warnPct,
    blockPct
  };
}

function computeLocalPendingUploadBytes(excludeImageIds = null) {
  let sum = 0;
  for (const im of state.images || []) {
    if (!im || isImageSuperseded(im) || im.isTestFixture) continue;
    if (im.storagePath) continue;
    if (excludeImageIds && excludeImageIds.has(im.id)) continue;
    sum += Math.max(0, Number(im.byteLength) || 0);
  }
  return sum;
}

function getEffectiveStorageQuota({ incomingBytes = 0, excludePendingIds = null } = {}) {
  const cfg = state.meta?.supabaseConfig || {};
  const configured = Boolean(cfg.url && cfg.anonKey);
  const policy = getSupabaseStoragePolicy();
  const cloudUsedBytes = Math.max(0, Number(state.supabaseStorage?.usedBytes) || 0);
  const pendingLocalBytes = configured ? computeLocalPendingUploadBytes(excludePendingIds) : 0;
  return evaluateSupabaseStorageQuota({
    usedBytes: cloudUsedBytes,
    limitBytes: policy.limitBytes,
    incomingBytes,
    pendingLocalBytes,
    warnPct: policy.warnPct,
    blockPct: policy.blockPct,
    serverReportedFull: Boolean(state.storageServerFull),
    configured,
    objectCount: Number(state.supabaseStorage?.objectCount) || 0,
    source: configured ? (state.supabaseStorage?.source || 'metadata-estimate') : 'unconfigured',
    checkedAt: state.supabaseStorage?.checkedAt || null,
    error: state.supabaseStorage?.error || null
  });
}

function updateStorageQuotaBanner() {
  if (!storageQuotaBanner) return;
  if (!isWorkspaceAuthenticated(state.adminAuth)) {
    storageQuotaBanner.hidden = true;
    storageQuotaBanner.innerHTML = '';
    return;
  }

  const q = getEffectiveStorageQuota();
  if (!q.configured || (q.status !== 'warning' && q.status !== 'blocked')) {
    storageQuotaBanner.hidden = true;
    storageQuotaBanner.innerHTML = '';
    return;
  }

  const isAdmin = getRole() === 'admin';
  const pctWidth = Math.min(100, q.usedPct);
  const statusTitle = q.isFull
    ? 'Supabase Storage Full — Image Uploads Stopped'
    : `Warning: Supabase Storage Nearly Full (${q.usedPct}%)`;

  storageQuotaBanner.className = `storage-quota-banner ${q.isFull ? 'is-blocked' : 'is-warn'}`;
  storageQuotaBanner.hidden = false;
  storageQuotaBanner.innerHTML = `
    <div class="storage-banner-main">
      <div class="storage-banner-title">${esc(statusTitle)}</div>
      <p class="storage-banner-body">
        ${esc(q.reason)}
        <br>
        <strong>${esc(formatBytes(q.effectiveUsedBytes))}</strong> / <strong>${esc(formatBytes(q.limitBytes))}</strong> (${q.usedPct}%)${q.pendingLocalBytes > 0 ? ` • includes ${esc(formatBytes(q.pendingLocalBytes))} pending local photo(s)` : ''}.
        ${!isAdmin && q.isFull ? ' Please contact an Admin to free space or expand storage before taking/uploading more photos.' : ''}
      </p>
      <div class="storage-meter-track" aria-hidden="true">
        <div class="storage-meter-fill ${q.isFull ? 'is-blocked' : 'is-warn'}" style="width:${pctWidth}%;"></div>
      </div>
    </div>
    ${isAdmin ? `
      <div class="row-gap">
        <button id="btn-storage-banner-refresh" class="btn btn-secondary btn-sm" type="button" ${state.storageCheckInFlight ? 'disabled' : ''}>${state.storageCheckInFlight ? 'Checking…' : 'Check Usage'}</button>
        <button id="btn-storage-banner-manage" class="btn ${q.isFull ? 'btn-danger' : 'btn-primary'} btn-sm" type="button">Manage Storage</button>
      </div>
    ` : ''}
  `;

  if (isAdmin) {
    document.getElementById('btn-storage-banner-refresh')?.addEventListener('click', async () => {
      await refreshSupabaseStorageStatus({ force: true, silent: false });
    });
    document.getElementById('btn-storage-banner-manage')?.addEventListener('click', () => {
      state.exportSubTab = 'supabase';
      setActiveTab('devices-export');
    });
  }
}

function markSupabaseStorageFull(reason = '') {
  state.storageServerFull = true;
  if (state.supabaseStorage) {
    state.supabaseStorage = {
      ...state.supabaseStorage,
      serverReportedFull: true,
      error: reason || state.supabaseStorage.error || null
    };
  }
  updateStorageQuotaBanner();
  if (modalBackdrop?.classList.contains('hidden') && !document.activeElement?.closest('#form-supabase-cfg')) {
    render();
  }
}

async function refreshSupabaseStorageStatus({ force = false, silent = true } = {}) {
  const cfg = state.meta?.supabaseConfig || {};
  const policy = getSupabaseStoragePolicy();

  if (!cfg.url || !cfg.anonKey) {
    state.storageServerFull = false;
    state.supabaseStorage = evaluateSupabaseStorageQuota({
      configured: false,
      limitBytes: policy.limitBytes,
      warnPct: policy.warnPct,
      blockPct: policy.blockPct,
      source: 'unconfigured'
    });
    updateStorageQuotaBanner();
    return state.supabaseStorage;
  }

  if (
    !force &&
    state.supabaseStorage?.checkedAt &&
    Date.now() - Date.parse(state.supabaseStorage.checkedAt) < 30000
  ) {
    return getEffectiveStorageQuota();
  }

  if (state.storageCheckInFlight) return getEffectiveStorageQuota();
  state.storageCheckInFlight = true;
  const prevEffectiveStatus = getEffectiveStorageQuota().status;

  try {
    const cloudStatus = await fetchSupabaseStorageUsage({
      url: cfg.url,
      anonKey: cfg.anonKey,
      limitMb: policy.storageLimitMb,
      warnPct: policy.warnPct,
      blockPct: policy.blockPct,
      fallbackLocalImages: state.images,
      pendingLocalBytes: 0
    });

    if (
      (cloudStatus.source === 'rpc' || cloudStatus.source === 'storage-list') &&
      cloudStatus.usedBytes < cloudStatus.blockLimitBytes
    ) {
      state.storageServerFull = false;
    }

    state.supabaseStorage = cloudStatus;
    const effective = getEffectiveStorageQuota();
    updateStorageQuotaBanner();

    if (
      !document.activeElement?.closest('#form-supabase-cfg') &&
      modalBackdrop?.classList.contains('hidden') &&
      effective.status !== prevEffectiveStatus
    ) {
      render();
    }
    return effective;
  } finally {
    state.storageCheckInFlight = false;
  }
}

function setActiveTab(tab) {
  const role = getRole();
  const nextTab = normalizeTabForRole(tab, role);
  state.tab = nextTab;
  if (nextTab !== 'sets') state.activeSetId = null;
  render();
}

function clearLightboxObjectUrls() {
  for (const u of (state.lightboxObjectUrls || [])) URL.revokeObjectURL(u);
  state.lightboxObjectUrls = [];
}

function clearReviewObjectUrls() {
  for (const u of state.reviewPane.objectUrls) URL.revokeObjectURL(u);
  state.reviewPane.objectUrls = [];
}

function closeModal() {
  if (state.activeSigPad) {
    state.activeSigPad.destroy();
    state.activeSigPad = null;
  }
  clearLightboxObjectUrls();
  modalBackdrop.classList.add('hidden');
  modalPanel.className = 'modal-panel';
  modalPanel.innerHTML = '';
}

function openModal(html) {
  modalPanel.className = 'modal-panel';
  modalPanel.innerHTML = html;
  modalBackdrop.classList.remove('hidden');
}

function renderWorkspaceLoginPage() {
  const domain = state.workspaceDomain || WORKSPACE_DOMAIN;
  const isAdminMode = state.loginMode === 'admin';
  const defaultEmail = isAdminMode ? ADMIN_EMAIL : '';

  viewRoot.innerHTML = `
    <div class="login-page-shell">
      <section class="login-card" aria-label="ACES Workspace Sign-In">
        <div class="login-header">
          <aces-logo size="54" animate="none" wordmark="hide" label="ACES Intelligence"></aces-logo>
          <h1 class="login-title">ACES Workspace Sign-In</h1>
          <p class="login-subtitle">
            Sign in with your <span class="mono">@${esc(domain)}</span> workspace email.<br>
            Admins open the QA Dashboard automatically; employees enter the Capture workspace.
          </p>
        </div>

        <div class="login-mode-tabs" role="tablist" aria-label="Sign-in mode">
          <button
            id="btn-login-mode-workspace"
            class="login-mode-btn ${!isAdminMode ? 'active' : ''}"
            type="button"
            role="tab"
            aria-selected="${!isAdminMode ? 'true' : 'false'}"
          >
            Workspace Login
          </button>
          <button
            id="btn-login-mode-admin"
            class="login-mode-btn ${isAdminMode ? 'active' : ''}"
            type="button"
            role="tab"
            aria-selected="${isAdminMode ? 'true' : 'false'}"
          >
            Admin Sign-In
          </button>
        </div>

        <div id="login-error-box" class="login-error-box" hidden role="alert"></div>

        <form id="form-workspace-login" class="stack-md" novalidate>
          <div>
            <label class="field-label" for="login-email">Workspace Email</label>
            <input
              id="login-email"
              class="input"
              type="email"
              autocomplete="email"
              required
              placeholder="name@${esc(domain)}"
              value="${esc(defaultEmail)}"
            >
          </div>

          <div id="login-role-pill" class="login-role-pill">
            <span>Enter your <span class="mono">@${esc(domain)}</span> email to continue</span>
            <span class="badge badge-info">Auto-Route</span>
          </div>

          <div id="login-display-name-wrap" hidden>
            <label class="field-label" for="login-display-name">Display Name (Optional)</label>
            <input
              id="login-display-name"
              class="input"
              type="text"
              autocomplete="name"
              maxlength="60"
              placeholder="e.g., Alex Chen"
            >
          </div>

          <div id="login-password-wrap" ${!isAdminMode && !state.workspacePasswordRequired ? 'hidden' : ''}>
            <label class="field-label" for="login-password">${isAdminMode ? 'Admin Password' : 'Workspace Passcode'}</label>
            <input
              id="login-password"
              class="input"
              type="password"
              autocomplete="current-password"
              ${isAdminMode || state.workspacePasswordRequired ? 'required' : ''}
              placeholder="${isAdminMode ? 'Enter admin password' : 'Enter workspace passcode'}"
            >
          </div>

          <button id="btn-login-submit" class="btn btn-primary btn-block" type="submit">
            ${isAdminMode ? 'Sign In to Admin Dashboard' : 'Continue to Workspace'}
          </button>
        </form>

        <div class="login-footer-note">
          <span class="mono">${esc(ADMIN_EMAIL)}</span> → Admin Dashboard &nbsp;•&nbsp; Other <span class="mono">@${esc(domain)}</span> → Employee Workspace<br>
          Workspace credentials only — no Google sign-in required.
        </div>
      </section>
    </div>
  `;

  const emailInp = document.getElementById('login-email');
  const nameWrap = document.getElementById('login-display-name-wrap');
  const nameInp = document.getElementById('login-display-name');
  const pwdWrap = document.getElementById('login-password-wrap');
  const pwdInp = document.getElementById('login-password');
  const rolePill = document.getElementById('login-role-pill');
  const errBox = document.getElementById('login-error-box');
  const submitBtn = document.getElementById('btn-login-submit');

  const syncRoleHint = () => {
    const raw = (emailInp?.value || '').trim();
    const kind = classifyWorkspaceEmail(raw, { workspaceDomain: domain });
    if (rolePill) {
      if (!raw) {
        rolePill.className = 'login-role-pill';
        rolePill.innerHTML = `<span>Enter your <span class="mono">@${esc(domain)}</span> email to continue</span><span class="badge badge-info">Auto-Route</span>`;
      } else if (kind === 'admin') {
        rolePill.className = 'login-role-pill is-admin';
        rolePill.innerHTML = '<span>Recognized Admin account</span><span class="badge badge-pass">Admin Dashboard</span>';
      } else if (kind === 'employee') {
        const derived = deriveDisplayNameFromEmail(raw);
        rolePill.className = 'login-role-pill is-employee';
        rolePill.innerHTML = `<span>Employee: <strong>${esc(derived)}</strong></span><span class="badge badge-info">Capture Workspace</span>`;
      } else {
        rolePill.className = 'login-role-pill is-invalid';
        rolePill.innerHTML = `<span>Requires an <span class="mono">@${esc(domain)}</span> email</span><span class="badge badge-warn">Restricted</span>`;
      }
    }

    const needsPwd = kind === 'admin' || (state.loginMode === 'admin' && !raw) || state.workspacePasswordRequired;
    if (pwdWrap) pwdWrap.hidden = !needsPwd;
    if (pwdInp) {
      pwdInp.required = Boolean(needsPwd);
      const pwdLabel = pwdWrap?.querySelector('label');
      if (pwdLabel) pwdLabel.textContent = kind === 'admin' || state.loginMode === 'admin' ? 'Admin Password' : 'Workspace Passcode';
      pwdInp.placeholder = kind === 'admin' || state.loginMode === 'admin' ? 'Enter admin password' : 'Enter workspace passcode';
    }
    if (nameWrap) nameWrap.hidden = kind !== 'employee';
    if (nameInp && kind === 'employee' && !nameInp.value) {
      nameInp.placeholder = deriveDisplayNameFromEmail(raw);
    }
    if (submitBtn) {
      submitBtn.textContent = kind === 'admin' ? 'Sign In to Admin Dashboard' : (kind === 'employee' ? 'Open Employee Workspace' : 'Continue to Workspace');
    }
  };

  syncRoleHint();
  emailInp?.addEventListener('input', () => {
    if (errBox) errBox.hidden = true;
    syncRoleHint();
  });

  document.getElementById('btn-login-mode-workspace')?.addEventListener('click', () => {
    state.loginMode = 'workspace';
    renderWorkspaceLoginPage();
    document.getElementById('login-email')?.focus();
  });

  document.getElementById('btn-login-mode-admin')?.addEventListener('click', () => {
    state.loginMode = 'admin';
    renderWorkspaceLoginPage();
    const p = document.getElementById('login-password');
    if (p) p.focus();
  });

  document.getElementById('form-workspace-login')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (errBox) errBox.hidden = true;

    const email = (emailInp?.value || '').trim().toLowerCase();
    const password = pwdInp?.value || '';
    const displayName = (nameInp?.value || '').trim();
    const restore = setButtonLoading(submitBtn, 'Signing In…');

    try {
      const res = await loginWorkspace(email, password, {
        displayName,
        workspaceDomain: domain
      });
      if (!res.ok) {
        restore();
        if (errBox) {
          errBox.textContent = res.error || 'Unable to sign in.';
          errBox.hidden = false;
        }
        return;
      }

      state.adminAuth = {
        authenticated: true,
        role: res.role,
        email: res.email,
        displayName: res.displayName,
        mode: res.mode
      };
      state.adminPreviewAsCollector = false;
      state.activeSetId = null;

      if (res.role === 'admin') {
        if (!state.meta?.activeReviewerId || state.meta.activeReviewerId === 'Reviewer-1') {
          await db.setMetaKey('activeReviewerId', `Admin (${res.email})`);
          await refreshData();
        }
        state.tab = 'dashboard';
        showToast(`Signed in as Admin (${res.email}).`, 'pass');
        render();
        if (navigator.onLine) {
          if (state.meta?.supabaseConfig?.url && state.meta?.supabaseConfig?.anonKey) {
            refreshSupabaseStorageStatus({ force: true, silent: true });
          }
          await pullFromSupabaseAndHydrate({ silent: true });
        }
      } else {
        const resolvedName = res.displayName || deriveDisplayNameFromEmail(res.email);
        await db.setMetaKey('activeCollectorEmail', res.email);
        await db.setMetaKey('activeCollectorId', resolvedName);
        await refreshData();
        state.tab = 'capture';
        showToast(`Signed in as ${resolvedName} (${res.email}).`, 'pass');
        render();
        if (navigator.onLine) {
          if (state.meta?.supabaseConfig?.url && state.meta?.supabaseConfig?.anonKey) {
            refreshSupabaseStorageStatus({ force: true, silent: true });
          }
          hydrateMissingRemoteThumbnails(state.images);
        }
      }
    } catch (err) {
      restore();
      if (errBox) {
        errBox.textContent = err?.message || 'Sign-in failed.';
        errBox.hidden = false;
      }
    }
  });
}

function render() {
  state.renderSeq = (state.renderSeq || 0) + 1;
  renderAppChrome();
  clearReviewObjectUrls();

  if (!isWorkspaceAuthenticated(state.adminAuth)) {
    updatePreflightBanner();
    updateStorageQuotaBanner();
    renderWorkspaceLoginPage();
    renderGlobalActivityBars();
    return;
  }

  const role = getRole();
  updatePreflightBanner();
  updateStorageQuotaBanner();

  if (role === 'collector') {
    if (state.tab === 'capture') {
      renderCollectorCaptureView();
    } else if (state.tab === 'sets') {
      if (state.activeSetId && state.sets.some((s) => s.setId === state.activeSetId)) {
        renderCollectorSetWorkspace(state.activeSetId);
      } else {
        state.activeSetId = null;
        renderCollectorSetsList();
      }
    } else if (state.tab === 'guide') {
      renderCollectorGuideAndPhoneView();
    } else {
      state.tab = 'capture';
      renderCollectorCaptureView();
    }
  } else {
    if (state.tab === 'dashboard') {
      renderAdminDashboardView();
    } else if (state.tab === 'sets') {
      if (state.activeSetId && state.sets.some((s) => s.setId === state.activeSetId)) {
        renderAdminSetWorkspace(state.activeSetId);
      } else {
        state.activeSetId = null;
        renderSetsList();
      }
    } else if (state.tab === 'quotas') {
      renderQuotasView();
    } else if (state.tab === 'devices-export') {
      renderDevicesAndExportView();
    } else {
      state.tab = 'dashboard';
      renderAdminDashboardView();
    }
  }

  renderGlobalActivityBars();
}

/* ============================================================================
 * QA SESSION AUTO-UPLOAD, REMOTE STORAGE & GEMINI AI HELPERS
 * ========================================================================== */
let qaRetryInFlight = false;

async function syncSessionUploadState(sessionRecord, { uploadOriginals = true, showGlobalProgress = false } = {}) {
  const nowIso = new Date().toISOString();
  const sessionId = sessionRecord?.id;
  const setIds = Array.isArray(sessionRecord?.setIds) ? sessionRecord.setIds : [];
  const setIdSet = new Set(setIds);
  const ident = getSignedInIdentity();
  const submitterEmail = sessionRecord?.collectorEmail || ident.email || null;
  const submitterName = sessionRecord?.collectorId || ident.name || 'Collector-1';
  const clientLabel = sessionRecord?.clientDevice || getCaptureClientLabel();

  // Stamp non-superseded session images as submitted for QA (preserve human QA workflow)
  const localImgsById = new Map(state.images.map((i) => [i.id, i]));
  const sessionImgs = state.images.filter((i) => setIdSet.has(i.setId) && !isImageSuperseded(i));
  const stampedSessionImgs = sessionImgs.map((img) => ({
    ...img,
    sessionId,
    uploadedByEmail: img.uploadedByEmail || submitterEmail,
    uploadedByName: img.uploadedByName || submitterName,
    submittedForQaAt: img.submittedForQaAt || nowIso,
    qaStatus: img.qaStatus || (img.qcStatus === 'Pass' ? 'Awaiting QA' : 'Awaiting QA')
  }));
  if (stampedSessionImgs.length > 0) {
    await db.updateImagesBatch(stampedSessionImgs);
    for (const u of stampedSessionImgs) localImgsById.set(u.id, u);
  }

  // Stamp sets with submitter and device attribution when missing
  for (const s of state.sets) {
    if (!setIdSet.has(s.setId)) continue;
    const devLabel = s.deviceLabel || getDeviceDisplayLabel(s.deviceId || sessionRecord?.deviceId);
    const updatedSet = {
      ...s,
      submittedByEmail: s.submittedByEmail || s.createdByEmail || submitterEmail,
      submittedByName: s.submittedByName || s.createdByName || submitterName,
      deviceLabel: devLabel,
      submittedFromClient: s.submittedFromClient || clientLabel,
      updatedAt: nowIso
    };
    await db.updateSet(updatedSet);
  }

  const updateMetaSessionAndQueue = async (patch, queueAction) => {
    const freshMeta = await db.getMeta();
    const curHistory = Array.isArray(freshMeta.sessionHistory) ? [...freshMeta.sessionHistory] : [];
    const idx = curHistory.findIndex((s) => s.id === sessionId);
    if (idx >= 0) {
      curHistory[idx] = { ...curHistory[idx], ...patch };
    } else if (sessionRecord) {
      curHistory.unshift({ ...sessionRecord, ...patch });
    }
    await db.setMetaKey('sessionHistory', curHistory.slice(0, 50));

    const curQueue = new Set(freshMeta.pendingQaUploadSessionIds || []);
    if (queueAction === 'enqueue' && sessionId) curQueue.add(sessionId);
    if (queueAction === 'dequeue' && sessionId) curQueue.delete(sessionId);
    await db.setMetaKey('pendingQaUploadSessionIds', Array.from(curQueue));
    await refreshData();
    return curHistory;
  };

  const supaCfg = state.meta?.supabaseConfig || {};
  if (!supaCfg.url || !supaCfg.anonKey) {
    await updateMetaSessionAndQueue({ uploadStatus: 'Supabase Not Configured', uploadedForQa: false }, 'enqueue');
    return { ok: false, queued: true, reason: 'Supabase credentials are not configured yet' };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    await updateMetaSessionAndQueue({ uploadStatus: 'Queued for Upload', uploadedForQa: false }, 'enqueue');
    return { ok: false, queued: true, reason: 'No active connection — queued to upload once connected' };
  }

  const optimHistory = (state.meta?.sessionHistory || []).map((s) => (
    s.id === sessionId
      ? { ...s, uploadedForQa: true, uploadedForQaAt: nowIso, uploadStatus: 'Uploaded for QA' }
      : s
  ));
  if (!optimHistory.some((s) => s.id === sessionId) && sessionRecord) {
    optimHistory.unshift({ ...sessionRecord, uploadedForQa: true, uploadedForQaAt: nowIso, uploadStatus: 'Uploaded for QA' });
  }

  if (showGlobalProgress) {
    startGlobalLoading({
      kind: 'upload',
      title: 'Syncing Collection Session',
      detail: `Preparing ${stampedSessionImgs.length} photo(s)…`,
      total: Math.max(1, stampedSessionImgs.length)
    });
  }

  try {
    const rawMap = uploadOriginals && stampedSessionImgs.length > 0
      ? await db.getRawFilesMap(stampedSessionImgs.map((i) => i.id))
      : new Map();
    const allImagesNow = Array.from(localImgsById.values());

    let preQuota = null;
    if (uploadOriginals) {
      const batchUploadImgs = stampedSessionImgs.filter(
        (im) => !im.isTestFixture && !im.storagePath && rawMap.has(im.id)
      );
      const batchIncomingBytes = batchUploadImgs.reduce((sum, im) => sum + (Number(im.byteLength) || 0), 0);
      const excludeIds = new Set(batchUploadImgs.map((im) => im.id));
      preQuota = getEffectiveStorageQuota({
        incomingBytes: batchIncomingBytes,
        excludePendingIds: excludeIds
      });
      if (preQuota.uploadBlocked) {
        const stopMsg = preQuota.reason || 'Supabase storage is full — uploading more images has been stopped.';
        await updateMetaSessionAndQueue({
          uploadedForQa: false,
          uploadStatus: 'Storage Full',
          uploadError: stopMsg
        }, 'enqueue');
        updateStorageQuotaBanner();
        return { ok: false, queued: true, storageFull: true, reason: stopMsg };
      }
    }

    const res = await pushWorkspaceToSupabase({
      url: supaCfg.url,
      anonKey: supaCfg.anonKey,
      workspaceId: supaCfg.workspaceId || 'default',
      campaign: state.meta?.campaign,
      governance: state.meta?.governance,
      meta: state.meta,
      devices: state.devices,
      allocations: state.allocations,
      sets: setIds.length > 0 ? state.sets : [],
      images: setIds.length > 0 ? allImagesNow : [],
      consents: setIds.length > 0 ? state.consents : [],
      deliveryRevisions: state.deliveryRevisions,
      conflicts: state.conflicts,
      sessionHistory: optimHistory.slice(0, 50),
      rawBuffersByImageId: rawMap,
      thumbnailsByImageId: state.thumbnails,
      uploadOriginals,
      uploadThumbnails: uploadOriginals,
      uploadConsents: uploadOriginals,
      onlySetIds: setIds.length > 0 ? setIds : null,
      strictStorage: Boolean(uploadOriginals && rawMap.size > 0),
      storageStatus: preQuota,
      onProgress: ({ phase, current, total, phaseCurrent, phaseTotal, label }) => {
        const msg = phase === 'originals'
          ? `Uploading original ${phaseCurrent}/${phaseTotal}: ${label}`
          : (phase === 'thumbnails'
            ? `Uploading preview ${phaseCurrent}/${phaseTotal}`
            : (phase === 'consents'
              ? `Uploading consent ${phaseCurrent}/${phaseTotal}`
              : label));
        updateGlobalLoading({ current, total, detail: msg });
      }
    });

    // Save storagePath back into local IndexedDB image & consent records
    const storagePathEntries = Object.entries(res.storagePathsByImageId || {});
    if (storagePathEntries.length > 0) {
      const pathUpdates = [];
      for (const [imgId, storagePath] of storagePathEntries) {
        const cur = localImgsById.get(imgId);
        if (cur) {
          pathUpdates.push({
            ...cur,
            storagePath,
            uploadedForQaAt: res.syncedAt
          });
        }
      }
      if (pathUpdates.length > 0) await db.updateImagesBatch(pathUpdates);
    }

    const consentPathEntries = Object.entries(res.consentPathsById || {});
    if (consentPathEntries.length > 0) {
      const conById = new Map(state.consents.map((c) => [c.id, c]));
      for (const [cid, pngStoragePath] of consentPathEntries) {
        const cObj = conById.get(cid);
        if (cObj) await db.saveConsent({ ...cObj, pngStoragePath });
      }
    }

    await updateMetaSessionAndQueue({
      uploadedForQa: true,
      uploadedForQaAt: res.syncedAt,
      uploadStatus: 'Uploaded for QA',
      storageUploaded: res.storageUploaded,
      uploadError: null
    }, 'dequeue');
    if (uploadOriginals) {
      await refreshSupabaseStorageStatus({ force: true, silent: true });
    }

    return { ok: true, ...res };
  } catch (err) {
    const hitFull = Boolean(err?.code === 'SUPABASE_STORAGE_FULL' || err?.storageFull);
    await updateMetaSessionAndQueue({
      uploadedForQa: false,
      uploadStatus: hitFull ? 'Storage Full' : 'Retry Needed',
      uploadError: err?.message || 'Upload error'
    }, 'enqueue');
    if (hitFull) {
      markSupabaseStorageFull(err.message);
    }
    return { ok: false, queued: true, storageFull: hitFull, reason: err?.message || 'Upload failed' };
  } finally {
    if (showGlobalProgress) finishGlobalLoading();
  }
}

async function permanentlyDeleteImages(imagesToDelete = [], { syncCloud = true } = {}) {
  const list = (imagesToDelete || []).filter((i) => i?.id);
  if (list.length === 0) return { localDeleted: 0, cloudDeleted: 0, queued: 0 };

  const ids = list.map((i) => i.id);
  await db.deleteImagesBatch(ids);
  for (const id of ids) {
    state.thumbnails.delete(id);
    state.cloudThumbLoading.delete(id);
    state.cloudThumbFailed.delete(id);
  }

  let cloudDeleted = 0;
  let queued = 0;
  const supaCfg = state.meta?.supabaseConfig || {};
  const descriptors = list.map((img) => ({
    id: img.id,
    setId: img.setId || '',
    storagePath: img.storagePath || null,
    thumbStoragePath: img.thumbStoragePath || null,
    originalFileName: img.originalFileName || '',
    deletedAt: new Date().toISOString()
  }));

  if (syncCloud && supaCfg.url && supaCfg.anonKey) {
    const existingPending = Array.isArray(state.meta?.pendingCloudDeleteImages)
      ? state.meta.pendingCloudDeleteImages
      : [];
    const byId = new Map(existingPending.map((d) => [typeof d === 'string' ? d : d.id, d]));

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      for (const desc of descriptors) byId.set(desc.id, desc);
      await db.setMetaKey('pendingCloudDeleteImages', Array.from(byId.values()));
      queued = descriptors.length;
    } else {
      try {
        const delRes = await deleteImagesFromSupabase({
          url: supaCfg.url,
          anonKey: supaCfg.anonKey,
          workspaceId: supaCfg.workspaceId || 'default',
          images: descriptors
        });
        cloudDeleted = delRes.deletedIds.length;
        for (const did of delRes.deletedIds) byId.delete(did);
        for (const fid of delRes.failedIds) {
          const d = descriptors.find((x) => x.id === fid);
          if (d) byId.set(fid, d);
        }
        await db.setMetaKey('pendingCloudDeleteImages', Array.from(byId.values()));
        queued = delRes.failedIds.length;
      } catch {
        for (const desc of descriptors) byId.set(desc.id, desc);
        await db.setMetaKey('pendingCloudDeleteImages', Array.from(byId.values()));
        queued = descriptors.length;
      }
    }
  }

  await refreshData();
  if (cloudDeleted > 0) {
    await refreshSupabaseStorageStatus({ force: true, silent: true });
  } else {
    updateStorageQuotaBanner();
  }
  return { localDeleted: ids.length, cloudDeleted, queued };
}

async function syncCuratedSetMetadataToCloud(curatedSet, curatedImages = []) {
  const supaCfg = state.meta?.supabaseConfig || {};
  if (!supaCfg.url || !supaCfg.anonKey) return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  const shouldSync =
    curatedSet?.submissionStatus === 'Submitted for QA' ||
    curatedImages.some((i) => Boolean(i.storagePath)) ||
    Boolean(state.adminAuth?.authenticated);
  if (!shouldSync) return false;

  try {
    await pushWorkspaceToSupabase({
      url: supaCfg.url,
      anonKey: supaCfg.anonKey,
      workspaceId: supaCfg.workspaceId || 'default',
      campaign: state.meta?.campaign,
      governance: state.meta?.governance,
      meta: state.meta,
      devices: state.devices,
      allocations: state.allocations,
      sets: curatedSet ? [curatedSet] : [],
      images: curatedImages,
      consents: [],
      sessionHistory: state.meta?.sessionHistory || [],
      uploadOriginals: false,
      onlySetIds: curatedSet ? [curatedSet.setId] : undefined,
      includeWorkspaceMeta: false
    });
    return true;
  } catch {
    return false;
  }
}

async function retryPendingQaUploads({ silent = false } = {}) {
  if (qaRetryInFlight) return;
  const pendingSessions = Array.isArray(state.meta?.pendingQaUploadSessionIds)
    ? [...state.meta.pendingQaUploadSessionIds]
    : [];
  const pendingSets = Array.isArray(state.meta?.pendingQaUploadSetIds)
    ? [...state.meta.pendingQaUploadSetIds]
    : [];
  const pendingDeletes = Array.isArray(state.meta?.pendingCloudDeleteImages)
    ? [...state.meta.pendingCloudDeleteImages]
    : [];
  const supaCfg = state.meta?.supabaseConfig || {};
  if ((pendingSessions.length === 0 && pendingSets.length === 0 && pendingDeletes.length === 0) || !supaCfg.url || !supaCfg.anonKey) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  qaRetryInFlight = true;
  let uploadedCount = 0;
  let deletedCount = 0;
  const totalQueued = pendingSessions.length + pendingSets.length;
  startGlobalLoading({
    kind: 'upload',
    title: 'Syncing Queued Uploads',
    detail: `Syncing ${totalQueued} queued item(s)…`,
    total: Math.max(1, totalQueued)
  });

  try {
    if (pendingDeletes.length > 0) {
      updateGlobalLoading({ detail: `Removing ${pendingDeletes.length} deleted photo(s) from cloud…` });
      try {
        const delDescs = pendingDeletes.map((d) => (typeof d === 'string' ? { id: d } : d));
        const delRes = await deleteImagesFromSupabase({
          url: supaCfg.url,
          anonKey: supaCfg.anonKey,
          workspaceId: supaCfg.workspaceId || 'default',
          images: delDescs
        });
        if (delRes.deletedIds.length > 0) {
          deletedCount = delRes.deletedIds.length;
          const deletedSet = new Set(delRes.deletedIds);
          const remaining = delDescs.filter((d) => !deletedSet.has(d.id));
          await db.setMetaKey('pendingCloudDeleteImages', remaining);
          await refreshData();
          await refreshSupabaseStorageStatus({ force: true, silent: true });
        }
      } catch {
        // Keep tombstones queued for next online attempt
      }
    }

    if (pendingSessions.length > 0 || pendingSets.length > 0) {
      const retryQuota = getEffectiveStorageQuota();
      if (retryQuota.configured && retryQuota.isFull) {
        updateStorageQuotaBanner();
        if (!silent) {
          showToast(
            retryQuota.reason || 'Queued uploads paused — Supabase storage is full.',
            'danger',
            5500
          );
        }
        return;
      }
    }

    const historyById = new Map((state.meta?.sessionHistory || []).map((s) => [s.id, s]));
    let itemIdx = 0;
    for (const sid of pendingSessions) {
      itemIdx++;
      updateGlobalLoading({ current: itemIdx, total: Math.max(1, totalQueued), detail: `Uploading session ${itemIdx}/${totalQueued}…` });
      const sess = historyById.get(sid);
      if (!sess) {
        const cur = new Set(state.meta?.pendingQaUploadSessionIds || []);
        cur.delete(sid);
        await db.setMetaKey('pendingQaUploadSessionIds', Array.from(cur));
        await refreshData();
        continue;
      }
      const res = await syncSessionUploadState(sess, { uploadOriginals: true, showGlobalProgress: false });
      if (res.ok) uploadedCount++;
      if (res.storageFull) break;
    }
    if (!getEffectiveStorageQuota().isFull) {
      for (const setId of pendingSets) {
        itemIdx++;
        updateGlobalLoading({ current: itemIdx, total: Math.max(1, totalQueued), detail: `Uploading ${setId}…` });
        const res = await submitSetForQa(setId, { silent: true, manageGlobalLoading: false });
        if (res.ok) uploadedCount++;
        if (res.storageFull) break;
      }
    }
    if (uploadedCount > 0 || deletedCount > 0) {
      const msgParts = [];
      if (uploadedCount > 0) msgParts.push(`uploaded ${uploadedCount} queued item(s)`);
      if (deletedCount > 0) msgParts.push(`synced ${deletedCount} permanent deletion(s)`);
      showToast(`Cloud sync complete: ${msgParts.join(' and ')}.`, 'pass', 4500);
      render();
    } else if (!silent && (pendingSessions.length > 0 || pendingSets.length > 0)) {
      showToast('Queued QA uploads still waiting — check Supabase or network status.', 'warn');
    }
  } finally {
    qaRetryInFlight = false;
    finishGlobalLoading();
  }
}

function arrayBufferToJpegDataUrl(buf) {
  try {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const chunkSize = 8192;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return `data:image/jpeg;base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

function thumbPlaceholderHtml(img, fallbackLabel = 'JPG') {
  if (!img) return `<span>${esc(fallbackLabel)}</span>`;
  if (img.exif?.format === 'HEIC') return `<span>HEIC</span>`;
  if (state.cloudThumbFailed.has(img.id)) {
    return `<span style="font-size:0.68rem; color:#FCA5A5; text-align:center; padding:4px;">Preview unavailable<br>Tap to retry</span>`;
  }
  const hasSupa = Boolean(state.meta?.supabaseConfig?.url && state.meta?.supabaseConfig?.anonKey);
  if (img.storagePath || hasSupa) {
    return `<div class="skeleton-shimmer"><span class="spinner spinner-sm" aria-hidden="true"></span><span>Loading…</span></div>`;
  }
  return `<span>${esc(img.exif?.format || fallbackLabel)}</span>`;
}

function patchCloudThumbDomSlots(imgId, thumbUrl) {
  if (typeof document === 'undefined' || !thumbUrl) return;
  document.querySelectorAll(`[data-cloud-thumb-slot="${CSS.escape(imgId)}"]`).forEach((slot) => {
    const existingImg = slot.querySelector('img');
    if (existingImg) {
      existingImg.src = thumbUrl;
    } else {
      const overlay = slot.querySelector('[data-ai-card-overlay]');
      const overlayHtml = overlay ? overlay.outerHTML : '';
      slot.innerHTML = `<img src="${thumbUrl}" alt="Uploaded preview">${overlayHtml}`;
    }
  });
}

function patchCloudThumbFailedDomSlots(imgId) {
  if (typeof document === 'undefined') return;
  document.querySelectorAll(`[data-cloud-thumb-slot="${CSS.escape(imgId)}"]`).forEach((slot) => {
    if (slot.querySelector('img')) return;
    slot.innerHTML = `<span style="font-size:0.68rem; color:#FCA5A5; text-align:center; padding:4px;">Preview unavailable<br>Tap to retry</span>`;
  });
}

async function ensureLocalOriginalBuffer(img) {
  if (!img?.id) return null;
  let buf = await db.getRawFileBuffer(img.id);
  if (buf) return buf;

  const supaCfg = state.meta?.supabaseConfig || {};
  const wsId = supaCfg.workspaceId || 'default';
  const candidatePath = resolveImageStoragePath(wsId, img);
  if (candidatePath && supaCfg.url && supaCfg.anonKey && (typeof navigator === 'undefined' || navigator.onLine)) {
    buf = await downloadOriginalFromSupabaseStorage({
      url: supaCfg.url,
      anonKey: supaCfg.anonKey,
      objectPath: candidatePath
    });
    if (buf) {
      let thumbUrl = state.thumbnails.get(img.id) || null;
      if (!thumbUrl && img.exif?.format !== 'HEIC') {
        thumbUrl = await createUiThumbnail(buf, 'image/jpeg').catch(() => null);
      }
      await db.saveRawFileAndThumb({ imageId: img.id, rawBuffer: buf, thumbnailDataUrl: thumbUrl });
      if (thumbUrl) {
        state.thumbnails.set(img.id, thumbUrl);
        patchCloudThumbDomSlots(img.id, thumbUrl);
      }
      return buf;
    }
  }
  return null;
}

async function hydrateMissingRemoteThumbnails(imagesToLoad = state.images) {
  const supaCfg = state.meta?.supabaseConfig || {};
  if (!supaCfg.url || !supaCfg.anonKey) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const wsId = supaCfg.workspaceId || 'default';
  const queue = (imagesToLoad || []).filter(
    (img) =>
      img?.id &&
      !isImageSuperseded(img) &&
      !state.thumbnails.has(img.id) &&
      !state.cloudThumbLoading.has(img.id) &&
      !state.cloudThumbFailed.has(img.id) &&
      img.exif?.format !== 'HEIC'
  );
  if (queue.length === 0) return;

  const workerCount = Math.min(3, queue.length);
  let cursor = 0;

  const runWorker = async () => {
    while (cursor < queue.length) {
      const img = queue[cursor++];
      if (!img || state.thumbnails.has(img.id) || state.cloudThumbLoading.has(img.id)) continue;
      state.cloudThumbLoading.add(img.id);
      try {
        // 1. Check local IndexedDB rawFiles first in case thumbnail simply wasn't saved
        const localBuf = await db.getRawFileBuffer(img.id);
        if (localBuf) {
          const thumbUrl = await createUiThumbnail(localBuf, 'image/jpeg').catch(() => null);
          if (thumbUrl) {
            await db.saveRawFileAndThumb({ imageId: img.id, thumbnailDataUrl: thumbUrl });
            state.thumbnails.set(img.id, thumbUrl);
            patchCloudThumbDomSlots(img.id, thumbUrl);
            continue;
          }
        }

        // 2. Try fast _thumbs/{id}.jpg preview in Supabase Storage
        const thumbPath = resolveThumbStoragePath(wsId, img);
        const thumbBuf = await downloadOriginalFromSupabaseStorage({
          url: supaCfg.url,
          anonKey: supaCfg.anonKey,
          objectPath: thumbPath
        });
        if (thumbBuf && thumbBuf.byteLength > 0) {
          const thumbUrl = arrayBufferToJpegDataUrl(thumbBuf);
          if (thumbUrl) {
            await db.saveRawFileAndThumb({ imageId: img.id, thumbnailDataUrl: thumbUrl });
            state.thumbnails.set(img.id, thumbUrl);
            patchCloudThumbDomSlots(img.id, thumbUrl);
            continue;
          }
        }

        // 3. Fallback to full original in aces-originals/{wsId}/{setId}/{id}_{fileName}
        const origBuf = await ensureLocalOriginalBuffer(img);
        if (!origBuf) {
          state.cloudThumbFailed.add(img.id);
          patchCloudThumbFailedDomSlots(img.id);
        }
      } catch {
        state.cloudThumbFailed.add(img.id);
        patchCloudThumbFailedDomSlots(img.id);
      } finally {
        state.cloudThumbLoading.delete(img.id);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
}

async function pullFromSupabaseAndHydrate({ silent = false } = {}) {
  const c = state.meta?.supabaseConfig || {};
  if (!c.url || !c.anonKey) {
    if (!silent) showToast('Supabase credentials are not configured.', 'warn');
    return null;
  }
  startGlobalLoading({
    kind: 'sync',
    title: 'Syncing Cloud Workspace',
    detail: 'Connecting to Supabase…'
  });
  try {
    const pendingDeletes = Array.isArray(state.meta?.pendingCloudDeleteImages)
      ? [...state.meta.pendingCloudDeleteImages]
      : [];
    if (pendingDeletes.length > 0 && (typeof navigator === 'undefined' || navigator.onLine)) {
      updateGlobalLoading({ detail: `Applying ${pendingDeletes.length} pending deletion(s)…` });
      try {
        const delDescs = pendingDeletes.map((d) => (typeof d === 'string' ? { id: d } : d));
        const delRes = await deleteImagesFromSupabase({
          url: c.url,
          anonKey: c.anonKey,
          workspaceId: c.workspaceId || 'default',
          images: delDescs
        });
        if (delRes.deletedIds.length > 0) {
          const deletedSet = new Set(delRes.deletedIds);
          await db.setMetaKey('pendingCloudDeleteImages', delDescs.filter((d) => !deletedSet.has(d.id)));
          await refreshData();
        }
      } catch {
        // db.applySupabasePull still filters out any pendingCloudDeleteImages tombstones locally
      }
    }
    updateGlobalLoading({ detail: 'Downloading latest Sets, photos & QA decisions…' });
    const pulled = await pullWorkspaceFromSupabase({
      url: c.url,
      anonKey: c.anonKey,
      workspaceId: c.workspaceId || 'default'
    });
    updateGlobalLoading({ detail: `Saving ${pulled.sets.length} Set(s) & ${pulled.images.length} photo(s)…` });
    await db.applySupabasePull(pulled);
    state.cloudThumbFailed.clear();
    await refreshData();
    await refreshSupabaseStorageStatus({ force: true, silent: true });
    if (!silent) {
      showToast(`Pulled ${pulled.sets.length} Set(s) & ${pulled.images.length} uploaded photo(s) from Supabase.`, 'pass');
    }
    render();
    hydrateMissingRemoteThumbnails(state.images);
    return pulled;
  } catch (err) {
    if (!silent) showToast(`Cloud pull failed: ${err.message}`, 'danger', 4500);
    return null;
  } finally {
    finishGlobalLoading();
  }
}

async function submitSetForQa(setId, { silent = false, manageGlobalLoading = true } = {}) {
  const freshMeta = await db.getMeta();
  const set = (await db.getSet(setId)) || state.sets.find((s) => s.setId === setId);
  if (!set) return { ok: false, reason: 'Set not found.' };

  const setImages = state.images.filter((i) => i.setId === setId);
  const setConsents = state.consents.filter(
    (c) => c.setId === setId || (Array.isArray(c.setIds) && c.setIds.includes(setId))
  );
  const workflow = computeCollectorWorkflowState(set, setImages, setConsents);
  if (!workflow.readyToSubmit) {
    if (!silent) {
      showToast('Resolve flagged blockers, minimum 5 JPGs, sharp ref, and required consent before submitting.', 'warn', 4500);
    }
    return { ok: false, reason: 'Set checks incomplete.' };
  }

  state.submittingSetId = setId;
  const nowIso = new Date().toISOString();
  const ident = getSignedInIdentity();
  const submitterEmail = set.submittedByEmail || set.createdByEmail || ident.email || null;
  const submitterName = set.submittedByName || set.createdByName || ident.name || 'Collector-1';
  const devLabel = set.deviceLabel || getDeviceDisplayLabel(set.deviceId);
  const clientLabel = set.submittedFromClient || getCaptureClientLabel();

  const namedById = new Map(workflow.validation.computedNames.map((it) => [it.imageId, it]));
  const updatedImgs = setImages.map((img) => {
    const named = namedById.get(img.id);
    if (!named || named.superseded || named.testFixture) return img;
    return {
      ...img,
      deliveryFileName: named.fileName,
      deliveryRelativePath: named.relativePath,
      uploadedByEmail: img.uploadedByEmail || submitterEmail,
      uploadedByName: img.uploadedByName || submitterName,
      submittedForQaAt: img.submittedForQaAt || nowIso,
      qaStatus: img.qaStatus || 'Awaiting QA'
    };
  });
  if (updatedImgs.length > 0) {
    await db.updateImagesBatch(updatedImgs);
  }

  const updateSetQueue = async (statusLabel, extra = {}, queueAction = 'none') => {
    const curSet = (await db.getSet(setId)) || set;
    await db.updateSet({
      ...curSet,
      submittedByEmail: curSet.submittedByEmail || curSet.createdByEmail || submitterEmail,
      submittedByName: curSet.submittedByName || curSet.createdByName || submitterName,
      deviceLabel: curSet.deviceLabel || devLabel,
      submittedFromClient: curSet.submittedFromClient || clientLabel,
      submissionStatus: statusLabel,
      ...extra,
      updatedAt: new Date().toISOString()
    });
    const m = await db.getMeta();
    const q = new Set(m.pendingQaUploadSetIds || []);
    if (queueAction === 'enqueue') q.add(setId);
    if (queueAction === 'dequeue') q.delete(setId);
    await db.setMetaKey('pendingQaUploadSetIds', Array.from(q));
    await refreshData();
  };

  if (manageGlobalLoading) {
    startGlobalLoading({
      kind: 'upload',
      title: `Submitting ${workflow.folderName || set.setId}`,
      detail: 'Preparing original photos…',
      current: 0,
      total: Math.max(1, updatedImgs.length)
    });
  }

  try {
    const supaCfg = freshMeta.supabaseConfig || {};
    if (!supaCfg.url || !supaCfg.anonKey) {
      await updateSetQueue('Queued for upload', { lastUploadError: 'Supabase not configured' }, 'enqueue');
      if (!silent) showToast(`${set.setId} queued for upload (configure Supabase first).`, 'warn', 4500);
      return { ok: false, queued: true, reason: 'Supabase not configured.' };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await updateSetQueue('Queued for upload', { lastUploadError: 'No active connection' }, 'enqueue');
      if (!silent) showToast(`${set.setId} named & Queued for upload — will auto-submit when connected.`, 'warn', 4500);
      return { ok: false, queued: true, reason: 'No active connection.' };
    }

    const activeImgs = updatedImgs.filter((i) => !isImageSuperseded(i) && !i.isTestFixture);
    const rawMap = await db.getRawFilesMap(activeImgs.map((i) => i.id));
    if (activeImgs.length > 0 && rawMap.size < activeImgs.length) {
      for (const im of activeImgs) {
        if (!rawMap.has(im.id)) {
          const downloaded = await ensureLocalOriginalBuffer(im);
          if (downloaded) rawMap.set(im.id, downloaded);
        }
      }
    }
    if (activeImgs.length > 0 && rawMap.size === 0) {
      throw new Error('Original image bytes not found in local IndexedDB or remote Storage.');
    }

    const batchUploadImgs = activeImgs.filter((im) => !im.storagePath && rawMap.has(im.id));
    const batchIncomingBytes = batchUploadImgs.reduce((sum, im) => sum + (Number(im.byteLength) || 0), 0);
    const excludeIds = new Set(batchUploadImgs.map((im) => im.id));
    const preQuota = getEffectiveStorageQuota({
      incomingBytes: batchIncomingBytes,
      excludePendingIds: excludeIds
    });
    if (preQuota.uploadBlocked) {
      const stopMsg = preQuota.reason || 'Supabase storage is full — uploading more images has been stopped.';
      await updateSetQueue('Queued for upload', { lastUploadError: stopMsg }, 'enqueue');
      updateStorageQuotaBanner();
      if (!silent) showToast(stopMsg, 'danger', 5500);
      return { ok: false, queued: true, storageFull: true, reason: stopMsg };
    }

    const res = await pushWorkspaceToSupabase({
      url: supaCfg.url,
      anonKey: supaCfg.anonKey,
      workspaceId: supaCfg.workspaceId || 'default',
      campaign: state.meta?.campaign,
      governance: state.meta?.governance,
      meta: state.meta,
      devices: state.devices,
      allocations: state.allocations,
      sets: state.sets.map((s) => (
        s.setId === setId
          ? {
            ...s,
            submittedByEmail: s.submittedByEmail || s.createdByEmail || submitterEmail,
            submittedByName: s.submittedByName || s.createdByName || submitterName,
            deviceLabel: s.deviceLabel || devLabel,
            submittedFromClient: s.submittedFromClient || clientLabel,
            submissionStatus: 'Submitted for QA',
            submittedForQaAt: nowIso,
            lastUploadError: null
          }
          : s
      )),
      images: state.images.map((im) => updatedImgs.find((u) => u.id === im.id) || im),
      consents: state.consents,
      sessionHistory: state.meta?.sessionHistory || [],
      rawBuffersByImageId: rawMap,
      thumbnailsByImageId: state.thumbnails,
      uploadOriginals: true,
      uploadThumbnails: true,
      uploadConsents: true,
      onlySetIds: [setId],
      strictStorage: true,
      storageStatus: preQuota,
      onProgress: ({ phase, current, total, phaseCurrent, phaseTotal, label }) => {
        if (!manageGlobalLoading) return;
        const msg = phase === 'originals'
          ? `Uploading original ${phaseCurrent}/${phaseTotal}: ${label}`
          : (phase === 'thumbnails'
            ? `Uploading preview ${phaseCurrent}/${phaseTotal}`
            : (phase === 'consents'
              ? `Uploading consent ${phaseCurrent}/${phaseTotal}`
              : label));
        updateGlobalLoading({ current, total, detail: msg });
      }
    });

    const imgsWithPaths = updatedImgs.map((im) => ({
      ...im,
      ...(res.storagePathsByImageId?.[im.id] ? { storagePath: res.storagePathsByImageId[im.id] } : {}),
      ...(res.thumbPathsByImageId?.[im.id] ? { thumbStoragePath: res.thumbPathsByImageId[im.id] } : {}),
      uploadedForQaAt: res.syncedAt
    }));
    await db.updateImagesBatch(imgsWithPaths);

    for (const [cid, pngStoragePath] of Object.entries(res.consentPathsById || {})) {
      const cObj = state.consents.find((c) => c.id === cid);
      if (cObj) await db.saveConsent({ ...cObj, pngStoragePath });
    }

    await updateSetQueue(
      'Submitted for QA',
      { submittedForQaAt: res.syncedAt, lastUploadError: null },
      'dequeue'
    );
    await refreshSupabaseStorageStatus({ force: true, silent: true });

    if (!silent) {
      showToast(
        `${workflow.folderName} — Submitted for QA (${res.storageUploaded} original(s) & metadata verified).`,
        'pass',
        5000
      );
    }
    return { ok: true, ...res };
  } catch (err) {
    const hitFull = Boolean(err?.code === 'SUPABASE_STORAGE_FULL' || err?.storageFull);
    await updateSetQueue(
      'Queued for upload',
      { lastUploadError: err?.message || 'Upload error' },
      'enqueue'
    );
    if (hitFull) {
      markSupabaseStorageFull(err.message);
      if (!silent) showToast(err.message, 'danger', 5500);
    } else if (!silent) {
      showToast(`Upload failed (${err?.message || 'error'}). Set marked Queued for upload.`, 'warn', 5000);
    }
    return { ok: false, queued: true, storageFull: hitFull, reason: err?.message || 'Upload error' };
  } finally {
    state.submittingSetId = null;
    if (manageGlobalLoading) finishGlobalLoading();
  }
}

async function applyAdminQaAction(set, img, qaStatus, reshootReason = '') {
  const reviewer = state.adminAuth?.authenticated
    ? `Admin (${state.adminAuth.email})`
    : (state.meta?.activeReviewerId || 'Reviewer-1');
  const nextImg = {
    ...img,
    qaStatus,
    qcStatus: qaStatus === 'Internally Approved' ? 'Pass' : (qaStatus === 'Needs Reshoot' ? 'Needs Re-shoot' : 'Pending'),
    qaReviewerId: reviewer,
    collectorEscalatedToQa: false,
    ...(reshootReason ? { reshootReason } : {}),
    revision: (Number(img.revision) || 1) + 1
  };
  await db.updateImage(nextImg);
  await refreshData();

  const supaCfg = state.meta?.supabaseConfig || {};
  if (supaCfg.url && supaCfg.anonKey && navigator.onLine) {
    try {
      await pushWorkspaceToSupabase({
        url: supaCfg.url,
        anonKey: supaCfg.anonKey,
        workspaceId: supaCfg.workspaceId || 'default',
        campaign: state.meta?.campaign,
        governance: state.meta?.governance,
        meta: state.meta,
        devices: state.devices,
        allocations: state.allocations,
        sets: set ? [set] : [],
        images: [nextImg],
        consents: [],
        sessionHistory: state.meta?.sessionHistory || [],
        uploadOriginals: false,
        onlySetIds: set ? [set.setId] : [img.setId]
      });
    } catch {
      // Offline / network errors still preserve local IndexedDB update
    }
  }
  return nextImg;
}

async function approveSetImages(set, { includeFlagged = true, buttonEl = null } = {}) {
  if (!set?.setId) return { approvedCount: 0 };
  const setImgs = state.images.filter(
    (i) => i.setId === set.setId && !isImageSuperseded(i) && !i.isTestFixture
  );
  const setCons = state.consents.filter(
    (c) => c.setId === set.setId || (Array.isArray(c.setIds) && c.setIds.includes(set.setId))
  );
  const summary = computeAdminSetQaSummary(set, setImgs, setCons);
  const unresolvedIds = new Set(
    summary.unresolvedFlaggedItems.map((f) => f.item?.imageId || f.item?.image?.id).filter(Boolean)
  );

  const targets = setImgs.filter((im) => {
    if (isImageRejectedOrHeld(im)) return false;
    if (im.qaStatus === 'Internally Approved') return false;
    if (!includeFlagged && unresolvedIds.has(im.id)) return false;
    return true;
  });

  if (targets.length === 0) {
    showToast('No pending photos left to approve in this Set.', 'info');
    return { approvedCount: 0 };
  }

  const reviewer = state.adminAuth?.authenticated
    ? `Admin (${state.adminAuth.email})`
    : (state.meta?.activeReviewerId || 'Reviewer-1');

  const done = buttonEl ? setButtonLoading(buttonEl, 'Approving…') : () => {};
  try {
    const updated = targets.map((im) => ({
      ...im,
      qaStatus: 'Internally Approved',
      qcStatus: 'Pass',
      qaReviewerId: reviewer,
      collectorEscalatedToQa: false,
      revision: (Number(im.revision) || 1) + 1
    }));
    await db.updateImagesBatch(updated);
    await refreshData();
    if (!set.isDraft) state.selectedExportSetIds.add(set.setId);

    const supaCfg = state.meta?.supabaseConfig || {};
    if (supaCfg.url && supaCfg.anonKey && navigator.onLine) {
      try {
        await pushWorkspaceToSupabase({
          url: supaCfg.url,
          anonKey: supaCfg.anonKey,
          workspaceId: supaCfg.workspaceId || 'default',
          campaign: state.meta?.campaign,
          governance: state.meta?.governance,
          meta: state.meta,
          devices: state.devices,
          allocations: state.allocations,
          sets: [set],
          images: updated,
          consents: [],
          sessionHistory: state.meta?.sessionHistory || [],
          uploadOriginals: false,
          onlySetIds: [set.setId]
        });
      } catch {
        // Offline / network errors still preserve local IndexedDB approval
      }
    }

    showToast(
      `Approved ${updated.length} photo(s) in ${set.setId} — ready to export.`,
      'pass',
      3500
    );
    return { approvedCount: updated.length };
  } finally {
    done();
  }
}

async function approveMultipleSets(targetSets = [], { includeFlagged = true, includeReshoot = false, buttonEl = null } = {}) {
  const validSets = (targetSets || []).filter((s) => s?.setId && !s.isDraft);
  if (validSets.length === 0) {
    showToast('Select at least one non-draft Set first.', 'info');
    return { approvedCount: 0, approvedSetCount: 0 };
  }

  const plan = planBatchSetApproval(validSets, state.images, { includeFlagged, includeReshoot });
  if (plan.totalToApprove === 0) {
    showToast('No pending photos left to approve across selected Sets.', 'info');
    return { approvedCount: 0, approvedSetCount: 0 };
  }

  const reviewer = state.adminAuth?.authenticated
    ? `Admin (${state.adminAuth.email})`
    : (state.meta?.activeReviewerId || 'Reviewer-1');

  const done = buttonEl ? setButtonLoading(buttonEl, 'Batch Approving…') : () => {};
  startGlobalLoading({
    kind: 'sync',
    title: 'Batch Approving Sets',
    detail: `Approving ${plan.totalToApprove} photo(s) across ${plan.targetSetIds.length} Set(s)…`
  });

  try {
    const targetImgIdSet = new Set(plan.targetImageIds);
    const updated = state.images
      .filter((im) => im && targetImgIdSet.has(im.id))
      .map((im) => ({
        ...im,
        qaStatus: 'Internally Approved',
        qcStatus: 'Pass',
        qaReviewerId: reviewer,
        collectorEscalatedToQa: false,
        reshootReason: null,
        revision: (Number(im.revision) || 1) + 1
      }));

    await db.updateImagesBatch(updated);
    await refreshData();

    for (const sid of plan.targetSetIds) {
      state.selectedExportSetIds.add(sid);
      state.selectedQaSetIds.delete(sid);
    }

    const pushedSetObjs = validSets.filter((s) => plan.targetSetIds.includes(s.setId));
    const supaCfg = state.meta?.supabaseConfig || {};
    if (supaCfg.url && supaCfg.anonKey && navigator.onLine) {
      try {
        await pushWorkspaceToSupabase({
          url: supaCfg.url,
          anonKey: supaCfg.anonKey,
          workspaceId: supaCfg.workspaceId || 'default',
          campaign: state.meta?.campaign,
          governance: state.meta?.governance,
          meta: state.meta,
          devices: state.devices,
          allocations: state.allocations,
          sets: pushedSetObjs,
          images: updated,
          consents: [],
          sessionHistory: state.meta?.sessionHistory || [],
          uploadOriginals: false,
          onlySetIds: plan.targetSetIds
        });
      } catch {
        // Local IndexedDB QA decisions remain preserved if cloud sync fails
      }
    }

    showToast(
      `Batch approved ${updated.length} photo(s) across ${plan.targetSetIds.length} Set(s) — ready to export.`,
      'pass',
      4000
    );
    return { approvedCount: updated.length, approvedSetCount: plan.targetSetIds.length };
  } finally {
    finishGlobalLoading();
    done();
  }
}

async function batchUpdateSelectedPhotosInSet(
  set,
  photoIds = [],
  { qaStatus = 'Internally Approved', reshootReason = '', buttonEl = null } = {}
) {
  if (!set?.setId) return { updatedCount: 0 };
  const idSet = new Set((photoIds || []).filter(Boolean));
  const targets = state.images.filter(
    (im) => im && im.setId === set.setId && idSet.has(im.id) && !isImageSuperseded(im) && !im.isTestFixture
  );
  if (targets.length === 0) {
    showToast('Select at least one photo first.', 'info');
    return { updatedCount: 0 };
  }

  const reviewer = state.adminAuth?.authenticated
    ? `Admin (${state.adminAuth.email})`
    : (state.meta?.activeReviewerId || 'Reviewer-1');

  const done = buttonEl
    ? setButtonLoading(buttonEl, qaStatus === 'Internally Approved' ? 'Approving…' : 'Updating…')
    : () => {};
  try {
    const updated = targets.map((im) => ({
      ...im,
      qaStatus,
      qcStatus: qaStatus === 'Internally Approved' ? 'Pass' : 'Needs Re-shoot',
      qaReviewerId: reviewer,
      collectorEscalatedToQa: false,
      reshootReason: qaStatus === 'Needs Reshoot' ? (reshootReason || 'Reshoot requested by Admin QA') : null,
      revision: (Number(im.revision) || 1) + 1
    }));

    await db.updateImagesBatch(updated);
    for (const pid of idSet) state.selectedPhotoIds.delete(pid);
    await refreshData();
    if (qaStatus === 'Internally Approved' && !set.isDraft) {
      state.selectedExportSetIds.add(set.setId);
    }

    const supaCfg = state.meta?.supabaseConfig || {};
    if (supaCfg.url && supaCfg.anonKey && navigator.onLine) {
      try {
        await pushWorkspaceToSupabase({
          url: supaCfg.url,
          anonKey: supaCfg.anonKey,
          workspaceId: supaCfg.workspaceId || 'default',
          campaign: state.meta?.campaign,
          governance: state.meta?.governance,
          meta: state.meta,
          devices: state.devices,
          allocations: state.allocations,
          sets: [set],
          images: updated,
          consents: [],
          sessionHistory: state.meta?.sessionHistory || [],
          uploadOriginals: false,
          onlySetIds: [set.setId]
        });
      } catch {
        // Local IndexedDB QA decisions remain preserved if cloud sync fails
      }
    }

    showToast(
      qaStatus === 'Internally Approved'
        ? `Batch approved ${updated.length} photo(s) ✓`
        : `Requested reshoot for ${updated.length} photo(s).`,
      qaStatus === 'Internally Approved' ? 'pass' : 'warn',
      3500
    );
    return { updatedCount: updated.length };
  } finally {
    done();
  }
}

async function collectRawFilesForExport(targetImages = [], { onProgress = null } = {}) {
  const ids = (targetImages || []).map((i) => i.id).filter(Boolean);
  const [rawMap, heicMap] = await Promise.all([
    db.getRawFilesMap(ids),
    db.getHeicOriginalsMap(ids)
  ]);

  const missing = (targetImages || []).filter(
    (i) => i?.id && !isImageSuperseded(i) && !i.isTestFixture && !rawMap.has(i.id)
  );

  for (let idx = 0; idx < missing.length; idx++) {
    const img = missing[idx];
    if (onProgress) {
      onProgress({
        current: idx,
        total: missing.length,
        fileName: img.deliveryFileName || img.originalFileName || img.id
      });
    }
    const buf = await ensureLocalOriginalBuffer(img);
    if (buf) {
      rawMap.set(img.id, buf);
    }
  }

  const remainingMissing = missing.filter((i) => !rawMap.has(i.id)).length;
  return {
    rawBuffersByImageId: rawMap,
    heicOriginalsByImageId: heicMap,
    missingCount: remainingMissing
  };
}

async function quickExportSetsFiles(setsSubset, { format = 'zip', label = '', buttonEl = null } = {}) {
  const validSets = (setsSubset || []).filter((s) => {
    if (!s || s.isDraft) return false;
    return state.images.some((i) => i.setId === s.setId && !isImageSuperseded(i) && !i.isTestFixture);
  });

  if (validSets.length === 0) {
    showToast('Select at least one non-draft Set with imported photos to export.', 'warn');
    return;
  }

  const imgMap = getImagesBySetMap();
  const conMap = getConsentsBySetMap();
  const dateStamp = new Date().toISOString().slice(0, 10);
  const singleFolder = validSets.length === 1 ? computeSetFolderName(validSets[0]) : '';

  const done = buttonEl ? setButtonLoading(buttonEl, format === 'xlsx' ? 'Generating Excel…' : 'Exporting ZIP…') : () => {};
  startGlobalLoading({
    kind: 'export',
    title: format === 'xlsx' ? 'Generating Delivery Excel' : `Exporting ${label || `${validSets.length} Set(s)`}`,
    current: 0,
    total: validSets.length,
    detail: format === 'xlsx' ? 'Compiling metadata rows…' : 'Preparing original .JPG files…'
  });

  try {
    if (format === 'xlsx') {
      let imageRows = buildManifestRows({
        sets: validSets,
        imagesBySetId: imgMap,
        devices: state.devices,
        excludeNonDeliverable: true
      });
      if (imageRows.length === 0) {
        imageRows = buildManifestRows({
          sets: validSets,
          imagesBySetId: imgMap,
          devices: state.devices,
          excludeNonDeliverable: false
        });
      }
      if (imageRows.length === 0) {
        showToast('No image rows found to include in Excel.', 'warn');
        return;
      }
      const xlsxBytes = buildDeliveryManifestXlsx({ imageRows, devices: state.devices });
      const fileName = singleFolder
        ? `${singleFolder}_Manifest.xlsx`
        : `ACES_Delivery_Manifest_${dateStamp}.xlsx`;
      triggerDownload(xlsxBytes, fileName, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      showToast(`Downloaded ${fileName} (${imageRows.length} rows).`, 'pass', 4000);
      return;
    }

    const setIdSet = new Set(validSets.map((s) => s.setId));
    const targetImgs = state.images.filter(
      (i) => setIdSet.has(i.setId) && !isImageSuperseded(i) && !i.isTestFixture
    );

    const { rawBuffersByImageId, heicOriginalsByImageId, missingCount } = await collectRawFilesForExport(
      targetImgs,
      {
        onProgress: ({ current, total, fileName }) => {
          updateGlobalLoading({
            current,
            total: Math.max(1, total),
            detail: `Fetching cloud original: ${fileName}`
          });
        }
      }
    );

    updateGlobalLoading({
      current: validSets.length,
      total: validSets.length,
      detail: 'Packaging untouched .JPGs & Delivery_Manifest.xlsx…'
    });

    const pkg = buildDeliveryPackageZip({
      sets: validSets,
      imagesBySetId: imgMap,
      rawBuffersByImageId,
      heicOriginalsByImageId,
      consentsBySetId: conMap,
      devices: state.devices
    });

    if (pkg.stats.jpegCount === 0 && pkg.stats.heicCount === 0) {
      showToast('Original photo files are not cached locally yet. Click Refresh Cloud Uploads first.', 'warn', 5000);
      return;
    }

    const zipBytes = pkg.toUint8Array();
    const fileName = singleFolder
      ? `${singleFolder}_Export.zip`
      : `ACES_Export_${validSets.length}Sets_${dateStamp}.zip`;
    triggerDownload(zipBytes, fileName, 'application/zip');
    showToast(
      `Downloaded ${fileName} (${pkg.stats.jpegCount} JPGs${missingCount > 0 ? `, ${missingCount} cloud-only skipped` : ''}).`,
      missingCount > 0 ? 'warn' : 'pass',
      4500
    );
  } catch (err) {
    showToast(err.message, 'danger', 5000);
  } finally {
    finishGlobalLoading();
    done();
  }
}

function openQuickExportModal(defaultSets = null) {
  const imgMap = getImagesBySetMap();
  const conMap = getConsentsBySetMap();

  const exportable = state.sets
    .filter((s) => !s.isDraft && (imgMap.get(s.setId) || []).some((i) => !isImageSuperseded(i) && !i.isTestFixture))
    .map((s) => {
      const sImgs = imgMap.get(s.setId) || [];
      const sCons = conMap.get(s.setId) || [];
      const qaSummary = computeAdminSetQaSummary(s, sImgs, sCons);
      return { set: s, qaSummary, folderName: qaSummary.workflow.validation.folderName };
    });

  const approvedSetIds = exportable.filter((x) => x.qaSummary.setApproved).map((x) => x.set.setId);
  const readySetIds = exportable.filter((x) => x.qaSummary.workflow.validation.ready).map((x) => x.set.setId);
  const selectedIds = new Set(
    defaultSets && defaultSets.length > 0
      ? defaultSets.map((s) => s.setId)
      : (approvedSetIds.length > 0 ? approvedSetIds : exportable.map((x) => x.set.setId))
  );

  const renderModal = () => {
    const selectedItems = exportable.filter((x) => selectedIds.has(x.set.setId));
    const totalJpgs = selectedItems.reduce((sum, x) => sum + x.qaSummary.exportableCount, 0);

    openModal(`
      <div class="section-header">
        <div>
          <h2 class="section-title">Quick Export Files &amp; Manifest</h2>
          <p class="section-subtitle">Downloads untouched raw .JPG folders, Consent PNG/JSONs &amp; 2-sheet Delivery_Manifest.xlsx (auto-fetches cloud originals if needed)</p>
        </div>
        <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
      </div>

      ${exportable.length === 0 ? `
        <div class="empty-state" style="padding:20px 12px;">
          <p style="margin:0; font-weight:600;">No non-draft Sets with photos available yet.</p>
        </div>
      ` : `
        <div class="row-gap" style="margin-bottom:10px;">
          <button id="btn-qe-preset-approved" class="btn btn-pass btn-sm" type="button" ${approvedSetIds.length === 0 ? 'disabled' : ''}>Approved Sets (${approvedSetIds.length})</button>
          <button id="btn-qe-preset-ready" class="btn btn-secondary btn-sm" type="button" ${readySetIds.length === 0 ? 'disabled' : ''}>Ready Sets (${readySetIds.length})</button>
          <button id="btn-qe-preset-all" class="btn btn-secondary btn-sm" type="button">All With Photos (${exportable.length})</button>
        </div>

        <div class="stack-sm" style="max-height:260px; overflow-y:auto; padding-right:2px;">
          ${exportable.map(({ set, qaSummary, folderName }) => `
            <label style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:9px 11px; border:1px solid var(--border); border-radius:10px; background:var(--surface-subtle); cursor:pointer;">
              <span style="display:flex; align-items:center; gap:9px; min-width:0;">
                <input type="checkbox" data-qe-set="${esc(set.setId)}" ${selectedIds.has(set.setId) ? 'checked' : ''}>
                <span style="min-width:0;">
                  <div class="mono" style="font-weight:700; font-size:0.84rem; word-break:break-all;">${esc(folderName)}</div>
                  <div style="font-size:0.74rem; color:var(--ink-secondary);">${qaSummary.approvedCount}/${qaSummary.totalPhotos} approved • ${qaSummary.exportableCount} deliverable JPG(s)</div>
                </span>
              </span>
              <span class="badge ${qaSummary.setApproved ? 'badge-pass' : (qaSummary.unresolvedFlaggedCount > 0 ? 'badge-warn' : 'badge-info')}">${esc(qaSummary.stageLabel)}</span>
            </label>
          `).join('')}
        </div>

        <div class="row-gap" style="justify-content:space-between; margin-top:14px; padding-top:12px; border-top:1px solid var(--border);">
          <button id="btn-qe-open-delivery" class="btn btn-ghost btn-sm" type="button">Encrypted Client Delivery →</button>
          <div class="row-gap">
            <button id="btn-qe-download-xlsx" class="btn btn-secondary btn-sm" type="button" ${selectedItems.length === 0 ? 'disabled' : ''}>Excel Only (.xlsx)</button>
            <button id="btn-qe-download-zip" class="btn btn-primary" type="button" ${selectedItems.length === 0 ? 'disabled' : ''}>
              Download ZIP (${selectedItems.length} Set${selectedItems.length === 1 ? '' : 's'} • ${totalJpgs} JPGs)
            </button>
          </div>
        </div>
      `}
    `);

    document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-qe-preset-approved')?.addEventListener('click', () => {
      selectedIds.clear();
      approvedSetIds.forEach((id) => selectedIds.add(id));
      renderModal();
    });
    document.getElementById('btn-qe-preset-ready')?.addEventListener('click', () => {
      selectedIds.clear();
      readySetIds.forEach((id) => selectedIds.add(id));
      renderModal();
    });
    document.getElementById('btn-qe-preset-all')?.addEventListener('click', () => {
      exportable.forEach((x) => selectedIds.add(x.set.setId));
      renderModal();
    });
    modalPanel.querySelectorAll('[data-qe-set]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) selectedIds.add(chk.dataset.qeSet);
        else selectedIds.delete(chk.dataset.qeSet);
        renderModal();
      });
    });
    document.getElementById('btn-qe-open-delivery')?.addEventListener('click', () => {
      closeModal();
      state.exportSubTab = 'delivery';
      setActiveTab('devices-export');
    });
    document.getElementById('btn-qe-download-xlsx')?.addEventListener('click', async (e) => {
      const targetSets = exportable.filter((x) => selectedIds.has(x.set.setId)).map((x) => x.set);
      await quickExportSetsFiles(targetSets, { format: 'xlsx', buttonEl: e.currentTarget });
    });
    document.getElementById('btn-qe-download-zip')?.addEventListener('click', async (e) => {
      const targetSets = exportable.filter((x) => selectedIds.has(x.set.setId)).map((x) => x.set);
      await quickExportSetsFiles(targetSets, { format: 'zip', buttonEl: e.currentTarget });
    });
  };

  renderModal();
}

async function openFullImagePreviewModal(set, img) {
  if (!img) return;
  const isAdmin = getRole() === 'admin';
  const folderName = set ? computeSetFolderName(set) : img.setId;
  const cachedThumb = state.thumbnails.get(img.id) || '';
  state.lightboxZoom = 1;

  modalBackdrop.classList.remove('hidden');
  modalPanel.className = 'modal-panel modal-lightbox';
  modalPanel.innerHTML = `
    <div class="section-header" style="margin-bottom: 10px;">
      <div style="min-width:0;">
        <h2 class="section-title mono" style="color:#F8FAFC; font-size:0.96rem; word-break:break-all;">
          ${esc(folderName)}/${esc(img.deliveryFileName || img.originalFileName || img.id)}
        </h2>
        <p class="section-subtitle" style="color:#94A3B8;">
          Original: ${esc(img.originalFileName)} • ${formatBytes(img.byteLength)} • EXIF: ${esc(img.exif?.status || 'Unknown')}
        </p>
      </div>
      <div class="row-gap">
        <button id="btn-lb-zoom-fit" class="btn btn-secondary btn-sm" type="button">Fit</button>
        <button id="btn-lb-zoom-100" class="btn btn-secondary btn-sm" type="button">100%</button>
        <button id="btn-lb-zoom-200" class="btn btn-secondary btn-sm" type="button">200%</button>
        <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button" style="color:#E2E8F0;">Close</button>
      </div>
    </div>

    <div id="lb-stage" class="lightbox-stage">
      <div id="lb-loading-pill" class="lightbox-loading-pill">
        <span class="spinner spinner-sm" aria-hidden="true"></span>
        <span>Loading full resolution…</span>
      </div>
      ${cachedThumb
        ? `<img id="lb-img" src="${cachedThumb}" alt="${esc(img.originalFileName)}">`
        : `<div id="lb-loading" class="loupe-loading-state"><span class="spinner spinner-lg" aria-hidden="true"></span><span>Downloading original photo…</span></div>`
      }
    </div>

    <div style="margin-top: 10px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px;">
      <div style="font-size:0.78rem; color:#CBD5E1;">
        <span class="badge ${img.qaStatus === 'Internally Approved' ? 'badge-pass' : (isImageRejectedOrHeld(img) ? 'badge-danger' : 'badge-warn')}">${esc(img.qaStatus || 'Awaiting QA')}</span>
        <span class="mono" style="margin-left:8px;">${esc(img.tf || '?')}_${esc(img.imageType || 'Untagged')}${img.bokehStrength ? '_' + esc(img.bokehStrength) : ''}</span>
        • ${esc(img.exif?.make || '')} ${esc(img.exif?.model || '')}
        ${img.exif?.aperture ? `• ${esc(img.exif.aperture)}` : ''}
        ${img.exif?.exposureTime ? `• ${esc(img.exif.exposureTime)}` : ''}
        ${img.exif?.iso ? `• ISO ${esc(img.exif.iso)}` : ''}
        ${img.sha256 ? `• SHA ${esc(img.sha256.slice(0, 10))}` : ''}
      </div>

      <div class="row-gap">
        <button id="btn-lb-download" class="btn btn-secondary btn-sm" type="button">Download Raw .JPG</button>
        ${isAdmin ? `
          <button id="btn-lb-loupe" class="btn btn-secondary btn-sm" type="button">Open in Split Loupe</button>
          <button id="btn-lb-approve" class="btn btn-pass btn-sm" type="button">Approve QA</button>
          <button id="btn-lb-hold" class="btn btn-warn btn-sm" type="button">Hold</button>
          <button id="btn-lb-reshoot" class="btn btn-danger btn-sm" type="button">Request Reshoot</button>
        ` : ''}
      </div>
    </div>

    ${img.aiAnalysis ? `
      <div class="ai-card-dark">
        <strong>Gemini AI (${esc(img.aiAnalysis.model || 'gemini-3.5-flash-lite')}, ${Math.round((Number(img.aiAnalysis.confidence) || 0.75) * 100)}%):</strong>
        ${esc(img.aiAnalysis.rationale || '')}
      </div>
    ` : ''}
  `;

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  const setZoom = (scale) => {
    const imgEl = document.getElementById('lb-img');
    if (imgEl) imgEl.style.transform = `scale(${scale})`;
  };
  document.getElementById('btn-lb-zoom-fit')?.addEventListener('click', () => setZoom(1));
  document.getElementById('btn-lb-zoom-100')?.addEventListener('click', () => setZoom(1.5));
  document.getElementById('btn-lb-zoom-200')?.addEventListener('click', () => setZoom(2.5));

  document.getElementById('btn-lb-loupe')?.addEventListener('click', () => {
    closeModal();
    state.tab = 'sets';
    state.activeSetId = set ? set.setId : img.setId;
    state.reviewPane.expanded = true;
    state.reviewPane.rightId = img.id;
    render();
  });

  document.getElementById('btn-lb-download')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Preparing…');
    try {
      const rawBuf = await ensureLocalOriginalBuffer(img);
      if (rawBuf) {
        triggerDownload(rawBuf, img.deliveryFileName || img.originalFileName || `${img.id}.jpg`, 'image/jpeg');
      } else {
        showToast('Original binary unavailable.', 'warn');
      }
    } finally {
      restore();
    }
  });

  document.getElementById('btn-lb-approve')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Saving…');
    try {
      await applyAdminQaAction(set, img, 'Internally Approved');
      closeModal();
      showToast('Approved for QA & synced.', 'pass');
      render();
    } finally {
      restore();
    }
  });
  document.getElementById('btn-lb-hold')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Saving…');
    try {
      await applyAdminQaAction(set, img, 'Hold - Review');
      closeModal();
      showToast('Marked Hold - Review & synced.', 'warn');
      render();
    } finally {
      restore();
    }
  });
  document.getElementById('btn-lb-reshoot')?.addEventListener('click', async (e) => {
    const reason = prompt('Reshoot reason for collector:') || 'Reshoot requested by Admin';
    const restore = setButtonLoading(e.currentTarget, 'Saving…');
    try {
      await applyAdminQaAction(set, img, 'Needs Reshoot', reason);
      closeModal();
      showToast('Reshoot requested & synced.', 'warn');
      render();
    } finally {
      restore();
    }
  });

  // Load full-resolution untouched image in background cleanly
  const fullBuf = await ensureLocalOriginalBuffer(img);
  if (fullBuf && !modalBackdrop.classList.contains('hidden')) {
    const objUrl = URL.createObjectURL(new Blob([fullBuf], { type: 'image/jpeg' }));
    state.lightboxObjectUrls.push(objUrl);
    const stage = document.getElementById('lb-stage');
    if (stage) {
      stage.innerHTML = `<img id="lb-img" src="${objUrl}" alt="${esc(img.originalFileName)}">`;
    }
  } else if (!modalBackdrop.classList.contains('hidden')) {
    document.getElementById('lb-loading-pill')?.remove();
    if (!cachedThumb) {
      const stage = document.getElementById('lb-stage');
      if (stage) {
        stage.innerHTML = `<div style="color:#FCA5A5; font-size:0.86rem;">Image binary not found in Supabase Storage or local cache.</div>`;
      }
    }
  }
}

function openAdminLoginModal() {
  openModal(`
    <div class="section-header">
      <div class="row-gap">
        <aces-logo size="42" animate="none" wordmark="hide" label="ACES Intelligence"></aces-logo>
        <div>
          <h2 class="section-title">Switch Workspace Account</h2>
          <p class="section-subtitle">Sign in as <span class="mono">${esc(ADMIN_EMAIL)}</span> or an employee <span class="mono">@${esc(state.workspaceDomain)}</span> email</p>
        </div>
      </div>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    <div id="admin-login-err" hidden style="margin-bottom:10px; padding:9px 12px; border-radius:9px; background:var(--danger-soft); color:var(--danger); font-size:0.82rem; font-weight:600;"></div>

    <form id="form-admin-login" class="stack-md">
      <div>
        <label class="field-label" for="inp-admin-email">Workspace Email</label>
        <input id="inp-admin-email" class="input" type="email" autocomplete="username" required placeholder="${esc(ADMIN_EMAIL)}" value="${esc(ADMIN_EMAIL)}">
      </div>
      <div>
        <label class="field-label" for="inp-admin-password">Password / Passcode</label>
        <input id="inp-admin-password" class="input" type="password" autocomplete="current-password" placeholder="Enter admin password (required for Admin)">
      </div>
      <div class="row-gap" style="justify-content:flex-end;">
        <button id="btn-cancel-admin-login" class="btn btn-secondary" type="button">Cancel</button>
        <button id="btn-submit-admin-login" class="btn btn-primary" type="submit">Sign In</button>
      </div>
    </form>
  `);

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-cancel-admin-login')?.addEventListener('click', closeModal);

  document.getElementById('form-admin-login')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('admin-login-err');
    const submitBtn = document.getElementById('btn-submit-admin-login');
    const email = document.getElementById('inp-admin-email').value.trim();
    const password = document.getElementById('inp-admin-password').value;

    if (errBox) errBox.hidden = true;
    const restore = setButtonLoading(submitBtn, 'Signing In…');

    const res = await loginWorkspace(email, password, { workspaceDomain: state.workspaceDomain });
    if (!res.ok) {
      restore();
      if (errBox) {
        errBox.textContent = res.error || 'Invalid credentials.';
        errBox.hidden = false;
      }
      return;
    }

    state.adminAuth = {
      authenticated: true,
      role: res.role,
      email: res.email,
      displayName: res.displayName,
      mode: res.mode
    };
    state.adminPreviewAsCollector = false;
    state.activeSetId = null;

    if (res.role === 'admin') {
      if (!state.meta?.activeReviewerId || state.meta.activeReviewerId === 'Reviewer-1') {
        await db.setMetaKey('activeReviewerId', `Admin (${res.email})`);
        await refreshData();
      }
      closeModal();
      showToast(`Signed in as Admin (${res.email}). Syncing cloud uploads…`, 'pass');
      setActiveTab('dashboard');
      await pullFromSupabaseAndHydrate({ silent: true });
    } else {
      const resolvedName = res.displayName || deriveDisplayNameFromEmail(res.email);
      await db.setMetaKey('activeCollectorEmail', res.email);
      await db.setMetaKey('activeCollectorId', resolvedName);
      await refreshData();
      closeModal();
      showToast(`Signed in as ${resolvedName} (${res.email}).`, 'pass');
      setActiveTab('capture');
    }
  });
}

function openAdminAccountModal() {
  openModal(`
    <div class="section-header">
      <div>
        <h2 class="section-title">Admin Session Active</h2>
        <p class="section-subtitle">Signed in as <strong class="mono">${esc(state.adminAuth?.email || ADMIN_EMAIL)}</strong> (${esc(state.adminAuth?.mode === 'server' ? 'Server session' : 'Workspace session')})</p>
      </div>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    <div class="stack-sm">
      <div style="padding:11px 12px; border-radius:10px; background:var(--pass-soft); color:var(--pass); font-size:0.82rem; font-weight:600;">
        Full access unlocked: Admin Cloud Image Gallery, Submissions &amp; Devices Ledger, QA Sign-Off, Client Exports &amp; Supabase Sync.
      </div>
      <div class="row-gap" style="justify-content:flex-end; margin-top:8px;">
        <button id="btn-admin-pull-now" class="btn btn-secondary" type="button">Pull Cloud Uploads Now</button>
        <button id="btn-admin-logout" class="btn btn-danger" type="button">Sign Out</button>
      </div>
    </div>
  `);

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-admin-pull-now')?.addEventListener('click', async () => {
    closeModal();
    await pullFromSupabaseAndHydrate({ silent: false });
  });
  document.getElementById('btn-admin-logout')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Signing Out…');
    try {
      state.adminAuth = await logoutAdmin();
      state.adminPreviewAsCollector = false;
      state.activeSetId = null;
      closeModal();
      showToast('Signed out to Workspace Login.', 'info');
      render();
    } finally {
      restore();
    }
  });
}

function openEmployeeAccountModal() {
  const ident = getSignedInIdentity();
  const activeDev = getDeviceDisplayLabel(state.meta?.defaultDeviceId || state.newSetDraft.deviceId || state.devices[0]?.deviceId);
  const myEmail = ident.email || state.adminAuth?.email || '';
  const mySetCount = state.sets.filter(
    (s) => !myEmail || (s.submittedByEmail || s.createdByEmail || '').toLowerCase() === myEmail.toLowerCase()
  ).length;

  openModal(`
    <div class="section-header">
      <div>
        <h2 class="section-title">Employee Workspace Account</h2>
        <p class="section-subtitle"><strong class="mono">${esc(myEmail)}</strong> (${esc(state.adminAuth?.mode === 'server' ? 'Server session' : 'Workspace session')})</p>
      </div>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    <div class="stack-sm">
      <div style="padding:11px 12px; border-radius:10px; background:var(--accent-soft); border:1px solid #BFDBFE; font-size:0.82rem; color:#1E3A8A;">
        <div><strong>Signed-in Collector:</strong> ${esc(ident.name)} (<span class="mono">${esc(myEmail)}</span>)</div>
        <div style="margin-top:4px;"><strong>Active Smartphone:</strong> ${esc(activeDev)}</div>
        <div style="margin-top:4px;"><strong>Attributed Sets:</strong> ${mySetCount} Set(s) on this workspace</div>
      </div>
      <div class="row-gap" style="justify-content:flex-end; margin-top:8px;">
        <button id="btn-emp-open-profile" class="btn btn-secondary" type="button">Edit Profile &amp; Device</button>
        <button id="btn-emp-logout" class="btn btn-danger" type="button">Sign Out</button>
      </div>
    </div>
  `);

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-emp-open-profile')?.addEventListener('click', () => {
    closeModal();
    openSettingsModal();
  });
  document.getElementById('btn-emp-logout')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Signing Out…');
    try {
      state.adminAuth = await logoutAdmin();
      state.adminPreviewAsCollector = false;
      state.activeSetId = null;
      closeModal();
      showToast('Signed out to Workspace Login.', 'info');
      render();
    } finally {
      restore();
    }
  });
}

async function runGeminiCheckOnImage(
  set,
  img,
  { silent = false, insideBatch = false, preserveUserSlotTag = false } = {}
) {
  if (!img) return { ok: false, error: 'Image missing.' };
  const fileLabel = img.originalFileName || img.id;
  if (!insideBatch) {
    state.aiBusy = true;
    startAiProgress({
      title: 'Gemini AI Checking Photo',
      detail: fileLabel,
      total: 1,
      current: 1,
      phase: 'Preparing preview…',
      imageIds: [img.id]
    });
  } else {
    updateAiProgress({ activeImageId: img.id, detail: fileLabel, phase: 'Preparing preview…' });
  }

  try {
    const buf = await ensureLocalOriginalBuffer(img);
    if (!buf) {
      if (!silent) showToast('Original binary unavailable locally or in Supabase Storage.', 'warn');
      return { ok: false, error: 'Original binary unavailable.' };
    }

    const preview = await createAiPreviewBase64(buf, img.exif?.format === 'HEIC' ? 'image/heic' : 'image/jpeg', 1024);
    updateAiProgress({ phase: 'Analyzing with Gemini Vision…', detail: fileLabel, activeImageId: img.id });

    const aiRes = await analyzeImageWithGemini({
      imageBase64: preview.base64,
      mimeType: preview.mimeType,
      setContext: set || {},
      exifSummary: img.exif || {},
      model: state.geminiModel || state.meta?.aiConfig?.model || 'gemini-3.5-flash-lite'
    });

    updateAiProgress({ phase: 'Saving classification…', detail: fileLabel, activeImageId: img.id });
    const updated = applyAiResultToImageRecord(set, img, aiRes, {
      overwriteManual: true,
      model: aiRes.model,
      preserveUserSlotTag
    });
    await db.updateImage(updated);
    await refreshData();

    if (!silent) {
      const confPct = Math.round((Number(updated.aiAnalysis?.confidence) || 0.75) * 100);
      showToast(
        `Gemini AI: ${updated.tf}_${updated.imageType}${updated.bokehStrength ? '_' + updated.bokehStrength : ''} (${confPct}% confidence)${updated.aiAnalysis?.needsManualReview ? ' — Flagged for Review' : ''}`,
        updated.aiAnalysis?.needsManualReview ? 'warn' : 'pass',
        4000
      );
    }
    return { ok: true, image: updated };
  } catch (err) {
    if (err?.configured === false) {
      state.geminiServerEnabled = false;
      if (!silent) {
        showToast('Gemini AI not configured on server: set GEMINI_API_KEY in Vercel Environment Variables.', 'warn', 5500);
      }
      return { ok: false, configured: false, error: err.message };
    }
    if (!silent) showToast(`Gemini AI check failed: ${err.message}`, 'danger', 4500);
    return { ok: false, error: err.message };
  } finally {
    if (!insideBatch) {
      state.aiBusy = false;
      finishAiProgress();
    }
  }
}

async function runGeminiCheckBatch(items, { label = 'Batch', preserveUserSlotTag = false } = {}) {
  if (!items || items.length === 0) {
    showToast('No eligible photos to check with Gemini AI.', 'info');
    return { checked: 0, cancelled: false, unconfigured: false };
  }
  state.aiBusy = true;
  state.aiCancelRequested = false;
  let checked = 0;
  let flagged = 0;
  let unconfigured = false;

  startAiProgress({
    title: `Gemini AI Checking ${label}`,
    detail: `0 of ${items.length} photos`,
    current: 0,
    total: items.length,
    phase: 'Starting Gemini Vision…',
    onCancel: () => {
      state.aiCancelRequested = true;
    }
  });

  try {
    for (let i = 0; i < items.length; i++) {
      if (state.aiCancelRequested) break;
      const { set, img } = items[i];
      updateAiProgress({
        current: i + 1,
        total: items.length,
        detail: img.originalFileName || img.id,
        phase: `Analyzing photo ${i + 1} of ${items.length}`,
        activeImageId: img.id
      });
      const res = await runGeminiCheckOnImage(set, img, {
        silent: true,
        insideBatch: true,
        preserveUserSlotTag
      });
      if (res.configured === false) {
        unconfigured = true;
        break;
      }
      if (res.ok) {
        checked++;
        if (res.image?.aiAnalysis?.needsManualReview) flagged++;
      }
    }
  } finally {
    state.aiBusy = false;
    finishAiProgress();
  }

  const cancelled = state.aiCancelRequested;
  state.aiCancelRequested = false;
  await refreshData();
  if (unconfigured) {
    showToast('Gemini AI requires GEMINI_API_KEY in Vercel Environment Variables.', 'warn', 5500);
  } else if (cancelled) {
    showToast(`Gemini AI check stopped (${checked}/${items.length} photo(s) analyzed).`, 'info', 4000);
  } else {
    showToast(
      `Gemini AI checked ${checked}/${items.length} photo(s) in ${label}${flagged > 0 ? ` (${flagged} flagged for manual QA)` : ''}.`,
      flagged > 0 ? 'warn' : 'pass',
      4500
    );
  }
  return { checked, cancelled, unconfigured };
}

async function ensureBatchAiAnalyzed(set, setImages) {
  const activeJpgs = (setImages || []).filter(
    (img) =>
      !isImageSuperseded(img) &&
      !img.isTestFixture &&
      (img.exif?.format === 'JPEG' || (!img.exif?.format && /\.(jpe?g)$/i.test(img.originalFileName || ''))) &&
      imageNeedsCurationAi(img)
  );
  let cancelled = false;
  if (activeJpgs.length > 0 && state.geminiServerEnabled && (typeof navigator === 'undefined' || navigator.onLine)) {
    const batchRes = await runGeminiCheckBatch(
      activeJpgs.map((img) => ({ set, img })),
      { label: `${set.setId} Auto-Curate` }
    );
    cancelled = Boolean(batchRes?.cancelled);
    await refreshData();
  }
  const latestSet = state.sets.find((s) => s.setId === set.setId) || set;
  const latestImages = state.images.filter((i) => i.setId === set.setId);
  return { set: latestSet, setImages: latestImages, cancelled };
}

async function applyCuratedPlanResult(set, setImages, plan, overrides = {}) {
  const curated = buildCuratedRecords(set, setImages, plan, overrides);
  await db.updateSet(curated.updatedSet);
  if (curated.updatedImages.length > 0) {
    await db.updateImagesBatch(curated.updatedImages);
  }
  if (state.activeSetId === curated.updatedSet.setId && curated.summary.sharpRefId) {
    state.reviewPane.leftId = curated.summary.sharpRefId;
  }
  const delRes = await permanentlyDeleteImages(curated.deletedImages, { syncCloud: true });
  await syncCuratedSetMetadataToCloud(curated.updatedSet, curated.updatedImages);
  await refreshData();
  return { curated, delRes };
}

async function openBatchCurateModal(setId, { autoAnalyze = true } = {}) {
  let set = state.sets.find((s) => s.setId === setId);
  if (!set) return;
  let setImages = state.images.filter((i) => i.setId === setId);
  const activeCount = setImages.filter((i) => !isImageSuperseded(i) && !i.isTestFixture).length;
  if (activeCount === 0) {
    showToast('Import photos into this Set first before auto-curating.', 'info');
    return;
  }

  let modalClosedEarly = false;

  if (autoAnalyze) {
    const pendingAiCount = setImages.filter(
      (img) =>
        !isImageSuperseded(img) &&
        !img.isTestFixture &&
        (img.exif?.format === 'JPEG' || (!img.exif?.format && /\.(jpe?g)$/i.test(img.originalFileName || ''))) &&
        imageNeedsCurationAi(img)
    ).length;

    if (!state.geminiServerEnabled && (typeof navigator === 'undefined' || navigator.onLine)) {
      showToast('Gemini AI not configured on server — curating using local metadata & EXIF scores.', 'warn', 4000);
    } else if (typeof navigator !== 'undefined' && !navigator.onLine) {
      showToast('No active connection — curating using existing AI scores & EXIF/quality metrics.', 'info', 4000);
    } else if (pendingAiCount > 0) {
      openModal(`
        <div class="section-header" style="margin-bottom:10px;">
          <div>
            <h2 class="section-title">AI Batch Auto-Curate (${esc(set.setId)})</h2>
            <p class="section-subtitle">Evaluating ${pendingAiCount} unanalyzed photo(s) with Gemini Vision before building the curation plan…</p>
          </div>
          <button id="btn-close-curate-loading" class="btn btn-ghost btn-sm" type="button">Cancel</button>
        </div>
        <div id="modal-ai-loading-host">
          ${renderAiLoadingCardHtml({
            title: `Analyzing ${set.setId}`,
            detail: 'Preparing previews…',
            current: 0,
            total: pendingAiCount,
            phase: 'Starting Gemini Vision…'
          })}
        </div>
      `);
      modalPanel.className = 'modal-panel modal-curate';
      document.getElementById('btn-close-curate-loading')?.addEventListener('click', () => {
        modalClosedEarly = true;
        state.aiCancelRequested = true;
        closeModal();
      });

      const analyzed = await ensureBatchAiAnalyzed(set, setImages);
      set = analyzed.set;
      setImages = analyzed.setImages;
      if (modalClosedEarly || analyzed.cancelled || modalBackdrop.classList.contains('hidden')) {
        return;
      }
    }
  }

  let modalTargetCount = Number(state.meta?.aiConfig?.targetBestPerSet) || TARGET_SET_IMAGES;

  const renderCuratePreview = (customSharpId = null) => {
    const plan = planBatchCuration(set, setImages, { targetCount: modalTargetCount });
    const allFittingJpgs = [
      ...plan.selectedItems,
      ...plan.overflowItems.filter((o) => !o.isExactDuplicate)
    ];
    const activeSharpId = customSharpId && allFittingJpgs.some((c) => c.imageId === customSharpId)
      ? customSharpId
      : (plan.sharpRefItem?.imageId || '');
    const activeSharpItem = allFittingJpgs.find((c) => c.imageId === activeSharpId) || plan.sharpRefItem;
    const defaultDeleteIds = new Set([
      ...plan.offSubjectItems.filter((o) => o.recommendedDelete).map((o) => o.imageId),
      ...plan.overflowItems.filter((o) => o.recommendedDelete).map((o) => o.imageId)
    ]);

    const getThumb = (imgId, fallbackFmt = 'JPG') => {
      const src = state.thumbnails.get(imgId);
      return src
        ? `<img src="${src}" alt="Preview">`
        : `<span>${esc(fallbackFmt)}</span>`;
    };

    openModal(`
      <div class="section-header" style="margin-bottom:10px;">
        <div>
          <h2 class="section-title">AI Batch Auto-Curate &amp; Auto-Name (${esc(set.setId)})</h2>
          <p class="section-subtitle">Auto-selects best Sharp Reference (T01), best variations, client filenames, and off-subject permanent deletions.</p>
        </div>
        <button id="btn-close-curate-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
      </div>

      <div class="stack-md">
        <div class="controls-grid" style="margin-top:0; padding:10px 12px; border:1px solid var(--border); border-radius:11px; background:var(--surface-subtle); align-items:end;">
          <div>
            <div class="field-label">Preview Client Folder Name</div>
            <div class="mono" style="font-weight:800; font-size:0.9rem;">${esc(plan.previewFolderName)}</div>
          </div>
          <div>
            <label class="field-label" for="input-curate-target">Target Best Photos / Batch</label>
            <input id="input-curate-target" class="input input-sm mono" type="number" min="5" max="16" value="${modalTargetCount}" style="max-width:110px;">
          </div>
          <div>
            <label style="display:flex; align-items:center; gap:7px; font-size:0.8rem; font-weight:600; cursor:pointer;">
              <input id="chk-curate-apply-subject" type="checkbox" ${plan.suggestedSetSubject ? 'checked' : ''} ${plan.suggestedSetSubject ? '' : 'disabled'}>
              Auto-set folder Subject (${esc(plan.suggestedSetSubject || 'Unresolved')})
            </label>
          </div>
        </div>

        ${plan.warnings.length > 0 ? `
          <div style="padding:9px 12px; border-radius:10px; background:var(--warn-soft); color:#92400E; font-size:0.79rem; font-weight:600;">
            ${plan.warnings.map((w) => `<div>• ${esc(w)}</div>`).join('')}
          </div>
        ` : ''}

        <section class="curate-section is-sharp-box">
          <div class="row-between" style="margin-bottom:6px;">
            <strong style="font-size:0.88rem; color:#166534;">★ Auto-Selected Sharp Reference (Pinned as T01_Sharp.jpg)</strong>
            ${activeSharpItem ? `<span class="curate-score-pill">Sharpness ${activeSharpItem.sharpnessScore} · Quality ${activeSharpItem.qualityScore}</span>` : ''}
          </div>
          ${allFittingJpgs.length === 0 ? `
            <p style="margin:0; font-size:0.8rem; color:var(--danger);">No fitting delivery .JPG candidates available for Sharp Reference.</p>
          ` : `
            <div class="row-gap" style="align-items:center; flex-wrap:nowrap;">
              <div class="qa-queue-thumb" data-cloud-thumb-slot="${esc(activeSharpItem.imageId)}">
                ${getThumb(activeSharpItem.imageId, activeSharpItem.image?.exif?.format)}
              </div>
              <div style="flex:1; min-width:0;">
                <label class="field-label" for="sel-curate-sharp-ref">Sharp Reference Candidate (Subject Match)</label>
                <select id="sel-curate-sharp-ref" class="select select-sm">
                  ${allFittingJpgs.map((c) => `
                    <option value="${esc(c.imageId)}" ${c.imageId === activeSharpItem.imageId ? 'selected' : ''}>
                      ${esc(c.image?.originalFileName || c.imageId)} (${esc(c.image?.tf || '?')}/${esc(c.image?.imageType || '?')} • S:${c.sharpnessScore} Q:${c.qualityScore})
                    </option>
                  `).join('')}
                </select>
                ${activeSharpItem.image?.imageType !== 'Sharp' ? `
                  <label style="display:flex; align-items:center; gap:6px; margin-top:6px; font-size:0.77rem; font-weight:600; color:#92400E; cursor:pointer;">
                    <input id="chk-curate-promote-sharp" type="checkbox">
                    Promote chosen reference to <span class="mono">T/Sharp</span> (only if scene is actually crisp &amp; sharp)
                  </label>
                ` : ''}
              </div>
            </div>
          `}
        </section>

        <section class="curate-section">
          <div class="row-between">
            <strong style="font-size:0.88rem;">✓ Auto-Selected Best Photos &amp; Auto-Names (${plan.selectedItems.length})</strong>
            <span style="font-size:0.76rem; color:var(--ink-secondary);">Ranked by quality, sharpness, EXIF &amp; blur-type diversity</span>
          </div>
          <div class="curate-grid">
            ${plan.selectedItems.map((it) => {
              const isSharp = it.imageId === activeSharpItem?.imageId;
              return `
                <label class="curate-tile ${isSharp ? 'is-sharp' : ''}">
                  <div class="curate-tile-media" data-cloud-thumb-slot="${esc(it.imageId)}">
                    ${getThumb(it.imageId, it.image?.exif?.format)}
                  </div>
                  <div class="row-between" style="gap:4px;">
                    <span class="mono" style="font-weight:700; word-break:break-all;">${esc(it.previewFileName)}</span>
                    <input type="checkbox" data-curate-keep="${esc(it.imageId)}" checked ${isSharp ? 'disabled' : ''}>
                  </div>
                  <div class="row-gap" style="gap:4px;">
                    ${isSharp ? '<span class="badge badge-sharp-ref" style="font-size:0.63rem; padding:1px 5px;">★ Sharp Ref</span>' : ''}
                    <span class="curate-score-pill">Q:${it.qualityScore} S:${it.sharpnessScore}</span>
                  </div>
                  <div class="curate-reason">${esc(it.reason)}</div>
                </label>
              `;
            }).join('')}
          </div>
        </section>

        ${plan.overflowItems.length > 0 ? `
          <section class="curate-section">
            <div class="row-between">
              <div>
                <strong style="font-size:0.88rem;">⚠ Extra On-Subject &amp; Duplicate Photos (${plan.overflowItems.length})</strong>
                <div style="font-size:0.75rem; color:var(--ink-secondary);">Exact duplicates pre-checked for delete; extras stay kept unless checked for permanent delete.</div>
              </div>
              <button id="btn-curate-trim-extras" class="btn btn-warn btn-sm" type="button">Check All Extras to Delete</button>
            </div>
            <div class="curate-grid">
              ${plan.overflowItems.map((o) => `
                <label class="curate-tile ${o.isExactDuplicate ? 'is-delete' : ''}">
                  <div class="curate-tile-media" data-cloud-thumb-slot="${esc(o.imageId)}">
                    ${getThumb(o.imageId, o.image?.exif?.format)}
                  </div>
                  <div class="mono" style="font-weight:700; word-break:break-all;">${esc(o.image?.originalFileName || o.imageId)}</div>
                  <div class="curate-score-pill">Q:${o.qualityScore} S:${o.sharpnessScore}</div>
                  <div class="curate-reason">${esc(o.reason)}</div>
                  <div style="display:flex; align-items:center; gap:6px; margin-top:auto; font-weight:700; color:${o.protectedFromDelete ? 'var(--warn)' : 'var(--danger)'};">
                    <input type="checkbox" data-curate-del-extra="${esc(o.imageId)}" ${defaultDeleteIds.has(o.imageId) ? 'checked' : ''} ${o.protectedFromDelete ? 'data-protected="1"' : ''}>
                    ${o.protectedFromDelete ? 'QA Protected (opt-in)' : 'Delete permanently'}
                  </div>
                </label>
              `).join('')}
            </div>
          </section>
        ` : ''}

        ${plan.offSubjectItems.length > 0 ? `
          <section class="curate-section is-danger">
            <div class="row-between">
              <div>
                <strong style="font-size:0.88rem; color:#991B1B;">🗑 Photos That Do Not Fit Assigned Subject — Permanent Delete (${plan.offSubjectItems.length})</strong>
                <div style="font-size:0.75rem; color:#7F1D1D;">Removed from BOTH local IndexedDB and Supabase database + Storage when confirmed.</div>
              </div>
            </div>
            <div class="curate-grid">
              ${plan.offSubjectItems.map((o) => {
                const ai = o.image?.aiAnalysis || {};
                const confPct = Math.round((Number(o.confidence) || 0.75) * 100);
                return `
                  <label class="curate-tile is-delete">
                    <div class="curate-tile-media" data-cloud-thumb-slot="${esc(o.imageId)}">
                      ${getThumb(o.imageId, o.image?.exif?.format)}
                    </div>
                    <div class="mono" style="font-weight:700; word-break:break-all;">${esc(o.image?.originalFileName || o.imageId)}</div>
                    <div class="row-gap" style="gap:4px;">
                      <span class="badge badge-danger" style="font-size:0.63rem; padding:1px 5px;">${esc(ai.clientSubject || ai.collectionBucket || (o.isGarbage ? 'Unusable' : 'Off-Subject'))} · ${confPct}%</span>
                    </div>
                    <div class="curate-reason">${esc(o.reason)}</div>
                    <div style="display:flex; align-items:center; gap:6px; margin-top:auto; font-weight:700; color:${o.protectedFromDelete ? '#92400E' : '#991B1B'};">
                      <input type="checkbox" data-curate-del-off="${esc(o.imageId)}" ${defaultDeleteIds.has(o.imageId) ? 'checked' : ''}>
                      ${o.protectedFromDelete ? 'QA Approved (uncheck unless sure)' : 'Delete Permanently'}
                    </div>
                  </label>
                `;
              }).join('')}
            </div>
          </section>
        ` : ''}

        <div class="row-between" style="padding-top:4px;">
          <button id="btn-curate-cancel" class="btn btn-secondary" type="button">Cancel</button>
          <button id="btn-curate-apply" class="btn btn-pass" type="button">
            Apply Auto-Select, Auto-Name &amp; Delete (${defaultDeleteIds.size})
          </button>
        </div>
      </div>
    `);

    modalPanel.className = 'modal-panel modal-curate';
    hydrateMissingRemoteThumbnails(setImages);

    const refreshApplyCount = () => {
      const checkedDel = modalPanel.querySelectorAll('[data-curate-del-extra]:checked, [data-curate-del-off]:checked').length;
      const btn = document.getElementById('btn-curate-apply');
      if (btn) btn.textContent = `Apply Auto-Select, Auto-Name & Delete (${checkedDel})`;
    };

    document.getElementById('btn-close-curate-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-curate-cancel')?.addEventListener('click', closeModal);

    document.getElementById('input-curate-target')?.addEventListener('change', (e) => {
      modalTargetCount = Math.max(5, Math.min(16, Math.round(Number(e.target.value) || TARGET_SET_IMAGES)));
      renderCuratePreview(document.getElementById('sel-curate-sharp-ref')?.value || null);
    });

    document.getElementById('sel-curate-sharp-ref')?.addEventListener('change', (e) => {
      renderCuratePreview(e.target.value);
    });

    document.getElementById('btn-curate-trim-extras')?.addEventListener('click', () => {
      modalPanel.querySelectorAll('[data-curate-del-extra]').forEach((chk) => {
        if (chk.dataset.protected !== '1') chk.checked = true;
      });
      refreshApplyCount();
    });

    modalPanel.querySelectorAll('[data-curate-del-extra], [data-curate-del-off]').forEach((chk) => {
      chk.addEventListener('change', refreshApplyCount);
    });

    document.getElementById('btn-curate-apply')?.addEventListener('click', async () => {
      const applyBtn = document.getElementById('btn-curate-apply');
      const restore = setButtonLoading(applyBtn, 'Curating & Syncing…');
      const chosenRef = document.getElementById('sel-curate-sharp-ref')?.value || activeSharpId || null;
      const promoteSharp = Boolean(document.getElementById('chk-curate-promote-sharp')?.checked);
      const applySubject = Boolean(document.getElementById('chk-curate-apply-subject')?.checked);

      const delIds = [];
      modalPanel.querySelectorAll('[data-curate-del-extra]:checked, [data-curate-del-off]:checked').forEach((chk) => {
        const id = chk.dataset.curateDelExtra || chk.dataset.curateDelOff;
        if (id && id !== chosenRef) delIds.push(id);
      });
      const keepIds = [];
      modalPanel.querySelectorAll('[data-curate-keep]:checked').forEach((chk) => {
        const id = chk.dataset.curateKeep;
        if (id && !delIds.includes(id)) keepIds.push(id);
      });
      if (chosenRef && !keepIds.includes(chosenRef)) keepIds.unshift(chosenRef);

      startGlobalLoading({
        kind: 'sync',
        title: `Applying Curation (${set.setId})`,
        detail: `Naming ${keepIds.length} kept photo(s) & removing ${delIds.length}…`
      });

      try {
        const { curated, delRes } = await applyCuratedPlanResult(set, setImages, plan, {
          selectedSharpRefId: chosenRef,
          keepIds,
          deleteIds: delIds,
          applySetSubject: applySubject,
          promoteSharpRefIfNeeded: promoteSharp
        });
        closeModal();
        showToast(
          `Curated ${curated.summary.folderName}: ${curated.summary.keptCount} photo(s) auto-named & sharp ref set, ${delRes.localDeleted} deleted permanently${delRes.cloudDeleted > 0 ? ` (${delRes.cloudDeleted} removed from cloud)` : ''}.`,
          'pass',
          5200
        );
        if (state.tab === 'sets' && state.activeSetId === set.setId) {
          renderSetWorkspace(set.setId);
        } else {
          render();
        }
      } catch (err) {
        showToast(`Auto-curate failed: ${err.message}`, 'danger', 4500);
        restore();
        refreshApplyCount();
      } finally {
        finishGlobalLoading();
      }
    });
  };

  renderCuratePreview();
}

async function openMultiSetBatchCurateModal(targetSets = []) {
  const validSets = (targetSets || []).filter((s) =>
    state.images.some((i) => i.setId === s.setId && !isImageSuperseded(i) && !i.isTestFixture)
  );
  if (validSets.length === 0) {
    showToast('No Sets with active photos found to auto-curate.', 'info');
    return;
  }
  if (validSets.length === 1) {
    await openBatchCurateModal(validSets[0].setId, { autoAnalyze: true });
    return;
  }

  let modalClosedEarly = false;
  if (state.geminiServerEnabled && (typeof navigator === 'undefined' || navigator.onLine)) {
    const itemsToCheck = [];
    for (const s of validSets) {
      const imgs = state.images.filter(
        (i) =>
          i.setId === s.setId &&
          !isImageSuperseded(i) &&
          !i.isTestFixture &&
          (i.exif?.format === 'JPEG' || (!i.exif?.format && /\.(jpe?g)$/i.test(i.originalFileName || ''))) &&
          imageNeedsCurationAi(i)
      );
      for (const img of imgs) itemsToCheck.push({ set: s, img });
    }
    if (itemsToCheck.length > 0) {
      openModal(`
        <div class="section-header" style="margin-bottom:10px;">
          <div>
            <h2 class="section-title">Multi-Set AI Batch Auto-Curate (${validSets.length} Sets)</h2>
            <p class="section-subtitle">Analyzing ${itemsToCheck.length} unchecked photo(s) with Gemini Vision before building batch curation plans…</p>
          </div>
          <button id="btn-close-multi-loading" class="btn btn-ghost btn-sm" type="button">Cancel</button>
        </div>
        <div id="modal-ai-loading-host">
          ${renderAiLoadingCardHtml({
            title: `Analyzing ${validSets.length} Set(s)`,
            detail: 'Preparing previews…',
            current: 0,
            total: itemsToCheck.length,
            phase: 'Starting Gemini Vision…'
          })}
        </div>
      `);
      modalPanel.className = 'modal-panel modal-curate';
      document.getElementById('btn-close-multi-loading')?.addEventListener('click', () => {
        modalClosedEarly = true;
        state.aiCancelRequested = true;
        closeModal();
      });

      const batchRes = await runGeminiCheckBatch(itemsToCheck, { label: `${validSets.length} Set Batch` });
      await refreshData();
      if (modalClosedEarly || batchRes?.cancelled || modalBackdrop.classList.contains('hidden')) {
        return;
      }
    }
  }

  const targetCount = Number(state.meta?.aiConfig?.targetBestPerSet) || TARGET_SET_IMAGES;
  const bundle = validSets.map((s) => {
    const latestSet = state.sets.find((x) => x.setId === s.setId) || s;
    const latestImgs = state.images.filter((i) => i.setId === s.setId);
    const plan = planBatchCuration(latestSet, latestImgs, { targetCount });
    return { set: latestSet, setImages: latestImgs, plan };
  });

  const deleteCandidates = [];
  for (const entry of bundle) {
    for (const o of entry.plan.offSubjectItems) {
      deleteCandidates.push({ setId: entry.set.setId, kind: 'Off-Subject', item: o });
    }
    for (const d of entry.plan.overflowItems.filter((x) => x.isExactDuplicate)) {
      deleteCandidates.push({ setId: entry.set.setId, kind: 'Exact Duplicate', item: d });
    }
  }
  const preCheckedDeletes = deleteCandidates.filter((x) => x.item.recommendedDelete).map((x) => x.item.imageId);
  const preDelSet = new Set(preCheckedDeletes);

  openModal(`
    <div class="section-header" style="margin-bottom:10px;">
      <div>
        <h2 class="section-title">Multi-Set AI Batch Auto-Curate (${bundle.length} Sets)</h2>
        <p class="section-subtitle">Auto-selects best Sharp Ref (T01), best ${targetCount} photos, folder &amp; filenames per Set, and permanently removes off-subject / duplicate photos.</p>
      </div>
      <button id="btn-close-multi-curate" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    <div class="stack-md">
      <div class="curate-section">
        <strong style="font-size:0.86rem;">Batch Plan Per Set</strong>
        <div class="stack-sm" style="margin-top:8px;">
          ${bundle.map(({ set, plan }) => `
            <div style="padding:8px 10px; border:1px solid var(--border); border-radius:9px; background:#fff; display:flex; flex-wrap:wrap; justify-content:space-between; gap:8px; align-items:center;">
              <div>
                <div class="mono" style="font-weight:800; font-size:0.83rem;">${esc(plan.previewFolderName)}</div>
                <div style="font-size:0.75rem; color:var(--ink-secondary);">
                  ★ Ref: <span class="mono">${esc(plan.sharpRefItem?.image?.originalFileName || 'None')}</span> → <span class="mono">${esc(plan.sharpRefItem?.previewFileName || '—')}</span>
                  • Keeping <strong>${plan.selectedItems.length}</strong> best
                </div>
              </div>
              <div class="row-gap" style="gap:5px;">
                <span class="badge ${plan.offSubjectItems.length > 0 ? 'badge-danger' : 'badge-pass'}">
                  Off-Subject: ${plan.offSubjectItems.length}
                </span>
                ${plan.overflowItems.length > 0 ? `<span class="badge badge-warn">Extras/Dup: ${plan.overflowItems.length}</span>` : ''}
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      ${deleteCandidates.length > 0 ? `
        <section class="curate-section is-danger">
          <strong style="font-size:0.86rem; color:#991B1B;">🗑 Permanent Deletions Across Batch (${deleteCandidates.length})</strong>
          <p style="margin:3px 0 8px; font-size:0.76rem; color:#7F1D1D;">Checked items are permanently deleted from IndexedDB and Supabase DB + Storage.</p>
          <div class="curate-grid">
            ${deleteCandidates.map(({ setId, kind, item }) => {
              const thumb = state.thumbnails.get(item.imageId);
              return `
                <label class="curate-tile is-delete">
                  <div class="curate-tile-media" data-cloud-thumb-slot="${esc(item.imageId)}">
                    ${thumb ? `<img src="${thumb}" alt="Delete preview">` : '<span>JPG</span>'}
                  </div>
                  <div class="mono" style="font-weight:700; word-break:break-all;">${esc(setId)} / ${esc(item.image?.originalFileName || item.imageId)}</div>
                  <span class="badge badge-danger" style="font-size:0.62rem; padding:1px 5px;">${esc(kind)}</span>
                  <div class="curate-reason">${esc(item.reason)}</div>
                  <div style="display:flex; align-items:center; gap:6px; margin-top:auto; font-weight:700; color:#991B1B;">
                    <input type="checkbox" data-multi-curate-del="${esc(item.imageId)}" data-multi-set="${esc(setId)}" ${preDelSet.has(item.imageId) ? 'checked' : ''}>
                    ${item.protectedFromDelete ? 'QA Approved (opt-in)' : 'Delete permanently'}
                  </div>
                </label>
              `;
            }).join('')}
          </div>
        </section>
      ` : `
        <div style="padding:10px 12px; border-radius:10px; background:var(--pass-soft); color:var(--pass); font-size:0.82rem; font-weight:600;">
          ✓ All photos across ${bundle.length} Set(s) fit their assigned subjects! Confirming will auto-select Sharp Refs &amp; auto-name all files.
        </div>
      `}

      <div class="row-between">
        <button id="btn-multi-curate-cancel" class="btn btn-secondary" type="button">Cancel</button>
        <button id="btn-multi-curate-apply" class="btn btn-pass" type="button">
          Apply Batch Curate (${bundle.length} Sets) &amp; Delete (${preDelSet.size})
        </button>
      </div>
    </div>
  `);

  modalPanel.className = 'modal-panel modal-curate';
  hydrateMissingRemoteThumbnails(bundle.flatMap((b) => b.setImages));

  const updateMultiBtn = () => {
    const cnt = modalPanel.querySelectorAll('[data-multi-curate-del]:checked').length;
    const btn = document.getElementById('btn-multi-curate-apply');
    if (btn) btn.textContent = `Apply Batch Curate (${bundle.length} Sets) & Delete (${cnt})`;
  };

  document.getElementById('btn-close-multi-curate')?.addEventListener('click', closeModal);
  document.getElementById('btn-multi-curate-cancel')?.addEventListener('click', closeModal);
  modalPanel.querySelectorAll('[data-multi-curate-del]').forEach((chk) => {
    chk.addEventListener('change', updateMultiBtn);
  });

  document.getElementById('btn-multi-curate-apply')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-multi-curate-apply');
    const restore = setButtonLoading(btn, 'Applying Batch…');
    const delBySet = new Map();
    modalPanel.querySelectorAll('[data-multi-curate-del]:checked').forEach((chk) => {
      const id = chk.dataset.multiCurateDel;
      const sid = chk.dataset.multiSet;
      if (!delBySet.has(sid)) delBySet.set(sid, []);
      delBySet.get(sid).push(id);
    });

    startGlobalLoading({
      kind: 'sync',
      title: `Batch Curating ${bundle.length} Set(s)`,
      detail: 'Applying labels & syncing deletions…',
      total: bundle.length
    });

    let totalKept = 0;
    let totalDeleted = 0;
    let totalCloudDeleted = 0;
    try {
      let sIdx = 0;
      for (const { set, setImages, plan } of bundle) {
        sIdx++;
        updateGlobalLoading({ current: sIdx, total: bundle.length, detail: `Curating ${set.setId} (${sIdx}/${bundle.length})…` });
        const setDelIds = delBySet.get(set.setId) || [];
        const { curated, delRes } = await applyCuratedPlanResult(set, setImages, plan, {
          deleteIds: setDelIds,
          applySetSubject: true
        });
        totalKept += curated.summary.keptCount;
        totalDeleted += delRes.localDeleted;
        totalCloudDeleted += delRes.cloudDeleted;
      }
      closeModal();
      showToast(
        `Batch curated ${bundle.length} Set(s): ${totalKept} kept & auto-named, ${totalDeleted} deleted permanently${totalCloudDeleted > 0 ? ` (${totalCloudDeleted} cloud)` : ''}.`,
        'pass',
        5500
      );
      render();
    } catch (err) {
      showToast(`Multi-set batch curate error: ${err.message}`, 'danger', 4500);
      restore();
      updateMultiBtn();
    } finally {
      finishGlobalLoading();
    }
  });
}

/* ============================================================================
 * VIEW A0: ADMIN OPERATIONS & QA DASHBOARD
 * ========================================================================== */
function renderAdminDashboardView() {
  const campaign = state.meta?.campaign || {};
  const supaCfg = state.meta?.supabaseConfig || {};
  const supaConfigured = Boolean(supaCfg.url && supaCfg.anonKey);
  const pendingSessions = state.meta?.pendingQaUploadSessionIds || [];
  const pendingSets = state.meta?.pendingQaUploadSetIds || [];
  const totalQueuedCount = pendingSessions.length + pendingSets.length;
  const sessions = state.meta?.sessionHistory || [];
  const activeSession = state.meta?.activeSession || null;

  const metrics = computeQuotaMetrics({
    sets: state.sets,
    images: state.images,
    devices: state.devices,
    allocations: state.allocations,
    deliveryRevisions: state.deliveryRevisions,
    campaign,
    zoomPct: state.meta?.zoomTargetPct || 10,
    mode: state.meta?.quotaMode || 'batch',
    approvalBasis: state.meta?.approvalBasis || 'all_eligible'
  });

  const setMap = new Map(state.sets.map((s) => [s.setId, s]));
  const imgMap = getImagesBySetMap();
  const conMap = getConsentsBySetMap();

  const qaSummaryBySetId = new Map();
  let totalUnresolvedFlags = 0;
  let approvedSetsCount = 0;
  for (const s of state.sets) {
    const summary = computeAdminSetQaSummary(s, imgMap.get(s.setId) || [], conMap.get(s.setId) || []);
    qaSummaryBySetId.set(s.setId, summary);
    totalUnresolvedFlags += summary.unresolvedFlaggedCount;
    if (summary.setApproved) approvedSetsCount++;
  }

  const activeImages = state.images.filter((i) => !isImageSuperseded(i) && !i.isTestFixture && setMap.has(i.setId));
  const aiFlaggedItems = activeImages.filter((i) => Boolean(i.aiAnalysis?.needsManualReview));
  const awaitingQaItems = activeImages.filter((i) => !isImageRejectedOrHeld(i) && i.qaStatus !== 'Internally Approved' && i.qcStatus !== 'Pass' && i.qcStatus !== 'Double-Reviewed');
  const secondReviewItems = activeImages.filter((i) => !getSecondReviewState(i).resolved);
  const reshootOrHoldItems = activeImages.filter((i) => isImageRejectedOrHeld(i));
  const uncheckedJpgItems = activeImages
    .filter((i) => !i.aiAnalysis && (i.exif?.format === 'JPEG' || supaConfigured))
    .map((img) => ({ set: setMap.get(img.setId), img }));

  const cleanAwaitingItems = awaitingQaItems.filter((img) => {
    const sum = qaSummaryBySetId.get(img.setId);
    const unresolvedIds = new Set(
      (sum?.unresolvedFlaggedItems || []).map((f) => f.item?.imageId || f.item?.image?.id).filter(Boolean)
    );
    return !unresolvedIds.has(img.id);
  });

  const filterKey = state.qaQueueFilter || 'awaiting';
  let queueItems = awaitingQaItems;
  if (filterKey === 'ai-flagged') queueItems = aiFlaggedItems;
  else if (filterKey === 'second') queueItems = secondReviewItems;
  else if (filterKey === 'reshoot') queueItems = reshootOrHoldItems;

  const gallerySetFilter = state.adminGallerySetFilter || 'all';
  const galleryImages = activeImages.filter((img) => gallerySetFilter === 'all' || img.setId === gallerySetFilter);

  const ledger = buildSubmissionDeviceLedger({
    sets: state.sets,
    images: state.images,
    devices: state.devices,
    sessionHistory: sessions
  });
  const ledgerBySetId = new Map(ledger.submissions.map((sub) => [sub.setId, sub]));
  const empFilter = state.adminSubmissionEmployeeFilter || 'all';
  const devFilter = state.adminSubmissionDeviceFilter || 'all';
  const filteredSubmissions = ledger.submissions.filter((sub) => {
    const empKey = (sub.submitterEmail || sub.submitterName || '').toLowerCase();
    if (empFilter !== 'all' && empKey !== empFilter) return false;
    if (devFilter !== 'all' && sub.deviceId !== devFilter) return false;
    return true;
  });

  const dashSubTab = state.adminDashSubTab || 'review';
  const topShortfalls = [...metrics.bucketRows]
    .sort((a, b) => b.remaining - a.remaining)
    .slice(0, 5);
  const uploadedSessionsCount = sessions.filter((s) => s.uploadedForQa).length;
  const progressPct = metrics.totalTarget > 0
    ? Math.min(100, Number(((metrics.totalImages / metrics.totalTarget) * 100).toFixed(2)))
    : 0;
  const storageQuota = getEffectiveStorageQuota();
  const dashStorageCls = storageQuota.isFull ? 'is-blocked' : (storageQuota.isNearFull ? 'is-warn' : '');
  const dashStorageBadge = storageQuota.isFull
    ? 'badge-danger'
    : (storageQuota.isNearFull ? 'badge-warn' : 'badge-pass');
  const dashStorageLabel = storageQuota.isFull
    ? 'Full — Uploads Stopped'
    : (storageQuota.isNearFull ? `Nearly Full (${storageQuota.usedPct}%)` : `Healthy (${storageQuota.usedPct}%)`);

  viewRoot.innerHTML = `
    ${totalQueuedCount > 0 ? `
      <section class="preflight-banner" style="background: #FEF3C7; border-color: #F59E0B; color: #92400E;">
        <div class="preflight-body">
          <strong>Queued for upload (${pendingSets.length} Set(s), ${pendingSessions.length} session(s)):</strong>
          Originals remain safely in IndexedDB and auto-upload when connectivity is restored.
        </div>
        <button id="btn-dash-retry-qa" class="btn btn-warn btn-sm" type="button" ${storageQuota.isFull ? 'disabled' : ''}>${storageQuota.isFull ? 'Storage Full' : 'Retry Upload Now'}</button>
      </section>
    ` : ''}

    <section class="card" aria-label="Admin QA Console Overview">
      <div class="section-header">
        <div>
          <h2 class="section-title">Admin QA &amp; Export Console</h2>
          <p class="section-subtitle">
            Signed in as <strong class="mono">${esc(state.adminAuth?.email || 'Admin')}</strong>
            • ${metrics.totalSets} Set(s) • ${activeImages.length} active photo(s)
          </p>
        </div>
        <div class="row-gap">
          <button id="btn-admin-refresh-cloud" class="btn btn-secondary btn-sm" type="button" ${supaConfigured ? '' : 'disabled'}>Refresh Cloud</button>
          <button id="btn-admin-quick-export" class="btn btn-primary btn-sm" type="button" ${activeImages.length === 0 ? 'disabled' : ''}>Export Files</button>
          <button id="btn-admin-push-qa" class="btn btn-secondary btn-sm" type="button" ${supaConfigured ? '' : 'disabled'}>Push QA</button>
          <button id="btn-admin-auto-curate" class="btn btn-pass btn-sm" type="button" ${activeImages.length === 0 || state.aiBusy ? 'disabled' : ''}>${state.aiBusy ? 'AI Working…' : 'Auto-Curate'}</button>
        </div>
      </div>

      <div class="dash-kpi-grid" style="margin-bottom: 12px;">
        <div class="dash-kpi-card">
          <div class="dash-kpi-label">Awaiting QA</div>
          <div class="dash-kpi-val">${awaitingQaItems.length}</div>
          <div class="dash-kpi-sub">${secondReviewItems.length} 2nd-review</div>
        </div>
        <div class="dash-kpi-card">
          <div class="dash-kpi-label">Flagged Images</div>
          <div class="dash-kpi-val" style="color:${totalUnresolvedFlags > 0 ? 'var(--warn)' : 'var(--pass)'};">${totalUnresolvedFlags}</div>
          <div class="dash-kpi-sub">${reshootOrHoldItems.length} reshoot/hold • ${aiFlaggedItems.length} AI flag</div>
        </div>
        <div class="dash-kpi-card">
          <div class="dash-kpi-label">Approved Sets</div>
          <div class="dash-kpi-val" style="color:var(--pass);">${approvedSetsCount} <span style="font-size:0.82rem; font-weight:600; color:var(--ink-muted);">/ ${state.sets.length}</span></div>
          <div class="dash-kpi-sub">${metrics.pipeline.internallyApproved} approved photo(s)</div>
        </div>
        <div class="dash-kpi-card">
          <div class="dash-kpi-label">Campaign Target</div>
          <div class="dash-kpi-val">${progressPct}%</div>
          <div class="dash-kpi-sub">${metrics.totalImages.toLocaleString()} / ${metrics.totalTarget.toLocaleString()} target</div>
        </div>
      </div>

      ${supaConfigured ? `
        <div id="dash-storage-card" class="storage-card-box ${dashStorageCls}" style="margin-bottom:12px;">
          <div class="row-between" style="gap:8px;">
            <div style="min-width:0;">
              <div class="row-gap" style="gap:6px; align-items:center;">
                <strong style="font-size:0.84rem;">Cloud Storage</strong>
                <span class="badge ${dashStorageBadge}">${esc(dashStorageLabel)}</span>
              </div>
              <div style="font-size:0.77rem; color:var(--ink-secondary); margin-top:2px;">
                ${esc(formatBytes(storageQuota.effectiveUsedBytes))} / ${esc(formatBytes(storageQuota.limitBytes))} (${esc(formatBytes(storageQuota.remainingBeforeBlockBytes))} left before upload stop)
              </div>
            </div>
            <div class="row-gap">
              <button id="btn-admin-check-storage" class="btn btn-secondary btn-sm" type="button" ${state.storageCheckInFlight ? 'disabled' : ''}>${state.storageCheckInFlight ? 'Checking…' : 'Check Usage'}</button>
              <button id="btn-admin-open-storage" class="btn btn-ghost btn-sm" type="button">Manage Storage</button>
            </div>
          </div>
          <div class="storage-meter-track" aria-hidden="true">
            <div class="storage-meter-fill ${dashStorageCls}" style="width:${Math.min(100, storageQuota.usedPct)}%;"></div>
          </div>
        </div>
      ` : ''}

      <div class="admin-subtab-bar" role="tablist">
        <button type="button" class="subtab-btn ${dashSubTab === 'review' ? 'active' : ''}" data-dash-subtab="review">
          Review &amp; Submissions (${filteredSubmissions.length})
        </button>
        <button type="button" class="subtab-btn ${dashSubTab === 'gallery' ? 'active' : ''}" data-dash-subtab="gallery">
          Photo Gallery (${galleryImages.length})
        </button>
        <button type="button" class="subtab-btn ${dashSubTab === 'sessions' ? 'active' : ''}" data-dash-subtab="sessions">
          Sessions &amp; Shortfalls (${sessions.length})
        </button>
      </div>
    </section>

    ${dashSubTab === 'gallery' ? `
      <section class="card" aria-label="Admin Cloud Image Gallery">
        <div class="section-header">
          <div>
            <h2 class="section-title">Admin Cloud Image Gallery (${galleryImages.length} Photo(s))</h2>
            <p class="section-subtitle">Tap any photo for full resolution, or approve/request reshoot directly</p>
          </div>
          <div class="row-gap">
            <select id="sel-admin-gallery-set" class="select select-sm" style="width:auto; min-width:150px;">
              <option value="all" ${gallerySetFilter === 'all' ? 'selected' : ''}>All Sets (${state.sets.length})</option>
              ${state.sets.map((s) => `<option value="${esc(s.setId)}" ${gallerySetFilter === s.setId ? 'selected' : ''}>${esc(computeSetFolderName(s))}</option>`).join('')}
            </select>
            ${gallerySetFilter !== 'all' ? `<button id="btn-gallery-export-set" class="btn btn-primary btn-sm" type="button">Export Set ZIP</button>` : ''}
          </div>
        </div>

        ${galleryImages.length === 0 ? `
          <div class="empty-state" style="padding:20px 12px;">
            <p style="margin:0; font-weight:600;">No uploaded phone images found yet</p>
            <p style="margin:4px 0 0; font-size:0.8rem;">Click <strong>Refresh Cloud</strong> above to pull remote sets and photos.</p>
          </div>
        ` : `
          <div class="admin-gallery-grid">
            ${galleryImages.map((img) => {
              const set = setMap.get(img.setId);
              const sub = ledgerBySetId.get(img.setId);
              const folder = set ? computeSetFolderName(set) : img.setId;
              const thumb = state.thumbnails.get(img.id);
              const dispName = img.deliveryFileName || img.originalFileName || img.id;
              const imgSub = img.uploadedByEmail || img.uploadedByName || sub?.submitterEmail || sub?.submitterName || 'Unassigned';
              const imgDev = img.exif?.model ? `${img.captureDeviceId || set?.deviceId || 'D01'} (${img.exif.model})` : (sub?.deviceName || set?.deviceId || 'Unknown');
              return `
                <article class="admin-photo-tile">
                  <button type="button" class="admin-photo-preview-btn" data-cloud-thumb-slot="${esc(img.id)}" data-admin-lightbox="${esc(img.id)}" data-admin-set-id="${esc(img.setId)}">
                    ${thumb ? `<img src="${thumb}" alt="${esc(dispName)}">` : thumbPlaceholderHtml(img)}
                    <div class="photo-ai-overlay" data-ai-card-overlay="${esc(img.id)}" hidden>
                      <span class="spinner spinner-sm" aria-hidden="true"></span>
                      <span>AI Checking…</span>
                    </div>
                  </button>
                  <div class="mono" style="font-size:0.75rem; font-weight:700; word-break:break-all;">${esc(folder)} / ${esc(dispName)}</div>
                  <div style="font-size:0.72rem; color:var(--ink-secondary); word-break:break-word;">
                    By <strong>${esc(imgSub)}</strong> • <span class="mono">${esc(imgDev)}</span>
                  </div>
                  <div class="row-gap" style="gap:4px;">
                    <span class="badge ${img.qaStatus === 'Internally Approved' ? 'badge-pass' : (isImageRejectedOrHeld(img) ? 'badge-danger' : 'badge-warn')}">${esc(img.qaStatus || 'Awaiting QA')}</span>
                    <span class="badge badge-info">${esc(img.tf || '?')}_${esc(img.imageType || 'Untagged')}</span>
                    ${img.exif?.status === 'OK' ? '<span class="badge badge-pass">EXIF OK</span>' : ''}
                  </div>
                  <div class="row-gap" style="gap:5px; margin-top:auto;">
                    <button class="btn btn-secondary btn-sm" type="button" data-admin-lightbox="${esc(img.id)}" data-admin-set-id="${esc(img.setId)}">Preview</button>
                    <button class="btn btn-pass btn-sm" type="button" data-admin-approve="${esc(img.id)}">Approve</button>
                    <button class="btn btn-danger btn-sm" type="button" data-admin-reshoot="${esc(img.id)}">Reshoot</button>
                    <button class="btn btn-primary btn-sm" type="button" data-dash-open-loupe="${esc(img.setId)}" data-dash-img-id="${esc(img.id)}">Loupe</button>
                  </div>
                </article>
              `;
            }).join('')}
          </div>
        `}
      </section>
    ` : (dashSubTab === 'sessions' ? `
      ${activeSession ? `
        <section class="card" aria-label="Active Capture Session">
          <div class="section-header" style="margin-bottom:0;">
            <div>
              <h2 class="section-title">Active Session Running</h2>
              <p class="section-subtitle">${esc(activeSession.collectorId)} • ${esc(activeSession.deviceLabel || getDeviceDisplayLabel(activeSession.deviceId))} • ${(activeSession.setIds || []).length} Set(s)</p>
            </div>
            <button id="btn-dash-end-active-session" class="btn btn-danger btn-sm" type="button">End / Discard Session</button>
          </div>
        </section>
      ` : ''}

      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">Recent Collection Sessions (${uploadedSessionsCount} / ${sessions.length} Synced)</h2>
            <p class="section-subtitle">Auto-submitted to Supabase when ending a session (or closed cleanly without empty sets)</p>
          </div>
          <button id="btn-dash-open-quotas" class="btn btn-secondary btn-sm" type="button">Full Quotas</button>
        </div>

        ${sessions.length === 0 ? `
          <div class="empty-state" style="padding: 18px 12px;">
            <p style="margin:0; font-weight:600;">No closed sessions yet</p>
          </div>
        ` : `
          <div class="stack-sm">
            ${sessions.slice(0, 8).map((s) => `
              <div class="session-history-row">
                <div>
                  <div style="font-weight:700; font-size:0.86rem;">
                    ${esc(s.collectorId)}${s.collectorEmail ? ` (<span class="mono">${esc(s.collectorEmail)}</span>)` : ''} • <span class="mono">${esc(s.deviceLabel || getDeviceDisplayLabel(s.deviceId))}</span> • ${esc(BUCKET_MAP[s.collectionBucket]?.label || s.collectionBucket)}
                  </div>
                  <div style="font-size:0.76rem; color:var(--ink-secondary); margin-top:2px;">
                    ${Number(s.setCount) || 0} Set(s) • ${Number(s.imageCount) || 0} Photo(s) • Ended ${esc(formatShortDate(s.endedAt || s.startedAt))}${s.clientDevice ? ` • ${esc(s.clientDevice)}` : ''}
                  </div>
                </div>
                <div class="row-gap">
                  <span class="badge ${s.uploadedForQa ? 'badge-pass' : (s.uploadStatus === 'Retry Needed' ? 'badge-danger' : 'badge-warn')}">
                    ${esc(s.uploadedForQa ? 'Uploaded for QA' : (s.uploadStatus || 'Local Only'))}
                  </span>
                  ${!s.uploadedForQa ? `<button class="btn btn-secondary btn-sm" type="button" data-dash-upload-session="${esc(s.id)}">Upload Now</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>

      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">Top Shortfall Buckets</h2>
            <p class="section-subtitle">Daily Pace required: ${metrics.campaignPace.requiredDailyPace.toLocaleString()}/day • Client Acceptance: ${metrics.pipeline.clientAcceptancePct !== null ? `${metrics.pipeline.clientAcceptancePct}%` : '—'}</p>
          </div>
        </div>

        <div class="stack-sm">
          ${topShortfalls.map((b) => {
            const target = Number(b.targetImages) || 0;
            const count = Number(b.count) || 0;
            const remaining = Number(b.remaining) || 0;
            const pct = target > 0 ? Math.min(100, Number(((count / target) * 100).toFixed(1))) : 0;
            return `
              <div style="padding:10px 12px; border:1px solid var(--border); border-radius:10px; background:var(--surface-subtle);">
                <div class="row-between" style="margin-bottom:5px;">
                  <div>
                    <strong style="font-size:0.86rem;">${esc(b.label)}</strong>
                    <div style="font-size:0.76rem; color:var(--ink-secondary);">${count.toLocaleString()} / ${target.toLocaleString()} (${remaining.toLocaleString()} left)</div>
                  </div>
                  <button class="btn btn-secondary btn-sm" type="button" data-dash-start-bucket="${esc(b.code)}">Create Set</button>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${Math.max(1, pct)}%"></div></div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    ` : `
      ${(() => {
        const pendingSubSetIds = filteredSubmissions
          .filter((sub) => {
            const targetSet = setMap.get(sub.setId);
            const q = qaSummaryBySetId.get(sub.setId);
            return targetSet && !targetSet.isDraft && q && q.pendingCount > 0;
          })
          .map((sub) => sub.setId);
        const selectedDashSets = filteredSubmissions
          .filter((sub) => state.selectedQaSetIds.has(sub.setId))
          .map((sub) => setMap.get(sub.setId))
          .filter((s) => s && !s.isDraft);
        const dashBatchPlan = planBatchSetApproval(selectedDashSets, state.images, {
          includeFlagged: true,
          includeReshoot: false
        });
        return `
      <section class="card" aria-label="Submissions and Devices Used">
        <div class="section-header">
          <div>
            <h2 class="section-title">Submissions &amp; Devices Used (${filteredSubmissions.length})</h2>
            <p class="section-subtitle">Manage flagged photos, batch-approve Sets in 1 click, and export raw files per Set</p>
          </div>
          <div class="row-gap">
            <select id="sel-sub-employee" class="select select-sm" style="width:auto; min-width:165px;">
              <option value="all" ${empFilter === 'all' ? 'selected' : ''}>All Employees (${ledger.byEmployee.length})</option>
              ${ledger.byEmployee.map((emp) => {
                const key = (emp.email || emp.name || '').toLowerCase();
                const label = emp.email ? `${emp.name} (${emp.email})` : emp.name;
                return `<option value="${esc(key)}" ${empFilter === key ? 'selected' : ''}>${esc(label)} · ${emp.setCount}</option>`;
              }).join('')}
            </select>
            <select id="sel-sub-device" class="select select-sm" style="width:auto; min-width:165px;">
              <option value="all" ${devFilter === 'all' ? 'selected' : ''}>All Devices (${ledger.byDevice.length})</option>
              ${ledger.byDevice.map((dev) => `<option value="${esc(dev.deviceId)}" ${devFilter === dev.deviceId ? 'selected' : ''}>${esc(dev.deviceId)} — ${esc(dev.deviceName)} · ${dev.setCount}</option>`).join('')}
            </select>
          </div>
        </div>

        ${ledger.byEmployee.length > 0 ? `
          <div class="employee-summary-grid">
            ${ledger.byEmployee.map((emp) => `
              <div class="employee-chip-card">
                <div style="font-weight:700; font-size:0.84rem;">${esc(emp.name)}</div>
                <div class="mono" style="font-size:0.74rem; color:var(--ink-secondary); word-break:break-all;">${esc(emp.email || 'No email stamped')}</div>
                <div style="font-size:0.75rem; color:var(--ink-secondary);">${emp.setCount} Set(s) (${emp.submittedCount} submitted) • ${emp.photoCount} photo(s)</div>
                <div style="font-size:0.73rem; color:#0369A1; font-weight:600;">Devices: ${esc(emp.devicesUsed.join(', ') || 'None')}</div>
              </div>
            `).join('')}
          </div>
        ` : ''}

        ${filteredSubmissions.length > 0 ? `
          <div class="batch-action-bar" style="margin-bottom: 10px;" aria-label="Dashboard Batch Set Approval Toolbar">
            <div class="row-gap" style="gap:6px;">
              <strong style="font-size:0.8rem;">${selectedDashSets.length} Set(s) selected</strong>
              <button id="btn-batch-select-pending-sets" class="btn btn-ghost btn-sm" type="button" ${pendingSubSetIds.length === 0 ? 'disabled' : ''}>Select All Pending (${pendingSubSetIds.length})</button>
              <button id="btn-batch-clear-sets" class="btn btn-ghost btn-sm" type="button" ${state.selectedQaSetIds.size === 0 ? 'disabled' : ''}>Clear</button>
            </div>
            <div class="row-gap">
              <button id="btn-batch-approve-sets" class="btn btn-pass btn-sm" type="button" ${dashBatchPlan.totalToApprove === 0 ? 'disabled' : ''}>Batch Approve Selected (${dashBatchPlan.totalToApprove} photos)</button>
              <button id="btn-batch-export-sets" class="btn btn-primary btn-sm" type="button" ${selectedDashSets.length === 0 ? 'disabled' : ''}>Batch Export (.zip) (${selectedDashSets.length})</button>
            </div>
          </div>
        ` : ''}

        ${filteredSubmissions.length === 0 ? `
          <div class="empty-state" style="padding:18px 12px;">
            <p style="margin:0; font-weight:600;">No submissions match the selected filters</p>
          </div>
        ` : `
          <div class="submission-ledger-list">
            ${filteredSubmissions.slice(0, 25).map((sub) => {
              const targetSet = setMap.get(sub.setId);
              const devLabel = sub.deviceName && sub.deviceName !== sub.deviceId
                ? `${sub.deviceId} — ${sub.deviceName}`
                : sub.deviceId;
              const qaSum = qaSummaryBySetId.get(sub.setId) || {
                totalPhotos: sub.photoCount,
                approvedCount: sub.approvedCount,
                unresolvedFlaggedCount: 0,
                blockingFlagCount: 0,
                pendingCount: 0,
                exportableCount: 0,
                setApproved: false,
                stage: 'empty',
                stageLabel: 'Awaiting Photos'
              };
              const stageBadgeClass = qaSum.setApproved
                ? 'badge-pass'
                : (qaSum.stage === 'ready-approve'
                    ? 'badge-info'
                    : (qaSum.stage === 'reshoot' ? 'badge-danger' : 'badge-warn'));
              return `
                <div class="submission-ledger-row">
                  <div class="submission-ledger-main">
                    <div class="row-gap" style="gap:6px; align-items:center;">
                      ${!targetSet?.isDraft ? `
                        <label class="set-select-label" aria-label="Select ${esc(sub.setId)}">
                          <input type="checkbox" data-select-qa-set="${esc(sub.setId)}" ${state.selectedQaSetIds.has(sub.setId) ? 'checked' : ''}>
                        </label>
                      ` : ''}
                      <strong class="mono" style="font-size:0.86rem;">${esc(sub.folderName)}</strong>
                      <span class="badge ${stageBadgeClass}">${esc(qaSum.stageLabel)}</span>
                      <span class="badge ${sub.submissionStatus === 'Submitted for QA' ? 'badge-pass' : 'badge-neutral'}">${esc(sub.submissionStatus)}</span>
                    </div>
                    <div style="font-size:0.79rem; color:var(--ink-secondary); margin-top:4px;">
                      Employee: <strong>${esc(sub.submitterName)}</strong>
                      ${sub.submitterEmail ? `(<span class="mono">${esc(sub.submitterEmail)}</span>)` : ''}
                      • ${sub.sharpCount} Sharp + ${sub.blurCount} Blur • QA ${qaSum.approvedCount}/${qaSum.totalPhotos} approved
                      ${qaSum.unresolvedFlaggedCount > 0 ? ` • <strong style="color:var(--warn);">${qaSum.unresolvedFlaggedCount} flagged</strong>` : ''}
                      ${sub.submittedAt ? ` • ${esc(formatShortDate(sub.submittedAt))}` : ''}
                    </div>
                    <div class="row-gap" style="margin-top:6px; gap:6px;">
                      <span class="device-pill">Device: ${esc(devLabel)}</span>
                      ${sub.exifDevices.length > 0 ? `<span class="device-pill ${sub.deviceMismatch ? 'is-warn' : ''}">EXIF Camera: ${esc(sub.exifDevices.join(', '))}${sub.deviceMismatch ? ' (Check Match)' : ''}</span>` : ''}
                      ${sub.clientPlatform ? `<span class="badge badge-info">${esc(sub.clientPlatform)}</span>` : ''}
                    </div>
                  </div>
                  <div class="row-gap">
                    ${qaSum.pendingCount > 0 && !targetSet?.isDraft ? `<button class="btn btn-pass btn-sm" type="button" data-quick-approve-set="${esc(sub.setId)}">Approve Set ✓ (${qaSum.pendingCount})</button>` : ''}
                    ${qaSum.exportableCount > 0 ? `<button class="btn btn-primary btn-sm" type="button" data-quick-export-set="${esc(sub.setId)}">Export ZIP</button>` : ''}
                    <button class="btn btn-secondary btn-sm" type="button" data-open-submission-set="${esc(sub.setId)}">Manage &amp; QA</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </section>
        `;
      })()}

      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">QA Review Queue (${queueItems.length})</h2>
            <p class="section-subtitle">Approve, request reshoot, or manage flagged photos in 1 click</p>
          </div>
          <div class="row-gap">
            ${filterKey === 'awaiting' && cleanAwaitingItems.length > 0 ? `
              <button id="btn-dash-approve-clean" class="btn btn-pass btn-sm" type="button">Approve Clean (${cleanAwaitingItems.length})</button>
            ` : ''}
            <button id="btn-dash-ai-batch" class="btn btn-secondary btn-sm" type="button" ${uncheckedJpgItems.length === 0 || state.aiBusy ? 'disabled' : ''}>
              ${state.aiBusy ? 'AI Checking…' : `AI Check (${Math.min(12, uncheckedJpgItems.length)})`}
            </button>
          </div>
        </div>

        <div class="filter-row" style="margin-bottom: 10px;">
          ${[
            ['awaiting', `Awaiting QA (${awaitingQaItems.length})`],
            ['ai-flagged', `AI Flagged (${aiFlaggedItems.length})`],
            ['second', `2nd Review (${secondReviewItems.length})`],
            ['reshoot', `Reshoot / Hold (${reshootOrHoldItems.length})`]
          ].map(([k, lbl]) => `
            <button class="pill-btn ${filterKey === k ? 'active' : ''}" type="button" data-dash-qa-filter="${k}">${esc(lbl)}</button>
          `).join('')}
        </div>

        ${queueItems.length === 0 ? `
          <div class="empty-state" style="padding: 20px 12px;">
            <p style="margin:0; font-weight:600;">No photos in this QA queue</p>
            <p style="margin:4px 0 0; font-size:0.8rem;">All clean photos handled — switch filter or Export approved Sets above.</p>
          </div>
        ` : `
          <div class="qa-queue-list">
            ${queueItems.slice(0, 15).map((img) => {
              const set = setMap.get(img.setId);
              const folder = computeSetFolderName(set);
              const thumb = state.thumbnails.get(img.id);
              const ai = img.aiAnalysis;
              return `
                <div class="qa-queue-row">
                  <div class="qa-queue-row-main">
                    <div class="qa-queue-thumb" data-cloud-thumb-slot="${esc(img.id)}" data-admin-lightbox="${esc(img.id)}" data-admin-set-id="${esc(img.setId)}" style="cursor:pointer;">
                      ${thumb ? `<img class="qa-queue-thumb" src="${thumb}" alt="${esc(img.originalFileName)}">` : thumbPlaceholderHtml(img)}
                    </div>
                    <div style="min-width:0;">
                      <div class="mono" style="font-weight:700; font-size:0.84rem; word-break:break-all;">${esc(folder)} / ${esc(img.deliveryFileName || img.originalFileName)}</div>
                      <div class="row-gap" style="margin-top:4px;">
                        <span class="badge badge-info">${esc(img.tf || '?')}_${esc(img.imageType || 'Untagged')}</span>
                        <span class="badge ${img.qaStatus === 'Internally Approved' ? 'badge-pass' : (isImageRejectedOrHeld(img) ? 'badge-danger' : 'badge-warn')}">${esc(img.qaStatus || 'Awaiting QA')}</span>
                        ${ai ? `<span class="badge ${ai.needsManualReview ? 'badge-warn' : 'badge-ai'}">AI ${Math.round((Number(ai.confidence) || 0.75) * 100)}%${ai.needsManualReview ? ' · Flag' : ''}</span>` : ''}
                      </div>
                    </div>
                  </div>
                  <div class="row-gap">
                    ${img.qaStatus !== 'Internally Approved' ? `<button class="btn btn-pass btn-sm" type="button" data-admin-approve="${esc(img.id)}">Approve ✓</button>` : ''}
                    <button class="btn btn-danger btn-sm" type="button" data-admin-reshoot="${esc(img.id)}">Reshoot</button>
                    <button class="btn btn-secondary btn-sm" type="button" data-admin-lightbox="${esc(img.id)}" data-admin-set-id="${esc(img.setId)}">Preview</button>
                    <button class="btn btn-secondary btn-sm" type="button" data-open-submission-set="${esc(img.setId)}">Manage Set</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </div>
    `)}
  `;

  viewRoot.querySelectorAll('[data-dash-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.adminDashSubTab = btn.dataset.dashSubtab;
      renderAdminDashboardView();
    });
  });

  document.getElementById('btn-dash-retry-qa')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Retrying…');
    try {
      await retryPendingQaUploads({ silent: false });
      render();
    } finally {
      restore();
    }
  });
  document.getElementById('btn-dash-end-active-session')?.addEventListener('click', openEndSessionModal);
  document.getElementById('btn-dash-open-quotas')?.addEventListener('click', () => setActiveTab('quotas'));
  document.getElementById('btn-admin-open-storage')?.addEventListener('click', () => {
    state.exportSubTab = 'supabase';
    setActiveTab('devices-export');
  });
  document.getElementById('btn-admin-check-storage')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Checking…');
    try {
      await refreshSupabaseStorageStatus({ force: true, silent: false });
      renderAdminDashboardView();
    } finally {
      restore();
    }
  });
  document.getElementById('btn-admin-quick-export')?.addEventListener('click', () => openQuickExportModal());
  document.getElementById('btn-admin-refresh-cloud')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Refreshing…');
    try {
      await pullFromSupabaseAndHydrate({ silent: false });
    } finally {
      restore();
    }
  });

  document.getElementById('sel-admin-gallery-set')?.addEventListener('change', (e) => {
    state.adminGallerySetFilter = e.target.value;
    renderAdminDashboardView();
  });

  document.getElementById('btn-gallery-export-set')?.addEventListener('click', async (e) => {
    const s = setMap.get(state.adminGallerySetFilter);
    if (s) await quickExportSetsFiles([s], { format: 'zip', label: s.setId, buttonEl: e.currentTarget });
  });

  document.getElementById('sel-sub-employee')?.addEventListener('change', (e) => {
    state.adminSubmissionEmployeeFilter = e.target.value;
    renderAdminDashboardView();
  });

  document.getElementById('sel-sub-device')?.addEventListener('change', (e) => {
    state.adminSubmissionDeviceFilter = e.target.value;
    renderAdminDashboardView();
  });

  viewRoot.querySelectorAll('[data-select-qa-set]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const sid = inp.dataset.selectQaSet;
      if (inp.checked) state.selectedQaSetIds.add(sid);
      else state.selectedQaSetIds.delete(sid);
      renderAdminDashboardView();
    });
  });

  document.getElementById('btn-batch-select-pending-sets')?.addEventListener('click', () => {
    for (const sub of filteredSubmissions) {
      const targetSet = setMap.get(sub.setId);
      const q = qaSummaryBySetId.get(sub.setId);
      if (targetSet && !targetSet.isDraft && q && q.pendingCount > 0) {
        state.selectedQaSetIds.add(sub.setId);
      }
    }
    renderAdminDashboardView();
  });

  document.getElementById('btn-batch-clear-sets')?.addEventListener('click', () => {
    state.selectedQaSetIds.clear();
    renderAdminDashboardView();
  });

  document.getElementById('btn-batch-approve-sets')?.addEventListener('click', async (e) => {
    const targetSets = filteredSubmissions
      .filter((sub) => state.selectedQaSetIds.has(sub.setId))
      .map((sub) => setMap.get(sub.setId))
      .filter((s) => s && !s.isDraft);
    if (targetSets.length === 0) return;
    const plan = planBatchSetApproval(targetSets, state.images, { includeFlagged: true, includeReshoot: false });
    const blockingSets = targetSets.filter((s) => {
      const q = qaSummaryBySetId.get(s.setId);
      return q && (q.blockingFlagCount > 0 || q.unresolvedFlaggedCount > 0);
    }).length;
    if (blockingSets > 0) {
      const ok = confirm(
        `${blockingSets} selected Set(s) contain flagged photos. Batch-approve all ${plan.totalToApprove} pending photo(s) across ${plan.targetSetIds.length} Set(s)?`
      );
      if (!ok) return;
    }
    await approveMultipleSets(targetSets, { includeFlagged: true, buttonEl: e.currentTarget });
    renderAdminDashboardView();
  });

  document.getElementById('btn-batch-export-sets')?.addEventListener('click', async (e) => {
    const targetSets = filteredSubmissions
      .filter((sub) => state.selectedQaSetIds.has(sub.setId))
      .map((sub) => setMap.get(sub.setId))
      .filter((s) => s && !s.isDraft);
    if (targetSets.length === 0) return;
    await quickExportSetsFiles(targetSets, {
      format: 'zip',
      label: `${targetSets.length} Set(s)`,
      buttonEl: e.currentTarget
    });
  });

  viewRoot.querySelectorAll('[data-open-submission-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeSetId = btn.dataset.openSubmissionSet;
      state.tab = 'sets';
      render();
    });
  });

  viewRoot.querySelectorAll('[data-quick-approve-set]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.quickApproveSet;
      const targetSet = setMap.get(sid);
      if (!targetSet) return;
      const q = qaSummaryBySetId.get(sid);
      if (q && (q.blockingFlagCount > 0 || q.unresolvedFlaggedCount > 0)) {
        const ok = confirm(
          `${sid} has ${q.unresolvedFlaggedCount} flagged photo(s)` +
          `${q.blockingFlagCount > 0 ? ` (${q.blockingFlagCount} blocking)` : ''}. Approve all pending photos anyway?`
        );
        if (!ok) return;
      }
      await approveSetImages(targetSet, { includeFlagged: true, buttonEl: btn });
      renderAdminDashboardView();
    });
  });

  viewRoot.querySelectorAll('[data-quick-export-set]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetSet = setMap.get(btn.dataset.quickExportSet);
      if (!targetSet) return;
      await quickExportSetsFiles([targetSet], { format: 'zip', label: targetSet.setId, buttonEl: btn });
    });
  });

  document.getElementById('btn-dash-approve-clean')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const restore = setButtonLoading(btn, 'Approving…');
    try {
      const reviewer = state.adminAuth?.email ? `Admin (${state.adminAuth.email})` : 'Admin';
      const updated = cleanAwaitingItems.map((im) => ({
        ...im,
        qaStatus: 'Internally Approved',
        qcStatus: 'Pass',
        qaReviewerId: reviewer,
        collectorEscalatedToQa: false,
        revision: (Number(im.revision) || 1) + 1
      }));
      await db.updateImagesBatch(updated);
      await refreshData();
      showToast(`Approved ${updated.length} clean photo(s) across Queue.`, 'pass');
      renderAdminDashboardView();
    } finally {
      restore();
    }
  });

  document.getElementById('btn-admin-push-qa')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Pushing QA…');
    startGlobalLoading({ kind: 'sync', title: 'Pushing QA Decisions', detail: 'Syncing to Supabase…' });
    const c = state.meta?.supabaseConfig || {};
    try {
      const res = await pushWorkspaceToSupabase({
        url: c.url,
        anonKey: c.anonKey,
        workspaceId: c.workspaceId || 'default',
        campaign: state.meta?.campaign,
        governance: state.meta?.governance,
        meta: state.meta,
        devices: state.devices,
        allocations: state.allocations,
        sets: state.sets,
        images: state.images,
        consents: state.consents,
        deliveryRevisions: state.deliveryRevisions,
        conflicts: state.conflicts,
        sessionHistory: state.meta?.sessionHistory || [],
        uploadOriginals: false
      });
      showToast(`Pushed QA decisions (${res.pushedSets} Sets, ${res.pushedImages} images).`, 'pass');
    } catch (err) {
      showToast(err.message, 'danger');
    } finally {
      finishGlobalLoading();
      restore();
    }
  });

  document.getElementById('btn-admin-auto-curate')?.addEventListener('click', async () => {
    const selVal = document.getElementById('sel-admin-gallery-set')?.value || state.adminGallerySetFilter || 'all';
    const targetSets = selVal === 'all' ? state.sets : state.sets.filter((s) => s.setId === selVal);
    await openMultiSetBatchCurateModal(targetSets);
  });

  document.getElementById('btn-dash-ai-batch')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'AI Checking…');
    try {
      await runGeminiCheckBatch(uncheckedJpgItems.slice(0, 12), { label: 'Dashboard QA Queue' });
      renderAdminDashboardView();
    } finally {
      restore();
    }
  });

  viewRoot.querySelectorAll('[data-dash-qa-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.qaQueueFilter = btn.dataset.dashQaFilter;
      renderAdminDashboardView();
    });
  });

  viewRoot.querySelectorAll('[data-admin-lightbox]').forEach((el) => {
    el.addEventListener('click', () => {
      const img = state.images.find((x) => x.id === el.dataset.adminLightbox);
      const set = setMap.get(el.dataset.adminSetId || img?.setId);
      if (img) openFullImagePreviewModal(set, img);
    });
  });

  viewRoot.querySelectorAll('[data-admin-approve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = state.images.find((x) => x.id === btn.dataset.adminApprove);
      const set = setMap.get(img?.setId);
      if (!img) return;
      const restore = setButtonLoading(btn, 'Saving…');
      try {
        await applyAdminQaAction(set, img, 'Internally Approved');
        showToast('Approved for QA & synced.', 'pass');
        renderAdminDashboardView();
      } finally {
        restore();
      }
    });
  });

  viewRoot.querySelectorAll('[data-admin-reshoot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = state.images.find((x) => x.id === btn.dataset.adminReshoot);
      const set = setMap.get(img?.setId);
      if (!img) return;
      const reason = prompt('Reshoot reason for collector:') || 'Reshoot requested by Admin';
      const restore = setButtonLoading(btn, 'Saving…');
      try {
        await applyAdminQaAction(set, img, 'Needs Reshoot', reason);
        showToast('Reshoot requested & synced.', 'warn');
        renderAdminDashboardView();
      } finally {
        restore();
      }
    });
  });

  viewRoot.querySelectorAll('[data-dash-open-loupe]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = 'sets';
      state.activeSetId = btn.dataset.dashOpenLoupe;
      state.reviewPane.expanded = true;
      state.reviewPane.rightId = btn.dataset.dashImgId;
      render();
    });
  });

  viewRoot.querySelectorAll('[data-dash-upload-session]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sess = (state.meta?.sessionHistory || []).find((s) => s.id === btn.dataset.dashUploadSession);
      if (!sess) return;
      const restore = setButtonLoading(btn, 'Uploading…');
      try {
        const res = await syncSessionUploadState(sess, { uploadOriginals: true, showGlobalProgress: true });
        showToast(res.ok ? `Uploaded session (${res.storageUploaded} originals).` : `Queued: ${res.reason}`, res.ok ? 'pass' : 'warn');
        renderAdminDashboardView();
      } finally {
        restore();
      }
    });
  });

  viewRoot.querySelectorAll('[data-dash-start-bucket]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.dashStartBucket;
      const b = BUCKET_MAP[code];
      state.newSetDraft.collectionBucket = code;
      state.newSetDraft.subjectCategory = b ? b.defaultClientSubject : '';
      openAdminNewSetModal();
    });
  });

  hydrateMissingRemoteThumbnails(activeImages);
}

/* ============================================================================
 * COLLECTOR WORKFLOW VIEWS (SIMPLIFIED SHARP-FIRST + REQUIRED BLURRED EFFECTS)
 * ========================================================================== */
function renderCollectorQuickStartCardHtml({ activeSession = null } = {}) {
  const metrics = computeQuotaMetrics({
    sets: state.sets,
    images: state.images,
    devices: state.devices,
    allocations: state.allocations,
    deliveryRevisions: state.deliveryRevisions,
    campaign: state.meta?.campaign || {},
    approvalBasis: state.meta?.approvalBasis || 'all_eligible'
  });
  const topTwoBuckets = new Set(
    [...metrics.bucketRows].sort((a, b) => b.remaining - a.remaining).slice(0, 2).map((b) => b.code)
  );
  const selectedBucket = BUCKET_MAP[state.newSetDraft.collectionBucket] || COLLECTION_BUCKETS[0];
  const ident = getSignedInIdentity();
  const collectorId = ident.name || state.meta?.activeCollectorId || 'Collector-1';

  return `
    <section class="card quick-start-card" aria-label="Quick Start Capture Session">
      <div class="section-header" style="margin-bottom:8px;">
        <div>
          <h2 class="section-title">${activeSession ? 'Start Another Set in This Session' : 'Start a Photo Session'}</h2>
          <p class="section-subtitle">Pick your subject &amp; lighting, shoot 1 sharp photo first, then add blurred effects.</p>
        </div>
        ${activeSession ? `<button id="btn-cancel-extra-set" class="btn btn-ghost btn-sm" type="button">Back to Current Set</button>` : ''}
      </div>

      <div class="stack-md">
        <div>
          <span class="field-label">1. What are you photographing?</span>
          <div class="chip-grid">
            ${COLLECTION_BUCKETS.map((b) => `
              <button type="button" class="chip-option ${state.newSetDraft.collectionBucket === b.code ? 'selected' : ''}" data-qs-bucket="${b.code}">
                <span class="chip-code">${esc(b.label)}</span>
                ${topTwoBuckets.has(b.code) ? '<span class="badge badge-info" style="margin-top:4px; font-size:0.65rem; padding:1px 6px;">Needed Most</span>' : ''}
              </button>
            `).join('')}
          </div>
        </div>

        ${selectedBucket.code === 'Architecture' ? `
          <div>
            <span class="field-label">Pick exact building framing (Required)</span>
            <div class="chip-grid">
              ${ARCHITECTURE_SUBJECT_PROMPTS.map((ap) => `
                <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === ap.code ? 'selected' : ''}" data-qs-subject="${ap.code}">
                  <span class="chip-code">${esc(ap.title)}</span>
                  <span class="chip-desc">${esc(ap.hint)}</span>
                </button>
              `).join('')}
            </div>
          </div>
        ` : (selectedBucket.code === 'PeoplePlan' ? `
          <div>
            <span class="field-label">Individual or Group?</span>
            <div class="chip-grid">
              <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === 'People' ? 'selected' : ''}" data-qs-subject="People">
                <span class="chip-code">1 Person (People)</span>
              </button>
              <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === 'PeopleGroup' ? 'selected' : ''}" data-qs-subject="PeopleGroup">
                <span class="chip-code">2+ People (PeopleGroup)</span>
              </button>
            </div>
          </div>
        ` : '')}

        <div>
          <span class="field-label">2. Lighting</span>
          <div class="filter-row">
            ${LIGHTING_CATEGORIES.map((l) => `
              <button type="button" class="pill-btn ${state.newSetDraft.lightingCategory === l.code ? 'active' : ''}" data-qs-lighting="${l.code}">
                ${esc(l.code)}
              </button>
            `).join('')}
          </div>
        </div>

        <div class="controls-grid" style="margin-top:0;">
          <div>
            <label class="field-label" for="qs-device">3. Your Phone</label>
            <select id="qs-device" class="select select-sm">
              ${state.devices.map((d) => `<option value="${esc(d.deviceId)}" ${state.newSetDraft.deviceId === d.deviceId ? 'selected' : ''}>${esc(d.deviceId)} — ${esc(d.manufacturer)} ${esc(d.model)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="qs-collector">Your Name / ID</label>
            <input id="qs-collector" class="input input-sm mono" type="text" value="${esc(collectorId)}" placeholder="Collector-1">
          </div>
        </div>

        <button id="btn-qs-start" class="btn btn-primary btn-block" type="button">
          ${activeSession ? 'Create Set &amp; Upload Sharp Photo →' : '▶ Start Session &amp; Upload Sharp Photo'}
        </button>
      </div>
    </section>
  `;
}

function wireCollectorQuickStartEvents({ activeSession = null } = {}) {
  document.getElementById('btn-cancel-extra-set')?.addEventListener('click', () => {
    state.collectorShowQuickNewSet = false;
    renderCollectorCaptureView();
  });

  viewRoot.querySelectorAll('[data-qs-bucket]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.qsBucket;
      state.newSetDraft.collectionBucket = code;
      const b = BUCKET_MAP[code];
      state.newSetDraft.subjectCategory = b ? b.defaultClientSubject : '';
      renderCollectorCaptureView();
    });
  });

  viewRoot.querySelectorAll('[data-qs-subject]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.newSetDraft.subjectCategory = btn.dataset.qsSubject;
      renderCollectorCaptureView();
    });
  });

  viewRoot.querySelectorAll('[data-qs-lighting]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.newSetDraft.lightingCategory = btn.dataset.qsLighting;
      renderCollectorCaptureView();
    });
  });

  document.getElementById('qs-device')?.addEventListener('change', (e) => {
    state.newSetDraft.deviceId = e.target.value;
  });

  document.getElementById('btn-qs-start')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const restore = setButtonLoading(btn, 'Starting Set…');
    try {
      const ident = getSignedInIdentity();
      const collectorId = (document.getElementById('qs-collector')?.value || '').trim() || ident.name || 'Collector-1';
      await db.setMetaKey('activeCollectorId', collectorId);

      if (state.newSetDraft.collectionBucket === 'Architecture' && !isValidClientSubject(state.newSetDraft.subjectCategory)) {
        state.newSetDraft.subjectCategory = 'Distant';
      }

      const devLabel = getDeviceDisplayLabel(state.newSetDraft.deviceId);
      const clientLabel = getCaptureClientLabel();

      const createdSet = await db.createSet({
        ...state.newSetDraft,
        createdByEmail: ident.email,
        createdByName: collectorId,
        deviceLabel: devLabel,
        submittedFromClient: clientLabel
      });
      if (activeSession) {
        const nextSess = {
          ...activeSession,
          collectorId,
          collectorEmail: activeSession.collectorEmail || ident.email,
          deviceId: state.newSetDraft.deviceId,
          deviceLabel: devLabel,
          clientDevice: clientLabel,
          collectionBucket: state.newSetDraft.collectionBucket,
          subjectCategory: state.newSetDraft.subjectCategory,
          lightingCategory: state.newSetDraft.lightingCategory,
          setIds: Array.from(new Set([...(activeSession.setIds || []), createdSet.setId]))
        };
        await db.setMetaKey('activeSession', nextSess);
      } else {
        const sessObj = {
          id: generateUid('sess'),
          startedAt: new Date().toISOString(),
          collectorId,
          collectorEmail: ident.email,
          deviceId: state.newSetDraft.deviceId,
          deviceLabel: devLabel,
          clientDevice: clientLabel,
          collectionBucket: state.newSetDraft.collectionBucket,
          subjectCategory: state.newSetDraft.subjectCategory,
          lightingCategory: state.newSetDraft.lightingCategory,
          setIds: [createdSet.setId]
        };
        await db.setMetaKey('activeSession', sessObj);
      }

      await refreshData();
      if (!createdSet.isDraft) state.selectedExportSetIds.add(createdSet.setId);
      state.activeSetId = createdSet.setId;
      state.collectorShowQuickNewSet = false;
      showToast(`Ready! First take or upload 1 sharp photo of the main subject.`, 'pass');
      render();
    } finally {
      restore();
    }
  });
}

function renderCollectorCaptureView() {
  const active = state.meta?.activeSession || null;
  const pendingSessions = state.meta?.pendingQaUploadSessionIds || [];
  const pendingSets = state.meta?.pendingQaUploadSetIds || [];
  const totalQueuedCount = pendingSessions.length + pendingSets.length;
  const setMap = new Map(state.sets.map((s) => [s.setId, s]));

  // Find any reviewer reshoot requests visible to collector
  const reshootImages = state.images.filter(
    (i) => !isImageSuperseded(i) && !i.isTestFixture && setMap.has(i.setId) && (i.qaStatus === 'Needs Reshoot' || i.qcStatus === 'Needs Re-shoot')
  );

  // Pick current set in active session if any
  let activeSessionSet = null;
  if (active) {
    const sessSetIds = Array.isArray(active.setIds) ? active.setIds : [];
    activeSessionSet =
      (state.activeSetId && sessSetIds.includes(state.activeSetId) ? setMap.get(state.activeSetId) : null) ||
      (sessSetIds.length > 0 ? setMap.get(sessSetIds[sessSetIds.length - 1]) : null);
    if (activeSessionSet) {
      state.activeSetId = activeSessionSet.setId;
    }
  }

  const submittedCount = state.sets.filter((s) => s.submissionStatus === 'Submitted for QA').length;
  const inProgressSets = state.sets.filter((s) => s.submissionStatus !== 'Submitted for QA');
  const recentSubmissions = [...state.sets]
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
    .slice(0, 5);

  viewRoot.innerHTML = `
    ${reshootImages.length > 0 ? `
      <section class="card reshoot-alert-card" aria-label="Reshoot Requests">
        <div class="section-header" style="margin-bottom:8px;">
          <div>
            <h2 class="section-title" style="color:#991B1B;">Reviewer Requested Reshoot (${reshootImages.length})</h2>
            <p class="section-subtitle" style="color:#7F1D1D;">Replace these photos so your Set can pass QA</p>
          </div>
        </div>
        <div class="stack-sm">
          ${reshootImages.slice(0, 4).map((im) => {
            const s = setMap.get(im.setId);
            return `
              <div class="row-between" style="padding:8px 10px; border-radius:9px; background:#FFFFFF; border:1px solid #FECACA;">
                <div style="min-width:0;">
                  <div class="mono" style="font-weight:700; font-size:0.82rem;">${esc(s?.setId || im.setId)} • ${esc(im.deliveryFileName || im.originalFileName)}</div>
                  <div style="font-size:0.76rem; color:#991B1B;">${esc(im.reshootReason || 'Please replace with a clearer variation.')}</div>
                </div>
                <button class="btn btn-danger btn-sm" type="button" data-col-jump-set="${esc(im.setId)}">Fix Now</button>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : ''}

    ${totalQueuedCount > 0 ? `
      <section class="preflight-banner" style="background: #FEF3C7; border-color: #F59E0B; color: #92400E;">
        <div class="preflight-body">
          <strong>${totalQueuedCount} upload(s) waiting for connection:</strong>
          Your photos are saved safely on this phone and will sync automatically when online.
        </div>
        <button id="btn-col-retry-uploads" class="btn btn-warn btn-sm" type="button">Upload Now</button>
      </section>
    ` : ''}

    ${active ? `
      <section class="active-session-bar" aria-label="Active Capture Session">
        <div class="row-between">
          <div class="row-gap">
            <span class="session-live-pill"><span class="session-live-dot" aria-hidden="true"></span>Session Live</span>
            <span class="mono" style="font-weight:800; font-size:0.9rem;"><span class="session-timer-text">${esc(formatSessionElapsed(active.startedAt))}</span></span>
            <span style="font-size:0.8rem; color:var(--ink-secondary);">${esc(active.collectorId)}${active.collectorEmail ? ` (<span class="mono">${esc(active.collectorEmail)}</span>)` : ''} • <span class="mono">${esc(active.deviceLabel || getDeviceDisplayLabel(active.deviceId))}</span></span>
          </div>
          <div class="row-gap">
            <button id="btn-col-new-set-in-session" class="btn btn-secondary btn-sm" type="button">+ New Set</button>
            <button id="btn-col-end-session" class="btn btn-danger btn-sm" type="button">Finish Session</button>
          </div>
        </div>
      </section>

      ${activeSessionSet && !state.collectorShowQuickNewSet
        ? `<div id="embedded-set-workspace"></div>`
        : renderCollectorQuickStartCardHtml({ activeSession: active })
      }
    ` : `
      ${renderCollectorQuickStartCardHtml({ activeSession: null })}

      <section class="card" style="margin-top: 14px;">
        <div class="section-header" style="margin-bottom:6px;">
          <div>
            <h3 class="section-title">Your Submissions &amp; Devices Used</h3>
            <p class="section-subtitle">Signed in as ${esc(getSignedInIdentity().email || getSignedInIdentity().name)} • Default phone: ${esc(getDeviceDisplayLabel(state.newSetDraft.deviceId || 'D01'))}</p>
          </div>
          <button id="btn-col-view-all-sets" class="btn btn-secondary btn-sm" type="button">All My Sets (${state.sets.length})</button>
        </div>
        <div class="collector-stat-strip">
          <div class="stat-tile">
            <div class="stat-tile-num">${inProgressSets.length}</div>
            <div class="stat-tile-label">In Progress</div>
          </div>
          <div class="stat-tile">
            <div class="stat-tile-num">${submittedCount}</div>
            <div class="stat-tile-label">Submitted ✓</div>
          </div>
          <div class="stat-tile">
            <div class="stat-tile-num">${state.images.filter((i) => !isImageSuperseded(i)).length}</div>
            <div class="stat-tile-label">Total Photos</div>
          </div>
        </div>
        ${recentSubmissions.length > 0 ? `
          <div class="stack-sm" style="margin-top:12px;">
            <div class="field-label" style="margin-bottom:2px;">Recent Submissions &amp; Capture Devices</div>
            ${recentSubmissions.map((s) => {
              const sImgs = state.images.filter((i) => i.setId === s.setId && !isImageSuperseded(i));
              const sCons = state.consents.filter((c) => c.setId === s.setId || (Array.isArray(c.setIds) && c.setIds.includes(s.setId)));
              const info = computeCollectorSessionStage(s, sImgs, sCons);
              const bLabel = BUCKET_MAP[s.collectionBucket]?.label || s.collectionBucket;
              const devLabel = s.deviceLabel || getDeviceDisplayLabel(s.deviceId);
              const subEmail = s.submittedByEmail || s.createdByEmail || '';
              return `
                <div class="row-between" style="padding:10px 12px; border:1px solid var(--border); border-radius:10px; background:var(--surface-subtle);">
                  <div style="min-width:0;">
                    <div class="row-gap" style="gap:6px; align-items:center;">
                      <strong style="font-size:0.86rem;">${esc(bLabel)} • <span class="mono">${esc(s.setId)}</span></strong>
                      <span class="badge ${info.submissionStatus === 'Submitted for QA' ? 'badge-pass' : 'badge-info'}">${esc(info.submissionStatus)}</span>
                    </div>
                    <div style="font-size:0.75rem; color:var(--ink-secondary); margin-top:3px;">
                      ${info.eligibleTotal}/${info.targetTotal} photos • ${info.hasSharpReference ? 'Sharp OK' : 'Need sharp photo'}${subEmail ? ` • ${esc(subEmail)}` : ''}
                    </div>
                    <div style="margin-top:5px;">
                      <span class="device-pill">Device: ${esc(devLabel)}</span>
                    </div>
                  </div>
                  <button class="btn btn-primary btn-sm" type="button" data-col-jump-set="${esc(s.setId)}">${info.submissionStatus === 'Submitted for QA' ? 'View' : 'Continue'}</button>
                </div>
              `;
            }).join('')}
          </div>
        ` : ''}
      </section>
    `}
  `;

  viewRoot.querySelectorAll('[data-col-jump-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeSetId = btn.dataset.colJumpSet;
      state.tab = 'sets';
      render();
    });
  });

  document.getElementById('btn-col-retry-uploads')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Uploading…');
    try {
      await retryPendingQaUploads({ silent: false });
      render();
    } finally {
      restore();
    }
  });

  document.getElementById('btn-col-view-all-sets')?.addEventListener('click', () => setActiveTab('sets'));

  document.getElementById('btn-col-new-set-in-session')?.addEventListener('click', () => {
    state.collectorShowQuickNewSet = true;
    renderCollectorCaptureView();
  });

  document.getElementById('btn-col-end-session')?.addEventListener('click', openEndSessionModal);

  if (active && activeSessionSet && !state.collectorShowQuickNewSet) {
    const mount = document.getElementById('embedded-set-workspace');
    if (mount) {
      renderCollectorSetWorkspaceInto(mount, activeSessionSet, { embeddedInCapture: true });
    }
  } else {
    wireCollectorQuickStartEvents({ activeSession: active });
  }
}

function renderCollectorSetsList() {
  const imgMap = getImagesBySetMap();
  const conMap = getConsentsBySetMap();

  const items = state.sets.map((set) => {
    const imgs = imgMap.get(set.setId) || [];
    const cons = conMap.get(set.setId) || [];
    const stageInfo = computeCollectorSessionStage(set, imgs, cons);
    return { set, imgs, cons, stageInfo };
  });

  const filtered = items.filter(({ set, stageInfo }) => {
    if (state.collectorSetFilter === 'progress') {
      return stageInfo.submissionStatus !== 'Submitted for QA' && stageInfo.blockerCount === 0;
    }
    if (state.collectorSetFilter === 'fix') {
      return stageInfo.blockerCount > 0 || stageInfo.workflow.flaggedItems.some((f) => f.severity === 'blocker');
    }
    if (state.collectorSetFilter === 'submitted') {
      return stageInfo.submissionStatus === 'Submitted for QA';
    }
    return true;
  });

  viewRoot.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">My Photo Sets (${state.sets.length})</h2>
          <p class="section-subtitle">Tap any Set to upload or review photos • Signed in as <span class="mono">${esc(getSignedInIdentity().email || getSignedInIdentity().name)}</span></p>
        </div>
        <button id="btn-col-sets-new" class="btn btn-primary btn-sm" type="button">+ New Set</button>
      </div>

      <div class="filter-row">
        ${[
          ['all', `All (${items.length})`],
          ['progress', 'In Progress'],
          ['fix', 'Needs Fix'],
          ['submitted', 'Submitted ✓']
        ].map(([k, lbl]) => `
          <button class="pill-btn ${state.collectorSetFilter === k ? 'active' : ''}" type="button" data-col-set-filter="${k}">${esc(lbl)}</button>
        `).join('')}
      </div>
    </div>

    ${filtered.length === 0 ? `
      <div class="card empty-state" style="margin-top:14px;">
        <p style="margin:0 0 10px; font-weight:700; color:var(--ink);">No Sets here yet</p>
        <p style="margin:0 0 14px; font-size:0.84rem;">Start a capture session to shoot 1 sharp photo + blurred variations.</p>
        <button id="btn-col-empty-capture" class="btn btn-primary" type="button">Go to Capture</button>
      </div>
    ` : `
      <div class="sets-grid" style="margin-top:14px;">
        ${filtered.map(({ set, imgs, stageInfo }) => {
          const thumbId = stageInfo.sharpRefItem?.imageId || stageInfo.blurItems[0]?.imageId || null;
          const thumb = thumbId ? state.thumbnails.get(thumbId) : null;
          const bucketLabel = BUCKET_MAP[set.collectionBucket]?.label || set.collectionBucket || 'Photo Set';
          const pct = Math.min(100, Math.round((stageInfo.eligibleTotal / stageInfo.targetTotal) * 100));
          const devLabel = set.deviceLabel || getDeviceDisplayLabel(set.deviceId);
          const subEmail = set.submittedByEmail || set.createdByEmail || '';
          const exifModel = imgs.find((im) => !isImageSuperseded(im) && im.exif?.model)?.exif?.model || '';

          let badgeCls = 'badge-warn';
          let badgeText = 'Step 1: Need Sharp Photo';
          if (stageInfo.submissionStatus === 'Submitted for QA') {
            badgeCls = 'badge-pass';
            badgeText = 'Submitted ✓';
          } else if (stageInfo.submissionStatus === 'Queued for upload') {
            badgeCls = 'badge-warn';
            badgeText = 'Queued for Upload';
          } else if (stageInfo.blockerCount > 0) {
            badgeCls = 'badge-danger';
            badgeText = `${stageInfo.blockerCount} Issue(s) to Fix`;
          } else if (stageInfo.readyToSubmit) {
            badgeCls = 'badge-pass';
            badgeText = 'Ready to Submit';
          } else if (stageInfo.hasSharpReference) {
            badgeCls = 'badge-info';
            badgeText = `Step 2: Add Blur (${stageInfo.blurCount}/${stageInfo.minBlurNeeded})`;
          }

          return `
            <article class="set-card" tabindex="0" data-col-open-set="${esc(set.setId)}">
              <div class="row-between" style="flex-wrap:nowrap;">
                <div class="row-gap" style="flex-wrap:nowrap; min-width:0;">
                  <div class="set-thumb-mini" ${thumbId ? `data-cloud-thumb-slot="${esc(thumbId)}"` : ''}>
                    ${thumb ? `<img src="${thumb}" alt="Set preview">` : '<span>SET</span>'}
                  </div>
                  <div style="min-width:0;">
                    <div style="font-weight:700; font-size:0.9rem; word-break:break-word;">${esc(bucketLabel)}</div>
                    <div class="mono" style="font-size:0.75rem; color:var(--ink-muted);">${esc(set.setId)} • ${esc(set.lightingCategory)} • ${esc(set.deviceId)}</div>
                    <div style="font-size:0.74rem; color:#0369A1; font-weight:600; margin-top:2px;">
                      Device: ${esc(devLabel)}${exifModel ? ` • Camera: ${esc(exifModel)}` : ''}
                    </div>
                    ${subEmail ? `<div class="mono" style="font-size:0.71rem; color:var(--ink-muted);">Submitted by ${esc(subEmail)}</div>` : ''}
                  </div>
                </div>
                <span class="badge ${badgeCls}">${esc(badgeText)}</span>
              </div>
              <div>
                <div class="row-between" style="font-size:0.77rem; color:var(--ink-secondary); margin-bottom:4px;">
                  <span>${stageInfo.hasSharpReference ? '1 Sharp' : '0 Sharp'} + ${stageInfo.blurCount} Blur (${stageInfo.eligibleTotal}/${stageInfo.targetTotal} total)</span>
                  <span class="mono">${pct}%</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${stageInfo.readyToSubmit || stageInfo.submissionStatus === 'Submitted for QA' ? 'pass' : ''}" style="width:${pct}%"></div>
                </div>
              </div>
            </article>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-col-sets-new')?.addEventListener('click', () => {
    state.collectorShowQuickNewSet = true;
    setActiveTab('capture');
  });
  document.getElementById('btn-col-empty-capture')?.addEventListener('click', () => setActiveTab('capture'));

  viewRoot.querySelectorAll('[data-col-set-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.collectorSetFilter = btn.dataset.colSetFilter;
      renderCollectorSetsList();
    });
  });

  viewRoot.querySelectorAll('[data-col-open-set]').forEach((card) => {
    const open = () => {
      state.activeSetId = card.dataset.colOpenSet;
      render();
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });

  hydrateMissingRemoteThumbnails(state.images);
}

function renderCollectorGuideAndPhoneView() {
  const guideHtml = buildShootingGuideHtml({
    bucketCode: state.newSetDraft.collectionBucket,
    lightingCode: state.newSetDraft.lightingCategory,
    selectedImageType: state.collectorGuideType || 'Sharp'
  }).replace('<button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>', '');

  viewRoot.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">My Smartphone (${state.devices.length})</h2>
          <p class="section-subtitle">Select or register the phone you are shooting with</p>
        </div>
      </div>

      <div class="chip-grid">
        ${state.devices.map((d) => `
          <button type="button" class="chip-option ${state.newSetDraft.deviceId === d.deviceId ? 'selected' : ''}" data-col-pick-device="${esc(d.deviceId)}">
            <span class="chip-code mono">${esc(d.deviceId)}</span>
            <span class="chip-desc">${esc(d.manufacturer)} ${esc(d.model)}</span>
          </button>
        `).join('')}
      </div>

      <form id="form-col-add-phone" class="controls-grid" style="margin-top:12px; padding-top:12px; border-top:1px solid var(--border); align-items:end;">
        <div>
          <label class="field-label" for="col-phone-mfg">Brand</label>
          <input id="col-phone-mfg" class="input input-sm" type="text" required placeholder="Apple, Samsung, Google">
        </div>
        <div>
          <label class="field-label" for="col-phone-model">Phone Model</label>
          <input id="col-phone-model" class="input input-sm" type="text" required placeholder="iPhone 15 Pro">
        </div>
        <div>
          <button class="btn btn-primary btn-sm btn-block" type="submit">+ Add Phone</button>
        </div>
      </form>
    </div>

    <div class="card" style="margin-top:14px;">
      ${guideHtml}
    </div>
  `;

  viewRoot.querySelectorAll('[data-col-pick-device]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.newSetDraft.deviceId = btn.dataset.colPickDevice;
      showToast(`Default phone set to ${btn.dataset.colPickDevice}.`, 'pass', 1800);
      renderCollectorGuideAndPhoneView();
    });
  });

  document.getElementById('form-col-add-phone')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mfg = document.getElementById('col-phone-mfg').value.trim();
    const model = document.getElementById('col-phone-model').value.trim();
    if (!mfg || !model) return;
    const nextNum = state.devices.reduce((max, d) => {
      const m = String(d.deviceId).match(/^D(\d+)$/i);
      return m ? Math.max(max, Number(m[1])) : max;
    }, 0) + 1;
    const deviceId = `D${String(nextNum).padStart(2, '0')}`;
    await db.saveDevice({ deviceId, manufacturer: mfg, model });
    state.newSetDraft.deviceId = deviceId;
    await refreshData();
    showToast(`Added ${deviceId} (${mfg} ${model}).`, 'pass');
    renderCollectorGuideAndPhoneView();
  });

  viewRoot.querySelectorAll('[data-guide-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.collectorGuideType = btn.dataset.guideType;
      renderCollectorGuideAndPhoneView();
    });
  });
}

function renderCollectorSetWorkspace(setId) {
  const set = state.sets.find((s) => s.setId === setId);
  if (!set) {
    state.activeSetId = null;
    renderCollectorSetsList();
    return;
  }
  renderCollectorSetWorkspaceInto(viewRoot, set, { embeddedInCapture: false });
}

function renderCollectorSetWorkspaceInto(container, set, { embeddedInCapture = false } = {}) {
  const setImages = state.images.filter((i) => i.setId === set.setId);
  const setConsents = state.consents.filter(
    (c) => c.setId === set.setId || (Array.isArray(c.setIds) && c.setIds.includes(set.setId))
  );
  const stageInfo = computeCollectorSessionStage(set, setImages, setConsents);
  const storageQuota = getEffectiveStorageQuota();
  const workflow = stageInfo.workflow;
  const validation = workflow.validation;
  const bucketLabel = BUCKET_MAP[set.collectionBucket]?.label || set.collectionBucket || 'Photo Set';
  const sharpRefItem = stageInfo.sharpRefItem;
  const sharpImg = sharpRefItem?.image || null;
  const sharpThumb = sharpImg ? state.thumbnails.get(sharpImg.id) : null;
  const blurItems = stageInfo.blurItems;
  const activeItems = (validation.computedNames || []).filter((i) => !i.superseded && !i.testFixture);
  const uncheckedJpgs = activeItems.filter((it) => it.deliveryJpeg && !it.image?.aiAnalysis);
  const isSubmitting = state.submittingSetId === set.setId;
  const subStatus = stageInfo.submissionStatus;
  const step2Unlocked = stageInfo.hasSharpReference || blurItems.length > 0;
  const step3Ready = stageInfo.readyToSubmit;

  const s1Class = stageInfo.hasSharpReference ? 'is-done' : 'is-active';
  const s2Class = stageInfo.eligibleTotal >= stageInfo.minTotalNeeded
    ? 'is-done'
    : (stageInfo.hasSharpReference ? 'is-active' : '');
  const s3Class = subStatus === 'Submitted for QA'
    ? 'is-done'
    : (stageInfo.eligibleTotal >= stageInfo.minTotalNeeded ? 'is-active' : '');

  container.innerHTML = `
    <div class="card">
      <div class="row-between">
        <div class="row-gap">
          ${!embeddedInCapture ? `<button id="btn-col-back-sets" class="btn btn-secondary btn-sm" type="button">← My Sets</button>` : ''}
          <div>
            <h2 class="section-title">${esc(bucketLabel)} <span class="mono" style="font-size:0.86rem; color:var(--ink-muted);">• ${esc(set.setId)}</span></h2>
            <p class="section-subtitle">${esc(set.subjectCategory || 'Hold')} • ${esc(set.lightingCategory)} • ${esc(set.deviceId)}</p>
          </div>
        </div>
        <div class="row-gap">
          <button id="btn-col-guide" class="btn btn-secondary btn-sm" type="button">Guide</button>
          <button id="btn-col-edit-set" class="btn btn-secondary btn-sm" type="button">Edit</button>
        </div>
      </div>

      <div class="session-stage-bar" aria-label="3-Step Capture Progress">
        <div class="stage-pill ${s1Class}">
          <div class="stage-pill-title"><span class="stage-pill-num">${stageInfo.hasSharpReference ? '✓' : '1'}</span><span>Sharp Subject</span></div>
          <div class="stage-pill-sub">${stageInfo.hasSharpReference ? '1 sharp ref saved' : 'Submit sharp first'}</div>
        </div>
        <div class="stage-pill ${s2Class}">
          <div class="stage-pill-title"><span class="stage-pill-num">${stageInfo.eligibleTotal >= stageInfo.minTotalNeeded ? '✓' : '2'}</span><span>Blur Effects</span></div>
          <div class="stage-pill-sub">${stageInfo.blurCount}/${stageInfo.minBlurNeeded}+ added (${stageInfo.distinctBlurTypesCount} types)</div>
        </div>
        <div class="stage-pill ${s3Class}">
          <div class="stage-pill-title"><span class="stage-pill-num">${subStatus === 'Submitted for QA' ? '✓' : '3'}</span><span>Review &amp; Submit</span></div>
          <div class="stage-pill-sub">${subStatus === 'Submitted for QA' ? 'Uploaded ✓' : (step3Ready ? 'Ready to submit' : 'Finish steps 1–2')}</div>
        </div>
      </div>
    </div>

    <!-- STEP 1: SHARP SUBJECT PHOTO FIRST -->
    <section class="card" style="margin-top:14px;" aria-label="Step 1 Sharp Subject Photo">
      <div class="section-header" style="margin-bottom:8px;">
        <div>
          <h3 class="section-title">Step 1: Sharp Photo of Main Subject</h3>
          <p class="section-subtitle">Take or upload <strong>1 crisp, clear photo</strong> with your subject sharp and in focus first.</p>
        </div>
        <span class="badge ${stageInfo.hasSharpReference ? 'badge-pass' : 'badge-info'}">${stageInfo.hasSharpReference ? 'Verified ✓' : 'Required First'}</span>
      </div>

      ${storageQuota.isFull || storageQuota.isNearFull ? `
        <div class="storage-card-box ${storageQuota.isFull ? 'is-blocked' : 'is-warn'}" style="margin-bottom:10px;">
          <strong style="font-size:0.81rem;">${storageQuota.isFull ? 'Uploads Stopped — Supabase Storage Full' : 'Warning: Supabase Storage Nearly Full'}</strong>
          <div style="font-size:0.77rem; margin-top:2px;">${esc(storageQuota.reason)}</div>
        </div>
      ` : ''}

      ${!sharpRefItem ? `
        <div id="col-sharp-dropzone" class="sharp-ref-drop-card">
          <div style="font-weight:700; font-size:0.94rem;">Upload Your Sharp Main Subject Photo</div>
          <p style="margin:4px 0 12px; font-size:0.8rem; color:var(--ink-secondary);">
            Auto-tagged as <span class="mono">T01_Sharp</span>. Keep iPhone on <strong>Options → Format: Current</strong> or pick via <strong>Files</strong>.
          </p>
          <div class="row-gap" style="justify-content:center;">
            <button id="btn-col-upload-sharp-photos" class="btn btn-primary" type="button" ${storageQuota.isFull ? 'disabled' : ''}>Upload Sharp Photo</button>
            <button id="btn-col-upload-sharp-files" class="btn btn-secondary" type="button" ${storageQuota.isFull ? 'disabled' : ''}>From Files</button>
          </div>
        </div>
      ` : `
        <div class="sharp-ref-pinned-bar">
          <div class="sharp-ref-pinned-main">
            <div class="sharp-ref-thumb-box" data-cloud-thumb-slot="${esc(sharpImg.id)}" data-open-lightbox="${esc(sharpImg.id)}" title="Tap to preview full resolution">
              ${sharpThumb ? `<img src="${sharpThumb}" alt="Sharp Reference">` : thumbPlaceholderHtml(sharpImg)}
              <div class="photo-ai-overlay" data-ai-card-overlay="${esc(sharpImg.id)}" hidden>
                <span class="spinner spinner-sm" aria-hidden="true"></span>
                <span>AI Checking…</span>
              </div>
            </div>
            <div style="min-width:0;">
              <div class="mono" style="font-weight:700; font-size:0.86rem; word-break:break-all;">${esc(sharpRefItem.fileName || sharpImg.originalFileName)}</div>
              <div class="row-gap" style="margin-top:4px; gap:5px;">
                <span class="badge badge-sharp-ref">★ Sharp Reference</span>
                <span class="badge ${sharpImg.exif?.status === 'OK' ? 'badge-pass' : 'badge-warn'}">${sharpImg.exif?.status === 'OK' ? 'EXIF OK' : `EXIF ${sharpImg.exif?.status || 'Warn'}`}</span>
                ${sharpImg.aiAnalysis ? `<span class="badge badge-ai">AI Sharpness ${sharpImg.aiAnalysis.sharpnessScore ?? '—'}</span>` : ''}
              </div>
              ${sharpImg.aiAnalysis && (sharpImg.aiAnalysis.tf !== 'T' || sharpImg.aiAnalysis.fitsSetSubject === false) ? `
                <div style="margin-top:5px; font-size:0.76rem; color:#92400E; font-weight:600;">
                  AI Notice: ${esc(sharpImg.aiAnalysis.fitsSetSubject === false ? (sharpImg.aiAnalysis.subjectFitReason || 'May not match assigned category.') : 'This reference looks slightly soft — replace if you have a sharper shot.')}
                </div>
              ` : ''}
            </div>
          </div>
          <div class="row-gap">
            <button id="btn-col-replace-sharp" class="btn btn-secondary btn-sm" type="button" ${storageQuota.isFull ? 'disabled' : ''}>Replace Sharp Photo</button>
          </div>
        </div>
      `}
      <input id="input-col-sharp-photos" type="file" accept="image/jpeg,image/heic,image/heif,.jpg,.jpeg,.heic,.heif" class="sr-only">
      <input id="input-col-sharp-files" type="file" class="sr-only">
    </section>

    <!-- STEP 2: REQUIRED BLURRED EFFECTS -->
    <section class="card ${!step2Unlocked ? 'step-locked-card' : ''}" style="margin-top:14px;" aria-label="Step 2 Required Blurred Effects">
      <div class="section-header" style="margin-bottom:8px;">
        <div>
          <h3 class="section-title">Step 2: Required Blurred Effects (${stageInfo.blurCount}/${stageInfo.minBlurNeeded}+)</h3>
          <p class="section-subtitle">
            ${step2Unlocked
              ? `Shoot natural blurred variations of the same scene (min ${stageInfo.minBlurNeeded} blurred + 1 sharp = 5 total; target 8 total). Try at least 2–3 different effects.`
              : 'Upload your sharp photo in Step 1 first to unlock blurred effect uploads.'}
          </p>
        </div>
        <span class="badge ${stageInfo.blurCount >= stageInfo.minBlurNeeded ? 'badge-pass' : 'badge-info'}">
          ${stageInfo.eligibleTotal}/${stageInfo.targetTotal} Photos
        </span>
      </div>

      ${!step2Unlocked ? `
        <div style="padding:12px; border-radius:10px; border:1px dashed var(--border-strong); text-align:center; font-size:0.82rem; color:var(--ink-secondary);">
          Complete Step 1 above first, or <button id="btn-col-unlock-batch" class="btn btn-ghost btn-sm" type="button" style="text-decoration:underline; min-height:28px; padding:2px 6px;" ${storageQuota.isFull ? 'disabled' : ''}>import all photos in one batch</button>.
        </div>
      ` : `
        <div>
          <div class="progress-track" style="margin-bottom:10px;">
            <div class="progress-fill ${stageInfo.eligibleTotal >= stageInfo.minTotalNeeded ? 'pass' : ''}" style="width:${Math.min(100, Math.round((stageInfo.eligibleTotal / stageInfo.targetTotal) * 100))}%"></div>
          </div>

          <div class="row-between" style="margin-bottom:6px;">
            <span style="font-size:0.78rem; font-weight:700; color:var(--ink-secondary);">
              Tap an effect to upload directly into that tag:
            </span>
            <button id="btn-col-batch-blur-upload" class="btn btn-secondary btn-sm" type="button" ${storageQuota.isFull ? 'disabled' : ''}>
              Upload Multiple Blur Photos${state.geminiServerEnabled ? ' (AI Auto-Tag)' : ''}
            </button>
          </div>

          <div class="blur-slots-grid">
            ${[...REQUIRED_BLUR_EFFECTS, ...OPTIONAL_CAPTURE_EFFECTS].map((eff) => {
              const cnt = stageInfo.effectCounts[eff.code] || 0;
              return `
                <div class="blur-slot-card ${cnt > 0 ? 'is-covered' : (eff.core ? 'is-core' : '')}">
                  <div class="row-between" style="gap:6px;">
                    <strong style="font-size:0.84rem;">${esc(eff.label)}</strong>
                    ${cnt > 0
                      ? `<span class="badge badge-pass">✓ ${cnt}</span>`
                      : (eff.core ? '<span class="badge badge-info" style="font-size:0.65rem;">Recommended</span>' : '<span class="badge badge-neutral" style="font-size:0.65rem;">Optional</span>')}
                  </div>
                  <div class="blur-slot-tip">${esc(eff.tip)}</div>
                  <div>
                    <button class="btn ${cnt > 0 ? 'btn-secondary' : 'btn-primary'} btn-sm btn-block" type="button" data-col-slot-upload="${esc(eff.code)}" ${storageQuota.isFull ? 'disabled' : ''}>
                      + Add ${esc(eff.label)}
                    </button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>

          ${blurItems.length > 0 ? `
            <div class="collector-blur-grid">
              ${blurItems.map((it) => {
                const im = it.image;
                const thumb = state.thumbnails.get(im.id);
                const hasIssue = it.errors.length > 0 || im.qaStatus === 'Needs Reshoot';
                const aiDiff = Boolean(im.aiSuggestionDiffers && im.aiAnalysis && im.aiAnalysis.imageType !== it.imageType);
                return `
                  <div class="collector-blur-tile ${hasIssue ? 'has-issue' : ''}">
                    <div class="collector-blur-media" data-cloud-thumb-slot="${esc(im.id)}" data-open-lightbox="${esc(im.id)}">
                      ${thumb ? `<img src="${thumb}" alt="${esc(it.fileName)}">` : thumbPlaceholderHtml(im)}
                      <div class="photo-ai-overlay" data-ai-card-overlay="${esc(im.id)}" hidden>
                        <span class="spinner spinner-sm" aria-hidden="true"></span>
                        <span>AI Checking…</span>
                      </div>
                    </div>
                    <div class="row-between" style="gap:4px;">
                      <span class="badge ${it.tf === 'T' ? 'badge-pass' : 'badge-info'}" style="font-size:0.66rem;">
                        ${esc(it.tf || '?')} • ${esc(it.imageType || 'Untagged')}${it.bokehStrength ? ' ' + esc(it.bokehStrength) : ''}
                      </span>
                      <span class="mono" style="font-size:0.68rem; color:var(--ink-muted);">${esc(it.sequenceCode)}</span>
                    </div>
                    ${it.imageType === 'Bokeh' ? `
                      <div class="row-gap" style="gap:4px;">
                        <select class="select select-sm" style="min-height:30px; font-size:0.72rem;" data-col-bokeh-str="${esc(im.id)}">
                          <option value="">Strength?</option>
                          ${BOKEH_STRENGTHS.map((s) => `<option value="${s}" ${im.bokehStrength === s ? 'selected' : ''}>${s}</option>`).join('')}
                        </select>
                        <select class="select select-sm" style="min-height:30px; font-size:0.72rem;" data-col-bokeh-src="${esc(im.id)}">
                          <option value="">Source?</option>
                          ${BOKEH_SOURCES.map((s) => `<option value="${s.code}" ${im.bokehSource === s.code ? 'selected' : ''}>${s.code}</option>`).join('')}
                        </select>
                      </div>
                    ` : ''}
                    ${aiDiff ? `
                      <div class="ai-suggest-chip">
                        <span>AI suggests: <strong>${esc(im.aiAnalysis.imageType)}</strong></span>
                        <div class="row-gap" style="gap:4px;">
                          <button class="btn btn-primary btn-sm" style="min-height:26px; padding:2px 8px; font-size:0.7rem;" type="button" data-col-apply-ai="${esc(im.id)}">Apply</button>
                          <button class="btn btn-ghost btn-sm" style="min-height:26px; padding:2px 8px; font-size:0.7rem;" type="button" data-col-keep-mine="${esc(im.id)}">Keep Mine</button>
                        </div>
                      </div>
                    ` : ''}
                    <div class="row-between" style="margin-top:auto; gap:4px;">
                      <button class="btn btn-secondary btn-sm" style="min-height:30px; padding:3px 8px; font-size:0.72rem;" type="button" data-col-replace-img="${esc(im.id)}" ${storageQuota.isFull ? 'disabled' : ''}>Replace</button>
                      <button class="btn btn-danger btn-sm" style="min-height:30px; padding:3px 8px; font-size:0.72rem;" type="button" data-col-remove-img="${esc(im.id)}">Remove</button>
                    </div>
                    <input type="file" accept="image/jpeg,.jpg,.jpeg" class="sr-only" data-col-replace-input="${esc(im.id)}">
                  </div>
                `;
              }).join('')}
            </div>
          ` : ''}
        </div>
      `}
      <input id="input-col-slot-photos" type="file" multiple accept="image/jpeg,image/heic,image/heif,.jpg,.jpeg,.heic,.heif" class="sr-only">
    </section>

    <!-- STEP 3: REVIEW & SUBMIT SET -->
    <section class="card" style="margin-top:14px;" aria-label="Step 3 Review and Submit">
      <div class="section-header" style="margin-bottom:8px;">
        <div>
          <h3 class="section-title">Step 3: Check &amp; Submit Set</h3>
          <p class="section-subtitle">
            ${subStatus === 'Submitted for QA'
              ? `Submitted for QA (${activeItems.length} photos uploaded).`
              : (step3Ready ? 'Everything looks good! Tap Submit Set for QA below.' : `Complete Step 1 (Sharp) & Step 2 (${stageInfo.minBlurNeeded}+ blurred) and clear any issues.`)}
          </p>
        </div>
        ${state.geminiServerEnabled && activeItems.length > 0 ? `
          <button id="btn-col-ai-check-unchecked" class="btn btn-secondary btn-sm" type="button" ${uncheckedJpgs.length === 0 || state.aiBusy ? 'disabled' : ''}>
            ${state.aiBusy ? 'AI Checking…' : (uncheckedJpgs.length > 0 ? `AI Check (${uncheckedJpgs.length})` : 'AI Checked ✓')}
          </button>
        ` : ''}
      </div>

      ${stageInfo.consentNeeded ? `
        <div class="row-between" style="margin-bottom:10px; padding:10px 12px; border-radius:10px; border:1px solid ${stageInfo.consentSatisfied ? '#86EFAC' : '#FCD34D'}; background:${stageInfo.consentSatisfied ? 'var(--pass-soft)' : 'var(--warn-soft)'};">
          <span style="font-size:0.82rem; font-weight:600; color:${stageInfo.consentSatisfied ? 'var(--pass)' : '#92400E'};">
            ${stageInfo.consentSatisfied ? `✓ Anonymous consent signed (${setConsents.length})` : 'People or pets detected — signed anonymous consent required before submitting.'}
          </span>
          <button id="btn-col-consent" class="btn ${stageInfo.consentSatisfied ? 'btn-secondary' : 'btn-warn'} btn-sm" type="button">
            ${stageInfo.consentSatisfied ? `View Consent (${setConsents.length})` : 'Sign Consent'}
          </button>
        </div>
      ` : ''}

      ${workflow.flaggedItems.length > 0 ? `
        <div class="stack-sm" style="margin-bottom:12px;">
          <strong style="font-size:0.84rem; color:${workflow.blockingFlags.length > 0 ? 'var(--danger)' : '#92400E'};">
            ${workflow.blockingFlags.length > 0 ? `${workflow.blockingFlags.length} Issue(s) Need Fixing:` : 'Notes for QA Review:'}
          </strong>
          ${workflow.flaggedItems.map((f) => {
            const it = f.item;
            const img = it.image;
            return `
              <div class="flagged-item-card ${f.blocksSubmission ? 'is-blocker' : ''}">
                <div style="min-width:0; flex:1 1 200px;">
                  <div class="mono" style="font-weight:700; font-size:0.8rem;">${esc(it.fileName || img.originalFileName)}</div>
                  <div style="font-size:0.76rem; color:${f.blocksSubmission ? 'var(--danger)' : '#92400E'};">
                    ${f.reasons.map((r) => esc(r)).join(' • ')}
                  </div>
                </div>
                <div class="row-gap" style="gap:5px;">
                  <button class="btn btn-secondary btn-sm" type="button" data-col-flag-replace="${esc(img.id)}">Replace</button>
                  <button class="btn ${f.escalatedToQa ? 'btn-pass' : 'btn-primary'} btn-sm" type="button" data-col-flag-qa="${esc(img.id)}">
                    ${f.escalatedToQa ? 'Sent to QA ✓' : 'Let QA Decide'}
                  </button>
                  <button class="btn ${f.offSubject ? 'btn-danger' : 'btn-secondary'} btn-sm" type="button" data-col-flag-del="${esc(img.id)}">Delete</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      ` : ''}

      ${subStatus === 'Submitted for QA' ? `
        <div style="padding:12px; border-radius:11px; background:var(--pass-soft); border:1px solid #86EFAC; color:var(--pass); font-size:0.84rem; font-weight:600; margin-bottom:10px;">
          ✓ Submitted! <span class="mono">${esc(validation.folderName)}</span> (${activeItems.length} photo(s)) uploaded for QA.
        </div>
        <div class="row-gap">
          <button id="btn-col-next-set" class="btn btn-primary" type="button">+ Start Next Set</button>
          <button id="btn-col-finish-session" class="btn btn-secondary" type="button">Finish Session</button>
          <button id="btn-col-submit-set" class="btn btn-secondary btn-sm" type="button" ${!step3Ready || isSubmitting || storageQuota.isFull ? 'disabled' : ''}>${storageQuota.isFull ? 'Storage Full — Stopped' : 'Re-Upload Changes'}</button>
        </div>
      ` : `
        <button id="btn-col-submit-set" class="btn ${step3Ready && !storageQuota.isFull ? 'btn-pass' : 'btn-secondary'} btn-block" type="button" ${!step3Ready || isSubmitting || storageQuota.isFull ? 'disabled' : ''}>
          ${isSubmitting ? 'Uploading Originals…' : (storageQuota.isFull ? 'Storage Full — Uploading Stopped' : 'Submit Set for QA')}
        </button>
      `}

      ${activeItems.length > 0 ? `
        <details class="details-box" style="margin-top:12px;">
          <summary>Edit Individual Photo Labels (${activeItems.length})</summary>
          <div class="stack-sm" style="margin-top:8px;">
            ${activeItems.map((it) => `
              <div class="row-between" style="padding:8px 10px; border:1px solid var(--border); border-radius:9px; background:#FFFFFF;">
                <span class="mono" style="font-size:0.76rem; font-weight:700; word-break:break-all;">${esc(it.fileName)}</span>
                <div class="row-gap" style="gap:6px;">
                  <button type="button" class="btn btn-sm ${it.tf === 'T' ? 'btn-pass' : 'btn-secondary'}" data-col-manual-tf="${esc(it.imageId)}" data-val="${it.tf === 'T' ? 'F' : 'T'}">
                    ${esc(it.tf || '?')}
                  </button>
                  <select class="select select-sm" style="width:auto;" data-col-manual-type="${esc(it.imageId)}">
                    ${IMAGE_TYPES.map((t) => `<option value="${t.code}" ${it.imageType === t.code ? 'selected' : ''}>${t.code}</option>`).join('')}
                  </select>
                </div>
              </div>
            `).join('')}
          </div>
        </details>
      ` : ''}
    </section>
  `;

  // Wire Collector Set Workspace Events
  document.getElementById('btn-col-back-sets')?.addEventListener('click', () => {
    state.activeSetId = null;
    render();
  });
  document.getElementById('btn-col-guide')?.addEventListener('click', () => {
    openShootingGuideModal({
      bucketCode: set.collectionBucket || 'FoodDaily',
      lightingCode: set.lightingCategory || 'Daylight',
      setFolderName: computeSetFolderName(set)
    });
  });
  document.getElementById('btn-col-edit-set')?.addEventListener('click', () => openEditSetModal(set, { allowDelete: true }));
  document.getElementById('btn-col-consent')?.addEventListener('click', () => openConsentModal(set));

  // Step 1 sharp upload & replace
  const sharpPhotoInput = document.getElementById('input-col-sharp-photos');
  const sharpFileInput = document.getElementById('input-col-sharp-files');
  const triggerSharpPicker = () => sharpPhotoInput?.click();
  document.getElementById('btn-col-upload-sharp-photos')?.addEventListener('click', triggerSharpPicker);
  document.getElementById('btn-col-upload-sharp-files')?.addEventListener('click', () => sharpFileInput?.click());
  document.getElementById('btn-col-replace-sharp')?.addEventListener('click', triggerSharpPicker);

  const handleSharpFiles = async (files) => {
    if (!files?.length) return;
    await handleFileImports(set, [files[0]], { slotType: 'Sharp', autoCheckOverride: true });
  };
  sharpPhotoInput?.addEventListener('change', (e) => {
    handleSharpFiles(e.target.files);
    e.target.value = '';
  });
  sharpFileInput?.addEventListener('change', (e) => {
    handleSharpFiles(e.target.files);
    e.target.value = '';
  });

  const sharpDrop = document.getElementById('col-sharp-dropzone');
  sharpDrop?.addEventListener('dragover', (e) => { e.preventDefault(); sharpDrop.classList.add('drag-over'); });
  sharpDrop?.addEventListener('dragleave', () => sharpDrop.classList.remove('drag-over'));
  sharpDrop?.addEventListener('drop', (e) => {
    e.preventDefault();
    sharpDrop.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) handleSharpFiles(e.dataTransfer.files);
  });

  // Step 2 targeted blur slot upload & batch upload
  const slotInput = document.getElementById('input-col-slot-photos');
  document.getElementById('btn-col-unlock-batch')?.addEventListener('click', () => {
    state.collectorUploadSlotType = 'auto';
    slotInput?.click();
  });
  document.getElementById('btn-col-batch-blur-upload')?.addEventListener('click', () => {
    state.collectorUploadSlotType = 'blur_batch';
    slotInput?.click();
  });
  container.querySelectorAll('[data-col-slot-upload]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.collectorUploadSlotType = btn.dataset.colSlotUpload;
      slotInput?.click();
    });
  });
  slotInput?.addEventListener('change', (e) => {
    const slot = state.collectorUploadSlotType || 'blur_batch';
    if (e.target.files?.length) {
      handleFileImports(set, e.target.files, { slotType: slot });
    }
    e.target.value = '';
  });

  // Bokeh inline updates & AI suggestion actions
  container.querySelectorAll('[data-col-bokeh-str]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const im = state.images.find((x) => x.id === sel.dataset.colBokehStr);
      if (im) {
        await applyImageUpdateWithReopen(im, { bokehStrength: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });
  container.querySelectorAll('[data-col-bokeh-src]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const im = state.images.find((x) => x.id === sel.dataset.colBokehSrc);
      if (im) {
        await applyImageUpdateWithReopen(im, { bokehSource: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });
  container.querySelectorAll('[data-col-apply-ai]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const im = state.images.find((x) => x.id === btn.dataset.colApplyAi);
      if (!im?.aiAnalysis) return;
      const updated = applyAiResultToImageRecord(set, { ...im, userChosenSlotType: null }, im.aiAnalysis, {
        overwriteManual: true,
        preserveUserSlotTag: false
      });
      await db.updateImage(updated);
      await refreshData();
      showToast(`Applied AI tag: ${updated.tf}_${updated.imageType}.`, 'pass');
      renderSetWorkspace(set.setId);
    });
  });
  container.querySelectorAll('[data-col-keep-mine]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const im = state.images.find((x) => x.id === btn.dataset.colKeepMine);
      if (!im) return;
      await db.updateImage({ ...im, aiSuggestionDiffers: false });
      await refreshData();
      renderSetWorkspace(set.setId);
    });
  });

  // Replace / Remove / Lightbox / Flag actions
  container.querySelectorAll('[data-open-lightbox]').forEach((el) => {
    el.addEventListener('click', () => {
      const im = state.images.find((x) => x.id === el.dataset.openLightbox);
      if (im) openFullImagePreviewModal(set, im);
    });
  });
  container.querySelectorAll('[data-col-replace-img], [data-col-flag-replace]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.colReplaceImg || btn.dataset.colFlagReplace;
      container.querySelector(`[data-col-replace-input="${CSS.escape(id)}"]`)?.click();
    });
  });
  container.querySelectorAll('[data-col-replace-input]').forEach((inp) => {
    inp.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const id = inp.dataset.colReplaceInput;
      e.target.value = '';
      if (!file) return;
      const targetImg = state.images.find((x) => x.id === id);
      if (!targetImg) return;
      if (targetImg.exif?.format === 'HEIC') {
        await handleHeicReplacement(set.setId, id, file);
      } else {
        await handleRejectedReplacement(set, targetImg, file);
      }
    });
  });
  container.querySelectorAll('[data-col-remove-img], [data-col-flag-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.colRemoveImg || btn.dataset.colFlagDel;
      const targetImg = state.images.find((x) => x.id === id);
      if (!targetImg) return;
      if (btn.dataset.colFlagDel && !confirm(`Permanently delete ${targetImg.originalFileName || id}?`)) return;
      const restore = setButtonLoading(btn, 'Removing…');
      try {
        await permanentlyDeleteImages([targetImg], { syncCloud: true });
        showToast('Photo removed.', 'info');
        renderSetWorkspace(set.setId);
      } finally {
        restore();
      }
    });
  });
  container.querySelectorAll('[data-col-flag-qa]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const im = state.images.find((x) => x.id === btn.dataset.colFlagQa);
      if (!im) return;
      await db.updateImage({
        ...im,
        collectorEscalatedToQa: true,
        qaStatus: im.qaStatus === 'Needs Reshoot' ? 'Awaiting QA' : (im.qaStatus || 'Awaiting QA'),
        qcStatus: 'Pending',
        revision: (Number(im.revision) || 1) + 1
      });
      await refreshData();
      showToast('Sent to QA reviewer for decision.', 'pass');
      renderSetWorkspace(set.setId);
    });
  });

  // Manual edits inside collapsed drawer
  container.querySelectorAll('[data-col-manual-tf]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const im = state.images.find((x) => x.id === btn.dataset.colManualTf);
      if (im) {
        await applyImageUpdateWithReopen(im, { tf: btn.dataset.val });
        renderSetWorkspace(set.setId);
      }
    });
  });
  container.querySelectorAll('[data-col-manual-type]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const im = state.images.find((x) => x.id === sel.dataset.colManualType);
      if (!im) return;
      const val = sel.value;
      const patch = { imageType: val, userChosenSlotType: val };
      if (val !== 'Bokeh') { patch.bokehStrength = null; patch.bokehSource = null; }
      if (val === 'Sharp') { patch.blurSeverity = 'Not Applicable'; patch.blurExtent = 'Not Applicable'; }
      if (val === 'Zoom') patch.zoomUsedAtCapture = true;
      await applyImageUpdateWithReopen(im, patch);
      renderSetWorkspace(set.setId);
    });
  });

  // Step 3 AI check & Submit
  document.getElementById('btn-col-ai-check-unchecked')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'AI Checking…');
    try {
      await runGeminiCheckBatch(
        uncheckedJpgs.map((it) => ({ set, img: it.image })),
        { label: set.setId, preserveUserSlotTag: true }
      );
      renderSetWorkspace(set.setId);
    } finally {
      restore();
    }
  });
  document.getElementById('btn-col-submit-set')?.addEventListener('click', async (e) => {
    const restore = setButtonLoading(e.currentTarget, 'Uploading Originals…');
    try {
      await submitSetForQa(set.setId);
      renderSetWorkspace(set.setId);
    } finally {
      restore();
    }
  });
  document.getElementById('btn-col-next-set')?.addEventListener('click', () => {
    state.collectorShowQuickNewSet = true;
    setActiveTab('capture');
  });
  document.getElementById('btn-col-finish-session')?.addEventListener('click', openEndSessionModal);

  hydrateMissingRemoteThumbnails(setImages);
}

/* ============================================================================
 * ADMIN VIEW 1: ALL SETS LIST
 * ========================================================================== */
function renderSetsList() {
  const imgMap = getImagesBySetMap();
  const conMap = getConsentsBySetMap();

  const enriched = state.sets.map((set) => {
    const imgs = imgMap.get(set.setId) || [];
    const cons = conMap.get(set.setId) || [];
    const validation = validateSet(set, imgs, cons);
    return { set, imgs, cons, validation };
  });

  const searchLower = state.setSearch.trim().toLowerCase();
  const filtered = enriched.filter(({ set, imgs, validation }) => {
    if (searchLower) {
      const bucketLabel = BUCKET_MAP[set.collectionBucket]?.label || set.collectionBucket || '';
      const devLabel = set.deviceLabel || getDeviceDisplayLabel(set.deviceId);
      const subText = `${set.submittedByName || set.createdByName || ''} ${set.submittedByEmail || set.createdByEmail || ''}`;
      const hay = `${validation.folderName} ${bucketLabel} ${devLabel} ${subText} ${set.notes || ''}`.toLowerCase();
      if (!hay.includes(searchLower)) return false;
    }
    if (state.setFilter === 'ready') return validation.ready && !set.isDraft;
    if (state.setFilter === 'attention') return !validation.ready || set.isDraft;
    if (state.setFilter === 'consent') return validation.consentRequired && !validation.hasConsent;
    if (state.setFilter === 'second-review') return validation.summaryCounts.pendingSecondReviewCount > 0;
    if (state.setFilter === 'legacy') return Boolean(set.needsLegacyReview) || imgs.some((i) => i.needsLegacyReview);
    if (state.setFilter === 'drafts') return Boolean(set.isDraft);
    return true;
  });

  const readyCount = enriched.filter((x) => x.validation.ready && !x.set.isDraft).length;
  const openConflicts = state.conflicts.filter((c) => c.status === 'Open').length;
  const camp = state.meta?.campaign || {};
  const filteredWithQa = filtered.map((item) => ({
    ...item,
    qaSummary: computeAdminSetQaSummary(item.set, item.imgs, item.cons)
  }));
  const pendingSetIdsInView = filteredWithQa
    .filter(({ set, qaSummary }) => !set.isDraft && qaSummary.pendingCount > 0)
    .map(({ set }) => set.setId);
  const selectedSetObjs = filteredWithQa
    .filter(({ set }) => !set.isDraft && state.selectedQaSetIds.has(set.setId))
    .map((x) => x.set);
  const selectedSetsPlan = planBatchSetApproval(selectedSetObjs, state.images, {
    includeFlagged: true,
    includeReshoot: false
  });

  viewRoot.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">All Collection Sets (${state.sets.length})</h2>
          <p class="section-subtitle">
            ${readyCount} Ready • ${state.images.filter((i) => !isImageSuperseded(i)).length} active photos
            ${camp.lastMergedAt ? `• Last merged ${esc(camp.lastMergedBatch || '')} (${esc(formatShortDate(camp.lastMergedAt))})` : ''}
          </p>
        </div>
        <div class="row-gap">
          ${openConflicts > 0 ? `<button id="btn-jump-conflicts" class="btn btn-warn btn-sm" type="button">Conflicts (${openConflicts})</button>` : ''}
          ${state.sets.length > 0 ? `<button id="btn-sets-quick-export" class="btn btn-secondary btn-sm" type="button">Export Files</button>` : ''}
          <button id="btn-quick-new-set" class="btn btn-primary btn-sm" type="button">+ New Set</button>
        </div>
      </div>

      <div class="stack-sm">
        <input id="input-set-search" class="input input-sm" type="search" placeholder="Search Set ID, Employee, Email, Bucket, Subject, Lighting, Device, or notes..." value="${esc(state.setSearch)}">
        <div class="filter-row">
          ${[
            ['all', `All (${enriched.length})`],
            ['ready', `Ready (${readyCount})`],
            ['attention', `Needs Attention (${enriched.length - readyCount})`],
            ['consent', 'Consent Missing'],
            ['second-review', '2nd Review'],
            ['legacy', 'Legacy Review'],
            ['drafts', 'Drafts']
          ].map(([key, label]) => `
            <button class="pill-btn ${state.setFilter === key ? 'active' : ''}" type="button" data-set-filter="${key}">${esc(label)}</button>
          `).join('')}
        </div>
      </div>

      ${filteredWithQa.length > 0 ? `
        <div class="batch-action-bar" style="margin-top: 12px;" aria-label="Batch Set QA Toolbar">
          <div class="row-gap" style="gap:6px;">
            <strong style="font-size:0.8rem;">${selectedSetObjs.length} Set(s) selected</strong>
            <button id="btn-batch-select-pending-sets" class="btn btn-ghost btn-sm" type="button" ${pendingSetIdsInView.length === 0 ? 'disabled' : ''}>Select All Pending (${pendingSetIdsInView.length})</button>
            <button id="btn-batch-clear-sets" class="btn btn-ghost btn-sm" type="button" ${state.selectedQaSetIds.size === 0 ? 'disabled' : ''}>Clear</button>
          </div>
          <div class="row-gap">
            <button id="btn-batch-approve-sets" class="btn btn-pass btn-sm" type="button" ${selectedSetsPlan.totalToApprove === 0 ? 'disabled' : ''}>Batch Approve Selected (${selectedSetsPlan.totalToApprove} photos)</button>
            <button id="btn-batch-export-sets" class="btn btn-primary btn-sm" type="button" ${selectedSetObjs.length === 0 ? 'disabled' : ''}>Batch Export (${selectedSetObjs.length})</button>
          </div>
        </div>
      ` : ''}
    </div>

    ${filteredWithQa.length === 0 ? `
      <div class="card empty-state" style="margin-top: 14px;">
        <p style="margin: 0 0 12px; font-weight: 600; color: var(--ink);">
          ${state.sets.length === 0 ? 'No Sets created yet' : 'No Sets match the current filter'}
        </p>
        <p style="margin: 0 0 16px; font-size: 0.85rem;">
          ${state.sets.length === 0
            ? 'Create a Set or pull remote collector uploads from Supabase.'
            : 'Clear the search or switch filter pills above.'}
        </p>
        ${state.sets.length === 0 ? '<button id="btn-empty-new-set" class="btn btn-primary" type="button">+ Create Set</button>' : ''}
      </div>
    ` : `
      <div class="sets-grid" style="margin-top: 14px;">
        ${filteredWithQa.map(({ set, imgs, validation, qaSummary }) => {
          const counts = validation.summaryCounts;
          const pct = Math.min(100, Math.round((counts.eligibleCount / TARGET_SET_IMAGES) * 100));
          const bucket = BUCKET_MAP[set.collectionBucket];
          const needsLegacy = Boolean(set.needsLegacyReview) || imgs.some((i) => i.needsLegacyReview);
          const offSubjCount = imgs.filter(
            (i) => !isImageSuperseded(i) && !i.isTestFixture && (i.aiAnalysis?.fitsSetSubject === false || i.aiAnalysis?.isUnusableGarbage)
          ).length;
          const devLabel = set.deviceLabel || getDeviceDisplayLabel(set.deviceId);
          const subName = set.submittedByName || set.createdByName || imgs.find((i) => i.uploadedByName)?.uploadedByName || '';
          const subEmail = set.submittedByEmail || set.createdByEmail || imgs.find((i) => i.uploadedByEmail)?.uploadedByEmail || '';
          const subDisplay = subEmail ? `${subName ? `${subName} (` : ''}${subEmail}${subName ? ')' : ''}` : (subName || 'Unassigned');
          const topBadgeClass = set.isDraft
            ? 'badge-info'
            : (qaSummary.setApproved ? 'badge-pass' : (qaSummary.stage === 'ready-approve' ? 'badge-info' : (validation.ready ? 'badge-pass' : 'badge-warn')));
          const topBadgeLabel = set.isDraft
            ? 'Draft'
            : (qaSummary.setApproved ? 'Approved ✓' : qaSummary.stageLabel);
          return `
            <article class="set-card" tabindex="0" data-open-set="${esc(set.setId)}">
              <div class="set-card-top">
                <div style="min-width:0;">
                  ${!set.isDraft ? `
                    <label class="set-select-label" style="margin-bottom:4px;">
                      <input type="checkbox" data-select-qa-set="${esc(set.setId)}" ${state.selectedQaSetIds.has(set.setId) ? 'checked' : ''}>
                      <span>Select Set</span>
                    </label>
                  ` : ''}
                  <div class="set-folder-title">${esc(validation.folderName)}</div>
                  ${bucket ? `<div style="font-size:0.75rem; color:var(--ink-muted); margin-top:2px;">Bucket: <strong>${esc(bucket.label)}</strong></div>` : ''}
                  <div style="font-size:0.74rem; color:var(--ink-secondary); margin-top:2px;">
                    Submitted by <strong>${esc(subDisplay)}</strong> • <span class="mono">${esc(devLabel)}</span>
                  </div>
                </div>
                <span class="badge ${topBadgeClass}">${esc(topBadgeLabel)}</span>
              </div>

              <div>
                <div class="row-between" style="font-size: 0.78rem; color: var(--ink-secondary); margin-bottom: 5px;">
                  <span>${counts.eligibleCount} / ${TARGET_SET_IMAGES} eligible JPGs • QA ${qaSummary.approvedCount}/${qaSummary.totalPhotos} approved</span>
                  <span class="mono">${pct}%</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${validation.ready || qaSummary.setApproved ? 'pass' : (counts.eligibleCount >= 5 ? '' : 'warn')}" style="width: ${pct}%"></div>
                </div>
              </div>

              <div class="set-meta-row">
                <span class="badge ${counts.sharpCount >= 1 ? 'badge-pass' : 'badge-warn'}">Sharp: ${counts.sharpCount}</span>
                ${qaSummary.unresolvedFlaggedCount > 0 ? `<span class="badge badge-warn">Flagged: ${qaSummary.unresolvedFlaggedCount}</span>` : ''}
                ${set.lastAutoCuratedAt ? '<span class="badge badge-sharp-ref">★ Curated</span>' : ''}
                ${offSubjCount > 0 ? `<span class="badge badge-danger">Off-Subject: ${offSubjCount}</span>` : ''}
                <span class="badge ${counts.exifWarningCount === 0 && counts.deliveryJpegCount > 0 ? 'badge-pass' : 'badge-warn'}">
                  ${counts.exifWarningCount > 0 ? `EXIF Warn: ${counts.exifWarningCount}` : (counts.deliveryJpegCount > 0 ? 'EXIF OK' : 'No JPGs')}
                </span>
                ${counts.heicCount > 0 ? `<span class="badge badge-danger">HEIC: ${counts.heicCount}</span>` : ''}
                ${counts.pendingSecondReviewCount > 0 ? `<span class="badge badge-warn">2nd Review: ${counts.pendingSecondReviewCount}</span>` : ''}
                ${needsLegacy ? '<span class="badge badge-danger">Legacy Review</span>' : ''}
                ${validation.consentRequired ? `
                  <span class="badge ${validation.hasConsent ? 'badge-pass' : 'badge-danger'}">
                    ${validation.hasConsent ? 'Consent Linked' : 'Consent Required'}
                  </span>
                ` : ''}
              </div>

              ${!set.isDraft && (qaSummary.exportableCount > 0 || qaSummary.pendingCount > 0) ? `
                <div class="row-gap" style="padding-top:6px; border-top:1px solid var(--border);">
                  ${qaSummary.pendingCount > 0 ? `<button class="btn btn-pass btn-sm" type="button" data-set-list-approve="${esc(set.setId)}">Approve Set ✓ (${qaSummary.pendingCount})</button>` : ''}
                  ${qaSummary.exportableCount > 0 ? `<button class="btn btn-primary btn-sm" type="button" data-set-list-export="${esc(set.setId)}">Export ZIP</button>` : ''}
                </div>
              ` : ''}
            </article>
          `;
        }).join('')}
      </div>
    `}
  `;

  document.getElementById('btn-sets-quick-export')?.addEventListener('click', () => openQuickExportModal());
  document.getElementById('btn-quick-new-set')?.addEventListener('click', openAdminNewSetModal);
  document.getElementById('btn-empty-new-set')?.addEventListener('click', openAdminNewSetModal);
  document.getElementById('btn-jump-conflicts')?.addEventListener('click', () => {
    state.exportSubTab = 'coordinator';
    setActiveTab('devices-export');
  });

  viewRoot.querySelectorAll('.set-select-label').forEach((lbl) => {
    lbl.addEventListener('click', (e) => e.stopPropagation());
  });
  viewRoot.querySelectorAll('[data-select-qa-set]').forEach((inp) => {
    inp.addEventListener('click', (e) => e.stopPropagation());
    inp.addEventListener('change', (e) => {
      e.stopPropagation();
      const sid = inp.dataset.selectQaSet;
      if (inp.checked) state.selectedQaSetIds.add(sid);
      else state.selectedQaSetIds.delete(sid);
      renderSetsList();
    });
  });

  document.getElementById('btn-batch-select-pending-sets')?.addEventListener('click', () => {
    for (const sid of pendingSetIdsInView) state.selectedQaSetIds.add(sid);
    renderSetsList();
  });
  document.getElementById('btn-batch-clear-sets')?.addEventListener('click', () => {
    state.selectedQaSetIds.clear();
    renderSetsList();
  });
  document.getElementById('btn-batch-approve-sets')?.addEventListener('click', async (e) => {
    if (selectedSetObjs.length === 0) return;
    const blockingSetCount = filteredWithQa.filter(
      ({ set, qaSummary }) => state.selectedQaSetIds.has(set.setId) && (qaSummary.blockingFlagCount > 0 || qaSummary.unresolvedFlaggedCount > 0)
    ).length;
    if (blockingSetCount > 0) {
      const ok = confirm(
        `${blockingSetCount} selected Set(s) contain flagged photos. Batch-approve all ${selectedSetsPlan.totalToApprove} pending photo(s) across ${selectedSetsPlan.targetSetIds.length} Set(s)?`
      );
      if (!ok) return;
    }
    await approveMultipleSets(selectedSetObjs, { includeFlagged: true, buttonEl: e.currentTarget });
    renderSetsList();
  });
  document.getElementById('btn-batch-export-sets')?.addEventListener('click', async (e) => {
    if (selectedSetObjs.length === 0) return;
    await quickExportSetsFiles(selectedSetObjs, {
      format: 'zip',
      label: `${selectedSetObjs.length} Set(s)`,
      buttonEl: e.currentTarget
    });
  });

  viewRoot.querySelectorAll('[data-set-list-approve]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const entry = filteredWithQa.find((x) => x.set.setId === btn.dataset.setListApprove);
      if (!entry) return;
      if (entry.qaSummary.blockingFlagCount > 0 || entry.qaSummary.unresolvedFlaggedCount > 0) {
        const ok = confirm(
          `${entry.set.setId} has ${entry.qaSummary.unresolvedFlaggedCount} flagged photo(s)` +
          `${entry.qaSummary.blockingFlagCount > 0 ? ` (${entry.qaSummary.blockingFlagCount} blocking)` : ''}. Approve all pending photos anyway?`
        );
        if (!ok) return;
      }
      await approveSetImages(entry.set, { includeFlagged: true, buttonEl: btn });
      renderSetsList();
    });
  });

  viewRoot.querySelectorAll('[data-set-list-export]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const targetSet = state.sets.find((s) => s.setId === btn.dataset.setListExport);
      if (!targetSet) return;
      await quickExportSetsFiles([targetSet], { format: 'zip', label: targetSet.setId, buttonEl: btn });
    });
  });

  const searchInput = document.getElementById('input-set-search');
  searchInput?.addEventListener('input', (e) => {
    state.setSearch = e.target.value;
    renderSetsList();
    const el = document.getElementById('input-set-search');
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  });

  viewRoot.querySelectorAll('[data-set-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.setFilter = btn.dataset.setFilter;
      renderSetsList();
    });
  });

  viewRoot.querySelectorAll('[data-open-set]').forEach((card) => {
    const open = () => {
      state.activeSetId = card.dataset.openSet;
      state.photoFilter = 'all';
      state.reviewPane.leftId = null;
      state.reviewPane.rightId = null;
      render();
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  });
}

/* ============================================================================
 * VIEW 1B: SET WORKSPACE ROUTER & ADMIN ONE-SCREEN QA INSPECTOR
 * ========================================================================== */
function renderSetWorkspace(setId) {
  state.renderSeq = (state.renderSeq || 0) + 1;
  if (getRole() === 'collector') {
    if (state.tab === 'capture' && state.meta?.activeSession) {
      return renderCollectorCaptureView();
    }
    return renderCollectorSetWorkspace(setId);
  }
  return renderAdminSetWorkspace(setId);
}

async function hydrateSplitLoupeImages(setId, leftItem, rightItem, seq) {
  if (!leftItem || !rightItem) return;
  const rawMap = await db.getRawFilesMap([leftItem.imageId, rightItem.imageId]);
  const resolveSrc = async (it) => {
    let buf = rawMap.get(it.imageId);
    if (!buf) buf = await ensureLocalOriginalBuffer(it.image);
    if (buf && (it.image?.exif?.format === 'JPEG' || !it.image?.exif?.format)) {
      const u = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
      state.reviewPane.objectUrls.push(u);
      return u;
    }
    return state.thumbnails.get(it.imageId) || '';
  };

  const [leftSrc, rightSrc] = await Promise.all([
    resolveSrc(leftItem),
    leftItem.imageId === rightItem.imageId ? Promise.resolve(null) : resolveSrc(rightItem)
  ]);

  if (state.renderSeq !== seq || state.activeSetId !== setId) return;
  const zoom = state.reviewPane.zoom || 1;
  const leftVp = document.getElementById('rev-left-viewport');
  const rightVp = document.getElementById('rev-right-viewport');
  if (leftVp) {
    leftVp.innerHTML = leftSrc
      ? `<img src="${leftSrc}" alt="Reference" style="transform: scale(${zoom});">`
      : '<div class="thumb-placeholder">No Preview</div>';
  }
  const actualRight = rightSrc === null ? leftSrc : rightSrc;
  if (rightVp) {
    rightVp.innerHTML = actualRight
      ? `<img src="${actualRight}" alt="Candidate" style="transform: scale(${zoom});">`
      : '<div class="thumb-placeholder">No Preview</div>';
  }
}

function renderAdminSetWorkspace(setId) {
  const mySeq = state.renderSeq;
  if (state.lastWorkspaceSetId !== setId) {
    state.selectedPhotoIds.clear();
    state.lastWorkspaceSetId = setId;
  }
  const set = state.sets.find((s) => s.setId === setId);
  if (!set) {
    state.activeSetId = null;
    renderSetsList();
    return;
  }

  const setImages = state.images.filter((i) => i.setId === setId);
  const setConsents = state.consents.filter(
    (c) => c.setId === setId || (Array.isArray(c.setIds) && c.setIds.includes(setId))
  );
  const qaSummary = computeAdminSetQaSummary(set, setImages, setConsents);
  const workflow = qaSummary.workflow;
  const validation = workflow.validation;
  const storageQuota = getEffectiveStorageQuota();
  const counts = validation.summaryCounts;
  const pct = Math.min(100, Math.round((counts.eligibleCount / TARGET_SET_IMAGES) * 100));
  const bucket = BUCKET_MAP[set.collectionBucket];

  const activeItems = validation.computedNames.filter((i) => !i.superseded && !i.testFixture);
  const activeIdSet = new Set(activeItems.map((it) => it.imageId));
  for (const pid of Array.from(state.selectedPhotoIds)) {
    if (!activeIdSet.has(pid)) state.selectedPhotoIds.delete(pid);
  }
  const supersededItems = validation.computedNames.filter((i) => i.superseded || i.testFixture);
  const visibleNamed = activeItems.filter((item) => {
    if (state.photoFilter === 'T') return item.tf === 'T';
    if (state.photoFilter === 'F') return item.tf === 'F';
    if (state.photoFilter === 'second') return !getSecondReviewState(item.image).resolved;
    if (state.photoFilter === 'exif-warn') return item.image?.exif?.status !== 'OK';
    return true;
  });

  const sharpChoices = activeItems.filter((i) => i.imageType === 'Sharp' && i.deliveryJpeg);
  const leftItem =
    activeItems.find((i) => i.imageId === state.reviewPane.leftId) ||
    activeItems.find((i) => set.primaryReferenceImageId && i.imageId === set.primaryReferenceImageId) ||
    sharpChoices[0] ||
    activeItems[0];
  const rightItem = activeItems.find((i) => i.imageId === state.reviewPane.rightId)
    || activeItems.find((i) => leftItem && i.imageId !== leftItem.imageId)
    || leftItem;

  if (leftItem) state.reviewPane.leftId = leftItem.imageId;
  if (rightItem) state.reviewPane.rightId = rightItem.imageId;

  // Render immediately using cached thumbnails while full-res Loupe blobs load asynchronously
  const leftCached = leftItem ? (state.thumbnails.get(leftItem.imageId) || '') : '';
  const rightCached = rightItem ? (state.thumbnails.get(rightItem.imageId) || '') : '';

  const isSubmitting = state.submittingSetId === set.setId;
  const subStatus = workflow.submissionStatus;
  const statusBadgeClass = qaSummary.setApproved
    ? 'badge-pass'
    : (qaSummary.stage === 'ready-approve'
        ? 'badge-info'
        : (qaSummary.stage === 'reshoot' ? 'badge-danger' : 'badge-warn'));
  const statusBadgeLabel = qaSummary.stageLabel;

  const subEmail = set.submittedByEmail || set.createdByEmail || setImages.find((i) => i.uploadedByEmail)?.uploadedByEmail || '';
  const subName = set.submittedByName || set.createdByName || setImages.find((i) => i.uploadedByName)?.uploadedByName || subEmail || 'Unassigned Collector';
  const devLabel = set.deviceLabel || getDeviceDisplayLabel(set.deviceId);
  const checksPassedCount = validation.checks.filter((c) => c.pass).length;
  const hasFailingCheck = checksPassedCount < validation.checks.length;
  const adminActionableFlags = workflow.flaggedItems.filter(
    (f) => f.item?.image?.qaStatus !== 'Internally Approved'
  );

  const sharpRefItem =
    activeItems.find((it) => set.primaryReferenceImageId && it.imageId === set.primaryReferenceImageId) ||
    activeItems.find((it) => it.imageType === 'Sharp' && it.deliveryJpeg) ||
    null;

  const uncheckedJpgCandidates = activeItems.filter(
    (it) => (it.deliveryJpeg || it.image?.storagePath) && !it.image?.aiAnalysis
  );
  const allAiCandidates = activeItems.filter((it) => it.deliveryJpeg || it.image?.storagePath);

  viewRoot.innerHTML = `
    <div class="card">
      <div class="row-between">
        <button id="btn-back-sets" class="btn btn-secondary btn-sm" type="button">← All Sets</button>
        <div class="row-gap">
          ${set.isDraft ? `<button id="btn-promote-draft" class="btn btn-pass btn-sm" type="button">Assign Official Set ID</button>` : ''}
          <button id="btn-top-export-set-zip" class="btn btn-primary btn-sm" type="button" ${qaSummary.exportableCount === 0 ? 'disabled' : ''}>Export ZIP (${qaSummary.exportableCount})</button>
          <button id="btn-auto-curate-set" class="btn btn-pass btn-sm" type="button" ${state.aiBusy ? 'disabled' : ''}>${state.aiBusy ? 'AI Working…' : 'Auto-Curate'}</button>
          <button id="btn-ai-check-set" class="btn btn-secondary btn-sm" type="button" ${state.aiBusy || allAiCandidates.length === 0 ? 'disabled' : ''}>
            ${state.aiBusy
              ? 'AI Checking…'
              : (uncheckedJpgCandidates.length > 0
                  ? `AI Check (${uncheckedJpgCandidates.length})`
                  : `Re-check All (${allAiCandidates.length})`)}
          </button>
          <button id="btn-edit-set" class="btn btn-secondary btn-sm" type="button">Edit Set</button>
          <button id="btn-open-consent" class="btn ${validation.consentRequired && !validation.hasConsent ? 'btn-warn' : 'btn-secondary'} btn-sm" type="button">
            Consent (${setConsents.length})${validation.consentRequired && !validation.hasConsent ? ' • Required' : ''}
          </button>
          <button id="btn-delete-set" class="btn btn-danger btn-sm" type="button">Delete</button>
        </div>
      </div>

      <div style="margin-top: 12px;">
        <div class="row-between">
          <div style="min-width:0;">
            <div class="mono set-folder-heading">${esc(validation.folderName)}</div>
            <div style="font-size:0.8rem; color:var(--ink-secondary); margin-top:2px;">
              Submitted by <strong>${esc(subName)}</strong>${subEmail ? ` (<span class="mono">${esc(subEmail)}</span>)` : ''}
              • Device: <span class="mono">${esc(devLabel)}</span>
              • Bucket: <strong>${esc(bucket?.label || set.collectionBucket || 'Unassigned')}</strong>
            </div>
            ${set.notes ? `<p class="section-subtitle">${esc(set.notes)}</p>` : ''}
          </div>
          <span class="badge ${statusBadgeClass}">${esc(statusBadgeLabel)}</span>
        </div>

        <div class="admin-qa-steps" aria-label="3-Step Admin QA Progress">
          <div class="admin-qa-step ${qaSummary.unresolvedFlaggedCount === 0 && qaSummary.totalPhotos > 0 ? 'is-done' : (qaSummary.unresolvedFlaggedCount > 0 ? 'is-warn' : '')}">
            <div class="admin-qa-step-title">1. Flagged Photos</div>
            <div class="admin-qa-step-sub">${qaSummary.unresolvedFlaggedCount > 0 ? `${qaSummary.unresolvedFlaggedCount} to review` : 'All handled ✓'}</div>
          </div>
          <div class="admin-qa-step ${qaSummary.setApproved ? 'is-done' : (qaSummary.readyForSetApproval ? 'is-active' : '')}">
            <div class="admin-qa-step-title">2. Set Approval</div>
            <div class="admin-qa-step-sub">${qaSummary.approvedCount} / ${qaSummary.totalPhotos} approved</div>
          </div>
          <div class="admin-qa-step ${qaSummary.setApproved && qaSummary.exportableCount > 0 ? 'is-active' : ''}">
            <div class="admin-qa-step-title">3. Export Files</div>
            <div class="admin-qa-step-sub">${qaSummary.exportableCount} .JPG(s) ready</div>
          </div>
        </div>

        ${qaSummary.totalPhotos > 0 ? (
          qaSummary.unresolvedFlaggedCount > 0 ? `
            <div class="admin-qa-banner is-flags">
              <div>
                <div style="font-weight:700; font-size:0.88rem; color:#92400E;">Step 1: Review ${qaSummary.unresolvedFlaggedCount} Flagged Photo(s) Below</div>
                <div style="font-size:0.78rem; color:#B45309;">Once flagged photos are approved, fixed, or removed, 1-click Set Approval unlocks here — or batch-approve all pending items.</div>
              </div>
              <div class="row-gap">
                <button id="btn-jump-flagged" class="btn btn-warn btn-sm" type="button">Jump to Flagged ↓</button>
                ${qaSummary.cleanPendingCount > 0 ? `<button id="btn-admin-approve-clean-set" class="btn btn-pass btn-sm" type="button">Approve ${qaSummary.cleanPendingCount} Clean Photo(s)</button>` : ''}
                ${qaSummary.pendingCount > 0 ? `<button id="btn-admin-approve-all-set" class="btn btn-primary btn-sm" type="button">Batch Approve All (${qaSummary.pendingCount})</button>` : ''}
              </div>
            </div>
          ` : (qaSummary.readyForSetApproval ? `
            <div class="admin-qa-banner is-ready">
              <div>
                <div style="font-weight:700; font-size:0.9rem; color:#065F46;">All Flagged Photos Handled — Ready for Set Approval</div>
                <div style="font-size:0.78rem; color:#047857;">Approve the remaining ${qaSummary.pendingCount} photo(s) in ${esc(validation.folderName)} and stage it for export.</div>
              </div>
              <div class="row-gap">
                <button id="btn-admin-approve-set" class="btn btn-pass" type="button">Approve Entire Set ✓</button>
              </div>
            </div>
          ` : (qaSummary.setApproved ? `
            <div class="admin-qa-banner is-approved">
              <div>
                <div style="font-weight:700; font-size:0.9rem; color:#065F46;">✓ Set Approved (${qaSummary.approvedCount}/${qaSummary.totalPhotos} Photos) — Ready to Export</div>
                <div style="font-size:0.78rem; color:#047857;">Includes untouched raw .JPG folders${setConsents.length > 0 ? ', Consent PNG/JSONs' : ''} &amp; 2-sheet Delivery_Manifest.xlsx.</div>
              </div>
              <div class="row-gap">
                <button id="btn-admin-export-set-zip" class="btn btn-primary btn-sm" type="button">Export Set Files (.zip)</button>
                <button id="btn-admin-export-set-xlsx" class="btn btn-secondary btn-sm" type="button">Excel (.xlsx)</button>
                <button id="btn-admin-back-qa" class="btn btn-ghost btn-sm" type="button">← Back to QA Queue</button>
              </div>
            </div>
          ` : (qaSummary.reshootCount > 0 ? `
            <div class="admin-qa-banner is-flags">
              <div>
                <div style="font-weight:700; font-size:0.88rem; color:#991B1B;">Reshoot Requested on ${qaSummary.reshootCount} Photo(s)</div>
                <div style="font-size:0.78rem; color:#7F1D1D;">Waiting for collector replacement upload, permanent delete, or Admin override approval.</div>
              </div>
              <div class="row-gap">
                ${qaSummary.cleanPendingCount > 0 ? `<button id="btn-admin-approve-clean-set" class="btn btn-pass btn-sm" type="button">Approve ${qaSummary.cleanPendingCount} Clean Photo(s)</button>` : ''}
                ${qaSummary.pendingCount > 0 ? `<button id="btn-admin-approve-all-set" class="btn btn-primary btn-sm" type="button">Batch Approve All (${qaSummary.pendingCount})</button>` : ''}
                ${qaSummary.exportableCount > 0 ? `<button id="btn-admin-export-set-zip" class="btn btn-secondary btn-sm" type="button">Export Current ZIP (${qaSummary.exportableCount})</button>` : ''}
              </div>
            </div>
          ` : '')))
        ) : ''}

        ${subStatus === 'Queued for upload' ? `
          <div class="row-between" style="margin-top:10px; padding:10px 12px; border-radius:10px; background:var(--warn-soft); color:#92400E; font-size:0.82rem; font-weight:600;">
            <span><strong>Queued for upload:</strong> Original photos are staged safely locally until cloud sync completes.${set.lastUploadError ? ` (${esc(set.lastUploadError)})` : ''}</span>
            <button id="btn-retry-set-upload" class="btn btn-warn btn-sm" type="button" ${isSubmitting || storageQuota.isFull ? 'disabled' : ''}>${isSubmitting ? 'Uploading…' : (storageQuota.isFull ? 'Storage Full' : 'Retry Upload Now')}</button>
          </div>
        ` : ''}

        ${set.collectionBucket === 'Architecture' && !isValidClientSubject(set.subjectCategory) ? `
          <div style="margin-top:10px; padding:10px 12px; border-radius:10px; background:var(--warn-soft); color:#92400E; font-size:0.82rem;">
            <strong>Architecture Bucket:</strong> Pick the applicable client Subject in <strong>Edit Set</strong> or per-image (skyline → <strong>Distant</strong>, stone/glass detail → <strong>DetailObject</strong>, signage → <strong>Text</strong>). Never use "Architecture" as a folder code.
          </div>
        ` : ''}

        <div style="margin-top: 10px;">
          <div class="row-between" style="font-size: 0.8rem; color: var(--ink-secondary); margin-bottom: 5px;">
            <span><strong>${counts.eligibleCount}</strong> / ${TARGET_SET_IMAGES} eligible JPGs (min 5)</span>
            <span class="mono">${counts.tCount} True • ${counts.fCount} False${counts.supersededCount > 0 ? ` • ${counts.supersededCount} replaced` : ''}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${validation.ready ? 'pass' : (counts.eligibleCount >= 5 ? '' : 'warn')}" style="width: ${pct}%"></div>
          </div>
        </div>
      </div>

      <details class="details-box" style="margin-top: 12px;" ${hasFailingCheck ? 'open' : ''}>
        <summary>Compliance Checklist (${checksPassedCount}/${validation.checks.length} Passed)</summary>
        <div class="checklist" style="margin-top: 8px;">
          ${validation.checks.map((chk) => `
            <div class="check-item ${chk.pass ? 'is-pass' : 'is-fail'}">
              <span class="check-dot" aria-hidden="true">${chk.pass ? '✓' : '!'}</span>
              <div>
                <div class="check-label">${esc(chk.label)}</div>
                <div class="check-detail">${esc(chk.detail)}</div>
              </div>
            </div>
          `).join('')}
        </div>
      </details>
    </div>

    <details class="card details-box" style="margin-top: 14px;" ${activeItems.length === 0 ? 'open' : ''}>
      <summary style="font-weight:700; font-size:0.9rem;">Add / Import Raw Photos to This Set</summary>
      <div id="import-dropzone" class="import-box" style="margin-top:10px;">
        ${storageQuota.isFull || storageQuota.isNearFull ? `
          <div class="storage-card-box ${storageQuota.isFull ? 'is-blocked' : 'is-warn'}" style="margin-bottom:10px; text-align:left;">
            <strong style="font-size:0.82rem;">${storageQuota.isFull ? 'Uploads Stopped — Supabase Storage Full' : 'Warning: Supabase Storage Nearly Full'}</strong>
            <div style="font-size:0.78rem; margin-top:2px;">${esc(storageQuota.reason)}</div>
          </div>
        ` : ''}
        <div style="font-weight: 700; font-size: 0.94rem;">Import Raw Photos &amp; Run Automated Checks</div>
        <div style="font-size: 0.79rem; color: var(--ink-muted); margin-top: 3px;">
          Checks file format, EXIF, duplicates, count &amp; sharp reference.
        </div>
        <div class="import-btn-row">
          <button id="btn-import-photos" class="btn btn-primary" type="button" ${storageQuota.isFull ? 'disabled' : ''}>Import from Photos</button>
          <button id="btn-import-files" class="btn btn-secondary" type="button" ${storageQuota.isFull ? 'disabled' : ''}>Import from Files (Zero-Touch)</button>
        </div>
        <input id="input-import-photos" type="file" multiple accept="image/jpeg,image/heic,image/heif,.jpg,.jpeg,.heic,.heif" class="sr-only">
        <input id="input-import-files" type="file" multiple class="sr-only">
      </div>
    </details>

    ${adminActionableFlags.length > 0 ? `
      <section id="admin-flagged-panel" class="card flagged-panel" aria-label="Flagged Photos">
        <div class="section-header" style="margin-bottom: 8px;">
          <div>
            <h3 class="section-title">Flagged Photos (${adminActionableFlags.length})</h3>
            <p class="section-subtitle">Approve intentional blurs, fix labels, request reshoot, or delete off-subject images — Set Approval unlocks immediately once cleared.</p>
          </div>
          <div class="row-gap">
            <span class="badge ${workflow.blockingFlags.length > 0 ? 'badge-danger' : 'badge-warn'}">
              ${workflow.blockingFlags.length > 0 ? `${workflow.blockingFlags.length} Blocker(s)` : `${adminActionableFlags.length} Need QA Decision`}
            </span>
            <button id="btn-flag-approve-all" class="btn btn-pass btn-sm" type="button">Approve All Flagged (${adminActionableFlags.length})</button>
          </div>
        </div>

        <div class="stack-sm">
          ${adminActionableFlags.map((f) => {
            const it = f.item;
            const img = it.image;
            const thumb = state.thumbnails.get(img.id);
            return `
              <div class="flagged-item-card ${f.blocksSubmission ? 'is-blocker' : ''}">
                <div class="qa-queue-row-main">
                  <div class="qa-queue-thumb" data-cloud-thumb-slot="${esc(img.id)}" data-open-lightbox="${esc(img.id)}" style="cursor:pointer;">
                    ${thumb ? `<img class="qa-queue-thumb" src="${thumb}" alt="${esc(it.fileName)}">` : thumbPlaceholderHtml(img)}
                  </div>
                  <div style="min-width:0;">
                    <div class="mono" style="font-weight:700; font-size:0.84rem; word-break:break-all;">${esc(it.fileName || img.originalFileName)}</div>
                    <div style="font-size:0.77rem; color:${f.blocksSubmission ? 'var(--danger)' : '#92400E'}; margin-top:3px;">
                      ${f.reasons.map((r) => esc(r)).join(' • ')}
                    </div>
                    ${img.qaStatus === 'Needs Reshoot' ? '<span class="badge badge-danger" style="margin-top:4px;">Needs Reshoot</span>' : ''}
                    ${f.escalatedToQa ? '<span class="badge badge-ai" style="margin-top:4px;">Collector Escalated to QA</span>' : ''}
                  </div>
                </div>
                <div class="row-gap">
                  <button class="btn btn-pass btn-sm" type="button" data-flag-admin-approve="${esc(img.id)}">Approve Anyway ✓</button>
                  <button class="btn btn-secondary btn-sm" type="button" data-flag-correct="${esc(img.id)}">Fix Label</button>
                  <button class="btn btn-warn btn-sm" type="button" data-flag-admin-reshoot="${esc(img.id)}">Request Reshoot</button>
                  <button class="btn btn-secondary btn-sm" type="button" data-open-lightbox="${esc(img.id)}">Preview</button>
                  <button class="btn ${f.offSubject ? 'btn-danger' : 'btn-ghost'} btn-sm" type="button" data-flag-delete-permanent="${esc(img.id)}">Delete Permanently</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : ''}

    ${activeItems.length > 0 ? `
      <section class="card submit-preview-card" aria-label="Confirm and Submit Set">
        <div class="section-header" style="margin-bottom: 8px;">
          <div>
            <h3 class="section-title">Set Submission Summary (${esc(validation.folderName)})</h3>
            <p class="section-subtitle">
              Sharp ref: <strong>${sharpRefItem ? esc(sharpRefItem.fileName) : 'Missing'}</strong>
              • Consent: <strong>${validation.consentRequired ? (validation.hasConsent ? `Signed (${setConsents.length})` : 'Required') : 'Not Required'}</strong>
              • Unresolved blockers: <strong>${workflow.blockingFlags.length}</strong>
            </p>
          </div>
          <div class="row-gap">
            ${validation.consentRequired && !validation.hasConsent ? `<button id="btn-step-open-consent" class="btn btn-warn btn-sm" type="button">Collect Consent</button>` : ''}
            <button id="btn-confirm-upload-set" class="btn ${workflow.readyToSubmit && !storageQuota.isFull ? 'btn-pass' : 'btn-secondary'}" type="button" ${!workflow.readyToSubmit || isSubmitting || storageQuota.isFull ? 'disabled' : ''}>
              ${isSubmitting ? 'Uploading Originals…' : (storageQuota.isFull ? 'Storage Full — Upload Stopped' : (subStatus === 'Submitted for QA' ? 'Re-Upload Set Update' : 'Confirm & Upload Set'))}
            </button>
          </div>
        </div>

        <div class="submit-thumb-grid">
          ${activeItems.map((it) => {
            const thumb = state.thumbnails.get(it.imageId);
            const isSharp = it.imageType === 'Sharp';
            const isAutoSharpRef = Boolean(it.image?.isAutoSelectedSharpRef || set.primaryReferenceImageId === it.imageId);
            const isOffSubj = Boolean(it.image?.aiAnalysis?.fitsSetSubject === false || it.image?.aiAnalysis?.isUnusableGarbage);
            return `
              <div class="submit-thumb-tile ${isSharp || isAutoSharpRef ? 'is-sharp' : ''}">
                <div class="submit-thumb-media" data-cloud-thumb-slot="${esc(it.imageId)}" data-open-lightbox="${esc(it.imageId)}" title="Click to preview full resolution">
                  ${thumb ? `<img src="${thumb}" alt="${esc(it.fileName)}">` : thumbPlaceholderHtml(it.image)}
                  <div class="photo-ai-overlay" data-ai-card-overlay="${esc(it.imageId)}" hidden>
                    <span class="spinner spinner-sm" aria-hidden="true"></span>
                    <span>AI Checking…</span>
                  </div>
                </div>
                <div class="mono" style="font-size:0.71rem; font-weight:700; word-break:break-all;">${esc(it.fileName)}</div>
                <div class="row-gap" style="gap:4px;">
                  ${isAutoSharpRef ? '<span class="badge badge-sharp-ref" style="font-size:0.65rem; padding:2px 6px;">★ Sharp Ref</span>' : ''}
                  ${isOffSubj ? '<span class="badge badge-danger" style="font-size:0.65rem; padding:2px 6px;">Off-Subject</span>' : ''}
                  <span class="badge ${it.tf === 'T' ? 'badge-pass' : 'badge-info'}" style="font-size:0.65rem; padding:2px 6px;">${esc(it.tf || '?')} • ${esc(it.imageType || 'Untagged')}${it.bokehStrength ? ' ' + esc(it.bokehStrength) : ''}</span>
                  ${it.image?.collectorEscalatedToQa ? `<span class="badge badge-ai" style="font-size:0.65rem; padding:2px 6px;">QA Flag</span>` : ''}
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    ` : ''}

    ${activeItems.length > 0 ? renderIntegratedReviewPaneHtml(set, activeItems, sharpChoices, leftItem, rightItem, leftCached, rightCached, setConsents) : ''}

    <div class="card" style="margin-top: 14px;">
      <div class="section-header">
        <div class="filter-row">
          ${[
            ['all', `All (${activeItems.length})`],
            ['T', `True (${counts.tCount})`],
            ['F', `False (${counts.fCount})`],
            ['second', `2nd Review (${counts.pendingSecondReviewCount})`],
            ['exif-warn', `EXIF Warnings (${counts.exifWarningCount + counts.heicCount})`]
          ].map(([k, lbl]) => `
            <button class="pill-btn ${state.photoFilter === k ? 'active' : ''}" type="button" data-photo-filter="${k}">${esc(lbl)}</button>
          `).join('')}
        </div>
        <button id="btn-toggle-review-pane" class="btn btn-secondary btn-sm" type="button" ${activeItems.length === 0 ? 'disabled' : ''}>
          ${state.reviewPane.expanded ? 'Hide One-Screen Loupe' : 'Open One-Screen Loupe'}
        </button>
      </div>

      ${visibleNamed.length === 0 ? `
        <div class="empty-state">
          <p style="margin: 0; font-weight: 600;">No photos in this view</p>
          <p style="margin: 4px 0 0; font-size: 0.82rem;">Use the Import buttons above (or drag-and-drop raw .JPG files here).</p>
        </div>
      ` : `
        <div class="batch-action-bar" aria-label="Per-Photo Batch Approval Toolbar">
          <div class="row-gap" style="gap:6px;">
            <strong id="batch-photo-selected-count" style="font-size:0.8rem;">${state.selectedPhotoIds.size} selected</strong>
            <button id="btn-photo-select-pending" class="btn btn-ghost btn-sm" type="button" ${qaSummary.pendingCount === 0 ? 'disabled' : ''}>Select Pending (${qaSummary.pendingCount})</button>
            <button id="btn-photo-select-all" class="btn btn-ghost btn-sm" type="button">Select All (${visibleNamed.length})</button>
            <button id="btn-photo-clear-select" class="btn btn-ghost btn-sm" type="button">Clear</button>
          </div>
          <div class="row-gap">
            <button id="btn-batch-approve-photos" class="btn btn-pass btn-sm" type="button" ${state.selectedPhotoIds.size === 0 ? 'disabled' : ''}>${state.selectedPhotoIds.size > 0 ? `Batch Approve Selected (${state.selectedPhotoIds.size})` : 'Batch Approve Selected'}</button>
            <button id="btn-batch-reshoot-photos" class="btn btn-warn btn-sm" type="button" ${state.selectedPhotoIds.size === 0 ? 'disabled' : ''}>${state.selectedPhotoIds.size > 0 ? `Batch Reshoot (${state.selectedPhotoIds.size})` : 'Batch Reshoot'}</button>
          </div>
        </div>
        <div class="photo-list">
          ${visibleNamed.map((item) => renderPhotoCardHtml(set, item, activeItems, setConsents)).join('')}
        </div>
      `}

      ${supersededItems.length > 0 ? `
        <details class="details-box" style="margin-top: 14px;">
          <summary>Traceable Superseded / Rejected Originals &amp; Test Fixtures (${supersededItems.length})</summary>
          <div class="stack-sm" style="margin-top: 8px;">
            ${supersededItems.map((it) => `
              <div style="padding:8px 10px; border:1px solid var(--border); border-radius:8px; background:#fff; font-size:0.8rem;">
                <strong class="mono">${esc(it.image.originalFileName)}</strong>
                • Status: <strong>${it.superseded ? `Replaced by ${esc(it.image.supersededByImageId)}` : 'Test Fixture (Excluded)'}</strong>
                ${it.image.reshootReason ? `• Reshoot reason: ${esc(it.image.reshootReason)}` : ''}
              </div>
            `).join('')}
          </div>
        </details>
      ` : ''}
    </div>
  `;

  wireSetWorkspaceEvents(set, validation, activeItems, rightItem);
  hydrateMissingRemoteThumbnails(setImages);
  if (state.reviewPane.expanded && leftItem && rightItem) {
    hydrateSplitLoupeImages(set.setId, leftItem, rightItem, mySeq);
  }
}

function renderIntegratedReviewPaneHtml(set, activeItems, sharpChoices, leftItem, rightItem, leftSrc, rightSrc, setConsents) {
  if (!state.reviewPane.expanded) return '';
  if (!leftItem || !rightItem) return '';

  const img = rightItem.image;
  const zoom = state.reviewPane.zoom || 1;
  const secondState = getSecondReviewState(img);
  const consentState = evaluateImageConsent(set, rightItem, setConsents);
  const activeReviewer = state.meta?.activeReviewerId || 'Reviewer-1';

  return `
    <section class="review-workspace" aria-label="One-Screen Set Review Split Workspace">
      <div class="row-between" style="margin-bottom: 8px;">
        <div>
          <strong style="font-size: 0.96rem;">One-Screen Set Review Split View</strong>
          <span style="font-size:0.78rem; color:#94A3B8; margin-left:8px;">Synchronized zoom &amp; pan • Active Reviewer: <strong class="mono" style="color:#F8FAFC;">${esc(activeReviewer)}</strong></span>
        </div>
        <div class="row-gap">
          ${[1, 2, 4].map((z) => `
            <button class="btn btn-sm ${zoom === z ? 'btn-primary' : 'btn-secondary'}" type="button" data-rev-zoom="${z}">${z}×</button>
          `).join('')}
        </div>
      </div>

      <div class="review-filmstrip">
        ${activeItems.map((it) => {
          const thumb = state.thumbnails.get(it.imageId);
          const isSel = it.imageId === rightItem.imageId;
          const badge = isImageRejectedOrHeld(it.image) ? '!' : (it.image.qaStatus === 'Internally Approved' ? '✓' : '');
          return `
            <button type="button" class="filmstrip-item ${isSel ? 'active' : ''}" data-pick-review-right="${esc(it.imageId)}">
              ${thumb ? `<img src="${thumb}" alt="${esc(it.fileName)}">` : `<div style="height:52px;display:flex;align-items:center;justify-content:center;">${esc(it.sequenceCode)}</div>`}
              <div>${esc(it.sequenceCode)} ${badge}</div>
            </button>
          `;
        }).join('')}
      </div>

      <div class="compare-grid">
        <div class="compare-pane">
          <div class="row-between">
            <span class="badge badge-pass">Clear Reference</span>
            <select id="rev-left-select" class="select select-sm" style="max-width: 240px; background:#0D1117; color:#F8FAFC; border-color:#30363D;">
              ${(sharpChoices.length > 0 ? sharpChoices : activeItems).map((s) => `<option value="${esc(s.imageId)}" ${s.imageId === leftItem.imageId ? 'selected' : ''}>${esc(s.fileName)}</option>`).join('')}
            </select>
          </div>
          <div id="rev-left-viewport" class="compare-viewport">
            ${leftSrc
              ? `<img src="${leftSrc}" alt="Reference" style="transform: scale(${zoom});">`
              : ((state.thumbnails.has(leftItem.imageId) || leftItem.deliveryJpeg || leftItem.image?.storagePath || leftItem.image?.thumbnailPath)
                ? '<div class="loupe-loading-state"><span class="spinner" aria-hidden="true"></span><span>Loading preview…</span></div>'
                : '<div class="thumb-placeholder">No Preview</div>')}
          </div>
          <div style="font-family:var(--font-mono); font-size:0.74rem; color:#CBD5E1;">
            ${esc(leftItem.image.exif?.aperture || 'Missing')} • ${esc(leftItem.image.exif?.exposureTime || 'Missing')} • ISO ${esc(leftItem.image.exif?.iso || 'Missing')} • ${esc(leftItem.image.exif?.focalLength || 'Missing')}
          </div>
        </div>

        <div class="compare-pane">
          <div class="row-between">
            <span class="badge badge-info">Candidate: ${esc(rightItem.fileName)}</span>
            <span class="badge ${img.qaStatus === 'Internally Approved' ? 'badge-pass' : (isImageRejectedOrHeld(img) ? 'badge-danger' : 'badge-warn')}">
              ${esc(img.qaStatus || 'Awaiting QA')}
            </span>
          </div>
          <div id="rev-right-viewport" class="compare-viewport">
            ${rightSrc
              ? `<img src="${rightSrc}" alt="Candidate" style="transform: scale(${zoom});">`
              : ((state.thumbnails.has(rightItem.imageId) || rightItem.deliveryJpeg || rightItem.image?.storagePath || rightItem.image?.thumbnailPath)
                ? '<div class="loupe-loading-state"><span class="spinner" aria-hidden="true"></span><span>Loading preview…</span></div>'
                : '<div class="thumb-placeholder">No Preview</div>')}
          </div>
          <div style="font-family:var(--font-mono); font-size:0.74rem; color:#CBD5E1;">
            ${esc(img.exif?.aperture || 'Missing')} • ${esc(img.exif?.exposureTime || 'Missing')} • ISO ${esc(img.exif?.iso || 'Missing')} • ${esc(img.exif?.focalLength || 'Missing')}
          </div>
        </div>
      </div>

      ${img.reshootReason ? `
        <div style="margin-top:10px; padding:9px 12px; border-radius:9px; background:#7F1D1D; color:#FEE2E2; font-size:0.82rem;">
          <strong>Reshoot Requested (Visible to Collector):</strong> ${esc(img.reshootReason)}
        </div>
      ` : ''}

      ${img.aiAnalysis ? `
        <div class="ai-card-dark">
          <strong>Gemini AI (${esc(img.aiAnalysis.model || 'gemini-3.5-flash-lite')}, ${Math.round((Number(img.aiAnalysis.confidence) || 0.75) * 100)}%):</strong>
          <span class="mono">${esc(img.aiAnalysis.tf)}_${esc(img.aiAnalysis.imageType)}${img.aiAnalysis.bokehStrength ? '_' + esc(img.aiAnalysis.bokehStrength) : ''}</span>
          • Bucket <span class="mono">${esc(img.aiAnalysis.collectionBucket)}</span>
          • Subject <span class="mono">${esc(img.aiAnalysis.clientSubject || 'Hold / Unresolved')}</span>
          — ${esc(img.aiAnalysis.rationale || '')}
          ${Array.isArray(img.aiAnalysis.complianceFlags) && img.aiAnalysis.complianceFlags.length > 0
            ? `<div style="margin-top:4px; color:#FDE68A;">Flags: ${img.aiAnalysis.complianceFlags.map((f) => esc(f)).join(', ')}</div>`
            : ''}
        </div>
      ` : ''}

      ${rightItem.warnings.length > 0 ? `
        <div style="margin-top:10px; padding:8px 12px; border-radius:9px; background:#78350F; color:#FEF3C7; font-size:0.8rem;">
          ${rightItem.warnings.map((w) => esc(w)).join(' • ')}
        </div>
      ` : ''}

      <div class="review-controls-dark">
        <div class="controls-grid" style="margin-top: 0;">
          <div>
            <span class="field-label">T / F (Independent of QA &amp; Zoom)</span>
            <div class="tf-segment" style="background:#0D1117;">
              <button type="button" class="tf-btn ${img.tf === 'T' ? 'active-t' : ''}" style="color:#E2E8F0;" data-rev-tf="T">T (True)</button>
              <button type="button" class="tf-btn ${img.tf === 'F' ? 'active-f' : ''}" style="color:#E2E8F0;" data-rev-tf="F">F (False)</button>
            </div>
          </div>
          <div>
            <label class="field-label" for="rev-img-type">ImageType</label>
            <select id="rev-img-type" class="select select-sm">
              ${IMAGE_TYPES.map((t) => `<option value="${t.code}" ${img.imageType === t.code ? 'selected' : ''}>${t.code}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="rev-severity">Blur Severity</label>
            <select id="rev-severity" class="select select-sm">
              <option value="">-- Select Severity --</option>
              ${BLUR_SEVERITIES.map((s) => `<option value="${s}" ${img.blurSeverity === s ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="rev-extent">Blur Extent</label>
            <select id="rev-extent" class="select select-sm">
              <option value="">-- Select Extent --</option>
              ${BLUR_EXTENTS.map((ex) => `<option value="${ex}" ${img.blurExtent === ex ? 'selected' : ''}>${ex}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="rev-qa-status">Internal QA Decision</label>
            <select id="rev-qa-status" class="select select-sm">
              ${QA_STATUSES.map((st) => `<option value="${st}" ${img.qaStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
            </select>
          </div>
          <div style="display:flex; align-items:end; gap:8px;">
            <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.8rem; color:#F8FAFC; min-height:38px;">
              <input id="rev-zoom-used" type="checkbox" ${img.zoomUsedAtCapture ? 'checked' : ''}>
              Zoom used at capture
            </label>
          </div>
        </div>

        ${img.imageType === 'Bokeh' ? `
          <div class="controls-grid">
            <div>
              <label class="field-label" for="rev-bokeh-str">Bokeh Strength (Required)</label>
              <select id="rev-bokeh-str" class="select select-sm">
                <option value="">-- Weak / Strong --</option>
                ${BOKEH_STRENGTHS.map((s) => `<option value="${s}" ${img.bokehStrength === s ? 'selected' : ''}>${s}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="field-label" for="rev-bokeh-src">Bokeh Source (Required)</label>
              <select id="rev-bokeh-src" class="select select-sm">
                <option value="">-- Optical / Software --</option>
                ${BOKEH_SOURCES.map((s) => `<option value="${s.code}" ${img.bokehSource === s.code ? 'selected' : ''}>${s.label}</option>`).join('')}
              </select>
            </div>
            <div style="display:flex; align-items:end;">
              <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.79rem; color:#F8FAFC; min-height:38px;">
                <input id="rev-bokeh-coexist" type="checkbox" ${img.bokehSubjectBlurCoexists ? 'checked' : ''}>
                Subject blur also present
              </label>
            </div>
          </div>
        ` : ''}

        <div class="controls-grid">
          <div>
            <label class="field-label" for="rev-bucket">Collection Bucket Override</label>
            <select id="rev-bucket" class="select select-sm">
              <option value="">Same as Set (${esc(set.collectionBucket || 'FoodDaily')})</option>
              ${COLLECTION_BUCKETS.map((b) => `<option value="${b.code}" ${img.overrideBucket === b.code ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="rev-subject">Client Subject Override</label>
            <select id="rev-subject" class="select select-sm">
              <option value="">Same as Set (${esc(set.subjectCategory || 'UNRESOLVED')})</option>
              ${SUBJECT_CATEGORIES.map((s) => `<option value="${s.code}" ${img.overrideSubject === s.code ? 'selected' : ''}>${s.code}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="rev-qa-note">Reviewer Note</label>
            <input id="rev-qa-note" class="input input-sm" type="text" placeholder="Visible to reviewer & manifest QC Notes" value="${esc(img.qcNotes || '')}">
          </div>
        </div>

        <div class="row-between" style="margin-top: 10px; padding-top: 10px; border-top: 1px solid #30363D;">
          <div class="row-gap">
            <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.79rem; color:#F8FAFC;">
              <input id="rev-borderline" type="checkbox" ${img.borderline ? 'checked' : ''}>
              Borderline
            </label>
            <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.79rem; color:#F8FAFC;">
              <input id="rev-has-people" type="checkbox" ${img.hasIdentifiablePeople ? 'checked' : ''}>
              Identifiable People
            </label>
            ${img.hasIdentifiablePeople ? `
              <input id="rev-people-count" class="input input-sm mono" type="number" min="1" max="50" value="${Number(img.identifiablePeopleCount) || 1}" style="width:68px;" title="Identifiable people count">
            ` : ''}
            <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.79rem; color:#F8FAFC;">
              <input id="rev-has-pets" type="checkbox" ${img.hasIdentifiablePets ? 'checked' : ''}>
              Identifiable Pet
            </label>
            <input id="rev-subject-ref" class="input input-sm mono" type="text" placeholder="Ref ID (P-001)" value="${esc(img.subjectRefId || '')}" style="width:120px;">
            ${consentState.required && !consentState.satisfied ? `<span class="badge badge-danger">${esc(consentState.missingReason)}</span>` : ''}
          </div>

          <div class="row-gap">
            <button id="btn-rev-ai-check" class="btn btn-primary btn-sm" type="button" ${state.aiBusy ? 'disabled' : ''}>${state.aiBusy ? '<span class="spinner spinner-sm spinner-ai" aria-hidden="true"></span><span>AI Checking…</span>' : 'AI Check'}</button>
            <button id="btn-rev-reshoot" class="btn btn-danger btn-sm" type="button">Request Reshoot</button>
            <button id="btn-rev-replace" class="btn btn-secondary btn-sm" type="button">Upload Replacement</button>
            <input id="input-rev-replace" type="file" accept="image/jpeg,.jpg,.jpeg" class="sr-only">
          </div>
        </div>

        ${secondState.required ? `
          <div style="margin-top:10px; padding:10px; border-radius:9px; background:#1E293B; border:1px solid #475569;">
            <div class="row-between" style="margin-bottom:6px;">
              <strong style="font-size:0.82rem;">Second-Reviewer Queue (${secondState.resolved ? 'Resolved' : 'Required'})</strong>
              <span style="font-size:0.75rem; color:#CBD5E1;">Primary QA: <span class="mono">${esc(img.qaReviewerId || activeReviewer)}</span></span>
            </div>
            <div class="controls-grid" style="margin-top:0;">
              <div>
                <label class="field-label" for="rev-2nd-id">2nd Reviewer ID (Must Differ)</label>
                <input id="rev-2nd-id" class="input input-sm mono" type="text" placeholder="Reviewer-2" value="${esc(img.secondReviewerId || '')}">
              </div>
              <div>
                <label class="field-label" for="rev-2nd-dec">2nd Reviewer Decision</label>
                <select id="rev-2nd-dec" class="select select-sm">
                  ${SECOND_REVIEW_DECISIONS.map((d) => `<option value="${d}" ${(img.secondReviewDecision || 'Pending') === d ? 'selected' : ''}>${d}</option>`).join('')}
                </select>
              </div>
              ${img.secondReviewDecision === 'Disagree - Escalate' ? `
                <div>
                  <label class="field-label" for="rev-lead-id">Lead Reviewer ID</label>
                  <input id="rev-lead-id" class="input input-sm mono" type="text" placeholder="Lead-1" value="${esc(img.leadReviewerId || '')}">
                </div>
                <div>
                  <label class="field-label" for="rev-lead-dec">Lead Final Decision</label>
                  <select id="rev-lead-dec" class="select select-sm">
                    <option value="">-- Lead Decision --</option>
                    <option value="Approve" ${img.leadDecision === 'Approve' ? 'selected' : ''}>Approve</option>
                    <option value="Reshoot" ${img.leadDecision === 'Reshoot' ? 'selected' : ''}>Reshoot</option>
                    <option value="Hold" ${img.leadDecision === 'Hold' ? 'selected' : ''}>Hold</option>
                  </select>
                </div>
              ` : ''}
            </div>
          </div>
        ` : ''}
      </div>
    </section>
  `;
}

function renderPhotoCardHtml(set, item, allActive, setConsents) {
  const img = item.image;
  const exif = img.exif || {};
  const thumb = state.thumbnails.get(img.id);
  const fullIndex = allActive.findIndex((x) => x.imageId === img.id);
  const secondState = getSecondReviewState(img);
  const consentState = evaluateImageConsent(set, item, setConsents);

  let exifBadgeClass = 'badge-warn';
  let exifBadgeText = 'EXIF Warning';
  if (exif.status === 'OK') {
    exifBadgeClass = 'badge-pass';
    exifBadgeText = 'EXIF OK';
  } else if (exif.status === 'HEIC') {
    exifBadgeClass = 'badge-danger';
    exifBadgeText = 'HEIC (Needs .JPG)';
  } else if (exif.status === 'Partial') {
    exifBadgeClass = 'badge-warn';
    exifBadgeText = 'EXIF Partial';
  } else if (exif.status === 'Missing') {
    exifBadgeClass = 'badge-danger';
    exifBadgeText = 'EXIF Missing';
  }

  const wsId = state.meta?.supabaseConfig?.workspaceId || 'default';
  const hasSupa = Boolean(state.meta?.supabaseConfig?.url && state.meta?.supabaseConfig?.anonKey);
  const resolvedRemotePath = img.storagePath || (hasSupa ? buildOriginalStoragePath(wsId, img) : null);

  return `
    <article class="photo-card ${item.errors.length > 0 || img.needsLegacyReview ? 'has-error' : ''}" data-image-card="${esc(img.id)}">
      <div class="photo-card-grid">
        <div class="photo-thumb-wrap" data-cloud-thumb-slot="${esc(img.id)}" data-open-lightbox="${esc(img.id)}" title="Tap to inspect full resolution">
          ${thumb
            ? `<img src="${thumb}" alt="${esc(item.fileName)}">`
            : thumbPlaceholderHtml(img)
          }
          <div class="photo-ai-overlay" data-ai-card-overlay="${esc(img.id)}" ${isImageAiLoading(img.id) ? '' : 'hidden'}>
            <span class="spinner spinner-sm spinner-ai" aria-hidden="true"></span>
            <span>AI Checking…</span>
          </div>
        </div>
        <input type="file" accept="image/jpeg,.jpg,.jpeg" class="sr-only" data-replace-file-input="${esc(img.id)}">

        <div style="min-width: 0;">
          <div class="row-between">
            <div style="min-width: 0;">
              <div class="photo-filename">${esc(item.fileName)}</div>
              <div class="photo-orig-name">
                Source: ${esc(img.originalFileName)} • ${formatBytes(img.byteLength)}
                ${img.sha256 ? `• SHA256: <span class="mono">${esc(img.sha256.slice(0, 10))}</span>` : ''}
                ${img.replacesImageId ? `• Replaces rejected ${esc(img.replacesImageId.slice(0, 12))}` : ''}
              </div>
            </div>
            <div class="row-gap">
              <span class="badge ${exifBadgeClass}">${esc(exifBadgeText)}</span>
              ${(img.isAutoSelectedSharpRef || set.primaryReferenceImageId === img.id) ? '<span class="badge badge-sharp-ref">★ Sharp Ref</span>' : ''}
              ${(img.aiAnalysis?.fitsSetSubject === false || img.aiAnalysis?.isUnusableGarbage) ? '<span class="badge badge-danger">Off-Subject</span>' : ''}
              <span class="badge ${img.qaStatus === 'Internally Approved' ? 'badge-pass' : (isImageRejectedOrHeld(img) ? 'badge-danger' : 'badge-warn')}">
                ${esc(img.qaStatus || img.qcStatus || 'Awaiting QA')}
              </span>
              ${img.aiAnalysis ? `<span class="badge ${img.aiAnalysis.needsManualReview ? 'badge-warn' : 'badge-ai'}">${img.aiAnalysis.needsManualReview ? 'AI Flagged' : 'AI Checked'} · ${Math.round((Number(img.aiAnalysis.confidence) || 0.75) * 100)}%</span>` : ''}
              ${typeof img.aiAnalysis?.qualityScore === 'number' ? `<span class="curate-score-pill">Q:${img.aiAnalysis.qualityScore} · S:${img.aiAnalysis.sharpnessScore ?? '—'}</span>` : ''}
              ${img.hasPreservedHeic ? `<span class="badge badge-info">HEIC Preserved (${esc(img.heicConversionStatus || 'Verified')})</span>` : ''}
              ${img.needsLegacyReview ? '<span class="badge badge-danger">Legacy Review</span>' : ''}
              ${!secondState.resolved ? '<span class="badge badge-warn">2nd Review Needed</span>' : ''}
              ${consentState.required && !consentState.satisfied ? '<span class="badge badge-danger">Consent Missing</span>' : ''}
            </div>
          </div>

          ${item.errors.length > 0 ? `
            <div style="margin-top: 8px; padding: 7px 10px; border-radius: 8px; background: var(--danger-soft); color: var(--danger); font-size: 0.78rem; font-weight: 600;">
              ${item.errors.map((e) => esc(e)).join(' • ')}
            </div>
          ` : ''}

          ${img.aiAnalysis ? `
            <div class="ai-card">
              <strong>Gemini AI (${esc(img.aiAnalysis.model || 'gemini-3.5-flash-lite')}):</strong>
              Suggested <span class="mono">${esc(img.aiAnalysis.tf)}_${esc(img.aiAnalysis.imageType)}${img.aiAnalysis.bokehStrength ? '_' + esc(img.aiAnalysis.bokehStrength) : ''}</span>
              • Bucket <span class="mono">${esc(img.aiAnalysis.collectionBucket)}</span>
              • Subject <span class="mono">${esc(img.aiAnalysis.clientSubject || 'Hold / Unresolved')}</span>
              — ${esc(img.aiAnalysis.rationale || '')}
              ${img.aiAnalysis.fitsSetSubject === false || img.aiAnalysis.isUnusableGarbage
                ? `<div style="margin-top:3px; font-weight:700; color:#991B1B;">Subject Fit Mismatch: ${esc(img.aiAnalysis.subjectFitReason || 'Does not match assigned Set subject.')}</div>`
                : ''}
              ${Array.isArray(img.aiAnalysis.complianceFlags) && img.aiAnalysis.complianceFlags.length > 0
                ? `<div style="margin-top:3px; font-weight:600; color:#92400E;">Flags: ${img.aiAnalysis.complianceFlags.map((f) => esc(f)).join(', ')}</div>`
                : ''}
            </div>
          ` : ''}

          ${img.similarityWarning ? `
            <div style="margin-top: 6px; padding: 6px 10px; border-radius: 8px; background: var(--warn-soft); color: #92400E; font-size: 0.77rem;">
              ${esc(img.similarityWarning)}
            </div>
          ` : ''}

          ${img.reshootReason ? `
            <div style="margin-top: 6px; padding: 6px 10px; border-radius: 8px; background: var(--danger-soft); color: var(--danger); font-size: 0.77rem;">
              <strong>Reshoot Reason:</strong> ${esc(img.reshootReason)}
            </div>
          ` : ''}

          ${item.unconvertedHeic ? `
            <div style="margin-top: 8px;">
              <button class="btn btn-warn btn-sm" type="button" data-attach-jpg="${esc(img.id)}">
                Attach Converted EXIF-Verified .JPG &amp; Retain .HEIC
              </button>
              <input type="file" accept="image/jpeg,.jpg,.jpeg" class="sr-only" data-attach-jpg-input="${esc(img.id)}">
            </div>
          ` : ''}

          <div class="controls-grid">
            <div>
              <span class="field-label">True / False</span>
              <div class="tf-segment">
                <button type="button" class="tf-btn ${img.tf === 'T' ? 'active-t' : ''}" data-set-tf="${esc(img.id)}" data-val="T">T (True)</button>
                <button type="button" class="tf-btn ${img.tf === 'F' ? 'active-f' : ''}" data-set-tf="${esc(img.id)}" data-val="F">F (False)</button>
              </div>
            </div>

            <div>
              <label class="field-label" for="type-${esc(img.id)}">ImageType</label>
              <select id="type-${esc(img.id)}" class="select select-sm" data-set-type="${esc(img.id)}">
                ${IMAGE_TYPES.map((t) => `<option value="${t.code}" ${img.imageType === t.code ? 'selected' : ''}>${t.code}</option>`).join('')}
              </select>
            </div>

            ${img.imageType === 'Bokeh' ? `
              <div>
                <label class="field-label" for="bstr-${esc(img.id)}">Bokeh Strength</label>
                <select id="bstr-${esc(img.id)}" class="select select-sm" data-set-bokeh-strength="${esc(img.id)}">
                  <option value="">-- Select --</option>
                  ${BOKEH_STRENGTHS.map((s) => `<option value="${s}" ${img.bokehStrength === s ? 'selected' : ''}>${s}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="field-label" for="bsrc-${esc(img.id)}">Bokeh Source</label>
                <select id="bsrc-${esc(img.id)}" class="select select-sm" data-set-bokeh-source="${esc(img.id)}">
                  <option value="">-- Optical / Software --</option>
                  ${BOKEH_SOURCES.map((s) => `<option value="${s.code}" ${img.bokehSource === s.code ? 'selected' : ''}>${s.label}</option>`).join('')}
                </select>
              </div>
            ` : ''}
          </div>

          <div class="exif-strip">
            <span class="exif-kv"><strong>Bucket:</strong> ${esc(item.effectiveBucket)}</span>
            <span class="exif-kv"><strong>Subject:</strong> ${esc(item.effectiveSubject || 'Unresolved')}</span>
            <span class="exif-kv"><strong>Aperture:</strong> ${esc(exif.aperture || 'Missing')}</span>
            <span class="exif-kv"><strong>Shutter:</strong> ${esc(exif.exposureTime || 'Missing')}</span>
            <span class="exif-kv"><strong>ISO:</strong> ${esc(exif.iso || 'Missing')}</span>
            <span class="exif-kv"><strong>Focal:</strong> ${esc(exif.focalLength || 'Missing')}</span>
          </div>

          <details class="details-box" ${img.needsLegacyReview ? 'open' : ''}>
            <summary>Overrides, Blur Severity/Extent, People/Pet Consent &amp; QA</summary>
            <div class="controls-grid" style="margin-top: 8px;">
              <div>
                <label class="field-label">Bucket Override</label>
                <select class="select select-sm" data-override-bucket="${esc(img.id)}">
                  <option value="">Same as Set (${esc(set.collectionBucket || 'FoodDaily')})</option>
                  ${COLLECTION_BUCKETS.map((b) => `<option value="${b.code}" ${img.overrideBucket === b.code ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="field-label">Client Subject Override</label>
                <select class="select select-sm" data-override-subject="${esc(img.id)}">
                  <option value="">Same as Set (${esc(set.subjectCategory || 'Unresolved')})</option>
                  ${SUBJECT_CATEGORIES.map((s) => `<option value="${s.code}" ${img.overrideSubject === s.code ? 'selected' : ''}>${s.code}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="field-label">Lighting Override</label>
                <select class="select select-sm" data-override-lighting="${esc(img.id)}">
                  <option value="">Same as Set (${esc(set.lightingCategory)})</option>
                  ${LIGHTING_CATEGORIES.map((l) => `<option value="${l.code}" ${img.overrideLighting === l.code ? 'selected' : ''}>${l.code}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="field-label">Device Override</label>
                <select class="select select-sm" data-override-device="${esc(img.id)}">
                  <option value="">Same as Set (${esc(set.deviceId)})</option>
                  ${state.devices.map((d) => `<option value="${esc(d.deviceId)}" ${img.overrideDeviceId === d.deviceId ? 'selected' : ''}>${esc(d.deviceId)}</option>`).join('')}
                </select>
              </div>
            </div>
            ${img.needsLegacyReview ? `
              <div style="margin-top:8px;">
                <button class="btn btn-warn btn-sm" type="button" data-clear-legacy="${esc(img.id)}">Mark Legacy Fields Reviewed</button>
              </div>
            ` : ''}
          </details>

          <div class="photo-actions-row">
            <div class="photo-actions-group">
              <label class="photo-select-check">
                <input type="checkbox" data-select-photo="${esc(img.id)}" ${state.selectedPhotoIds.has(img.id) ? 'checked' : ''}>
                <span>Select</span>
              </label>
              ${img.qaStatus !== 'Internally Approved' ? `<button class="btn btn-pass btn-sm" type="button" data-card-approve="${esc(img.id)}">Approve ✓</button>` : '<span class="badge badge-pass">Approved ✓</span>'}
              <button class="btn btn-warn btn-sm" type="button" data-card-reshoot="${esc(img.id)}">Reshoot</button>
              <button class="btn btn-secondary btn-sm" type="button" data-move-up="${esc(img.id)}" ${fullIndex <= 0 ? 'disabled' : ''}>↑</button>
              <button class="btn btn-secondary btn-sm" type="button" data-move-down="${esc(img.id)}" ${fullIndex >= allActive.length - 1 ? 'disabled' : ''}>↓</button>
              <button class="btn btn-primary btn-sm" type="button" data-inspect-in-pane="${esc(img.id)}">Inspect in Split View</button>
              <button class="btn btn-secondary btn-sm" type="button" data-ai-check="${esc(img.id)}" ${state.aiBusy ? 'disabled' : ''}>${isImageAiLoading(img.id) ? '<span class="spinner spinner-sm spinner-ai" aria-hidden="true"></span><span>Checking…</span>' : (state.aiBusy ? 'AI…' : 'AI Check')}</button>
            </div>
            <button class="btn btn-danger btn-sm" type="button" data-delete-image="${esc(img.id)}">Remove</button>
          </div>
        </div>
      </div>
    </article>
  `;
}

async function applyImageUpdateWithReopen(img, patch) {
  const updated = reopenReviewOnEdit(img, { ...img, ...patch });
  if (updated.reviewReopenedAt && updated.reviewReopenedAt !== img.reviewReopenedAt) {
    showToast('Label changed on reviewed image — QA & 2nd review reopened.', 'warn');
  }
  await db.updateImage(updated);
  await refreshData();
}

function wireSetWorkspaceEvents(set, _validation, activeItems, rightItem) {
  document.getElementById('btn-back-sets')?.addEventListener('click', () => {
    state.activeSetId = null;
    state.selectedPhotoIds.clear();
    render();
  });

  const promoteBtn = document.getElementById('btn-promote-draft');
  promoteBtn?.addEventListener('click', async () => {
    const done = setButtonLoading(promoteBtn, 'Assigning ID…');
    try {
      const promoted = await db.promoteDraftSet(set.setId);
      await refreshData();
      state.activeSetId = promoted.setId;
      state.selectedExportSetIds.add(promoted.setId);
      showToast(`Assigned official ID ${promoted.setId}.`, 'pass');
      render();
    } catch (err) {
      done();
      showToast(err.message, 'danger');
    }
  });

  document.getElementById('btn-set-guide')?.addEventListener('click', () => {
    openShootingGuideModal({
      bucketCode: set.collectionBucket || 'FoodDaily',
      lightingCode: set.lightingCategory || 'Daylight',
      setFolderName: computeSetFolderName(set)
    });
  });

  document.getElementById('btn-auto-curate-set')?.addEventListener('click', async () => {
    await openBatchCurateModal(set.setId, { autoAnalyze: true });
  });

  const aiSetBtn = document.getElementById('btn-ai-check-set');
  aiSetBtn?.addEventListener('click', async () => {
    const jpgItems = activeItems.filter((it) => it.deliveryJpeg || it.image?.storagePath);
    if (jpgItems.length === 0) {
      showToast('No delivery .JPG images in this Set to analyze.', 'warn');
      return;
    }
    const unchecked = jpgItems.filter((it) => !it.image?.aiAnalysis);
    let targetItems = unchecked;
    if (targetItems.length === 0) {
      if (!confirm(`All ${jpgItems.length} photo(s) in this Set already have AI results. Re-run Gemini Vision on all ${jpgItems.length} photos?`)) {
        return;
      }
      targetItems = jpgItems;
    }
    const done = setButtonLoading(aiSetBtn, 'AI Checking…');
    try {
      await runGeminiCheckBatch(targetItems.map((it) => ({ set, img: it.image })), { label: set.setId });
    } finally {
      done();
    }
    renderSetWorkspace(set.setId);
  });

  document.getElementById('btn-edit-set')?.addEventListener('click', () => openEditSetModal(set));
  document.getElementById('btn-open-consent')?.addEventListener('click', () => openConsentModal(set));

  const deleteSetBtn = document.getElementById('btn-delete-set');
  deleteSetBtn?.addEventListener('click', async () => {
    if (!confirm(`Delete ${set.setId}? ${set.setId} will remain permanently retired and never reused.`)) return;
    const done = setButtonLoading(deleteSetBtn, 'Deleting…');
    try {
      await db.deleteSet(set.setId);
      await refreshData();
      state.activeSetId = null;
      showToast(`Deleted & retired ${set.setId}.`, 'warn');
      render();
    } catch (err) {
      done();
      showToast(err.message, 'danger');
    }
  });

  const photoInput = document.getElementById('input-import-photos');
  const fileInput = document.getElementById('input-import-files');
  document.getElementById('btn-import-photos')?.addEventListener('click', () => photoInput?.click());
  document.getElementById('btn-import-files')?.addEventListener('click', () => fileInput?.click());

  photoInput?.addEventListener('change', (e) => {
    if (e.target.files?.length) handleFileImports(set, e.target.files);
    e.target.value = '';
  });
  fileInput?.addEventListener('change', (e) => {
    if (e.target.files?.length) handleFileImports(set, e.target.files);
    e.target.value = '';
  });

  const dropzone = document.getElementById('import-dropzone');
  dropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('drag-over'));
  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) handleFileImports(set, e.dataTransfer.files);
  });

  viewRoot.querySelectorAll('[data-photo-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.photoFilter = btn.dataset.photoFilter;
      renderSetWorkspace(set.setId);
    });
  });

  document.getElementById('btn-toggle-review-pane')?.addEventListener('click', () => {
    state.reviewPane.expanded = !state.reviewPane.expanded;
    renderSetWorkspace(set.setId);
  });

  // Synchronized pan/scroll in One-Screen Review Split Pane
  const leftVp = document.getElementById('rev-left-viewport');
  const rightVp = document.getElementById('rev-right-viewport');
  if (leftVp && rightVp) {
    let syncing = false;
    const syncScroll = (src, dst) => {
      if (syncing) return;
      syncing = true;
      dst.scrollLeft = src.scrollLeft;
      dst.scrollTop = src.scrollTop;
      requestAnimationFrame(() => { syncing = false; });
    };
    leftVp.addEventListener('scroll', () => syncScroll(leftVp, rightVp));
    rightVp.addEventListener('scroll', () => syncScroll(rightVp, leftVp));
  }

  viewRoot.querySelectorAll('[data-rev-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reviewPane.zoom = Number(btn.dataset.revZoom);
      renderSetWorkspace(set.setId);
    });
  });

  viewRoot.querySelectorAll('[data-pick-review-right]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reviewPane.rightId = btn.dataset.pickReviewRight;
      renderSetWorkspace(set.setId);
    });
  });

  document.getElementById('rev-left-select')?.addEventListener('change', (e) => {
    state.reviewPane.leftId = e.target.value;
    renderSetWorkspace(set.setId);
  });

  if (rightItem) {
    const rImg = rightItem.image;
    const activeReviewer = state.meta?.activeReviewerId || 'Reviewer-1';

    viewRoot.querySelectorAll('[data-rev-tf]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await applyImageUpdateWithReopen(rImg, { tf: btn.dataset.revTf });
        renderSetWorkspace(set.setId);
      });
    });

    document.getElementById('rev-img-type')?.addEventListener('change', async (e) => {
      const val = e.target.value;
      const patch = { imageType: val };
      if (val !== 'Bokeh') {
        patch.bokehStrength = null;
        patch.bokehSource = null;
      }
      if (val === 'Sharp') {
        patch.blurSeverity = 'Not Applicable';
        patch.blurExtent = 'Not Applicable';
      }
      if (val === 'Zoom') {
        patch.zoomUsedAtCapture = true;
      }
      await applyImageUpdateWithReopen(rImg, patch);
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-severity')?.addEventListener('change', async (e) => {
      await applyImageUpdateWithReopen(rImg, { blurSeverity: e.target.value });
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-extent')?.addEventListener('change', async (e) => {
      await applyImageUpdateWithReopen(rImg, { blurExtent: e.target.value });
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-qa-status')?.addEventListener('change', async (e) => {
      const qaStatus = e.target.value;
      await db.updateImage({
        ...rImg,
        qaStatus,
        qcStatus: qaStatus === 'Internally Approved' ? 'Pass' : (qaStatus === 'Needs Reshoot' ? 'Needs Re-shoot' : 'Pending'),
        qaReviewerId: rImg.qaReviewerId || activeReviewer,
        revision: (Number(rImg.revision) || 1) + 1
      });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-zoom-used')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, zoomUsedAtCapture: e.target.checked });
      await refreshData();
    });

    document.getElementById('rev-bokeh-str')?.addEventListener('change', async (e) => {
      await applyImageUpdateWithReopen(rImg, { bokehStrength: e.target.value || null });
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-bokeh-src')?.addEventListener('change', async (e) => {
      await applyImageUpdateWithReopen(rImg, { bokehSource: e.target.value || null });
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-bokeh-coexist')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, bokehSubjectBlurCoexists: e.target.checked });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-bucket')?.addEventListener('change', async (e) => {
      await applyImageUpdateWithReopen(rImg, { overrideBucket: e.target.value || null });
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-subject')?.addEventListener('change', async (e) => {
      await applyImageUpdateWithReopen(rImg, { overrideSubject: e.target.value || null });
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-qa-note')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, qcNotes: e.target.value.trim() });
      await refreshData();
      showToast('Reviewer note saved.', 'pass', 1600);
    });

    document.getElementById('rev-borderline')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, borderline: e.target.checked });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-has-people')?.addEventListener('change', async (e) => {
      await db.updateImage({
        ...rImg,
        hasIdentifiablePeople: e.target.checked,
        identifiablePeopleCount: e.target.checked ? (Number(rImg.identifiablePeopleCount) || 1) : 0
      });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-people-count')?.addEventListener('change', async (e) => {
      await db.updateImage({
        ...rImg,
        identifiablePeopleCount: Math.max(1, Number(e.target.value) || 1)
      });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-has-pets')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, hasIdentifiablePets: e.target.checked });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-subject-ref')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, subjectRefId: e.target.value.trim() });
      await refreshData();
      showToast('Anonymous subject reference saved.', 'pass', 1500);
    });

    document.getElementById('btn-rev-reshoot')?.addEventListener('click', async () => {
      const reason = prompt('Enter reshoot reason visible to the collector:', rImg.reshootReason || 'Subject blur / focus miss — please reshoot');
      if (reason === null) return;
      await db.updateImage({
        ...rImg,
        qaStatus: 'Needs Reshoot',
        qcStatus: 'Needs Re-shoot',
        reshootReason: reason.trim() || 'Reshoot requested',
        qaReviewerId: rImg.qaReviewerId || activeReviewer,
        revision: (Number(rImg.revision) || 1) + 1
      });
      await refreshData();
      showToast('Reshoot requested. Upload replacement to keep original traceable.', 'warn');
      renderSetWorkspace(set.setId);
    });

    const revAiBtn = document.getElementById('btn-rev-ai-check');
    revAiBtn?.addEventListener('click', async () => {
      const done = setButtonLoading(revAiBtn, 'AI Checking…');
      try {
        await runGeminiCheckOnImage(set, rImg, { insideBatch: false });
      } finally {
        done();
      }
      renderSetWorkspace(set.setId);
    });

    const replaceInput = document.getElementById('input-rev-replace');
    document.getElementById('btn-rev-replace')?.addEventListener('click', () => replaceInput?.click());
    replaceInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      await handleRejectedReplacement(set, rImg, file);
    });

    document.getElementById('rev-2nd-id')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, secondReviewerId: e.target.value.trim() });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-2nd-dec')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, secondReviewDecision: e.target.value });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-lead-id')?.addEventListener('change', async (e) => {
      await db.updateImage({ ...rImg, leadReviewerId: e.target.value.trim() });
      await refreshData();
      renderSetWorkspace(set.setId);
    });

    document.getElementById('rev-lead-dec')?.addEventListener('change', async (e) => {
      const leadDecision = e.target.value;
      const patch = { leadDecision };
      if (leadDecision === 'Approve') patch.qaStatus = 'Internally Approved';
      else if (leadDecision === 'Reshoot') patch.qaStatus = 'Needs Reshoot';
      else if (leadDecision === 'Hold') patch.qaStatus = 'Hold - Review';
      await db.updateImage({ ...rImg, ...patch });
      await refreshData();
      renderSetWorkspace(set.setId);
    });
  }

  // Photo list card handlers
  const getImg = (id) => state.images.find((x) => x.id === id);

  viewRoot.querySelectorAll('[data-inspect-in-pane]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.reviewPane.expanded = true;
      state.reviewPane.rightId = btn.dataset.inspectInPane;
      renderSetWorkspace(set.setId);
      viewRoot.querySelector('.review-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  viewRoot.querySelectorAll('[data-ai-check]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.aiCheck);
      if (!img) return;
      const done = setButtonLoading(btn, 'Checking…');
      try {
        await runGeminiCheckOnImage(set, img, { insideBatch: false });
      } finally {
        done();
      }
      renderSetWorkspace(set.setId);
    });
  });

  viewRoot.querySelectorAll('[data-set-tf]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.setTf);
      if (img) {
        await applyImageUpdateWithReopen(img, { tf: btn.dataset.val });
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-set-type]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const img = getImg(sel.dataset.setType);
      if (!img) return;
      const patch = { imageType: sel.value };
      if (sel.value !== 'Bokeh') {
        patch.bokehStrength = null;
        patch.bokehSource = null;
      }
      if (sel.value === 'Sharp') {
        patch.blurSeverity = 'Not Applicable';
        patch.blurExtent = 'Not Applicable';
      }
      if (sel.value === 'Zoom') patch.zoomUsedAtCapture = true;
      await applyImageUpdateWithReopen(img, patch);
      renderSetWorkspace(set.setId);
    });
  });

  viewRoot.querySelectorAll('[data-set-bokeh-strength]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const img = getImg(sel.dataset.setBokehStrength);
      if (img) {
        await applyImageUpdateWithReopen(img, { bokehStrength: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-set-bokeh-source]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const img = getImg(sel.dataset.setBokehSource);
      if (img) {
        await applyImageUpdateWithReopen(img, { bokehSource: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-override-bucket]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const img = getImg(sel.dataset.overrideBucket);
      if (img) {
        await applyImageUpdateWithReopen(img, { overrideBucket: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-override-subject]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const img = getImg(sel.dataset.overrideSubject);
      if (img) {
        await applyImageUpdateWithReopen(img, { overrideSubject: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-override-lighting]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const img = getImg(sel.dataset.overrideLighting);
      if (img) {
        await applyImageUpdateWithReopen(img, { overrideLighting: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-override-device]').forEach((sel) => {
    sel.addEventListener('change', async () => {
      const img = getImg(sel.dataset.overrideDevice);
      if (img) {
        await applyImageUpdateWithReopen(img, { overrideDeviceId: sel.value || null });
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-clear-legacy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.clearLegacy);
      if (img) {
        await db.updateImage({ ...img, needsLegacyReview: false });
        await refreshData();
        renderSetWorkspace(set.setId);
      }
    });
  });

  viewRoot.querySelectorAll('[data-move-up]').forEach((btn) => {
    btn.addEventListener('click', () => reorderImage(set.setId, btn.dataset.moveUp, -1));
  });

  viewRoot.querySelectorAll('[data-move-down]').forEach((btn) => {
    btn.addEventListener('click', () => reorderImage(set.setId, btn.dataset.moveDown, 1));
  });

  viewRoot.querySelectorAll('[data-delete-image]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const done = setButtonLoading(btn, 'Removing…');
      try {
        const targetImg = getImg(btn.dataset.deleteImage);
        if (targetImg) {
          const res = await permanentlyDeleteImages([targetImg], { syncCloud: true });
          showToast(
            `Photo permanently removed & remaining files re-sequenced${res.cloudDeleted > 0 ? ' (deleted from cloud)' : ''}.`,
            'info'
          );
        } else {
          await db.deleteImage(btn.dataset.deleteImage);
          await refreshData();
          showToast('Photo removed & remaining files re-sequenced.', 'info');
        }
        renderSetWorkspace(set.setId);
      } catch (err) {
        done();
        showToast(err.message, 'danger');
      }
    });
  });

  viewRoot.querySelectorAll('[data-attach-jpg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.attachJpg;
      viewRoot.querySelector(`[data-attach-jpg-input="${CSS.escape(id)}"]`)?.click();
    });
  });

  viewRoot.querySelectorAll('[data-attach-jpg-input]').forEach((inp) => {
    inp.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const id = inp.dataset.attachJpgInput;
      e.target.value = '';
      if (file) await handleHeicReplacement(set.setId, id, file);
    });
  });

  viewRoot.querySelectorAll('[data-replace-file-input]').forEach((inp) => {
    inp.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const id = inp.dataset.replaceFileInput;
      e.target.value = '';
      if (!file) return;
      const targetImg = getImg(id);
      if (!targetImg) return;
      if (targetImg.exif?.format === 'HEIC') {
        await handleHeicReplacement(set.setId, id, file);
      } else {
        await handleRejectedReplacement(set, targetImg, file);
      }
    });
  });

  viewRoot.querySelectorAll('[data-open-lightbox]').forEach((el) => {
    el.addEventListener('click', () => {
      const img = getImg(el.dataset.openLightbox);
      if (img) openFullImagePreviewModal(set, img);
    });
  });

  viewRoot.querySelectorAll('[data-flag-correct]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.flagCorrect;
      const card = viewRoot.querySelector(`[data-image-card="${CSS.escape(id)}"]`);
      if (card) {
        const det = card.querySelector('details');
        if (det) det.open = true;
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        showToast('Edit label, Bokeh strength, or Client Subject directly on this photo card.', 'info');
      }
    });
  });

  viewRoot.querySelectorAll('[data-flag-replace]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.flagReplace;
      viewRoot.querySelector(`[data-replace-file-input="${CSS.escape(id)}"]`)?.click();
    });
  });

  viewRoot.querySelectorAll('[data-flag-admin-approve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.flagAdminApprove);
      if (!img) return;
      const done = setButtonLoading(btn, 'Approving…');
      try {
        await applyAdminQaAction(set, img, 'Internally Approved');
        showToast('Flagged photo approved ✓', 'pass', 2500);
        renderSetWorkspace(set.setId);
      } finally {
        done();
      }
    });
  });

  viewRoot.querySelectorAll('[data-flag-admin-reshoot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.flagAdminReshoot);
      if (!img) return;
      const reason = prompt('Reshoot reason visible to collector:', img.reshootReason || 'Reshoot requested by Admin QA');
      if (reason === null) return;
      const done = setButtonLoading(btn, 'Saving…');
      try {
        await applyAdminQaAction(set, img, 'Needs Reshoot', reason.trim() || 'Reshoot requested by Admin QA');
        showToast('Reshoot requested & synced.', 'warn');
        renderSetWorkspace(set.setId);
      } finally {
        done();
      }
    });
  });

  viewRoot.querySelectorAll('[data-card-approve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.cardApprove);
      if (!img) return;
      const done = setButtonLoading(btn, 'Saving…');
      try {
        await applyAdminQaAction(set, img, 'Internally Approved');
        showToast('Approved ✓', 'pass', 2000);
        renderSetWorkspace(set.setId);
      } finally {
        done();
      }
    });
  });

  viewRoot.querySelectorAll('[data-card-reshoot]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.cardReshoot);
      if (!img) return;
      const reason = prompt('Reshoot reason for collector:', img.reshootReason || 'Reshoot requested by Admin QA');
      if (reason === null) return;
      const done = setButtonLoading(btn, 'Saving…');
      try {
        await applyAdminQaAction(set, img, 'Needs Reshoot', reason.trim() || 'Reshoot requested by Admin QA');
        showToast('Reshoot requested.', 'warn');
        renderSetWorkspace(set.setId);
      } finally {
        done();
      }
    });
  });

  viewRoot.querySelectorAll('[data-flag-retake]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const img = getImg(btn.dataset.flagRetake);
      openShootingGuideModal({
        bucketCode: img?.overrideBucket || set.collectionBucket || 'FoodDaily',
        lightingCode: img?.overrideLighting || set.lightingCategory || 'Daylight',
        selectedImageType: img?.imageType || 'Sharp',
        setFolderName: computeSetFolderName(set)
      });
    });
  });

  viewRoot.querySelectorAll('[data-flag-send-qa]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.flagSendQa);
      if (!img) return;
      await db.updateImage({
        ...img,
        collectorEscalatedToQa: true,
        qaStatus: img.qaStatus === 'Needs Reshoot' ? 'Awaiting QA' : (img.qaStatus || 'Awaiting QA'),
        qcStatus: 'Pending',
        revision: (Number(img.revision) || 1) + 1
      });
      await refreshData();
      showToast('Photo escalated to QA reviewer (does not trigger an automatic reshoot).', 'pass');
      renderSetWorkspace(set.setId);
    });
  });

  viewRoot.querySelectorAll('[data-flag-delete-permanent]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const img = getImg(btn.dataset.flagDeletePermanent);
      if (!img) return;
      if (!confirm(`Permanently delete ${img.originalFileName || img.id} from this device and Supabase cloud storage? This cannot be undone.`)) {
        return;
      }
      const done = setButtonLoading(btn, 'Deleting…');
      try {
        const res = await permanentlyDeleteImages([img], { syncCloud: true });
        showToast(
          `Photo permanently deleted${res.cloudDeleted > 0 ? ' from device & cloud storage' : ' from Set'}.`,
          'warn',
          4000
        );
        renderSetWorkspace(set.setId);
      } catch (err) {
        done();
        showToast(err.message, 'danger');
      }
    });
  });

  document.getElementById('btn-jump-flagged')?.addEventListener('click', () => {
    document.getElementById('admin-flagged-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  document.getElementById('btn-admin-approve-clean-set')?.addEventListener('click', async (e) => {
    await approveSetImages(set, { includeFlagged: false, buttonEl: e.currentTarget });
    renderSetWorkspace(set.setId);
  });

  document.getElementById('btn-admin-approve-set')?.addEventListener('click', async (e) => {
    await approveSetImages(set, { includeFlagged: true, buttonEl: e.currentTarget });
    state.selectedPhotoIds.clear();
    renderSetWorkspace(set.setId);
  });

  const handleBatchApproveAllInSet = async (e) => {
    const setImgs = state.images.filter((i) => i.setId === set.setId && !isImageSuperseded(i) && !i.isTestFixture);
    const setCons = state.consents.filter((c) => c.setId === set.setId || (Array.isArray(c.setIds) && c.setIds.includes(set.setId)));
    const qaSum = computeAdminSetQaSummary(set, setImgs, setCons);
    if (qaSum.blockingFlagCount > 0 || qaSum.unresolvedFlaggedCount > 0) {
      const ok = confirm(
        `This Set has ${qaSum.unresolvedFlaggedCount} flagged photo(s)` +
        `${qaSum.blockingFlagCount > 0 ? ` (${qaSum.blockingFlagCount} blocking)` : ''}. ` +
        `Batch-approve all remaining pending photos in ${set.setId}?`
      );
      if (!ok) return;
    }
    await approveSetImages(set, { includeFlagged: true, buttonEl: e.currentTarget });
    state.selectedPhotoIds.clear();
    renderSetWorkspace(set.setId);
  };
  document.getElementById('btn-admin-approve-all-set')?.addEventListener('click', handleBatchApproveAllInSet);

  document.getElementById('btn-flag-approve-all')?.addEventListener('click', async (e) => {
    const setImgs = state.images.filter((i) => i.setId === set.setId && !isImageSuperseded(i) && !i.isTestFixture);
    const setCons = state.consents.filter((c) => c.setId === set.setId || (Array.isArray(c.setIds) && c.setIds.includes(set.setId)));
    const qaSum = computeAdminSetQaSummary(set, setImgs, setCons);
    const flaggedIds = (qaSum.workflow?.flaggedItems || [])
      .map((f) => f.item?.image)
      .filter((im) => im && im.qaStatus !== 'Internally Approved')
      .map((im) => im.id);
    if (flaggedIds.length === 0) {
      showToast('No unresolved flagged photos remain.', 'info');
      return;
    }
    if (qaSum.blockingFlagCount > 0) {
      const ok = confirm(
        `There are ${qaSum.blockingFlagCount} blocking flag(s) in these ${flaggedIds.length} flagged photo(s). Approve all ${flaggedIds.length} flagged photo(s) anyway?`
      );
      if (!ok) return;
    }
    await batchUpdateSelectedPhotosInSet(set, flaggedIds, {
      qaStatus: 'Internally Approved',
      buttonEl: e.currentTarget
    });
    renderSetWorkspace(set.setId);
  });

  const syncPhotoBatchBar = () => {
    const n = state.selectedPhotoIds.size;
    const countEl = document.getElementById('batch-photo-selected-count');
    if (countEl) countEl.textContent = `${n} selected`;
    const approveBtn = document.getElementById('btn-batch-approve-photos');
    if (approveBtn) {
      approveBtn.disabled = n === 0;
      approveBtn.textContent = n > 0 ? `Batch Approve Selected (${n})` : 'Batch Approve Selected';
    }
    const reshootBtn = document.getElementById('btn-batch-reshoot-photos');
    if (reshootBtn) {
      reshootBtn.disabled = n === 0;
      reshootBtn.textContent = n > 0 ? `Batch Reshoot (${n})` : 'Batch Reshoot';
    }
  };

  viewRoot.querySelectorAll('[data-select-photo]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const pid = inp.dataset.selectPhoto;
      if (inp.checked) state.selectedPhotoIds.add(pid);
      else state.selectedPhotoIds.delete(pid);
      syncPhotoBatchBar();
    });
  });

  document.getElementById('btn-photo-select-pending')?.addEventListener('click', () => {
    state.selectedPhotoIds.clear();
    for (const it of activeItems) {
      const im = it.image;
      if (im && im.qaStatus !== 'Internally Approved' && !isImageRejectedOrHeld(im)) {
        state.selectedPhotoIds.add(im.id);
      }
    }
    viewRoot.querySelectorAll('[data-select-photo]').forEach((inp) => {
      inp.checked = state.selectedPhotoIds.has(inp.dataset.selectPhoto);
    });
    syncPhotoBatchBar();
  });

  document.getElementById('btn-photo-select-all')?.addEventListener('click', () => {
    state.selectedPhotoIds.clear();
    viewRoot.querySelectorAll('[data-select-photo]').forEach((inp) => {
      state.selectedPhotoIds.add(inp.dataset.selectPhoto);
      inp.checked = true;
    });
    syncPhotoBatchBar();
  });

  document.getElementById('btn-photo-clear-select')?.addEventListener('click', () => {
    state.selectedPhotoIds.clear();
    viewRoot.querySelectorAll('[data-select-photo]').forEach((inp) => {
      inp.checked = false;
    });
    syncPhotoBatchBar();
  });

  document.getElementById('btn-batch-approve-photos')?.addEventListener('click', async (e) => {
    const ids = Array.from(state.selectedPhotoIds);
    if (ids.length === 0) return;
    await batchUpdateSelectedPhotosInSet(set, ids, { qaStatus: 'Internally Approved', buttonEl: e.currentTarget });
    renderSetWorkspace(set.setId);
  });

  document.getElementById('btn-batch-reshoot-photos')?.addEventListener('click', async (e) => {
    const ids = Array.from(state.selectedPhotoIds);
    if (ids.length === 0) return;
    const reason = prompt(`Reshoot reason for ${ids.length} selected photo(s):`, 'Reshoot requested by Admin QA (Batch)');
    if (reason === null) return;
    await batchUpdateSelectedPhotosInSet(set, ids, {
      qaStatus: 'Needs Reshoot',
      reshootReason: reason.trim() || 'Reshoot requested by Admin QA',
      buttonEl: e.currentTarget
    });
    renderSetWorkspace(set.setId);
  });

  const exportSetZipHandler = async (e) => {
    await quickExportSetsFiles([set], { format: 'zip', label: set.setId, buttonEl: e.currentTarget });
  };
  document.getElementById('btn-top-export-set-zip')?.addEventListener('click', exportSetZipHandler);
  document.getElementById('btn-admin-export-set-zip')?.addEventListener('click', exportSetZipHandler);

  document.getElementById('btn-admin-export-set-xlsx')?.addEventListener('click', async (e) => {
    await quickExportSetsFiles([set], { format: 'xlsx', label: set.setId, buttonEl: e.currentTarget });
  });

  document.getElementById('btn-admin-back-qa')?.addEventListener('click', () => {
    state.activeSetId = null;
    state.selectedPhotoIds.clear();
    setActiveTab('dashboard');
  });

  document.getElementById('btn-step-open-consent')?.addEventListener('click', () => openConsentModal(set));

  const handleConfirmUpload = async (e) => {
    const btn = e?.currentTarget;
    const done = setButtonLoading(btn, 'Uploading…');
    try {
      await submitSetForQa(set.setId);
      renderSetWorkspace(set.setId);
    } finally {
      done();
    }
  };
  document.getElementById('btn-confirm-upload-set')?.addEventListener('click', handleConfirmUpload);
  document.getElementById('btn-retry-set-upload')?.addEventListener('click', handleConfirmUpload);
}

async function handleFileImports(set, fileList, { slotType = 'auto', autoCheckOverride = null } = {}) {
  const files = Array.from(fileList);
  if (files.length === 0) return;

  const incomingBytes = files.reduce((sum, f) => sum + (Number(f?.size) || 0), 0);
  const preQuota = getEffectiveStorageQuota({ incomingBytes });
  if (preQuota.configured && preQuota.uploadBlocked) {
    updateStorageQuotaBanner();
    showToast(
      preQuota.reason || 'Supabase storage is full — uploading more images has been stopped.',
      'danger',
      5500
    );
    return;
  }

  const existingSetImages = state.images.filter((i) => i.setId === set.setId && !isImageSuperseded(i));
  let nextSort = state.images
    .filter((i) => i.setId === set.setId)
    .reduce((m, i) => Math.max(m, Number(i.sortOrder) || 0), 0);
  let hasSharpAlready = existingSetImages.some((i) => i.imageType === 'Sharp');
  let prevFingerprint = existingSetImages.length > 0
    ? existingSetImages[existingSetImages.length - 1].thumbFingerprint || null
    : null;

  let importedCount = 0;
  let heicCount = 0;
  let exifWarnCount = 0;
  let similarityWarnCount = 0;
  const newlyImportedJpgIds = [];
  let pinnedSharpId = null;

  startGlobalLoading({
    kind: 'import',
    title: slotType === 'Sharp' ? 'Importing Sharp Reference' : 'Importing Photos',
    current: 0,
    total: files.length,
    detail: 'Reading original files…'
  });

  try {
    for (let idx = 0; idx < files.length; idx++) {
      const file = files[idx];
      updateGlobalLoading({
        current: idx,
        total: files.length,
        detail: file.name
      });
      try {
        const rawBuffer = await file.arrayBuffer();
        const rawBytes = new Uint8Array(rawBuffer);
        const exif = parseImageBinary(rawBytes, file.name);
        const sha256 = sha256Hex(rawBytes);

        let thumbUrl = null;
        if (exif.format === 'JPEG' || exif.format === 'PNG' || exif.format === 'WebP') {
          thumbUrl = await createUiThumbnail(rawBuffer, file.type || 'image/jpeg');
        } else if (exif.format === 'HEIC') {
          thumbUrl = await createUiThumbnail(rawBuffer, 'image/heic');
        }

        const fp = thumbUrl ? await computeThumbnailFingerprint(thumbUrl) : null;
        let similarityWarning = null;
        if (fp && prevFingerprint) {
          const sim = computeSimilarityScore(prevFingerprint, fp);
          if (sim >= 0.92) {
            similarityWarning = `Consecutive shot looks ${(sim * 100).toFixed(0)}% similar to previous photo — vary scene, pose, distance, or framing.`;
            similarityWarnCount++;
          }
        }
        if (fp) prevFingerprint = fp;

        nextSort++;
        const tagDefaults = buildImportTagDefaults({
          slotType,
          existingHasSharp: hasSharpAlready,
          isJpeg: exif.format === 'JPEG'
        });
        if (tagDefaults.imageType === 'Sharp') hasSharpAlready = true;

        const ident = getSignedInIdentity();
        const capDevId = set.deviceId || state.newSetDraft.deviceId || 'D01';
        const imageRecord = {
          id: generateUid('img'),
          setId: set.setId,
          originalFileName: file.name,
          byteLength: rawBytes.length,
          sha256,
          sortOrder: nextSort,
          importedAt: new Date().toISOString(),
          uploadedByEmail: ident.email || null,
          uploadedByName: ident.name || 'Collector-1',
          captureDeviceId: capDevId,
          captureDeviceLabel: getDeviceDisplayLabel(capDevId),
          tf: tagDefaults.tf,
          imageType: tagDefaults.imageType,
          bokehStrength: tagDefaults.bokehStrength,
          bokehSource: tagDefaults.bokehSource,
          blurSeverity: tagDefaults.blurSeverity,
          blurExtent: tagDefaults.blurExtent,
          zoomUsedAtCapture: tagDefaults.zoomUsedAtCapture,
          userChosenSlotType: tagDefaults.userChosenSlotType || null,
          isAutoSelectedSharpRef: Boolean(tagDefaults.pinAsPrimaryRef && exif.format === 'JPEG'),
          overrideBucket: null,
          overrideSubject: null,
          overrideLighting: null,
          overrideDeviceId: null,
          borderline: false,
          qaStatus: 'Awaiting QA',
          qcStatus: 'Pending',
          qcNotes: '',
          hasIdentifiablePeople: set.subjectCategory === 'People' || set.subjectCategory === 'PeopleGroup',
          identifiablePeopleCount: set.subjectCategory === 'PeopleGroup' ? 2 : (set.subjectCategory === 'People' ? 1 : 0),
          hasIdentifiablePets: false,
          hasPreservedHeic: false,
          thumbFingerprint: fp,
          similarityWarning,
          revision: 1,
          exif
        };

        await db.addImageWithBinary({ imageRecord, rawBuffer, thumbnailDataUrl: thumbUrl });
        importedCount++;
        if (exif.format === 'JPEG') {
          newlyImportedJpgIds.push(imageRecord.id);
          if (tagDefaults.pinAsPrimaryRef) pinnedSharpId = imageRecord.id;
        }
        if (exif.status === 'HEIC') heicCount++;
        else if (exif.status !== 'OK') exifWarnCount++;
      } catch (err) {
        showToast(`Import failed on ${file.name}: ${err.message}. Incomplete Set will not be marked Ready.`, 'danger', 5000);
      }
      updateGlobalLoading({
        current: idx + 1,
        total: files.length,
        detail: file.name
      });
    }

    if (pinnedSharpId) {
      const latestSet = (await db.getAllSets()).find((s) => s.setId === set.setId) || set;
      await db.updateSet({ ...latestSet, primaryReferenceImageId: pinnedSharpId });
    }
  } finally {
    finishGlobalLoading();
  }

  await refreshData();
  const postQuota = getEffectiveStorageQuota();
  updateStorageQuotaBanner();
  if (heicCount > 0) {
    showToast(`Imported ${importedCount} file(s). ${heicCount} HEIC detected — convert preserving EXIF.`, 'warn', 4500);
  } else if (exifWarnCount > 0 || similarityWarnCount > 0) {
    showToast(`Imported ${importedCount} file(s). ${exifWarnCount} EXIF warn, ${similarityWarnCount} near-duplicate warning.`, 'warn', 4200);
  } else if (importedCount > 0) {
    showToast(
      slotType === 'Sharp'
        ? 'Sharp reference saved with untouched EXIF — blur slots unlocked!'
        : `Imported ${importedCount} untouched photo(s) with verified EXIF.`,
      'pass'
    );
  }
  if (importedCount > 0 && postQuota.configured && (postQuota.isFull || postQuota.isNearFull)) {
    showToast(postQuota.reason, postQuota.isFull ? 'danger' : 'warn', 5200);
  }
  renderSetWorkspace(set.setId);

  const shouldAutoCheck = Boolean(
    autoCheckOverride === true ||
    slotType === 'Sharp' ||
    state.meta?.aiConfig?.autoCheckOnImport ||
    state.meta?.aiConfig?.autoCurateAfterImport
  );
  const preserveUserSlotTag = slotType !== 'auto' && slotType !== 'blur_batch';

  if (newlyImportedJpgIds.length > 0 && shouldAutoCheck && state.geminiServerEnabled && navigator.onLine) {
    const latestSet = state.sets.find((s) => s.setId === set.setId) || set;
    const items = newlyImportedJpgIds
      .map((id) => state.images.find((i) => i.id === id))
      .filter(Boolean)
      .map((img) => ({ set: latestSet, img }));
    if (items.length > 0) {
      await runGeminiCheckBatch(items, {
        label: slotType === 'Sharp' ? `${latestSet.setId} Sharp Ref` : `${latestSet.setId} import`,
        preserveUserSlotTag
      });

      if (getRole() === 'admin' && state.meta?.aiConfig?.autoCurateAfterImport) {
        const curSet = state.sets.find((s) => s.setId === set.setId) || latestSet;
        const curSetImgs = state.images.filter((i) => i.setId === set.setId);
        const targetCount = Number(state.meta?.aiConfig?.targetBestPerSet) || TARGET_SET_IMAGES;
        const plan = planBatchCuration(curSet, curSetImgs, { targetCount });

        if (state.meta?.aiConfig?.autoDeleteHighConfOffSubject) {
          const highConfOff = plan.offSubjectItems
            .filter((o) => !o.protectedFromDelete && (Number(o.confidence) || 0) >= 0.85)
            .map((o) => o.imageId);
          const dupIds = plan.overflowItems
            .filter((x) => x.isExactDuplicate && !x.protectedFromDelete)
            .map((x) => x.imageId);
          const autoDelIds = Array.from(new Set([...highConfOff, ...dupIds]));
          const { curated, delRes } = await applyCuratedPlanResult(curSet, curSetImgs, plan, {
            deleteIds: autoDelIds,
            applySetSubject: true
          });
          const remainingOff = plan.offSubjectItems.filter((o) => !autoDelIds.includes(o.imageId));
          showToast(
            `Auto-curated ${curated.summary.folderName}: Sharp ref set, ${curated.summary.keptCount} photo(s) auto-named, ${delRes.localDeleted} high-confidence off-subject/duplicate deleted.${remainingOff.length > 0 ? ` ${remainingOff.length} lower-confidence/protected item(s) still need manual review in Auto-Curate & Name Set.` : ''}`,
            remainingOff.length > 0 ? 'warn' : 'pass',
            5500
          );
          renderSetWorkspace(curSet.setId);
        } else if (plan.offSubjectItems.length > 0 || plan.overflowItems.length > 0) {
          await openBatchCurateModal(curSet.setId, { autoAnalyze: false });
        } else {
          const { curated } = await applyCuratedPlanResult(curSet, curSetImgs, plan, {
            deleteIds: [],
            applySetSubject: true
          });
          showToast(
            `Auto-selected Sharp Ref & auto-named ${curated.summary.keptCount} photo(s) in ${curated.summary.folderName}.`,
            'pass',
            4500
          );
          renderSetWorkspace(curSet.setId);
        }
      } else {
        renderSetWorkspace(latestSet.setId);
      }
    }
  }
}

async function handleRejectedReplacement(set, rejectedImg, file) {
  const preQuota = getEffectiveStorageQuota({ incomingBytes: Number(file?.size) || 0 });
  if (preQuota.configured && preQuota.uploadBlocked) {
    updateStorageQuotaBanner();
    showToast(
      preQuota.reason || 'Supabase storage is full — uploading more images has been stopped.',
      'danger',
      5500
    );
    return;
  }

  startGlobalLoading({
    kind: 'import',
    title: 'Uploading Replacement Photo',
    current: 0,
    total: 1,
    detail: file.name
  });
  try {
    const rawBuffer = await file.arrayBuffer();
    const rawBytes = new Uint8Array(rawBuffer);
    const exif = parseImageBinary(rawBytes, file.name);
    if (exif.format !== 'JPEG') {
      showToast('Replacement file must be a genuine .JPG.', 'danger');
      return;
    }
    const thumbUrl = await createUiThumbnail(rawBuffer, 'image/jpeg');
    const replacementRecord = {
      ...rejectedImg,
      id: generateUid('img'),
      originalFileName: file.name,
      byteLength: rawBytes.length,
      sha256: sha256Hex(rawBytes),
      importedAt: new Date().toISOString(),
      qaStatus: 'Awaiting QA',
      qcStatus: 'Pending',
      reshootReason: '',
      secondReviewerId: '',
      secondReviewDecision: 'Pending',
      leadReviewerId: '',
      leadDecision: '',
      supersededByImageId: null,
      replacesImageId: rejectedImg.id,
      revision: 1,
      exif
    };
    await db.replaceRejectedImageWithTraceability({
      rejectedImage: rejectedImg,
      replacementRecord,
      replacementRawBuffer: rawBuffer,
      replacementThumbnailDataUrl: thumbUrl
    });
    await refreshData();
    updateStorageQuotaBanner();
    state.reviewPane.rightId = replacementRecord.id;
    showToast('Replacement uploaded. Rejected original retained in traceable history.', 'pass');
    renderSetWorkspace(set.setId);
  } finally {
    finishGlobalLoading();
  }
}

async function handleHeicReplacement(setId, imageId, file) {
  const existing = state.images.find((i) => i.id === imageId);
  if (!existing) return;

  const preQuota = getEffectiveStorageQuota({ incomingBytes: Number(file?.size) || 0 });
  if (preQuota.configured && preQuota.uploadBlocked) {
    updateStorageQuotaBanner();
    showToast(
      preQuota.reason || 'Supabase storage is full — uploading more images has been stopped.',
      'danger',
      5500
    );
    return;
  }

  startGlobalLoading({
    kind: 'import',
    title: 'Attaching Converted .JPG',
    current: 0,
    total: 1,
    detail: file.name
  });
  try {
    const newRawBuffer = await file.arrayBuffer();
    const newBytes = new Uint8Array(newRawBuffer);
    const newExif = parseImageBinary(newBytes, file.name);
    const ver = verifyHeicToJpgConversion(existing.exif, newExif, file.name);
    if (newExif.format !== 'JPEG') {
      showToast(ver.note, 'danger', 4500);
      return;
    }

    const preservedHeicBuffer = await db.getRawFileBuffer(imageId);
    const newThumb = await createUiThumbnail(newRawBuffer, 'image/jpeg');
    const updatedRecord = {
      ...existing,
      originalFileName: file.name,
      byteLength: newBytes.length,
      sha256: sha256Hex(newBytes),
      hasPreservedHeic: Boolean(preservedHeicBuffer),
      heicConversionStatus: ver.status,
      heicConversionNote: ver.note,
      exif: newExif
    };

    await db.replaceImageWithConvertedJpg({
      imageId,
      updatedImageRecord: updatedRecord,
      newRawBuffer,
      newThumbnailDataUrl: newThumb,
      preservedHeicFileName: existing.originalFileName,
      preservedHeicBuffer
    });

    await refreshData();
    updateStorageQuotaBanner();
    showToast(ver.note, ver.verified ? 'pass' : 'warn', 4500);
    renderSetWorkspace(setId);
  } finally {
    finishGlobalLoading();
  }
}

async function reorderImage(setId, imageId, delta) {
  const setImages = state.images
    .filter((i) => i.setId === setId && !isImageSuperseded(i))
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  const idx = setImages.findIndex((i) => i.id === imageId);
  const targetIdx = idx + delta;
  if (idx < 0 || targetIdx < 0 || targetIdx >= setImages.length) return;

  const moved = setImages[idx];
  setImages[idx] = setImages[targetIdx];
  setImages[targetIdx] = moved;

  const updated = setImages.map((img, i) => ({ ...img, sortOrder: i + 1 }));
  await db.updateImagesBatch(updated);
  await refreshData();
  renderSetWorkspace(setId);
}

/* ============================================================================
 * ADMIN NEW SET MODAL & LEGACY NEW SET VIEW
 * ========================================================================== */
function openAdminNewSetModal() {
  const renderModalBody = () => {
    const usedSetIds = new Set(state.meta?.usedSetIds || []);
    const retiredSetIds = new Set(state.meta?.retiredSetIds || []);
    for (const s of state.sets) {
      if (!s.isDraft) usedSetIds.add(s.setId);
    }
    if (!state.newSetDraft.deviceId && state.devices.length > 0) {
      state.newSetDraft.deviceId = state.devices[0].deviceId;
    }
    const activeAlloc = state.allocations.find(
      (a) => a.deviceId === state.newSetDraft.deviceId && a.status !== 'completed'
    );
    let nextPreviewId = '';
    let rangeWarning = '';
    if (activeAlloc) {
      const locked = new Set([...usedSetIds, ...retiredSetIds]);
      let cur = Math.max(Number(activeAlloc.startNumber), Number(activeAlloc.nextNumber));
      while (cur <= Number(activeAlloc.endNumber) && locked.has(`Set${String(cur).padStart(4, '0')}`)) cur++;
      if (cur <= Number(activeAlloc.endNumber)) {
        nextPreviewId = `Set${String(cur).padStart(4, '0')}`;
      } else {
        nextPreviewId = 'Draft (Range Exhausted)';
        rangeWarning = `Assigned range Set${String(activeAlloc.startNumber).padStart(4, '0')}-Set${String(activeAlloc.endNumber).padStart(4, '0')} is full. Creating will save a Draft Set until a new range is assigned.`;
      }
    } else {
      const nextAlloc = allocateNextSetId(
        state.meta?.nextSetNumber || 1,
        Array.from(new Set([...usedSetIds, ...retiredSetIds]))
      );
      nextPreviewId = nextAlloc.setId;
    }

    const selectedBucket = BUCKET_MAP[state.newSetDraft.collectionBucket] || COLLECTION_BUCKETS[0];
    const previewFolder = computeSetFolderName({
      setId: nextPreviewId.startsWith('Draft') ? 'DraftSet' : nextPreviewId,
      subjectCategory: state.newSetDraft.subjectCategory,
      lightingCategory: state.newSetDraft.lightingCategory,
      deviceId: state.newSetDraft.deviceId
    });

    openModal(`
      <div class="section-header">
        <div>
          <h2 class="section-title">Create New Collection Set</h2>
          <p class="section-subtitle">
            Reserved Set ID: <strong class="mono">${esc(nextPreviewId)}</strong>
            ${activeAlloc ? ` • Assigned Range: Set${String(activeAlloc.startNumber).padStart(4, '0')}-Set${String(activeAlloc.endNumber).padStart(4, '0')}` : ' • Global Counter'}
          </p>
        </div>
        <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
      </div>

      <div class="stack-md">
        ${rangeWarning ? `
          <div style="padding:10px 12px; border-radius:10px; background:var(--warn-soft); color:#92400E; font-size:0.82rem; font-weight:600;">
            ${esc(rangeWarning)}
          </div>
        ` : ''}

        <div class="folder-preview-box">
          <span class="folder-preview-label">Client Delivery Folder Name (Bucket: ${esc(selectedBucket.label)})</span>
          <span class="folder-preview-value">${esc(previewFolder)}</span>
        </div>

        <div>
          <span class="field-label">1. Monthly Collection Bucket</span>
          <div class="chip-grid">
            ${COLLECTION_BUCKETS.map((b) => `
              <button type="button" class="chip-option ${state.newSetDraft.collectionBucket === b.code ? 'selected' : ''}" data-modal-pick-bucket="${b.code}">
                <span class="chip-code">${esc(b.label)}</span>
                <span class="chip-desc">${b.targetImages.toLocaleString()} target (${b.planningSets} Sets)</span>
              </button>
            `).join('')}
          </div>
        </div>

        <div>
          <span class="field-label">2. Client Subject Folder Code (${selectedBucket.code === 'Architecture' ? 'Select Valid Client Code — Never Architecture' : 'Mapped from Bucket'})</span>
          ${selectedBucket.code === 'Architecture' ? `
            <div class="chip-grid">
              ${ARCHITECTURE_SUBJECT_PROMPTS.map((ap) => `
                <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === ap.code ? 'selected' : ''}" data-modal-pick-subject="${ap.code}">
                  <span class="chip-code">${ap.code}</span>
                  <span class="chip-desc">${esc(ap.hint)}</span>
                </button>
              `).join('')}
              <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === '' ? 'selected' : ''}" data-modal-pick-subject="">
                <span class="chip-code">Hold for Clarification</span>
                <span class="chip-desc">Leave unresolved until reviewer assigns a client code.</span>
              </button>
            </div>
          ` : `
            <div class="chip-grid">
              ${SUBJECT_CATEGORIES.filter((s) => selectedBucket.allowedSubjects.includes(s.code)).map((s) => `
                <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === s.code ? 'selected' : ''}" data-modal-pick-subject="${s.code}">
                  <span class="chip-code">${s.code}</span>
                  <span class="chip-desc">${esc(s.desc)}</span>
                </button>
              `).join('')}
            </div>
          `}
        </div>

        <div class="controls-grid" style="margin-top:0;">
          <div>
            <label class="field-label" for="modal-new-set-lighting">3. Lighting Category</label>
            <select id="modal-new-set-lighting" class="select select-sm">
              ${LIGHTING_CATEGORIES.map((l) => `<option value="${l.code}" ${state.newSetDraft.lightingCategory === l.code ? 'selected' : ''}>${l.code} — ${esc(l.desc)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="modal-new-set-device">4. Capture Device</label>
            <select id="modal-new-set-device" class="select select-sm">
              ${state.devices.map((d) => `<option value="${esc(d.deviceId)}" ${state.newSetDraft.deviceId === d.deviceId ? 'selected' : ''}>${esc(d.deviceId)} — ${esc(d.manufacturer)} ${esc(d.model)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div>
          <label class="field-label" for="modal-new-set-notes">Optional Scene / Reviewer Notes</label>
          <input id="modal-new-set-notes" class="input" type="text" placeholder="e.g., Outdoor cafe table, shaded afternoon" value="${esc(state.newSetDraft.notes)}">
        </div>

        <div class="row-gap" style="justify-content: flex-end;">
          <button id="btn-cancel-new-set-modal" class="btn btn-secondary" type="button">Cancel</button>
          <button id="btn-modal-create-set" class="btn btn-primary" type="button">Create ${esc(nextPreviewId)} &amp; Open</button>
        </div>
      </div>
    `);

    document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-cancel-new-set-modal')?.addEventListener('click', closeModal);

    modalPanel.querySelectorAll('[data-modal-pick-bucket]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.dataset.modalPickBucket;
        state.newSetDraft.collectionBucket = code;
        const b = BUCKET_MAP[code];
        state.newSetDraft.subjectCategory = b ? b.defaultClientSubject : '';
        renderModalBody();
      });
    });

    modalPanel.querySelectorAll('[data-modal-pick-subject]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.newSetDraft.subjectCategory = btn.dataset.modalPickSubject;
        renderModalBody();
      });
    });

    document.getElementById('modal-new-set-lighting')?.addEventListener('change', (e) => {
      state.newSetDraft.lightingCategory = e.target.value;
      renderModalBody();
    });

    document.getElementById('modal-new-set-device')?.addEventListener('change', (e) => {
      state.newSetDraft.deviceId = e.target.value;
      renderModalBody();
    });

    document.getElementById('modal-new-set-notes')?.addEventListener('input', (e) => {
      state.newSetDraft.notes = e.target.value;
    });

    const createBtn = document.getElementById('btn-modal-create-set');
    createBtn?.addEventListener('click', async () => {
      const done = setButtonLoading(createBtn, 'Creating Set…');
      try {
        const ident = getSignedInIdentity();
        const created = await db.createSet({
          ...state.newSetDraft,
          createdByEmail: ident.email,
          createdByName: ident.name,
          deviceLabel: getDeviceDisplayLabel(state.newSetDraft.deviceId),
          submittedFromClient: getCaptureClientLabel()
        });
        state.newSetDraft.notes = '';
        if (state.meta?.activeSession) {
          const nextSession = {
            ...state.meta.activeSession,
            setIds: Array.from(new Set([...(state.meta.activeSession.setIds || []), created.setId]))
          };
          await db.setMetaKey('activeSession', nextSession);
        }
        await refreshData();
        if (!created.isDraft) state.selectedExportSetIds.add(created.setId);
        state.activeSetId = created.setId;
        state.tab = 'sets';
        closeModal();
        showToast(
          created.isDraft
            ? `Saved Draft Set ${created.setId} (range exhausted).`
            : `Created ${computeSetFolderName(created)}.`,
          created.isDraft ? 'warn' : 'pass'
        );
        render();
      } catch (err) {
        done();
        showToast(err.message, 'danger');
      }
    });
  };

  renderModalBody();
}

function renderNewSetView() {
  const usedSetIds = new Set(state.meta?.usedSetIds || []);
  const retiredSetIds = new Set(state.meta?.retiredSetIds || []);
  for (const s of state.sets) {
    if (!s.isDraft) usedSetIds.add(s.setId);
  }
  const activeAlloc = state.allocations.find(
    (a) => a.deviceId === state.newSetDraft.deviceId && a.status !== 'completed'
  );
  let nextPreviewId = '';
  let rangeWarning = '';
  if (activeAlloc) {
    const locked = new Set([...usedSetIds, ...retiredSetIds]);
    let cur = Math.max(Number(activeAlloc.startNumber), Number(activeAlloc.nextNumber));
    while (cur <= Number(activeAlloc.endNumber) && locked.has(`Set${String(cur).padStart(4, '0')}`)) cur++;
    if (cur <= Number(activeAlloc.endNumber)) {
      nextPreviewId = `Set${String(cur).padStart(4, '0')}`;
    } else {
      nextPreviewId = 'Draft (Range Exhausted)';
      rangeWarning = `Assigned range Set${String(activeAlloc.startNumber).padStart(4, '0')}-Set${String(activeAlloc.endNumber).padStart(4, '0')} is full. Creating will save a Draft Set until a new range is assigned.`;
    }
  } else {
    const nextAlloc = allocateNextSetId(state.meta?.nextSetNumber || 1, Array.from(new Set([...usedSetIds, ...retiredSetIds])));
    nextPreviewId = nextAlloc.setId;
  }

  const selectedBucket = BUCKET_MAP[state.newSetDraft.collectionBucket] || COLLECTION_BUCKETS[0];
  const previewFolder = computeSetFolderName({
    setId: nextPreviewId.startsWith('Draft') ? 'DraftSet' : nextPreviewId,
    subjectCategory: state.newSetDraft.subjectCategory,
    lightingCategory: state.newSetDraft.lightingCategory,
    deviceId: state.newSetDraft.deviceId
  });

  viewRoot.innerHTML = `
    <div class="card">
      <div class="section-header" style="margin-bottom: 6px;">
        <div>
          <h2 class="section-title">Step 1: Start a Set</h2>
          <p class="section-subtitle">Confirm your assigned category and phone, review capture instructions, and reserve a unique Set ID.</p>
        </div>
        <button id="btn-newset-guide" class="btn btn-secondary btn-sm" type="button">Before You Shoot: Photo Guide</button>
      </div>
      <div class="workflow-stepper">
        ${COLLECTOR_WORKFLOW_STEPS.map((st) => `
          <div class="stepper-pill ${st.step === 1 ? 'is-active' : ''}">
            <div class="stepper-head"><span class="stepper-num">${st.step}</span><span>${esc(st.title)}</span></div>
            <div class="stepper-detail">${esc(st.step === 1 ? `${nextPreviewId} • Confirm category & phone` : st.who)}</div>
          </div>
        `).join('')}
      </div>
    </div>

    <div class="card stack-md" style="margin-top: 14px;">
      <div class="section-header" style="margin-bottom: 0;">
        <div>
          <h3 class="section-title">Assign Category &amp; Capture Device</h3>
          <p class="section-subtitle">
            Reserved Set ID: <strong class="mono">${esc(nextPreviewId)}</strong>
            ${activeAlloc ? ` • Assigned Range: Set${String(activeAlloc.startNumber).padStart(4, '0')}-Set${String(activeAlloc.endNumber).padStart(4, '0')}` : ' • Global Counter'}
          </p>
        </div>
      </div>

      ${rangeWarning ? `
        <div style="padding:10px 12px; border-radius:10px; background:var(--warn-soft); color:#92400E; font-size:0.82rem; font-weight:600;">
          ${esc(rangeWarning)}
        </div>
      ` : ''}

      <div class="folder-preview-box">
        <span class="folder-preview-label">Client Delivery Folder Name (Bucket: ${esc(selectedBucket.label)})</span>
        <span class="folder-preview-value">${esc(previewFolder)}</span>
      </div>

      <div style="padding: 11px 13px; border-radius: 11px; background: var(--accent-soft); border: 1px solid #BFDBFE; font-size: 0.8rem; color: #1E3A8A;">
        <strong>Capture Instructions (${esc(selectedBucket.label)}):</strong>
        ${esc(selectedBucket.guidance || '')}
        <ul style="margin: 6px 0 0 18px; padding: 0;">
          <li><strong>Step 2 (Sharp Reference):</strong> Use your phone's native Camera app to shoot <strong>1 crisp sharp photo</strong> keeping subject and background sharp where practical.</li>
          <li><strong>Step 3 (Blur Variations):</strong> Shoot the same subject/scene with natural blur effects — aim for <strong>8 photos total (min 5)</strong>.</li>
          <li><strong>Consent &amp; EXIF:</strong> On iPhone keep <em>Camera → Formats → Most Compatible (.JPG)</em> and capture signed consent whenever people or pets appear.</li>
        </ul>
      </div>

      <div>
        <span class="field-label">1. Monthly Collection Bucket (28,000 Plan)</span>
        <div class="chip-grid">
          ${COLLECTION_BUCKETS.map((b) => `
            <button type="button" class="chip-option ${state.newSetDraft.collectionBucket === b.code ? 'selected' : ''}" data-pick-bucket="${b.code}">
              <span class="chip-code">${esc(b.label)}</span>
              <span class="chip-desc">${b.targetImages.toLocaleString()} target (${b.planningSets} Sets)</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div>
        <span class="field-label">2. Client Subject Folder Code (${selectedBucket.code === 'Architecture' ? 'Select Valid Client Code — Never Architecture' : 'Mapped from Bucket'})</span>
        ${selectedBucket.code === 'Architecture' ? `
          <div style="margin-bottom:8px; padding:10px 12px; border-radius:10px; background:var(--accent-soft); color:#1E3A8A; font-size:0.8rem;">
            ${esc(selectedBucket.guidance)}
          </div>
          <div class="chip-grid">
            ${ARCHITECTURE_SUBJECT_PROMPTS.map((ap) => `
              <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === ap.code ? 'selected' : ''}" data-pick-subject="${ap.code}">
                <span class="chip-code">${ap.code}</span>
                <span class="chip-desc">${esc(ap.hint)}</span>
              </button>
            `).join('')}
            <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === '' ? 'selected' : ''}" data-pick-subject="">
              <span class="chip-code">Hold for Clarification</span>
              <span class="chip-desc">Leave unresolved until reviewer assigns a client code (stays out of delivery).</span>
            </button>
          </div>
        ` : `
          <div class="chip-grid">
            ${SUBJECT_CATEGORIES.filter((s) => selectedBucket.allowedSubjects.includes(s.code)).map((s) => `
              <button type="button" class="chip-option ${state.newSetDraft.subjectCategory === s.code ? 'selected' : ''}" data-pick-subject="${s.code}">
                <span class="chip-code">${s.code}</span>
                <span class="chip-desc">${esc(s.desc)}</span>
              </button>
            `).join('')}
          </div>
        `}
      </div>

      <div>
        <span class="field-label">3. Lighting Category</span>
        <div class="chip-grid">
          ${LIGHTING_CATEGORIES.map((l) => `
            <button type="button" class="chip-option ${state.newSetDraft.lightingCategory === l.code ? 'selected' : ''}" data-pick-lighting="${l.code}">
              <span class="chip-code">${l.code}</span>
              <span class="chip-desc">${esc(l.desc)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div>
        <span class="field-label">4. Registered Capture Device</span>
        <div class="chip-grid">
          ${state.devices.map((d) => `
            <button type="button" class="chip-option ${state.newSetDraft.deviceId === d.deviceId ? 'selected' : ''}" data-pick-device="${esc(d.deviceId)}">
              <span class="chip-code mono">${esc(d.deviceId)}</span>
              <span class="chip-desc">${esc(d.manufacturer)} ${esc(d.model)}</span>
            </button>
          `).join('')}
        </div>
      </div>

      <div>
        <label class="field-label" for="input-new-set-notes">Optional Scene / Collector Notes</label>
        <input id="input-new-set-notes" class="input" type="text" placeholder="e.g., Outdoor cafe table, shaded afternoon" value="${esc(state.newSetDraft.notes)}">
      </div>

      <button id="btn-create-set" class="btn btn-primary btn-block" type="button">
        Reserve ${esc(nextPreviewId)} &amp; Start Set (${esc(previewFolder)})
      </button>
    </div>
  `;

  document.getElementById('btn-newset-guide')?.addEventListener('click', () => {
    openShootingGuideModal({
      bucketCode: state.newSetDraft.collectionBucket,
      lightingCode: state.newSetDraft.lightingCategory,
      setFolderName: previewFolder
    });
  });

  viewRoot.querySelectorAll('[data-pick-bucket]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.pickBucket;
      state.newSetDraft.collectionBucket = code;
      const b = BUCKET_MAP[code];
      state.newSetDraft.subjectCategory = b ? b.defaultClientSubject : '';
      renderNewSetView();
    });
  });

  viewRoot.querySelectorAll('[data-pick-subject]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.newSetDraft.subjectCategory = btn.dataset.pickSubject;
      renderNewSetView();
    });
  });

  viewRoot.querySelectorAll('[data-pick-lighting]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.newSetDraft.lightingCategory = btn.dataset.pickLighting;
      renderNewSetView();
    });
  });

  viewRoot.querySelectorAll('[data-pick-device]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.newSetDraft.deviceId = btn.dataset.pickDevice;
      renderNewSetView();
    });
  });

  document.getElementById('input-new-set-notes')?.addEventListener('input', (e) => {
    state.newSetDraft.notes = e.target.value;
  });

  document.getElementById('btn-create-set')?.addEventListener('click', async () => {
    const created = await db.createSet(state.newSetDraft);
    state.newSetDraft.notes = '';
    if (state.meta?.activeSession) {
      const nextSession = {
        ...state.meta.activeSession,
        setIds: Array.from(new Set([...(state.meta.activeSession.setIds || []), created.setId]))
      };
      await db.setMetaKey('activeSession', nextSession);
    }
    await refreshData();
    if (!created.isDraft) state.selectedExportSetIds.add(created.setId);
    state.activeSetId = created.setId;
    state.tab = 'sets';
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === 'sets');
    });
    showToast(
      created.isDraft
        ? `Saved Draft Set ${created.setId} (range exhausted).`
        : `Created ${computeSetFolderName(created)}.`,
      created.isDraft ? 'warn' : 'pass'
    );
    render();
  });
}

/* ============================================================================
 * VIEW 3: QUOTAS, PACE & DUAL-AXIS PROJECT DASHBOARD
 * ========================================================================== */
function renderQuotasView() {
  const mode = state.meta?.quotaMode || 'batch';
  const approvalBasis = state.meta?.approvalBasis || 'all_eligible';
  const zoomPct = Number(state.meta?.zoomTargetPct) || 10;
  const campaign = state.meta?.campaign || {};

  const metrics = computeQuotaMetrics({
    sets: state.sets,
    images: state.images,
    devices: state.devices,
    allocations: state.allocations,
    deliveryRevisions: state.deliveryRevisions,
    campaign,
    zoomPct,
    mode,
    approvalBasis
  });

  const targetSum = metrics.blurRows.reduce((acc, r) => acc + r.targetPct, 0);
  const basisLabel = approvalBasis === 'client_accepted'
    ? 'Client Accepted Only'
    : (approvalBasis === 'internal_qa' ? 'Internally Approved Only' : 'All Eligible (Planning Preview)');

  viewRoot.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Project &amp; Quota Dashboard</h2>
          <p class="section-subtitle">
            Approval Basis: <strong>${esc(basisLabel)}</strong> •
            ${campaign.lastMergedAt ? `Last Merged: <strong>${esc(campaign.lastMergedBatch || '')}</strong> (${esc(formatShortDate(campaign.lastMergedAt))})` : 'Local Coordinator State'}
          </p>
        </div>
        <div class="row-gap">
          <select id="sel-approval-basis" class="select select-sm" style="width:auto;">
            <option value="all_eligible" ${approvalBasis === 'all_eligible' ? 'selected' : ''}>Basis: All Eligible</option>
            <option value="internal_qa" ${approvalBasis === 'internal_qa' ? 'selected' : ''}>Basis: Internal QA Approved</option>
            <option value="client_accepted" ${approvalBasis === 'client_accepted' ? 'selected' : ''}>Basis: Client Accepted</option>
          </select>
          <div class="tf-segment">
            <button type="button" class="tf-btn ${mode === 'batch' ? 'active-f' : ''}" data-quota-mode="batch">Batch %</button>
            <button type="button" class="tf-btn ${mode === 'project' ? 'active-f' : ''}" data-quota-mode="project">28k Target</button>
          </div>
        </div>
      </div>

      <div class="stat-tiles">
        <div class="stat-tile">
          <div class="stat-tile-num">${metrics.campaignPace.approvedCount.toLocaleString()}</div>
          <div class="stat-tile-label">Approved (${esc(basisLabel)})</div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-num">${metrics.campaignPace.remainingTarget.toLocaleString()}</div>
          <div class="stat-tile-label">Remaining to 28,000</div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-num">${metrics.campaignPace.remainingDays}d</div>
          <div class="stat-tile-label">Remaining (${metrics.campaignPace.plannedDays}d plan)</div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-num">${metrics.campaignPace.requiredDailyPace.toLocaleString()}/d</div>
          <div class="stat-tile-label">Needed (Start: ${metrics.campaignPace.startingDailyPace}/d)</div>
        </div>
      </div>

      <div class="exif-strip" style="margin-top: 12px;">
        <span><strong>Imported:</strong> ${metrics.pipeline.imported}</span>
        <span><strong>Awaiting QA:</strong> ${metrics.pipeline.awaitingQa}</span>
        <span><strong>Reshoot/Hold:</strong> ${metrics.pipeline.reshoot}</span>
        <span><strong>Internally Approved:</strong> ${metrics.pipeline.internallyApproved}</span>
        <span><strong>Unique Delivered:</strong> ${metrics.pipeline.uniqueDelivered}</span>
        <span><strong>Client Accepted:</strong> ${metrics.pipeline.clientAccepted}</span>
        <span><strong>Client Rejected:</strong> ${metrics.pipeline.clientRejected}</span>
        <span><strong>Client Pending:</strong> ${metrics.pipeline.clientPending}</span>
        <span><strong>Client Acceptance (98% target):</strong> ${metrics.pipeline.clientAdjudicated > 0 ? `${metrics.pipeline.clientAccepted}/${metrics.pipeline.clientAdjudicated} = ${metrics.pipeline.clientAcceptancePct}%` : 'Awaiting client decisions'}</span>
      </div>

      ${metrics.largestShortfall ? `
        <div style="margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: var(--accent-soft); border: 1px solid #BFDBFE; font-size: 0.82rem; color: #1E3A8A;">
          <strong>Largest Bucket Shortfall:</strong> ${esc(metrics.largestShortfall.label)} (${metrics.largestShortfall.remaining.toLocaleString()} remaining of ${metrics.largestShortfall.targetImages.toLocaleString()}).
          ${metrics.upcomingForShortfall.length > 0
            ? `Active assignments covering it: ${metrics.upcomingForShortfall.map((a) => `${a.collectorId} (${a.deviceId})`).join(', ')}.`
            : 'No upcoming assignment reserved yet — issue a range in Coordinator tab.'}
        </div>
      ` : ''}
    </div>

    <div class="quota-grid" style="margin-top: 14px;">
      <section class="card">
        <div class="section-header">
          <div>
            <h3 class="section-title">View 1: 9 Monthly Collection Buckets (28,000)</h3>
            <p class="section-subtitle">Planning baseline: ${metrics.planningSetsBaseline.toLocaleString()} Sets @ 8/Set • Tap any bucket to inspect Sets</p>
          </div>
        </div>
        <div>
          ${metrics.bucketRows.map((b) => {
            const fillPct = Math.min(100, b.pctOfBucket);
            return `
              <div class="quota-row">
                <div class="quota-row-top">
                  <button type="button" class="quota-drill-btn" data-drill-type="bucket" data-drill-code="${esc(b.code)}">
                    ${esc(b.label)}
                  </button>
                  <span class="mono"><strong>${b.count.toLocaleString()}</strong> / ${b.targetImages.toLocaleString()} (${b.pctOfBucket}%)</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style="width: ${fillPct}%"></div>
                </div>
                ${b.code === 'PeoplePlan' ? `
                  <div class="row-between" style="margin-top:8px; padding:8px; border-radius:8px; background:var(--surface-subtle); font-size:0.78rem;">
                    <span>
                      Individuals (<strong>People</strong>): <strong class="mono">${metrics.peopleSubcategories.individualCount}</strong>
                      ${metrics.peopleSubcategories.individualSubtarget ? `/ ${metrics.peopleSubcategories.individualSubtarget}` : '(unset)'}
                      • Groups (<strong>PeopleGroup</strong>): <strong class="mono">${metrics.peopleSubcategories.groupCount}</strong>
                      ${metrics.peopleSubcategories.groupSubtarget ? `/ ${metrics.peopleSubcategories.groupSubtarget}` : '(unset)'}
                      ${metrics.peopleSubcategories.missingSubcategoryFlag ? ' <span class="badge badge-warn">Missing Indiv/Group</span>' : ''}
                    </span>
                    <button id="btn-edit-people-subtargets" class="btn btn-secondary btn-sm" type="button">Edit Subtargets</button>
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>
      </section>

      <section class="card">
        <div class="section-header">
          <div>
            <h3 class="section-title">View 2: 9 Client Subjects (≤25% Cap, Cover All 9)</h3>
            <p class="section-subtitle">
              ${metrics.allNineSubjectsCovered ? 'All 9 client subjects covered' : `Missing subjects: ${metrics.missingClientSubjects.join(', ')}`}
              ${metrics.unresolvedSubjectCount > 0 ? ` • ${metrics.unresolvedSubjectCount} held/unresolved` : ''}
            </p>
          </div>
          <span class="badge ${metrics.allNineSubjectsCovered ? 'badge-pass' : 'badge-warn'}">
            ${9 - metrics.missingClientSubjects.length}/9 Covered
          </span>
        </div>

        <div>
          ${metrics.subjectRows.map((s) => {
            const barClass = s.status === 'over-cap' ? 'danger' : (s.status === 'near-cap' ? 'warn' : 'pass');
            return `
              <div class="quota-row">
                <div class="quota-row-top">
                  <span>
                    <button type="button" class="quota-drill-btn" data-drill-type="subject" data-drill-code="${esc(s.code)}">${esc(s.code)}</button>
                    ${s.status === 'over-cap' ? '<span class="badge badge-danger">Over 25% Cap</span>' : (s.projectedRisk ? '<span class="badge badge-warn">Projected Risk</span>' : '')}
                    ${s.missingCoverage ? '<span class="badge badge-neutral">0 yet</span>' : ''}
                  </span>
                  <span class="mono"><strong>${s.count.toLocaleString()}</strong> / ${s.projectCapCount.toLocaleString()} max • ${s.displayPct}%</span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill ${barClass}" style="width: ${Math.min(100, (s.displayPct / 25) * 100)}%"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    </div>

    <div class="quota-grid" style="margin-top: 14px;">
      <section class="card">
        <div class="section-header">
          <div>
            <h3 class="section-title">7 Blur Families (${targetSum.toFixed(1)}%)</h3>
            <p class="section-subtitle">
              Denominator: <strong>${metrics.totalBlurEffectImages}</strong> blur / ${metrics.totalImages} total
              (${metrics.clearNonBlurCount} Sharp+Macro excluded, ${metrics.unexplainedRemainder} remainder)
            </p>
          </div>
          <select id="sel-blur-denom" class="select select-sm" style="width:auto;">
            <option value="blur_only" ${metrics.blurDenominatorMode === 'blur_only' ? 'selected' : ''}>Denom: Blur Effects Only</option>
            <option value="all_approved" ${metrics.blurDenominatorMode === 'all_approved' ? 'selected' : ''}>Denom: All Approved</option>
          </select>
        </div>

        <div style="padding: 10px 12px; border-radius: 10px; background: var(--surface-subtle); border: 1px solid var(--border); margin-bottom: 10px;">
          <div class="row-between" style="font-size: 0.8rem; font-weight: 600;">
            <label for="slider-zoom-target">Zoom Blur Target (10%–15%; counts ImageType=Zoom only, never T/Sharp zoom captures)</label>
            <span id="zoom-slider-label" class="mono">${zoomPct}%</span>
          </div>
          <input id="slider-zoom-target" type="range" min="10" max="15" step="0.5" value="${zoomPct}" style="width: 100%; margin-top: 6px;">
        </div>

        <div>
          ${metrics.blurRows.map((b) => `
            <div class="quota-row">
              <div class="quota-row-top">
                <span><strong>${esc(b.label)}</strong> <span class="mono" style="color:var(--ink-muted);">(${b.numerator}/${b.denominator})</span></span>
                <span class="mono"><strong>${b.displayPct}%</strong> / ${b.targetPct}%</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill" style="width: ${Math.min(100, b.displayPct)}%"></div>
              </div>
            </div>
          `).join('')}
        </div>

        <div class="exif-strip" style="margin-top: 12px;">
          <span><strong>Bokeh:</strong> Weak ${metrics.bokehBreakdown.weak} • Strong ${metrics.bokehBreakdown.strong} • Optical ${metrics.bokehBreakdown.optical} • Software ${metrics.bokehBreakdown.software}</span>
          <span><strong>Zoom-at-Capture flag:</strong> ${metrics.zoomUsedCount} total</span>
        </div>
      </section>

      <section class="card">
        <div class="section-header">
          <div>
            <h3 class="section-title">5 Lighting Minimums, Diversity &amp; Device Balance</h3>
            <p class="section-subtitle">
              ${metrics.deviceDiversity.modelCount} model(s) across ${metrics.deviceDiversity.manufacturerCount} manufacturer(s)
              • Subject Diversity: People=${metrics.subjectDiversity.People}, Group=${metrics.subjectDiversity.PeopleGroup}, Animal=${metrics.subjectDiversity.Animal} (≥5 refs target)
            </p>
          </div>
          <span class="badge ${metrics.deviceDiversity.compliant ? 'badge-pass' : 'badge-warn'}">
            ${metrics.deviceDiversity.compliant ? 'Multi-Brand OK' : 'Need ≥3 Models / ≥2 Brands'}
          </span>
        </div>

        <div>
          ${metrics.lightingRows.map((l) => `
            <div class="quota-row">
              <div class="quota-row-top">
                <span>
                  <strong>${esc(l.code)}</strong>
                  ${l.status === 'below-min' ? '<span class="badge badge-warn">Below Min</span>' : ''}
                </span>
                <span class="mono">${l.numerator}/${l.denominator} • <strong>${l.displayPct}%</strong> (${l.ruleType === 'approx' ? `~${l.minPct}%` : `≥${l.minPct}%`})</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill ${l.status === 'below-min' ? 'warn' : 'pass'}" style="width: ${Math.min(100, l.displayPct)}%"></div>
              </div>
            </div>
          `).join('')}
        </div>

        <div class="table-scroll" style="margin-top: 12px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Device</th>
                <th>Total</th>
                <th>T/F</th>
                <th>People</th>
                <th>DailyObj</th>
                <th>Distant</th>
                <th>Bokeh</th>
                <th>Defocus</th>
              </tr>
            </thead>
            <tbody>
              ${metrics.deviceRows.map((d) => `
                <tr>
                  <td><strong class="mono">${esc(d.deviceId)}</strong><br><span style="font-size:0.72rem; color:var(--ink-muted);">${esc(d.manufacturer)} ${esc(d.model)}</span></td>
                  <td class="mono"><strong>${d.total}</strong></td>
                  <td class="mono">${d.tCount}/${d.fCount}</td>
                  <td class="mono">${(d.bySubject.People || 0) + (d.bySubject.PeopleGroup || 0)}</td>
                  <td class="mono">${d.bySubject.DailyObject || 0}</td>
                  <td class="mono">${d.bySubject.Distant || 0}</td>
                  <td class="mono">${d.byBlurType.Bokeh || 0}</td>
                  <td class="mono">${d.byBlurType.Defocus || 0}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  `;

  document.getElementById('sel-approval-basis')?.addEventListener('change', async (e) => {
    await db.setMetaKey('approvalBasis', e.target.value);
    await refreshData();
    renderQuotasView();
  });

  viewRoot.querySelectorAll('[data-quota-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await db.setMetaKey('quotaMode', btn.dataset.quotaMode);
      await refreshData();
      renderQuotasView();
    });
  });

  document.getElementById('sel-blur-denom')?.addEventListener('change', async (e) => {
    const nextCamp = { ...campaign, blurDenominatorMode: e.target.value };
    await db.setMetaKey('campaign', nextCamp);
    await refreshData();
    renderQuotasView();
  });

  const zoomSlider = document.getElementById('slider-zoom-target');
  zoomSlider?.addEventListener('input', (e) => {
    const lbl = document.getElementById('zoom-slider-label');
    if (lbl) lbl.textContent = `${e.target.value}%`;
  });
  zoomSlider?.addEventListener('change', async (e) => {
    await db.setMetaKey('zoomTargetPct', Number(e.target.value));
    await refreshData();
    renderQuotasView();
  });

  document.getElementById('btn-edit-people-subtargets')?.addEventListener('click', async () => {
    const indStr = prompt('Enter Individual People subtarget (leave blank to unset):', campaign.peopleIndividualSubtarget ?? '');
    if (indStr === null) return;
    const grpStr = prompt('Enter PeopleGroup subtarget (leave blank to unset):', campaign.peopleGroupSubtarget ?? '');
    if (grpStr === null) return;
    const nextCamp = {
      ...campaign,
      peopleIndividualSubtarget: indStr.trim() ? Number(indStr) : null,
      peopleGroupSubtarget: grpStr.trim() ? Number(grpStr) : null
    };
    await db.setMetaKey('campaign', nextCamp);
    await refreshData();
    renderQuotasView();
  });

  viewRoot.querySelectorAll('[data-drill-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.drillType;
      const code = btn.dataset.drillCode;
      const row = kind === 'bucket'
        ? metrics.bucketRows.find((b) => b.code === code)
        : metrics.subjectRows.find((s) => s.code === code);
      const setIds = row?.setIds || [];
      openModal(`
        <div class="section-header">
          <div>
            <h2 class="section-title">Drill-Down: ${esc(row?.label || code)}</h2>
            <p class="section-subtitle">${setIds.length} contributing Set(s) • ${row?.count || 0} counted image(s)</p>
          </div>
          <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
        </div>
        ${setIds.length === 0 ? '<p style="font-size:0.86rem; color:var(--ink-muted);">No Sets match this category under the selected approval basis.</p>' : `
          <div class="stack-sm">
            ${setIds.map((sid) => {
              const sObj = state.sets.find((s) => s.setId === sid);
              return `
                <div class="row-between" style="padding:9px 12px; border:1px solid var(--border); border-radius:9px;">
                  <span class="mono" style="font-weight:700;">${esc(sObj ? computeSetFolderName(sObj) : sid)}</span>
                  <button class="btn btn-secondary btn-sm" type="button" data-jump-set="${esc(sid)}">Open Set</button>
                </div>
              `;
            }).join('')}
          </div>
        `}
      `);
      document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
      modalPanel.querySelectorAll('[data-jump-set]').forEach((jBtn) => {
        jBtn.addEventListener('click', () => {
          closeModal();
          state.activeSetId = jBtn.dataset.jumpSet;
          setActiveTab('sets');
        });
      });
    });
  });
}

/* ============================================================================
 * VIEW 4: COORDINATOR, DEVICES, DELIVERY & SUPABASE HUB
 * ========================================================================== */
function renderDevicesAndExportView() {
  const isAdmin = Boolean(state.adminAuth?.authenticated);
  const tabs = [
    ['delivery', 'Export & Delivery'],
    ['devices', `Devices (${state.devices.length})`],
    ['supabase', 'Cloud Sync'],
    ['coordinator', 'Coordinator & Ranges']
  ];

  viewRoot.innerHTML = `
    <div class="subtab-bar" role="tablist">
      ${tabs.map(([id, label]) => `
        <button type="button" class="subtab-btn ${state.exportSubTab === id ? 'active' : ''}" data-subtab="${id}">
          ${esc(label)}${!isAdmin && id !== 'devices' ? ' (Admin)' : ''}
        </button>
      `).join('')}
    </div>
    <div id="subtab-content"></div>
  `;

  viewRoot.querySelectorAll('[data-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.exportSubTab = btn.dataset.subtab;
      renderDevicesAndExportView();
    });
  });

  const subRoot = document.getElementById('subtab-content');
  if (state.exportSubTab === 'devices') {
    renderDevicesSubtab(subRoot);
    return;
  }

  if (!isAdmin) {
    subRoot.innerHTML = `
      <div class="card">
        <div class="section-header">
          <div>
            <h2 class="section-title">Admin Sign-In Required</h2>
            <p class="section-subtitle">Coordinator ranges, client delivery packages, backups, and team Supabase sync require Admin authentication.</p>
          </div>
          <span class="badge badge-warn">Collector Mode</span>
        </div>
        <div class="row-gap">
          <button id="btn-export-admin-login" class="btn btn-primary" type="button">Sign In as Admin</button>
          <button id="btn-export-open-devices" class="btn btn-secondary" type="button">Manage Capture Devices</button>
        </div>
      </div>
    `;
    document.getElementById('btn-export-admin-login')?.addEventListener('click', openAdminLoginModal);
    document.getElementById('btn-export-open-devices')?.addEventListener('click', () => {
      state.exportSubTab = 'devices';
      renderDevicesAndExportView();
    });
    return;
  }

  if (state.exportSubTab === 'coordinator') renderCoordinatorSubtab(subRoot);
  else if (state.exportSubTab === 'delivery') renderDeliverySubtab(subRoot);
  else renderSupabaseSubtab(subRoot);
}

function renderCoordinatorSubtab(container) {
  const camp = state.meta?.campaign || {};
  const openConflicts = state.conflicts.filter((c) => c.status === 'Open');

  container.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Campaign Schedule &amp; Coordinator Ledger</h2>
          <p class="section-subtitle">
            ${camp.lastMergedAt ? `Last merged: ${esc(camp.lastMergedBatch || '')} at ${esc(formatShortDate(camp.lastMergedAt))}` : 'No external batch merges yet'}
          </p>
        </div>
      </div>
      <form id="form-campaign-dates" class="controls-grid" style="margin-top:0; align-items:end;">
        <div>
          <label class="field-label" for="camp-start">Campaign Start</label>
          <input id="camp-start" class="input input-sm mono" type="date" value="${esc(camp.startDate || '')}">
        </div>
        <div>
          <label class="field-label" for="camp-end">Campaign End</label>
          <input id="camp-end" class="input input-sm mono" type="date" value="${esc(camp.endDate || '')}">
        </div>
        <div>
          <label class="field-label" for="camp-days">Planned Days</label>
          <input id="camp-days" class="input input-sm mono" type="number" min="1" max="180" value="${Number(camp.plannedDays) || 30}">
        </div>
        <div>
          <button class="btn btn-primary btn-sm btn-block" type="submit">Save Campaign Dates</button>
        </div>
      </form>
    </div>

    <div class="card" style="margin-top: 14px;">
      <div class="section-header">
        <div>
          <h2 class="section-title">Authoritative Set ID Range Ledger (${state.allocations.length})</h2>
          <p class="section-subtitle">Reserve non-overlapping 4-digit Set ID ranges per phone/collector &amp; issue JSON assignment files</p>
        </div>
        <div class="row-gap">
          <button id="btn-import-assignment" class="btn btn-secondary btn-sm" type="button">Import Assignment (Phone)</button>
          <input id="input-import-assignment" type="file" accept=".json,application/json" class="sr-only">
        </div>
      </div>

      <form id="form-reserve-range" class="controls-grid" style="margin-top:0; align-items:end;">
        <div>
          <label class="field-label" for="al-collector">Collector</label>
          <input id="al-collector" class="input input-sm" type="text" required value="Collector-1">
        </div>
        <div>
          <label class="field-label" for="al-device">Device</label>
          <select id="al-device" class="select select-sm">
            ${state.devices.map((d) => `<option value="${esc(d.deviceId)}">${esc(d.deviceId)} (${esc(d.model)})</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="field-label" for="al-bucket">Bucket</label>
          <select id="al-bucket" class="select select-sm">
            ${COLLECTION_BUCKETS.map((b) => `<option value="${b.code}">${esc(b.label)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="field-label" for="al-start">Start #</label>
          <input id="al-start" class="input input-sm mono" type="number" min="1" max="9999" required value="${Number(state.meta?.nextSetNumber) || 1}">
        </div>
        <div>
          <label class="field-label" for="al-end">End #</label>
          <input id="al-end" class="input input-sm mono" type="number" min="1" max="9999" required value="${(Number(state.meta?.nextSetNumber) || 1) + 19}">
        </div>
        <div>
          <button class="btn btn-primary btn-sm btn-block" type="submit">Reserve Range</button>
        </div>
      </form>

      ${state.allocations.length > 0 ? `
        <div class="stack-sm" style="margin-top: 12px;">
          ${state.allocations.map((a) => `
            <div class="row-between" style="padding:10px 12px; border:1px solid var(--border); border-radius:10px; background:var(--surface-subtle);">
              <div>
                <div class="mono" style="font-weight:700; font-size:0.86rem;">
                  Set${String(a.startNumber).padStart(4, '0')}–Set${String(a.endNumber).padStart(4, '0')} • ${esc(a.deviceId)} • ${esc(a.collectorId)}
                </div>
                <div style="font-size:0.75rem; color:var(--ink-muted);">
                  Bucket: ${esc(BUCKET_MAP[a.bucket]?.label || a.bucket)} • Next: Set${String(a.nextNumber).padStart(4, '0')} • Status: ${esc(a.status)}
                </div>
              </div>
              <div class="row-gap">
                <button class="btn btn-secondary btn-sm" type="button" data-export-assignment="${esc(a.id)}">Export Assignment JSON</button>
                <button class="btn btn-danger btn-sm" type="button" data-delete-alloc="${esc(a.id)}">Remove</button>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </div>

    <div class="card" style="margin-top: 14px;">
      <div class="section-header">
        <div>
          <h2 class="section-title">JSON Return Packages &amp; Idempotent Merge</h2>
          <p class="section-subtitle">Export phone return JSON or merge collector returns safely (hash/revision conflict detection)</p>
        </div>
        <div class="row-gap">
          <button id="btn-export-return" class="btn btn-secondary btn-sm" type="button">Export Return Package (Phone)</button>
          <button id="btn-merge-return" class="btn btn-primary btn-sm" type="button">Merge Return Package</button>
          <input id="input-merge-return" type="file" accept=".json,application/json" class="sr-only">
        </div>
      </div>

      ${openConflicts.length > 0 ? `
        <div class="stack-sm">
          <strong style="font-size:0.85rem; color:var(--danger);">Conflict Resolution Queue (${openConflicts.length} Open)</strong>
          ${openConflicts.map((cf) => `
            <div class="blocker-item">
              <div class="blocker-item-title">${esc(cf.kind)} • ${esc(cf.setId || '')} ${esc(cf.imageId || '')}</div>
              <div class="blocker-item-fix">${esc(cf.reason)}</div>
              <div class="row-gap" style="margin-top:8px;">
                <button class="btn btn-secondary btn-sm" type="button" data-resolve-conflict="${esc(cf.id)}" data-action="keep_existing">Keep Existing</button>
                <button class="btn btn-warn btn-sm" type="button" data-resolve-conflict="${esc(cf.id)}" data-action="accept_incoming">Accept Incoming Metadata</button>
              </div>
            </div>
          `).join('')}
        </div>
      ` : '<p style="font-size:0.83rem; color:var(--ink-muted); margin:0;">Zero open merge conflicts.</p>'}
    </div>

    <div class="card" style="margin-top: 14px;">
      <div class="section-header">
        <div>
          <h2 class="section-title">Client Adjudication Tracking</h2>
          <p class="section-subtitle">Import client acceptance/rejection decisions JSON against exact frozen delivery revisions</p>
        </div>
        <div class="row-gap">
          <button id="btn-import-client-dec" class="btn btn-secondary btn-sm" type="button">Import Client Decisions JSON</button>
          <input id="input-import-client-dec" type="file" accept=".json,application/json" class="sr-only">
        </div>
      </div>
      <p style="font-size:0.8rem; color:var(--ink-secondary); margin:0;">
        Format: <span class="mono">[{"revisionId":"REV_...","imageId":"img_...","decision":"Accepted"|"Rejected","reason":"..."}]</span>
      </p>
    </div>
  `;

  document.getElementById('form-campaign-dates')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nextCamp = {
      ...camp,
      startDate: document.getElementById('camp-start').value,
      endDate: document.getElementById('camp-end').value,
      plannedDays: Math.max(1, Number(document.getElementById('camp-days').value) || 30)
    };
    await db.setMetaKey('campaign', nextCamp);
    await refreshData();
    showToast('Campaign dates saved.', 'pass');
    renderCoordinatorSubtab(container);
  });

  document.getElementById('form-reserve-range')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const alloc = reserveSetIdRange({
        allocations: state.allocations,
        usedSetIds: state.meta?.usedSetIds || [],
        retiredSetIds: state.meta?.retiredSetIds || [],
        collectorId: document.getElementById('al-collector').value,
        deviceId: document.getElementById('al-device').value,
        bucket: document.getElementById('al-bucket').value,
        startNumber: document.getElementById('al-start').value,
        endNumber: document.getElementById('al-end').value
      });
      await db.saveAllocation(alloc);
      await refreshData();
      showToast(`Reserved Set${String(alloc.startNumber).padStart(4, '0')}-Set${String(alloc.endNumber).padStart(4, '0')}.`, 'pass');
      renderCoordinatorSubtab(container);
    } catch (err) {
      showToast(err.message, 'danger', 4500);
    }
  });

  container.querySelectorAll('[data-export-assignment]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const alloc = state.allocations.find((a) => a.id === btn.dataset.exportAssignment);
      if (!alloc) return;
      const json = buildAssignmentFile({
        campaign: camp,
        devices: state.devices,
        allocation: alloc
      });
      triggerDownload(json, `Assignment_${alloc.deviceId}_Set${String(alloc.startNumber).padStart(4, '0')}.json`, 'application/json');
      showToast('Assignment JSON exported.', 'pass');
    });
  });

  container.querySelectorAll('[data-delete-alloc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await db.deleteAllocation(btn.dataset.deleteAlloc);
      await refreshData();
      renderCoordinatorSubtab(container);
    });
  });

  const impAssBtn = document.getElementById('btn-import-assignment');
  const impAssInp = document.getElementById('input-import-assignment');
  impAssBtn?.addEventListener('click', () => impAssInp?.click());
  impAssInp?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const done = setButtonLoading(impAssBtn, 'Importing…');
    startGlobalLoading({
      kind: 'import',
      title: 'Importing Assignment',
      current: 0,
      total: 1,
      detail: file.name
    });
    try {
      const parsed = parseAssignmentFile(await file.text());
      for (const dev of (parsed.allDevices || parsed.devices || [])) {
        await db.saveDevice(dev);
      }
      await db.saveAllocation(parsed.allocation);
      await refreshData();
      showToast(`Imported assignment for ${parsed.allocation.deviceId}.`, 'pass');
      renderCoordinatorSubtab(container);
    } catch (err) {
      showToast(err.message, 'danger');
    } finally {
      finishGlobalLoading();
      done();
    }
  });

  document.getElementById('btn-export-return')?.addEventListener('click', () => {
    const pkg = buildReturnPackage({
      collectorId: state.meta?.activeCollectorId || 'Collector-1',
      deviceId: state.devices[0]?.deviceId || 'D01',
      sets: state.sets,
      images: state.images,
      consents: state.consents,
      usedSetIds: state.meta?.usedSetIds || [],
      retiredSetIds: state.meta?.retiredSetIds || []
    });
    triggerDownload(JSON.stringify(pkg, null, 2), `ACES_Return_${pkg.batchId}.json`, 'application/json');
    showToast('Exported collector return package JSON.', 'pass');
  });

  const mergeBtn = document.getElementById('btn-merge-return');
  const mergeInp = document.getElementById('input-merge-return');
  mergeBtn?.addEventListener('click', () => mergeInp?.click());
  mergeInp?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const done = setButtonLoading(mergeBtn, 'Merging…');
    startGlobalLoading({
      kind: 'import',
      title: 'Merging Return Package',
      current: 0,
      total: 1,
      detail: file.name
    });
    try {
      const pkg = JSON.parse(await file.text());
      const merged = mergeCoordinatorReturn({
        currentSets: state.sets,
        currentImages: state.images,
        currentConsents: state.consents,
        usedSetIds: state.meta?.usedSetIds || [],
        retiredSetIds: state.meta?.retiredSetIds || [],
        conflicts: state.conflicts,
        returnPkg: pkg
      });
      await db.applyCoordinatorMergeResult(merged);
      await refreshData();
      showToast(
        `Merged ${merged.summary.batchId}: +${merged.summary.setsAdded} Sets, +${merged.summary.imagesAdded} imgs, ${merged.summary.skippedDuplicates} duplicates skipped, ${merged.summary.conflictsCreated} conflict(s).`,
        merged.summary.conflictsCreated > 0 ? 'warn' : 'pass',
        5000
      );
      renderCoordinatorSubtab(container);
    } catch (err) {
      showToast(err.message, 'danger');
    } finally {
      finishGlobalLoading();
      done();
    }
  });

  container.querySelectorAll('[data-resolve-conflict]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const conflict = state.conflicts.find((c) => c.id === btn.dataset.resolveConflict);
      if (!conflict) return;
      const res = resolveConflictRecord({
        conflict,
        currentSets: state.sets,
        currentImages: state.images,
        action: btn.dataset.action
      });
      for (const s of res.sets) await db.updateSet(s);
      await db.updateImagesBatch(res.images);
      await db.saveConflict(res.resolvedConflict);
      await refreshData();
      showToast(`Conflict resolved (${btn.dataset.action}).`, 'pass');
      renderCoordinatorSubtab(container);
    });
  });

  const decBtn = document.getElementById('btn-import-client-dec');
  const decInp = document.getElementById('input-import-client-dec');
  decBtn?.addEventListener('click', () => decInp?.click());
  decInp?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const done = setButtonLoading(decBtn, 'Importing…');
    startGlobalLoading({
      kind: 'import',
      title: 'Importing Client Decisions',
      current: 0,
      total: 1,
      detail: file.name
    });
    try {
      const decisions = JSON.parse(await file.text());
      const res = mergeClientDecisions({
        images: state.images,
        deliveryRevisions: state.deliveryRevisions,
        decisions: Array.isArray(decisions) ? decisions : (decisions.decisions || [])
      });
      await db.updateImagesBatch(res.images);
      await refreshData();
      showToast(`Matched ${res.matched} client decision(s) (${res.unmatched} unmatched).`, 'pass');
    } catch (err) {
      showToast(err.message, 'danger');
    } finally {
      finishGlobalLoading();
      done();
    }
  });
}

function renderDevicesSubtab(container) {
  const nextDevNum = state.devices.reduce((max, d) => {
    const m = String(d.deviceId).match(/^D(\d+)$/i);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0) + 1;
  const suggestedDeviceId = `D${String(nextDevNum).padStart(2, '0')}`;
  const uniqueBrands = new Set(state.devices.map((d) => (d.manufacturer || '').trim().toLowerCase()).filter(Boolean));
  const diversityOk = state.devices.length >= 3 && uniqueBrands.size >= 2;

  container.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Central Phone Register (${state.devices.length})</h2>
          <p class="section-subtitle">Project requires ≥3 distinct models across ≥2 manufacturers</p>
        </div>
        <span class="badge ${diversityOk ? 'badge-pass' : 'badge-warn'}">
          ${diversityOk ? 'Multi-Brand Compliant' : `${state.devices.length}/3 Models • ${uniqueBrands.size}/2 Brands`}
        </span>
      </div>

      <div class="stack-sm">
        ${state.devices.map((d) => `
          <div style="padding: 10px 12px; border: 1px solid var(--border); border-radius: 11px; background: var(--surface-subtle);">
            <div class="controls-grid" style="margin-top: 0; align-items: end;">
              <div>
                <span class="field-label">Device ID</span>
                <div class="mono" style="font-weight: 800; font-size: 1rem; padding: 8px 0;">${esc(d.deviceId)}</div>
              </div>
              <div>
                <label class="field-label" for="dev-mfg-${esc(d.deviceId)}">Manufacturer</label>
                <input id="dev-mfg-${esc(d.deviceId)}" class="input input-sm" type="text" value="${esc(d.manufacturer)}" data-dev-mfg="${esc(d.deviceId)}">
              </div>
              <div>
                <label class="field-label" for="dev-mod-${esc(d.deviceId)}">Model</label>
                <input id="dev-mod-${esc(d.deviceId)}" class="input input-sm" type="text" value="${esc(d.model)}" data-dev-mod="${esc(d.deviceId)}">
              </div>
              <div class="row-gap">
                <button class="btn btn-secondary btn-sm" type="button" data-save-device="${esc(d.deviceId)}">Save</button>
                <button class="btn btn-danger btn-sm" type="button" data-delete-device="${esc(d.deviceId)}" ${state.devices.length <= 1 ? 'disabled' : ''}>Delete</button>
              </div>
            </div>
          </div>
        `).join('')}
      </div>

      <form id="form-add-device" style="margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border);">
        <div style="font-weight: 700; font-size: 0.88rem; margin-bottom: 8px;">Register Additional Smartphone</div>
        <div class="controls-grid" style="margin-top: 0;">
          <div>
            <label class="field-label" for="new-dev-id">Device ID</label>
            <input id="new-dev-id" class="input input-sm mono" type="text" required value="${esc(suggestedDeviceId)}">
          </div>
          <div>
            <label class="field-label" for="new-dev-mfg">Manufacturer</label>
            <input id="new-dev-mfg" class="input input-sm" type="text" required placeholder="Samsung, Google">
          </div>
          <div>
            <label class="field-label" for="new-dev-mod">Model</label>
            <input id="new-dev-mod" class="input input-sm" type="text" required placeholder="Galaxy S24 Ultra">
          </div>
          <div style="display: flex; align-items: end;">
            <button class="btn btn-primary btn-sm btn-block" type="submit">+ Add Device</button>
          </div>
        </div>
      </form>
    </div>
  `;

  container.querySelectorAll('[data-save-device]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const deviceId = btn.dataset.saveDevice;
      const mfg = container.querySelector(`[data-dev-mfg="${CSS.escape(deviceId)}"]`)?.value.trim();
      const mod = container.querySelector(`[data-dev-mod="${CSS.escape(deviceId)}"]`)?.value.trim();
      if (!mfg || !mod) return;
      await db.saveDevice({ deviceId, manufacturer: mfg, model: mod });
      await refreshData();
      showToast(`Saved ${deviceId}.`, 'pass');
      renderDevicesSubtab(container);
    });
  });

  container.querySelectorAll('[data-delete-device]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (state.devices.length <= 1) return;
      await db.deleteDevice(btn.dataset.deleteDevice);
      await refreshData();
      renderDevicesSubtab(container);
    });
  });

  document.getElementById('form-add-device')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const deviceId = document.getElementById('new-dev-id').value.trim();
    const manufacturer = document.getElementById('new-dev-mfg').value.trim();
    const model = document.getElementById('new-dev-mod').value.trim();
    if (!deviceId || !manufacturer || !model) return;
    await db.saveDevice({ deviceId, manufacturer, model });
    await refreshData();
    showToast(`Registered ${deviceId}.`, 'pass');
    renderDevicesSubtab(container);
  });
}

function renderDeliverySubtab(container) {
  const imgMap = getImagesBySetMap();
  const conMap = getConsentsBySetMap();
  const gov = state.meta?.governance || {};

  const qaBySetId = new Map();
  const approvedSetIds = [];
  for (const s of state.sets) {
    const sImgs = imgMap.get(s.setId) || [];
    const sCons = conMap.get(s.setId) || [];
    const qaSum = computeAdminSetQaSummary(s, sImgs, sCons);
    qaBySetId.set(s.setId, qaSum);
    if (!s.isDraft && qaSum.setApproved) approvedSetIds.push(s.setId);
  }

  const selectedSets = state.sets.filter((s) => state.selectedExportSetIds.has(s.setId) && !s.isDraft);
  const preflight = selectedSets.length > 0
    ? buildPreflightForSets(selectedSets, imgMap, gov)
    : { readyForClientDelivery: false, readyForDraft: false, blockers: [], governanceMissing: [], deliverables: [] };

  const selectedPhotoCount = selectedSets.reduce((sum, s) => {
    const qaSum = qaBySetId.get(s.setId);
    return sum + (qaSum ? qaSum.exportableCount : 0);
  }, 0);

  container.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Quick File Export &amp; Set Selection</h2>
          <p class="section-subtitle">${selectedSets.length} Set(s) selected • ${selectedPhotoCount} deliverable .JPG(s) (auto-fetches cloud originals when needed)</p>
        </div>
        <div class="row-gap">
          <button id="btn-select-approved-sets" class="btn btn-pass btn-sm" type="button" ${approvedSetIds.length === 0 ? 'disabled' : ''}>Approved (${approvedSetIds.length})</button>
          <button id="btn-select-ready-sets" class="btn btn-secondary btn-sm" type="button">Ready Sets</button>
          <button id="btn-select-all-sets" class="btn btn-secondary btn-sm" type="button">Select All</button>
        </div>
      </div>

      ${state.sets.length === 0 ? '<p style="font-size:0.85rem; color:var(--ink-muted);">Create or pull a Set before exporting.</p>' : `
        <div class="stack-sm">
          ${state.sets.map((set) => {
            const v = validateSet(set, imgMap.get(set.setId) || [], conMap.get(set.setId) || []);
            const qaSum = qaBySetId.get(set.setId);
            const checked = state.selectedExportSetIds.has(set.setId);
            const badgeCls = set.isDraft
              ? 'badge-info'
              : (qaSum?.setApproved ? 'badge-pass' : (v.ready ? 'badge-pass' : 'badge-warn'));
            const badgeLbl = set.isDraft
              ? 'Draft'
              : (qaSum?.setApproved ? 'Approved ✓' : (v.ready ? 'Ready' : (qaSum?.stageLabel || 'Blocked')));
            return `
              <label style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 12px; border:1px solid var(--border); border-radius:10px; cursor:pointer; background:var(--surface-subtle);">
                <span style="display:flex; align-items:center; gap:10px; min-width:0;">
                  <input type="checkbox" data-export-set="${esc(set.setId)}" ${checked ? 'checked' : ''} ${set.isDraft ? 'disabled' : ''}>
                  <span style="min-width:0;">
                    <span class="mono" style="display:block; font-weight:700; font-size:0.86rem; word-break:break-all;">${esc(v.folderName)}</span>
                    <span style="font-size:0.73rem; color:var(--ink-secondary);">${qaSum ? `${qaSum.approvedCount}/${qaSum.totalPhotos} approved • ${qaSum.exportableCount} .JPG(s)` : ''}</span>
                  </span>
                </span>
                <span class="badge ${badgeCls}">${esc(badgeLbl)}</span>
              </label>
            `;
          }).join('')}
        </div>

        <div class="row-gap" style="margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border);">
          <button id="btn-quick-export-zip" class="btn btn-primary" type="button" ${selectedSets.length === 0 ? 'disabled' : ''}>
            Download Selected Files (.zip)
          </button>
          <button id="btn-quick-export-xlsx" class="btn btn-secondary" type="button" ${selectedSets.length === 0 ? 'disabled' : ''}>
            Download Excel Manifest (.xlsx)
          </button>
          <button id="btn-export-internal-report" class="btn btn-ghost btn-sm" type="button">Progress Report (.json)</button>
        </div>

        ${preflight.blockers.length > 0 ? `
          <details class="details-box" style="margin-top: 12px;">
            <summary style="color:var(--danger); font-weight:700;">Delivery Preflight Blockers (${preflight.blockers.length})</summary>
            <div class="stack-sm" style="margin-top: 8px;">
              ${preflight.blockers.slice(0, 12).map((b) => `
                <div class="blocker-item">
                  <div class="row-between">
                    <div class="blocker-item-title">${esc(b.setId)} • ${esc(b.fileName)} (${esc(b.category)})</div>
                    <button class="btn btn-secondary btn-sm" type="button" data-fix-blocker="${esc(b.setId)}">Open Set</button>
                  </div>
                  <div class="blocker-item-fix">${esc(b.reason)} — <strong>Fix:</strong> ${esc(b.fixHint)}</div>
                </div>
              `).join('')}
            </div>
          </details>
        ` : ''}
      `}
    </div>

    <details class="card details-box" style="margin-top: 14px;" ${preflight.governanceMissing.length > 0 ? '' : 'open'}>
      <summary style="font-size:0.95rem; font-weight:700;">
        Encrypted Client Delivery &amp; Governance
        <span class="badge ${gov.confirmed && gov.encryptionMethod && gov.transferChannel ? 'badge-pass' : 'badge-warn'}" style="margin-left:8px;">
          ${gov.confirmed ? 'Governance Confirmed' : 'Setup Governance'}
        </span>
      </summary>

      <div style="margin-top: 12px;">
        <p class="section-subtitle" style="margin-bottom:10px;">Required only for official password-encrypted Client-Ready releases (ZipCrypto in-app or desktop AES-256 staging).</p>
        <form id="form-governance" class="controls-grid" style="margin-top:0; align-items:end;">
          <div>
            <label class="field-label" for="gov-template">Agreed Excel Template</label>
            <input id="gov-template" class="input input-sm" type="text" value="${esc(gov.excelTemplateName || 'Delivery_Manifest_v1.xlsx (2-Sheet Client Template)')}">
          </div>
          <div>
            <label class="field-label" for="gov-enc">Archive Encryption Method</label>
            <select id="gov-enc" class="select select-sm">
              <option value="">-- Select Confirmed Method --</option>
              ${ENCRYPTION_METHODS.map((m) => `<option value="${esc(m)}" ${gov.encryptionMethod === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="gov-channel">Agreed Transfer Channel</label>
            <input id="gov-channel" class="input input-sm" type="text" placeholder="e.g., SFTP / Client S3 / Box" value="${esc(gov.transferChannel || '')}">
          </div>
          <div>
            <label style="display:inline-flex; align-items:center; gap:7px; font-size:0.82rem; font-weight:600; min-height:38px;">
              <input id="gov-confirmed" type="checkbox" ${gov.confirmed ? 'checked' : ''}>
              Coordinator Confirmed
            </label>
            <button class="btn btn-primary btn-sm btn-block" type="submit">Save Governance</button>
          </div>
        </form>

        ${state.sets.length > 0 ? `
          <div class="stack-md" style="margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border);">
            <div style="max-width: 360px;">
              <label class="field-label" for="input-zip-password">Archive Password (Required for In-App ZipCrypto Client Delivery)</label>
              <input id="input-zip-password" class="input input-sm" type="password" autocomplete="new-password" placeholder="Required for client-ready ZipCrypto package">
            </div>
            <div class="row-gap">
              <button id="btn-export-client" class="btn btn-primary btn-sm" type="button">Export Verified Client Delivery (.zip)</button>
              <button id="btn-export-staging" class="btn btn-warn btn-sm" type="button">Export Unencrypted Staging (.zip)</button>
              <button id="btn-export-draft" class="btn btn-secondary btn-sm" type="button">Export Internal Draft (.zip)</button>
              <button id="btn-export-xlsx" class="btn btn-secondary btn-sm" type="button">Export Delivery_Manifest.xlsx Only</button>
            </div>
          </div>
        ` : ''}
      </div>
    </details>

    <details class="card details-box" style="margin-top: 14px;" ${state.deliveryRevisions.length > 0 ? 'open' : ''}>
      <summary style="font-size:0.95rem; font-weight:700;">Frozen Delivery Revisions (${state.deliveryRevisions.length})</summary>
      <div style="margin-top: 10px;">
        <p class="section-subtitle" style="margin-bottom:8px;">Verify desktop-encrypted AES-256 archives against staging revisions before marking client-ready</p>
        ${state.deliveryRevisions.length === 0 ? '<p style="font-size:0.84rem; color:var(--ink-muted); margin:0;">No frozen revisions exported yet.</p>' : `
          <div class="stack-sm">
            ${state.deliveryRevisions.map((rev) => `
              <div class="row-between" style="padding:10px 12px; border:1px solid var(--border); border-radius:10px;">
                <div>
                  <div class="mono" style="font-weight:700; font-size:0.86rem;">${esc(rev.revisionId)} • ${rev.jpegCount} JPGs • ${rev.consentCount} Consents</div>
                  <div style="font-size:0.75rem; color:var(--ink-muted);">
                    Mode: ${esc(rev.mode)} • Enc: ${esc(rev.encryptionMethod)} • Newly delivered: ${rev.newlyDeliveredCount} • ${esc(formatShortDate(rev.createdAt))}
                  </div>
                </div>
                <div class="row-gap">
                  <span class="badge ${rev.clientReady && rev.verifiedEncrypted ? 'badge-pass' : 'badge-warn'}">
                    ${rev.clientReady && rev.verifiedEncrypted ? 'Client-Ready (Encrypted)' : 'Not Client-Ready'}
                  </span>
                  ${!rev.verifiedEncrypted && rev.mode === 'staging_unencrypted' ? `
                    <button class="btn btn-secondary btn-sm" type="button" data-verify-desktop-zip="${esc(rev.revisionId)}">Verify Encrypted ZIP</button>
                    <input type="file" accept=".zip" class="sr-only" data-verify-desktop-input="${esc(rev.revisionId)}">
                  ` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </div>
    </details>

    <details class="card details-box" style="margin-top: 14px;">
      <summary style="font-size:0.95rem; font-weight:700;">Full Batch Backup &amp; Restore (.zip / .json)</summary>
      <div class="stack-sm" style="margin-top: 10px;">
        <p class="section-subtitle" style="margin:0;">Full Batch Backup packages original raw JPG/HEIC bytes + SHA-256 manifest and verifies every hash upon restore.</p>
        <div class="row-gap">
          <button id="btn-full-backup-zip" class="btn btn-primary btn-sm" type="button">Download Verified Full Batch Backup (.zip)</button>
          <button id="btn-restore-full-zip" class="btn btn-secondary btn-sm" type="button">Restore &amp; Verify Full Backup (.zip)</button>
          <input id="input-restore-full-zip" type="file" accept=".zip" class="sr-only">
        </div>
        <div class="row-between" style="padding-top:8px; border-top:1px solid var(--border);">
          <label style="display:inline-flex; align-items:center; gap:8px; font-size:0.82rem; font-weight:600;">
            <input id="chk-backup-thumbs" type="checkbox">
            Include UI preview thumbnails in Metadata-Only JSON backup
          </label>
          <div class="row-gap">
            <button id="btn-download-backup" class="btn btn-secondary btn-sm" type="button">Metadata-Only JSON Backup</button>
            <button id="btn-restore-backup" class="btn btn-secondary btn-sm" type="button">Restore Metadata JSON</button>
            <input id="input-restore-backup" type="file" accept=".json,application/json" class="sr-only">
          </div>
        </div>
      </div>
    </details>
  `;

  function buildPreflightForSets(setsSubset, iMap, govCfg) {
    return buildDeliveryPreflightHelper(setsSubset, iMap, govCfg);
  }

  document.getElementById('form-governance')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nextGov = {
      excelTemplateName: document.getElementById('gov-template').value.trim(),
      encryptionMethod: document.getElementById('gov-enc').value,
      transferChannel: document.getElementById('gov-channel').value.trim(),
      confirmed: document.getElementById('gov-confirmed').checked
    };
    await db.setMetaKey('governance', nextGov);
    await refreshData();
    showToast('Delivery governance updated.', 'pass');
    renderDeliverySubtab(container);
  });

  container.querySelectorAll('[data-export-set]').forEach((chk) => {
    chk.addEventListener('change', () => {
      if (chk.checked) state.selectedExportSetIds.add(chk.dataset.exportSet);
      else state.selectedExportSetIds.delete(chk.dataset.exportSet);
      renderDeliverySubtab(container);
    });
  });

  container.querySelectorAll('[data-fix-blocker]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeSetId = btn.dataset.fixBlocker;
      setActiveTab('sets');
    });
  });

  document.getElementById('btn-select-approved-sets')?.addEventListener('click', () => {
    state.selectedExportSetIds.clear();
    approvedSetIds.forEach((id) => state.selectedExportSetIds.add(id));
    renderDeliverySubtab(container);
  });

  document.getElementById('btn-select-ready-sets')?.addEventListener('click', () => {
    state.selectedExportSetIds.clear();
    for (const set of state.sets) {
      if (set.isDraft) continue;
      const v = validateSet(set, imgMap.get(set.setId) || [], conMap.get(set.setId) || []);
      if (v.ready) state.selectedExportSetIds.add(set.setId);
    }
    renderDeliverySubtab(container);
  });

  document.getElementById('btn-select-all-sets')?.addEventListener('click', () => {
    for (const set of state.sets) {
      if (!set.isDraft) state.selectedExportSetIds.add(set.setId);
    }
    renderDeliverySubtab(container);
  });

  document.getElementById('btn-quick-export-zip')?.addEventListener('click', async (e) => {
    await quickExportSetsFiles(selectedSets, { format: 'zip', label: `${selectedSets.length} Set(s)`, buttonEl: e.currentTarget });
  });

  document.getElementById('btn-quick-export-xlsx')?.addEventListener('click', async (e) => {
    await quickExportSetsFiles(selectedSets, { format: 'xlsx', label: `${selectedSets.length} Set(s)`, buttonEl: e.currentTarget });
  });

  const runPackageExport = async (mode, btn = null) => {
    if (selectedSets.length === 0) {
      showToast('Select at least one non-draft Set.', 'warn');
      return;
    }
    const done = setButtonLoading(btn, 'Building ZIP…');
    startGlobalLoading({
      kind: 'export',
      title: 'Building Delivery Package',
      current: 0,
      total: selectedSets.length,
      detail: 'Reading untouched .JPG originals…'
    });
    try {
      const password = document.getElementById('input-zip-password')?.value || '';
      const setIds = new Set(selectedSets.map((s) => s.setId));
      const targetImgs = state.images.filter((i) => setIds.has(i.setId));
      const { rawBuffersByImageId, heicOriginalsByImageId } = await collectRawFilesForExport(
        targetImgs,
        {
          onProgress: ({ current, total, fileName }) => {
            updateGlobalLoading({
              current,
              total: Math.max(1, total),
              detail: `Fetching cloud original: ${fileName}`
            });
          }
        }
      );
      updateGlobalLoading({ current: Math.max(1, Math.floor(selectedSets.length / 2)), total: selectedSets.length, detail: 'Packaging delivery ZIP & manifest…' });

      const res = buildGovernedDeliveryPackage({
        sets: selectedSets,
        imagesBySetId: imgMap,
        rawBuffersByImageId,
        heicOriginalsByImageId,
        consents: state.consents,
        devices: state.devices,
        governance: gov,
        deliveryMode: mode,
        existingRevisions: state.deliveryRevisions,
        password
      });
      await db.saveDeliveryRevision(res.revisionRecord);
      // Mark delivered images Pending if not yet Client Adjudicated
      const deliveredSet = new Set(res.revisionRecord.files.map((f) => f.imageId));
      const updatedImgs = state.images
        .filter((i) => deliveredSet.has(i.id) && (!i.clientStatus || i.clientStatus === 'Not Delivered'))
        .map((i) => ({ ...i, clientStatus: 'Delivered - Pending', clientDecisionRevisionId: res.revisionRecord.revisionId }));
      if (updatedImgs.length > 0) await db.updateImagesBatch(updatedImgs);

      await refreshData();
      triggerDownload(res.zipBytes, res.fileName, 'application/zip');
      showToast(`Exported ${res.fileName} (${res.revisionRecord.jpegCount} raw JPGs).`, 'pass', 4500);
      renderDeliverySubtab(container);
    } catch (err) {
      showToast(err.message, 'danger', 5000);
    } finally {
      finishGlobalLoading();
      done();
    }
  };

  const clientExportBtn = document.getElementById('btn-export-client');
  const stagingExportBtn = document.getElementById('btn-export-staging');
  const draftExportBtn = document.getElementById('btn-export-draft');
  clientExportBtn?.addEventListener('click', () => runPackageExport('client_delivery', clientExportBtn));
  stagingExportBtn?.addEventListener('click', () => runPackageExport('staging_unencrypted', stagingExportBtn));
  draftExportBtn?.addEventListener('click', () => runPackageExport('internal_draft', draftExportBtn));

  const xlsxBtn = document.getElementById('btn-export-xlsx');
  xlsxBtn?.addEventListener('click', () => {
    if (selectedSets.length === 0) return;
    const done = setButtonLoading(xlsxBtn, 'Generating…');
    try {
      const imageRows = buildManifestRows({
        sets: selectedSets,
        imagesBySetId: imgMap,
        devices: state.devices,
        excludeNonDeliverable: true
      });
      const xlsxBytes = buildDeliveryManifestXlsx({ imageRows, devices: state.devices });
      triggerDownload(xlsxBytes, 'Delivery_Manifest.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      showToast(`Exported Delivery_Manifest.xlsx (${imageRows.length} deliverable rows).`, 'pass');
    } finally {
      done();
    }
  });

  const reportBtn = document.getElementById('btn-export-internal-report');
  reportBtn?.addEventListener('click', () => {
    const done = setButtonLoading(reportBtn, 'Exporting…');
    try {
      const metrics = computeQuotaMetrics({
        sets: state.sets,
        images: state.images,
        devices: state.devices,
        allocations: state.allocations,
        deliveryRevisions: state.deliveryRevisions,
        campaign: state.meta?.campaign || {},
        zoomPct: state.meta?.zoomTargetPct || 10,
        mode: state.meta?.quotaMode || 'batch',
        approvalBasis: state.meta?.approvalBasis || 'all_eligible'
      });
      const json = buildInternalProgressReport({ metrics, campaign: state.meta?.campaign, preflight });
      triggerDownload(json, `ACES_Internal_Progress_${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
      showToast('Internal progress report exported.', 'pass');
    } finally {
      done();
    }
  });

  container.querySelectorAll('[data-verify-desktop-zip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const revId = btn.dataset.verifyDesktopZip;
      container.querySelector(`[data-verify-desktop-input="${CSS.escape(revId)}"]`)?.click();
    });
  });

  container.querySelectorAll('[data-verify-desktop-input]').forEach((inp) => {
    inp.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const revId = inp.dataset.verifyDesktopInput;
      e.target.value = '';
      if (!file) return;
      const rev = state.deliveryRevisions.find((r) => r.revisionId === revId);
      if (!rev) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pw = prompt('Enter archive password if ZipCrypto, or leave blank to verify AES/encrypted directory flags:', '') || '';
      try {
        const check = verifyDesktopEncryptedArchive(bytes, rev, pw);
        if (check.verified) {
          await db.saveDeliveryRevision({
            ...rev,
            clientReady: true,
            verifiedEncrypted: true,
            verifiedDesktopFileName: file.name,
            verifiedAt: new Date().toISOString()
          });
          await refreshData();
          showToast(`Verified encrypted archive ${file.name} (${check.entryCount} entries).`, 'pass');
          renderDeliverySubtab(container);
        } else {
          showToast(`Verification failed: encrypted=${check.allEncrypted}, missing=${check.missingFiles.length}`, 'danger', 5000);
        }
      } catch (err) {
        showToast(err.message, 'danger');
      }
    });
  });

  const fullBackupBtn = document.getElementById('btn-full-backup-zip');
  fullBackupBtn?.addEventListener('click', async () => {
    const done = setButtonLoading(fullBackupBtn, 'Backing Up…');
    startGlobalLoading({
      kind: 'export',
      title: 'Building Verified Full Backup',
      current: 0,
      total: Math.max(1, state.images.length),
      detail: 'Reading binaries & computing SHA-256…'
    });
    try {
      const ids = state.images.map((i) => i.id);
      const [rawBuffersByImageId, heicOriginalsByImageId] = await Promise.all([
        db.getRawFilesMap(ids),
        db.getHeicOriginalsMap(ids)
      ]);
      updateGlobalLoading({ current: ids.length, total: Math.max(1, ids.length), detail: 'Writing backup ZIP…' });
      const pkg = buildVerifiedBatchBackupZip({
        meta: state.meta,
        campaign: state.meta?.campaign,
        governance: state.meta?.governance,
        devices: state.devices,
        allocations: state.allocations,
        sets: state.sets,
        images: state.images,
        consents: state.consents,
        deliveryRevisions: state.deliveryRevisions,
        conflicts: state.conflicts,
        rawBuffersByImageId,
        heicOriginalsByImageId
      });
      triggerDownload(pkg.zipBytes, pkg.fileName, 'application/zip');
      showToast(`Exported verified full backup (${pkg.fileCount} binary files checksummed).`, 'pass', 4500);
    } catch (err) {
      showToast(err.message, 'danger', 5000);
    } finally {
      finishGlobalLoading();
      done();
    }
  });

  const fullRestoreBtn = document.getElementById('btn-restore-full-zip');
  const fullRestoreInp = document.getElementById('input-restore-full-zip');
  fullRestoreBtn?.addEventListener('click', () => fullRestoreInp?.click());
  fullRestoreInp?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const done = setButtonLoading(fullRestoreBtn, 'Restoring…');
    startGlobalLoading({
      kind: 'import',
      title: 'Verifying & Restoring Full Backup',
      current: 0,
      total: 1,
      detail: file.name
    });
    try {
      const verified = parseAndVerifyBatchBackupZip(new Uint8Array(await file.arrayBuffer()));
      await db.restoreVerifiedBatchBackup(verified);
      await refreshData();
      showToast(`Restored & verified ${verified.verifiedCount} binary hashes (${verified.manifest.sets.length} Sets).`, 'pass', 4500);
      renderDeliverySubtab(container);
    } catch (err) {
      showToast(err.message, 'danger', 5000);
    } finally {
      finishGlobalLoading();
      done();
    }
  });

  document.getElementById('btn-download-backup')?.addEventListener('click', () => {
    const includeThumbnails = Boolean(document.getElementById('chk-backup-thumbs')?.checked);
    const json = buildJsonBackup({
      meta: state.meta,
      devices: state.devices,
      sets: state.sets,
      images: state.images,
      consents: state.consents,
      thumbnailsByImageId: state.thumbnails,
      includeThumbnails
    });
    triggerDownload(json, `BlurOrganizer_MetadataBackup_${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
    showToast('Downloaded metadata-only JSON backup.', 'pass');
  });

  const restoreBtn = document.getElementById('btn-restore-backup');
  const restoreInput = document.getElementById('input-restore-backup');
  restoreBtn?.addEventListener('click', () => restoreInput?.click());
  restoreInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const done = setButtonLoading(restoreBtn, 'Restoring…');
    startGlobalLoading({
      kind: 'import',
      title: 'Restoring Metadata Backup',
      current: 0,
      total: 1,
      detail: file.name
    });
    try {
      const parsed = parseJsonBackup(await file.text());
      await db.restoreBackupData(parsed);
      await refreshData();
      showToast(`Restored metadata for ${parsed.sets.length} Set(s).`, 'pass');
      renderDeliverySubtab(container);
    } catch (err) {
      showToast(err.message, 'danger');
    } finally {
      finishGlobalLoading();
      done();
    }
  });
}

function buildDeliveryPreflightHelper(setsSubset, imgMap, gov) {
  return runPreflightWrapper(setsSubset, imgMap, gov);
}

import { runDeliveryPreflight as runPreflightFn } from './naming.js';
function runPreflightWrapper(setsSubset, imgMap, gov) {
  return runPreflightFn({
    sets: setsSubset,
    imagesBySetId: imgMap,
    consents: state.consents,
    devices: state.devices,
    governance: gov
  });
}

function renderSupabaseSubtab(container) {
  const cfg = state.meta?.supabaseConfig || { url: '', anonKey: '', workspaceId: 'default' };
  const policy = getSupabaseStoragePolicy();
  const sq = getEffectiveStorageQuota();
  const testRes = state.supabaseTestResult;
  const cardStateCls = sq.isFull ? 'is-blocked' : (sq.isNearFull ? 'is-warn' : '');
  const badgeStateCls = sq.isFull
    ? 'badge-danger'
    : (sq.isNearFull ? 'badge-warn' : (sq.configured ? 'badge-pass' : 'badge-neutral'));
  const statusLabel = sq.isFull
    ? 'Full — Uploads Stopped'
    : (sq.isNearFull ? `Nearly Full (${sq.usedPct}%)` : (sq.configured ? `Healthy (${sq.usedPct}%)` : 'Not Configured'));

  container.innerHTML = `
    <div class="card">
      <div class="section-header">
        <div>
          <h2 class="section-title">Supabase Cloud Sync &amp; Team Database</h2>
          <p class="section-subtitle">Cloud workspace sync for Set metadata, QA decisions, and original files.</p>
        </div>
        ${testRes ? `<span class="badge ${testRes.ok ? 'badge-pass' : 'badge-warn'}">${esc(testRes.status)}</span>` : ''}
      </div>

      <div id="supa-storage-card" class="storage-card-box ${cardStateCls}">
        <div class="row-between" style="gap:8px;">
          <div style="min-width:0;">
            <div class="row-gap" style="gap:6px; align-items:center;">
              <strong style="font-size:0.88rem;">Supabase Storage Capacity</strong>
              <span id="supa-storage-badge" class="badge ${badgeStateCls}">${esc(statusLabel)}</span>
            </div>
            <div style="font-size:0.79rem; color:var(--ink-secondary); margin-top:4px;">
              ${sq.configured
                ? `<strong>${esc(formatBytes(sq.effectiveUsedBytes))}</strong> of <strong>${esc(formatBytes(sq.limitBytes))}</strong> (${sq.usedPct}%)${sq.pendingLocalBytes > 0 ? ` • ${esc(formatBytes(sq.usedBytes))} cloud + ${esc(formatBytes(sq.pendingLocalBytes))} pending local` : ''}`
                : 'Save a Supabase URL & Anon Key below to monitor storage capacity.'}
            </div>
            ${sq.configured ? `
              <div style="font-size:0.75rem; color:var(--ink-muted); margin-top:2px;">
                ${esc(formatBytes(sq.remainingBeforeBlockBytes))} left before auto-stop (${sq.blockPct}% limit) • Warn at ${sq.warnPct}% • ${sq.objectCount} object(s) (${esc(sq.source)})
              </div>
            ` : ''}
          </div>
          <button id="btn-supa-check-storage" class="btn btn-secondary btn-sm" type="button" ${!sq.configured || state.storageCheckInFlight ? 'disabled' : ''}>
            ${state.storageCheckInFlight ? 'Checking…' : 'Check Storage Usage'}
          </button>
        </div>
        <div class="storage-meter-track" aria-hidden="true">
          <div class="storage-meter-fill ${cardStateCls}" style="width: ${sq.configured ? Math.min(100, sq.usedPct) : 0}%;"></div>
        </div>
        ${sq.reason ? `
          <div style="margin-top:8px; font-size:0.79rem; font-weight:700; color:${sq.isFull ? '#991B1B' : '#92400E'};">
            ${esc(sq.reason)}
          </div>
        ` : ''}
      </div>

      ${testRes ? `
        <div style="margin-bottom: 12px; padding: 10px 12px; border-radius: 10px; background: ${testRes.ok ? 'var(--pass-soft)' : 'var(--warn-soft)'}; color: ${testRes.ok ? 'var(--pass)' : '#92400E'}; font-size: 0.82rem;">
          ${esc(testRes.detail)}
        </div>
      ` : ''}

      <form id="form-supabase-cfg" class="stack-md">
        <div class="controls-grid" style="margin-top:0;">
          <div>
            <label class="field-label" for="supa-url">Supabase Project URL</label>
            <input id="supa-url" class="input input-sm mono" type="url" placeholder="https://xxxx.supabase.co" value="${esc(cfg.url || '')}">
          </div>
          <div>
            <label class="field-label" for="supa-key">Supabase Anon Key</label>
            <input id="supa-key" class="input input-sm mono" type="password" placeholder="eyJ..." value="${esc(cfg.anonKey || '')}">
          </div>
          <div>
            <label class="field-label" for="supa-ws">Team Workspace ID</label>
            <input id="supa-ws" class="input input-sm mono" type="text" value="${esc(cfg.workspaceId || 'default')}">
          </div>
          <div>
            <label class="field-label" for="supa-limit-mb">Storage Limit (MB)</label>
            <input id="supa-limit-mb" class="input input-sm mono" type="number" min="0.0001" step="any" placeholder="${DEFAULT_SUPABASE_STORAGE_LIMIT_MB}" value="${esc(String(cfg.storageLimitMb || policy.storageLimitMb || DEFAULT_SUPABASE_STORAGE_LIMIT_MB))}">
          </div>
        </div>

        <div class="row-gap">
          <button class="btn btn-secondary btn-sm" type="submit">Save Credentials Locally</button>
          <button id="btn-supa-test" class="btn btn-secondary btn-sm" type="button">Test Supabase Connection</button>
          <button id="btn-supa-push" class="btn btn-primary btn-sm" type="button">Push Workspace Metadata</button>
          <button id="btn-supa-push-raw" class="btn btn-primary btn-sm" type="button" ${sq.isFull ? 'disabled' : ''}>Push + Upload Raw Originals</button>
          <button id="btn-supa-pull" class="btn btn-secondary btn-sm" type="button">Pull Coordinator State</button>
        </div>
      </form>

      <div style="margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--border); font-size: 0.8rem; color: var(--ink-secondary);">
        <strong>First-Time Setup:</strong> Run <span class="mono">supabase/schema.sql</span> in your Supabase SQL Editor, then set <span class="mono">SUPABASE_URL</span> &amp; <span class="mono">SUPABASE_ANON_KEY</span> in Vercel Environment Variables (or enter them above).
      </div>
    </div>
  `;

  const saveCfg = async () => {
    const rawLimit = Number(document.getElementById('supa-limit-mb')?.value);
    const nextCfg = {
      url: document.getElementById('supa-url').value.trim(),
      anonKey: document.getElementById('supa-key').value.trim(),
      workspaceId: document.getElementById('supa-ws').value.trim() || 'default',
      ...(Number.isFinite(rawLimit) && rawLimit > 0 ? { storageLimitMb: rawLimit } : {})
    };
    await db.setMetaKey('supabaseConfig', nextCfg);
    state.storageServerFull = false;
    await refreshData();
    updateStorageQuotaBanner();
    return nextCfg;
  };

  document.getElementById('form-supabase-cfg')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const c = await saveCfg();
    if (c.url && c.anonKey) {
      await refreshSupabaseStorageStatus({ force: true, silent: true });
    }
    showToast('Supabase config & storage threshold saved locally.', 'pass');
    renderSupabaseSubtab(container);
  });

  document.getElementById('btn-supa-check-storage')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const done = setButtonLoading(btn, 'Checking…');
    try {
      await saveCfg();
      const res = await refreshSupabaseStorageStatus({ force: true, silent: false });
      if (res?.configured) {
        showToast(
          res.isFull
            ? res.reason
            : (res.isNearFull
                ? res.reason
                : `Storage healthy: ${formatBytes(res.effectiveUsedBytes)} / ${formatBytes(res.limitBytes)} (${res.usedPct}%).`),
          res.isFull ? 'danger' : (res.isNearFull ? 'warn' : 'pass'),
          4500
        );
      }
      renderSupabaseSubtab(container);
    } finally {
      done();
    }
  });

  const supaTestBtn = document.getElementById('btn-supa-test');
  supaTestBtn?.addEventListener('click', async () => {
    const done = setButtonLoading(supaTestBtn, 'Testing…');
    try {
      const c = await saveCfg();
      state.supabaseTestResult = await testSupabaseConnection(c);
      if (c.url && c.anonKey) {
        await refreshSupabaseStorageStatus({ force: true, silent: true });
      }
      renderSupabaseSubtab(container);
    } finally {
      done();
    }
  });

  const supaPushMetaBtn = document.getElementById('btn-supa-push');
  const supaPushRawBtn = document.getElementById('btn-supa-push-raw');
  const doPush = async (uploadOriginals, btn = null) => {
    const c = await saveCfg();
    const rawMap = uploadOriginals
      ? await db.getRawFilesMap(state.images.map((i) => i.id))
      : new Map();
    let preQuota = null;

    if (uploadOriginals) {
      const batchUploadImgs = state.images.filter(
        (i) => i && !isImageSuperseded(i) && !i.isTestFixture && rawMap.has(i.id) && !i.storagePath
      );
      const batchIncomingBytes = batchUploadImgs.reduce((sum, im) => sum + (Number(im.byteLength) || 0), 0);
      const excludeIds = new Set(batchUploadImgs.map((im) => im.id));
      preQuota = getEffectiveStorageQuota({ incomingBytes: batchIncomingBytes, excludePendingIds: excludeIds });
      if (preQuota.uploadBlocked) {
        updateStorageQuotaBanner();
        showToast(preQuota.reason || 'Supabase storage is full — uploading more images has been stopped.', 'danger', 5500);
        renderSupabaseSubtab(container);
        return;
      }
    }

    const done = setButtonLoading(btn, uploadOriginals ? 'Pushing Originals…' : 'Pushing Metadata…');
    startGlobalLoading({
      kind: 'upload',
      title: uploadOriginals ? 'Pushing Workspace & Originals' : 'Pushing Workspace Metadata',
      current: 0,
      total: Math.max(1, state.images.length),
      detail: 'Preparing sync…'
    });
    try {
      const res = await pushWorkspaceToSupabase({
        ...c,
        campaign: state.meta?.campaign,
        governance: state.meta?.governance,
        meta: state.meta,
        devices: state.devices,
        allocations: state.allocations,
        sets: state.sets,
        images: state.images,
        consents: state.consents,
        deliveryRevisions: state.deliveryRevisions,
        conflicts: state.conflicts,
        sessionHistory: state.meta?.sessionHistory || [],
        rawBuffersByImageId: rawMap,
        thumbnailsByImageId: state.thumbnails,
        uploadOriginals,
        uploadThumbnails: uploadOriginals,
        uploadConsents: uploadOriginals,
        storageStatus: preQuota,
        onProgress: ({ phase, current, total, phaseCurrent, phaseTotal, label }) => {
          const msg = phase === 'originals'
            ? `Uploading original ${phaseCurrent}/${phaseTotal}: ${label}`
            : (phase === 'thumbnails'
              ? `Uploading preview ${phaseCurrent}/${phaseTotal}`
              : (phase === 'consents'
                ? `Uploading consent ${phaseCurrent}/${phaseTotal}: ${label}`
                : (label || 'Syncing workspace metadata…')));
          updateGlobalLoading({
            current,
            total,
            detail: msg
          });
        }
      });
      if (uploadOriginals) {
        await refreshSupabaseStorageStatus({ force: true, silent: true });
      }
      showToast(`Synced ${res.pushedSets} Sets & ${res.pushedImages} images to Supabase (${res.storageUploaded} binaries uploaded).`, 'pass', 4500);
      renderSupabaseSubtab(container);
    } catch (err) {
      if (err?.code === 'SUPABASE_STORAGE_FULL' || err?.storageFull) {
        markSupabaseStorageFull(err.message);
        renderSupabaseSubtab(container);
      }
      showToast(err.message, 'danger', 5500);
    } finally {
      finishGlobalLoading();
      done();
    }
  };

  supaPushMetaBtn?.addEventListener('click', () => doPush(false, supaPushMetaBtn));
  supaPushRawBtn?.addEventListener('click', () => doPush(true, supaPushRawBtn));

  const supaPullBtn = document.getElementById('btn-supa-pull');
  supaPullBtn?.addEventListener('click', async () => {
    const c = await saveCfg();
    const done = setButtonLoading(supaPullBtn, 'Pulling…');
    startGlobalLoading({
      kind: 'sync',
      title: 'Pulling from Supabase',
      current: 0,
      total: 0,
      detail: 'Downloading latest sets & QA decisions…'
    });
    try {
      const pulled = await pullWorkspaceFromSupabase(c);
      await db.applySupabasePull(pulled);
      await refreshData();
      await refreshSupabaseStorageStatus({ force: true, silent: true });
      showToast(`Pulled ${pulled.sets.length} Sets & ${pulled.images.length} photo(s) from Supabase.`, 'pass');
      renderSupabaseSubtab(container);
      hydrateMissingRemoteThumbnails(state.images);
    } catch (err) {
      showToast(err.message, 'danger', 5000);
    } finally {
      finishGlobalLoading();
      done();
    }
  });
}

/* ============================================================================
 * MODALS: PHOTO GUIDE, EDIT SET, CONSENT, SETTINGS
 * ========================================================================== */
function openShootingGuideModal(opts = {}) {
  let activeType = opts.selectedImageType || 'Sharp';
  const renderGuide = () => {
    openModal(buildShootingGuideHtml({
      bucketCode: opts.bucketCode || state.newSetDraft.collectionBucket,
      lightingCode: opts.lightingCode || state.newSetDraft.lightingCategory,
      selectedImageType: activeType,
      setFolderName: opts.setFolderName || ''
    }));
    document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
    modalPanel.querySelectorAll('[data-guide-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeType = btn.dataset.guideType;
        renderGuide();
      });
    });
  };
  renderGuide();
}

function openEditSetModal(set, { allowDelete = false } = {}) {
  openModal(`
    <div class="section-header">
      <h2 class="section-title">Edit Set ${esc(set.setId)}</h2>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>
    <form id="form-edit-set" class="stack-md">
      <div>
        <label class="field-label" for="edit-set-bucket">Monthly Collection Bucket</label>
        <select id="edit-set-bucket" class="select">
          ${COLLECTION_BUCKETS.map((b) => `<option value="${b.code}" ${set.collectionBucket === b.code ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="field-label" for="edit-set-subject">Client Subject Folder Code (Never Architecture)</label>
        <select id="edit-set-subject" class="select">
          <option value="">-- Hold / Unresolved Client Subject --</option>
          ${SUBJECT_CATEGORIES.map((s) => `<option value="${s.code}" ${set.subjectCategory === s.code ? 'selected' : ''}>${s.code} — ${esc(s.desc)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="field-label" for="edit-set-lighting">Folder Lighting Category</label>
        <select id="edit-set-lighting" class="select">
          ${LIGHTING_CATEGORIES.map((l) => `<option value="${l.code}" ${set.lightingCategory === l.code ? 'selected' : ''}>${l.code} — ${esc(l.desc)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="field-label" for="edit-set-device">Folder Device ID</label>
        <select id="edit-set-device" class="select">
          ${state.devices.map((d) => `<option value="${esc(d.deviceId)}" ${set.deviceId === d.deviceId ? 'selected' : ''}>${esc(d.deviceId)} — ${esc(d.manufacturer)} ${esc(d.model)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label class="field-label" for="edit-set-notes">Notes</label>
        <input id="edit-set-notes" class="input" type="text" value="${esc(set.notes || '')}">
      </div>
      <div class="${allowDelete ? 'row-between' : 'row-gap'}" style="${allowDelete ? '' : 'justify-content: flex-end;'}">
        ${allowDelete ? '<button id="btn-modal-delete-set" class="btn btn-danger" type="button">Delete Set</button>' : ''}
        <div class="row-gap">
          <button id="btn-cancel-edit-set" class="btn btn-secondary" type="button">Cancel</button>
          <button id="btn-save-edit-set" class="btn btn-primary" type="submit">Save Set</button>
        </div>
      </div>
    </form>
  `);

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-cancel-edit-set')?.addEventListener('click', closeModal);

  const modalDeleteBtn = document.getElementById('btn-modal-delete-set');
  modalDeleteBtn?.addEventListener('click', async () => {
    if (!confirm(`Delete ${set.setId}? ${set.setId} will remain permanently retired and never reused.`)) return;
    const done = setButtonLoading(modalDeleteBtn, 'Deleting…');
    try {
      await db.deleteSet(set.setId);
      if (state.meta?.activeSession?.setIds?.includes(set.setId)) {
        const nextSession = {
          ...state.meta.activeSession,
          setIds: state.meta.activeSession.setIds.filter((id) => id !== set.setId)
        };
        await db.setMetaKey('activeSession', nextSession);
      }
      await refreshData();
      state.activeSetId = null;
      closeModal();
      showToast(`Deleted & retired ${set.setId}.`, 'warn');
      render();
    } catch (err) {
      done();
      showToast(err.message, 'danger');
    }
  });

  document.getElementById('form-edit-set')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById('btn-save-edit-set');
    const done = setButtonLoading(saveBtn, 'Saving…');
    try {
      const updated = {
        ...set,
        collectionBucket: document.getElementById('edit-set-bucket').value,
        subjectCategory: document.getElementById('edit-set-subject').value,
        lightingCategory: document.getElementById('edit-set-lighting').value,
        deviceId: document.getElementById('edit-set-device').value,
        notes: document.getElementById('edit-set-notes').value.trim(),
        needsLegacyReview: false
      };
      await db.updateSet(updated);
      await refreshData();
      closeModal();
      showToast(`Updated ${computeSetFolderName(updated)}.`, 'pass');
      renderSetWorkspace(set.setId);
    } catch (err) {
      done();
      showToast(err.message, 'danger');
    }
  });
}

function openConsentModal(set) {
  const folderName = computeSetFolderName(set);
  const existingConsents = state.consents.filter(
    (c) => c.setId === set.setId || (Array.isArray(c.setIds) && c.setIds.includes(set.setId))
  );
  const suggestedPid = set.subjectCategory === 'Animal'
    ? `PET-${String(state.consents.length + 1).padStart(3, '0')}`
    : `P-${String(state.consents.length + 1).padStart(3, '0')}`;

  openModal(`
    <div class="section-header">
      <div>
        <h2 class="section-title">Anonymous Consent Capture — ${esc(set.setId)}</h2>
        <p class="section-subtitle">Keep full names &amp; signatures strictly inside Consent/ PNGs — never in filenames, dashboards, or Images sheet.</p>
      </div>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    ${existingConsents.length > 0 ? `
      <div class="stack-sm" style="margin-bottom: 14px;">
        <div class="field-label">Linked Consent Records (${existingConsents.length})</div>
        ${existingConsents.map((c) => `
          <div class="row-between" style="padding: 9px 12px; border: 1px solid #BBF7D0; background: #F6FEF9; border-radius: 10px;">
            <div>
              <div style="font-weight: 700; font-size: 0.85rem;"><span class="mono">${esc(c.participantId || 'Participant')}</span> • ${esc(c.consentCategory || 'Person')} (${esc(c.signerRole)})</div>
              <div style="font-size: 0.74rem; color: var(--ink-muted);">Scope: ${esc(c.scopeType || 'Single Set')} • Signed ${esc(formatShortDate(c.signedAt))}</div>
            </div>
            <div class="row-gap">
              <button class="btn btn-secondary btn-sm" type="button" data-download-consent="${esc(c.id)}">Download PNG</button>
              <button class="btn btn-danger btn-sm" type="button" data-delete-consent="${esc(c.id)}">Remove</button>
            </div>
          </div>
        `).join('')}
      </div>
    ` : ''}

    <form id="form-consent" class="stack-md">
      <div class="controls-grid" style="margin-top: 0;">
        <div>
          <label class="field-label" for="consent-pid">Minimal Anonymous ID (e.g., P-001 / PET-001)</label>
          <input id="consent-pid" class="input input-sm mono" type="text" required value="${esc(suggestedPid)}">
        </div>
        <div>
          <label class="field-label" for="consent-cat">Consent Category</label>
          <select id="consent-cat" class="select select-sm">
            <option value="Person" ${set.subjectCategory !== 'Animal' ? 'selected' : ''}>Person (Likeness)</option>
            <option value="Pet" ${set.subjectCategory === 'Animal' ? 'selected' : ''}>Pet (Owner Permission)</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="consent-role">Capacity / Role</label>
          <select id="consent-role" class="select select-sm">
            <option value="Subject (Self)">Subject (Self)</option>
            <option value="Pet Owner" ${set.subjectCategory === 'Animal' ? 'selected' : ''}>Pet Owner</option>
            <option value="Parent / Legal Guardian">Parent / Legal Guardian</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="consent-scope">Coverage Scope</label>
          <select id="consent-scope" class="select select-sm">
            <option value="Single Set">This Set (${esc(set.setId)})</option>
            <option value="Multi-Image Batch">Multi-Image / Multiple Sets</option>
          </select>
        </div>
      </div>

      <div class="stack-sm">
        <span class="field-label">Required Acknowledgments</span>
        ${CONSENT_CLAUSES.map((clause) => `
          <label style="display:flex; align-items:flex-start; gap:9px; padding:9px 11px; border:1px solid var(--border); border-radius:10px; background:var(--surface-subtle); cursor:pointer;">
            <input type="checkbox" class="consent-clause-chk" value="${clause.id}" checked style="margin-top: 3px; width: 18px; height: 18px; flex-shrink:0;">
            <span>
              <strong style="display:block; font-size:0.82rem;">${esc(clause.label)}</strong>
              <span style="font-size:0.76rem; color:var(--ink-secondary);">${esc(clause.text)}</span>
            </span>
          </label>
        `).join('')}
      </div>

      <div>
        <div class="row-between" style="margin-bottom: 6px;">
          <span class="field-label" style="margin:0;">Touch / Mouse Signature (Isolated to Consent/ PNG Only)</span>
          <button id="btn-clear-sig" class="btn btn-ghost btn-sm" type="button">Clear Signature</button>
        </div>
        <div class="sig-wrap">
          <canvas id="consent-sig-canvas" class="sig-canvas"></canvas>
        </div>
      </div>

      <div class="row-gap" style="justify-content: flex-end;">
        <button id="btn-cancel-consent" class="btn btn-secondary" type="button">Cancel</button>
        <button id="btn-save-consent" class="btn btn-pass" type="submit">Save Signed Consent Record</button>
      </div>
    </form>
  `);

  const canvasEl = document.getElementById('consent-sig-canvas');
  state.activeSigPad = new SignaturePadController(canvasEl);

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-cancel-consent')?.addEventListener('click', closeModal);
  document.getElementById('btn-clear-sig')?.addEventListener('click', () => state.activeSigPad?.clear());

  modalPanel.querySelectorAll('[data-download-consent]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rec = state.consents.find((c) => c.id === btn.dataset.downloadConsent);
      if (!rec) return;
      const done = setButtonLoading(btn, 'Downloading…');
      try {
        let buf = rec.pngBuffer;
        if (!buf && rec.pngStoragePath) {
          const cfg = state.meta?.supabaseConfig || {};
          buf = await downloadConsentPngFromSupabaseStorage({
            url: cfg.url,
            anonKey: cfg.anonKey,
            objectPath: rec.pngStoragePath
          });
          if (buf) {
            await db.saveConsent({ ...rec, pngBuffer: buf });
            await refreshData();
          }
        }
        if (buf) triggerDownload(buf, `${set.setId}_${rec.participantId || 'Consent'}.png`, 'image/png');
        else showToast('Consent PNG is not available locally or in Supabase Storage yet.', 'warn');
      } finally {
        done();
      }
    });
  });

  modalPanel.querySelectorAll('[data-delete-consent]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const done = setButtonLoading(btn, 'Removing…');
      try {
        await db.deleteConsent(btn.dataset.deleteConsent);
        await refreshData();
        closeModal();
        openConsentModal(set);
        renderSetWorkspace(set.setId);
      } catch (err) {
        done();
        showToast(err.message, 'danger');
      }
    });
  });

  document.getElementById('form-consent')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const clauseChecks = Array.from(modalPanel.querySelectorAll('.consent-clause-chk'));
    if (!clauseChecks.every((c) => c.checked)) {
      showToast('All consent acknowledgments must be checked.', 'danger');
      return;
    }
    if (!state.activeSigPad || state.activeSigPad.isEmpty()) {
      showToast('Please sign before saving.', 'danger');
      return;
    }

    const saveConsentBtn = document.getElementById('btn-save-consent');
    const done = setButtonLoading(saveConsentBtn, 'Saving…');
    try {
      const clauses = Object.fromEntries(clauseChecks.map((c) => [c.value, c.checked]));
      const participantId = document.getElementById('consent-pid').value.trim() || suggestedPid;
      const consentCategory = document.getElementById('consent-cat').value;
      const signerRole = document.getElementById('consent-role').value;
      const scopeType = document.getElementById('consent-scope').value;
      const signedAt = new Date().toISOString();

      const pngBuffer = await renderConsentRecordPng({
        setId: set.setId,
        setIds: [set.setId],
        folderName,
        participantId,
        consentCategory,
        scopeType,
        coveredSubjectsCount: 1,
        signerRole,
        subjectCategory: set.subjectCategory || 'Unspecified',
        clauses,
        signedAtIso: signedAt,
        signatureCanvas: canvasEl
      });

      await db.saveConsent({
        id: generateUid('con'),
        setId: set.setId,
        setIds: [set.setId],
        imageIds: [],
        folderName,
        participantId,
        consentCategory,
        scopeType,
        coveredSubjectsCount: 1,
        signerRole,
        subjectCategory: set.subjectCategory,
        clauses,
        signedAt,
        pngBuffer
      });

      await refreshData();
      closeModal();
      showToast(`Anonymous consent ${participantId} saved for ${set.setId}.`, 'pass');
      renderSetWorkspace(set.setId);
    } catch (err) {
      done();
      showToast(err.message, 'danger');
    }
  });
}

async function openSettingsModal() {
  const isAdmin = getRole() === 'admin';
  const est = await db.getStorageEstimate();
  const usedSetIds = state.meta?.usedSetIds || [];
  const retiredSetIds = state.meta?.retiredSetIds || [];
  const nextNum = Number(state.meta?.nextSetNumber) || 1;
  const nextAlloc = allocateNextSetId(nextNum, [...usedSetIds, ...retiredSetIds]);
  const defaultDev = state.meta?.defaultDeviceId || state.newSetDraft.deviceId || state.devices[0]?.deviceId || 'D01';

  if (!isAdmin) {
    openModal(`
      <div class="section-header">
        <h2 class="section-title">Profile &amp; Capture Preferences</h2>
        <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
      </div>

      <div class="stack-md">
        <form id="form-collector-profile" class="stack-md" style="padding:12px; border:1px solid var(--border); border-radius:11px;">
          <div class="controls-grid" style="margin-top:0;">
            <div>
              <label class="field-label" for="inp-collector-id">Active Collector ID</label>
              <input id="inp-collector-id" class="input input-sm mono" type="text" required value="${esc(state.meta?.activeCollectorId || 'Collector-1')}">
            </div>
            <div>
              <label class="field-label" for="inp-default-device">Default Smartphone</label>
              <select id="inp-default-device" class="select select-sm">
                ${state.devices.map((d) => `<option value="${esc(d.deviceId)}" ${defaultDev === d.deviceId ? 'selected' : ''}>${esc(d.deviceId)} — ${esc(d.manufacturer)} ${esc(d.model)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="row-gap" style="justify-content:flex-end;">
            <button id="btn-save-collector-profile" class="btn btn-primary btn-sm" type="submit">Save Profile</button>
          </div>
        </form>

        <div style="padding: 12px; border-radius: 11px; background: var(--accent-soft); border: 1px solid #BFDBFE;">
          <div style="font-weight: 700; font-size: 0.88rem; color: #1E3A8A;">iOS Camera &amp; Import Pre-Flight Reminder</div>
          <p style="margin: 6px 0 10px; font-size: 0.8rem; color: #1E40AF;">
            1. iPhone Settings → Camera → Formats → <strong>Most Compatible</strong> (native .JPG).<br>
            2. In iOS Photo Library picker, tap <strong>Options → Format: Current / All Photos Data</strong> (or import via <strong>Files</strong>).
          </p>
          <button id="btn-reshow-banner" class="btn btn-secondary btn-sm" type="button">Show Pre-Flight Banner on Main Screen</button>
        </div>

        <div style="padding: 12px; border: 1px solid var(--border); border-radius: 11px; font-size: 0.82rem;">
          <strong>Local Vault Storage:</strong>
          ${est && est.usage !== undefined
            ? `${formatBytes(est.usage)} used${est.quota ? ` of ${formatBytes(est.quota)} available` : ''}`
            : `${state.images.length} stored photo(s) locally`}
        </div>
      </div>
    `);

    document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-reshow-banner')?.addEventListener('click', async () => {
      await db.setMetaKey('preflightDismissed', false);
      await refreshData();
      updatePreflightBanner();
      closeModal();
      showToast('iOS Pre-Flight banner restored.', 'info');
    });

    document.getElementById('form-collector-profile')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('btn-save-collector-profile');
      const done = setButtonLoading(saveBtn, 'Saving…');
      try {
        const collectorId = document.getElementById('inp-collector-id').value.trim() || 'Collector-1';
        const deviceId = document.getElementById('inp-default-device').value;
        await db.setMetaKey('activeCollectorId', collectorId);
        await db.setMetaKey('defaultDeviceId', deviceId);
        state.newSetDraft.deviceId = deviceId;
        await refreshData();
        closeModal();
        showToast(`Saved Collector profile (${collectorId} • ${deviceId}).`, 'pass');
        render();
      } catch (err) {
        done();
        showToast(err.message, 'danger');
      }
    });
    return;
  }

  openModal(`
    <div class="section-header">
      <h2 class="section-title">Admin Settings, Reviewer ID &amp; Automation</h2>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    <div class="stack-md">
      <div style="padding: 12px; border-radius: 11px; background: var(--accent-soft); border: 1px solid #BFDBFE;">
        <div style="font-weight: 700; font-size: 0.88rem; color: #1E3A8A;">iOS Camera &amp; Import Pre-Flight Reminder</div>
        <p style="margin: 6px 0 10px; font-size: 0.8rem; color: #1E40AF;">
          1. iPhone Settings → Camera → Formats → <strong>Most Compatible</strong> (native .JPG).<br>
          2. In iOS Photo Library picker, tap <strong>Options → Format: Current / All Photos Data</strong> (or import via <strong>Files</strong>).
        </p>
        <button id="btn-reshow-banner" class="btn btn-secondary btn-sm" type="button">Show Pre-Flight Banner on Main Screen</button>
      </div>

      <form id="form-identity-cfg" class="controls-grid" style="margin-top:0; padding:12px; border:1px solid var(--border); border-radius:11px; align-items:end;">
        <div>
          <label class="field-label" for="inp-collector-id">Active Collector ID</label>
          <input id="inp-collector-id" class="input input-sm mono" type="text" value="${esc(state.meta?.activeCollectorId || 'Collector-1')}">
        </div>
        <div>
          <label class="field-label" for="inp-reviewer-id">Active QA Reviewer ID</label>
          <input id="inp-reviewer-id" class="input input-sm mono" type="text" value="${esc(state.meta?.activeReviewerId || 'Reviewer-1')}">
        </div>
        <div>
          <button id="btn-save-ids" class="btn btn-secondary btn-sm btn-block" type="submit">Save IDs</button>
        </div>
      </form>

      <form id="form-set-counter" class="stack-sm" style="padding: 12px; border: 1px solid var(--border); border-radius: 11px;">
        <label class="field-label" for="input-next-set-num">Next Global Set Counter Number (4-digit zero-padded)</label>
        <div class="row-gap">
          <input id="input-next-set-num" class="input input-sm mono" type="number" min="1" max="99999" value="${nextNum}" style="max-width: 150px;">
          <span class="mono" style="font-size: 0.85rem;">Next available ID: <strong>${esc(nextAlloc.setId)}</strong></span>
        </div>
        <p style="margin: 4px 0 0; font-size: 0.76rem; color: var(--ink-muted);">
          ${usedSetIds.length} used &amp; ${retiredSetIds.length} retired Set IDs are permanently locked against reuse.
        </p>
        <div>
          <button id="btn-update-counter" class="btn btn-primary btn-sm" type="submit">Update Counter</button>
        </div>
      </form>

      <div style="padding: 12px; border: 1px solid var(--border); border-radius: 11px; background: #F5F7FF;">
        <div class="row-between">
          <strong style="font-size: 0.88rem; color: #1E1B4B;">Gemini Vision AI Auto-Check &amp; Batch Curation</strong>
          <span class="badge ${state.geminiServerEnabled ? 'badge-pass' : 'badge-warn'}">
            ${state.geminiServerEnabled ? `Server Ready (${esc(state.geminiModel)})` : 'Needs GEMINI_API_KEY in Vercel'}
          </span>
        </div>
        <p style="margin: 6px 0 8px; font-size: 0.78rem; color: #312E81;">
          Sends a throwaway resized preview to <span class="mono">/api/gemini-analyze</span> to suggest T/F, ImageType, Bokeh, Bucket, Subject, subject-fit &amp; quality scores without altering raw <span class="mono">.JPG</span> bytes.
        </p>
        <div class="stack-sm">
          <label style="display:flex; align-items:center; gap:8px; font-size:0.81rem; font-weight:600; cursor:pointer; color:#1E1B4B;">
            <input id="chk-ai-auto-import" type="checkbox" ${state.meta?.aiConfig?.autoCheckOnImport ? 'checked' : ''}>
            Auto-check newly imported .JPGs with Gemini Vision when online
          </label>
          <label style="display:flex; align-items:center; gap:8px; font-size:0.81rem; font-weight:600; cursor:pointer; color:#1E1B4B;">
            <input id="chk-ai-auto-curate" type="checkbox" ${state.meta?.aiConfig?.autoCurateAfterImport ? 'checked' : ''}>
            Auto-curate batch after import (auto-select sharp ref, rank best photos &amp; auto-name)
          </label>
          <label style="display:flex; align-items:center; gap:8px; font-size:0.81rem; font-weight:600; cursor:pointer; color:#991B1B;">
            <input id="chk-ai-auto-delete" type="checkbox" ${state.meta?.aiConfig?.autoDeleteHighConfOffSubject ? 'checked' : ''}>
            Auto-delete high-confidence (≥85%) off-subject photos immediately without confirmation
          </label>
          <div class="row-gap" style="margin-top:4px;">
            <label class="field-label" for="input-ai-target-best" style="margin:0; color:#1E1B4B;">Target best photos per batch (5–16):</label>
            <input id="input-ai-target-best" class="input input-sm mono" type="number" min="5" max="16" value="${Number(state.meta?.aiConfig?.targetBestPerSet) || 8}" style="max-width:86px;">
          </div>
        </div>
      </div>

      <div style="padding: 12px; border: 1px solid var(--border); border-radius: 11px; font-size: 0.82rem;">
        <strong>Local IndexedDB Storage:</strong>
        ${est && est.usage !== undefined
          ? `${formatBytes(est.usage)} used${est.quota ? ` of ${formatBytes(est.quota)} available` : ''}`
          : `${state.images.length} stored photo(s) locally`}
      </div>
    </div>
  `);

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);

  const saveAiConfigPatch = async (patch, toastMsg) => {
    const nextAiCfg = {
      ...(state.meta?.aiConfig || {}),
      ...patch,
      model: state.geminiModel || 'gemini-3.5-flash-lite'
    };
    await db.setMetaKey('aiConfig', nextAiCfg);
    await refreshData();
    if (toastMsg) showToast(toastMsg, 'pass');
  };

  document.getElementById('chk-ai-auto-import')?.addEventListener('change', (e) => {
    saveAiConfigPatch(
      { autoCheckOnImport: Boolean(e.target.checked) },
      `Gemini auto-check on import ${e.target.checked ? 'enabled' : 'disabled'}.`
    );
  });

  document.getElementById('chk-ai-auto-curate')?.addEventListener('change', (e) => {
    saveAiConfigPatch(
      { autoCurateAfterImport: Boolean(e.target.checked) },
      `Auto-curate after import ${e.target.checked ? 'enabled' : 'disabled'}.`
    );
  });

  document.getElementById('chk-ai-auto-delete')?.addEventListener('change', (e) => {
    saveAiConfigPatch(
      { autoDeleteHighConfOffSubject: Boolean(e.target.checked) },
      `High-confidence auto-delete ${e.target.checked ? 'enabled' : 'disabled'}.`
    );
  });

  document.getElementById('input-ai-target-best')?.addEventListener('change', (e) => {
    const clamped = Math.max(5, Math.min(16, Math.round(Number(e.target.value) || 8)));
    e.target.value = String(clamped);
    saveAiConfigPatch(
      { targetBestPerSet: clamped },
      `Target best photos per batch set to ${clamped}.`
    );
  });

  document.getElementById('btn-reshow-banner')?.addEventListener('click', async () => {
    await db.setMetaKey('preflightDismissed', false);
    await refreshData();
    updatePreflightBanner();
    closeModal();
    showToast('iOS Pre-Flight banner restored.', 'info');
  });

  document.getElementById('form-identity-cfg')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-save-ids');
    const done = setButtonLoading(btn, 'Saving…');
    try {
      await db.setMetaKey('activeCollectorId', document.getElementById('inp-collector-id').value.trim() || 'Collector-1');
      await db.setMetaKey('activeReviewerId', document.getElementById('inp-reviewer-id').value.trim() || 'Reviewer-1');
      await refreshData();
      showToast('Collector & Reviewer IDs saved.', 'pass');
    } finally {
      done();
    }
  });

  document.getElementById('form-set-counter')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-update-counter');
    const done = setButtonLoading(btn, 'Updating…');
    try {
      const rawNum = Math.max(1, Math.floor(Number(document.getElementById('input-next-set-num').value) || 1));
      const checkAlloc = allocateNextSetId(rawNum, [...usedSetIds, ...retiredSetIds]);
      await db.setMetaKey('nextSetNumber', checkAlloc.assignedNumber);
      await refreshData();
      closeModal();
      showToast(`Next Set ID will be ${checkAlloc.setId}.`, 'pass');
      render();
    } finally {
      done();
    }
  });
}

/* ============================================================================
 * START / END COLLECTION SESSION MODALS
 * ========================================================================== */
function openStartSessionModal(opts = {}) {
  if (state.meta?.activeSession) {
    openEndSessionModal();
    return;
  }

  const presetBucket = (opts && typeof opts === 'object' && typeof opts.bucketCode === 'string' && BUCKET_MAP[opts.bucketCode])
    ? opts.bucketCode
    : null;
  let draftBucket = presetBucket || state.newSetDraft.collectionBucket || 'FoodDaily';
  let draftSubject = BUCKET_MAP[draftBucket]?.defaultClientSubject || state.newSetDraft.subjectCategory || 'DailyObject';
  let draftLighting = state.newSetDraft.lightingCategory || 'Daylight';
  const ident = getSignedInIdentity();
  let draftDevice = state.newSetDraft.deviceId || state.devices[0]?.deviceId || 'D01';
  let draftCollector = ident.name || state.meta?.activeCollectorId || 'Collector-1';

  const metrics = computeQuotaMetrics({
    sets: state.sets,
    images: state.images,
    devices: state.devices,
    allocations: state.allocations,
    deliveryRevisions: state.deliveryRevisions,
    campaign: state.meta?.campaign || {},
    approvalBasis: state.meta?.approvalBasis || 'all_eligible'
  });

  const renderSessionForm = () => {
    const bucketObj = BUCKET_MAP[draftBucket] || COLLECTION_BUCKETS[0];
    const subjectChoices = bucketObj.code === 'Architecture'
      ? ARCHITECTURE_SUBJECT_PROMPTS.map((a) => ({ code: a.code, label: `${a.code} — ${a.title}` }))
      : SUBJECT_CATEGORIES.filter((s) => bucketObj.allowedSubjects.includes(s.code)).map((s) => ({ code: s.code, label: `${s.code} — ${s.desc}` }));

    openModal(`
      <div class="section-header">
        <div class="row-gap">
          <aces-logo size="46" animate="none" wordmark="hide" label="ACES Intelligence"></aces-logo>
          <div>
            <h2 class="section-title">Start Collection Session</h2>
            <p class="section-subtitle">Configure your collector phone, bucket &amp; pre-flight checks before shooting</p>
          </div>
        </div>
        <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
      </div>

      <form id="form-start-session" class="stack-md">
        <div class="controls-grid" style="margin-top:0;">
          <div>
            <label class="field-label" for="ss-collector">Collector ID</label>
            <input id="ss-collector" class="input input-sm mono" type="text" required value="${esc(draftCollector)}">
          </div>
          <div>
            <label class="field-label" for="ss-device">Registered Smartphone</label>
            <select id="ss-device" class="select select-sm">
              ${state.devices.map((d) => `<option value="${esc(d.deviceId)}" ${d.deviceId === draftDevice ? 'selected' : ''}>${esc(d.deviceId)} — ${esc(d.manufacturer)} ${esc(d.model)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div class="controls-grid" style="margin-top:0;">
          <div>
            <label class="field-label" for="ss-bucket">Monthly Collection Bucket</label>
            <select id="ss-bucket" class="select select-sm">
              ${metrics.bucketRows.map((b) => `<option value="${b.code}" ${b.code === draftBucket ? 'selected' : ''}>${esc(b.label)} (${b.remaining.toLocaleString()} left)</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="ss-subject">Client Folder Subject</label>
            <select id="ss-subject" class="select select-sm">
              ${bucketObj.code === 'Architecture' ? '<option value="">-- Hold for Clarification --</option>' : ''}
              ${subjectChoices.map((s) => `<option value="${s.code}" ${s.code === draftSubject ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="field-label" for="ss-lighting">Target Lighting</label>
            <select id="ss-lighting" class="select select-sm">
              ${LIGHTING_CATEGORIES.map((l) => `<option value="${l.code}" ${l.code === draftLighting ? 'selected' : ''}>${l.code} — ${esc(l.desc)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="padding:11px 12px; border-radius:11px; background:var(--accent-soft); border:1px solid #BFDBFE; font-size:0.8rem; color:#1E3A8A;">
          <strong>Pre-Capture Reminders:</strong> Native Camera app only (iPhone: <em>Most Compatible</em> .JPG) • Pick from Photos via <em>Options → Format: Current / All Photos Data</em> (or <em>Files</em>) • Capture anonymous consent if people or pets appear.
        </div>

        <label style="display:flex; align-items:center; gap:8px; font-size:0.84rem; font-weight:600; cursor:pointer;">
          <input id="ss-create-first" type="checkbox" checked>
          Create first Set immediately &amp; open Pre-Capture Photo Guide
        </label>

        <div class="row-gap" style="justify-content: flex-end;">
          <button id="btn-cancel-ss" class="btn btn-secondary" type="button">Cancel</button>
          <button id="btn-submit-start-session" class="btn btn-primary" type="submit">▶ Begin Session</button>
        </div>
      </form>
    `);

    document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
    document.getElementById('btn-cancel-ss')?.addEventListener('click', closeModal);

    document.getElementById('ss-collector')?.addEventListener('input', (e) => { draftCollector = e.target.value; });
    document.getElementById('ss-device')?.addEventListener('change', (e) => { draftDevice = e.target.value; });
    document.getElementById('ss-lighting')?.addEventListener('change', (e) => { draftLighting = e.target.value; });
    document.getElementById('ss-subject')?.addEventListener('change', (e) => { draftSubject = e.target.value; });
    document.getElementById('ss-bucket')?.addEventListener('change', (e) => {
      draftBucket = e.target.value;
      const b = BUCKET_MAP[draftBucket];
      draftSubject = b ? b.defaultClientSubject : '';
      renderSessionForm();
    });

    document.getElementById('form-start-session')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = document.getElementById('btn-submit-start-session');
      const done = setButtonLoading(submitBtn, 'Starting…');
      try {
        const createFirst = Boolean(document.getElementById('ss-create-first')?.checked);
        const collectorId = (document.getElementById('ss-collector').value || '').trim() || ident.name || 'Collector-1';
        const deviceId = document.getElementById('ss-device').value;
        const devLabel = getDeviceDisplayLabel(deviceId);
        const clientLabel = getCaptureClientLabel();
        const collectionBucket = document.getElementById('ss-bucket').value;
        const subjectCategory = document.getElementById('ss-subject').value;
        const lightingCategory = document.getElementById('ss-lighting').value;

        state.newSetDraft = {
          collectionBucket,
          subjectCategory,
          lightingCategory,
          deviceId,
          notes: ''
        };

        const sessionObj = {
          id: generateUid('sess'),
          startedAt: new Date().toISOString(),
          collectorId,
          collectorEmail: ident.email,
          deviceId,
          deviceLabel: devLabel,
          clientDevice: clientLabel,
          collectionBucket,
          subjectCategory,
          lightingCategory,
          setIds: []
        };

        await db.setMetaKey('activeCollectorId', collectorId);

        let firstSet = null;
        if (createFirst) {
          firstSet = await db.createSet({
            ...state.newSetDraft,
            createdByEmail: ident.email,
            createdByName: collectorId,
            deviceLabel: devLabel,
            submittedFromClient: clientLabel
          });
          sessionObj.setIds.push(firstSet.setId);
        }

        await db.setMetaKey('activeSession', sessionObj);
        await refreshData();
        closeModal();

        if (firstSet) {
          if (!firstSet.isDraft) state.selectedExportSetIds.add(firstSet.setId);
          state.activeSetId = firstSet.setId;
        }
        const isCollector = getRole() === 'collector';
        state.tab = isCollector ? 'capture' : 'sets';
        render();
        showToast(`Collection session started (${collectorId} • ${deviceId}).`, 'pass');

        if (!isCollector && createFirst) {
          openShootingGuideModal({
            bucketCode: collectionBucket,
            lightingCode: lightingCategory,
            setFolderName: firstSet ? computeSetFolderName(firstSet) : ''
          });
        }
      } catch (err) {
        done();
        showToast(err.message, 'danger');
      }
    });
  };

  renderSessionForm();
}

function openEndSessionModal() {
  const active = state.meta?.activeSession;
  if (!active) {
    openStartSessionModal();
    return;
  }

  const isAdmin = getRole() === 'admin';
  const closeInfo = inspectSessionForClose(active, state.sets, state.images);
  const {
    sessionSets,
    sessionImages,
    emptySetIds,
    canDiscardWithoutSaving,
    hasEmptySetsToTrim
  } = closeInfo;
  const sessionSetIds = new Set(active.setIds || []);
  const sessionConsents = state.consents.filter(
    (c) => sessionSetIds.has(c.setId) || (Array.isArray(c.setIds) && c.setIds.some((sid) => sessionSetIds.has(sid)))
  );
  const exifOk = sessionImages.filter((i) => i.exif?.status === 'OK').length;
  const elapsed = formatSessionElapsed(active.startedAt);
  const supaCfg = state.meta?.supabaseConfig || {};
  const hasSupa = Boolean(supaCfg.url && supaCfg.anonKey);

  openModal(`
    <div class="section-header">
      <div>
        <h2 class="section-title">${canDiscardWithoutSaving ? 'End Empty Session' : (isAdmin ? 'End Collection Session &amp; Submit for QA' : 'Finish Capture Session &amp; Sync')}</h2>
        <p class="section-subtitle">${esc(active.collectorId)} • ${esc(active.deviceId)} • Started ${esc(formatShortDate(active.startedAt))}</p>
      </div>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    <div class="stat-tiles">
      <div class="stat-tile">
        <div class="stat-tile-num session-timer-text">${esc(elapsed)}</div>
        <div class="stat-tile-label">Session Duration</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-num">${sessionSets.length}</div>
        <div class="stat-tile-label">Sets Created</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-num">${sessionImages.length}</div>
        <div class="stat-tile-label">Photos Uploaded</div>
      </div>
      <div class="stat-tile">
        <div class="stat-tile-num">${exifOk}/${sessionImages.length}</div>
        <div class="stat-tile-label">EXIF Verified</div>
      </div>
    </div>

    ${canDiscardWithoutSaving ? `
      <div style="margin-top: 12px; padding: 11px 12px; border-radius: 11px; background: var(--warn-soft); color: #92400E; font-size: 0.81rem;">
        <strong>No images uploaded in this session:</strong>
        ${emptySetIds.length > 0
          ? `Ending without saving will discard ${emptySetIds.length} empty Set (${esc(emptySetIds.join(', '))}) so no blank Set clutters your workspace.`
          : 'You can end this session cleanly right now without saving any Set.'}
      </div>
    ` : `
      <div style="margin-top: 12px; padding: 11px 12px; border-radius: 11px; background: ${hasSupa && navigator.onLine ? 'var(--accent-soft)' : 'var(--warn-soft)'}; color: ${hasSupa && navigator.onLine ? '#1E3A8A' : '#92400E'}; font-size: 0.8rem;">
        <strong>${isAdmin ? 'Automatic QA Review Upload:' : 'Cloud QA Sync:'}</strong>
        Ending this session marks session images as <span class="mono">Awaiting QA</span> and uploads Set metadata, untouched originals, and ${sessionConsents.length} consent form(s)${hasSupa ? (navigator.onLine ? ' to cloud review.' : ' (no active connection right now — will retry automatically once connected).') : ' (cloud sync not configured — check cloud settings).'}
      </div>
      ${hasEmptySetsToTrim ? `
        <label style="display:flex; align-items:center; gap:8px; margin-top:10px; padding:9px 11px; border-radius:10px; background:var(--surface-subtle); border:1px solid var(--border); font-size:0.8rem; font-weight:600;">
          <input id="chk-discard-empty-sets" type="checkbox" checked>
          <span>Discard ${emptySetIds.length} empty Set(s) with 0 uploaded photos (${esc(emptySetIds.join(', '))})</span>
        </label>
      ` : ''}
    `}

    <div class="stack-sm" style="margin-top: 14px;">
      ${isAdmin ? `
        <div class="row-gap">
          <button id="btn-end-open-supa" class="btn btn-secondary btn-sm" type="button">Cloud Sync</button>
          <button id="btn-end-open-export" class="btn btn-secondary btn-sm" type="button">Export &amp; Delivery</button>
        </div>
      ` : ''}
      <div class="row-gap" style="justify-content: flex-end; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border);">
        <button id="btn-keep-session" class="btn btn-secondary" type="button">Keep Running</button>
        ${canDiscardWithoutSaving ? `
          <button id="btn-discard-empty-session" class="btn btn-danger" type="button">End Session (No Set Saved)</button>
        ` : `
          <button id="btn-finish-upload-session" class="btn btn-primary" type="button">${isAdmin ? 'Finish &amp; Upload for QA Review' : 'Finish Session &amp; Sync'}</button>
        `}
      </div>
    </div>
  `);

  document.getElementById('btn-close-modal')?.addEventListener('click', closeModal);
  document.getElementById('btn-keep-session')?.addEventListener('click', closeModal);
  if (isAdmin) {
    document.getElementById('btn-end-open-supa')?.addEventListener('click', () => {
      closeModal();
      state.exportSubTab = 'supabase';
      setActiveTab('devices-export');
    });
    document.getElementById('btn-end-open-export')?.addEventListener('click', () => {
      closeModal();
      state.exportSubTab = 'delivery';
      setActiveTab('devices-export');
    });
  }

  const discardEmptyBtn = document.getElementById('btn-discard-empty-session');
  discardEmptyBtn?.addEventListener('click', async () => {
    const done = setButtonLoading(discardEmptyBtn, 'Ending…');
    try {
      if (emptySetIds.length > 0) {
        await db.discardEmptySessionSets(emptySetIds);
        for (const sid of emptySetIds) {
          state.selectedExportSetIds.delete(sid);
          state.selectedQaSetIds.delete(sid);
          if (state.activeSetId === sid) state.activeSetId = null;
        }
      }
      await db.setMetaKey('activeSession', null);
      await refreshData();
      closeModal();
      showToast('Session ended — no empty Set was saved.', 'info', 3500);
      setActiveTab(isAdmin ? 'dashboard' : 'capture');
    } catch (err) {
      done();
      showToast(err.message, 'danger');
    }
  });

  const archiveSessionLocally = async (initialUploadStatus = 'Syncing') => {
    const trimEmpty = !canDiscardWithoutSaving && hasEmptySetsToTrim && Boolean(document.getElementById('chk-discard-empty-sets')?.checked);
    let keptSetIds = [...(active.setIds || [])];
    if (trimEmpty && emptySetIds.length > 0) {
      await db.discardEmptySessionSets(emptySetIds);
      const discardedSet = new Set(emptySetIds);
      keptSetIds = keptSetIds.filter((sid) => !discardedSet.has(sid));
      for (const sid of emptySetIds) {
        state.selectedExportSetIds.delete(sid);
        state.selectedQaSetIds.delete(sid);
        if (state.activeSetId === sid) state.activeSetId = null;
      }
    }

    const endedAt = new Date().toISOString();
    const record = {
      ...active,
      setIds: keptSetIds,
      endedAt,
      setCount: keptSetIds.length,
      imageCount: sessionImages.length,
      exifOkCount: exifOk,
      uploadedForQa: false,
      uploadedForQaAt: null,
      uploadStatus: initialUploadStatus
    };
    const history = Array.isArray(state.meta?.sessionHistory) ? [...state.meta.sessionHistory] : [];
    history.unshift(record);
    await db.setMetaKey('sessionHistory', history.slice(0, 50));
    await db.setMetaKey('activeSession', null);
    await refreshData();
    return record;
  };

  const finishUploadBtn = document.getElementById('btn-finish-upload-session');
  finishUploadBtn?.addEventListener('click', async () => {
    const done = setButtonLoading(finishUploadBtn, isAdmin ? 'Uploading for QA…' : 'Syncing Session…');
    state.uploadingSession = true;
    try {
      const record = await archiveSessionLocally('Uploading…');
      const uploadRes = await syncSessionUploadState(record, { uploadOriginals: true, showGlobalProgress: true });
      closeModal();
      if (uploadRes.ok) {
        showToast(
          `Session submitted for QA Review (${uploadRes.pushedSets} Set(s), ${uploadRes.storageUploaded} original(s) uploaded).`,
          'pass',
          5000
        );
      } else {
        showToast(
          `Session closed and queued for QA upload: ${uploadRes.reason}`,
          'warn',
          5000
        );
      }
      setActiveTab(isAdmin ? 'dashboard' : 'capture');
    } finally {
      state.uploadingSession = false;
      done();
    }
  });
}

/* ============================================================================
 * APP BOOTSTRAP
 * ========================================================================== */
async function init() {
  document.getElementById('btn-offline-status')?.remove();
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.getRegistrations?.()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
  }
  if (typeof caches !== 'undefined' && caches?.keys) {
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .catch(() => {});
  }

  document.getElementById('btn-dismiss-preflight')?.addEventListener('click', async () => {
    await db.setMetaKey('preflightDismissed', true);
    await refreshData();
    updatePreflightBanner();
  });

  headerSessionBtn?.addEventListener('click', () => {
    if (state.meta?.activeSession) {
      openEndSessionModal();
    } else {
      setActiveTab('capture');
    }
  });
  document.getElementById('btn-open-guide')?.addEventListener('click', () => openShootingGuideModal());
  document.getElementById('btn-open-settings')?.addEventListener('click', openSettingsModal);
  document.getElementById('btn-admin-auth')?.addEventListener('click', () => {
    if (isAdminUser(state.adminAuth)) openAdminAccountModal();
    else if (isEmployeeUser(state.adminAuth)) openEmployeeAccountModal();
    else openAdminLoginModal();
  });
  adminPreviewToggleBtn?.addEventListener('click', () => {
    state.adminPreviewAsCollector = true;
    state.activeSetId = null;
    state.selectedPhotoIds.clear();
    setActiveTab('capture');
    showToast('Switched to Employee View preview.', 'info', 2500);
  });
  document.getElementById('btn-exit-collector-preview')?.addEventListener('click', () => {
    state.adminPreviewAsCollector = false;
    state.activeSetId = null;
    state.selectedPhotoIds.clear();
    setActiveTab('dashboard');
  });

  modalBackdrop?.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) closeModal();
  });

  window.addEventListener('online', () => {
    if (isWorkspaceAuthenticated(state.adminAuth)) {
      retryPendingQaUploads({ silent: true });
      hydrateMissingRemoteThumbnails(state.images);
    }
  });

  await refreshData();
  if (state.meta?.defaultDeviceId && state.devices.some((d) => d.deviceId === state.meta.defaultDeviceId)) {
    state.newSetDraft.deviceId = state.meta.defaultDeviceId;
  }

  // Always check Vercel /api/config for public Supabase defaults and Gemini/workspace readiness
  const curSupa = state.meta?.supabaseConfig || {};
  const pub = await fetchPublicVercelConfig();
  if (pub) {
    state.geminiServerEnabled = Boolean(pub.geminiEnabled);
    state.geminiModel = pub.geminiModel || 'gemini-3.5-flash-lite';
    state.workspaceDomain = pub.workspaceDomain || WORKSPACE_DOMAIN;
    state.workspacePasswordRequired = Boolean(pub.workspacePasswordRequired);
    if (Number(pub.storageLimitMb) > 0) state.serverStorageLimitMb = Number(pub.storageLimitMb);
    if (Number(pub.storageWarnPct) > 0) state.serverStorageWarnPct = Number(pub.storageWarnPct);
    if (Number(pub.storageBlockPct) > 0) state.serverStorageBlockPct = Number(pub.storageBlockPct);
    if ((!curSupa.url || !curSupa.anonKey) && pub.url && pub.anonKey) {
      await db.setMetaKey('supabaseConfig', { ...curSupa, url: pub.url, anonKey: pub.anonKey });
      await refreshData();
    }
  }

  state.adminAuth = await checkAdminSession();
  if (isEmployeeUser(state.adminAuth)) {
    const resolvedName = state.adminAuth.displayName || deriveDisplayNameFromEmail(state.adminAuth.email);
    if (state.meta?.activeCollectorEmail !== state.adminAuth.email) {
      await db.setMetaKey('activeCollectorEmail', state.adminAuth.email);
    }
    if (!state.meta?.activeCollectorId || state.meta.activeCollectorId === 'Collector-1') {
      await db.setMetaKey('activeCollectorId', resolvedName);
    }
    await refreshData();
  }
  state.tab = getEffectiveRole(state.adminAuth, state.adminPreviewAsCollector) === 'admin' ? 'dashboard' : 'capture';
  updateAdminHeaderUi();

  render();

  const supaCfgNow = state.meta?.supabaseConfig || {};
  const hasSupaNow = Boolean(supaCfgNow.url && supaCfgNow.anonKey);
  if (navigator.onLine && isWorkspaceAuthenticated(state.adminAuth)) {
    if (hasSupaNow) {
      refreshSupabaseStorageStatus({ force: true, silent: true });
    }
    if (isAdminUser(state.adminAuth)) {
      pullFromSupabaseAndHydrate({ silent: true });
    } else {
      hydrateMissingRemoteThumbnails(state.images);
    }
    if ((state.meta?.pendingQaUploadSessionIds || []).length > 0 || (state.meta?.pendingQaUploadSetIds || []).length > 0) {
      retryPendingQaUploads({ silent: true });
    }
  }

  setInterval(() => {
    if (state.meta?.activeSession) updateSessionHeaderAndTimers();
  }, 1000);
}

init().catch((err) => {
  console.error(err);
  viewRoot.innerHTML = `<div class="card"><h2 class="section-title">Initialization Error</h2><p>${esc(err.message)}</p></div>`;
});
