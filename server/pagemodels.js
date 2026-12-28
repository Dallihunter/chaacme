// View models for the public pages: ONE function per page type, used both by
// the JSON endpoint (GET /api/pages/<type>/<slug>) and by the server-side HTML
// renderer, so the two can never drift apart.
//
// A view model is a PUBLIC projection. It is built field by field from the
// public projections in db.js and never spreads a database row, so nothing
// internal (user ids, phone numbers, coordinates, matching fields, row ids other
// than an edition's booking id) can end up in the page or in the JSON.
import * as db from './db.js';
import { describeImage } from './images.js';
import { regionInfo, REGIONS } from '../deploy/assets/js/shared/regions.js';

const MAX_RELATED = 3;

const imageOrNull = (path, meta) => (path ? describeImage(path, meta) : null);

function editionView(d) {
  return {
    id: d.id,                        // the booking endpoint's tourDateId; the only non-slug id exposed
    label: d.label,
    startsOn: d.startsOn,
    endsOn: d.endsOn,
    capacity: d.capacity,
    available: d.available,          // seats left (0 when full or past)
    full: d.disabled,                // not bookable (full, closed)
    status: d.status
  };
}

function personView(h) {
  return {
    slug: h.slug,
    name: h.displayName,
    role: h.role,
    verified: !!h.verified,
    expertise: h.expertise || null,
    photo: imageOrNull(h.photoPath, { alt: h.displayName })
  };
}

function venueView(h) {
  return {
    slug: h.slug,
    name: h.displayName,
    verified: !!h.verified,
    region: h.region || null,        // free-text locality, e.g. "سه‌هزار، تنکابن"
    lodgingType: h.lodgingType || null,
    amenities: Array.isArray(h.amenities) ? h.amenities : [],
    photo: imageOrNull(h.photoPath, { alt: h.displayName })
  };
}

/** Experience card for the listing page. `row` is a listPublicToursForExperiences row. */
function experienceListCard(row) {
  const lead = row.hosts.find((h) => h.role === 'lead') || row.hosts.find((h) => h.role !== 'venue') || null;
  const venue = row.hosts.find((h) => h.role === 'venue') || null;
  return {
    slug: row.id,
    name: row.name,
    region: regionInfo(row.region),
    comingSoon: row.comingSoon,
    held: row.held && !row.hasOpen,  // only "held" when no open edition
    cover: imageOrNull(row.coverPath || row.photoPath, { alt: row.name }),
    leadName: lead ? lead.displayName : null,
    venueName: venue ? venue.displayName : null,
    nextEdition: row.nextOpen ? { label: row.nextOpen.label, startsOn: row.nextOpen.startsOn } : null,
    price: (row.held && !row.hasOpen) ? null : (row.price ?? null)
  };
}

/** Everything the experience card needs, for the related-tours row. */
function cardView(row) {
  const hosts = db.tourHostsPublic(row.id);
  const lead = hosts.find((h) => h.role === 'lead') || hosts.find((h) => h.role !== 'venue') || null;
  const venue = hosts.find((h) => h.role === 'venue') || null;
  const next = db.tourDates(row.id).find((d) => !d.disabled) || null;
  return {
    slug: row.id,
    name: row.name,
    region: regionInfo(row.region),
    comingSoon: row.status === 'coming_soon',
    cover: imageOrNull(row.cover_path || row.photo_path, { alt: row.name }),
    leadName: lead ? lead.displayName : null,
    venueName: venue ? venue.displayName : null,
    nextEdition: next ? { label: next.label, startsOn: next.startsOn, endsOn: next.endsOn } : null,
    price: row.price ?? null
  };
}

/**
 * Sorts a list of experience rows per spec:
 * open dated editions first (soonest), then the rest by ordinal, then created_at.
 */
function sortExperienceRows(rows) {
  return [...rows].sort((a, b) => {
    const aOpen = a.hasOpen && a.nextOpen ? a.nextOpen.startsOn : null;
    const bOpen = b.hasOpen && b.nextOpen ? b.nextOpen.startsOn : null;
    if (aOpen && !bOpen) return -1;
    if (!aOpen && bOpen) return 1;
    if (aOpen && bOpen) return aOpen < bOpen ? -1 : aOpen > bOpen ? 1 : 0;
    if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
    return (a.createdAt || '') < (b.createdAt || '') ? -1 : 1;
  });
}

/**
 * GET /api/pages/experiences — view model for the /experiences listing page.
 *
 * filters: { category: string, region: string, month: string (YYYY-MM), open: '1' }
 * Any filter combination puts the page in flat-grid mode; no filters = grouped sections.
 */
