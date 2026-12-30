// /experiences: filters (a GET form, so they work without JavaScript and every result is a shareable URL),
// the count line, the card grid or the empty state.
import { html, toHtmlString, cx } from '../html.js';
import { documentHtml, pageFrame } from '../layout.js';
import { experienceCard } from '../components/experienceCard.js';
import { emptyState } from '../components/emptyState.js';
import { toFaDigits } from '../format.js';

const DOT = { desert: 'clay', forest: 'forest', sea: 'sea', city: 'city' };

function categoryChips(model) {
  const { categories } = model.options;
  if (!categories || !categories.length) return null;
  const chip = (slug, label, checked) =>
    html`<a class="ex-chip${checked ? ' ex-chip--active' : ''}" href="/experiences${slug ? `?category=${encodeURIComponent(slug)}` : ''}" aria-pressed="${checked ? 'true' : 'false'}">${label}</a>`;
  return html`<div class="ex-cat-chips" role="navigation" aria-label="دسته‌بندی‌ها">
    ${chip('', 'همه', !model.filters.category)}${categories.map((c) => chip(c.slug, c.label, model.filters.category === c.slug))}
  </div>`;
}

function regionChips(model) {
  const { regions } = model.options;
  if (regions.length < 2 && !model.filters.region) return null;
  const chip = (value, label, tone, checked) => html`<label class="ex-chip"><input type="radio" name="region" value="${value}"${checked ? html` checked` : ''}><span class="ex-chip__in">${tone ? html`<i class="ex-dot ex-dot--${tone}" aria-hidden="true"></i>` : ''}${label}</span></label>`;
  return html`<fieldset class="ex-group"><legend class="ck-field__label">منطقه</legend>
    <div class="ex-chips">${chip('', 'همه', null, !model.filters.region)}${regions.map((r) => chip(r.key, r.label, DOT[r.tone] || null, model.filters.region === r.key))}</div></fieldset>`;
}

function select(name, label, options, current, allLabel) {
  if (!options.length) return null;
  return html`<label class="ck-field ex-select"><span class="ck-field__label">${label}</span>
    <select class="ck-input" name="${name}"><option value="">${allLabel}</option>${options.map((o) => html`<option value="${o.value}"${o.value === current ? html` selected` : ''}>${o.label}</option>`)}</select></label>`;
}

function filterBar(model) {
  const o = model.options;
  // Keep the current category filter in a hidden field when the form is submitted
  const catHidden = model.filters.category
    ? html`<input type="hidden" name="category" value="${model.filters.category}">`
    : null;
  const parts = [
    regionChips(model),
    select('month', 'ماه', o.months.map((m) => ({ value: m.key, label: m.label })), model.filters.month, 'همهٔ ماه‌ها'),
    o.canFilterOpen ? html`<label class="ex-check"><input type="checkbox" name="open" value="1"${model.filters.open ? html` checked` : ''}> فقط تاریخ‌های باز</label>` : null
  ].filter(Boolean);
  if (!parts.length) return null;
  return html`<form class="ex-filters" method="get" action="/experiences" data-filters>
    ${catHidden}
    ${parts}
    <div class="ex-filters__actions"><button type="submit" class="ck-btn ck-btn--secondary" data-apply>اعمال فیلترها</button>${model.active ? html`<a class="ex-clear" href="/experiences${model.filters.category ? `?category=${encodeURIComponent(model.filters.category)}` : ''}">حذف فیلترها</a>` : ''}</div>
  </form>`;
}

function countLine(model) {
  if (!model.count) return null;
  const bits = [`${toFaDigits(model.count)} تجربه`];
  if (model.openEditions) bits.push(`${toFaDigits(model.openEditions)} اجرای باز`);
  return html`<p class="ex-count" role="status">${bits.join(' · ')}</p>`;
}

function cardGrid(cards) {
  return html`<div class="ex-grid">${cards.map((c) => experienceCard(c, { meta: 'seats' }))}</div>`;
}

function heldCard(c) {
  return html`<div class="ex-card ex-card--held">
    <div class="ex-card__cover">${c.cover ? html`<img src="${c.cover.path}" alt="${c.cover.alt || c.name}" loading="lazy">` : ''}</div>
    <div class="ex-card__body">
      <h3 class="ex-card__name">${c.name}</h3>
      <span class="ex-card__held-badge">برگزار شد</span>
    </div>
  </div>`;
}

function groupedContent(model) {
  if (!model.sections) return null;
  const parts = [];
  for (const sec of model.sections) {
    if (!sec.cards.length) continue;
    if (sec.label) {
      parts.push(html`<div class="ex-section">
        <h2 class="ex-section__title">${sec.label}</h2>
        ${sec.description ? html`<p class="ex-section__desc">${sec.description}</p>` : ''}
        ${cardGrid(sec.cards)}
      </div>`);
    } else {
      parts.push(cardGrid(sec.cards));
    }
  }
  // Held section
  if (model.heldCards && model.heldCards.length) {
    parts.push(html`<div class="ex-section ex-section--held">
      <h2 class="ex-section__title">تجربه‌های برگزارشده</h2>
      <div class="ex-grid ex-grid--held">${model.heldCards.map(heldCard)}</div>
    </div>`);
  }
  return parts;
}

export function renderExperiencesPage(model, { assets, site = {}, canonical }) {
  // robots: noindex for any filter combination except category-only
  const robots = model.categoryPage ? null : (model.active ? 'noindex, follow' : null);

  const title = model.categoryPage
    ? `${model.categoryPage.label} — تجربه‌ها — CHAACME`
    : 'تجربه‌ها — CHAACME';
  const description = model.categoryPage && model.categoryPage.description
    ? model.categoryPage.description
    : 'ظرفیت هر اجرا محدود است؛ تاریخ‌ها را زود ببین.';

  let results;
  if (model.sections && !model.active) {
    // Ungrouped-only: render sections
    const grouped = groupedContent(model);
    results = grouped && grouped.length
      ? grouped
      : model.heldCards && model.heldCards.length
        ? html`<div class="ex-section ex-section--held"><h2 class="ex-section__title">تجربه‌های برگزارشده</h2><div class="ex-grid ex-grid--held">${model.heldCards.map(heldCard)}</div></div>`
        : emptyState({ title: 'هنوز تجربه‌ای منتشر نشده' });
  } else if (model.count) {
    results = html`${cardGrid(model.cards)}${model.heldCards && model.heldCards.length && !model.active ? html`<div class="ex-section ex-section--held"><h2 class="ex-section__title">تجربه‌های برگزارشده</h2><div class="ex-grid ex-grid--held">${model.heldCards.map(heldCard)}</div></div>` : ''}`;
  } else if (model.active) {
    results = html`${emptyState({ title: 'تجربه‌ای با این فیلترها پیدا نشد', text: 'فیلترها را کم کنید یا همه را حذف کنید.' })}<p class="ex-empty-link"><a class="ck-btn ck-btn--secondary" href="/experiences">حذف فیلترها</a></p>`;
  } else {
    results = emptyState({ title: 'هنوز تجربه‌ای منتشر نشده' });
  }

  const main = html`<div class="ex-head"><h1 class="ex-title">تجربه‌ها</h1><p class="ex-sub">ظرفیت هر اجرا محدود است؛ تاریخ‌ها را زود ببین.</p></div>
    ${categoryChips(model)}${filterBar(model)}${countLine(model)}${results}`;
  const body = pageFrame({ main, mainClass: cx('ex-main'), site, headerOptions: { active: 'experiences' } });
  return toHtmlString(documentHtml({
    title, description, canonical,
    robots, assets, body
  }));
}
