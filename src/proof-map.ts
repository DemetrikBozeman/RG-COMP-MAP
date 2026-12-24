// Public Seller Proof Map (/proof): approved RG closings from /api/public/proof-feed, an address search limited per
// visitor per day (enforced by the server), a compact preview anchored at a tapped pin, and a side panel with nearby
// purchases and the selected property's approved details. Standalone or inside an iframe on the website and funnels.
// No staff data, Offer Zones, Buy Box or comps: only what the public feed carries. The layout follows the page's own
// width (container queries), so an iframe gets two columns when it is wide and the stacked layout when it is narrow.
import maplibregl, { type GeoJSONSource } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './proof-map.css';
import { charcoalStyle } from './basemap';
import { pinPreviewHtml, detailHtml, listItemHtml, type PublicCard } from './proof-card-view';

interface Feed { count: number; cards: PublicCard[] }
interface Lookup { ok: boolean; reason?: string; message?: string; repeat?: boolean; found?: { label: string; lon: number; lat: number }; limit: number; used: number; remaining: number }
interface Placement { id: string; active: boolean; unknown?: boolean; width?: string; height?: number; cta?: { label: string; url: string; position: 'above' | 'below' } | null }
interface Config { cta: { url: string; label: string } | null; lookupsPerDay: number; placement: Placement | null }

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const METRO: [number, number, number, number] = [-90.45, 32.15, -89.9, 32.6];
const NEARBY = 5;
const embedded = (() => { try { return window.self !== window.top; } catch { return true; } })();
document.body.classList.toggle('pm-embedded', embedded);
/** A registered placement's stable embed URL is /proof/p/<id>; ?preview=1 is the staff preview (no activity is counted). */
const placementId = location.pathname.match(/^\/proof\/p\/(PLC-[A-Z0-9]{6,12})$/)?.[1] ?? null;
const preview = new URLSearchParams(location.search).has('preview');
document.body.classList.toggle('pm-preview', preview);
/** Activity for the placement: counts only (load, property card open, CTA click). Never an address. */
function beacon(kind: 'load' | 'open' | 'cta') {
  if (!placementId || preview) return;
  const body = JSON.stringify({ placement: placementId, kind });
  try { if (!navigator.sendBeacon?.('/api/public/proof-event', body)) void fetch('/api/public/proof-event', { method: 'POST', body, keepalive: true }); } catch { /* counting is best-effort */ }
}

let cards: PublicCard[] = [];
let you: { label: string; lon: number; lat: number } | null = null;
let youMarker: maplibregl.Marker | null = null;
let sel: string | null = null; // selected card (sidebar details + highlighted pin)
let view: 'list' | 'detail' = 'list';
let sideIx = 0, popIx = 0;
let popup: maplibregl.Popup | null = null;
let popupId: string | null = null;
let listFocus: string | null = null;

/** Geocoder labels arrive in capitals ("219 S PRESIDENT ST, JACKSON, MS, 39201"): show them in plain case. */
const tidy = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Ms|Nw|Ne|Sw|Se|N|S|E|W)\b/g, (m) => m.toUpperCase()).replace(/, ([A-Z]{2}), (\d{5})/, ', $1 $2');
const miles = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) => {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
};
const fmtMi = (m: number) => (m < 0.3 ? 'under ½ mile' : m < 10 ? `about ${m.toFixed(1)} mi` : `about ${Math.round(m)} mi`);
const distOf = (c: PublicCard) => (you ? fmtMi(miles(you, c)) : null);
const nearby = () => (you ? cards.map((c) => ({ c, d: miles(you!, c) })).sort((a, b) => a.d - b.d).slice(0, NEARBY).map((x) => x.c) : []);
const stacked = () => getComputedStyle($('pm-side')).getPropertyValue('--pm-stacked').trim() === '1';
const sub = () => { $('pm-sub').textContent = cards.length ? `${cards.length} home${cards.length === 1 ? '' : 's'} bought · approximate locations` : 'No published purchases yet'; };
const fc = () => ({ type: 'FeatureCollection' as const, features: cards.map((c) => ({ type: 'Feature' as const, properties: { id: c.id }, geometry: { type: 'Point' as const, coordinates: [c.lon, c.lat] } })) });