export function buildExperiencesPage(filters = {}) {
  const { category: rawCategory, region: rawRegion, month: rawMonth, open: rawOpen } = filters;

  // Validate and normalise filter values.
  const catRow = rawCategory ? db.getCategoryBySlug(rawCategory) : null;
  const categorySlug = catRow ? catRow.slug : null;
  const regionKey = rawRegion && Object.hasOwn(REGIONS, rawRegion) ? rawRegion : null;
  const monthMatch = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;
  const openOnly = rawOpen === '1';

  const anyFilter = !!(categorySlug || regionKey || monthMatch || openOnly);

  // Fetch all matching tours.
  const allRows = db.listPublicToursForExperiences({
    categoryId: catRow ? catRow.id : null,
    region: regionKey,
    month: monthMatch,
    openOnly
  });

  // Separate out "held" tours (held=1 AND no open edition) for the last section.
  // A held tour with an open edition is listed normally.
  const heldRows = sortExperienceRows(allRows.filter((r) => r.held && !r.hasOpen));
  const liveRows = sortExperienceRows(allRows.filter((r) => !(r.held && !r.hasOpen)));

  // Available filter chips (for the UI).
  const visibleCats = db.listVisibleCategoriesWithTours();
  const categories = visibleCats.map((c) => ({
    slug: c.slug,
    label: c.label,
    active: c.slug === categorySlug
  }));

  const openMonths = db.listOpenEditionMonths();

  let sections;
  if (anyFilter) {
    sections = null; // flat grid
  } else {
    // One section per visible category (with at least one live tour).
    // Tours with no category or in a hidden category go to «تجربه‌های دیگر».
    const catMap = new Map(visibleCats.map((c) => [c.id, c]));
    const byCat = new Map();
    const uncategorised = [];

    for (const row of liveRows) {
      const cat = row.categoryId ? catMap.get(row.categoryId) : null;
      if (cat) {
        if (!byCat.has(cat.id)) byCat.set(cat.id, { category: cat, rows: [] });
        byCat.get(cat.id).rows.push(row);
      } else {
        uncategorised.push(row);
      }
    }

    sections = [];
    for (const cat of visibleCats) {
      const entry = byCat.get(cat.id);
      if (!entry || !entry.rows.length) continue;
      sections.push({
        category: { slug: cat.slug, label: cat.label, description: cat.description },
        cards: entry.rows.map(experienceListCard)
      });
    }
    if (uncategorised.length) {
      sections.push({
        category: sections.length ? { slug: null, label: 'تجربه‌های دیگر', description: null } : null,
        cards: uncategorised.map(experienceListCard)
      });
    }
  }

  return {
    filters: { category: categorySlug, region: regionKey, month: monthMatch, open: openOnly },
    anyFilter,
    categories,
    regions: Object.entries(REGIONS).map(([key, v]) => ({ key, label: v.label, active: key === regionKey })),
    openMonths,
    activeCategory: catRow ? { slug: catRow.slug, label: catRow.label, description: catRow.description } : null,
    sections,
    flat: anyFilter ? liveRows.map(experienceListCard) : null,
    heldCards: heldRows.map(experienceListCard)
  };
}

/** GET /api/pages/home — view model for the home page. */
export function buildHomePage() {
  const visibleCats = db.listVisibleCategoriesWithTours();
  const categories = visibleCats.length >= 2
    ? visibleCats.map((c) => ({ slug: c.slug, label: c.label }))
    : [];

  const rows = db.listPublicToursForExperiences({});
  const liveRows = sortExperienceRows(rows.filter((r) => !(r.held && !r.hasOpen)));
  const cards = liveRows.slice(0, 12).map(experienceListCard);

  return { categories, cards };
}

/** GET /api/pages/organizations — static content for the /organizations page. */
export function buildOrganizationsPage() {
  const settings = db.getSiteSettings(['org_page_headline', 'org_page_body']);
  return {
    headline: settings.org_page_headline || 'سفرهای گروهی و سازمانی',
    body: settings.org_page_body || ''
  };
}

/** GET /api/pages/tour/:slug — null when the tour does not exist or is not public. */
export function buildTourPage(slug) {
  const t = db.getTourDetail(slug);
  if (!t) return null;

  const gallery = t.galleryMedia
    .filter((m) => m.photoPath)
    .map((m) => describeImage(m.photoPath, { alt: m.alt, caption: m.caption }))
    .filter(Boolean);
  const cover = gallery[0] || imageOrNull(t.photoPath, { alt: t.name });

  const highlights = t.highlights.map((h) => ({
    name: h.name,
    description: h.description || null,
    image: imageOrNull(h.image, { alt: h.imageAlt, caption: h.imageCaption })
  }));

  const itinerary = t.itinerary.map((it) => {
    // Old rows keep their photos in photoPath / photos; new rows in images (with alt + caption).
    const images = it.images.length
      ? it.images.map((i) => imageOrNull(i && i.path, { alt: i && i.alt, caption: i && i.caption }))
      : [it.photoPath, ...it.photos].map((p) => imageOrNull(p, {}));
    return {
      label: it.time || null,
      title: it.title,
      description: it.description || null,
      images: images.filter(Boolean).slice(0, 6)
    };
  });

  const venueHost = t.hosts.find((h) => h.role === 'venue' && h.kind === 'place') || null;
  const people = t.hosts.filter((h) => h.role !== 'venue' && h.kind === 'person');
  people.sort((a, b) => (a.role === 'lead' ? 0 : 1) - (b.role === 'lead' ? 0 : 1));

  const editions = t.status === 'published'
    ? t.bookingDates.filter((d) => !d.past).map(editionView)
    : [];

  const reviews = t.reviews.map((r) => ({
    displayName: r.displayName,
    rating: r.rating,
    body: r.body,
    createdAt: String(r.createdAt || '').slice(0, 10)
  }));

  // Category (public projection: slug + label only, no id).
  const category = t.categoryId ? db.getCategoryById(t.categoryId) : null;

  return {
    slug: t.id,
    name: t.name,
    comingSoon: t.status === 'coming_soon',
    held: t.held,
    region: regionInfo(t.region),
    experienceType: t.experienceType || null,
    level: t.level || null,
    duration: t.duration || null,
    story: t.story || null,
    included: t.included || null,
    bringList: t.bringList || null,
    description: t.description || null,   // meta-description fallback only; the page shows `story`
    seoDescription: t.seoDescription || null,
    price: t.price ?? null,
    cover,
    gallery,
    highlights,
    itinerary,
    venue: venueHost ? venueView(venueHost) : null,
    people: people.map(personView),
    editions,
    reviews: { count: t.reviewSummary.count, average: t.reviewSummary.average, items: reviews },
    related: db.listRelatedTours(t.id, t.categoryId, t.region, MAX_RELATED).map(cardView),
    category: category ? { slug: category.slug, label: category.label } : null
  };
}
