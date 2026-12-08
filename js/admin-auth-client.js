import { sha256Hex } from './crypto-utils.js';

const OFFLINE_EXPECTED_SHA256 = 'f76e7da41979332ecd30abbc302cf47e6144d6b5f61b44004aec454477771428';
const LOCAL_KEY = 'aces_admin_local_session_v1';
const LOCAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function readLocalSession() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.role !== 'admin' || typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) {
      localStorage.removeItem(LOCAL_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalSession(email) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      LOCAL_KEY,
      JSON.stringify({
        role: 'admin',
        email,
        exp: Date.now() + LOCAL_TTL_MS
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clearLocalSession() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(LOCAL_KEY);
  } catch {
    // Ignore
  }
}

function computeOfflineDigest(email, password) {
  const input = `aces-admin-v1:${String(email || '').trim().toLowerCase()}:${String(password ?? '')}`;
  const bytes = new TextEncoder().encode(input);
  return sha256Hex(bytes);
}

export async function checkAdminSession() {
  try {
    const res = await fetch('./api/admin-auth', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && typeof data.authenticated === 'boolean') {
        if (data.authenticated) {
          return {
            authenticated: true,
            role: 'admin',
            email: data.email || 'admin@acesintelligence.xyz',
            mode: 'server'
          };
        }
        return { authenticated: false, role: 'collector', email: null, mode: 'server' };
      }
    }
  } catch {
    // Fall through to local offline session check for LAN PowerShell server
  }

  const local = readLocalSession();
  if (local) {
    return {
      authenticated: true,
      role: 'admin',
      email: local.email,
      mode: 'offline-local'
    };
  }
  return { authenticated: false, role: 'collector', email: null, mode: 'offline-local' };
}

export async function loginAdmin(email, password) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const pwd = String(password ?? '');
  if (!normalizedEmail || !pwd) {
    return { ok: false, authenticated: false, error: 'Email and password are required.' };
  }

  try {
    const res = await fetch('./api/admin-auth', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: normalizedEmail, password: pwd })
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.authenticated) {
        clearLocalSession();
        return {
          ok: true,
          authenticated: true,
          role: 'admin',
          email: data.email || normalizedEmail,
          mode: 'server'
        };
      }
    }
    if (res.status === 401 || res.status === 400) {
      const errData = await res.json().catch(() => ({}));
      return {
        ok: false,
        authenticated: false,
        error: errData?.error || 'Invalid admin email or password.'
      };
    }
    // 404 or method unsupported (local PowerShell LAN static server) -> verify offline hash
  } catch {
    // Network unreachable -> verify offline hash
  }

  const digest = computeOfflineDigest(normalizedEmail, pwd);
  if (digest === OFFLINE_EXPECTED_SHA256) {
    writeLocalSession(normalizedEmail);
    return {
      ok: true,
      authenticated: true,
      role: 'admin',
      email: normalizedEmail,
      mode: 'offline-local'
    };
  }
  return {
    ok: false,
    authenticated: false,
    error: 'Invalid admin email or password.'
  };
}

export async function logoutAdmin() {
  clearLocalSession();
  try {
    await fetch('./api/admin-auth', {
      method: 'DELETE',
      credentials: 'same-origin'
    });
  } catch {
    // Ignore offline errors
  }
  return { authenticated: false, role: 'collector', email: null };
}
