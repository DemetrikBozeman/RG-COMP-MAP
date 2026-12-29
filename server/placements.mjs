// Seller Deal Map placements: the registered websites, funnels and landing pages where the public map is embedded.
// Every placement has a stable embed URL (/proof/p/<id>); its CTA, size and active state are read live by that page,
// so a saved change appears without re-pasting the embed. Activity is counted per placement and per day only
// (loads, completed address searches, property card opens, CTA clicks, reported conversions); no address is ever stored.

export const KINDS = { website: 'Website', funnel: 'GoHighLevel funnel', landing: 'Landing page' };
export const EVENT_KINDS = ['load', 'search', 'open', 'cta', 'conversion'];
const ID = /^PLC-[A-Z0-9]{6,12}$/;
export const validPlacementId = (id) => ID.test(String(id ?? ''));
const str = (v, max) => (v == null ? '' : String(v).trim().slice(0, max));
const httpsUrl = (u) => /^https:\/\/[^\s"<>]+$/i.test(u);
const localUrl = (u) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/[^\s"<>]*)?$/i.test(u); // local testing only
const sizeW = (w) => { const t = str(w, 12) || '100%'; return /^(100|[1-9]\d?)%$/.test(t) ? t : /^\d{3,4}px$/.test(t) && parseInt(t, 10) >= 280 && parseInt(t, 10) <= 2400 ? t : null; };
const sizeH = (h) => { const n = Number(h); return Number.isInteger(n) && n >= 360 && n <= 1600 ? n : null; };

export const EMBED_MODES = ['responsive', 'fixed'];
/** Page URLs compared for "same page": scheme and host case, a leading www., the #fragment, utm_* and click-id
 *  parameters, the query order and a trailing slash are ignored. */
export function normalizePageUrl(u) {
  try {
    const x = new URL(String(u ?? '').trim());
    const host = x.hostname.toLowerCase().replace(/^www\./, '');
    const port = x.port ? `:${x.port}` : '';
    const q = [...x.searchParams.entries()].filter(([k]) => !/^(utm_|fbclid$|gclid$|msclkid$)/i.test(k)).sort(([a], [b]) => a.localeCompare(b));
    const path = x.pathname.replace(/\/+$/, '');
    return `${host}${port}${path}${q.length ? `?${new URLSearchParams(q)}` : ''}`;
  } catch { return String(u ?? '').trim().toLowerCase().replace(/[#?].*$/, '').replace(/\/+$/, ''); }
}
const cleanCta = (c0) => { const c = c0 && typeof c0 === 'object' ? c0 : {}; return { enabled: !!c.enabled, label: str(c.label, 40), url: str(c.url, 400), position: c.position === 'above' ? 'above' : 'below' }; };
const ctaFields = (cta, fields) => {
  if (!cta.enabled) return;
  if (!cta.label) fields.ctaLabel = 'Enter the button text (up to 40 characters).';
  if (!cta.url) fields.ctaUrl = 'Enter where the button goes.'; else if (!httpsUrl(cta.url) && !localUrl(cta.url)) fields.ctaUrl = 'The button must link to a full https:// address.';
};
/** Validate a placement template: a named, reusable size + embed mode + CTA setup. No page URL, embed or activity. */
export function cleanTemplate(b) {
  const fields = {};
  const name = str(b.name, 80); if (!name) fields.name = 'Name the template (e.g. “Compact Funnel · CTA Above”).';
  const width = sizeW(b.width); if (!width) fields.width = 'Width is 100% (recommended), another percentage, or 280–2400px.';
  const height = sizeH(b.height); if (height == null) fields.height = 'Height must be a whole number of pixels from 360 to 1600.';
  const mode = EMBED_MODES.includes(b.mode) ? b.mode : 'responsive';
  const kind = Object.keys(KINDS).includes(b.kind) ? b.kind : null;
  const cta = cleanCta(b.cta); ctaFields(cta, fields);
  return { value: { name, width, height, mode, kind, cta }, fields };
}

/** Validate a placement form. Returns { value, fields } where fields holds a reason per invalid input. */
export function cleanPlacement(b, prev) {
  const fields = {};
  const name = str(b.name, 80); if (!name) fields.name = 'Give the placement a name staff will recognize (e.g. “Homepage – Jackson”).';
  const kind = Object.keys(KINDS).includes(b.kind) ? b.kind : null; if (!kind) fields.kind = 'Choose website, funnel or landing page.';
  const pageUrl = str(b.pageUrl, 400); if (!pageUrl) fields.pageUrl = 'Enter the page address where the map appears.'; else if (!httpsUrl(pageUrl) && !localUrl(pageUrl)) fields.pageUrl = 'Enter a full https:// page address.';
  const width = sizeW(b.width); if (!width) fields.width = 'Width is 100% (recommended), another percentage, or 280–2400px.';
  const height = sizeH(b.height); if (height == null) fields.height = 'Height must be a whole number of pixels from 360 to 1600.';
  // Embed mode: which code staff paste (the responsive loader or a fixed iframe). Placements saved before it are responsive.
  const mode = EMBED_MODES.includes(b.mode) ? b.mode : (prev?.mode ?? 'responsive');
  const cta = cleanCta(b.cta); ctaFields(cta, fields);
  const v = { name, kind, pageUrl, width, height, mode, cta };
  return { value: v, fields, changed: prev ? ['name', 'kind', 'pageUrl', 'width', 'height', 'mode'].filter((k) => (prev[k] ?? (k === 'mode' ? 'responsive' : undefined)) !== v[k]).concat(JSON.stringify(prev.cta) !== JSON.stringify(cta) ? ['cta'] : []) : null };
}

/** What the public page reads for a placement: no page URL, no names, no activity. */
export function publicPlacement(p) {
  if (!p) return null;
  if (!p.active) return { id: p.id, active: false };
  return { id: p.id, active: true, width: p.width, height: p.height, cta: p.cta?.enabled ? { label: p.cta.label, url: p.cta.url, position: p.cta.position } : null };
}

const dayCT = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
/** Count one event for a placement (per-day counters). Returns false when the placement is unknown or inactive. */
export function recordEvent(store, pid, kind) {
  if (!validPlacementId(pid) || !EVENT_KINDS.includes(kind)) return false;
  const p = store.get('placements', pid); if (!p || !p.active) return false;
  const day = dayCT(); const id = `${pid}-${day}`;
  const prev = store.get('placementstats', id) ?? { id, placement: pid, day, load: 0, search: 0, open: 0, cta: 0, conversion: 0 };
  store.put('placementstats', { ...prev, [kind]: (prev[kind] ?? 0) + 1, updatedAt: new Date().toISOString() }, 'public', 'count');
  if (kind === 'load') store.put('placements', { ...p, lastSeenAt: new Date().toISOString() }, 'public', 'seen');
  return true;
}
/** Totals for one placement: all time and the last 30 days. */
export function placementStats(store, pid) {
  const rows = store.list('placementstats').filter((r) => r.placement === pid);
  const since = dayCT(Date.now() - 29 * 864e5);
  const sum = (list) => Object.fromEntries(EVENT_KINDS.map((k) => [k, list.reduce((a, r) => a + (r[k] ?? 0), 0)]));
  return { all: sum(rows), last30: sum(rows.filter((r) => r.day >= since)) };
}

/** The responsive embed loader: makes the iframe, then sizes it from the placement's saved width and height. */
export const EMBED_JS = `/* RG Seller Deal Map embed. Paste once; size and CTA changes saved in RG Maps apply without re-pasting. */
(function () {
  var s = document.currentScript; if (!s) return;
  var origin = new URL(s.src).origin;
  function mount(el) {
    if (el.getAttribute('data-rg-mounted')) return; el.setAttribute('data-rg-mounted', '1');
    var id = el.getAttribute('data-rg-seller-deal-map') || '';
    var f = document.createElement('iframe');
    f.src = origin + '/proof/p/' + encodeURIComponent(id);
    f.title = 'Homes RG has bought near you'; f.loading = 'lazy';
    f.style.cssText = 'display:block;width:100%;max-width:100%;border:0;border-radius:12px;height:' + (parseInt(el.getAttribute('data-height'), 10) || 640) + 'px';
    var w = el.getAttribute('data-width'); if (w && /^(\\d{1,3}%|\\d{3,4}px)$/.test(w)) f.style.width = w;
    el.appendChild(f);
    window.addEventListener('message', function (e) {
      if (e.origin !== origin || e.source !== f.contentWindow || !e.data || e.data.type !== 'rg-sdm:size') return;
      if (e.data.height) f.style.height = Math.max(360, Math.min(1600, e.data.height | 0)) + 'px';
      if (e.data.width && /^(\\d{1,3}%|\\d{3,4}px)$/.test(e.data.width)) f.style.width = e.data.width;
    });
  }
  var list = document.querySelectorAll('[data-rg-seller-deal-map]'); for (var i = 0; i < list.length; i++) mount(list[i]);
  window.RGSellerDealMap = {
    /** Call from the host page or funnel when a lead converts (no personal details are sent). */
    reportConversion: function (id) {
      var body = JSON.stringify({ placement: id, kind: 'conversion' });
      if (navigator.sendBeacon) navigator.sendBeacon(origin + '/api/public/proof-event', body);
      else fetch(origin + '/api/public/proof-event', { method: 'POST', body: body, mode: 'no-cors', keepalive: true });
    }
  };
})();
`;
