// Server-rendered home page (/).
// Minimal: site header, optional category chips row, experiences grid, footer.
// Works without JS; JS-driven SPA content (booking flow, login, etc.) is handled
// client-side after hydration.
import { html, safeUrl, toHtmlString } from '../html.js';
import { header } from '../components/header.js';
import { footer } from '../components/footer.js';
import { experienceCard } from '../components/experienceCard.js';
import { SITE } from '../site.js';

function categoryChipsRow(page) {
  if (page.categories.length < 2) return null;
  return html`<div class="hp-cats" role="list" aria-label="دسته‌بندی تجربه‌ها">
    ${page.categories.map((c) =>
      html`<a class="ck-chip" href="/experiences?category=${encodeURIComponent(c.slug)}" role="listitem">${c.label}</a>`
    )}
    <a class="ck-chip" href="/experiences" role="listitem">همه ←</a>
  </div>`;
}

export function renderHomePage(page, { assets } = {}) {
  return toHtmlString(html`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${SITE.name} — تجربه‌هایی که از آدم‌ها و مکان‌ها ساخته می‌شوند</title>
<meta name="description" content="${SITE.tagline}">
<link rel="canonical" href="/">
<meta property="og:title" content="${SITE.name}">
<meta property="og:description" content="${SITE.tagline}">
<meta property="og:type" content="website">
<link rel="preload" href="${assets.font}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${assets.css}">
</head>
<body>
${header({ active: 'experiences' })}
<main class="hp-main">
  ${page.categories.length >= 2 ? html`<section class="hp-cats-row">
    <div class="hp-cats-inner">
      ${categoryChipsRow(page)}
    </div>
  </section>` : ''}
  <section class="hp-experiences">
    <div class="ck-section-head">
      <h2>تجربه‌ها</h2>
      <a href="/experiences">همهٔ تجربه‌ها</a>
    </div>
    <div class="ep-grid">${page.cards.map(experienceCard)}</div>
  </section>
</main>
${footer()}
</body>
</html>`);
}
