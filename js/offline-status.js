// Honest capability and offline shell verification.
// Never claims "Offline Ready" unless running in a secure HTTPS/localhost context
// with an active Service Worker AND verified shell cache entries.

const REQUIRED_SHELL_PATHS = [
  './index.html',
  './css/styles.css',
  './js/app.js',
  './js/constants.js',
  './js/naming.js',
  './js/quotas.js',
  './js/exporter.js'
];

export async function inspectOfflineCapabilities() {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const isSecureContext = typeof window !== 'undefined' ? Boolean(window.isSecureContext) : false;
  const swSupported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  const cacheSupported = typeof window !== 'undefined' && 'caches' in window;
  const idbSupported = typeof window !== 'undefined' && 'indexedDB' in window;
  const online = typeof navigator !== 'undefined' ? navigator.onLine : true;

  let swActive = false;
  let cachedShellCount = 0;

  if (isSecureContext && swSupported && cacheSupported) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      swActive = Boolean(reg && (reg.active || navigator.serviceWorker.controller));
      if (swActive) {
        let hitCount = 0;
        for (const p of REQUIRED_SHELL_PATHS) {
          const match = await caches.match(p);
          if (match) hitCount++;
        }
        cachedShellCount = hitCount;
      }
    } catch {
      swActive = false;
      cachedShellCount = 0;
    }
  }

  const verifiedOffline = isSecureContext && swActive && cachedShellCount >= REQUIRED_SHELL_PATHS.length;

  let statusLabel = 'Connected Only';
  let badgeClass = 'badge-warn';
  let guidance = '';

  if (!isSecureContext) {
    statusLabel = 'LAN HTTP (Connected Only)';
    badgeClass = 'badge-warn';
    guidance =
      'Plain HTTP LAN access works while connected to Windows Wi-Fi, but browsers block Service Workers and offline caching on non-HTTPS origins. For offline field collection, open the HTTPS app URL (https://photo.acesintelligence.xyz) until it reports "Offline Ready (Verified)".';
  } else if (verifiedOffline) {
    statusLabel = online ? 'Offline Ready (Verified)' : 'Offline Mode (Verified)';
    badgeClass = 'badge-pass';
    guidance =
      'App shell is verified in CacheStorage under a secure HTTPS/localhost origin. Test a cold reopen with Airplane Mode / networking disabled before going into the field.';
  } else {
    statusLabel = 'HTTPS (Caching Shell...)';
    badgeClass = 'badge-info';
    guidance =
      'Secure context detected. Service Worker is still priming the offline app shell cache — reload once before disconnecting.';
  }

  return {
    origin,
    isSecureContext,
    swSupported,
    cacheSupported,
    idbSupported,
    online,
    swActive,
    cachedShellCount,
    requiredShellCount: REQUIRED_SHELL_PATHS.length,
    verifiedOffline,
    statusLabel,
    badgeClass,
    guidance
  };
}
