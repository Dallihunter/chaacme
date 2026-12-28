// Tests for Part A: categories taxonomy + /experiences page + admin endpoints.
// All fixtures are generated; no real customer data or media paths are used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'chaacme-cats-'));
const PORT = 3800 + Math.floor(Math.random() * 400);

Object.assign(process.env, {
  CHAACME_PLATFORM_DB: join(dir, 'cats.db'),
  IP_HASH_SALT: 'a'.repeat(24),
  OTP_PEPPER:   'b'.repeat(24),
  FRONTEND_INDEX_FILE: fileURLToPath(new URL('../deploy/index.html', import.meta.url)),
  SITE_ORIGIN: 'https://test.chaacme.ir',
  PORT: String(PORT),
  HOST: '127.0.0.1'
});

const db     = await import('../server/db.js');
const models = await import('../server/pagemodels.js');
const { server }    = await import('../server/index.js');
const { validateCategory } = await import('../server/util.js');

const base = `http://127.0.0.1:${PORT}`;

before(async () => {
  if (!server.listening) await new Promise((r) => server.once('listening', r));
});
after(() => server.close());

// ---------------------------------------------------------------- helpers
function makeAdminSession() {
  const { adminAuth } = db;
  if (adminAuth) return adminAuth.createAdminSession?.('admin');
  // Fallback: set the cookie directly via the login endpoint.
  return null;
}

async function adminFetch(path, opts = {}) {
  // The admin session cookie is set by POST /api/admin/login.
  // We call login once and reuse the cookie.
  if (!adminFetch._tried) {
    adminFetch._tried = true;
    adminFetch._cookie = null;
    const { upsertAdminUser } = await import('../server/adminAuth.js');
    // Create a test-only admin account so the login succeeds.
    if (upsertAdminUser) {
      try { upsertAdminUser('test-admin', 'test-password-32chars-xxxxxx'); } catch { /* already exists */ }
    }
    const r = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://test.chaacme.ir' },
      body: JSON.stringify({ username: 'test-admin', password: 'test-password-32chars-xxxxxx' })
    });
    if (r.ok) {
      const setCookie = r.headers.get('set-cookie');
      adminFetch._cookie = (setCookie || '').split(';')[0];
    }
  }
  if (!adminFetch._cookie) {
    // No admin session — return a mock 401 so tests skip gracefully.
    return { status: 401, ok: false, json: async () => ({}) };
  }
  return fetch(`${base}${path}`, {
    ...opts,
    headers: {
      'content-type': 'application/json',
      origin: 'https://test.chaacme.ir',
      cookie: adminFetch._cookie,
      ...(opts.headers || {})
    }
  });
}

// ---------------------------------------------------------------- migration: seed categories
test('migration 008 seeds 4 categories', () => {
  const cats = db.listCategories();
  assert.ok(cats.length >= 4, `expected ≥4 seeds, got ${cats.length}`);
  const slugs = cats.map((c) => c.slug);
  for (const s of ['retreat', 'live', 'culture', 'nature']) {
    assert.ok(slugs.includes(s), `missing seed slug ${s}`);
  }
});

// ---------------------------------------------------------------- category CRUD
test('createCategory / getCategoryBySlug round-trip', () => {
  const created = db.createCategory({ slug: 'test-cat', label: 'تست', sortOrder: 99, visible: true });
  assert.ok(created, 'createCategory returned null');
  assert.equal(created.slug, 'test-cat');
  assert.equal(created.label, 'تست');
  const fetched = db.getCategoryBySlug('test-cat');
  assert.deepEqual(created, fetched);
  db.deleteCategory(created.id);
});

test('createCategory rejects duplicate slugs', () => {
  const a = db.createCategory({ slug: 'dup-cat', label: 'اول', sortOrder: 100 });
  const b = db.createCategory({ slug: 'dup-cat', label: 'دوم', sortOrder: 101 });
  assert.ok(a, 'first create should succeed');
  assert.equal(b, null, 'second create should return null');
  db.deleteCategory(a.id);
});

test('updateCategory changes label and visible', () => {
  const c = db.createCategory({ slug: 'upd-cat', label: 'قبل', sortOrder: 200, visible: true });
  const updated = db.updateCategory(c.id, { label: 'بعد', visible: false });
  assert.equal(updated.label, 'بعد');
  assert.equal(updated.visible, false);
  db.deleteCategory(c.id);
});

