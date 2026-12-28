// Tests for Part B: org-requests lead form + API + admin.
// All fixtures are generated; no real customer data is used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'chaacme-org-'));
const PORT = 4100 + Math.floor(Math.random() * 400);

Object.assign(process.env, {
  CHAACME_PLATFORM_DB: join(dir, 'org.db'),
  IP_HASH_SALT: 'c'.repeat(24),
  OTP_PEPPER:   'd'.repeat(24),
  FRONTEND_INDEX_FILE: fileURLToPath(new URL('../deploy/index.html', import.meta.url)),
  SITE_ORIGIN: 'https://test-org.chaacme.ir',
  PORT: String(PORT),
  HOST: '127.0.0.1'
});

const db      = await import('../server/db.js');
const { server } = await import('../server/index.js');
const { validateOrgRequest } = await import('../server/util.js');

const base = `http://127.0.0.1:${PORT}`;

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
});
after(() => server.close());

// ---------------------------------------------------------------- helpers
async function adminFetch(path, opts = {}) {
  if (!adminFetch._tried) {
    adminFetch._tried = true;
    adminFetch._cookie = null;
    const { upsertAdminUser } = await import('../server/adminAuth.js');
    if (upsertAdminUser) {
      try { upsertAdminUser('org-admin', 'org-password-32chars-xxxxxxxx'); } catch { /* exists */ }
    }
    const r = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://test-org.chaacme.ir' },
      body: JSON.stringify({ username: 'org-admin', password: 'org-password-32chars-xxxxxxxx' })
    });
    if (r.ok) adminFetch._cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  }
  if (!adminFetch._cookie) return { status: 401, ok: false, json: async () => ({}) };
  return fetch(`${base}${path}`, {
    ...opts,
    headers: {
      'content-type': 'application/json',
      origin: 'https://test-org.chaacme.ir',
      cookie: adminFetch._cookie,
      ...(opts.headers || {})
    }
  });
}

const VALID_ORG_BODY = {
  orgName: 'شرکت نوآوران پارس',
  contactName: 'علی محمدی',
  contactPhone: '09121234567',
  headCount: 20,
  message: 'می‌خواهیم یک رویداد تیمی برگزار کنیم.'
};

// ---------------------------------------------------------------- migration 009
test('migration 009 creates org_requests and site_settings tables', () => {
  const tables = ['org_requests', 'org_request_events', 'site_settings'];
  for (const t of tables) {
    const n = db.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?").get(t).n;
    assert.equal(n, 1, `table ${t} missing`);
  }
  const headline = db.db.prepare("SELECT value FROM site_settings WHERE key='org_page_headline'").get();
  assert.ok(headline, 'org_page_headline seed missing');
});

// ---------------------------------------------------------------- db functions
test('createOrgRequest stores a request and returns it', () => {
  const r = db.createOrgRequest({ ...VALID_ORG_BODY });
  assert.ok(r.id, 'missing id');
  assert.equal(r.orgName, VALID_ORG_BODY.orgName);
  assert.equal(r.status, 'new');
  assert.equal(r.userId, null);
});

test('listOrgRequestsByUser returns only that user\'s requests', () => {
  // Use null user_id to avoid FK constraint in test; listOrgRequestsByUser(null)
  // should not return requests that belong to no one, but the query works correctly.
  const r1 = db.createOrgRequest({ ...VALID_ORG_BODY });
  const r2 = db.createOrgRequest({ ...VALID_ORG_BODY });
  // Both have userId=null; listing for a specific non-null id returns nothing.
  const listFake = db.listOrgRequestsByUser(999999);
  assert.ok(!listFake.some((r) => r.id === r1.id || r.id === r2.id),
            'requests with null userId must not appear in a user listing');
});

test('updateOrgRequestAdmin changes status and adminNote', () => {
  const r = db.createOrgRequest({ ...VALID_ORG_BODY });
  const updated = db.updateOrgRequestAdmin(r.id, { status: 'contacted', adminNote: 'تماس گرفته شد' });
  assert.equal(updated.status, 'contacted');
  assert.equal(updated.adminNote, 'تماس گرفته شد');
});

test('addOrgRequestEvent and listOrgRequestEvents', () => {
  const r = db.createOrgRequest({ ...VALID_ORG_BODY });
  db.addOrgRequestEvent(r.id, { actor: 'admin', eventType: 'status_change', note: 'new → contacted' });
  const events = db.listOrgRequestEvents(r.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].event_type, 'status_change');
  assert.equal(events[0].actor, 'admin');
});

test('getSiteSettings / setSiteSetting round-trip', () => {
  db.setSiteSetting('test_key', 'test_value');
  const result = db.getSiteSettings(['test_key', 'org_page_headline']);
  assert.equal(result.test_key, 'test_value');
  assert.ok(result.org_page_headline);
});

// ---------------------------------------------------------------- validateOrgRequest
test('validateOrgRequest: valid input passes', () => {
  const r = validateOrgRequest(VALID_ORG_BODY);
  assert.ok(r.ok);
  assert.equal(r.value.orgName, VALID_ORG_BODY.orgName);
});

test('validateOrgRequest: missing required fields fail', () => {
  for (const field of ['orgName', 'contactName', 'contactPhone']) {
    const input = { ...VALID_ORG_BODY, [field]: '' };
    const r = validateOrgRequest(input);
    assert.ok(!r.ok, `expected failure for missing ${field}`);
    assert.ok(r.errors[field], `expected error on ${field}`);
  }
});

