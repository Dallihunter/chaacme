import { hasColumn } from '../migrate.js';

export default {
  id: 9,
  name: 'org_requests',
  up(db) {
    // Lead-capture form for organization / group inquiries.
    db.exec(`CREATE TABLE IF NOT EXISTS org_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      org_name TEXT NOT NULL,
      contact_name TEXT NOT NULL,
      contact_phone TEXT NOT NULL,
      head_count INTEGER,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','contacted','closed')),
      admin_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_org_requests_user ON org_requests(user_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_org_requests_status ON org_requests(status, created_at)`);

    // Append-only event log per request (status changes, notes).
    db.exec(`CREATE TABLE IF NOT EXISTS org_request_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      org_request_id INTEGER NOT NULL REFERENCES org_requests(id),
      actor TEXT NOT NULL DEFAULT 'admin' CHECK(actor IN ('admin','user','system')),
      event_type TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_org_req_events_req ON org_request_events(org_request_id)`);

    // Minimal site_settings key-value store (used for the organizations page copy).
    db.exec(`CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);

    // Seed the organizations page headline/body if not already present.
    const ins = db.prepare(
      "INSERT OR IGNORE INTO site_settings (key, value) VALUES (?, ?)"
    );
    ins.run('org_page_headline', 'سفرهای گروهی و سازمانی');
    ins.run('org_page_body',
      'برای سازمان‌ها، شرکت‌ها و گروه‌های دوستانه تجربه‌های اختصاصی طراحی می‌کنیم. ' +
      'فرم زیر را پر کنید تا در اسرع وقت با شما تماس بگیریم.'
    );
  }
};
