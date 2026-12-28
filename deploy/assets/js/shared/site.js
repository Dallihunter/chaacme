// Where the shared header and footer point. Only destinations that exist today
// are listed: «مکان‌ها» (places listing), the refund policy and the privacy page
// have no page yet and join this list in the phase that builds them.
export const SITE = {
  name: 'chaacme',
  tagline: 'تجربه‌هایی که از آدم‌ها و مکان‌ها ساخته می‌شوند.',
  instagramUrl: 'https://instagram.com/chaacme'
};

export const NAV_LINKS = [
  { key: 'experiences', label: 'تجربه‌ها', href: '/experiences' },
  { key: 'organizations', label: 'برای سازمان‌ها', href: '/organizations' },
  { key: 'become-host', label: 'همکاری با چکمه', href: '/become-host' }
];

export const FOOTER_LINKS = [
  { label: 'تجربه‌ها', href: '/experiences' },
  { label: 'برای سازمان‌ها', href: '/organizations' },
  { label: 'همکاری با چکمه', href: '/become-host' },
  { label: 'اینستاگرام', href: SITE.instagramUrl }
];

export const FOOTER_PATHS = ['/experiences', '/organizations', '/become-host'];

/** The SPA owns /login; `next` brings the visitor back to a server-rendered page afterwards. */
export const loginHref = (next) => (next ? `/login?next=${encodeURIComponent(next)}` : '/login');
