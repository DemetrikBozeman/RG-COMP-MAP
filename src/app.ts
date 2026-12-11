import maplibregl, { type Map as MLMap, type GeoJSONSource, type MapLayerMouseEvent, type ExpressionSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import {
  loadData, STATUS, STATUS_ORDER, TIERS, TIER_LABEL, k, range, money, esc, shortDate, miles, zoneRangeText,
  type Dataset, type Deal, type Comp, type Zone, type Tier, type DealStatus,
} from './data';
import { charcoalStyle, FONT_BOLD, FONT_REGULAR } from './basemap';
import { createDealLayer, type DealLayer } from './deal-layer';
import { dealPhotos, PHOTO_CAPTIONS } from './photos';
import { fly, fit, ease, reducedMotion } from './motion';
import { createSheet } from './sheet';
import { createSearch, type SearchHit } from './search';

type Mode = 'deals' | 'offers';
interface SearchResult { label: string; deals: Deal[]; comps: Comp[]; point?: [number, number] }

const state = {
  mode: 'deals' as Mode,
  tier: 'medium' as Tier,
  zone: null as string | null,
  hoverZone: null as string | null,
  deal: null as string | null,
  comp: null as string | null,
  photo: 0,
  statuses: new Set<DealStatus>(STATUS_ORDER),
  search: null as SearchResult | null,
};

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const panelBody = $('#panel-body');
const tip = $('#zone-tip');
const legend = $('#legend');
const isMobile = () => window.matchMedia('(max-width: 760px)').matches;

let data: Dataset;
let map: MLMap;
let dealLayer: DealLayer;
let metroBounds: maplibregl.LngLatBounds;
const sheet = createSheet($('#panel'), () => syncPadding());

boot().catch((err) => {
  console.error(err);
  panelBody.innerHTML = `<div class="empty"><h2>Map failed to load</h2><p>${esc(String(err.message || err))}</p></div>`;
});

async function boot() {
  const [d, style] = await Promise.all([loadData(), charcoalStyle()]);
  data = d;
  metroBounds = new maplibregl.LngLatBounds();
  for (const z of Object.values(data.zones)) { metroBounds.extend([z.bbox[0], z.bbox[1]]); metroBounds.extend([z.bbox[2], z.bbox[3]]); }

  map = new maplibregl.Map({
    container: 'map', style, bounds: metroBounds, fitBoundsOptions: { padding: { top: 24, bottom: 24, left: 24, right: isMobile() ? 24 : 440 } }, fadeDuration: 180,
    attributionControl: { compact: true }, maxZoom: 18.5, minZoom: 8, dragRotate: false, pitchWithRotate: false,
  });
  (window as unknown as { __map: MLMap }).__map = map;
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  map.addControl(new maplibregl.GeolocateControl({ fitBoundsOptions: { maxZoom: 15 } }), 'bottom-right');
  await new Promise<void>((r) => map.once('load', () => r()));
  syncPadding();
  fit(map, metroBounds, { padding: FIT, duration: 0 });

  addZoneLayers();
  addCompLayers();
  addSearchLayer();
  dealLayer = createDealLayer(map, data.deals, {
    onSelect: (deal) => selectDeal(deal.id),
    onHover: (deal) => markList('deal', deal?.id ?? null),
  });
  map.on('moveend', () => { if (state.mode === 'deals' && !state.deal && !state.search) renderPanel(); });

  wireTopbar();
  wirePanel();
  wireKeys();
  setMode(readHashMode(), false);
  document.body.classList.add('ready');
}

// ---------------------------------------------------------------- padding
/** Persistent map inset for the area covered by the side panel / bottom drawer. Camera moves then
 *  centre on the uncovered part of the map, so a selected pin or zone is never hidden by the panel. */
const FIT = { top: 40, bottom: 40, left: 40, right: 40 };
function panelInset() {
  if (isMobile()) return { top: 0, left: 0, right: 0, bottom: sheet ? sheet.visibleHeight() : 132 };
  const panel = document.getElementById('panel');
  return { top: 0, left: 0, bottom: 0, right: (panel?.offsetWidth ?? 400) + 12 };
}
function syncPadding() { if (map) map.setPadding(panelInset()); }
/** Map bounds of the part of the viewport not covered by the panel. */
function uncoveredBounds() {
  const c = map.getContainer(); const p = panelInset();
  return new maplibregl.LngLatBounds(map.unproject([p.left, c.clientHeight - p.bottom]), map.unproject([c.clientWidth - p.right, p.top]));
}

// ---------------------------------------------------------------- zones
function zoneLabelData(): GeoJSON.FeatureCollection {
  return { ...data.zoneLabels, features: data.zoneLabels.features.map((f: GeoJSON.Feature) => ({ ...f, properties: { ...f.properties, range: zoneRangeText(data.zones[f.properties!.zip], state.tier) } })) };
}
function addZoneLayers() {
  // Muted hatch for zones without approved pricing.
  const c = document.createElement('canvas'); c.width = c.height = 12; const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(160,166,178,0.35)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(0, 12); g.lineTo(12, 0); g.moveTo(-3, 3); g.lineTo(3, -3); g.moveTo(9, 15); g.lineTo(15, 9); g.stroke();
  map.addImage('hatch', { width: 12, height: 12, data: new Uint8Array(g.getImageData(0, 0, 12, 12).data.buffer) });

  map.addSource('zones', { type: 'geojson', data: data.zonesGeo });
  map.addSource('zone-labels', { type: 'geojson', data: zoneLabelData() });
  const hover: ExpressionSpecification = ['boolean', ['feature-state', 'hover'], false];
  const sel: ExpressionSpecification = ['boolean', ['feature-state', 'selected'], false];
  const anySel: ExpressionSpecification = ['boolean', ['feature-state', 'dim'], false];
  const before = map.getStyle().layers.find((l) => l.type === 'symbol')?.id; // keep street labels above fills
  map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: {
    'fill-color': ['case', ['get', 'approved'], '#4c8dff', '#7d828c'],
    'fill-opacity': ['case', sel, 0.2, hover, 0.17, anySel, 0.03, ['get', 'approved'], 0.085, 0.04],
    'fill-opacity-transition': { duration: 250 },
  } }, before);
  map.addLayer({ id: 'zones-hatch', type: 'fill', source: 'zones', filter: ['!', ['get', 'approved']], paint: { 'fill-pattern': 'hatch', 'fill-opacity': ['case', anySel, 0.35, 0.8] } }, before);
  map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', filter: ['get', 'approved'], paint: { 'line-color': '#4c8dff', 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 14, 1.6] } }, before);
  map.addLayer({ id: 'zones-line-review', type: 'line', source: 'zones', filter: ['!', ['get', 'approved']], paint: { 'line-color': '#8a909b', 'line-opacity': 0.55, 'line-width': 1, 'line-dasharray': [3, 2] } }, before);
  map.addLayer({ id: 'zones-glow', type: 'line', source: 'zones', layout: { 'line-join': 'round' }, paint: { 'line-color': '#6ea0ff', 'line-width': 9, 'line-blur': 6, 'line-opacity': ['case', sel, 0.55, 0] } });
  map.addLayer({ id: 'zones-active', type: 'line', source: 'zones', layout: { 'line-join': 'round' }, paint: {
    'line-color': ['case', ['get', 'approved'], '#a9c6ff', '#c3c7cf'],
    'line-width': ['case', sel, 2.6, hover, 2, 0], 'line-opacity': ['case', sel, 1, hover, 0.9, 0],
  } });
  map.addLayer({ id: 'zones-label', type: 'symbol', source: 'zone-labels', minzoom: 8.6, layout: {
    'text-field': ['format', ['upcase', ['get', 'name']], { 'font-scale': 0.78, 'text-font': ['literal', FONT_BOLD] }, '\n', {}, ['get', 'range'], { 'font-scale': 1.08, 'text-font': ['literal', FONT_BOLD] }],
    'text-font': FONT_REGULAR, 'text-size': ['interpolate', ['linear'], ['zoom'], 9, 11, 13, 14], 'text-letter-spacing': 0.02, 'text-line-height': 1.25, 'text-max-width': 9, 'text-padding': 4,
  }, paint: {
    'text-color': ['case', ['get', 'approved'], '#e8eefc', '#9aa0aa'], 'text-halo-color': '#121418', 'text-halo-width': 1.6,
    'text-opacity': ['interpolate', ['linear'], ['zoom'], 8.6, 0, 9.2, 1, 13.5, 1, 14.5, 0.25],
  } });

  map.on('mousemove', 'zones-fill', (e: MapLayerMouseEvent) => {
    if (state.mode !== 'offers') return;
    const zip = e.features?.[0]?.properties?.zip; if (!zip) return;
    map.getCanvas().style.cursor = 'pointer';
    setHoverZone(zip);
    showZoneTip(zip, e.point.x, e.point.y);
  });
  map.on('mouseleave', 'zones-fill', () => { map.getCanvas().style.cursor = ''; setHoverZone(null); tip.hidden = true; });
  map.on('click', (e) => {
    if (state.mode !== 'offers') return;
    const comp = map.queryRenderedFeatures(e.point, { layers: ['comps-dots'] })[0];
    if (comp) { selectComp(comp.properties!.id, { scroll: true }); return; }
    const z = map.queryRenderedFeatures(e.point, { layers: ['zones-fill'] })[0];
    if (z) { tip.hidden = true; selectZone(z.properties!.zip); }
  });
}
function setHoverZone(zip: string | null) {
  if (state.hoverZone === zip) return;
  if (state.hoverZone) map.setFeatureState({ source: 'zones', id: +state.hoverZone }, { hover: false });
  state.hoverZone = zip;
  if (zip) map.setFeatureState({ source: 'zones', id: +zip }, { hover: true });
  markList('zone', zip);
}
function showZoneTip(zip: string, x: number, y: number) {
  const z = data.zones[zip]; const g = z.guidance[state.tier];
  tip.innerHTML = `<div class="tip-head"><strong>${esc(z.name)}</strong><span>${z.zip}</span></div>
    ${z.approved
      ? `<div class="tip-range">${range(g.low, g.high)}</div><div class="tip-meta">${TIER_LABEL[state.tier]} rehab · ${g.evidence} comps</div>`
      : `<div class="tip-review">Review needed</div><div class="tip-meta">No approved pricing · ${Object.values(z.guidance).reduce((s, x) => s + x.evidence, 0)} comps on file</div>`}`;
  tip.hidden = false;
  const r = tip.getBoundingClientRect(); const mr = map.getContainer().getBoundingClientRect();
  tip.style.transform = `translate(${Math.min(x + 16, mr.width - r.width - 8)}px, ${Math.max(8, y - r.height - 14)}px)`;
}
function pulseSelection() {
  if (reducedMotion()) return;
  const t0 = performance.now();
  const sel: ExpressionSpecification = ['boolean', ['feature-state', 'selected'], false];
  const step = (t: number) => {
    const p = Math.min(1, (t - t0) / 1100);
    const o = 0.55 + 0.4 * Math.sin(p * Math.PI) ; const w = 9 + 10 * Math.sin(p * Math.PI);
    map.setPaintProperty('zones-glow', 'line-opacity', ['case', sel, o, 0]);
    map.setPaintProperty('zones-glow', 'line-width', ['case', sel, w, 0]);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function selectZone(zip: string | null, opts: { fly?: boolean } = {}) {
  const prev = state.zone;
  if (prev) map.setFeatureState({ source: 'zones', id: +prev }, { selected: false });
  for (const z of Object.keys(data.zones)) map.setFeatureState({ source: 'zones', id: +z }, { dim: !!zip && z !== zip });
  state.zone = zip; state.comp = null;
  if (zip) {
    map.setFeatureState({ source: 'zones', id: +zip }, { selected: true });
    if (isMobile()) sheet.set('half');
    if (opts.fly !== false) { const b = data.zones[zip].bbox; fit(map, [[b[0], b[1]], [b[2], b[3]]], { padding: FIT, maxZoom: 14 }); }
    pulseSelection();
  }
  updateComps();
  renderPanel();
}

// ---------------------------------------------------------------- comps
function compsFor(zip: string | null, tier: Tier) {
  if (!zip) return [];
  const z = data.zones[zip];
  return data.comps.filter((c) => c.zip === zip && (!z.approved || c.tier === tier)).sort((a, b) => b.soldDate.localeCompare(a.soldDate));
}
function addCompLayers() {
  map.addSource('comps', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'comps-halo', type: 'circle', source: 'comps', filter: ['==', ['get', 'id'], ''], paint: { 'circle-radius': 17, 'circle-color': '#ffffff', 'circle-opacity': 0.25, 'circle-blur': 0.35 } });
  map.addLayer({ id: 'comps-dots', type: 'circle', source: 'comps', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 15, 8], 'circle-color': '#dbe6ff', 'circle-stroke-color': '#4c8dff', 'circle-stroke-width': 2.5,
  } });
  map.addLayer({ id: 'comps-label', type: 'symbol', source: 'comps', minzoom: 12.5, layout: {
    'text-field': ['get', 'price'], 'text-font': FONT_BOLD, 'text-size': 12, 'text-offset': [0, 1.2], 'text-anchor': 'top',
  }, paint: { 'text-color': '#dbe6ff', 'text-halo-color': '#121418', 'text-halo-width': 1.6 } });
  map.on('mousemove', 'comps-dots', (e) => { map.getCanvas().style.cursor = 'pointer'; highlightComp(e.features![0].properties!.id); });
  map.on('mouseleave', 'comps-dots', () => { map.getCanvas().style.cursor = ''; highlightComp(state.comp); });
}
function updateComps() {
  const list = state.mode === 'offers' ? compsFor(state.zone, state.tier) : [];
  (map.getSource('comps') as GeoJSONSource).setData({ type: 'FeatureCollection', features: list.map((c) => ({ type: 'Feature', properties: { id: c.id, price: k(c.soldPrice) }, geometry: { type: 'Point', coordinates: [c.lon, c.lat] } })) });
  highlightComp(state.comp);
}
function highlightComp(id: string | null) {
  map.setFilter('comps-halo', ['==', ['get', 'id'], id ?? '']);
  map.setPaintProperty('comps-dots', 'circle-color', ['case', ['==', ['get', 'id'], id ?? ''], '#4c8dff', '#dbe6ff']);
  markList('comp', id);
}
function selectComp(id: string, opts: { scroll?: boolean; fly?: boolean } = {}) {
  const c = data.comps.find((x) => x.id === id); if (!c) return;
  if (state.mode !== 'offers') setMode('offers', false);
  if (state.zone !== c.zip) { if (data.zones[c.zip].approved) state.tier = c.tier; syncTierControls(); selectZone(c.zip, { fly: false }); }
  else if (data.zones[c.zip].approved && c.tier !== state.tier) { setTier(c.tier); }
  state.comp = id;
  highlightComp(id);
  if (opts.fly) fly(map, { center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 15) });
  const el = panelBody.querySelector<HTMLElement>(`[data-comp="${id}"]`);
  if (el) { el.classList.add('is-active'); if (opts.scroll) el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); }
}

