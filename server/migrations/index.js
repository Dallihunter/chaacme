// Ordered, run-once schema migrations.
//
// db.js still bootstraps the original schema with idempotent
// CREATE TABLE IF NOT EXISTS / ensureColumn() (that history is the baseline and
// is left alone). Every schema change from here on is a numbered migration.
import m001 from './001_edition_dates.js';
import m002 from './002_partner_panel.js';
import m003 from './003_tour_page_content.js';
import m008 from './008_categories.js';
import m009 from './009_org_requests.js';

// Append only; ids strictly increasing.
// ids 4-7 exist on the production server (mirror is behind); 8-9 are added in this repo.
export default [m001, m002, m003, m008, m009];
