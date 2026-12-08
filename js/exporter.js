import { generateUid, sha256Hex } from './crypto-utils.js';
import {
  computeSetFolderName,
  computeSetImageNames,
  consentAppliesToSet,
  isImageRejectedOrHeld,
  isImageSuperseded,
  isImageTestFixture,
  runDeliveryPreflight
} from './naming.js';
import { buildDeliveryManifestXlsx } from './xlsx-writer.js';
import { ZipWriter, readStoreZipEntries } from './zip-writer.js';

export function buildManifestRows({
  sets = [],
  imagesBySetId = new Map(),
  devices = [],
  excludeNonDeliverable = false
}) {
  const deviceMap = new Map((devices || []).map((d) => [d.deviceId, d]));
  const sortedSets = [...sets].sort((a, b) => String(a.setId).localeCompare(String(b.setId)));
  const rows = [];

  for (const set of sortedSets) {
    const setImages = imagesBySetId.get(set.setId) || [];
    const named = computeSetImageNames(set, setImages);

    for (const item of named) {
      const img = item.image;
      if (excludeNonDeliverable) {
        if (!item.deliveryJpeg || isImageSuperseded(img) || isImageTestFixture(img) || isImageRejectedOrHeld(img) || !item.subjectResolved) {
          continue;
        }
      }

      const exif = img.exif || {};
      const regDevice = deviceMap.get(item.effectiveDeviceId);

      // Never fabricate EXIF fields: fall back to Device Register ONLY for missing Device Model.
      const deviceModel = exif.model || regDevice?.model || 'Missing';
      const aperture = exif.aperture || 'Missing';
      const exposureTime = exif.exposureTime || 'Missing';
      const iso = exif.iso || 'Missing';
      const focalLength = exif.focalLength || 'Missing';
      const captureTime = exif.captureTime || 'Missing';
      const exifStatus = exif.status || 'Missing';
      const qcLabel = img.qaStatus || img.qcStatus || 'Pending';

      rows.push([
        set.setId,
        item.relativePath,
        item.fileName,
        item.tf || '',
        item.imageType || '',
        item.imageType === 'Bokeh' ? (item.bokehStrength || '') : '',
        item.imageType === 'Bokeh' ? (item.bokehSource || '') : '',
        item.effectiveSubject,
        item.effectiveLighting,
        item.effectiveDeviceId,
        deviceModel,
        aperture,
        exposureTime,
        iso,
        focalLength,
        captureTime,
        exifStatus,
        img.borderline ? 'Yes' : 'No',
        qcLabel,
        img.qcNotes || ''
      ]);
    }
  }

  return rows;
}