// ---------------------------------------------------------------- search hits layer
function addSearchLayer() {
  map.addSource('search-hits', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'search-hits', type: 'circle', source: 'search-hits', paint: { 'circle-radius': 13, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.85 } });
}
function setSearchHits(points: [number, number][]) {
  (map.getSource('search-hits') as GeoJSONSource).setData({ type: 'FeatureCollection', features: points.map((p) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } })) });
}

// ---------------------------------------------------------------- deals
function visibleDeals() { return data.deals.filter((d) => state.statuses.has(d.status)); }
function selectDeal(id: string | null, opts: { fly?: boolean } = {}) {
  state.deal = id; state.photo = 0;
  dealLayer.setSelected(id);
  dealLayer.hideCard();
  if (id) {
    const d = data.deals.find((x) => x.id === id)!;
    if (isMobile()) sheet.set('half');
    syncPadding();
    // Keep the user's place: don't move the camera if the pin is already comfortably in the
    // uncovered part of the map; otherwise ease it into view (zooming in only when far out).
    const z = map.getZoom();
    const pt = map.project([d.lon, d.lat]); const c = map.getContainer(); const inset = panelInset();
    const inView = pt.x > 60 && pt.y > 60 && pt.x < c.clientWidth - inset.right - 60 && pt.y < c.clientHeight - inset.bottom - 60;
    if (opts.fly) fly(map, { center: [d.lon, d.lat], zoom: Math.max(z, 15.5) });
    else if (z < 13) ease(map, { center: [d.lon, d.lat], zoom: 14.5 });
    else if (!inView) ease(map, { center: [d.lon, d.lat] });
  }
  renderPanel();
}