async function loadFeed() {
  const r = await fetch('/api/public/proof-feed', { cache: 'no-store' });
  if (!r.ok) throw new Error(`feed ${r.status}`);
  const f = (await r.json()) as Feed;
  cards = (f.cards ?? []).filter((c) => Number.isFinite(c.lon) && Number.isFinite(c.lat));
}
function setNote(l: Pick<Lookup, 'remaining' | 'limit'>, extra = '') {
  const left = l.remaining <= 0 ? 'No address searches left today. You can still browse the map.' : `${l.remaining} of ${l.limit} address searches left today.`;
  $('pm-note').textContent = extra ? `${extra} ${left}` : left;
  const out = l.remaining <= 0;
  $<HTMLInputElement>('pm-q').disabled = out; $<HTMLButtonElement>('pm-go').disabled = out;
  document.body.classList.toggle('pm-out', out);
}

// ------------------------------------------------------------------ side panel: nearby / all purchases, or one property
function renderSide(focus: 'title' | 'list' | null = null) {
  const side = $('pm-side');
  if (view === 'detail' && sel) {
    const c = cards.find((x) => x.id === sel);
    if (c) {
      side.innerHTML = detailHtml(c, sideIx, { distance: distOf(c), back: you ? 'Back to nearby purchases' : 'Back to all purchases' });
      if (focus === 'title') (side.querySelector('.pcv-title') as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    view = 'list';
  }
  const list = you ? nearby() : cards;
  const head = you
    ? `<div class="pm-side-head"><h2>Closest RG purchases</h2><p>Near <strong>${esc(you.label)}</strong> · ordered by approximate distance</p></div>`
    : `<div class="pm-side-head"><h2>${cards.length ? 'RG purchases' : 'No published purchases yet'}</h2><p>${cards.length ? 'Search your address to see the closest ones, or tap a pin.' : 'Check back soon.'}</p></div>`;
  side.innerHTML = `${head}${list.length ? `<ol class="pcv-list">${list.map((c) => listItemHtml(c, distOf(c), c.id === sel)).join('')}</ol>` : you ? '<p class="pm-empty">No published purchases yet. Check back soon.</p>' : ''}`;
  if (focus === 'list') (side.querySelector(listFocus ? `[data-open="${CSS.escape(listFocus)}"]` : '[data-open]') as HTMLElement | null ?? side.querySelector('[data-open]') as HTMLElement | null)?.focus({ preventScroll: true });
}
function highlight() {
  const c = sel ? cards.find((x) => x.id === sel) : null;
  (map.getSource('pm-sel') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: c ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [c.lon, c.lat] } }] : [] });
}
function openPopup(c: PublicCard) {
  if (popupId !== c.id) popIx = 0;
  const el = document.createElement('div'); el.innerHTML = pinPreviewHtml(c, popIx);
  if (popup && popupId === c.id) { popup.setDOMContent(el); return; }
  popup?.remove();
  popupId = c.id;
  popup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, offset: 14, className: 'pm-popup', maxWidth: '280px', focusAfterOpen: false }).setLngLat([c.lon, c.lat]).setDOMContent(el).addTo(map);
  popup.on('close', () => { if (popupId === c.id) { popup = null; popupId = null; } });
}
/** Select a purchase: the sidebar shows its details and its pin is highlighted. The pin preview is optional and independent. */
function select(id: string, o: { popup: boolean; fly: boolean; focus?: boolean }) {
  const c = cards.find((x) => x.id === id); if (!c) return;
  if (sel !== id) sideIx = 0;
  if (sel !== id) beacon('open');
  sel = id; view = 'detail'; listFocus = id;
  renderSide(o.focus ? 'title' : null); highlight();
  if (o.popup) openPopup(c);
  if (o.fly) map.easeTo({ center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 12.5), duration: 450 });
  if (stacked() && o.focus) $('pm-side').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
