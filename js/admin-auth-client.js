import { sha256Hex } from './crypto-utils.js';

export const ADMIN_EMAIL = 'admin@acesintelligence.xyz';
export const WORKSPACE_DOMAIN = 'acesintelligence.xyz';

const OFFLINE_EXPECTED_SHA256 = 'f76e7da41979332ecd30abbc302cf47e6144d6b5f61b44004aec454477771428';
const LOCAL_KEY = 'aces_admin_local_session_v1';
const LOCAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function deriveDisplayNameFromEmail(email) {
  const local = String(email || '').trim().split('@')[0] || '';
  const words = local
    .split(/[._+-]+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return (words.join(' ') || local || 'Collector').slice(0, 60);
}

export function classifyWorkspaceEmail(
  email,
  { adminEmail = ADMIN_EMAIL, workspaceDomain = WORKSPACE_DOMAIN } = {}
) {
  const norm = String(email || '').trim().toLowerCase();
  const cleanAdmin = String(adminEmail || ADMIN_EMAIL).trim().toLowerCase();
  const cleanDomain = String(workspaceDomain || WORKSPACE_DOMAIN).trim().toLowerCase();
  if (!norm || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(norm)) {
    return 'invalid';
  }
  if (norm === cleanAdmin) return 'admin';
  if (cleanDomain && norm.endsWith(`@${cleanDomain}`)) return 'employee';
  return 'invalid';
}

function readLocalSession() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      (parsed.role !== 'admin' && parsed.role !== 'employee') ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      localStorage.removeItem(LOCAL_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeLocalSession({ role = 'admin', email, displayName = '' }) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      LOCAL_KEY,
      JSON.stringify({
        role: role === 'employee' ? 'employee' : 'admin',
        email,
        displayName: displayName || (role === 'admin' ? 'Admin' : deriveDisplayNameFromEmail(email)),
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
          const role = data.role === 'employee' ? 'employee' : 'admin';
          const email = data.email || ADMIN_EMAIL;
          return {
            authenticated: true,
            role,
            email,
            displayName: data.displayName || (role === 'admin' ? 'Admin' : deriveDisplayNameFromEmail(email)),
            mode: 'server'
          };
        }
        return { authenticated: false, role: 'collector', email: null, displayName: null, mode: 'server' };
      }
    }
  } catch {
    // Fall through to local offline session check for LAN PowerShell/static server
  }

  const local = readLocalSession();
  if (local) {
    const role = local.role === 'employee' ? 'employee' : 'admin';
    return {
      authenticated: true,
      role,
      email: local.email,
      displayName: local.displayName || (role === 'admin' ? 'Admin' : deriveDisplayNameFromEmail(local.email)),
      mode: 'offline-local'
    };
  }
  return { authenticated: false, role: 'collector', email: null, displayName: null, mode: 'offline-local' };
}

export async function loginWorkspace(
  email,
  password = '',
  { displayName = '', adminEmail = ADMIN_EMAIL, workspaceDomain = WORKSPACE_DOMAIN } = {}
) {
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const pwd = String(password ?? '');
  const kind = classifyWorkspaceEmail(normalizedEmail, { adminEmail, workspaceDomain });

  if (kind === 'invalid') {
    return {
      ok: false,
      authenticated: false,
      error: `Please sign in with an @${workspaceDomain} workspace email address.`
    };
  }

  if (kind === 'admin' && !pwd) {
    return {
      ok: false,
      authenticated: false,
      error: 'Admin password is required.'
    };
  }

  try {
    const res = await fetch('./api/admin-auth', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: normalizedEmail, password: pwd, displayName })
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.authenticated) {
        clearLocalSession();
        const role = data.role === 'employee' ? 'employee' : 'admin';
        const resolvedEmail = data.email || normalizedEmail;
        return {
          ok: true,
          authenticated: true,
          role,
          email: resolvedEmail,
          displayName: data.displayName || (role === 'admin' ? 'Admin' : deriveDisplayNameFromEmail(resolvedEmail)),
          mode: 'server'
        };
      }
    }
    if (res.status === 401 || res.status === 400) {
      const errData = await res.json().catch(() => ({}));
      return {
        ok: false,
        authenticated: false,
        error: errData?.error || 'Sign-in failed.'
      };
    }
    // 404 or method unsupported (local PowerShell/static server) -> verify offline fallback
  } catch {
    // Network unreachable -> verify offline fallback
  }

  if (kind === 'admin') {
    const digest = computeOfflineDigest(normalizedEmail, pwd);
    if (digest === OFFLINE_EXPECTED_SHA256) {
      writeLocalSession({ role: 'admin', email: normalizedEmail, displayName: 'Admin' });
      return {
        ok: true,
        authenticated: true,
        role: 'admin',
        email: normalizedEmail,
        displayName: 'Admin',
        mode: 'offline-local'
      };
    }
    return {
      ok: false,
      authenticated: false,
      error: 'Invalid admin email or password.'
    };
  }

  const resolvedName = String(displayName || '').trim().slice(0, 60) || deriveDisplayNameFromEmail(normalizedEmail);
  writeLocalSession({ role: 'employee', email: normalizedEmail, displayName: resolvedName });
  return {
    ok: true,
    authenticated: true,
    role: 'employee',
    email: normalizedEmail,
    displayName: resolvedName,
    mode: 'offline-local'
  };
}

export async function loginAdmin(email, password) {
  if (classifyWorkspaceEmail(email) !== 'admin') {
    return {
      ok: false,
      authenticated: false,
      error: 'Invalid admin email or password.'
    };
  }
  return loginWorkspace(email, password);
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
  return { authenticated: false, role: 'collector', email: null, displayName: null };
}
