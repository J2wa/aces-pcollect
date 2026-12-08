import { esc } from './ui-helpers.js';

const aiTask = {
  active: false,
  title: '',
  detail: '',
  current: 0,
  total: 0,
  phase: '',
  cancelable: false,
  onCancel: null,
  activeImageIds: new Set()
};

const globalTask = {
  active: false,
  kind: 'sync',
  title: '',
  detail: '',
  current: 0,
  total: 0
};

function hasDom() {
  return typeof document !== 'undefined';
}

function clampProgressPct(current, total) {
  if (!total || total <= 0) return null;
  return Math.max(4, Math.min(100, Math.round((Math.min(current, total) / total) * 100)));
}

export function renderAiLoadingCardHtml({
  title = 'AI Analyzing Photos…',
  detail = '',
  current = 0,
  total = 0,
  phase = '',
  cancelBtnId = ''
} = {}) {
  const pct = clampProgressPct(current, total);
  const countText = total > 0 ? `${Math.min(current, total)} of ${total}` : '';
  return `
    <div class="activity-banner is-ai" role="status" aria-live="polite">
      <div class="activity-banner-top">
        <div class="activity-banner-title-row">
          <span class="spinner spinner-ai" aria-hidden="true"></span>
          <div style="min-width:0;">
            <div class="activity-title">
              <span class="ai-spark-dot" aria-hidden="true"></span>
              <span>${esc(title)}</span>
              ${countText ? `<span class="badge badge-ai mono">${esc(countText)}</span>` : ''}
            </div>
            ${phase || detail ? `
              <div class="activity-detail">
                ${phase ? `<strong>${esc(phase)}</strong>` : ''}
                ${phase && detail ? ' • ' : ''}
                ${detail ? `<span class="mono">${esc(detail)}</span>` : ''}
              </div>
            ` : ''}
          </div>
        </div>
        ${cancelBtnId ? `
          <button id="${esc(cancelBtnId)}" class="btn btn-secondary btn-sm" type="button">Cancel</button>
        ` : ''}
      </div>
      <div class="activity-progress-track">
        ${pct !== null
          ? `<div class="activity-progress-fill is-ai" style="width:${pct}%"></div>`
          : `<div class="activity-progress-fill is-ai is-indeterminate"></div>`}
      </div>
    </div>
  `;
}

export function renderGlobalLoadingCardHtml({
  kind = 'sync',
  title = 'Working…',
  detail = '',
  current = 0,
  total = 0
} = {}) {
  const pct = clampProgressPct(current, total);
  const countText = total > 0 ? `${Math.min(current, total)} of ${total}` : '';
  return `
    <div class="activity-banner is-${esc(kind)}" role="status" aria-live="polite">
      <div class="activity-banner-top">
        <div class="activity-banner-title-row">
          <span class="spinner" aria-hidden="true"></span>
          <div style="min-width:0;">
            <div class="activity-title">
              <span>${esc(title)}</span>
              ${countText ? `<span class="badge badge-info mono">${esc(countText)}</span>` : ''}
            </div>
            ${detail ? `<div class="activity-detail mono">${esc(detail)}</div>` : ''}
          </div>
        </div>
      </div>
      <div class="activity-progress-track">
        ${pct !== null
          ? `<div class="activity-progress-fill" style="width:${pct}%"></div>`
          : `<div class="activity-progress-fill is-indeterminate"></div>`}
      </div>
    </div>
  `;
}

export function patchImageAiOverlays() {
  if (!hasDom()) return;
  document.querySelectorAll('[data-ai-card-overlay]').forEach((el) => {
    const id = el.dataset.aiCardOverlay;
    const isActive = aiTask.active && id && aiTask.activeImageIds.has(id);
    el.hidden = !isActive;
  });
}

export function renderGlobalActivityBars() {
  if (!hasDom()) return;

  const globalHost = document.getElementById('global-loading-host');
  if (globalHost) {
    if (globalTask.active) {
      globalHost.innerHTML = renderGlobalLoadingCardHtml(globalTask);
      globalHost.hidden = false;
    } else {
      globalHost.innerHTML = '';
      globalHost.hidden = true;
    }
  }

  const aiHost = document.getElementById('ai-loading-host');
  if (aiHost) {
    if (aiTask.active) {
      aiHost.innerHTML = renderAiLoadingCardHtml({
        ...aiTask,
        cancelBtnId: aiTask.cancelable ? 'btn-cancel-ai-task' : ''
      });
      aiHost.hidden = false;
      if (aiTask.cancelable) {
        document.getElementById('btn-cancel-ai-task')?.addEventListener('click', () => {
          if (typeof aiTask.onCancel === 'function') {
            aiTask.onCancel();
          }
          const btn = document.getElementById('btn-cancel-ai-task');
          if (btn) {
            btn.disabled = true;
            btn.textContent = 'Canceling…';
          }
        });
      }
    } else {
      aiHost.innerHTML = '';
      aiHost.hidden = true;
    }
  }

  const modalAiHost = document.getElementById('modal-ai-loading-host');
  if (modalAiHost && aiTask.active) {
    modalAiHost.innerHTML = renderAiLoadingCardHtml({
      ...aiTask,
      cancelBtnId: aiTask.cancelable ? 'btn-modal-cancel-ai-task' : ''
    });
    if (aiTask.cancelable) {
      document.getElementById('btn-modal-cancel-ai-task')?.addEventListener('click', () => {
        if (typeof aiTask.onCancel === 'function') {
          aiTask.onCancel();
        }
        const btn = document.getElementById('btn-modal-cancel-ai-task');
        if (btn) {
          btn.disabled = true;
          btn.textContent = 'Canceling…';
        }
      });
    }
  }

  patchImageAiOverlays();
}