function backToList() { view = 'list'; sel = null; highlight(); popup?.remove(); renderSide('list'); }

$('pm-side').addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const o = t.closest<HTMLElement>('[data-open]'); if (o) { select(o.dataset.open!, { popup: false, fly: true, focus: true }); return; }
  if (t.closest('[data-back]')) { backToList(); return; }
  const ph = t.closest<HTMLElement>('[data-photo]');
  if (ph && sel) { sideIx += Number(ph.dataset.photo); renderSide(); (document.querySelector(`#pm-side [data-photo="${ph.dataset.photo}"]`) as HTMLElement | null)?.focus(); }
});
// Pin preview: photo arrows and View details (the preview is a MapLibre popup outside #pm-side).
document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement; if (!t.closest('.pm-popup')) return;
  const ph = t.closest<HTMLElement>('[data-photo]');
  if (ph && popupId) { popIx += Number(ph.dataset.photo); openPopup(cards.find((x) => x.id === popupId)!); (document.querySelector(`.pm-popup [data-photo="${ph.dataset.photo}"]`) as HTMLElement | null)?.focus(); return; }
  const d = t.closest<HTMLElement>('[data-details]');
  if (d) { select(d.dataset.details!, { popup: false, fly: false, focus: true }); $('pm-side').scrollTop = 0; }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && popup) popup.remove(); });

// ------------------------------------------------------------------ search (the server counts completed lookups only)
$('pm-search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $<HTMLInputElement>('pm-q').value.trim(); if (!q) { $('pm-q').focus(); return; }
  const btn = $<HTMLButtonElement>('pm-go'); btn.disabled = true; btn.textContent = 'Searching…';
  try {
    const r = await fetch(`/api/public/proof-lookup?q=${encodeURIComponent(q)}${placementId && !preview ? `&placement=${placementId}` : ''}`, { cache: 'no-store', credentials: 'same-origin' });
    const l = (await r.json()) as Lookup;
    if (!l.ok || !l.found) { setNote(l, l.message ?? 'That search did not work.'); return; }
    you = { ...l.found, label: tidy(l.found.label) };
    setNote(l, l.repeat ? 'Showing your earlier search (not counted again).' : '');
    youMarker?.remove();
    const el = document.createElement('div'); el.className = 'pm-you-pin'; el.setAttribute('role', 'img'); el.setAttribute('aria-label', 'Your address'); el.title = 'Your address';
    youMarker = new maplibregl.Marker({ element: el }).setLngLat([you.lon, you.lat]).addTo(map);
    sel = null; view = 'list'; listFocus = null; popup?.remove(); highlight(); renderSide('list');
    const b = new maplibregl.LngLatBounds([you.lon, you.lat], [you.lon, you.lat]);
    for (const c of nearby().slice(0, 3)) b.extend([c.lon, c.lat]);
    map.fitBounds(b, { padding: 50, maxZoom: 13.5, duration: 600 });
  } catch { $('pm-note').textContent = 'Address search is unavailable right now. You can still browse the map.'; }
  finally { btn.textContent = 'Search'; if (!document.body.classList.contains('pm-out')) btn.disabled = false; }
});

