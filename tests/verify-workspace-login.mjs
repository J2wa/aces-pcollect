import assert from 'node:assert/strict';
import adminAuthHandler, {
  isValidWorkspaceEmail,
  deriveDisplayNameFromEmail as deriveServerDisplayName
} from '../api/admin-auth.js';
import {
  ADMIN_EMAIL,
  WORKSPACE_DOMAIN,
  deriveDisplayNameFromEmail,
  classifyWorkspaceEmail,
  loginWorkspace,
  checkAdminSession,
  logoutAdmin
} from '../js/admin-auth-client.js';
import {
  isWorkspaceAuthenticated,
  isAdminUser,
  isEmployeeUser,
  getEffectiveRole,
  buildSubmissionDeviceLedger
} from '../js/role-workflow.js';

function createMockReq({ method = 'GET', headers = {}, body = undefined } = {}) {
  const normalizedHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    normalizedHeaders[k.toLowerCase()] = v;
  }
  return {
    method,
    headers: normalizedHeaders,
    body
  };
}

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()];
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end(payload) {
      if (payload !== undefined) this.body = payload;
      return this;
    }
  };
}

function extractSessionCookie(setCookieHeader) {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader.join('; ') : String(setCookieHeader || '');
  const match = raw.match(/aces_admin_session=([^;]+)/);
  assert.ok(match && match[1], `Expected aces_admin_session cookie in: ${raw}`);
  return `aces_admin_session=${match[1]}`;
}

function installLocalStorageMock() {
  const store = new Map();
  const mock = {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    }
  };
  const previous = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true
  });
  return {
    mock,
    restore() {
      if (previous === undefined) {
        delete globalThis.localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          value: previous,
          configurable: true,
          writable: true
        });
      }
    }
  };
}

