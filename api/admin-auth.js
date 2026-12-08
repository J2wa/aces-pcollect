import crypto from 'node:crypto';

const DEFAULT_ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@acesintelligence.xyz').trim().toLowerCase();
const WORKSPACE_DOMAIN = (process.env.WORKSPACE_DOMAIN || 'acesintelligence.xyz').trim().toLowerCase();
const DEFAULT_SALT = 'aces_admin_v1_salt_9f3c2a7e';
const DEFAULT_SCRYPT_HEX = '89b591f439c764bc07f6083c76cceeded92446c3373577d9897b7ff0a1073f34';
const COOKIE_NAME = 'aces_admin_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function isValidWorkspaceEmail(email, domain = WORKSPACE_DOMAIN) {
  const norm = String(email || '').trim().toLowerCase();
  const cleanDomain = String(domain || WORKSPACE_DOMAIN).trim().toLowerCase();
  if (!norm || !cleanDomain) return false;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(norm)) return false;
  return norm.endsWith(`@${cleanDomain}`);
}

export function deriveDisplayNameFromEmail(email) {
  const local = String(email || '').trim().split('@')[0] || '';
  const words = local
    .split(/[._+-]+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
  return (words.join(' ') || local || 'Collector').slice(0, 60);
}

function getSessionSecret() {
  if (process.env.ADMIN_SESSION_SECRET) {
    return process.env.ADMIN_SESSION_SECRET;
  }
  return crypto
    .createHash('sha256')
    .update(`aces-admin-session-v1:${process.env.SUPABASE_ANON_KEY || 'local-dev'}`)
    .digest('hex');
}

function safeEqualHex(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string' || hexA.length !== hexB.length || hexA.length === 0) {
    return false;
  }
  const a = Buffer.from(hexA, 'hex');
  const b = Buffer.from(hexB, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyPassword(password) {
  const pwd = String(password ?? '');
  if (!pwd) return false;

  if (process.env.ADMIN_PASSWORD) {
    const actualHash = crypto.createHash('sha256').update(pwd).digest('hex');
    const expectedHash = crypto.createHash('sha256').update(process.env.ADMIN_PASSWORD).digest('hex');
    return safeEqualHex(actualHash, expectedHash);
  }

  const derived = crypto.scryptSync(pwd, DEFAULT_SALT, 32).toString('hex');
  return safeEqualHex(derived, DEFAULT_SCRYPT_HEX);
}

function verifyEmployeePassword(password) {
  const requiredPwd = process.env.WORKSPACE_PASSWORD || process.env.EMPLOYEE_PASSWORD || '';
  if (!requiredPwd) return true;
  const pwd = String(password ?? '');
  if (!pwd) return false;
  const actualHash = crypto.createHash('sha256').update(pwd).digest('hex');
  const expectedHash = crypto.createHash('sha256').update(requiredPwd).digest('hex');
  return safeEqualHex(actualHash, expectedHash);
}

function signToken(email, role = 'admin', displayName = '') {
  const cleanRole = role === 'employee' ? 'employee' : 'admin';
  const resolvedName = String(displayName || '').trim().slice(0, 60) ||
    (cleanRole === 'admin' ? 'Admin' : deriveDisplayNameFromEmail(email));
  const payloadObj = {
    email,
    role: cleanRole,
    displayName: resolvedName,
    exp: Date.now() + SESSION_TTL_MS
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payloadB64)
    .digest();
  const actualSig = Buffer.from(sigB64, 'base64url');
  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (
      !parsed ||
      (parsed.role !== 'admin' && parsed.role !== 'employee') ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const map = {};
  const raw = String(cookieHeader || '');
  for (const pair of raw.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  }
  return map;
}

function buildCookie(value, maxAgeSec, req) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(value)}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`
  ];
  const proto = req?.headers?.['x-forwarded-proto'];
  if (proto === 'https' || process.env.VERCEL) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method === 'GET') {
    const cookies = parseCookies(req.headers?.cookie);
    const verified = verifyToken(cookies[COOKIE_NAME]);
    if (verified) {
      res.status(200).json({
        ok: true,
        authenticated: true,
        role: verified.role,
        email: verified.email,
        displayName: verified.displayName || (verified.role === 'admin' ? 'Admin' : deriveDisplayNameFromEmail(verified.email))
      });
    } else {
      res.status(200).json({
        ok: true,
        authenticated: false,
        role: 'collector',
        email: null
      });
    }
    return;
  }

  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', buildCookie('', 0, req));
    res.status(200).json({
      ok: true,
      authenticated: false,
      role: 'collector',
      email: null
    });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method not allowed.' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      res.status(400).json({ ok: false, error: 'Invalid JSON request body.' });
      return;
    }
  }
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, error: 'Request body must be a JSON object.' });
    return;
  }

  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const displayName = String(body.displayName || '').trim().slice(0, 60);

  if (email === DEFAULT_ADMIN_EMAIL) {
    if (!password || !verifyPassword(password)) {
      res.status(401).json({
        ok: false,
        authenticated: false,
        error: 'Invalid admin email or password.'
      });
      return;
    }

    const token = signToken(DEFAULT_ADMIN_EMAIL, 'admin', 'Admin');
    res.setHeader('Set-Cookie', buildCookie(token, SESSION_TTL_MS / 1000, req));
    res.status(200).json({
      ok: true,
      authenticated: true,
      role: 'admin',
      email: DEFAULT_ADMIN_EMAIL,
      displayName: 'Admin'
    });
    return;
  }

  if (isValidWorkspaceEmail(email)) {
    if (!verifyEmployeePassword(password)) {
      res.status(401).json({
        ok: false,
        authenticated: false,
        error: 'Invalid workspace passcode.'
      });
      return;
    }

    const resolvedName = displayName || deriveDisplayNameFromEmail(email);
    const token = signToken(email, 'employee', resolvedName);
    res.setHeader('Set-Cookie', buildCookie(token, SESSION_TTL_MS / 1000, req));
    res.status(200).json({
      ok: true,
      authenticated: true,
      role: 'employee',
      email,
      displayName: resolvedName
    });
    return;
  }

  res.status(401).json({
    ok: false,
    authenticated: false,
    error: `Use an @${WORKSPACE_DOMAIN} workspace email address.`
  });
}
