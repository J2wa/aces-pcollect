import { CONSENT_CLAUSES } from './constants.js';

export class SignaturePadController {
  constructor(canvas, onChange = null) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.drawing = false;
    this.hasStrokes = false;
    this.onChange = onChange;
    this.lastPt = null;
    this._bind();
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const cssWidth = Math.max(260, Math.round(rect.width || 340));
    const cssHeight = Math.max(150, Math.round(rect.height || 170));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = cssWidth * dpr;
    this.canvas.height = cssHeight * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._clearCanvasPixels(cssWidth, cssHeight);
  }

  _clearCanvasPixels(w, h) {
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(0, 0, w, h);
    this.ctx.strokeStyle = '#E5E7EB';
    this.ctx.lineWidth = 1;
    this.ctx.beginPath();
    this.ctx.moveTo(16, h - 28);
    this.ctx.lineTo(w - 16, h - 28);
    this.ctx.stroke();
    this.hasStrokes = false;
    if (this.onChange) this.onChange(false);
  }

  clear() {
    const rect = this.canvas.getBoundingClientRect();
    this._clearCanvasPixels(rect.width || 340, rect.height || 170);
  }

  isEmpty() {
    return !this.hasStrokes;
  }

  _getPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    };
  }

  _bind() {
    this._onPointerDown = (e) => {
      e.preventDefault();
      this.canvas.setPointerCapture?.(e.pointerId);
      this.drawing = true;
      this.lastPt = this._getPoint(e);
      this.ctx.strokeStyle = '#111827';
      this.ctx.lineWidth = 2.6;
      this.ctx.lineCap = 'round';
      this.ctx.lineJoin = 'round';
      this.ctx.beginPath();
      this.ctx.arc(this.lastPt.x, this.lastPt.y, 1.2, 0, Math.PI * 2);
      this.ctx.fillStyle = '#111827';
      this.ctx.fill();
      if (!this.hasStrokes) {
        this.hasStrokes = true;
        if (this.onChange) this.onChange(true);
      }
    };

    this._onPointerMove = (e) => {
      if (!this.drawing || !this.lastPt) return;
      e.preventDefault();
      const pt = this._getPoint(e);
      this.ctx.beginPath();
      this.ctx.moveTo(this.lastPt.x, this.lastPt.y);
      this.ctx.lineTo(pt.x, pt.y);
      this.ctx.stroke();
      this.lastPt = pt;
    };

    this._onPointerUp = (e) => {
      if (!this.drawing) return;
      e.preventDefault();
      this.drawing = false;
      this.lastPt = null;
    };

    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('pointercancel', this._onPointerUp);
  }

  destroy() {
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
  }
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
  const words = String(text).split(/\s+/);
  let line = '';
  let curY = y;
  for (let i = 0; i < words.length; i++) {
    const test = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, curY);
      line = words[i];
      curY += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) {
    ctx.fillText(line, x, curY);
    curY += lineHeight;
  }
  return curY;
}

// Renders the legal Consent Record document (NOT photos) to a PNG ArrayBuffer for Consent/ export.
// Keeps participant names/signatures out of filenames, planning dashboards, and the Images worksheet.
export async function renderConsentRecordPng({
  setId,
  setIds = [],
  folderName,
  participantId,
  consentCategory = 'Person',
  scopeType = 'Single Set',
  coveredSubjectsCount = 1,
  signerRole,
  subjectCategory,
  clauses,
  signedAtIso,
  signatureCanvas
}) {
  const width = 1200;
  const height = 1520;
  const docCanvas = document.createElement('canvas');
  docCanvas.width = width;
  docCanvas.height = height;
  const ctx = docCanvas.getContext('2d');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#0A3594';
  ctx.fillRect(0, 0, width, 155);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 34px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('ACES INTELLIGENCE — CONSENT RECORD', 60, 72);
  ctx.fillStyle = '#93C5FD';
  ctx.font = '600 20px ui-monospace, SFMono-Regular, Menlo, monospace';
  const scopeSetsLabel = setIds.length > 1 ? setIds.join(', ') : setId;
  ctx.fillText(`Scope: ${scopeType} (${scopeSetsLabel})   |   Folder: ${folderName}`, 60, 118);

  ctx.fillStyle = '#F8FAFC';
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.fillRect(60, 184, width - 120, 204);
  ctx.strokeRect(60, 184, width - 120, 204);

  ctx.fillStyle = '#0F172A';
  ctx.font = '600 23px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText(`Anonymous Participant / Owner ID: ${participantId || 'P-001'}`, 90, 232);
  ctx.fillText(`Category: ${consentCategory}   |   Capacity: ${signerRole}   |   Covered Subjects: ${coveredSubjectsCount}`, 90, 276);
  ctx.fillText(`Primary Client Subject: ${subjectCategory}`, 90, 320);
  ctx.fillStyle = '#475569';
  ctx.font = '500 19px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`Signed At (UTC): ${signedAtIso}`, 90, 362);

  let y = 435;
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 25px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('Confirmed Legal Permissions (Data Minimized)', 60, y);
  y += 38;

  for (const clause of CONSENT_CLAUSES) {
    const accepted = Boolean(clauses && clauses[clause.id]);
    ctx.fillStyle = accepted ? '#0E8A44' : '#B91C1C';
    ctx.font = 'bold 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(accepted ? '[✓] AGREED' : '[ ] NOT AGREED', 60, y);

    ctx.fillStyle = '#111827';
    ctx.font = 'bold 22px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillText(clause.label, 225, y);
    y += 30;

    ctx.fillStyle = '#334155';
    ctx.font = '19px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    y = wrapText(ctx, clause.text, 225, y, width - 295, 27);
    y += 18;
  }

  y = Math.max(y + 18, 1110);
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillText('Digital Signature (Isolated in Consent/ Package Only)', 60, y);
  y += 20;

  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 2;
  ctx.fillRect(60, y, width - 120, 285);
  ctx.strokeRect(60, y, width - 120, 285);

  if (signatureCanvas) {
    ctx.drawImage(signatureCanvas, 70, y + 10, width - 140, 265);
  }

  ctx.fillStyle = '#64748B';
  ctx.font = '17px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`Generated locally offline by ACES Blur Organizer • ${setId}`, 60, height - 34);

  return new Promise((resolve, reject) => {
    docCanvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Failed to encode consent PNG.'));
        return;
      }
      blob.arrayBuffer().then(resolve, reject);
    }, 'image/png');
  });
}