export function buildDeliveryPackageZip({
  sets = [],
  imagesBySetId = new Map(),
  rawBuffersByImageId = new Map(),
  heicOriginalsByImageId = new Map(),
  consentsBySetId = new Map(),
  devices = [],
  password = ''
}) {
  const zip = new ZipWriter();
  const sortedSets = [...sets].sort((a, b) => String(a.setId).localeCompare(String(b.setId)));

  let jpegCount = 0;
  let heicCount = 0;
  let consentCount = 0;

  for (const set of sortedSets) {
    const folderName = computeSetFolderName(set);
    const setImages = imagesBySetId.get(set.setId) || [];
    const named = computeSetImageNames(set, setImages);

    for (const item of named) {
      if (item.superseded || item.testFixture) continue;
      const rawBuf = rawBuffersByImageId.get(item.imageId);
      if (rawBuf) {
        const rawBytes = rawBuf instanceof Uint8Array ? rawBuf : new Uint8Array(rawBuf);
        zip.addFile(item.relativePath, rawBytes);
        if (item.deliveryJpeg) jpegCount++;
        else if (item.unconvertedHeic) heicCount++;
      }

      const preservedHeic = heicOriginalsByImageId.get(item.imageId);
      if (preservedHeic && preservedHeic.buffer) {
        const heicBytes = preservedHeic.buffer instanceof Uint8Array
          ? preservedHeic.buffer
          : new Uint8Array(preservedHeic.buffer);
        const safeHeicName = (preservedHeic.fileName || `${item.sequenceCode}_original.heic`).replace(/[\\/]/g, '_');
        zip.addFile(`Originals_HEIC/${folderName}/${safeHeicName}`, heicBytes);
        heicCount++;
      }
    }

    const setConsents = consentsBySetId.get(set.setId) || [];
    setConsents.forEach((consent, idx) => {
      const suffix = setConsents.length > 1 ? `_${String(idx + 1).padStart(2, '0')}` : '';
      const baseConsentPath = `Consent/${set.setId}_Consent${suffix}`;
      if (consent.pngBuffer) {
        const pngBytes = consent.pngBuffer instanceof Uint8Array
          ? consent.pngBuffer
          : new Uint8Array(consent.pngBuffer);
        zip.addFile(`${baseConsentPath}.png`, pngBytes);
      }
      const metaCopy = {
        id: consent.id,
        participantId: consent.participantId || consent.signerName || 'Participant',
        consentCategory: consent.consentCategory || (consent.signerRole === 'Pet Owner' ? 'Pet' : 'Person'),
        setId: consent.setId || set.setId,
        setIds: consent.setIds || [set.setId],
        imageIds: consent.imageIds || [],
        folderName: consent.folderName || folderName,
        signerRole: consent.signerRole,
        subjectCategory: consent.subjectCategory || set.subjectCategory,
        clauses: consent.clauses,
        signedAt: consent.signedAt
      };
      zip.addFile(`${baseConsentPath}.json`, JSON.stringify(metaCopy, null, 2));
      consentCount++;
    });
  }

  const imageRows = buildManifestRows({ sets: sortedSets, imagesBySetId, devices });
  const xlsxBytes = buildDeliveryManifestXlsx({ imageRows, devices });
  zip.addFile('Delivery_Manifest.xlsx', xlsxBytes);

  const stats = {
    setCount: sortedSets.length,
    jpegCount,
    heicCount,
    consentCount,
    manifestRowCount: imageRows.length,
    encrypted: Boolean(password && password.length > 0)
  };

  return {
    stats,
    xlsxBytes,
    toUint8Array: () => zip.toUint8Array({ password }),
    toBlob: () => zip.toBlob({ password })
  };
}