// ------------------------------------------------------------------ map
const style = await charcoalStyle();
const map = new maplibregl.Map({
  container: 'map', style, bounds: METRO, fitBoundsOptions: { padding: 20 }, minZoom: 7, maxZoom: 16, dragRotate: false,
  attributionControl: { compact: true }, cooperativeGestures: embedded,
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
(window as unknown as { __map: maplibregl.Map }).__map = map;
// The frame or the panel can change size at any time (iframe resize, phone rotation, stacked ↔ two columns).
new ResizeObserver(() => map.resize()).observe($('map'));

try { await loadFeed(); } catch { $('pm-sub').textContent = 'Purchases could not be loaded. Try again shortly.'; }
sub(); renderSide();
fetch('/api/public/proof-lookup?status=1', { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.json()).then((l: Lookup) => setNote(l)).catch(() => {});
// Staff preview of an unsaved placement (Register / Edit Placement in RG Maps): the parent page, same origin only, sends
// the draft CTA. Nothing is saved or counted here; the live placement keeps its saved settings until staff save.
if (preview && embedded) {
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || e.data.type !== 'rg-sdm:preview') return;
    const c = e.data.cta as { enabled?: boolean; label?: string; url?: string; position?: string } | null;
    for (const id of ['pm-pcta-above', 'pm-pcta-below']) { const b = $(id); b.hidden = true; b.innerHTML = ''; }
    if (c?.enabled) {
      const bar = $(c.position === 'above' ? 'pm-pcta-above' : 'pm-pcta-below');
      const href = /^https?:\/\//i.test(c.url ?? '') ? String(c.url) : '#';
      bar.innerHTML = `<a class="pm-cta" href="${esc(href)}" target="_blank" rel="noopener">${esc(c.label || 'Button label')}</a>`; bar.hidden = false;
    }
  });
  window.parent.postMessage({ type: 'rg-sdm:preview-ready' }, location.origin);
}
// Calls to action: the standalone /proof page may have one (server setting). A registered placement shows only its own CTA,
// above or below the map, as saved in RG Maps; the plain /proof embed shows none (the host page places its own).
fetch(`/api/public/proof-config${placementId ? `?placement=${placementId}` : ''}`, { cache: 'no-cache' }).then((r) => r.json()).then((c: Config) => {
  if (placementId) {
    const p = c.placement;
    if (!p || !p.active) { document.body.classList.add('pm-unavailable'); $('pm-off').hidden = false; return; }
    if (p.cta) {
      const bar = $(p.cta.position === 'above' ? 'pm-pcta-above' : 'pm-pcta-below');
      bar.innerHTML = `<a class="pm-cta" href="${esc(p.cta.url)}" target="_top" rel="noopener">${esc(p.cta.label)}</a>`; bar.hidden = false;
      bar.querySelector('a')!.addEventListener('click', () => beacon('cta'));
    }
    // The responsive embed (embed.js) sizes the frame from the saved placement, so a new height needs no new code.
    if (embedded) window.parent.postMessage({ type: 'rg-sdm:size', height: p.height, width: p.width }, '*');
    beacon('load');
    return;
  }
  if (embedded || !c.cta) return; const a = $<HTMLAnchorElement>('pm-cta'); a.href = c.cta.url; a.textContent = c.cta.label; a.hidden = false;
}).catch(() => {});

map.on('load', () => {
  map.addSource('pm-cards', { type: 'geojson', data: fc() });
  map.addSource('pm-sel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'pm-halo', type: 'circle', source: 'pm-cards', paint: { 'circle-radius': 14, 'circle-color': '#2563eb', 'circle-opacity': 0.22 } });
  map.addLayer({ id: 'pm-pins', type: 'circle', source: 'pm-cards', paint: { 'circle-radius': 8, 'circle-color': '#2563eb', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'pm-sel', type: 'circle', source: 'pm-sel', paint: { 'circle-radius': 12, 'circle-color': '#ffffff', 'circle-stroke-color': '#2563eb', 'circle-stroke-width': 5 } });
  map.on('click', (e) => {
    const box: [maplibregl.PointLike, maplibregl.PointLike] = [[e.point.x - 14, e.point.y - 14], [e.point.x + 14, e.point.y + 14]];
    const f = map.queryRenderedFeatures(box, { layers: ['pm-pins'] })[0];
    if (f) select(String(f.properties!.id), { popup: true, fly: false });
  });
  map.on('mousemove', (e) => { const f = map.queryRenderedFeatures([[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]], { layers: ['pm-pins'] }); map.getCanvas().style.cursor = f.length ? 'pointer' : ''; });
  if (cards.length) { const b = new maplibregl.LngLatBounds(); for (const c of cards) b.extend([c.lon, c.lat]); map.fitBounds(b, { padding: 60, maxZoom: 12, duration: 0 }); }
  document.body.classList.add('pm-ready');
});