async function runTests() {
  console.log('--- Running ACES Workspace Login, Auto-Routing & Device Ledger Verification ---');

  // -------------------------------------------------------------------------
  // Test 1: api/admin-auth.js workspace helpers & endpoint behavior
  // -------------------------------------------------------------------------
  assert.equal(isValidWorkspaceEmail('admin@acesintelligence.xyz'), true);
  assert.equal(isValidWorkspaceEmail('Alex.Chen@ACESINTELLIGENCE.XYZ'), true);
  assert.equal(isValidWorkspaceEmail('user@gmail.com'), false);
  assert.equal(isValidWorkspaceEmail('bob@fakeacesintelligence.xyz'), false);
  assert.equal(isValidWorkspaceEmail('invalid-email'), false);

  assert.equal(deriveServerDisplayName('alex.chen@acesintelligence.xyz'), 'Alex Chen');
  assert.equal(deriveServerDisplayName('admin@acesintelligence.xyz'), 'Admin');

  // 1a. Admin login with valid password
  {
    const req = createMockReq({
      method: 'POST',
      body: { email: 'admin@acesintelligence.xyz', password: 'aspiringaces' }
    });
    const res = createMockRes();
    await adminAuthHandler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.authenticated, true);
    assert.equal(res.body.role, 'admin');
    assert.equal(res.body.email, 'admin@acesintelligence.xyz');
    assert.equal(res.body.displayName, 'Admin');
    const cookie = extractSessionCookie(res.getHeader('set-cookie'));

    const getReq = createMockReq({ method: 'GET', headers: { cookie } });
    const getRes = createMockRes();
    await adminAuthHandler(getReq, getRes);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.authenticated, true);
    assert.equal(getRes.body.role, 'admin');
    assert.equal(getRes.body.email, 'admin@acesintelligence.xyz');
  }

  // 1b. Admin login with wrong/empty password must 401 with no Set-Cookie
  for (const badPassword of ['wrong-password', '']) {
    const req = createMockReq({
      method: 'POST',
      body: { email: 'admin@acesintelligence.xyz', password: badPassword }
    });
    const res = createMockRes();
    await adminAuthHandler(req, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.authenticated, false);
    assert.equal(res.getHeader('set-cookie'), undefined);
  }

  // 1c. Employee workspace email login (no WORKSPACE_PASSWORD set) + GET cookie check
  {
    const prevWorkspacePass = process.env.WORKSPACE_PASSWORD;
    const prevEmployeePass = process.env.EMPLOYEE_PASSWORD;
    delete process.env.WORKSPACE_PASSWORD;
    delete process.env.EMPLOYEE_PASSWORD;
    try {
      const req = createMockReq({
        method: 'POST',
        body: { email: 'alex.chen@acesintelligence.xyz', password: '' }
      });
      const res = createMockRes();
      await adminAuthHandler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.ok, true);
      assert.equal(res.body.authenticated, true);
      assert.equal(res.body.role, 'employee');
      assert.equal(res.body.email, 'alex.chen@acesintelligence.xyz');
      assert.equal(res.body.displayName, 'Alex Chen');
      const cookie = extractSessionCookie(res.getHeader('set-cookie'));

      const getReq = createMockReq({ method: 'GET', headers: { cookie } });
      const getRes = createMockRes();
      await adminAuthHandler(getReq, getRes);
      assert.equal(getRes.statusCode, 200);
      assert.equal(getRes.body.authenticated, true);
      assert.equal(getRes.body.role, 'employee');
      assert.equal(getRes.body.email, 'alex.chen@acesintelligence.xyz');
      assert.equal(getRes.body.displayName, 'Alex Chen');
    } finally {
      if (prevWorkspacePass !== undefined) process.env.WORKSPACE_PASSWORD = prevWorkspacePass;
      if (prevEmployeePass !== undefined) process.env.EMPLOYEE_PASSWORD = prevEmployeePass;
    }
  }

  // 1d. WORKSPACE_PASSWORD guard on employee login
  {
    const prevWorkspacePass = process.env.WORKSPACE_PASSWORD;
    process.env.WORKSPACE_PASSWORD = 'secret-pass';
    try {
      const badReq = createMockReq({
        method: 'POST',
        body: { email: 'alex.chen@acesintelligence.xyz', password: 'nope' }
      });
      const badRes = createMockRes();
      await adminAuthHandler(badReq, badRes);
      assert.equal(badRes.statusCode, 401);
      assert.equal(badRes.body.ok, false);
      assert.equal(badRes.getHeader('set-cookie'), undefined);

      const goodReq = createMockReq({
        method: 'POST',
        body: { email: 'alex.chen@acesintelligence.xyz', password: 'secret-pass' }
      });
      const goodRes = createMockRes();
      await adminAuthHandler(goodReq, goodRes);
      assert.equal(goodRes.statusCode, 200);
      assert.equal(goodRes.body.ok, true);
      assert.equal(goodRes.body.role, 'employee');
    } finally {
      if (prevWorkspacePass === undefined) {
        delete process.env.WORKSPACE_PASSWORD;
      } else {
        process.env.WORKSPACE_PASSWORD = prevWorkspacePass;
      }
    }
  }

  // 1e. Reject non-workspace domains
  for (const badEmail of ['user@gmail.com', 'bob@fakeacesintelligence.xyz']) {
    const req = createMockReq({
      method: 'POST',
      body: { email: badEmail, password: '' }
    });
    const res = createMockRes();
    await adminAuthHandler(req, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.authenticated, false);
    assert.equal(res.getHeader('set-cookie'), undefined);
  }

  console.log('[PASS] Test 1: api/admin-auth.js workspace routing, password guards & domain rejection verified.');

  // -------------------------------------------------------------------------
  // Test 2: js/admin-auth-client.js offline fallback & email classification
  // -------------------------------------------------------------------------
  assert.equal(ADMIN_EMAIL, 'admin@acesintelligence.xyz');
  assert.equal(WORKSPACE_DOMAIN, 'acesintelligence.xyz');
  assert.equal(deriveDisplayNameFromEmail('maya.patel@acesintelligence.xyz'), 'Maya Patel');
  assert.equal(classifyWorkspaceEmail('admin@acesintelligence.xyz'), 'admin');
  assert.equal(classifyWorkspaceEmail('maya.patel@acesintelligence.xyz'), 'employee');
  assert.equal(classifyWorkspaceEmail('user@gmail.com'), 'invalid');
  assert.equal(classifyWorkspaceEmail('bob@fakeacesintelligence.xyz'), 'invalid');

  {
    const ls = installLocalStorageMock();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new TypeError('Offline static server test');
    };
    try {
      // Employee offline login + session restore + logout
      const empLogin = await loginWorkspace('maya.patel@acesintelligence.xyz');
      assert.equal(empLogin.ok, true);
      assert.equal(empLogin.authenticated, true);
      assert.equal(empLogin.role, 'employee');
      assert.equal(empLogin.email, 'maya.patel@acesintelligence.xyz');
      assert.equal(empLogin.displayName, 'Maya Patel');
      assert.equal(empLogin.mode, 'offline-local');

      const empSession = await checkAdminSession();
      assert.equal(empSession.authenticated, true);
      assert.equal(empSession.role, 'employee');
      assert.equal(empSession.email, 'maya.patel@acesintelligence.xyz');

      await logoutAdmin();
      const clearedEmpSession = await checkAdminSession();
      assert.equal(clearedEmpSession.authenticated, false);

      // Invalid domain fails offline too
      const badDomain = await loginWorkspace('user@gmail.com');
      assert.equal(badDomain.ok, false);
      assert.equal(badDomain.authenticated, false);

      // Admin wrong password fails offline, right password succeeds
      const badAdmin = await loginWorkspace('admin@acesintelligence.xyz', 'wrong');
      assert.equal(badAdmin.ok, false);

      const goodAdmin = await loginWorkspace('admin@acesintelligence.xyz', 'aspiringaces');
      assert.equal(goodAdmin.ok, true);
      assert.equal(goodAdmin.authenticated, true);
      assert.equal(goodAdmin.role, 'admin');
      assert.equal(goodAdmin.email, 'admin@acesintelligence.xyz');

      const adminSession = await checkAdminSession();
      assert.equal(adminSession.authenticated, true);
      assert.equal(adminSession.role, 'admin');

      await logoutAdmin();
      const clearedAdminSession = await checkAdminSession();
      assert.equal(clearedAdminSession.authenticated, false);
    } finally {
      globalThis.fetch = originalFetch;
      ls.restore();
    }
  }

  console.log('[PASS] Test 2: js/admin-auth-client.js classification, offline workspace login & session lifecycle verified.');

  // -------------------------------------------------------------------------
  // Test 3: js/role-workflow.js helpers & buildSubmissionDeviceLedger
  // -------------------------------------------------------------------------
  const unauth = { authenticated: false, role: 'collector' };
  const employeeAuth = { authenticated: true, role: 'employee', email: 'alex.chen@acesintelligence.xyz' };
  const adminAuth = { authenticated: true, role: 'admin', email: 'admin@acesintelligence.xyz' };

  assert.equal(isWorkspaceAuthenticated(unauth), false);
  assert.equal(isAdminUser(unauth), false);
  assert.equal(isEmployeeUser(unauth), false);

  assert.equal(isWorkspaceAuthenticated(employeeAuth), true);
  assert.equal(isEmployeeUser(employeeAuth), true);
  assert.equal(isAdminUser(employeeAuth), false);
  assert.equal(getEffectiveRole(employeeAuth, false), 'collector');
  assert.equal(getEffectiveRole(employeeAuth, true), 'collector');

  assert.equal(isWorkspaceAuthenticated(adminAuth), true);
  assert.equal(isAdminUser(adminAuth), true);
  assert.equal(isEmployeeUser(adminAuth), false);
  assert.equal(getEffectiveRole(adminAuth, false), 'admin');
  assert.equal(getEffectiveRole(adminAuth, true), 'collector');

  const ledger = buildSubmissionDeviceLedger({
    devices: [
      { deviceId: 'D01', manufacturer: 'Apple', model: 'iPhone 15 Pro' },
      { deviceId: 'D02', manufacturer: 'Samsung', model: 'Galaxy S24' }
    ],
    sets: [
      {
        setId: 'Set0001',
        subjectCategory: 'DailyObject',
        lightingCategory: 'Daylight',
        deviceId: 'D01',
        submissionStatus: 'Submitted for QA',
        submittedForQaAt: '2026-12-08T10:00:00.000Z',
        createdByEmail: 'alex.chen@acesintelligence.xyz',
        createdByName: 'Alex Chen',
        submittedFromClient: 'iPhone Safari (Mobile)'
      },
      {
        setId: 'Set0002',
        subjectCategory: 'Plant',
        lightingCategory: 'Indoor',
        deviceId: 'D02',
        submissionStatus: 'In Progress',
        createdAt: '2026-12-08T11:00:00.000Z',
        createdByEmail: 'maya.patel@acesintelligence.xyz',
        createdByName: 'Maya Patel',
        deviceLabel: 'D02 — Samsung Galaxy S24',
        submittedFromClient: 'Android Chrome'
      }
    ],
    images: [
      {
        id: 'img-1',
        setId: 'Set0001',
        imageType: 'Sharp',
        exif: { make: 'Apple', model: 'iPhone 15 Pro' },
        deviceId: 'D01'
      },
      {
        id: 'img-2',
        setId: 'Set0001',
        imageType: 'Motion',
        exif: { make: 'Apple', model: 'iPhone 15 Pro' },
        deviceId: 'D01'
      },
      {
        id: 'img-3',
        setId: 'Set0002',
        imageType: 'Sharp',
        exif: { make: 'Apple', model: 'iPhone 14' },
        deviceId: 'D02'
      }
    ],
    sessionHistory: [
      {
        setIds: ['Set0001'],
        collectorEmail: 'alex.chen@acesintelligence.xyz',
        collectorId: 'Alex Chen',
        deviceId: 'D01',
        clientDevice: 'iPhone Safari (Mobile)',
        endedAt: '2026-12-08T10:05:00.000Z',
        uploadedForQa: true
      }
    ]
  });

  assert.equal(ledger.submissions.length, 2);
  const s1 = ledger.submissions.find((s) => s.setId === 'Set0001');
  const s2 = ledger.submissions.find((s) => s.setId === 'Set0002');
  assert.ok(s1, 'Expected Set0001 in submissions ledger');
  assert.ok(s2, 'Expected Set0002 in submissions ledger');

  assert.equal(s1.setId, 'Set0001');
  assert.equal(s1.folderName, 'Set0001_DailyObject_Daylight_D01');
  assert.equal(s1.submitterEmail, 'alex.chen@acesintelligence.xyz');
  assert.equal(s1.submitterName, 'Alex Chen');
  assert.equal(s1.deviceId, 'D01');
  assert.equal(s1.deviceName, 'Apple iPhone 15 Pro');
  assert.equal(s1.photoCount, 2);
  assert.equal(s1.sharpCount, 1);
  assert.equal(s1.blurCount, 1);
  assert.ok(s1.exifDevices.includes('Apple iPhone 15 Pro'));
  assert.equal(s1.deviceMismatch, false);
  assert.equal(s1.clientPlatform, 'iPhone Safari (Mobile)');

  assert.equal(s2.setId, 'Set0002');
  assert.equal(s2.folderName, 'Set0002_Plant_Indoor_D02');
  assert.equal(s2.submitterEmail, 'maya.patel@acesintelligence.xyz');
  assert.equal(s2.deviceId, 'D02');
  assert.equal(s2.photoCount, 1);
  assert.ok(s2.exifDevices.includes('Apple iPhone 14'));
  assert.equal(s2.deviceMismatch, true);

  assert.equal(ledger.byEmployee.length, 2);
  const alexEmp = ledger.byEmployee.find((e) => e.email === 'alex.chen@acesintelligence.xyz');
  assert.ok(alexEmp, 'Expected Alex Chen in byEmployee ledger');
  assert.equal(alexEmp.submittedCount, 1);
  assert.equal(alexEmp.photoCount, 2);
  assert.ok(alexEmp.devicesUsed.some((d) => d.includes('D01')));
  assert.equal(ledger.byDevice.length, 2);

  console.log('[PASS] Test 3: js/role-workflow.js role guards and buildSubmissionDeviceLedger verified.');
  console.log('ALL WORKSPACE LOGIN, AUTO-ROUTING & DEVICE LEDGER CHECKS PASSED.');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