export function buildGovernedDeliveryPackage({
  sets = [],
  imagesBySetId = new Map(),
  rawBuffersByImageId = new Map(),
  heicOriginalsByImageId = new Map(),
  consents = [],
  devices = [],
  governance = {},
  deliveryMode = 'client_delivery', // 'internal_draft' | 'staging_unencrypted' | 'client_delivery'
  existingRevisions = [],
  password = ''
}) {
  const preflight = runDeliveryPreflight({
    sets,
    imagesBySetId,
    consents,
    devices,
    governance
  });

  if (deliveryMode === 'client_delivery') {
    if (preflight.governanceMissing.length > 0) {
      throw new Error(`Delivery governance incomplete: missing ${preflight.governanceMissing.join(', ')}.`);
    }
    if (preflight.blockers.length > 0) {
      throw new Error(`Delivery preflight blocked by ${preflight.blockers.length} issue(s). Resolve blockers or export an Internal Draft.`);
    }
    if (governance.encryptionMethod === 'ZipCrypto (In-App)' && (!password || password.length < 4)) {
      throw new Error('Archive password (min 4 chars) is required for ZipCrypto client delivery.');
    }
    if (governance.encryptionMethod !== 'ZipCrypto (In-App)') {
      throw new Error('In-app browser supports ZipCrypto only. Use Staging Package mode for desktop AES-256 encryption & verification.');
    }
  }

  if (deliveryMode === 'staging_unencrypted' && preflight.blockers.length > 0) {
    throw new Error(`Cannot build staging delivery while ${preflight.blockers.length} preflight blocker(s) remain.`);
  }

  if (preflight.deliverables.length === 0) {
    throw new Error('Zero deliverable JPG images found for export.');
  }

  const zip = new ZipWriter();
  const deliverables = preflight.deliverables;
  const deliverableSetsMap = new Map();
  const deliveredImageRows = [];
  const deliveredFileRecords = [];
  const deliveredPaths = new Set();
  const deviceMap = new Map((devices || []).map((d) => [d.deviceId, d]));

  let jpegCount = 0;
  let heicCount = 0;
  let consentCount = 0;

  for (const { set, item, consent } of deliverables) {
    const img = item.image;
    const rawBuf = rawBuffersByImageId.get(img.id);
    if (!rawBuf) {
      throw new Error(`Missing raw binary bytes for ${item.relativePath}.`);
    }
    const rawBytes = rawBuf instanceof Uint8Array ? rawBuf : new Uint8Array(rawBuf);
    const actualHash = sha256Hex(rawBytes);

    zip.addFile(item.relativePath, rawBytes);
    deliveredPaths.add(item.relativePath);
    jpegCount++;
    deliverableSetsMap.set(set.setId, set);

    const preservedHeic = heicOriginalsByImageId.get(img.id);
    if (preservedHeic && preservedHeic.buffer) {
      const heicBytes = preservedHeic.buffer instanceof Uint8Array
        ? preservedHeic.buffer
        : new Uint8Array(preservedHeic.buffer);
      const folderName = computeSetFolderName(set);
      const safeHeicName = (preservedHeic.fileName || `${item.sequenceCode}_original.heic`).replace(/[\\/]/g, '_');
      zip.addFile(`Originals_HEIC/${folderName}/${safeHeicName}`, heicBytes);
      heicCount++;
    }

    const exif = img.exif || {};
    const regDevice = deviceMap.get(item.effectiveDeviceId);
    const deviceModel = exif.model || regDevice?.model || 'Missing';
    const qcLabel = img.qaStatus || img.qcStatus || 'Internally Approved';

    deliveredImageRows.push([
      set.setId,
      item.relativePath,
      item.fileName,
      item.tf || '',
      item.imageType || '',
      item.imageType === 'Bokeh' ? (item.bokehStrength || '') : '',
      item.imageType === 'Bokeh' ? (item.bokehSource || '') : '',
      item.effectiveSubject,
      item.effectiveLighting,
      item.effectiveDeviceId,
      deviceModel,
      exif.aperture || 'Missing',
      exif.exposureTime || 'Missing',
      exif.iso || 'Missing',
      exif.focalLength || 'Missing',
      exif.captureTime || 'Missing',
      exif.status || 'Missing',
      img.borderline ? 'Yes' : 'No',
      qcLabel,
      img.qcNotes || ''
    ]);

    deliveredFileRecords.push({
      imageId: img.id,
      setId: set.setId,
      relativePath: item.relativePath,
      fileName: item.fileName,
      collectionBucket: item.effectiveBucket,
      clientSubject: item.effectiveSubject,
      sha256: actualHash,
      byteLength: rawBytes.length,
      qaStatus: qcLabel,
      qaReviewerId: img.qaReviewerId || '',
      secondReviewerId: img.secondReviewerId || '',
      consentIds: consent.matchedConsentIds || []
    });
  }

  // Add applicable consent records (once per consent per Set)
  const writtenConsents = new Set();
  for (const set of deliverableSetsMap.values()) {
    const folderName = computeSetFolderName(set);
    const setConsents = (consents || []).filter((c) => consentAppliesToSet(c, set.setId));
    setConsents.forEach((consent, idx) => {
      const key = `${set.setId}::${consent.id}`;
      if (writtenConsents.has(key)) return;
      writtenConsents.add(key);

      const suffix = setConsents.length > 1 ? `_${String(idx + 1).padStart(2, '0')}` : '';
      const baseConsentPath = `Consent/${set.setId}_Consent${suffix}`;
      if (consent.pngBuffer) {
        const pngBytes = consent.pngBuffer instanceof Uint8Array
          ? consent.pngBuffer
          : new Uint8Array(consent.pngBuffer);
        zip.addFile(`${baseConsentPath}.png`, pngBytes);
      }
      const metaCopy = {
        id: consent.id,
        participantId: consent.participantId || 'Participant',
        consentCategory: consent.consentCategory || (consent.signerRole === 'Pet Owner' ? 'Pet' : 'Person'),
        setId: set.setId,
        setIds: consent.setIds || [set.setId],
        imageIds: consent.imageIds || [],
        folderName,
        signerRole: consent.signerRole,
        clauses: consent.clauses,
        signedAt: consent.signedAt
      };
      zip.addFile(`${baseConsentPath}.json`, JSON.stringify(metaCopy, null, 2));
      consentCount++;
    });
  }

  // Reconcile workbook rows 1:1 with delivered JPG paths
  const reconciled = deliveredImageRows.length === deliveredPaths.size &&
    deliveredImageRows.every((row) => deliveredPaths.has(row[1]));
  if (!reconciled) {
    throw new Error('Workbook-to-ZIP 1:1 reconciliation check failed.');
  }

  const xlsxBytes = buildDeliveryManifestXlsx({
    imageRows: deliveredImageRows,
    devices
  });
  zip.addFile('Delivery_Manifest.xlsx', xlsxBytes);

  const effectivePassword = deliveryMode === 'client_delivery' ? password : '';
  const zipBytes = zip.toUint8Array({ password: effectivePassword });

  // Count newly delivered unique images across all revisions
  const priorIds = new Set();
  for (const r of (existingRevisions || [])) {
    if (r.mode === 'client_delivery' || r.mode === 'staging_unencrypted') {
      for (const f of (r.files || [])) priorIds.add(f.imageId);
    }
  }
  const newlyDeliveredCount = deliveredFileRecords.filter((f) => !priorIds.has(f.imageId)).length;

  const revNum = (existingRevisions?.length || 0) + 1;
  const revisionId = `REV_${String(revNum).padStart(4, '0')}_${Date.now().toString(36).toUpperCase()}`;

  const revisionRecord = {
    revisionId,
    createdAt: new Date().toISOString(),
    mode: deliveryMode,
    clientReady: deliveryMode === 'client_delivery',
    verifiedEncrypted: deliveryMode === 'client_delivery' && Boolean(effectivePassword),
    excelTemplateName: governance.excelTemplateName || 'Delivery_Manifest_v1.xlsx',
    encryptionMethod: deliveryMode === 'internal_draft'
      ? 'Internal Draft (Unencrypted)'
      : (governance.encryptionMethod || 'Unconfirmed'),
    transferChannel: governance.transferChannel || 'Unconfirmed',
    jpegCount,
    heicCount,
    consentCount,
    newlyDeliveredCount,
    reconciled: true,
    archiveSha256: sha256Hex(zipBytes),
    files: deliveredFileRecords
  };

  const prefix = deliveryMode === 'internal_draft'
    ? 'INTERNAL_DRAFT'
    : (deliveryMode === 'staging_unencrypted' ? 'STAGING_UNENCRYPTED' : 'CLIENT_DELIVERY');

  return {
    fileName: `${prefix}_${revisionId}.zip`,
    zipBytes,
    xlsxBytes,
    revisionRecord,
    preflight
  };
}