export function startAiProgress({
  title = 'Gemini Vision AI Analyzing…',
  detail = '',
  current = 0,
  total = 0,
  phase = 'Preparing preview',
  onCancel = null,
  imageIds = []
} = {}) {
  aiTask.active = true;
  aiTask.title = title;
  aiTask.detail = detail;
  aiTask.current = Number(current) || 0;
  aiTask.total = Number(total) || 0;
  aiTask.phase = phase;
  aiTask.cancelable = typeof onCancel === 'function';
  aiTask.onCancel = onCancel;
  aiTask.activeImageIds = new Set((imageIds || []).filter(Boolean));
  renderGlobalActivityBars();
}

export function updateAiProgress({
  title,
  detail,
  current,
  total,
  phase,
  activeImageId,
  imageIds
} = {}) {
  if (!aiTask.active) return;
  if (title !== undefined) aiTask.title = title;
  if (detail !== undefined) aiTask.detail = detail;
  if (current !== undefined) aiTask.current = Number(current) || 0;
  if (total !== undefined) aiTask.total = Number(total) || 0;
  if (phase !== undefined) aiTask.phase = phase;
  if (Array.isArray(imageIds)) {
    aiTask.activeImageIds = new Set(imageIds.filter(Boolean));
  } else if (activeImageId !== undefined) {
    aiTask.activeImageIds = activeImageId ? new Set([activeImageId]) : new Set();
  }
  renderGlobalActivityBars();
}

export function finishAiProgress() {
  aiTask.active = false;
  aiTask.title = '';
  aiTask.detail = '';
  aiTask.current = 0;
  aiTask.total = 0;
  aiTask.phase = '';
  aiTask.cancelable = false;
  aiTask.onCancel = null;
  aiTask.activeImageIds.clear();
  renderGlobalActivityBars();
}

export function isAiRunning() {
  return aiTask.active;
}

export function isImageAiLoading(imageId) {
  return Boolean(aiTask.active && imageId && aiTask.activeImageIds.has(imageId));
}

export function getAiProgressSnapshot() {
  return {
    active: aiTask.active,
    title: aiTask.title,
    detail: aiTask.detail,
    current: aiTask.current,
    total: aiTask.total,
    phase: aiTask.phase,
    cancelable: aiTask.cancelable,
    activeImageIds: Array.from(aiTask.activeImageIds)
  };
}

export function startGlobalLoading({
  kind = 'sync',
  title = 'Working…',
  detail = '',
  current = 0,
  total = 0
} = {}) {
  globalTask.active = true;
  globalTask.kind = kind;
  globalTask.title = title;
  globalTask.detail = detail;
  globalTask.current = Number(current) || 0;
  globalTask.total = Number(total) || 0;
  renderGlobalActivityBars();
}

export function updateGlobalLoading({
  title,
  detail,
  current,
  total,
  kind
} = {}) {
  if (!globalTask.active) return;
  if (kind !== undefined) globalTask.kind = kind;
  if (title !== undefined) globalTask.title = title;
  if (detail !== undefined) globalTask.detail = detail;
  if (current !== undefined) globalTask.current = Number(current) || 0;
  if (total !== undefined) globalTask.total = Number(total) || 0;
  renderGlobalActivityBars();
}

export function finishGlobalLoading() {
  globalTask.active = false;
  globalTask.title = '';
  globalTask.detail = '';
  globalTask.current = 0;
  globalTask.total = 0;
  renderGlobalActivityBars();
}

export function getGlobalLoadingSnapshot() {
  return {
    active: globalTask.active,
    kind: globalTask.kind,
    title: globalTask.title,
    detail: globalTask.detail,
    current: globalTask.current,
    total: globalTask.total
  };
}

export function setButtonLoading(btn, loadingText = 'Working…') {
  if (!btn) return () => {};
  const prevDisabled = Boolean(btn.disabled);
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.classList.add('is-loading');
  btn.innerHTML = `<span class="spinner spinner-sm" aria-hidden="true"></span><span>${esc(loadingText)}</span>`;
  return () => {
    btn.disabled = prevDisabled;
    btn.classList.remove('is-loading');
    btn.innerHTML = prevHtml;
  };
}
