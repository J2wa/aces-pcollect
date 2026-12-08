# ACES Blur Dataset Companion — 1-Month Collection & Coordinator Suite

A **zero-dependency, offline-capable, iOS-first Mobile Web App (PWA)** with a **1-click Windows local Wi-Fi launcher**, **Coordinator & Set ID Range suite**, **Supabase REST/Storage sync**, and **verified client delivery packager** for the 28,000-image Smartphone Blur Image Data Collection project.

> **Zero-Touch Guarantee:** No in-app camera, no digital blur filters, and no pixel edits or JPEG recompression. Original `.jpg` bytes stay bit-for-bit identical in IndexedDB and Store-mode (method `0`) ZIP exports.

---

## 1. Monthly Collection Plan (28,000 Images / 3,500 Planning Sets)

| Monthly Collection Bucket | Target Images | Planning Sets (@8/Set) | Client Subject Rule |
|---|---:|---:|---|
| Food, products, and daily necessities | 5,600 | 700 | `DailyObject` |
| Plants, flowers, and leaves | 4,000 | 500 | `Plant` |
| Vehicles and other moving objects | 3,200 | 400 | `Vehicle` |
| Architecture | 3,200 | 400 | Reviewer chooses `Distant` / `DetailObject` / `Text` / `DailyObject` (or holds; **never** uses `Architecture` as a folder code) |
| Objects containing text | 3,200 | 400 | `Text` |
| Animals and pets | 2,400 | 300 | `Animal` |
| Distant views and landscapes | 2,400 | 300 | `Distant` |
| Transparent, reflective & fine-detail objects | 2,400 | 300 | `DetailObject` |
| People | 1,600 | 200 | `People` (individuals) / `PeopleGroup` (groups) |
| **Total** | **28,000** | **3,500** | Must cover all 9 client subjects (≤25% cap = 7,000) |

---

## 2. Short Coordinator Walkthrough (First Assignment → Final Delivery)

1. **Register Devices & Reserve Set ID Ranges (`Devices & Export` → `Devices` / `Coordinator & Ranges`):**
   - Register all collection smartphones (`D01`, `D02`, `D03`… across ≥2 manufacturers and ≥3 models).
   - Set the 30-day campaign start/end dates (934/day starting pace).
   - Reserve non-overlapping 4-digit Set ID ranges per collector/device (e.g., `Set0001–Set0050` for `D01`) and click **Export Assignment JSON** (or push to **Supabase**).
2. **Offline Field Collection (HTTPS PWA or Windows Wi-Fi):**
   - For offline field use, open **`https://photo.acesintelligence.xyz`** on iPhone Safari, tap **Share → Add to Home Screen**, verify the header badge says **Offline Ready (Verified)**, and test a cold reopen in Airplane Mode. (Over local Windows Wi-Fi `http://<LAN-IP>:8080`, the app runs in **Connected Only** mode via `Start-BlurOrganizer.bat`.)
   - Collectors import their Assignment JSON (or Pull from Supabase), review the **Photo Guide** before shooting in the native Camera app (*Most Compatible* `.JPG`), organize Sets, import via *Options → Format: Current / All Photos Data* (or *Files*), and capture anonymous consent records (`P-001`, `PET-001`) when identifiable people or pets appear.
3. **Return Merge & One-Screen QA (`Sets` / `Coordinator & Ranges`):**
   - Export a collector **Return Package** (or sync via Supabase) and click **Merge Return Package** on the coordinator PC. Reimporting is idempotent; hash collisions or concurrent edits route to the **Conflict Resolution Queue** without overwriting originals.
   - Open any Set to inspect the clear reference alongside candidates in the **One-Screen Split Review** (synchronized zoom/pan), verify Blur Severity/Extent, send Mild/Combined/Borderline items to a distinct second reviewer, and track Reshoot replacements cleanly.
4. **Delivery Governance, Preflight & Verified Client Export (`Delivery & Backups`):**
   - Record the agreed **Excel Template**, **Archive Encryption Method**, and **Transfer Channel** and confirm governance.
   - Resolve any **Preflight Blockers** (missing EXIF, unverified HEIC→JPG, unresolved Architecture subject, missing image-level consent, pending 2nd review, duplicate hash).
   - Export **Internal Draft** during review, **Unencrypted Staging** if desktop AES-256 encryption is required (then re-upload to verify encryption), or **Verified Client Delivery (.zip)** with ZipCrypto password.
   - Import client adjudication JSON to track `Accepted / (Accepted + Rejected)` against the 98% acceptance bar.

---

## 3. Supabase Setup

1. Create a Supabase project and run [`supabase/schema.sql`](./supabase/schema.sql) in the **Supabase SQL Editor**.
2. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in Vercel Project Environment Variables (or enter them directly in **Devices & Export → Supabase Sync**).

---

## 4. Verification

```bash
node tests/verify.mjs
node tests/verify-upgrade.mjs
```