// Inspects an externally encrypted desktop ZIP (e.g. 7-Zip AES-256 or ZipCrypto) against a staging revision
export function verifyDesktopEncryptedArchive(zipUint8Array, expectedRevision, optionalZipCryptoPassword = '') {
  const entries = readStoreZipEntries(zipUint8Array, optionalZipCryptoPassword);
  const allEncrypted = entries.length > 0 && entries.every((e) => e.encrypted);
  const entryNames = new Set(entries.map((e) => e.name));

  const missingFiles = [];
  for (const f of (expectedRevision?.files || [])) {
    if (!entryNames.has(f.relativePath)) {
      missingFiles.push(f.relativePath);
    }
  }
  if (!entryNames.has('Delivery_Manifest.xlsx')) {
    missingFiles.push('Delivery_Manifest.xlsx');
  }

  return {
    verified: allEncrypted && missingFiles.length === 0,
    allEncrypted,
    entryCount: entries.length,
    missingFiles
  };
}

export function buildVerifiedBatchBackupZip({
  meta,
  campaign,
  governance,
  devices,
  allocations,
  sets,
  images,
  consents,
  deliveryRevisions,
  conflicts,
  rawBuffersByImageId = new Map(),
  heicOriginalsByImageId = new Map()
}) {
  const zip = new ZipWriter();
  const fileChecksums = [];

  for (const img of images) {
    const buf = rawBuffersByImageId.get(img.id);
    if (buf) {
      const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
      const entryPath = `originals/${img.id}.bin`;
      zip.addFile(entryPath, bytes);
      fileChecksums.push({
        kind: 'original',
        imageId: img.id,
        entryPath,
        sha256: sha256Hex(bytes),
        byteLength: bytes.length
      });
    }
    const heic = heicOriginalsByImageId.get(img.id);
    if (heic && heic.buffer) {
      const hBytes = heic.buffer instanceof Uint8Array ? heic.buffer : new Uint8Array(heic.buffer);
      const entryPath = `heic_originals/${img.id}.heic`;
      zip.addFile(entryPath, hBytes);
      fileChecksums.push({
        kind: 'heic',
        imageId: img.id,
        fileName: heic.fileName,
        entryPath,
        sha256: sha256Hex(hBytes),
        byteLength: hBytes.length
      });
    }
  }

  const cleanConsents = [];
  for (const con of consents) {
    const copy = { ...con, pngBuffer: undefined };
    if (con.pngBuffer) {
      const pBytes = con.pngBuffer instanceof Uint8Array ? con.pngBuffer : new Uint8Array(con.pngBuffer);
      const entryPath = `consents/${con.id}.png`;
      zip.addFile(entryPath, pBytes);
      fileChecksums.push({
        kind: 'consent_png',
        consentId: con.id,
        entryPath,
        sha256: sha256Hex(pBytes),
        byteLength: pBytes.length
      });
      copy.pngEntryPath = entryPath;
    }
    cleanConsents.push(copy);
  }

  const manifest = {
    schemaVersion: 2,
    kind: 'ACES_Verified_Batch_Backup',
    createdAt: new Date().toISOString(),
    meta,
    campaign,
    governance,
    devices,
    allocations,
    sets,
    images,
    consents: cleanConsents,
    deliveryRevisions,
    conflicts,
    fileChecksums
  };

  zip.addFile('backup_manifest.json', JSON.stringify(manifest, null, 2));
  const zipBytes = zip.toUint8Array();

  return {
    fileName: `ACES_Verified_Backup_${new Date().toISOString().slice(0, 10)}.zip`,
    zipBytes,
    fileCount: fileChecksums.length,
    manifest
  };
}