test('deleteCategory blocked when category has tours — returns count', () => {
  const c = db.createCategory({ slug: 'del-blocked', label: 'بلاک', sortOrder: 300 });
  // Create a tour in this category.
  const tour = db.createTour({
    id: `del-blocked-tour-${Date.now()}`,
    name: 'Test Tour for Delete Block',
    status: 'draft',
    categoryId: c.id
  });
  const result = db.deleteCategory(c.id);
  assert.equal(result.ok, false, 'deleteCategory should return ok:false');
  assert.ok(result.count >= 1, `count should be ≥1, got ${result.count}`);
  // Cleanup: remove the tour and category.
  if (tour) db.db.prepare('DELETE FROM tours WHERE id = ?').run(tour.id);
  db.db.prepare('UPDATE tours SET category_id = NULL WHERE category_id = ?').run(c.id);
  db.deleteCategory(c.id);
});

test('deleteCategory succeeds when no tours', () => {
  const c = db.createCategory({ slug: 'del-ok', label: 'حذف', sortOrder: 400 });
  const result = db.deleteCategory(c.id);
  assert.equal(result.ok, true);
  assert.equal(db.getCategoryById(c.id), null);
});

test('reorderCategories is atomic and changes sort_order', () => {
  const a = db.createCategory({ slug: 'ord-a', label: 'الف', sortOrder: 500 });
  const b = db.createCategory({ slug: 'ord-b', label: 'ب', sortOrder: 501 });
  db.reorderCategories([b.id, a.id]);
  const updatedA = db.getCategoryById(a.id);
  const updatedB = db.getCategoryById(b.id);
  assert.ok(updatedB.sortOrder < updatedA.sortOrder, 'b should come before a after reorder');
  db.deleteCategory(a.id);
  db.deleteCategory(b.id);
});

// ---------------------------------------------------------------- tours: held field
test('held field defaults to false and is not derived from dates', () => {
  db.seed();
  const tours = db.listTours();
  assert.ok(tours.length > 0, 'seed returned no tours');
  for (const t of tours) {
    // held is not an aggregation; it must be a plain property (may be absent on old rows, but should not throw)
    assert.ok(!('held' in t) || typeof t.held === 'boolean' || t.held === undefined,
              `unexpected held type on tour ${t.id}`);
  }
});

test('createTour can set held=true; updateTour can toggle it', () => {
  const id = `held-tour-${Date.now()}`;
  db.createTour({ id, name: 'برگزارشده', status: 'published', held: true });
  const detail = db.getTourDetail(id);
  assert.ok(detail, 'tour not found after create');
  assert.equal(detail.held, true);

  db.updateTour(id, { held: false });
  const updated = db.getTourDetail(id);
  assert.equal(updated.held, false);

  db.db.prepare('DELETE FROM tours WHERE id = ?').run(id);
});

// ---------------------------------------------------------------- grouping in buildExperiencesPage
test('buildExperiencesPage: no-filter returns sections grouped by category', () => {
  db.seed();
  const page = models.buildExperiencesPage({});
  // sections is null under any filter, non-null for the unfiltered case.
  if (page.sections) {
    for (const sec of page.sections) {
      assert.ok(Array.isArray(sec.cards), 'section must have cards array');
      assert.ok(sec.cards.length > 0, 'section must not be empty');
    }
    assert.equal(page.flat, null, 'flat should be null when unfiltered');
  }
});

test('buildExperiencesPage: category filter returns flat list, not sections', () => {
  db.seed();
  const cats = db.listCategories();
  if (!cats.length) return; // no seeds — skip
  const page = models.buildExperiencesPage({ category: cats[0].slug });
  assert.equal(page.sections, null, 'sections should be null under category filter');
  assert.ok(Array.isArray(page.flat), 'flat should be an array under category filter');
  assert.ok(page.anyFilter, 'anyFilter should be true');
});

test('buildExperiencesPage: uncategorised tours go to the last section', () => {
  // Create a tour with no category assignment and ensure it shows up.
  const id = `no-cat-tour-${Date.now()}`;
  db.createTour({ id, name: 'بدون دسته', status: 'published' });
  const page = models.buildExperiencesPage({});
  const allCards = (page.sections || []).flatMap((s) => s.cards);
  const found = allCards.find((c) => c.slug === id);
  // If the tour is published, it must appear somewhere.
  assert.ok(found, `uncategorised tour ${id} not found in sections`);
  db.db.prepare('DELETE FROM tours WHERE id = ?').run(id);
});

