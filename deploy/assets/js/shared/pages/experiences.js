// Server-rendered /experiences listing page.
// Rules: every block hidden when empty; html`` escaping; no innerHTML with data;
// RTL, Persian digits, touch targets >= 44px; works without JS.
import { html, safeUrl, toHtmlString } from '../html.js';
import { header } from '../components/header.js';
import { footer } from '../components/footer.js';
import { experienceCard } from '../components/experienceCard.js';
import { formatDateRangeFa, toFaDigits } from '../format.js';

// ---------------------------------------------------------------- filter form
function categoryChips(page) {
  if (!page.categories.length) return null;
  const f = page.filters;
  const all = !f.category;
  return html`<div class="ep-chips" role="list" aria-label="دسته‌بندی">
    <a class="ck-chip${all ? ' ck-chip--active' : ''}" href="/experiences" role="listitem">همه</a>
    ${page.categories.map((c) =>
      html`<a class="ck-chip${c.active ? ' ck-chip--active' : ''}"
           href="/experiences?category=${encodeURIComponent(c.slug)}" role="listitem">${c.label}</a>`
    )}
  </div>`;
}

function filterForm(page) {
  const f = page.filters;
  return html`<form class="ep-filters" method="get" action="/experiences" aria-label="فیلتر تجربه‌ها">
    ${f.category ? html`<input type="hidden" name="category" value="${f.category}">` : ''}
    <div class="ep-filters__row">
      <select name="region" aria-label="منطقه">
        <option value="">همهٔ مناطق</option>
        ${page.regions.map((r) =>
          html`<option value="${r.key}"${r.active ? html` selected` : ''}>${r.label}</option>`
        )}
      </select>
      ${page.openMonths.length ? html`<select name="month" aria-label="ماه">
        <option value="">همهٔ ماه‌ها</option>
        ${page.openMonths.map((m) =>
          html`<option value="${m}"${f.month === m ? html` selected` : ''}>${m}</option>`
        )}
      </select>` : ''}
      <label class="ep-filters__check">
        <input type="checkbox" name="open" value="1"${f.open ? html` checked` : ''}> فقط ظرفیت باز
      </label>
      <button class="ck-btn ck-btn--secondary" type="submit">اعمال</button>
    </div>
  </form>`;
}

// ---------------------------------------------------------------- cards
function heldCard(card) {
  return html`<a class="ck-xcard ck-xcard--held" href="/tour/${encodeURIComponent(card.slug)}">
    <div class="ck-photo">${card.cover ? html`<img src="${card.cover.path}" alt="${(card.cover.alt) || card.name}" loading="lazy">` : ''}</div>
    <div class="ck-xcard__body">
      <span class="ck-chip ck-chip--muted">برگزار شد</span>
      <h3 class="ck-xcard__title">${card.name}</h3>
    </div>
  </a>`;
}

function grid(cards) {
  if (!cards || !cards.length) return null;
  return html`<div class="ep-grid">${cards.map((c) => c.held ? heldCard(c) : experienceCard(c))}</div>`;
}

// ---------------------------------------------------------------- sections
function groupedSections(page) {
  const { sections, heldCards } = page;
  if (!sections) return null;
  const parts = [];
  for (const sec of sections) {
    const { category: cat, cards } = sec;
    if (!cards.length) continue;
    parts.push(html`<section class="ep-section">
      ${cat ? html`<div class="ep-section__head">
        <h2 class="ep-section__title">${cat.label}</h2>
        ${cat.description ? html`<p class="ep-section__desc">${cat.description}</p>` : ''}
      </div>` : ''}
      ${grid(cards)}
    </section>`);
  }
  if (heldCards.length) {
    parts.push(html`<section class="ep-section ep-section--held">
      <div class="ep-section__head"><h2 class="ep-section__title">تجربه‌های برگزارشده</h2></div>
      ${grid(heldCards)}
    </section>`);
  }
  return parts;
}

function flatSection(page) {
  if (!page.anyFilter) return null;
  const cards = page.flat || [];
  if (!cards.length) {
    return html`<div class="ep-empty"><p>نتیجه‌ای یافت نشد.</p></div>`;
  }
  const out = [grid(cards)];
  if (page.heldCards.length) {
    out.push(html`<section class="ep-section ep-section--held">
      <div class="ep-section__head"><h2 class="ep-section__title">تجربه‌های برگزارشده</h2></div>
      ${grid(page.heldCards)}
    </section>`);
  }
  return out;
}

// ---------------------------------------------------------------- page title
function pageTitle(page) {
  if (page.activeCategory && page.filters.category && !page.filters.region && !page.filters.month && !page.filters.open) {
    return `${page.activeCategory.label} — تجربه‌های چکمه`;
  }
  return 'تجربه‌ها — CHAACME';
}

function pageDescription(page) {
  if (page.activeCategory && !page.anyFilter) {
    return page.activeCategory.description || 'تجربه‌های چکمه';
  }
  return 'همهٔ تجربه‌های چکمه — سفرها، ریتریت‌ها و برنامه‌های فرهنگی';
}

// ---------------------------------------------------------------- document
export function metaDescription(page) {
  return pageDescription(page).slice(0, 160);
}

export function canonicalUrl(page, origin) {
  const { filters } = page;
  const categoryOnly = filters.category && !filters.region && !filters.month && !filters.open;
  if (categoryOnly) return `${origin}/experiences?category=${encodeURIComponent(filters.category)}`;
  return `${origin}/experiences`;
}

export function isIndexable(page) {
  const { filters } = page;
  const categoryOnly = filters.category && !filters.region && !filters.month && !filters.open;
  return !page.anyFilter || categoryOnly;
}

export function renderExperiencesPage(page, { assets, canonical, ogImage, description, noindex } = {}) {
  const title = pageTitle(page);
  return toHtmlString(html`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description || metaDescription(page)}">
${noindex ? html`<meta name="robots" content="noindex">` : html`<link rel="canonical" href="${canonical}">`}
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description || metaDescription(page)}">
<meta property="og:type" content="website">
${canonical ? html`<meta property="og:url" content="${canonical}">` : ''}
${ogImage ? html`<meta property="og:image" content="${ogImage}">` : ''}
<link rel="preload" href="${assets.font}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${assets.css}">
</head>
<body>
${header({ active: 'experiences' })}
<main class="ep-main">
  <div class="ep-head">
    <h1 class="ep-title">تجربه‌ها</h1>
    ${categoryChips(page)}
    ${filterForm(page)}
  </div>
  ${page.anyFilter ? flatSection(page) : groupedSections(page)}
</main>
${footer()}
</body>
</html>`);
}