// ---------------------------------------------------------------- mode & tier
function readHashMode(): Mode { return location.hash.includes('offers') ? 'offers' : 'deals'; }
function setMode(mode: Mode, animate = true) {
  state.mode = mode;
  document.body.classList.toggle('mode-deals', mode === 'deals');
  document.body.classList.toggle('mode-offers', mode === 'offers');
  for (const b of document.querySelectorAll<HTMLButtonElement>('.modes button')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
  history.replaceState(null, '', `#${mode}`);
  const zoneVis = mode === 'offers' ? 'visible' : 'none';
  for (const id of ['zones-fill', 'zones-hatch', 'zones-line', 'zones-line-review', 'zones-glow', 'zones-active', 'zones-label', 'comps-halo', 'comps-dots', 'comps-label']) map.setLayoutProperty(id, 'visibility', zoneVis);
  dealLayer.setVisible(mode === 'deals');
  tip.hidden = true;
  if (mode === 'offers') { if (state.deal) selectDeal(null); }
  else if (state.zone) { selectZone(null); }
  if (animate && !state.search && map.getZoom() > 11.5) fit(map, metroBounds, { padding: FIT });
  updateComps();
  renderLegend();
  renderPanel();
}
function setTier(t: Tier) {
  state.tier = t; state.comp = null;
  syncTierControls();
  (map.getSource('zone-labels') as GeoJSONSource).setData(zoneLabelData());
  if (state.hoverZone && !tip.hidden) { const m = tip.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/); if (m) showZoneTip(state.hoverZone, +m[1] - 16, +m[2] + tip.offsetHeight + 14); }
  updateComps();
  renderPanel({ animateFrom: true });
}
function tierButtons() {
  return TIERS.map((t) => `<button type="button" role="radio" data-tier="${t}" aria-checked="${t === state.tier}">${TIER_LABEL[t]}</button>`).join('');
}
function syncTierControls() {
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tier]')) b.setAttribute('aria-checked', String(b.dataset.tier === state.tier));
}