export function parseAndVerifyBatchBackupZip(zipUint8Array) {
  const entries = readStoreZipEntries(zipUint8Array);
  const byName = new Map(entries.map((e) => [e.name, e.data]));
  const manifestBytes = byName.get('backup_manifest.json');
  if (!manifestBytes) {
    throw new Error('Backup ZIP is missing backup_manifest.json.');
  }

  const dec = new TextDecoder('utf-8');
  const manifest = JSON.parse(dec.decode(manifestBytes));
  if (manifest.kind !== 'ACES_Verified_Batch_Backup') {
    throw new Error('Unrecognized batch backup manifest.');
  }

  const rawBuffersByImageId = new Map();
  const heicOriginalsByImageId = new Map();
  const consentPngsById = new Map();
  const hashMismatches = [];

  for (const item of (manifest.fileChecksums || [])) {
    const data = byName.get(item.entryPath);
    if (!data) {
      hashMismatches.push(`Missing entry ${item.entryPath}`);
      continue;
    }
    const actualSha = sha256Hex(data);
    if (actualSha !== item.sha256 || data.length !== item.byteLength) {
      hashMismatches.push(`Checksum mismatch on ${item.entryPath}`);
      continue;
    }
    if (item.kind === 'original') {
      rawBuffersByImageId.set(item.imageId, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    } else if (item.kind === 'heic') {
      heicOriginalsByImageId.set(item.imageId, {
        fileName: item.fileName || `${item.imageId}.heic`,
        buffer: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      });
    } else if (item.kind === 'consent_png') {
      consentPngsById.set(item.consentId, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    }
  }

  if (hashMismatches.length > 0) {
    throw new Error(`Backup verification failed: ${hashMismatches.join('; ')}`);
  }

  const restoredConsents = (manifest.consents || []).map((c) => {
    const copy = { ...c };
    if (consentPngsById.has(c.id)) {
      copy.pngBuffer = consentPngsById.get(c.id);
    }
    return copy;
  });

  return {
    manifest,
    rawBuffersByImageId,
    heicOriginalsByImageId,
    consents: restoredConsents,
    verifiedCount: (manifest.fileChecksums || []).length
  };
}

export function buildInternalProgressReport({ metrics, campaign, preflight }) {
  return JSON.stringify(
    {
      reportType: 'ACES_Internal_Project_Progress',
      generatedAt: new Date().toISOString(),
      campaign: {
        campaignName: campaign?.campaignName,
        startDate: campaign?.startDate,
        endDate: campaign?.endDate,
        lastMergedBatch: campaign?.lastMergedBatch || null,
        lastMergedAt: campaign?.lastMergedAt || null
      },
      pace: metrics?.campaignPace,
      pipeline: metrics?.pipeline,
      collectionBuckets: metrics?.bucketRows,
      peopleSubcategories: metrics?.peopleSubcategories,
      clientSubjects: metrics?.subjectRows,
      blurDistribution: {
        denominatorMode: metrics?.blurDenominatorMode,
        denominator: metrics?.totalBlurEffectImages,
        clearNonBlurExcluded: metrics?.clearNonBlurCount,
        unexplainedRemainder: metrics?.unexplainedRemainder,
        rows: metrics?.blurRows
      },
      lightingDistribution: metrics?.lightingRows,
      deviceCoverage: metrics?.deviceRows,
      preflightSummary: {
        readyForClientDelivery: preflight?.readyForClientDelivery,
        blockerCount: preflight?.blockers?.length || 0,
        blockers: preflight?.blockers || []
      }
    },
    null,
    2
  );
}

function arrayBufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function buildJsonBackup({
  meta,
  devices,
  sets,
  images,
  consents,
  thumbnailsByImageId = new Map(),
  includeThumbnails = false
}) {
  const serializedConsents = (consents || []).map((c) => ({
    ...c,
    pngBase64: c.pngBuffer ? arrayBufferToBase64(c.pngBuffer) : (c.pngBase64 || null),
    pngBuffer: undefined
  }));

  const serializedThumbnails = {};
  if (includeThumbnails) {
    for (const [id, dataUrl] of thumbnailsByImageId.entries()) {
      if (typeof dataUrl === 'string') {
        serializedThumbnails[id] = dataUrl;
      }
    }
  }

  return JSON.stringify(
    {
      schemaVersion: 2,
      app: 'BlurDatasetCompanion',
      backupScope: 'metadata_only',
      exportedAt: new Date().toISOString(),
      includeThumbnails: Boolean(includeThumbnails),
      meta,
      devices,
      sets,
      images,
      consents: serializedConsents,
      thumbnails: serializedThumbnails
    },
    null,
    2
  );
}

export function parseJsonBackup(jsonText) {
  const parsed = JSON.parse(jsonText);
  if (!parsed || parsed.app !== 'BlurDatasetCompanion' || typeof parsed.schemaVersion !== 'number') {
    throw new Error('Unrecognized backup format.');
  }
  const consents = (parsed.consents || []).map((c) => {
    const copy = { ...c };
    if (copy.pngBase64) {
      copy.pngBuffer = base64ToUint8Array(copy.pngBase64).buffer;
      delete copy.pngBase64;
    }
    return copy;
  });
  return {
    meta: parsed.meta || {},
    devices: Array.isArray(parsed.devices) ? parsed.devices : [],
    sets: Array.isArray(parsed.sets) ? parsed.sets : [],
    images: Array.isArray(parsed.images) ? parsed.images : [],
    consents,
    thumbnails: parsed.thumbnails || {}
  };
}