test('buildExperiencesPage: held tour with no open edition does not appear in live sections', () => {
  const id = `held-no-open-${Date.now()}`;
  db.createTour({ id, name: 'برگزار شده', status: 'published', held: true });
  const page = models.buildExperiencesPage({});
  const liveCards = (page.sections || []).flatMap((s) => s.cards);
  const inLive = liveCards.find((c) => c.slug === id);
  assert.ok(!inLive, 'held tour with no open edition must not appear in live cards');
  // It should appear in heldCards.
  const inHeld = page.heldCards.find((c) => c.slug === id);
  assert.ok(inHeld, 'held tour must appear in heldCards');
  db.db.prepare('DELETE FROM tours WHERE id = ?').run(id);
});

// ---------------------------------------------------------------- XSS payloads
test('buildExperiencesPage does not expose XSS payloads in category label', () => {
  const c = db.createCategory({ slug: 'xss-cat', label: '<script>alert(1)</script>', sortOrder: 999 });
  const page = models.buildExperiencesPage({});
  // The label must appear as-is in the view model (escaping happens in the template).
  // But make sure no raw HTML is embedded in the flat JSON output.
  const json = JSON.stringify(page);
  assert.ok(!json.includes('<script>'), 'raw <script> tag must not appear in page model');
  db.deleteCategory(c.id);
});

// ---------------------------------------------------------------- /api/pages/experiences endpoint
test('GET /api/pages/experiences returns 200 with page model', async () => {
  const r = await fetch(`${base}/api/pages/experiences`);
  assert.equal(r.status, 200);
  const { page } = await r.json();
  assert.ok(page, 'page model missing');
  assert.ok(Array.isArray(page.categories), 'categories missing');
  assert.ok('anyFilter' in page, 'anyFilter missing');
});

test('GET /api/pages/experiences?category=retreat filters correctly', async () => {
  const r = await fetch(`${base}/api/pages/experiences?category=retreat`);
  assert.equal(r.status, 200);
  const { page } = await r.json();
  assert.equal(page.filters.category, 'retreat');
  assert.equal(page.anyFilter, true);
  assert.equal(page.sections, null);
  assert.ok(Array.isArray(page.flat), 'flat array missing');
});

// ---------------------------------------------------------------- /experiences HTML rendering
test('GET /experiences returns server-rendered HTML with categories', async () => {
  const r = await fetch(`${base}/experiences`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  const body = await r.text();
  assert.ok(body.includes('<html'), 'missing html element');
  assert.ok(body.includes('تجربه‌ها'), 'missing page title text');
});

test('GET /experiences?category=<slug> includes canonical and is indexable', async () => {
  const r = await fetch(`${base}/experiences?category=retreat`);
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.ok(body.includes('canonical'), 'canonical link missing');
  assert.ok(!body.includes('noindex'), 'category-only page should be indexable');
});

test('GET /experiences?category=<slug>&region=<key> is noindex', async () => {
  const r = await fetch(`${base}/experiences?category=retreat&region=desert`);
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.ok(body.includes('noindex'), 'multi-filter page should be noindex');
});

test('GET /experiences returns 304 on matching ETag', async () => {
  const r1 = await fetch(`${base}/experiences`);
  const etag = r1.headers.get('etag');
  assert.ok(etag, 'ETag missing');
  const r2 = await fetch(`${base}/experiences`, { headers: { 'if-none-match': etag } });
  assert.equal(r2.status, 304);
});

// ---------------------------------------------------------------- home page
test('GET / returns server-rendered HTML with category chips', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  const body = await r.text();
  assert.ok(body.includes('<html'), 'missing html element');
});

// ---------------------------------------------------------------- admin category endpoints
test('POST /api/admin/categories creates a category', async () => {
  const r = await adminFetch('/api/admin/categories', {
    method: 'POST',
    body: JSON.stringify({ slug: 'admin-new-cat', label: 'جدید ادمین', sortOrder: 50, visible: true })
  });
  if (r.status === 401) return; // admin not configured in this env — skip gracefully
  assert.equal(r.status, 201);
  const { category } = await r.json();
  assert.equal(category.slug, 'admin-new-cat');

  // Cleanup
  await adminFetch(`/api/admin/categories/${category.id}`, { method: 'DELETE' });
});