// ---------------------------------------------------------------- legend
function renderLegend() {
  if (state.mode === 'deals') {
    const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, data.deals.filter((d) => d.status === s).length]));
    legend.innerHTML = `<div class="legend-title">RG deal status</div>${STATUS_ORDER.map((s) => `<button type="button" class="legend-item" data-status="${s}" aria-pressed="${state.statuses.has(s)}"><span class="dot" style="--c:${STATUS[s].color}"></span>${STATUS[s].label}<span class="count">${counts[s]}</span></button>`).join('')}`;
  } else {
    legend.innerHTML = `<div class="legend-title">Offer zones</div>
      <div class="legend-item static"><span class="swatch approved"></span>Approved pricing</div>
      <div class="legend-item static"><span class="swatch review"></span>Review needed</div>
      <div class="legend-item static"><span class="dot comp"></span>Comp (evidence)</div>`;
  }
}

// ---------------------------------------------------------------- panel
function renderPanel(opts: { animateFrom?: boolean } = {}) {
  const scrollKeep = panelBody.scrollTop;
  let html = '';
  if (state.search) html = searchView(state.search);
  else if (state.mode === 'deals') html = state.deal ? dealView(data.deals.find((d) => d.id === state.deal)!) : dealListView();
  else html = state.zone ? zoneView(data.zones[state.zone]) : zoneListView();
  panelBody.innerHTML = html;
  sheet.setPeekLabel(panelBody.querySelector('.panel-head h2')?.textContent ?? '');
  if (opts.animateFrom) { panelBody.scrollTop = scrollKeep; animateNumbers(); }
  else panelBody.scrollTop = 0;
}

