import { hasColumn } from '../migrate.js';

// Categories for the experience listing page.
//   categories: id, slug (unique, immutable after create), label, description,
//               sort_order, visible, created_at, updated_at
//   tours.category_id: nullable FK to categories(id)
//   tours.held: set only by admin; never derived from past dates.
//
// Seed four categories only when the table is empty (first boot of this
// migration). Existing databases get the table with no rows so the admin
// decides the category taxonomy rather than having it forced on live data.

const SEEDS = [
  { slug: 'retreat',  label: 'ریتریت',              sort_order: 0 },
  { slug: 'live',     label: 'تجربهٔ زنده',          sort_order: 1 },
  { slug: 'culture',  label: 'فرهنگ و تاریخ',         sort_order: 2 },
  { slug: 'nature',   label: 'طبیعت و زندگی محلی',   sort_order: 3 }
];

export default {
  id: 8,
  name: 'categories',
  up(db) {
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

    if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0) {
      const ins = db.prepare(
        'INSERT INTO categories (slug, label, sort_order) VALUES (?, ?, ?)'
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