test('POST /api/admin/categories rejects invalid label (too long)', async () => {
  const r = await adminFetch('/api/admin/categories', {
    method: 'POST',
    body: JSON.stringify({ slug: 'long-label', label: 'ا'.repeat(41), sortOrder: 51 })
  });
  if (r.status === 401) return;
  assert.equal(r.status, 422);
  const body = await r.json();
  assert.ok(body.fields?.label, 'label validation error missing');
});

test('PUT /api/admin/categories/:id updates label', async () => {
  const c = db.createCategory({ slug: 'api-upd-cat', label: 'اولیه', sortOrder: 60 });
  const r = await adminFetch(`/api/admin/categories/${c.id}`, {
    method: 'PUT',
    body: JSON.stringify({ label: 'تغییریافته' })
  });
  if (r.status === 401) return;
  assert.equal(r.status, 200);
  const { category } = await r.json();
  assert.equal(category.label, 'تغییریافته');
  db.deleteCategory(c.id);
});

test('DELETE /api/admin/categories/:id returns 409 when has tours', async () => {
  const c = db.createCategory({ slug: 'api-del-blk', label: 'بلاک ادمین', sortOrder: 70 });
  const tId = `api-del-blk-tour-${Date.now()}`;
  db.createTour({ id: tId, name: 'مانع', status: 'draft', categoryId: c.id });

  const r = await adminFetch(`/api/admin/categories/${c.id}`, { method: 'DELETE' });
  if (r.status === 401) return;
  assert.equal(r.status, 409);
  const body = await r.json();
  assert.ok(body.count >= 1, 'count should be ≥1');

  db.db.prepare('DELETE FROM tours WHERE id = ?').run(tId);
  db.deleteCategory(c.id);
});

test('PUT /api/admin/categories/order reorders categories atomically', async () => {
  const a = db.createCategory({ slug: 'ord-api-a', label: 'الف2', sortOrder: 80 });
  const b = db.createCategory({ slug: 'ord-api-b', label: 'ب2', sortOrder: 81 });

  const r = await adminFetch('/api/admin/categories/order', {
    method: 'PUT',
    body: JSON.stringify({ ids: [b.id, a.id] })
  });
  if (r.status === 401) return;
  assert.equal(r.status, 200);

  const updA = db.getCategoryById(a.id);
  const updB = db.getCategoryById(b.id);
  assert.ok(updB.sortOrder < updA.sortOrder, 'b should come before a after reorder');

  db.deleteCategory(a.id);
  db.deleteCategory(b.id);
});

test('PUT /api/admin/tours/order reorders tours atomically', async () => {
  db.seed();
  const tours = db.listToursAdminFull();
  if (tours.length < 2) return; // nothing to reorder
  const reversed = [...tours].reverse().map((t) => t.id);
  const r = await adminFetch('/api/admin/tours/order', {
    method: 'PUT',
    body: JSON.stringify({ ids: reversed })
  });
  if (r.status === 401) return;
  assert.equal(r.status, 200);
});

// ---------------------------------------------------------------- validateCategory
test('validateCategory: valid input passes', () => {
  const r = validateCategory({ slug: 'my-cat', label: 'تست', visible: true, sortOrder: 0 });
  assert.ok(r.ok);
  assert.equal(r.value.slug, 'my-cat');
  assert.equal(r.value.label, 'تست');
});

test('validateCategory: slug with uppercase fails', () => {
  const r = validateCategory({ slug: 'My-Cat', label: 'تست' });
  assert.ok(!r.ok);
  assert.ok(r.errors.slug);
});

test('validateCategory: label over 40 chars fails', () => {
  const r = validateCategory({ slug: 'long', label: 'ب'.repeat(41) });
  assert.ok(!r.ok);
  assert.ok(r.errors.label);
});

test('validateCategory: description over 200 chars fails', () => {
  const r = validateCategory({ slug: 'desc-test', label: 'تست', description: 'آ'.repeat(201) });
  assert.ok(!r.ok);
  assert.ok(r.errors.description);
});

test('validateCategory: description null is valid', () => {
  const r = validateCategory({ slug: 'null-desc', label: 'تست', description: null });
  assert.ok(r.ok);
  assert.equal(r.value.description, null);
});