function dealListView() {
  const b = uncoveredBounds();
  const c = map.getCenter();
  const list = visibleDeals().filter((d) => b.contains([d.lon, d.lat])).sort((a, z) => miles([c.lng, c.lat], [a.lon, a.lat]) - miles([c.lng, c.lat], [z.lon, z.lat]));
  const total = visibleDeals().length;
  return `<div class="panel-head"><div><h2>Deals in view</h2><p class="muted">${list.length} of ${total} RG deals${state.statuses.size < STATUS_ORDER.length ? ' · filtered' : ''}</p></div></div>
    <div class="chips" role="group" aria-label="Filter by status">${STATUS_ORDER.map((s) => `<button type="button" class="chip" data-status="${s}" aria-pressed="${state.statuses.has(s)}"><span class="dot" style="--c:${STATUS[s].color}"></span>${STATUS[s].label}</button>`).join('')}</div>
    ${list.length ? `<ul class="list">${list.slice(0, 80).map((d) => dealRow(d)).join('')}</ul>` : `<div class="empty"><p>No deals in this view. Zoom out or clear filters.</p></div>`}`;
}
function dealRow(d: Deal, extra = '') {
  const st = STATUS[d.status]; const thumb = dealPhotos(d.photoSeed, 1)[0];
  return `<li><button type="button" class="row" data-action="deal" data-deal="${d.id}">
    <span class="thumb" style="background-image:url('${thumb}')"></span>
    <span class="row-main"><span class="row-title">${esc(d.address)}</span><span class="row-sub"><span class="dot" style="--c:${st.color}"></span>${st.label} · ${esc(d.zone)}</span>
    <span class="row-sub">${d.beds} bd · ${d.baths} ba · ${d.sqft.toLocaleString()} sqft${extra}</span></span>
    <span class="row-price">${k(d.status === 'marketing' || d.status === 'assigned' ? d.askingPrice : d.contractPrice)}</span></button></li>`;
}
function dealView(d: Deal) {
  const st = STATUS[d.status];
  const photos = dealPhotos(d.photoSeed, d.photoCount);
  const z = data.zones[d.zip];
  const nearby = data.deals.filter((x) => x.id !== d.id).map((x) => ({ x, m: miles([d.lon, d.lat], [x.lon, x.lat]) })).sort((a, b) => a.m - b.m).slice(0, 4);
  const spread = d.arv - d.askingPrice - d.repairEstimate;
  return `<div class="panel-head"><button type="button" class="back" data-action="back" aria-label="Back to deals">←</button>
      <div><h2>${esc(d.address)}</h2><p class="muted">${esc(d.zone)} · ${esc(d.city)}, MS ${d.zip} · ${d.id}</p></div>
      <span class="pill" style="--c:${st.color}">${st.label}</span></div>
    <figure class="gallery">
      <div class="gallery-main"><img src="${photos[state.photo]}" alt="${PHOTO_CAPTIONS[state.photo]} (illustration)" />
        <button type="button" class="gal-nav prev" data-action="photo" data-idx="${(state.photo + photos.length - 1) % photos.length}" aria-label="Previous photo">‹</button>
        <button type="button" class="gal-nav next" data-action="photo" data-idx="${(state.photo + 1) % photos.length}" aria-label="Next photo">›</button>
        <figcaption>${PHOTO_CAPTIONS[state.photo]} · ${state.photo + 1}/${photos.length} · illustration</figcaption></div>
      <div class="thumbs">${photos.map((p, i) => `<button type="button" data-action="photo" data-idx="${i}" aria-label="Photo ${i + 1}" aria-current="${i === state.photo}" style="background-image:url('${p}')"></button>`).join('')}</div>
    </figure>
    <section class="stats">
      <div><span>Contract</span><strong>${money(d.contractPrice)}</strong></div>
      <div><span>Asking (dispo)</span><strong>${money(d.askingPrice)}</strong></div>
      <div><span>ARV</span><strong>${money(d.arv)}</strong></div>
      <div><span>Repairs est.</span><strong>${money(d.repairEstimate)}</strong></div>
      <div><span>Assignment</span><strong>${money(d.assignmentFee)}</strong></div>
      <div><span>Buyer spread</span><strong class="${spread < 0 ? 'neg' : ''}">${money(spread)}</strong></div>
    </section>
    <section class="facts">
      <div><span>Rehab tier</span><strong>${TIER_LABEL[d.tier]}</strong></div>
      <div><span>Beds</span><strong>${d.beds}</strong></div>
      <div><span>Baths</span><strong>${d.baths}</strong></div>
      <div><span>Sq ft</span><strong>${d.sqft.toLocaleString()}</strong></div>
      <div><span>Built</span><strong>${d.yearBuilt}</strong></div>
      <div><span>Contract date</span><strong>${shortDate(d.contractDate)}</strong></div>
      ${d.daysToClose ? `<div><span>Days to close</span><strong>${d.daysToClose}</strong></div>` : ''}
    </section>
    <section class="crosslink"><div><span class="muted">${esc(z.name)} offer guidance · ${TIER_LABEL[d.tier]}</span><strong>${z.approved ? range(z.guidance[d.tier].low, z.guidance[d.tier].high) : 'Review needed'}</strong></div>
      <button type="button" class="btn ghost" data-action="open-zone" data-zip="${d.zip}" data-t="${d.tier}">Open in Offer Map</button></section>
    <h3>Nearby deals</h3>
    <ul class="list">${nearby.map(({ x, m }) => dealRow(x, ` · ${m.toFixed(1)} mi`)).join('')}</ul>`;
}

