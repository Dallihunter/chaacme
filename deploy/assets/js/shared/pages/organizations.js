// Server-rendered /organizations lead-capture page.
// Works without JS (form posts to /api/org-requests).
// With JS, the SPA intercepts the form submit and shows inline success/error.
import { html, toHtmlString } from '../html.js';
import { header } from '../components/header.js';
import { footer } from '../components/footer.js';

const TITLE = 'سازمان‌ها و گروه‌ها — CHAACME';
const DESC  = 'سفرهای گروهی و سازمانی اختصاصی با چکمه';

export function renderOrganizationsPage(page, { assets, canonical } = {}) {
  return toHtmlString(html`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLE}</title>
<meta name="description" content="${DESC}">
<link rel="canonical" href="${canonical || '/organizations'}">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${DESC}">
<meta property="og:type" content="website">
<link rel="preload" href="${assets.font}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${assets.css}">
</head>
<body>
${header({ active: 'organizations' })}
<main class="op-main">
  <div class="op-hero">
    <h1 class="op-title">${page.headline}</h1>
    ${page.body ? html`<p class="op-body">${page.body}</p>` : ''}
  </div>
  <section class="op-form-wrap">
    <form class="op-form" id="org-request-form" method="post" action="/api/org-requests"
          aria-label="فرم درخواست سفر گروهی" novalidate>
      <div class="op-field">
        <label for="orgName">نام سازمان / شرکت / گروه<span aria-hidden="true"> *</span></label>
        <input id="orgName" name="orgName" type="text" required maxlength="120"
               placeholder="مثلاً: شرکت نوآوران پارس">
      </div>
      <div class="op-field">
        <label for="contactName">نام و نام‌خانوادگی رابط<span aria-hidden="true"> *</span></label>
        <input id="contactName" name="contactName" type="text" required maxlength="80">
      </div>
      <div class="op-field">
        <label for="contactPhone">شماره تماس<span aria-hidden="true"> *</span></label>
        <input id="contactPhone" name="contactPhone" type="tel" required
               placeholder="۰۹۱۲۱۲۳۴۵۶۷">
      </div>
      <div class="op-field">
        <label for="headCount">تعداد تقریبی نفرات</label>
        <input id="headCount" name="headCount" type="number" min="1" max="10000"
               placeholder="مثلاً: ۲۵">
      </div>
      <div class="op-field">
        <label for="message">توضیحات (اختیاری)</label>
        <textarea id="message" name="message" rows="4" maxlength="2000"
                  placeholder="نوع تجربه مورد نظر، بازه زمانی، بودجه تقریبی و هر توضیح دیگری…"></textarea>
      </div>
      <div class="op-submit" id="org-form-status" role="status" aria-live="polite"></div>
      <button class="ck-btn ck-btn--primary op-submit__btn" type="submit">ارسال درخواست</button>
    </form>
  </section>
</main>
${footer()}
</body>
</html>`);
}
