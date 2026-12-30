import { hasColumn } from '../migrate.js';

// Experience categories and the held flag.
//
//   categories: id, slug (unique, immutable after create), label (<=40),
//               description (<=200), sort_order, visible, created_at, updated_at
//   tours.category_id: nullable FK → categories(id)
//   tours.held: set only by admin; never derived from past dates.
//
// Seed four categories only on a fresh install (table just created). An
// existing database with the table already populated is left untouched.
// Tours are never assigned in the migration; the admin does that.
//
// The previous release (2b565cc) never names these columns, so it boots and
// runs on a migrated database unchanged.

const SEEDS = [
  { slug: 'retreat', label: 'ریتریت',              sort_order: 0 },
  { slug: 'live',    label: 'تجربهٔ زنده',          sort_order: 1 },
  { slug: 'culture', label: 'فرهنگ و تاریخ',        sort_order: 2 },
  { slug: 'nature',  label: 'طبیعت و زندگی محلی',   sort_order: 3 }
];

export default {
  id: 8,
  name: 'categories',
  up(db) {
    const tableExists = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='categories'`).get();

    db.exec(`
      CREATE TABLE IF NOT EXISTS categories (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        slug        TEXT UNIQUE NOT NULL,
        label       TEXT NOT NULL,
        description TEXT,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        visible     INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_categories_sort ON categories(sort_order, id)');

    // Seed only on fresh install of this table.
    if (!tableExists) {
      const ins = db.prepare(
        'INSERT OR IGNORE INTO categories (slug, label, sort_order) VALUES (?, ?, ?)'
      );
      for (const c of SEEDS) ins.run(c.slug, c.label, c.sort_order);
    }

    if (!hasColumn(db, 'tours', 'category_id')) {
      db.exec('ALTER TABLE tours ADD COLUMN category_id INTEGER REFERENCES categories(id)');
    }
    if (!hasColumn(db, 'tours', 'held')) {
      db.exec('ALTER TABLE tours ADD COLUMN held INTEGER NOT NULL DEFAULT 0');
    }
  }
};