function zoneListView() {
  const zones = Object.values(data.zones).sort((a, b) => Number(b.approved) - Number(a.approved) || a.name.localeCompare(b.name));
  const row = (z: Zone) => `<li><button type="button" class="row zone-row ${z.approved ? '' : 'review'}" data-action="zone" data-zone="${z.zip}">
      <span class="zone-swatch"></span><span class="row-main"><span class="row-title">${esc(z.name)}</span><span class="row-sub">ZIP ${z.zip} · ${z.approved ? `${z.guidance[state.tier].evidence} comps` : 'pricing not approved'}</span></span>
      <span class="row-price ${z.approved ? '' : 'muted'}">${zoneRangeText(z, state.tier)}</span></button></li>`;
  return `<div class="panel-head"><div><h2>Offer zones</h2><p class="muted">Hover or focus a zone to preview, select to lock it.</p></div></div>
    <div class="tier-control panel-tier" role="radiogroup" aria-label="Rehab tier">${tierButtons()}</div>
    <h3>Approved pricing</h3><ul class="list">${zones.filter((z) => z.approved).map(row).join('')}</ul>
    <h3>Review needed</h3><ul class="list">${zones.filter((z) => !z.approved).map(row).join('')}</ul>`;
}

function zoneView(z: Zone) {
  const g = z.guidance[state.tier];
  const comps = compsFor(z.zip, state.tier);
  const tier = { light: [15000, 20000], medium: [25000, 30000], heavy: [35000, 40000] }[state.tier];
  const head = `<div class="panel-head"><button type="button" class="back" data-action="back" aria-label="Back to all zones">←</button>
      <div><h2>${esc(z.name)}</h2><p class="muted">ZIP ${z.zip} · Jackson metro</p></div>
      ${z.approved ? '<span class="badge approved">Approved</span>' : '<span class="badge review">Review needed</span>'}</div>
    <div class="tier-control panel-tier" role="radiogroup" aria-label="Rehab tier">${tierButtons()}</div>`;
  const evidence = `<h3>${z.approved ? `Evidence · ${TIER_LABEL[state.tier]} rehab` : 'Comps on file'} <span class="muted">(${comps.length})</span></h3>
    <ul class="list evidence">${comps.map((c, i) => compRow(c, i)).join('') || '<li class="empty"><p>No comps yet.</p></li>'}</ul>`;
  if (!z.approved) {
    return `${head}<section class="guidance review"><span class="label">Offer guidance</span><div class="big">Review needed</div>
      <p>Pricing for this zone hasn't been approved. Use the comps below as research only; don't quote a range to sellers.</p>
      ${z.draftOfferMin ? `<p class="draft">Draft anchor (not approved): <strong>${range(z.draftOfferMin, z.draftOfferMax)}</strong></p>` : ''}
      ${z.anchor ? `<p class="muted">${esc(z.anchor)}</p>` : ''}</section>${evidence}`;
  }
  const maoNote = (g.maoHigh ?? 0) <= 0 ? `<p class="flag">Formula spread is negative at this tier: flag for manual review.</p>` : '';
  return `${head}<section class="guidance"><span class="label">Offer range · ${TIER_LABEL[state.tier]} rehab</span>
      <div class="big"><span data-num="${g.low}">${k(g.low!)}</span> – <span data-num="${g.high}">${k(g.high!)}</span></div>
      <p class="muted">Middle 50% of ${g.evidence} as-is investor sales at this tier (${range(g.asIsLow, g.asIsHigh)}), less the ${k(g.fee ?? 10000)} assignment target.</p></section>
    <section class="facts three">
      <div><span>ARV range</span><strong>${range(z.arvMin, z.arvMax)}</strong></div>
      <div><span>Repair band</span><strong>${range(tier[0], tier[1])}</strong></div>
      <div><span>Evidence</span><strong>${g.evidence} comps</strong></div>
    </section>
    <p class="formula"><strong>Formula check: ${range(g.maoLow, g.maoHigh)}</strong><br>MAO = ARV × ${Math.round((g.buyPct ?? 0.7) * 100)}% − (repairs + $10K cushion) − $8K closing − $10K assignment${g.buyPct === 0.65 ? ' · 65% conservative-ZIP cap applies' : ''}</p>
    ${maoNote}
    <section class="notes"><div><span>Wholesale</span><p>${esc(z.wholesale ?? '')}</p></div><div><span>Buy &amp; hold</span><p>${esc(z.hold ?? '')}</p></div></section>
    ${evidence}`;
}
function compRow(c: Comp, i: number) {
  return `<li style="--i:${i}"><button type="button" class="row comp-row" data-action="comp" data-comp="${c.id}">
    <span class="comp-dot"></span><span class="row-main"><span class="row-title">${esc(c.address)}</span>
    <span class="row-sub">Sold ${shortDate(c.soldDate)} · ${TIER_LABEL[c.tier]} rehab</span>
    <span class="row-sub">${c.beds} bd · ${c.baths} ba · ${c.sqft.toLocaleString()} sqft · $${Math.round(c.soldPrice / c.sqft)}/sqft</span></span>
    <span class="row-price">${k(c.soldPrice)}</span></button></li>`;
}

