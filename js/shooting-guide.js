import {
  BUCKET_MAP,
  COLLECTION_BUCKETS,
  LIGHTING_MAP,
  SHOOTING_GUIDE_RECIPES
} from './constants.js';
import { esc } from './ui-helpers.js';

export function buildShootingGuideHtml({
  bucketCode = 'FoodDaily',
  lightingCode = 'Daylight',
  selectedImageType = 'Sharp',
  setFolderName = ''
} = {}) {
  const bucket = BUCKET_MAP[bucketCode] || COLLECTION_BUCKETS[0];
  const lighting = LIGHTING_MAP[lightingCode];
  const activeRecipe = SHOOTING_GUIDE_RECIPES.find((r) => r.code === selectedImageType) || SHOOTING_GUIDE_RECIPES[0];

  const isPeopleOrPets = bucketCode === 'PeoplePlan' || bucketCode === 'Animals';

  return `
    <div class="section-header">
      <div>
        <h2 class="section-title">Pre-Capture Photo Shooting Guide</h2>
        <p class="section-subtitle">
          Read before shooting in your phone's native Camera app
          ${setFolderName ? ` • <span class="mono">${esc(setFolderName)}</span>` : ''}
        </p>
      </div>
      <button id="btn-close-modal" class="btn btn-ghost btn-sm" type="button">Close</button>
    </div>

    <div class="stack-md">
      <div style="padding: 12px; border-radius: 12px; background: var(--accent-soft); border: 1px solid #BFDBFE;">
        <div style="font-weight: 700; font-size: 0.88rem; color: #1E3A8A;">
          1. Native Camera Rules (Zero Synthetic Blur, Zero EXIF Loss)
        </div>
        <ul style="margin: 6px 0 0 18px; padding: 0; font-size: 0.8rem; color: #1E40AF;">
          <li>iPhone: <strong>Settings → Camera → Formats → Most Compatible</strong> (native <span class="mono">.JPG</span>).</li>
          <li>Shoot <strong>5-8 photos per Set</strong>: at least <strong>1-2 Sharp</strong> references (prefer deep DoF) + blur variations.</li>
          <li>When picking from iOS Photo Library later, tap <strong>Options → Format: Current / All Photos Data</strong> (or import via <strong>Files</strong>).</li>
        </ul>
      </div>

      <div style="padding: 12px; border-radius: 12px; background: var(--surface-subtle); border: 1px solid var(--border);">
        <div class="row-between">
          <div>
            <span class="field-label" style="margin-bottom: 2px;">Assigned Monthly Bucket</span>
            <div style="font-weight: 700; font-size: 0.92rem;">${esc(bucket.label)}</div>
          </div>
          ${lighting ? `<span class="badge badge-info">${esc(lighting.code)} (${esc(lighting.desc)})</span>` : ''}
        </div>
        <p style="margin: 6px 0 0; font-size: 0.81rem; color: var(--ink-secondary);">${esc(bucket.guidance)}</p>
        ${bucketCode === 'Architecture' ? `
          <div style="margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--warn-soft); color: #92400E; font-size: 0.78rem; font-weight: 600;">
            Architecture reminder: Frame clearly as a wide skyline (<strong>Distant</strong>), stone/glass texture (<strong>DetailObject</strong>), or storefront lettering (<strong>Text</strong>). Never use "Architecture" as a folder code.
          </div>
        ` : ''}
        ${isPeopleOrPets ? `
          <div style="margin-top: 8px; padding: 8px 10px; border-radius: 8px; background: var(--warn-soft); color: #92400E; font-size: 0.78rem; font-weight: 600;">
            Consent reminder: Capture an anonymous consent record (${bucketCode === 'PeoplePlan' ? 'each identifiable person; cover ≥5 distinct subjects across campaign' : 'pet owner if photographing a pet'}) before finishing the Set!
          </div>
        ` : ''}
      </div>

      <div>
        <span class="field-label">2. Tap Target Blur / Reference Type for How-To Steps</span>
        <div class="filter-row" style="margin-bottom: 10px;">
          ${SHOOTING_GUIDE_RECIPES.map((r) => `
            <button type="button" class="pill-btn ${r.code === activeRecipe.code ? 'active' : ''}" data-guide-type="${r.code}">
              ${esc(r.code)}
            </button>
          `).join('')}
        </div>

        <div style="padding: 13px; border-radius: 12px; border: 1.5px solid var(--accent); background: #FFFFFF;">
          <div class="row-between" style="margin-bottom: 6px;">
            <strong style="font-size: 0.95rem;">${esc(activeRecipe.title)}</strong>
            <span class="badge badge-info">Tag: ${esc(activeRecipe.tf)}</span>
          </div>
          <ol style="margin: 0 0 0 18px; padding: 0; font-size: 0.83rem; color: var(--ink-secondary); line-height: 1.5;">
            ${activeRecipe.steps.map((st) => `<li>${esc(st)}</li>`).join('')}
          </ol>
        </div>
      </div>

      <div style="padding: 12px; border-radius: 12px; background: var(--surface-subtle); border: 1px solid var(--border);">
        <div style="font-weight: 700; font-size: 0.85rem; margin-bottom: 6px;">
          3. Variety &amp; Composition Prompts (Avoid Near-Duplicate Shots)
        </div>
        <div class="checklist" style="grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));">
          <div class="check-item">
            <div>
              <div class="check-label">Distance Variation</div>
              <div class="check-detail">Mix close-up, mid-range, and wide framing across Sets.</div>
            </div>
          </div>
          <div class="check-item">
            <div>
              <div class="check-label">Contrast &amp; Texture</div>
              <div class="check-detail">Include high-contrast edges, fine text, reflective surfaces, and patterned textures.</div>
            </div>
          </div>
          <div class="check-item">
            <div>
              <div class="check-label">Scene Motion &amp; Pose</div>
              <div class="check-detail">Shift camera angle, pose, or lighting slightly so consecutive shots aren't identical.</div>
            </div>
          </div>
          <div class="check-item">
            <div>
              <div class="check-label">5+ Distinct Subjects</div>
              <div class="check-detail">Rotate across ≥5 distinct individuals/pets/object types for diversity.</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}