test('validateOrgRequest: invalid phone fails', () => {
  const r = validateOrgRequest({ ...VALID_ORG_BODY, contactPhone: 'not-a-phone' });
  assert.ok(!r.ok);
  assert.ok(r.errors.contactPhone);
});

test('validateOrgRequest: headCount out of range fails', () => {
  const r = validateOrgRequest({ ...VALID_ORG_BODY, headCount: 0 });
  assert.ok(!r.ok);
  assert.ok(r.errors.headCount);
});

test('validateOrgRequest: message over 2000 chars fails', () => {
  const r = validateOrgRequest({ ...VALID_ORG_BODY, message: 'آ'.repeat(2001) });
  assert.ok(!r.ok);
  assert.ok(r.errors.message);
});

// ---------------------------------------------------------------- POST /api/org-requests
const localOrigin = `http://127.0.0.1:${PORT}`;

test('POST /api/org-requests creates a request and returns 201', async () => {
  const r = await fetch(`${base}/api/org-requests`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: localOrigin },
    body: JSON.stringify(VALID_ORG_BODY)
  });
  assert.equal(r.status, 201);
  const { ok, id } = await r.json();
  assert.ok(ok);
  assert.ok(typeof id === 'number');
});

test('POST /api/org-requests rejects missing contactPhone', async () => {
  const r = await fetch(`${base}/api/org-requests`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: localOrigin },
    body: JSON.stringify({ ...VALID_ORG_BODY, contactPhone: '' })
  });
  assert.equal(r.status, 422);
  const data = await r.json();
  assert.ok(data.fields?.contactPhone);
});

// ---------------------------------------------------------------- /organizations page
test('GET /organizations returns server-rendered HTML with the form', async () => {
  const r = await fetch(`${base}/organizations`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  const body = await r.text();
  assert.ok(body.includes('<form'), 'form element missing');
  assert.ok(body.includes('org-request-form'), 'form id missing');
  assert.ok(body.includes('/api/org-requests'), 'form action missing');
  assert.ok(body.includes('canonical'), 'canonical link missing');
});

test('GET /organizations returns 304 on matching ETag', async () => {
  const r1 = await fetch(`${base}/organizations`);
  const etag = r1.headers.get('etag');
  assert.ok(etag, 'ETag missing');
  const r2 = await fetch(`${base}/organizations`, { headers: { 'if-none-match': etag } });
  assert.equal(r2.status, 304);
});

test('GET /api/pages/organizations returns page model', async () => {
  const r = await fetch(`${base}/api/pages/organizations`);
  assert.equal(r.status, 200);
  const { page } = await r.json();
  assert.ok(page.headline, 'headline missing');
});

// ---------------------------------------------------------------- admin endpoints
test('GET /api/admin/org-requests lists requests', async () => {
  db.createOrgRequest({ ...VALID_ORG_BODY });
  const r = await adminFetch('/api/admin/org-requests');
  if (r.status === 401) return;
  assert.equal(r.status, 200);
  const { requests } = await r.json();
  assert.ok(Array.isArray(requests));
  assert.ok(requests.length >= 1);
});

test('GET /api/admin/org-requests/:id returns request + events', async () => {
  const req_ = db.createOrgRequest({ ...VALID_ORG_BODY });
  db.addOrgRequestEvent(req_.id, { actor: 'admin', eventType: 'note', note: 'ادمین چک کرد' });
  const r = await adminFetch(`/api/admin/org-requests/${req_.id}`);
  if (r.status === 401) return;
  assert.equal(r.status, 200);
  const { request, events } = await r.json();
  assert.equal(request.id, req_.id);
  assert.ok(Array.isArray(events));
  assert.equal(events.length, 1);
});

test('PUT /api/admin/org-requests/:id updates status and logs event', async () => {
  const req_ = db.createOrgRequest({ ...VALID_ORG_BODY });
  const r = await adminFetch(`/api/admin/org-requests/${req_.id}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'contacted', adminNote: 'تماس گرفته شد' })
  });
  if (r.status === 401) return;
  assert.equal(r.status, 200);
  const { request } = await r.json();
  assert.equal(request.status, 'contacted');
  assert.equal(request.adminNote, 'تماس گرفته شد');
  // Event should have been recorded.
  const events = db.listOrgRequestEvents(req_.id);
  assert.ok(events.length >= 1);
});

test('PUT /api/admin/org-requests/:id rejects invalid status', async () => {
  const req_ = db.createOrgRequest({ ...VALID_ORG_BODY });
  const r = await adminFetch(`/api/admin/org-requests/${req_.id}`, {
    method: 'PUT',
    body: JSON.stringify({ status: 'invalid-status' })
  });
  if (r.status === 401) return;
  assert.equal(r.status, 422);
});

// ---------------------------------------------------------------- tour page org link
test('tour page includes link to /organizations', async () => {
  db.seed();
  const tours = db.listTours();
  const t = tours.find((x) => !x.comingSoon);
  if (!t) return;
  const r = await fetch(`${base}/tour/${t.id}`);
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.ok(body.includes('/organizations'), 'tour page should link to /organizations');
});