function searchView(s: SearchResult) {
  const head = `<div class="panel-head"><button type="button" class="back" data-action="clear-search" aria-label="Clear search">←</button>
    <div><h2>${esc(s.label)}</h2><p class="muted">${s.deals.length} deals · ${s.comps.length} comps${s.point ? ' within ¾ mi' : ''}</p></div></div>`;
  if (!s.deals.length && !s.comps.length) return `${head}<div class="empty"><p>No RG records match. Try another street or zoom the map.</p></div>`;
  return `${head}${s.deals.length ? `<h3>RG deals</h3><ul class="list">${s.deals.map((d) => dealRow(d)).join('')}</ul>` : ''}
    ${s.comps.length ? `<h3>Comps</h3><ul class="list evidence">${s.comps.map((c, i) => compRow(c, i)).join('')}</ul>` : ''}`;
}

function animateNumbers() {
  if (reducedMotion()) return;
  for (const el of panelBody.querySelectorAll<HTMLElement>('[data-num]')) {
    const target = Number(el.dataset.num); const prev = Number(el.dataset.prev ?? target * 0.85); const t0 = performance.now();
    const step = (t: number) => { const p = Math.min(1, (t - t0) / 450); const e = 1 - (1 - p) ** 3; el.textContent = k(Math.round((prev + (target - prev) * e) / 500) * 500); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
}

// Reflect map hover/selection in the list.
function markList(kind: 'deal' | 'zone' | 'comp', id: string | null) {
  for (const el of panelBody.querySelectorAll(`[data-${kind}].is-hover`)) el.classList.remove('is-hover');
  if (kind === 'comp') for (const el of panelBody.querySelectorAll('[data-comp].is-active')) if ((el as HTMLElement).dataset.comp !== state.comp) el.classList.remove('is-active');
  if (id) panelBody.querySelector(`[data-${kind}="${id}"]`)?.classList.add('is-hover');
}

// ---------------------------------------------------------------- wiring
function wirePanel() {
  panelBody.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action],[data-status],[data-tier]'); if (!el) return;
    if (el.dataset.tier) { setTier(el.dataset.tier as Tier); return; }
    if (el.dataset.status && !el.dataset.action) { toggleStatus(el.dataset.status as DealStatus); return; }
    switch (el.dataset.action) {
      case 'deal': { const id = el.dataset.deal!; if (state.mode !== 'deals') setMode('deals', false); const fromSearch = !!state.search; state.search = fromSearch ? state.search : null; if (fromSearch) { state.search = null; setSearchHits([]); } selectDeal(id, { fly: fromSearch }); break; }
      case 'zone': selectZone(el.dataset.zone!); break;
      case 'comp': { const fromSearch = !!state.search; if (fromSearch) { state.search = null; setSearchHits([]); } selectComp(el.dataset.comp!, { fly: true }); if (fromSearch) renderPanel(); break; }
      case 'back': if (state.mode === 'deals') selectDeal(null); else { selectZone(null); fit(map, metroBounds, { padding: FIT }); } break;
      case 'photo': state.photo = Number(el.dataset.idx); renderPanel({ animateFrom: true }); break;
      case 'clear-search': clearSearch(); break;
      case 'open-zone': state.tier = el.dataset.t as Tier; setMode('offers', false); syncTierControls(); (map.getSource('zone-labels') as GeoJSONSource).setData(zoneLabelData()); selectZone(el.dataset.zip!); break;
    }
  });
  const hoverHandler = (e: Event) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-deal],[data-zone],[data-comp]');
    if (el?.dataset.deal) dealLayer.setHighlighted(el.dataset.deal);
    else if (el?.dataset.zone) { setHoverZone(el.dataset.zone); const z = data.zones[el.dataset.zone]; const p = map.project(z.label); showZoneTip(el.dataset.zone, p.x, p.y); }
    else if (el?.dataset.comp) highlightComp(el.dataset.comp);
  };
  const leaveHandler = (e: Event) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-deal],[data-zone],[data-comp]'); if (!el) return;
    if (el.dataset.deal) dealLayer.setHighlighted(null);
    if (el.dataset.zone) { setHoverZone(null); tip.hidden = true; }
    if (el.dataset.comp) highlightComp(state.comp);
  };
  panelBody.addEventListener('mouseover', hoverHandler); panelBody.addEventListener('focusin', hoverHandler);
  panelBody.addEventListener('mouseout', leaveHandler); panelBody.addEventListener('focusout', leaveHandler);
  legend.addEventListener('click', (e) => { const el = (e.target as HTMLElement).closest<HTMLElement>('[data-status]'); if (el) toggleStatus(el.dataset.status as DealStatus); });
}
function toggleStatus(s: DealStatus) {
  if (state.statuses.has(s) && state.statuses.size === 1) state.statuses = new Set(STATUS_ORDER);
  else if (state.statuses.size === STATUS_ORDER.length) state.statuses = new Set([s]);
  else state.statuses.has(s) ? state.statuses.delete(s) : state.statuses.add(s);
  dealLayer.setDeals(visibleDeals());
  renderLegend(); renderPanel({ animateFrom: true });
}
function wireTopbar() {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.modes button')) b.addEventListener('click', () => { if (state.search) clearSearch(false); setMode(b.dataset.mode as Mode); });
  const top = $('.top-tier'); top.innerHTML = tierButtons();
  top.addEventListener('click', (e) => { const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tier]')?.dataset.tier; if (t) setTier(t as Tier); });
  createSearch($('#search') as HTMLInputElement, $('#suggest'), data, onSearchPick, onFreeSearch);
  const mt = $('#motion-toggle');
  mt.addEventListener('click', () => { const r = document.documentElement.dataset.motion === 'reduced'; document.documentElement.dataset.motion = r ? '' : 'reduced'; mt.textContent = `Motion: ${r ? 'system' : 'reduced'}`; });
  window.addEventListener('resize', () => { syncPadding(); });
}
function wireKeys() {
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).matches('input, textarea')) return;
    if (e.key === 'Escape') { if (state.search) clearSearch(); else if (state.deal) selectDeal(null); else if (state.zone) { selectZone(null); fit(map, metroBounds, { padding: FIT }); } }
    if (state.mode === 'offers' && ['1', '2', '3'].includes(e.key)) setTier(TIERS[Number(e.key) - 1]);
    if (e.key === '/') { e.preventDefault(); ($('#search') as HTMLInputElement).focus(); }
  });
}

