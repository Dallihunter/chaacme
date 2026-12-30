import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMigrations } from './migrate.js';
import migrations from './migrations/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

export const DB_PATH = process.env.CHAACME_PLATFORM_DB || join(root, 'data', 'platform.db');

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  -- ------------------------------------------------------------------------
  -- Catalog
  -- ------------------------------------------------------------------------
  CREATE TABLE IF NOT EXISTS tours (
    id           TEXT PRIMARY KEY,
    status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','coming_soon','archived')),
    featured     INTEGER NOT NULL DEFAULT 0,
    ordinal      INTEGER NOT NULL DEFAULT 0,
    name         TEXT NOT NULL,
    subtitle_en  TEXT,
    tags         TEXT,
    duration     TEXT,
    price        INTEGER,
    description  TEXT,
    included     TEXT,
    -- Card display copy, independent of the live booking calendar (tour_dates)
    -- -- same relationship the mock frontend this was ported from used: a tour
    -- can carry curated day/month/photo for its Experiences-grid card even
    -- when its real bookable dates (or lack thereof) say something else.
    photo_path   TEXT,
    day_label    TEXT,
    month_label  TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tour_media (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    tour_id    TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
    ordinal    INTEGER NOT NULL DEFAULT 0,
    label      TEXT,
    image_path TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tour_media_tour ON tour_media(tour_id, ordinal);

  CREATE TABLE IF NOT EXISTS tour_highlights (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tour_id     TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
    ordinal     INTEGER NOT NULL DEFAULT 0,
    name        TEXT NOT NULL,
    description TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tour_highlights_tour ON tour_highlights(tour_id, ordinal);

  CREATE TABLE IF NOT EXISTS tour_itinerary (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tour_id     TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
    ordinal     INTEGER NOT NULL DEFAULT 0,
    time_label  TEXT,
    title       TEXT NOT NULL,
    description TEXT,
    photo_label TEXT,
    photo_path  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tour_itinerary_tour ON tour_itinerary(tour_id, ordinal);

  -- Curated per-category rating snapshot shown on the tour page (e.g. "Food:
  -- 4.6"). Not derived from reviews because the review form only collects a
  -- single overall star rating — these are editorial/aggregate figures an
  -- admin sets, same idea as content in the marketing site.
  CREATE TABLE IF NOT EXISTS tour_review_categories (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    tour_id TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL DEFAULT 0,
    label   TEXT NOT NULL,
    score   REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tour_review_categories_tour ON tour_review_categories(tour_id, ordinal);

  -- Bookable occurrences. seats_taken is the source of truth for both the
  -- displayed availability label and booking capacity checks.
  CREATE TABLE IF NOT EXISTS tour_dates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    tour_id     TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
    label       TEXT NOT NULL,
    capacity    INTEGER NOT NULL DEFAULT 0,
    seats_taken INTEGER NOT NULL DEFAULT 0,
    closed      INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_tour_dates_tour ON tour_dates(tour_id, id);

  -- ------------------------------------------------------------------------
  -- Accounts + phone/OTP auth
  -- ------------------------------------------------------------------------
  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    phone      TEXT UNIQUE NOT NULL,
    first_name TEXT NOT NULL,
    last_name  TEXT NOT NULL,
    username   TEXT UNIQUE NOT NULL,
    status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Codes are never stored in plaintext. attempts caps brute-forcing a single
  -- issued code; the rate_limit table below caps how often new codes can be
  -- requested per phone/IP.
  CREATE TABLE IF NOT EXISTS otp_codes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    phone       TEXT NOT NULL,
    code_hash   TEXT NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    expires_at  INTEGER NOT NULL,
    consumed_at TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_otp_phone ON otp_codes(phone, id DESC);

  -- Short-lived ticket bridging "OTP verified" to "profile submitted" for a
  -- brand-new phone number, so an unauthenticated caller can never mint a
  -- session by POSTing straight to /api/auth/profile without having proven
  -- phone ownership first.
  CREATE TABLE IF NOT EXISTS signup_tickets (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT UNIQUE NOT NULL,
    phone      TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Opaque bearer tokens, DB-backed so logout / admin revocation actually
  -- works. Only the hash is stored -- a DB read alone can't be replayed as a
  -- session, same reasoning as the otp_codes table.
  CREATE TABLE IF NOT EXISTS sessions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash   TEXT UNIQUE NOT NULL,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at   INTEGER NOT NULL,
    last_seen_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  -- ------------------------------------------------------------------------
  -- Admin accounts + sessions (separate from the phone/OTP user system above
  -- on purpose: different login flow, different session cookie, and this
  -- table is never touched by anything under /api/auth/*).
  -- ------------------------------------------------------------------------
  CREATE TABLE IF NOT EXISTS admin_users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash    TEXT UNIQUE NOT NULL,
    admin_user_id INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at    INTEGER NOT NULL,
    last_seen_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(admin_user_id);

  -- ------------------------------------------------------------------------
  -- Bookings + reviews
  -- ------------------------------------------------------------------------
  CREATE TABLE IF NOT EXISTS bookings (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    ref              TEXT UNIQUE NOT NULL,
    tour_id          TEXT NOT NULL REFERENCES tours(id),
    tour_date_id     INTEGER NOT NULL REFERENCES tour_dates(id),
    user_id          INTEGER NOT NULL REFERENCES users(id),
    guests           INTEGER NOT NULL DEFAULT 1 CHECK (guests BETWEEN 1 AND 8),
    price_per_person INTEGER NOT NULL,
    total            INTEGER NOT NULL,
    status           TEXT NOT NULL DEFAULT 'pending_payment'
                       CHECK (status IN ('pending_payment','confirmed','cancelled')),
    created_at       TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_bookings_user ON bookings(user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS reviews (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    tour_id      TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
    user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    display_name TEXT NOT NULL,
    rating       INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body         TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','rejected')),
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_reviews_tour ON reviews(tour_id, status, created_at DESC);

  -- Fixed-window rate limiting, persisted so restarts don't reset it.
  CREATE TABLE IF NOT EXISTS rate_limit (
    bucket       TEXT PRIMARY KEY,
    hits         INTEGER NOT NULL,
    window_start INTEGER NOT NULL
  );

  -- ------------------------------------------------------------------------
  -- Organizers ("hosts")
  -- ------------------------------------------------------------------------
  -- user_id is deliberately nullable and unused for now: hosts are
  -- admin-managed in this phase. It exists so a later phase can let an
  -- approved host log in and edit their own profile without a migration.
  --
  -- contact_phone is internal-only (admins call the organizer on it) and is
  -- never part of any public response — see publicHostFields below.
  --
  -- instagram_handle stores the bare handle, no @ and no URL: the frontend
  -- builds https://instagram.com/<handle> itself, so a stored value can
  -- never turn into an arbitrary link pointing somewhere else.
  CREATE TABLE IF NOT EXISTS hosts (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    slug             TEXT UNIQUE NOT NULL,
    display_name     TEXT NOT NULL,
    photo_path       TEXT,
    bio              TEXT,
    expertise        TEXT,
    instagram_handle TEXT,
    contact_phone    TEXT,
    user_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind             TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','place')),
    -- Place-only columns. Nullable and ignored entirely for kind='person':
    -- a person has no region and no coordinates, and validation strips these
    -- rather than storing values that would never be read.
    region           TEXT,
    lodging_type     TEXT,
    amenities        TEXT,
    latitude         REAL,
    longitude        REAL,
    status           TEXT NOT NULL DEFAULT 'hidden' CHECK (status IN ('active','hidden')),
    verified_at      TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- One account can own several profiles (a coach who also runs a lodge), so
  -- this is a plain index, never UNIQUE.
  CREATE INDEX IF NOT EXISTS idx_hosts_user ON hosts(user_id);

  -- Gallery images for a profile. Mostly a place thing (rooms, grounds), but
  -- nothing stops a person using it. path follows the same /images/... shape
  -- as hosts.photo_path and is validated identically before it is stored.
  CREATE TABLE IF NOT EXISTS host_media (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    host_id    INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    path       TEXT NOT NULL,
    caption    TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_host_media_host ON host_media(host_id, sort_order);

  -- Which organizers run which tour. role/sort_order drive display order on
  -- the tour page (lead first, then sort_order).
  CREATE TABLE IF NOT EXISTS tour_hosts (
    tour_id    TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
    host_id    INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'lead' CHECK (role IN ('lead','co_host','venue')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (tour_id, host_id)
  );
  CREATE INDEX IF NOT EXISTS idx_tour_hosts_host ON tour_hosts(host_id);

  -- Public "become an organizer" submissions. Approving one creates a hosts
  -- row (hidden) and links it here via host_id, so the application stays as
  -- an audit trail of what was originally submitted.
  --
  -- ip_hash is the salted hash from hashIp(), never a raw IP.
  --
  -- Applying requires a logged-in account: user_id identifies the applicant
  -- and their phone is read from users at display time rather than copied in
  -- here, so there is one source of truth for it. The column stays nullable
  -- only because rows predating the account requirement have no user; every
  -- new row is written with one (see createHostApplication).
  --
  -- full_name is the PUBLIC profile name being proposed (a person's display
  -- name, or the place's name) -- not the applicant's legal name, which is
  -- already on their account.
  CREATE TABLE IF NOT EXISTS host_applications (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
    kind             TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','place')),
    full_name        TEXT NOT NULL,
    phone            TEXT,
    instagram_handle TEXT,
    expertise        TEXT,
    region           TEXT,
    lodging_type     TEXT,
    description      TEXT,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    admin_note       TEXT,
    host_id          INTEGER REFERENCES hosts(id) ON DELETE SET NULL,
    ip_hash          TEXT,
    created_at       TEXT NOT NULL DEFAULT (datetime('now')),
    reviewed_at      TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_host_applications_status ON host_applications(status, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_host_applications_phone ON host_applications(phone, status);
`);

// Additive column migration, same idempotent-bootstrap philosophy as the
// CREATE TABLE IF NOT EXISTS block above: safe to run on every boot, no-op
// once applied. This project has no separate migration runner, so new
// columns land here rather than as a one-off hand-edit of the live .db file.
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
ensureColumn('tours', 'photo_path', 'photo_path TEXT');
ensureColumn('tours', 'day_label', 'day_label TEXT');
ensureColumn('tours', 'month_label', 'month_label TEXT');
ensureColumn('tour_itinerary', 'photo_path', 'photo_path TEXT');
// JSON array of image paths (same idea as tour_media, but a stage's photos
// live inline on its row since itinerary is a bulk replace-all collection
// with no stable per-row ids exposed to the client — see replaceTourChildren.
ensureColumn('tour_itinerary', 'photos', 'photos TEXT');
// Nullable: OTP-only users never set a password, so absence is a valid state, not a bug.
ensureColumn('users', 'password_hash', 'password_hash TEXT');
// ZarinPal payment tracking. Kept separate from the pre-existing `status`
// column (pending_payment/confirmed/cancelled, still hand-set by admins) —
// payment_status is one of pending/paid/failed/canceled/paid_no_capacity and
// is what the ZarinPal callback drives. See confirmBookingPayment below.
ensureColumn('bookings', 'payment_status', "payment_status TEXT NOT NULL DEFAULT 'pending'");
ensureColumn('bookings', 'zarinpal_authority', 'zarinpal_authority TEXT');
ensureColumn('bookings', 'zarinpal_ref_id', 'zarinpal_ref_id TEXT');
ensureColumn('bookings', 'paid_at', 'paid_at TEXT');

// --- partner profiles: person vs place ------------------------------------
//
// `kind` splits a profile into a PERSON (a coach, guide, facilitator) and a
// PLACE (a lodge, garden, venue). The place columns below are nullable and
// meaningless for a person, so they are added rather than split into a second
// table: every read path already loads a whole hosts row, and a join would
// buy nothing but an extra query.
//
// SQLite accepts a CHECK on an added column, so these are plain ALTERs. The
// two rebuilds further down exist only because SQLite cannot change a CHECK
// that is already part of a table definition.
ensureColumn('hosts', 'kind', "kind TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','place'))");
ensureColumn('hosts', 'region', 'region TEXT');
ensureColumn('hosts', 'lodging_type', 'lodging_type TEXT');
// JSON array of short strings ("وای‌فای", "صبحانه"). Same inline-JSON choice
// as tour_itinerary.photos: a replace-all list with no stable per-item id.
ensureColumn('hosts', 'amenities', 'amenities TEXT');
// Stored at full precision because the admin needs an accurate pin to work
// with; the PUBLIC projection rounds to 2 decimals (~1 km) and never emits
// these raw -- see publicHostFields.
ensureColumn('hosts', 'latitude', 'latitude REAL');
ensureColumn('hosts', 'longitude', 'longitude REAL');
db.exec('CREATE INDEX IF NOT EXISTS idx_hosts_user ON hosts(user_id)');

function tableSql(name) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
  return row ? row.sql : null;
}

/**
 * Rebuild a table whose CHECK constraint (or NOT NULL) has to change.
 *
 * SQLite can only alter a CHECK by recreating the table, so this runs the
 * documented 12-step procedure: foreign keys off, copy into a new table,
 * swap, foreign keys back on. `needed(sql)` inspects the stored CREATE
 * statement, which makes the whole thing idempotent -- once the new
 * definition is in place it never runs again.
 *
 * PRAGMA foreign_keys is a no-op inside a transaction, so it is toggled
 * outside the BEGIN deliberately.
 */
function rebuildTable(name, needed, createSql, copySql, afterSql = []) {
  const sql = tableSql(name);
  if (!sql || !needed(sql)) return false;
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(createSql.replace(new RegExp(`\\b${name}\\b`), `${name}__new`));
    db.exec(copySql.replace(/__NEW__/g, `${name}__new`));
    db.exec(`DROP TABLE ${name}`);
    db.exec(`ALTER TABLE ${name}__new RENAME TO ${name}`);
    for (const stmt of afterSql) db.exec(stmt);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA foreign_keys = ON');
    throw err;
  }
  db.exec('PRAGMA foreign_keys = ON');
  return true;
}

// tour_hosts.role gains 'venue' -- a place is linked to a tour through the
// same table as its people, so one query answers "who and where".
rebuildTable(
  'tour_hosts',
  (sql) => !/'venue'/.test(sql),
  `CREATE TABLE tour_hosts (
     tour_id    TEXT NOT NULL REFERENCES tours(id) ON DELETE CASCADE,
     host_id    INTEGER NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
     role       TEXT NOT NULL DEFAULT 'lead' CHECK (role IN ('lead','co_host','venue')),
     sort_order INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (tour_id, host_id)
   )`,
  `INSERT INTO __NEW__ (tour_id, host_id, role, sort_order)
     SELECT tour_id, host_id, role, sort_order FROM tour_hosts`,
  ['CREATE INDEX IF NOT EXISTS idx_tour_hosts_host ON tour_hosts(host_id)']
);

// host_applications gains user_id/kind/region/lodging_type, and `phone` stops
// being NOT NULL: the applicant's phone now lives on their account and is
// read from there, so an application row no longer carries its own copy.
rebuildTable(
  'host_applications',
  (sql) => !/\buser_id\b/.test(sql) || /phone\s+TEXT\s+NOT NULL/.test(sql),
  `CREATE TABLE host_applications (
     id               INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id          INTEGER REFERENCES users(id) ON DELETE SET NULL,
     kind             TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person','place')),
     full_name        TEXT NOT NULL,
     phone            TEXT,
     instagram_handle TEXT,
     expertise        TEXT,
     region           TEXT,
     lodging_type     TEXT,
     description      TEXT,
     status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
     admin_note       TEXT,
     host_id          INTEGER REFERENCES hosts(id) ON DELETE SET NULL,
     ip_hash          TEXT,
     created_at       TEXT NOT NULL DEFAULT (datetime('now')),
     reviewed_at      TEXT
   )`,
  `INSERT INTO __NEW__ (id, full_name, phone, instagram_handle, expertise, description,
                        status, admin_note, host_id, ip_hash, created_at, reviewed_at)
     SELECT id, full_name, phone, instagram_handle, expertise, description,
            status, admin_note, host_id, ip_hash, created_at, reviewed_at FROM host_applications`,
  [
    `CREATE INDEX IF NOT EXISTS idx_host_applications_status ON host_applications(status, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_host_applications_phone ON host_applications(phone, status)`
  ]
);
// After the rebuild, never inside the bootstrap CREATE block at the top of
// this file: on an existing database that block runs while host_applications
// still has its old columns, and indexing user_id there fails the boot.
db.exec('CREATE INDEX IF NOT EXISTS idx_host_applications_user ON host_applications(user_id, created_at DESC)');

runMigrations(db, migrations);

/** Availability status + booking eligibility derived from live capacity — never stored as static copy. */
export function dateAvailability(capacity, seatsTaken, closed, past = false) {
  const available = Math.max(0, capacity - seatsTaken);
  if (past) return { status: 'برگزار شد', disabled: true, available: 0 };
  if (closed || available <= 0) return { status: 'تکمیل ظرفیت', disabled: true, available: 0 };
  const lowStock = available <= Math.max(2, Math.ceil(capacity * 0.2));
  return { status: lowStock ? 'ظرفیت محدود' : 'رزرو باز است', disabled: false, available };
}

/** Today's calendar date in Iran (YYYY-MM-DD). Iran has no DST, so a fixed zone is exact. */
export function todayIso(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(now);
}

// An edition is past once its last day (ends_on, else starts_on) is before
// today. Editions with no ISO date yet are never treated as past.
function isPastEdition(row, today = todayIso()) {
  const last = row.ends_on || row.starts_on;
  return !!last && last < today;
}

const FA_DIGITS = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];

/** Formats an integer Toman price as Farsi-digit, thousands-separated display copy (e.g. 23000000 -> "۲۳٬۰۰۰٬۰۰۰ تومان"). Derived at read time, never stored, so it can never drift from `price`. */
function formatPriceLine(price) {
  if (price == null) return null;
  const grouped = Math.round(price).toLocaleString('en-US').replace(/,/g, '٬');
  return grouped.replace(/\d/g, (d) => FA_DIGITS[d]) + ' تومان';
}

function reviewSummary(tourId) {
  const row = db.prepare(
    `SELECT COUNT(*) AS count, AVG(rating) AS average FROM reviews WHERE tour_id = ? AND status = 'published'`
  ).get(tourId);
  return { count: row.count, average: row.count ? Math.round(row.average * 10) / 10 : null };
}

/** Seed the catalog once. Re-running is a no-op unless force is set. */
export function seed({ force = false } = {}) {
  const seedData = JSON.parse(readFileSync(join(here, 'content.seed.json'), 'utf8'));
  const existing = db.prepare('SELECT COUNT(*) AS n FROM tours').get().n;
  if (existing > 0 && !force) return { seeded: false };

  const putTour = db.prepare(
    `INSERT INTO tours (id, status, featured, ordinal, name, subtitle_en, tags, duration, price, description, included, photo_path, day_label, month_label)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status = excluded.status, featured = excluded.featured, ordinal = excluded.ordinal,
       name = excluded.name, subtitle_en = excluded.subtitle_en, tags = excluded.tags,
       duration = excluded.duration, price = excluded.price, description = excluded.description,
       included = excluded.included, photo_path = excluded.photo_path,
       day_label = excluded.day_label, month_label = excluded.month_label, updated_at = datetime('now')`
  );
  const clearChildren = (table) => db.prepare(`DELETE FROM ${table} WHERE tour_id = ?`);
  const delMedia = clearChildren('tour_media');
  const delHighlights = clearChildren('tour_highlights');
  const delItinerary = clearChildren('tour_itinerary');
  const delCategories = clearChildren('tour_review_categories');
  const delDates = clearChildren('tour_dates');

  const putMedia = db.prepare('INSERT INTO tour_media (tour_id, ordinal, label, image_path) VALUES (?, ?, ?, ?)');
  const putHighlight = db.prepare(
    'INSERT INTO tour_highlights (tour_id, ordinal, name, description) VALUES (?, ?, ?, ?)'
  );
  const putItinerary = db.prepare(
    'INSERT INTO tour_itinerary (tour_id, ordinal, time_label, title, description, photo_label, photo_path, photos) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const putCategory = db.prepare(
    'INSERT INTO tour_review_categories (tour_id, ordinal, label, score) VALUES (?, ?, ?, ?)'
  );
  const putDate = db.prepare(
    'INSERT INTO tour_dates (tour_id, label, capacity, seats_taken, closed, starts_on, ends_on) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  // Reviews are deliberately not seeded and not cleared here: they are
  // user-generated content, so inventing them would put fabricated social
  // proof in front of customers, and clearing them would destroy real
  // submissions on a forced reseed. seed() owns the catalog only.
  for (const t of seedData.tours) {
    putTour.run(t.id, t.status, t.featured ? 1 : 0, t.ordinal, t.name, t.subtitleEn || null,
      t.tags || null, t.duration || null, t.price ?? null, t.description || null, t.included || null,
      t.photoPath || null, t.dayLabel || null, t.monthLabel || null);
    delMedia.run(t.id); delHighlights.run(t.id); delItinerary.run(t.id);
    delCategories.run(t.id); delDates.run(t.id);

    (t.gallery || []).forEach((label, i) => putMedia.run(t.id, i, label, t.galleryPhotos?.[i] || null));
    (t.highlights || []).forEach((h, i) => putHighlight.run(t.id, i, h.name, h.description));
    (t.itinerary || []).forEach((it, i) =>
      putItinerary.run(t.id, i, it.time, it.title, it.description, it.photoLabel, it.photoPath || null,
        JSON.stringify(it.photos || [])));
    (t.reviewCategories || []).forEach((c, i) => putCategory.run(t.id, i, c.label, c.score));
    (t.dates || []).forEach((d) => putDate.run(t.id, d.label, d.capacity, d.seatsTaken || 0, d.closed ? 1 : 0, d.startsOn || null, d.endsOn || null));
  }

  return { seeded: true, tours: seedData.tours.length };
}

export function tourDates(tourId) {
  const today = todayIso();
  return db.prepare(
    'SELECT * FROM tour_dates WHERE tour_id = ? ORDER BY starts_on IS NULL, starts_on, id'
  ).all(tourId).map((d) => {
    const past = isPastEdition(d, today);
    return {
      id: d.id,
      label: d.label,
      startsOn: d.starts_on,
      endsOn: d.ends_on,
      capacity: d.capacity,
      past,
      closed: !!d.closed,
      ...dateAvailability(d.capacity, d.seats_taken, d.closed, past)
    };
  });
}

/**
 * Other publicly visible tours for the "more experiences" row: same category first,
 * then same region, then catalog order. Raw rows; the card builds its image from
 * the row's own photo_path and tourGalleryPaths() (see cardView in pagemodels.js).
 */
export function listRelatedTours(excludeId, categoryId, region, limit = 3) {
  const rows = db.prepare(
    `SELECT t.* FROM tours t WHERE t.status = 'published' AND t.id != ?
     ORDER BY
       (t.category_id IS NOT NULL AND t.category_id = ?) DESC,
       (t.region IS NOT NULL AND t.region = ?) DESC,
       t.ordinal LIMIT ?`
  ).all(excludeId, categoryId ?? 0, region ?? '', limit);
  return rows;
}

/** A tour's gallery image paths in gallery order (rows without a photo, i.e. label-only rows, are skipped). */
export function tourGalleryPaths(tourId) {
  return db.prepare(`SELECT image_path FROM tour_media WHERE tour_id = ? AND image_path IS NOT NULL AND image_path <> '' ORDER BY ordinal`)
    .all(tourId).map((r) => r.image_path);
}

/**
 * Rows for the experience cards (home, experiences, a profile's own experiences): published and
 * coming-soon tours in catalogue order. `hostId` limits it to the tours that profile is linked to.
 */
export function listTourCardRows({ hostId = null } = {}) {
  const sql = `SELECT t.* FROM tours t WHERE t.status IN ('published','coming_soon')
     ${hostId ? 'AND t.id IN (SELECT tour_id FROM tour_hosts WHERE host_id = ?)' : ''}
     ORDER BY t.ordinal, t.created_at`;
  return hostId ? db.prepare(sql).all(hostId) : db.prepare(sql).all();
}

/** Active place profiles for the home page and /places: with a photo first, then verified, then oldest. */
export function listActivePlaces(limit = 200) {
  return db.prepare(
    `SELECT * FROM hosts WHERE kind = 'place' AND status = 'active'
     ORDER BY (photo_path IS NULL), (verified_at IS NULL), id LIMIT ?`
  ).all(limit);
}

/**
 * Everything the profile page reads, from the row. Unlike getHostBySlug (the older public JSON, left
 * as it was) this includes the fields the profile page now shows: house rules, capacity,
 * credentials, gallery captions + alt. The page model picks field by field from it; contact_phone,
 * user_id, the exact coordinates and the two matching lists are never copied out.
 */
export function getHostForPage(slug) {
  const h = db.prepare(`SELECT * FROM hosts WHERE slug = ? AND status = 'active'`).get(slug);
  if (!h) return null;
  const summary = db.prepare(
    `SELECT COUNT(*) AS count, AVG(r.rating) AS average FROM reviews r JOIN tour_hosts th ON th.tour_id = r.tour_id
     WHERE th.host_id = ? AND r.status = 'published' AND r.user_id IS NOT NULL`
  ).get(h.id);
  const reviews = db.prepare(
    `SELECT r.display_name AS displayName, r.rating, r.body, r.created_at AS createdAt, t.name AS tourTitle
     FROM reviews r JOIN tour_hosts th ON th.tour_id = r.tour_id JOIN tours t ON t.id = r.tour_id
     WHERE th.host_id = ? AND r.status = 'published' AND r.user_id IS NOT NULL ORDER BY r.created_at DESC LIMIT 50`
  ).all(h.id);
  return {
    id: h.id, row: h,
    ...publicHostFields(h),
    regionKey: h.region_key,
    bio: h.bio,
    instagramHandle: h.instagram_handle,
    // owners were told credentials are team-only: they are public only after an explicit opt-in
    credentials: h.credentials_public ? h.credentials : null,
    capacityGuests: h.capacity_guests,
    houseRules: h.house_rules,
    gallery: hostMedia(h.id),
    reviews,
    reviewSummary: { count: summary.count, average: summary.count ? Math.round(summary.average * 10) / 10 : null }
  };
}

/** Public catalog listing: published + coming_soon tours, ordered for display. */
export function listTours() {
  const rows = db.prepare(
    `SELECT * FROM tours WHERE status IN ('published','coming_soon') ORDER BY ordinal`
  ).all();
  return rows.map((t) => {
    const dates = t.status === 'published' ? tourDates(t.id) : [];
    const nextDate = dates.find((d) => !d.disabled) || dates[0] || null;
    return {
      id: t.id, status: t.status, active: !!t.featured, featured: !!t.featured, name: t.name, tags: t.tags,
      duration: t.duration, price: t.price, priceLine: formatPriceLine(t.price), photoPath: t.photo_path,
      date: (t.day_label && t.month_label) ? { day: t.day_label, month: t.month_label } : null,
      comingSoon: t.status === 'coming_soon',
      nextDate: nextDate ? { label: nextDate.label, startsOn: nextDate.startsOn, available: nextDate.available } : null,
      availability: nextDate ? nextDate.status : null,
      seats: nextDate ? nextDate.status : null,
      review: reviewSummary(t.id),
      hosts: tourHostsPublic(t.id)
    };
  });
}

function parseJsonList(raw) {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
}

function tourDetailFields(t) {
  const id = t.id;
  const media = db.prepare('SELECT id, label, image_path, alt, caption FROM tour_media WHERE tour_id = ? ORDER BY ordinal').all(id);
  return {
    id: t.id, status: t.status, active: !!t.featured, featured: !!t.featured, name: t.name,
    subtitleEn: t.subtitle_en, tags: t.tags, duration: t.duration, price: t.price,
    priceLine: formatPriceLine(t.price), description: t.description, included: t.included,
    photoPath: t.photo_path,
    story: t.story, region: t.region, experienceType: t.experience_type, level: t.level,
    bringList: t.bring_list, seoDescription: t.seo_description,
    categoryId: t.category_id ?? null, held: !!t.held,
    date: (t.day_label && t.month_label) ? { day: t.day_label, month: t.month_label } : null,
    gallery: media.map((r) => r.label),
    galleryPhotos: media.map((r) => r.image_path).filter(Boolean),
    // Same data as gallery/galleryPhotos, but carrying each row's stable id
    // so the admin UI can target one photo for delete/reorder without
    // relying on array position (which the replace-array PUT would shift).
    galleryMedia: media.map((r) => ({ id: r.id, label: r.label, photoPath: r.image_path, alt: r.alt, caption: r.caption })),
    highlights: db.prepare(
      'SELECT name, description, image_path AS image, image_alt AS imageAlt, image_caption AS imageCaption FROM tour_highlights WHERE tour_id = ? ORDER BY ordinal'
    ).all(id),
    itinerary: db.prepare(
      'SELECT time_label AS time, title, description, photo_label AS photoLabel, photo_path AS photoPath, photos, images FROM tour_itinerary WHERE tour_id = ? ORDER BY ordinal'
    ).all(id).map((it) => ({ ...it, photos: parseJsonList(it.photos), images: parseJsonList(it.images) })),
    reviewCategories: db.prepare(
      'SELECT label, score FROM tour_review_categories WHERE tour_id = ? ORDER BY ordinal'
    ).all(id),
    reviewSummary: reviewSummary(id),
    hosts: tourHostsPublic(id),
    reviews: db.prepare(
      `SELECT display_name AS displayName, rating, body, created_at AS createdAt
       FROM reviews WHERE tour_id = ? AND status = 'published' ORDER BY created_at DESC LIMIT 50`
    ).all(id),
    bookingDates: tourDates(id)
  };
}

/** Full detail for a single published tour, or null if it doesn't exist / isn't visible. */
export function getTourDetail(id) {
  const t = db.prepare(`SELECT * FROM tours WHERE id = ? AND status IN ('published','coming_soon')`).get(id);
  if (!t) return null;
  return tourDetailFields(t);
}

/** Same shape as getTourDetail, but visible regardless of status (draft/archived included) — for building an admin edit view. */
export function getTourDetailAdmin(id) {
  const t = db.prepare('SELECT * FROM tours WHERE id = ?').get(id);
  if (!t) return null;
  // The editor's «روز/ماه روی کارت» fields read dayLabel/monthLabel; the shared view only carries the derived `date`, so a save
  // would blank both labels. They are admin-only here (the public JSON keeps `date`).
  return { ...tourDetailFields(t), dayLabel: t.day_label ?? null, monthLabel: t.month_label ?? null, ...bookingFields(t), categoryId: t.category_id ?? null, held: !!t.held };
}

/** The stored reservation setup of a tour, as the admin editor reads it (never part of the public JSON). */
function bookingFields(t) {
  return { bookingMode: t.booking_mode || 'online', bookingUrl: t.booking_url ?? null, bookingLabel: t.booking_label ?? null, bookingNote: t.booking_note ?? null };
}

/** The raw booking columns of a tour row (booking_mode, booking_url, booking_label, booking_note) for server/booking.js; null when there is no such tour. */
export function getTourBookingRow(id) {
  return db.prepare('SELECT id, status, booking_mode, booking_url, booking_label, booking_note FROM tours WHERE id = ?').get(id) ?? null;
}

// --- admin: catalog -------------------------------------------------------

export function listToursAdmin() {
  return db.prepare('SELECT * FROM tours ORDER BY ordinal').all();
}

// Bulk replace-all for a tour's editorial child collections (gallery,
// highlights, itinerary, review categories) — the same pattern seed() has
// always used, just scoped to one tour instead of the whole catalog. Deliberately
// excludes tour_dates: those carry live capacity state and FK'd bookings, so
// they stay managed one at a time via addTourDate/updateTourDate instead of
// delete-and-reinsert.
function replaceTourChildren(tourId, data) {
  if ('highlights' in data) {
    db.prepare('DELETE FROM tour_highlights WHERE tour_id = ?').run(tourId);
    const put = db.prepare(
      'INSERT INTO tour_highlights (tour_id, ordinal, name, description, image_path, image_alt, image_caption) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    data.highlights.forEach((h, i) => put.run(tourId, i, h.name, h.description ?? h.desc ?? null,
      h.image ?? null, h.imageAlt ?? null, h.imageCaption ?? null));
  }
  if ('itinerary' in data) {
    db.prepare('DELETE FROM tour_itinerary WHERE tour_id = ?').run(tourId);
    const put = db.prepare(
      'INSERT INTO tour_itinerary (tour_id, ordinal, time_label, title, description, photo_label, photo_path, photos, images) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    data.itinerary.forEach((it, i) =>
      put.run(tourId, i, it.time ?? null, it.title, it.description ?? it.text ?? null,
        it.photoLabel ?? null, it.photo ?? it.photoPath ?? null,
        JSON.stringify(Array.isArray(it.photos) ? it.photos : []),
        Array.isArray(it.images) && it.images.length ? JSON.stringify(it.images) : null));
  }
  if ('gallery' in data || 'galleryImages' in data || 'galleryPhotos' in data) {
    // alt text / captions belong to the image, not its position: keep them across a replace-all
    // unless the caller sends galleryAlt / galleryCaption arrays of its own.
    const kept = new Map(db.prepare('SELECT image_path, alt, caption FROM tour_media WHERE tour_id = ?').all(tourId)
      .filter((r) => r.image_path).map((r) => [r.image_path, r]));
    db.prepare('DELETE FROM tour_media WHERE tour_id = ?').run(tourId);
    const labels = data.galleryImages ?? data.gallery ?? [];
    const photos = data.galleryPhotos ?? [];
    const put = db.prepare('INSERT INTO tour_media (tour_id, ordinal, label, image_path, alt, caption) VALUES (?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < Math.max(labels.length, photos.length); i++) {
      const old = photos[i] ? kept.get(photos[i]) : null;
      const alt = Array.isArray(data.galleryAlt) ? data.galleryAlt[i] : old?.alt;
      const caption = Array.isArray(data.galleryCaption) ? data.galleryCaption[i] : old?.caption;
      put.run(tourId, i, labels[i] ?? null, photos[i] ?? null, alt ?? null, caption ?? null);
    }
  }
  if ('reviewCategories' in data) {
    db.prepare('DELETE FROM tour_review_categories WHERE tour_id = ?').run(tourId);
    const put = db.prepare('INSERT INTO tour_review_categories (tour_id, ordinal, label, score) VALUES (?, ?, ?, ?)');
    data.reviewCategories.forEach((c, i) => put.run(tourId, i, c.label, c.score));
  }
}

export function createTour(t) {
  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO tours (id, status, featured, ordinal, name, subtitle_en, tags, duration, price, description, included, photo_path, day_label, month_label,
                          story, region, experience_type, level, bring_list, seo_description,
                          booking_mode, booking_url, booking_label, booking_note, category_id, held)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(t.id, t.status || 'draft', t.featured ? 1 : 0, t.ordinal ?? 0, t.name, t.subtitleEn ?? null,
      t.tags ?? null, t.duration ?? null, t.price ?? null, t.description ?? null, t.included ?? null,
      t.photoPath ?? null, t.dayLabel ?? null, t.monthLabel ?? null,
      t.story ?? null, t.region ?? null, t.experienceType ?? null, t.level ?? null, t.bringList ?? null, t.seoDescription ?? null,
      t.bookingMode ?? 'online', t.bookingUrl ?? null, t.bookingLabel ?? 'رزرو', t.bookingNote ?? null,
      t.categoryId ?? null, t.held ? 1 : 0);
    replaceTourChildren(t.id, t);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return db.prepare('SELECT * FROM tours WHERE id = ?').get(t.id);
}

const TOUR_FIELDS = {
  status: 'status', featured: 'featured', ordinal: 'ordinal', name: 'name', subtitleEn: 'subtitle_en',
  tags: 'tags', duration: 'duration', price: 'price', description: 'description', included: 'included',
  photoPath: 'photo_path', dayLabel: 'day_label', monthLabel: 'month_label',
  story: 'story', region: 'region', experienceType: 'experience_type', level: 'level',
  bringList: 'bring_list', seoDescription: 'seo_description',
  bookingMode: 'booking_mode', bookingUrl: 'booking_url', bookingLabel: 'booking_label', bookingNote: 'booking_note',
  categoryId: 'category_id', held: 'held'
};

export function updateTour(id, patch) {
  const sets = [];
  const args = [];
  for (const [key, column] of Object.entries(TOUR_FIELDS)) {
    if (!(key in patch)) continue;
    sets.push(`${column} = ?`);
    args.push((key === 'featured' || key === 'held') ? (patch[key] ? 1 : 0) : patch[key]);
  }
  db.exec('BEGIN');
  try {
    if (sets.length) {
      db.prepare(`UPDATE tours SET ${sets.join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...args, id);
    }
    replaceTourChildren(id, patch);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return db.prepare('SELECT * FROM tours WHERE id = ?').get(id);
}

export function tourExists(id) {
  return !!db.prepare('SELECT 1 FROM tours WHERE id = ?').get(id);
}

export class TourDeleteError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/**
 * Deletes a tour and its editorial children (gallery/highlights/itinerary/
 * review categories/dates/reviews cascade via FK). `bookings` has no cascade
 * on tour_id by design — a tour with real booking history must be archived
 * (status='archived'), not deleted, so this throws instead of silently
 * orphaning or destroying that history.
 */
export function deleteTour(id) {
  const hasBookings = db.prepare('SELECT 1 FROM bookings WHERE tour_id = ? LIMIT 1').get(id);
  if (hasBookings) throw new TourDeleteError('has_bookings');
  db.prepare('DELETE FROM tours WHERE id = ?').run(id);
}

/**
 * Removes one gallery photo by its tour_media id and renumbers the
 * remaining rows' ordinals to stay contiguous. Returns the deleted row's
 * image_path (so the caller can unlink the file), null if it had none, or
 * undefined if no matching row existed for that tour.
 */
export function deleteTourMedia(tourId, mediaId) {
  const row = db.prepare('SELECT * FROM tour_media WHERE id = ? AND tour_id = ?').get(mediaId, tourId);
  if (!row) return undefined;
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM tour_media WHERE id = ?').run(mediaId);
    const rest = db.prepare('SELECT id FROM tour_media WHERE tour_id = ? ORDER BY ordinal').all(tourId);
    const reorder = db.prepare('UPDATE tour_media SET ordinal = ? WHERE id = ?');
    rest.forEach((r, i) => reorder.run(i, r.id));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return row.image_path;
}

/** Reassigns ordinals to match `orderIds` (a permutation of that tour's existing tour_media ids). Throws if it isn't an exact permutation. */
export function reorderTourMedia(tourId, orderIds) {
  const existing = db.prepare('SELECT id FROM tour_media WHERE tour_id = ?').all(tourId).map((r) => r.id);
  const existingSet = new Set(existing);
  const requestedSet = new Set(orderIds);
  if (orderIds.length !== existing.length || existingSet.size !== requestedSet.size
    || ![...existingSet].every((id) => requestedSet.has(id))) {
    throw new Error('order_mismatch');
  }
  db.exec('BEGIN');
  try {
    const reorder = db.prepare('UPDATE tour_media SET ordinal = ? WHERE id = ? AND tour_id = ?');
    orderIds.forEach((mediaId, i) => reorder.run(i, mediaId, tourId));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return db.prepare('SELECT id, label, image_path, alt, caption FROM tour_media WHERE tour_id = ? ORDER BY ordinal').all(tourId);
}

/** Sets one gallery image's alt text / caption. Returns the updated row, or undefined if that image is not in this tour. */
export function updateTourMediaMeta(tourId, mediaId, { alt, caption }) {
  const row = db.prepare('SELECT id FROM tour_media WHERE id = ? AND tour_id = ?').get(mediaId, tourId);
  if (!row) return undefined;
  const sets = [];
  const args = [];
  if (alt !== undefined) { sets.push('alt = ?'); args.push(alt); }
  if (caption !== undefined) { sets.push('caption = ?'); args.push(caption); }
  if (sets.length) db.prepare(`UPDATE tour_media SET ${sets.join(', ')} WHERE id = ?`).run(...args, mediaId);
  return db.prepare('SELECT id, label, image_path, alt, caption FROM tour_media WHERE id = ?').get(mediaId);
}

/** Admin view of a tour's editions: raw capacity state plus the ISO dates and a computed phase. */
export function listEditionsAdmin(tourId) {
  const today = todayIso();
  return db.prepare(
    'SELECT * FROM tour_dates WHERE tour_id = ? ORDER BY starts_on IS NULL, starts_on, id'
  ).all(tourId).map((d) => ({
    id: d.id,
    label: d.label,
    startsOn: d.starts_on,
    endsOn: d.ends_on,
    capacity: d.capacity,
    seatsTaken: d.seats_taken,
    closed: !!d.closed,
    phase: !d.starts_on ? 'undated' : isPastEdition(d, today) ? 'past' : 'upcoming'
  }));
}

export function getTourDate(id) {
  return db.prepare('SELECT * FROM tour_dates WHERE id = ?').get(id);
}

export function addTourDate(tourId, { label, capacity, startsOn = null, endsOn = null }) {
  const info = db.prepare(
    'INSERT INTO tour_dates (tour_id, label, capacity, seats_taken, closed, starts_on, ends_on) VALUES (?, ?, ?, 0, 0, ?, ?)'
  ).run(tourId, label, capacity, startsOn, endsOn);
  return db.prepare('SELECT * FROM tour_dates WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function updateTourDate(id, patch) {
  const sets = [];
  const args = [];
  if ('capacity' in patch) { sets.push('capacity = ?'); args.push(patch.capacity); }
  if ('closed' in patch) { sets.push('closed = ?'); args.push(patch.closed ? 1 : 0); }
  if ('label' in patch) { sets.push('label = ?'); args.push(patch.label); }
  if ('startsOn' in patch) { sets.push('starts_on = ?'); args.push(patch.startsOn); }
  if ('endsOn' in patch) { sets.push('ends_on = ?'); args.push(patch.endsOn); }
  if (!sets.length) return db.prepare('SELECT * FROM tour_dates WHERE id = ?').get(id);
  args.push(id);
  db.prepare(`UPDATE tour_dates SET ${sets.join(', ')} WHERE id = ?`).run(...args);
  return db.prepare('SELECT * FROM tour_dates WHERE id = ?').get(id);
}

// --- bookings ---------------------------------------------------------------

export class BookingError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/**
 * Records a pending booking. Seats are NOT reserved here — a booking created
 * but never paid for must not hold a seat forever, so capacity is only
 * checked (softly, for UX) here and actually, atomically decremented in
 * confirmBookingPayment below, at the moment ZarinPal confirms payment.
 */
export function createBooking({ userId, tourId, tourDateId, guests }) {
  const tourDate = db.prepare(
    'SELECT * FROM tour_dates WHERE id = ? AND tour_id = ?'
  ).get(tourDateId, tourId);
  if (!tourDate) throw new BookingError('date_not_found');

  const tour = db.prepare(`SELECT * FROM tours WHERE id = ? AND status = 'published'`).get(tourId);
  if (!tour) throw new BookingError('tour_not_found');
  // A tour reserved elsewhere ('external') or not reservable ('none') never takes an online booking.
  if (tour.booking_mode && tour.booking_mode !== 'online') throw new BookingError('online_booking_unavailable');

  if (isPastEdition(tourDate)) throw new BookingError('date_in_past');
  const avail = dateAvailability(tourDate.capacity, tourDate.seats_taken, tourDate.closed);
  if (avail.disabled || avail.available < guests) throw new BookingError('not_enough_seats');

  const ref = 'CHK-' + Math.floor(10000 + Math.random() * 89999);
  const total = tour.price * guests;
  const info = db.prepare(
    `INSERT INTO bookings (ref, tour_id, tour_date_id, user_id, guests, price_per_person, total, status, payment_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_payment', 'pending')`
  ).run(ref, tourId, tourDateId, userId, guests, tour.price, total);

  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function getBookingById(id) {
  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
}

export function getBookingByAuthority(authority) {
  return db.prepare('SELECT * FROM bookings WHERE zarinpal_authority = ?').get(authority);
}

/** Booking row plus the tour name needed for the ZarinPal request description. */
export function getBookingWithTourName(id) {
  return db.prepare(
    `SELECT b.*, t.name AS tourName, t.booking_mode AS tourBookingMode FROM bookings b JOIN tours t ON t.id = b.tour_id WHERE b.id = ?`
  ).get(id);
}

export function setBookingAuthority(id, authority) {
  db.prepare('UPDATE bookings SET zarinpal_authority = ? WHERE id = ?').run(authority, id);
}

/** Marks a still-pending booking as failed. A no-op if it was already resolved (idempotent). */
export function markBookingPaymentFailed(id) {
  db.prepare(`UPDATE bookings SET payment_status = 'failed' WHERE id = ? AND payment_status = 'pending'`).run(id);
  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
}

/**
 * Called once ZarinPal has confirmed payment for a booking. Idempotent: a
 * booking whose payment_status is no longer 'pending' (already paid, failed,
 * or paid_no_capacity — e.g. the callback fired twice) is returned unchanged
 * rather than reprocessed.
 *
 * Capacity is checked and reserved atomically right here, guarded by the same
 * WHERE-clause pattern createBooking used to use: if another booking already
 * exhausted the seats between request and verification, this UPDATE is a
 * no-op (changes === 0) and the booking is marked 'paid_no_capacity' instead
 * of 'confirmed' — payment succeeded but the seat could not be secured, never
 * silently double-decremented or oversold.
 */
export function confirmBookingPayment(id, { refId }) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
    if (!booking) { db.exec('COMMIT'); return { booking: null, alreadyProcessed: false }; }

    if (booking.payment_status !== 'pending') {
      db.exec('COMMIT');
      return { booking, alreadyProcessed: true };
    }

    const upd = db.prepare(
      `UPDATE tour_dates SET seats_taken = seats_taken + ?
       WHERE id = ? AND capacity - seats_taken >= ? AND closed = 0`
    ).run(booking.guests, booking.tour_date_id, booking.guests);

    if (upd.changes === 0) {
      db.prepare(
        `UPDATE bookings SET payment_status = 'paid_no_capacity', zarinpal_ref_id = ?, paid_at = datetime('now') WHERE id = ?`
      ).run(refId, id);
    } else {
      db.prepare(
        `UPDATE bookings SET payment_status = 'paid', status = 'confirmed', zarinpal_ref_id = ?, paid_at = datetime('now') WHERE id = ?`
      ).run(refId, id);
    }

    db.exec('COMMIT');
    return { booking: db.prepare('SELECT * FROM bookings WHERE id = ?').get(id), alreadyProcessed: false };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * A user's bookings, each flagged upcoming or past.
 *
 * tour_dates.label is free-text Persian display copy ("۱۲ مهر") with no
 * machine-readable date anywhere in the schema, so a real chronological split
 * is not possible -- the same limitation getHostBySlug documents. `upcoming`
 * therefore means what it can honestly mean here: the booking is not
 * cancelled, its tour is still publicly visible, and its date is still open.
 */
export function getUserBookings(userId) {
  return db.prepare(
    `SELECT b.ref, b.guests, b.total, b.status, b.payment_status AS paymentStatus, b.created_at AS createdAt,
            t.id AS tourId, t.name AS tourTitle, t.tags, t.status AS tourStatus,
            COALESCE((SELECT image_path FROM tour_media m WHERE m.tour_id = t.id AND m.image_path IS NOT NULL ORDER BY m.ordinal LIMIT 1), t.photo_path) AS coverPath,
            d.label AS dateLabel, d.starts_on AS startsOn, d.ends_on, d.closed, d.capacity, d.seats_taken AS seatsTaken
     FROM bookings b
     JOIN tours t ON t.id = b.tour_id
     JOIN tour_dates d ON d.id = b.tour_date_id
     WHERE b.user_id = ?
     ORDER BY b.created_at DESC`
  ).all(userId).map((b) => {
    const { closed, capacity, seatsTaken, tourStatus, ends_on: endsOn, ...row } = b;
    row.endsOn = endsOn;
    const stillVisible = tourStatus === 'published' || tourStatus === 'coming_soon';
    // With an ISO date the split is chronological; without one, fall back to
    // the old "still open" meaning.
    const upcoming = row.startsOn
      ? row.status !== 'cancelled' && !isPastEdition({ starts_on: row.startsOn, ends_on: endsOn })
      : row.status !== 'cancelled' && stillVisible && !closed;
    return { ...row, upcoming };
  });
}

/**
 * One booking, for the signed-in user who owns it (the result page). Another user's ref, an unknown ref
 * and a malformed ref all answer null, so a ref cannot be probed. Gateway identifiers are never included.
 */
export function getUserBookingByRef(userId, ref) {
  if (!userId || typeof ref !== 'string' || !/^CHK-\d{5}$/.test(ref)) return null;
  const b = db.prepare(
    `SELECT b.ref, b.guests, b.total, b.price_per_person AS pricePerPerson, b.status, b.payment_status AS paymentStatus, b.created_at AS createdAt,
            t.id AS tourSlug, t.name AS tourTitle, t.status AS tourStatus, t.booking_mode AS tourBookingMode,
            d.label AS dateLabel, d.starts_on AS startsOn, d.ends_on AS endsOn
     FROM bookings b JOIN tours t ON t.id = b.tour_id JOIN tour_dates d ON d.id = b.tour_date_id
     WHERE b.ref = ? AND b.user_id = ?`
  ).get(ref, userId);
  if (!b) return null;
  const { tourStatus, ...rest } = b;
  return { ...rest, tourPublic: tourStatus === 'published' || tourStatus === 'coming_soon' };
}

export function listBookingsAdmin({ paymentStatus, limit } = {}) {
  const clauses = ['1=1'];
  const params = [];
  if (paymentStatus) { clauses.push('b.payment_status = ?'); params.push(paymentStatus); }
  const cappedLimit = Math.min(Number(limit) || 50, 500);
  params.push(cappedLimit);
  return db.prepare(
    `SELECT b.id, b.ref, b.guests, b.total, b.status, b.payment_status AS paymentStatus,
            b.zarinpal_ref_id AS zarinpalRefId, b.created_at AS createdAt,
            t.id AS tourId, t.name AS tourTitle, d.label AS dateLabel, d.starts_on AS startsOn,
            u.id AS userId, u.first_name AS firstName, u.last_name AS lastName, u.phone
     FROM bookings b
     JOIN tours t ON t.id = b.tour_id
     JOIN tour_dates d ON d.id = b.tour_date_id
     JOIN users u ON u.id = b.user_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY b.created_at DESC
     LIMIT ?`
  ).all(...params);
}

export function setBookingStatus(id, status) {
  db.prepare(`UPDATE bookings SET status = ? WHERE id = ?`).run(status, id);
  return db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);
}

// --- reviews ------------------------------------------------------------

export function createReview({ tourId, userId, displayName, rating, body }) {
  const info = db.prepare(
    `INSERT INTO reviews (tour_id, user_id, display_name, rating, body, status)
     VALUES (?, ?, ?, ?, ?, 'pending')`
  ).run(tourId, userId, displayName, rating, body);
  return db.prepare('SELECT * FROM reviews WHERE id = ?').get(Number(info.lastInsertRowid));
}

export function listReviewsAdmin(status) {
  const query = status
    ? db.prepare('SELECT * FROM reviews WHERE status = ? ORDER BY created_at DESC')
    : db.prepare('SELECT * FROM reviews ORDER BY created_at DESC');
  return status ? query.all(status) : query.all();
}

export function setReviewStatus(id, status) {
  db.prepare('UPDATE reviews SET status = ? WHERE id = ?').run(status, id);
  return db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
}

export function deleteReview(id) {
  const existing = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
  if (!existing) return null;
  db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
  return existing;
}

// --- users ----------------------------------------------------------------

/** Updates the signed-in user's own name. Phone and username are not editable here. */
export function updateUserName(userId, { firstName, lastName }) {
  const info = db.prepare('UPDATE users SET first_name = ?, last_name = ? WHERE id = ?')
    .run(firstName, lastName, userId);
  if (!info.changes) return null;
  const u = db.prepare('SELECT id, phone, first_name, last_name, username, status FROM users WHERE id = ?').get(userId);
  return { id: u.id, phone: u.phone, firstName: u.first_name, lastName: u.last_name, username: u.username, status: u.status };
}

/** The reviews this account has written, with the tour they belong to. */
export function listUserReviews(userId) {
  return db.prepare(
    `SELECT r.id, r.rating, r.body, r.status, r.created_at AS createdAt, t.name AS tourTitle, t.id AS tourId
     FROM reviews r JOIN tours t ON t.id = r.tour_id
     WHERE r.user_id = ? ORDER BY r.created_at DESC`
  ).all(userId);
}

export function listUsersAdmin() {
  return db.prepare(
    'SELECT id, phone, first_name AS firstName, last_name AS lastName, username, status, created_at AS createdAt FROM users ORDER BY created_at DESC'
  ).all();
}

// --- hosts (organizers) ---------------------------------------------------

// The only host shape that ever reaches a public response. contact_phone and
// user_id are internal and are deliberately absent; `verified` is exposed as
// a boolean so the timestamp itself stays internal too.
/**
 * Rounds a coordinate to ~1 km before it leaves the server.
 *
 * A place is very often someone's home. The exact pin is useful to an admin
 * (and to a guest who has already booked, later), but publishing it on an
 * open page hands a street address to anyone who asks the API. Two decimals
 * is enough to put the map on the right valley and not enough to find the
 * front door.
 */
export function approxCoord(value) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  return Math.round(Number(value) * 100) / 100;
}

function parseAmenities(raw) {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function publicHostFields(h) {
  const base = {
    slug: h.slug,
    kind: h.kind === 'place' ? 'place' : 'person',
    displayName: h.display_name,
    photoPath: h.photo_path,
    expertise: h.expertise,
    verified: !!h.verified_at
  };
  // A person has no region, no amenities and no coordinates, so those keys
  // are absent rather than null -- there is nothing for them to mean.
  if (base.kind !== 'place') return base;
  const lat = approxCoord(h.latitude);
  const lng = approxCoord(h.longitude);
  return {
    ...base,
    region: h.region,
    lodgingType: h.lodging_type,
    amenities: parseAmenities(h.amenities),
    // Deliberately named "approximate": the only coordinates that ever cross
    // this boundary are the rounded ones, and the shape says so.
    approximateLocation: (lat == null || lng == null) ? null : { lat, lng }
  };
}

function adminHostFields(h) {
  return {
    id: h.id,
    slug: h.slug,
    kind: h.kind === 'place' ? 'place' : 'person',
    displayName: h.display_name,
    photoPath: h.photo_path,
    bio: h.bio,
    expertise: h.expertise,
    instagramHandle: h.instagram_handle,
    contactPhone: h.contact_phone,
    userId: h.user_id,
    owner: h.user_id ? ownerSummary(h.user_id) : null,
    region: h.region,
    regionKey: h.region_key,
    lodgingType: h.lodging_type,
    amenities: parseAmenities(h.amenities),
    latitude: h.latitude,
    longitude: h.longitude,
    ...matchingFields(h),
    media: hostMedia(h.id),
    status: h.status,
    verified: !!h.verified_at,
    verifiedAt: h.verified_at,
    createdAt: h.created_at,
    updatedAt: h.updated_at
  };
}

/**
 * The extra partner-panel fields. Shown to admins and to the profile's own
 * owner; publicHostFields() builds its output key by key and never spreads
 * this, so none of it can leak into a public response.
 */
function matchingFields(h) {
  return {
    credentials: h.credentials,
    credentialsPublic: !!h.credentials_public,
    seekingPlaceTypes: parseAmenities(h.seeking_place_types),
    capacityGuests: h.capacity_guests,
    houseRules: h.house_rules,
    acceptsExperienceTypes: parseAmenities(h.accepts_experience_types)
  };
}
const jsonList = (v) => (v && v.length ? JSON.stringify(v) : null);

/** Admin-only: who owns this profile. Never reaches a public response. */
function ownerSummary(userId) {
  const u = db.prepare('SELECT id, phone, first_name, last_name FROM users WHERE id = ?').get(userId);
  if (!u) return null;
  return { id: u.id, phone: u.phone, firstName: u.first_name, lastName: u.last_name };
}

export function hostMedia(hostId) {
  return db.prepare(
    'SELECT id, path AS photoPath, caption, alt, sort_order AS sortOrder FROM host_media WHERE host_id = ? ORDER BY sort_order, id'
  ).all(hostId);
}

/**
 * Replaces a profile's whole gallery in one transaction -- same replace-all
 * contract as setTourHosts, for the same reason: the admin edits a list and
 * saves it once, and a half-written gallery must never be visible.
 *
 * Files whose rows disappear are unlinked only when nothing else references
 * them (another gallery row, or any profile photo), so re-adding the same
 * image elsewhere can never delete it out from under that other use.
 */
/** Writes the gallery rows; the caller owns the transaction. Returns the paths that were replaced. */
function writeHostMedia(hostId, items) {
  const before = db.prepare('SELECT path FROM host_media WHERE host_id = ?').all(hostId).map((r) => r.path);
  const ins = db.prepare('INSERT INTO host_media (host_id, path, caption, alt, sort_order) VALUES (?, ?, ?, ?, ?)');
  db.prepare('DELETE FROM host_media WHERE host_id = ?').run(hostId);
  items.forEach((it, i) => ins.run(hostId, it.photoPath, it.caption || null, it.alt || null, i));
  return before;
}

/** Unlinks files that lost their last reference (gallery row or profile photo). */
function deleteOrphanedMedia(before, items, deleteFile) {
  if (typeof deleteFile !== 'function') return;
  const kept = new Set(items.map((it) => it.photoPath));
  for (const path of before) {
    if (kept.has(path)) continue;
    const stillUsed = db.prepare('SELECT 1 FROM host_media WHERE path = ?').get(path)
      || db.prepare('SELECT 1 FROM hosts WHERE photo_path = ?').get(path);
    if (!stillUsed) deleteFile(path);
  }
}

export function setHostMedia(hostId, items, deleteFile) {
  let before;
  db.exec('BEGIN');
  try {
    before = writeHostMedia(hostId, items);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  deleteOrphanedMedia(before, items, deleteFile);
  return hostMedia(hostId);
}

/**
 * Active partners for a tour: the venue first, then the lead, then co-hosts.
 *
 * The frontend splits this one array into "محل برگزاری" and "برگزارکنندگان"
 * by role, so the order here is the order those two blocks read in.
 */
export function tourHostsPublic(tourId) {
  return db.prepare(
    `SELECT h.*, th.role, th.role_label FROM tour_hosts th
     JOIN hosts h ON h.id = th.host_id
     WHERE th.tour_id = ? AND h.status = 'active'
     ORDER BY CASE th.role WHEN 'venue' THEN 0 WHEN 'lead' THEN 1 ELSE 2 END, th.sort_order, h.id`
  ).all(tourId).map((h) => ({ ...publicHostFields(h), role: h.role, roleLabel: h.role_label || null }));
}

/**
 * Public host profile, or null when the slug doesn't exist or isn't active.
 *
 * Tours are split upcoming/past on bookability, not on a calendar date:
 * tour_dates.label is free-text Persian display copy ("۱۲ مهر") with no
 * machine-readable date anywhere in the schema, so a real chronological
 * split isn't possible yet. A tour counts as upcoming while it is publicly
 * visible and still has at least one open date; everything else the host is
 * linked to shows as past.
 */
export function getHostBySlug(slug) {
  const h = db.prepare(`SELECT * FROM hosts WHERE slug = ? AND status = 'active'`).get(slug);
  if (!h) return null;

  const linked = db.prepare(
    `SELECT t.*, th.role FROM tour_hosts th
     JOIN tours t ON t.id = th.tour_id
     WHERE th.host_id = ?
     ORDER BY t.ordinal`
  ).all(h.id);

  const upcoming = [];
  const past = [];
  for (const t of linked) {
    const publiclyVisible = t.status === 'published' || t.status === 'coming_soon';
    const dates = t.status === 'published' ? tourDates(t.id) : [];
    const bookable = dates.some((d) => !d.disabled);
    // Same key names as the cards in listTours(), so the frontend renders a
    // host's tours with the card it already has instead of a parallel shape.
    const entry = {
      id: t.id,
      name: t.name,
      tags: t.tags,
      duration: t.duration,
      comingSoon: t.status === 'coming_soon',
      photoPath: t.photo_path,
      status: t.status,
      priceLine: formatPriceLine(t.price),
      date: (t.day_label && t.month_label) ? { day: t.day_label, month: t.month_label } : null,
      dates: dates.map((d) => ({ label: d.label, status: d.status, disabled: d.disabled }))
    };
    if (publiclyVisible && (bookable || t.status === 'coming_soon')) upcoming.push(entry);
    else if (publiclyVisible) past.push(entry);
  }

  // Only genuine, published customer reviews count. user_id IS NOT NULL is
  // defence in depth: seeded rows (the fabricated ones removed in d0b158c)
  // had no user, and nothing that isn't tied to a real account should ever
  // be presented as social proof for an organizer.
  const reviews = db.prepare(
    `SELECT r.display_name AS displayName, r.rating, r.body, r.created_at AS createdAt, t.name AS tourTitle
     FROM reviews r
     JOIN tour_hosts th ON th.tour_id = r.tour_id
     JOIN tours t ON t.id = r.tour_id
     WHERE th.host_id = ? AND r.status = 'published' AND r.user_id IS NOT NULL
     ORDER BY r.created_at DESC LIMIT 50`
  ).all(h.id);

  const summary = db.prepare(
    `SELECT COUNT(*) AS count, AVG(r.rating) AS average
     FROM reviews r
     JOIN tour_hosts th ON th.tour_id = r.tour_id
     WHERE th.host_id = ? AND r.status = 'published' AND r.user_id IS NOT NULL`
  ).get(h.id);

  return {
    ...publicHostFields(h),
    bio: h.bio,
    instagramHandle: h.instagram_handle,
    // Every gallery path was validated against the /images/... shape before
    // it was stored, so these are safe to put straight into an <img src>.
    gallery: hostMedia(h.id).map((m) => ({ photoPath: m.photoPath, caption: m.caption })),
    tours: { upcoming, past },
    reviews,
    reviewSummary: {
      count: summary.count,
      average: summary.count ? Math.round(summary.average * 10) / 10 : null
    }
  };
}

export function hostSlugExists(slug) {
  return !!db.prepare('SELECT 1 FROM hosts WHERE slug = ?').get(slug);
}

export function listHostsAdmin() {
  return db.prepare('SELECT * FROM hosts ORDER BY display_name').all().map(adminHostFields);
}

export function getHostAdmin(id) {
  const h = db.prepare('SELECT * FROM hosts WHERE id = ?').get(id);
  return h ? adminHostFields(h) : null;
}

export function createHost(v) {
  const info = db.prepare(
    `INSERT INTO hosts (slug, kind, display_name, photo_path, bio, expertise, instagram_handle, contact_phone,
                        user_id, region, lodging_type, amenities, latitude, longitude, status, verified_at,
                        credentials, seeking_place_types, capacity_guests, house_rules, accepts_experience_types, region_key, credentials_public)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(v.slug, v.kind || 'person', v.displayName, v.photoPath, v.bio, v.expertise, v.instagramHandle,
    v.contactPhone, v.userId ?? null, v.region ?? null, v.lodgingType ?? null,
    v.amenities ? JSON.stringify(v.amenities) : null, v.latitude ?? null, v.longitude ?? null,
    v.status || 'hidden', v.verified ? new Date().toISOString() : null,
    v.credentials ?? null, jsonList(v.seekingPlaceTypes), v.capacityGuests ?? null, v.houseRules ?? null,
    jsonList(v.acceptsExperienceTypes), v.regionKey ?? null, v.credentialsPublic ? 1 : 0);
  return getHostAdmin(Number(info.lastInsertRowid));
}

const keep = (next, prev) => (next === undefined ? prev : next);

export function updateHost(id, v) {
  const existing = db.prepare('SELECT * FROM hosts WHERE id = ?').get(id);
  if (!existing) return null;
  // Toggling `verified` on stamps the time it was granted; toggling it off
  // clears it. An already-verified host keeps its original timestamp.
  const verifiedAt = v.verified ? (existing.verified_at || new Date().toISOString()) : null;
  // `kind` is not in this list on purpose: it is fixed at create time, like
  // the slug. Flipping a live person profile into a place (or back) would
  // strand whichever set of fields the other kind does not use, and would
  // silently change what a tour that links to it is claiming.
  db.prepare(
    `UPDATE hosts SET display_name = ?, photo_path = ?, bio = ?, expertise = ?, instagram_handle = ?,
       contact_phone = ?, region = ?, lodging_type = ?, amenities = ?, latitude = ?, longitude = ?,
       status = ?, verified_at = ?, credentials = ?, seeking_place_types = ?, capacity_guests = ?,
       house_rules = ?, accepts_experience_types = ?, region_key = ?, credentials_public = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(v.displayName, v.photoPath, v.bio, v.expertise, v.instagramHandle, v.contactPhone,
    v.region ?? null, v.lodgingType ?? null, v.amenities ? JSON.stringify(v.amenities) : null,
    v.latitude ?? null, v.longitude ?? null, v.status, verifiedAt,
    // An absent key (older admin page) keeps what is stored instead of wiping it.
    keep(v.credentials, existing.credentials),
    v.seekingPlaceTypes === undefined ? existing.seeking_place_types : jsonList(v.seekingPlaceTypes),
    keep(v.capacityGuests, existing.capacity_guests),
    keep(v.houseRules, existing.house_rules),
    v.acceptsExperienceTypes === undefined ? existing.accepts_experience_types : jsonList(v.acceptsExperienceTypes),
    keep(v.regionKey, existing.region_key),
    v.credentialsPublic === undefined ? existing.credentials_public : (v.credentialsPublic ? 1 : 0),
    id);
  return getHostAdmin(id);
}

/** Replaces a tour's whole host list in one transaction. */
export function setTourHosts(tourId, entries) {
  const del = db.prepare('DELETE FROM tour_hosts WHERE tour_id = ?');
  const ins = db.prepare('INSERT INTO tour_hosts (tour_id, host_id, role, sort_order, role_label) VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  try {
    del.run(tourId);
    entries.forEach((e, i) => ins.run(tourId, e.hostId, e.role, e.sortOrder ?? i, e.roleLabel || null));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return tourHostsAdmin(tourId);
}

/** kind + status for a set of host ids, keyed by id — used to police tour_hosts roles. */
export function hostKindsById(ids) {
  const out = new Map();
  const get = db.prepare('SELECT id, kind, status FROM hosts WHERE id = ?');
  for (const id of ids) {
    const row = get.get(id);
    if (row) out.set(id, { kind: row.kind === 'place' ? 'place' : 'person', status: row.status });
  }
  return out;
}

export function tourHostsAdmin(tourId) {
  return db.prepare(
    `SELECT h.id AS hostId, h.slug, h.display_name AS displayName, h.kind, h.status,
            th.role, th.sort_order AS sortOrder, th.role_label AS roleLabel
     FROM tour_hosts th JOIN hosts h ON h.id = th.host_id
     WHERE th.tour_id = ?
     ORDER BY CASE th.role WHEN 'venue' THEN 0 WHEN 'lead' THEN 1 ELSE 2 END, th.sort_order, h.id`
  ).all(tourId);
}

// --- host applications ----------------------------------------------------

/** How many applications this account still has waiting for a decision. */
export function pendingApplicationCount(userId) {
  return db.prepare(
    `SELECT COUNT(*) AS n FROM host_applications WHERE user_id = ? AND status = 'pending'`
  ).get(userId).n;
}

export function createHostApplication(v, ipHash) {
  const info = db.prepare(
    `INSERT INTO host_applications (user_id, kind, full_name, instagram_handle, expertise,
                                    region, lodging_type, description, ip_hash, capacity_guests)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(v.userId, v.kind, v.fullName, v.instagramHandle, v.expertise ?? null,
    v.region ?? null, v.lodgingType ?? null, v.description, ipHash, v.capacityGuests ?? null);
  return Number(info.lastInsertRowid);
}

// Admin view of an application. The applicant's name and phone are read from
// their account rather than stored on the row, so a user who corrects their
// phone number does not leave a stale one in the admin queue.
function applicationFields(a) {
  const owner = a.user_id ? ownerSummary(a.user_id) : null;
  return {
    id: a.id,
    kind: a.kind === 'place' ? 'place' : 'person',
    fullName: a.full_name,
    userId: a.user_id,
    applicant: owner,
    // Legacy rows (submitted before accounts were required) carry their own
    // phone; new ones take it from the account.
    phone: owner ? owner.phone : a.phone,
    instagramHandle: a.instagram_handle,
    expertise: a.expertise,
    region: a.region,
    lodgingType: a.lodging_type,
    capacityGuests: a.capacity_guests,
    description: a.description,
    status: a.status,
    adminNote: a.admin_note,
    hostId: a.host_id,
    createdAt: a.created_at,
    reviewedAt: a.reviewed_at
  };
}

// --- the signed-in user's own partner data --------------------------------
//
// Both of these take the user id from the session and nothing else: there is
// no route that accepts a user id from the client, so one account can never
// read another's applications or profiles.

/** What this account has applied for. Internal admin notes are not included. */
export function listUserApplications(userId) {
  return db.prepare(
    'SELECT * FROM host_applications WHERE user_id = ? ORDER BY created_at DESC'
  ).all(userId).map((a) => ({
    id: a.id,
    kind: a.kind === 'place' ? 'place' : 'person',
    name: a.full_name,
    status: a.status,
    createdAt: a.created_at,
    reviewedAt: a.reviewed_at
  }));
}

/** The profiles this account owns. A hidden one has no public URL yet. */
export function listUserProfiles(userId) {
  return db.prepare(
    'SELECT * FROM hosts WHERE user_id = ? ORDER BY created_at DESC'
  ).all(userId).map((h) => ({
    slug: h.slug,
    kind: h.kind === 'place' ? 'place' : 'person',
    displayName: h.display_name,
    status: h.status,
    verified: !!h.verified_at,
    photoPath: h.photo_path
  }));
}

export function listHostApplications(status) {
  const rows = status
    ? db.prepare('SELECT * FROM host_applications WHERE status = ? ORDER BY created_at DESC').all(status)
    : db.prepare(
      `SELECT * FROM host_applications
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC`
    ).all();
  return rows.map(applicationFields);
}

export function getHostApplication(id) {
  const a = db.prepare('SELECT * FROM host_applications WHERE id = ?').get(id);
  return a ? applicationFields(a) : null;
}

/**
 * Approves an application: creates the hosts row (hidden, prefilled from what
 * was submitted) and links it back, in one transaction. The admin completes
 * the profile and flips it to active afterwards.
 */
export function approveHostApplication(id, slug) {
  db.exec('BEGIN');
  try {
    const a = db.prepare(`SELECT * FROM host_applications WHERE id = ? AND status = 'pending'`).get(id);
    if (!a) { db.exec('ROLLBACK'); return { ok: false, error: 'not_pending' }; }
    if (db.prepare('SELECT 1 FROM hosts WHERE slug = ?').get(slug)) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'slug_taken' };
    }
    // The new profile is owned by the account that applied, and its contact
    // phone comes from that account -- not from anything typed into the form.
    const owner = a.user_id
      ? db.prepare('SELECT phone FROM users WHERE id = ?').get(a.user_id)
      : null;
    const info = db.prepare(
      `INSERT INTO hosts (slug, kind, display_name, expertise, instagram_handle, contact_phone,
                          user_id, region, lodging_type, capacity_guests, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'hidden')`
    ).run(slug, a.kind || 'person', a.full_name, a.expertise, a.instagram_handle,
      owner ? owner.phone : a.phone, a.user_id, a.region, a.lodging_type, a.capacity_guests ?? null);
    const hostId = Number(info.lastInsertRowid);
    db.prepare(
      `UPDATE host_applications SET status = 'approved', host_id = ?, reviewed_at = datetime('now') WHERE id = ?`
    ).run(hostId, id);
    db.exec('COMMIT');
    return { ok: true, hostId };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function rejectHostApplication(id, adminNote) {
  const a = db.prepare(`SELECT * FROM host_applications WHERE id = ? AND status = 'pending'`).get(id);
  if (!a) return null;
  db.prepare(
    `UPDATE host_applications SET status = 'rejected', admin_note = ?, reviewed_at = datetime('now') WHERE id = ?`
  ).run(adminNote || null, id);
  return getHostApplication(id);
}

// --- partner panel -----------------------------------------------------------
//
// Everything below is scoped by an owned host row: callers resolve the host
// with ownedHost(userId, slug) FIRST (user id comes from the session, never
// the client) and only then pass its id on. A non-owner gets null from it,
// which the API turns into the same 404 an unknown slug gets.

const parseJson = (raw, fallback) => {
  try { return JSON.parse(raw); } catch { return fallback; }
};

/** The host with this slug, only if `userId` owns it. Otherwise null. */
export function ownedHost(userId, slug) {
  if (!userId || typeof slug !== 'string') return null;
  return db.prepare('SELECT * FROM hosts WHERE slug = ? AND user_id = ?').get(slug, userId) || null;
}

/** What the revision payload is compared against: the same keys, from the live row. */
export function revisionSnapshot(h) {
  const base = {
    displayName: h.display_name,
    bio: h.bio,
    photoPath: h.photo_path,
    instagramHandle: h.instagram_handle
  };
  if (h.kind === 'place') {
    return {
      ...base,
      region: h.region,
      lodgingType: h.lodging_type,
      amenities: parseAmenities(h.amenities).length ? parseAmenities(h.amenities) : null,
      capacityGuests: h.capacity_guests,
      houseRules: h.house_rules,
      acceptsExperienceTypes: parseAmenities(h.accepts_experience_types).length ? parseAmenities(h.accepts_experience_types) : null,
      latitude: h.latitude,
      longitude: h.longitude,
      media: hostMedia(h.id).map((m) => ({ photoPath: m.photoPath, caption: m.caption, alt: m.alt }))
    };
  }
  return {
    ...base,
    expertise: h.expertise,
    credentials: h.credentials,
    credentialsPublic: !!h.credentials_public,
    seekingPlaceTypes: parseAmenities(h.seeking_place_types).length ? parseAmenities(h.seeking_place_types) : null
  };
}

/** Every image path currently stored for a profile (photo + gallery). */
export function currentHostPaths(h) {
  const out = new Set(hostMedia(h.id).map((m) => m.photoPath));
  if (h.photo_path) out.add(h.photo_path);
  return out;
}

function revisionRow(r) {
  return {
    id: r.id,
    status: r.status,
    payload: parseJson(r.payload, {}),
    adminNote: r.admin_note,
    createdAt: r.created_at,
    reviewedAt: r.reviewed_at
  };
}

/** Owner's own view of a profile: includes their phone and exact pin, plus any pending edit. */
export function partnerProfileView(h) {
  const pending = db.prepare(`SELECT * FROM host_revisions WHERE host_id = ? AND status = 'pending'`).get(h.id);
  const last = db.prepare(
    `SELECT * FROM host_revisions WHERE host_id = ? AND status != 'pending' ORDER BY id DESC LIMIT 1`
  ).get(h.id);
  return {
    profile: {
      slug: h.slug,
      kind: h.kind === 'place' ? 'place' : 'person',
      displayName: h.display_name,
      photoPath: h.photo_path,
      bio: h.bio,
      expertise: h.expertise,
      instagramHandle: h.instagram_handle,
      contactPhone: h.contact_phone,
      region: h.region,
      lodgingType: h.lodging_type,
      amenities: parseAmenities(h.amenities),
      latitude: h.latitude,
      longitude: h.longitude,
      ...matchingFields(h),
      media: hostMedia(h.id),
      status: h.status,
      verified: !!h.verified_at
    },
    pendingRevision: pending ? revisionRow(pending) : null,
    lastReview: last ? { status: last.status, adminNote: last.admin_note, reviewedAt: last.reviewed_at } : null
  };
}

export function listPartnerProfiles(userId) {
  return db.prepare(
    `SELECT h.*, (SELECT COUNT(*) FROM host_revisions r WHERE r.host_id = h.id AND r.status = 'pending') AS pending_n
     FROM hosts h WHERE h.user_id = ? ORDER BY h.created_at DESC`
  ).all(userId).map((h) => ({
    slug: h.slug,
    kind: h.kind === 'place' ? 'place' : 'person',
    displayName: h.display_name,
    status: h.status,
    verified: !!h.verified_at,
    photoPath: h.photo_path,
    hasPendingRevision: h.pending_n > 0
  }));
}

const pendingPathsOf = (slug, payload) => {
  const out = new Set();
  const prefix = `/images/host-${slug}/pending/`;
  const add = (p) => { if (typeof p === 'string' && p.startsWith(prefix)) out.add(p); };
  add(payload.photoPath);
  (payload.media || []).forEach((m) => add(m.photoPath));
  return out;
};

/**
 * Stores an owner's edit as the profile's one pending revision, replacing any
 * earlier pending one. `hosts` is never touched here. Pending files the old
 * revision referenced and the new one does not are deleted.
 */
export function submitRevision(host, userId, payload, deleteFile) {
  let oldPaths = new Set();
  let id;
  db.exec('BEGIN');
  try {
    const old = db.prepare(`SELECT * FROM host_revisions WHERE host_id = ? AND status = 'pending'`).get(host.id);
    if (old) {
      oldPaths = pendingPathsOf(host.slug, parseJson(old.payload, {}));
      db.prepare('DELETE FROM host_revisions WHERE id = ?').run(old.id);
    }
    id = Number(db.prepare(
      'INSERT INTO host_revisions (host_id, user_id, payload) VALUES (?, ?, ?)'
    ).run(host.id, userId, JSON.stringify(payload)).lastInsertRowid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const keep = pendingPathsOf(host.slug, payload);
  for (const p of oldPaths) if (!keep.has(p)) deleteFile(p);
  return revisionRow(db.prepare('SELECT * FROM host_revisions WHERE id = ?').get(id));
}

/** Removes the host's pending revision (and its pending files). True if there was one. */
export function withdrawRevision(host, deleteFile) {
  const old = db.prepare(`SELECT * FROM host_revisions WHERE host_id = ? AND status = 'pending'`).get(host.id);
  if (!old) return false;
  db.prepare('DELETE FROM host_revisions WHERE id = ?').run(old.id);
  for (const p of pendingPathsOf(host.slug, parseJson(old.payload, {}))) deleteFile(p);
  return true;
}

/**
 * Applies a pending revision to its host in ONE transaction. Pending uploads
 * are moved to the live folder first (ops.movePending) and the payload's
 * paths rewritten, so the rows that go live already point at final files.
 * Returns null if the revision is not pending.
 */
export function approveRevision(id, ops) {
  const rev = db.prepare(`SELECT * FROM host_revisions WHERE id = ? AND status = 'pending'`).get(id);
  if (!rev) return null;
  const host = db.prepare('SELECT * FROM hosts WHERE id = ?').get(rev.host_id);
  const payload = parseJson(rev.payload, {});
  const prefix = `/images/host-${host.slug}/pending/`;
  const moved = new Map();
  const live = (p) => {
    if (typeof p !== 'string' || !p.startsWith(prefix)) return p;
    if (!moved.has(p)) moved.set(p, ops.movePending(p));
    return moved.get(p);
  };
  const photoPath = live(payload.photoPath) || null;
  const media = payload.media ? payload.media.map((m) => ({ photoPath: live(m.photoPath), caption: m.caption, alt: m.alt })) : null;

  const oldPhoto = host.photo_path;
  let before = [];
  db.exec('BEGIN');
  try {
    if (host.kind === 'place') {
      db.prepare(
        `UPDATE hosts SET display_name = ?, bio = ?, photo_path = ?, instagram_handle = ?, region = ?, lodging_type = ?,
           amenities = ?, capacity_guests = ?, house_rules = ?, accepts_experience_types = ?, latitude = ?, longitude = ?,
           updated_at = datetime('now') WHERE id = ?`
      ).run(payload.displayName, payload.bio ?? null, photoPath, payload.instagramHandle ?? null,
        payload.region ?? null, payload.lodgingType ?? null, jsonList(payload.amenities),
        payload.capacityGuests ?? null, payload.houseRules ?? null, jsonList(payload.acceptsExperienceTypes),
        payload.latitude ?? null, payload.longitude ?? null, host.id);
      if (media) before = writeHostMedia(host.id, media);
    } else {
      db.prepare(
        `UPDATE hosts SET display_name = ?, bio = ?, photo_path = ?, instagram_handle = ?, expertise = ?,
           credentials = ?, credentials_public = ?, seeking_place_types = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(payload.displayName, payload.bio ?? null, photoPath, payload.instagramHandle ?? null,
        payload.expertise ?? null, payload.credentials ?? null, payload.credentialsPublic ? 1 : 0, jsonList(payload.seekingPlaceTypes), host.id);
    }
    db.prepare(
      `UPDATE host_revisions SET status = 'approved', reviewed_at = datetime('now'), payload = ? WHERE id = ?`
    ).run(JSON.stringify({ ...payload, photoPath, ...(media ? { media } : {}) }), id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  if (media) deleteOrphanedMedia(before, media, ops.deleteFile);
  if (oldPhoto && oldPhoto !== photoPath) deleteOrphanedMedia([oldPhoto], media || [], ops.deleteFile);
  return getHostAdmin(host.id);
}

export function rejectRevision(id, adminNote, deleteFile) {
  const rev = db.prepare(`SELECT * FROM host_revisions WHERE id = ? AND status = 'pending'`).get(id);
  if (!rev) return false;
  const host = db.prepare('SELECT slug FROM hosts WHERE id = ?').get(rev.host_id);
  db.prepare(
    `UPDATE host_revisions SET status = 'rejected', admin_note = ?, reviewed_at = datetime('now') WHERE id = ?`
  ).run(adminNote || null, id);
  for (const p of pendingPathsOf(host.slug, parseJson(rev.payload, {}))) deleteFile(p);
  return true;
}

/** Admin queue: each row carries the proposal and the live values to diff against. */
export function listRevisionsAdmin(status) {
  const rows = status
    ? db.prepare('SELECT * FROM host_revisions WHERE status = ? ORDER BY created_at DESC').all(status)
    : db.prepare(`SELECT * FROM host_revisions ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 200`).all();
  return rows.map((r) => {
    const h = db.prepare('SELECT * FROM hosts WHERE id = ?').get(r.host_id);
    return {
      ...revisionRow(r),
      host: { id: h.id, slug: h.slug, kind: h.kind, displayName: h.display_name },
      owner: r.user_id ? ownerSummary(r.user_id) : null,
      current: revisionSnapshot(h)
    };
  });
}

export function pendingRevisionCount() {
  return db.prepare(`SELECT COUNT(*) AS n FROM host_revisions WHERE status = 'pending'`).get().n;
}

/**
 * Tours this profile is linked to, with their editions and booking counts.
 * Counts only -- no traveler identity of any kind is read here.
 */
export function partnerExperiences(host) {
  const today = todayIso();
  const tours = db.prepare(
    `SELECT t.id, t.name, t.status, th.role FROM tour_hosts th JOIN tours t ON t.id = th.tour_id
     WHERE th.host_id = ? ORDER BY t.ordinal`
  ).all(host.id);
  return tours.map((t) => {
    const editions = db.prepare('SELECT * FROM tour_dates WHERE tour_id = ? ORDER BY starts_on IS NULL, starts_on, id').all(t.id)
      .map((d) => {
        const c = db.prepare(
          `SELECT COUNT(*) AS bookings, COALESCE(SUM(guests), 0) AS guests FROM bookings
           WHERE tour_date_id = ? AND status = 'confirmed'`
        ).get(d.id);
        return {
          label: d.label,
          startsOn: d.starts_on,
          endsOn: d.ends_on,
          phase: !d.starts_on ? 'undated' : isPastEdition(d, today) ? 'past' : 'upcoming',
          bookings: c.bookings,
          guests: c.guests
        };
      });
    return { tourId: t.id, name: t.name, tourStatus: t.status, role: t.role, editions };
  });
}

// --- experience proposals ----------------------------------------------------

export function openProposalCount(userId) {
  return db.prepare(`SELECT COUNT(*) AS n FROM experience_proposals WHERE user_id = ? AND status = 'new'`).get(userId).n;
}

export function createProposal(userId, hostId, v) {
  const info = db.prepare(
    `INSERT INTO experience_proposals (user_id, host_id, title, description, preferred_months, wanted_counterpart_kind)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, hostId, v.title, v.description, v.preferredMonths, v.wantedCounterpartKind);
  return Number(info.lastInsertRowid);
}

function proposalFields(p, withAdmin) {
  const h = db.prepare('SELECT id, slug, display_name, kind FROM hosts WHERE id = ?').get(p.host_id);
  const out = {
    id: p.id,
    title: p.title,
    description: p.description,
    preferredMonths: p.preferred_months,
    wantedCounterpartKind: p.wanted_counterpart_kind,
    status: p.status,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    host: h ? { slug: h.slug, displayName: h.display_name, kind: h.kind } : null
  };
  if (withAdmin) {
    out.adminNote = p.admin_note;
    out.owner = p.user_id ? ownerSummary(p.user_id) : null;
  }
  return out;
}

/** Owner view: their own proposals and status; the admin note stays internal. */
export function listUserProposals(userId) {
  return db.prepare('SELECT * FROM experience_proposals WHERE user_id = ? ORDER BY id DESC').all(userId)
    .map((p) => proposalFields(p, false));
}

export function listProposalsAdmin(status) {
  const rows = status
    ? db.prepare('SELECT * FROM experience_proposals WHERE status = ? ORDER BY id DESC').all(status)
    : db.prepare('SELECT * FROM experience_proposals ORDER BY id DESC LIMIT 300').all();
  return rows.map((p) => proposalFields(p, true));
}

export function updateProposalAdmin(id, { status, adminNote }) {
  const p = db.prepare('SELECT * FROM experience_proposals WHERE id = ?').get(id);
  if (!p) return null;
  db.prepare(
    `UPDATE experience_proposals SET status = ?, admin_note = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(status ?? p.status, adminNote === undefined ? p.admin_note : adminNote, id);
  return proposalFields(db.prepare('SELECT * FROM experience_proposals WHERE id = ?').get(id), true);
}

// --- categories -----------------------------------------------------------

function categoryRow(c) {
  return {
    id: c.id,
    slug: c.slug,
    label: c.label,
    description: c.description ?? null,
    sortOrder: c.sort_order,
    visible: !!c.visible,
    createdAt: c.created_at,
    updatedAt: c.updated_at
  };
}

export function listCategories() {
  return db.prepare('SELECT * FROM categories ORDER BY sort_order, id').all().map(categoryRow);
}

export function getCategoryBySlug(slug) {
  const c = db.prepare('SELECT * FROM categories WHERE slug = ?').get(slug);
  return c ? categoryRow(c) : null;
}

export function getCategoryById(id) {
  const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
  return c ? categoryRow(c) : null;
}

/** Returns counts of public, draft, and tours with an open date per category slug. */
export function categoryCountsBySlug() {
  const today = todayIso();
  const rows = db.prepare(
    `SELECT c.slug,
       SUM(CASE WHEN t.status IN ('published','coming_soon') THEN 1 ELSE 0 END) AS publicCount,
       SUM(CASE WHEN t.status = 'draft' THEN 1 ELSE 0 END) AS draftCount,
       SUM(CASE WHEN t.status = 'published'
             AND EXISTS (SELECT 1 FROM tour_dates d WHERE d.tour_id = t.id AND d.closed = 0
                           AND (d.starts_on IS NULL OR d.starts_on >= ?)) THEN 1 ELSE 0 END) AS openCount
     FROM categories c LEFT JOIN tours t ON t.category_id = c.id
     GROUP BY c.id`
  ).all(today);
  const out = {};
  for (const r of rows) out[r.slug] = { publicCount: r.publicCount, draftCount: r.draftCount, openCount: r.openCount };
  return out;
}

export function tourCountByCategory(categoryId) {
  return db.prepare('SELECT COUNT(*) AS n FROM tours WHERE category_id = ?').get(categoryId).n;
}

export function createCategory({ slug, label, description, sortOrder, visible }) {
  if (db.prepare('SELECT 1 FROM categories WHERE slug = ?').get(slug)) return null;
  const info = db.prepare(
    `INSERT INTO categories (slug, label, description, sort_order, visible) VALUES (?, ?, ?, ?, ?)`
  ).run(slug, label, description ?? null, sortOrder ?? 0, visible !== false ? 1 : 0);
  return getCategoryById(Number(info.lastInsertRowid));
}

export function updateCategory(id, { label, description, visible, sortOrder }) {
  if (!getCategoryById(id)) return null;
  const sets = [];
  const args = [];
  if (label !== undefined) { sets.push('label = ?'); args.push(label); }
  if (description !== undefined) { sets.push('description = ?'); args.push(description ?? null); }
  if (visible !== undefined) { sets.push('visible = ?'); args.push(visible ? 1 : 0); }
  if (sortOrder !== undefined) { sets.push('sort_order = ?'); args.push(sortOrder); }
  if (!sets.length) return getCategoryById(id);
  sets.push("updated_at = datetime('now')");
  db.prepare(`UPDATE categories SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
  return getCategoryById(id);
}

export function deleteCategory(id) {
  const count = tourCountByCategory(id);
  if (count > 0) return { ok: false, count };
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  return { ok: true };
}

/** Reassigns sort_order to match orderedIds. */
export function reorderCategories(orderedIds) {
  db.exec('BEGIN');
  try {
    const upd = db.prepare('UPDATE categories SET sort_order = ? WHERE id = ?');
    orderedIds.forEach((id, i) => upd.run(i, id));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Admin list: tours with category info and next-open-date. */
export function listToursAdminWithCategories() {
  const today = todayIso();
  const rows = db.prepare(
    `SELECT t.*, c.slug AS cat_slug, c.label AS cat_label,
       (SELECT MIN(d.starts_on) FROM tour_dates d WHERE d.tour_id = t.id AND d.closed = 0 AND d.starts_on >= ?) AS next_date
     FROM tours t LEFT JOIN categories c ON c.id = t.category_id
     ORDER BY t.ordinal, t.created_at`
  ).all(today);
  return rows.map((t) => ({
    id: t.id, name: t.name, status: t.status, region: t.region,
    price: t.price, booking_mode: t.booking_mode, booking_url: t.booking_url,
    booking_label: t.booking_label, booking_note: t.booking_note,
    categoryId: t.category_id ?? null, held: !!t.held,
    categorySlug: t.cat_slug ?? null, categoryLabel: t.cat_label ?? null,
    nextOpenDate: t.next_date ?? null,
    ordinal: t.ordinal
  }));
}

/** Returns MAX(ordinal) + 1 for appending a new tour at the bottom of the catalog. */
export function nextTourOrdinal() {
  return (db.prepare('SELECT COALESCE(MAX(ordinal), -1) AS m FROM tours').get().m) + 1;
}

/** Atomically reassigns ordinals to match orderedIds (a permutation of all tour ids). */
export function reorderTours(orderedIds) {
  db.exec('BEGIN');
  try {
    const upd = db.prepare('UPDATE tours SET ordinal = ? WHERE id = ?');
    orderedIds.forEach((id, i) => upd.run(i, id));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Sets category_id for one tour inline (without a full tour edit). */
export function setTourCategory(tourId, categoryId) {
  db.prepare(`UPDATE tours SET category_id = ?, updated_at = datetime('now') WHERE id = ?`).run(categoryId, tourId);
  return db.prepare('SELECT * FROM tours WHERE id = ?').get(tourId);
}