// ---------------------------------------------------------------- search
function onSearchPick(hit: SearchHit) {
  tip.hidden = true;
  if (hit.kind === 'zone') { state.search = null; setSearchHits([]); if (state.mode !== 'offers') setMode('offers', false); selectZone(hit.zip); return; }
  if (hit.kind === 'deal') { state.search = null; setSearchHits([]); if (state.mode !== 'deals') setMode('deals', false); selectDeal(hit.id, { fly: true }); return; }
  if (hit.kind === 'comp') { state.search = null; setSearchHits([]); selectComp(hit.id, { fly: true, scroll: true }); return; }
  // Street: show every matching record and frame them.
  const deals = data.deals.filter((d) => d.street === hit.street);
  const comps = data.comps.filter((c) => c.street === hit.street);
  showSearch({ label: hit.street, deals, comps });
}
async function onFreeSearch(q: string) {
  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=1&lang=en&bbox=-90.75,31.95,-89.75,32.65`;
    const r = await fetch(url).then((x) => x.json());
    const f = r.features?.[0];
    if (!f) { showSearch({ label: `“${q}”`, deals: [], comps: [] }); return; }
    const p = f.geometry.coordinates as [number, number];
    const near = <T extends { lon: number; lat: number }>(arr: T[]) => arr.filter((x) => miles(p, [x.lon, x.lat]) <= 0.75).sort((a, b) => miles(p, [a.lon, a.lat]) - miles(p, [b.lon, b.lat]));
    const label = [f.properties.housenumber, f.properties.street ?? f.properties.name].filter(Boolean).join(' ') || q;
    showSearch({ label, deals: near(data.deals), comps: near(data.comps), point: p });
  } catch { showSearch({ label: `“${q}”`, deals: [], comps: [] }); }
}
function showSearch(s: SearchResult) {
  if (state.deal) { state.deal = null; dealLayer.setSelected(null); }
  state.search = s;
  const pts: [number, number][] = [...s.deals.map((d) => [d.lon, d.lat] as [number, number]), ...s.comps.map((c) => [c.lon, c.lat] as [number, number])];
  setSearchHits(pts);
  if (s.point) pts.push(s.point);
  if (isMobile()) sheet.set('half');
  if (pts.length === 1) fly(map, { center: pts[0], zoom: 16 });
  else if (pts.length) { const b = new maplibregl.LngLatBounds(pts[0], pts[0]); for (const p of pts) b.extend(p); fit(map, b, { padding: FIT, maxZoom: 16 }); }
  renderPanel();
}
function clearSearch(rerender = true) {
  state.search = null; setSearchHits([]);
  ($('#search') as HTMLInputElement).value = '';
  if (rerender) renderPanel();
}
