import maplibregl, { type Map as MLMap, type GeoJSONSource, type MapLayerMouseEvent, type ExpressionSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import './workset.css';
import './workspace.css';
import './history.css';
import {
  loadData, loadLiveData, STATUS, STATUS_ORDER, TIERS, TIER_LABEL, SOURCE_LABEL, k, range, money, esc, shortDate, miles, zoneRangeText, bandText, bandLabel, dealPrice, opt,
  COMP_SOURCES, COMP_COLOR, COMP_SOURCE_LABEL, compSource, DEAL_VIEWS,
  type Dataset, type Deal, type Comp, type Zone, type Tier, type DealStatus, type DriveLink, type SourceId,
} from './data';
import { charcoalStyle, lightStyle, FONT_BOLD, FONT_REGULAR } from './basemap';
import { createDealLayer, type DealLayer } from './deal-layer';
import { dealPhotos, PHOTO_CAPTIONS } from './photos';
import { fly, fit, ease, reducedMotion } from './motion';
import { createSheet } from './sheet';
import { createCompSet, type CompSet, type Subject } from './compset';
import type { SubjectCandidate } from './subject';
import { snapshotReport, type ReportRow, type ReportSnapshot } from './report';
import type { StyleSpecification } from 'maplibre-gl';
import { loadStore, reloadCol, apiGet, apiPost, type StoreState, type RangeRecord, type ReportSummary, type PropertyRecord } from './api';
import { applyOverlay, groupProperties, addressKey, type PropertyGroup } from './overlay';
import { computeGuidance, gapCheck, exitPrice, type Guidance } from './guidance';
import { DEFAULT_REQ, matches, widen, type Requirements, type PriceType, type Condition } from './requirements';
import { workspaceView, SUBJECT_FIELDS } from './workspace';
import { previewReport, openPastReports, type ReportsCtx } from './reports-ui';
import { createUnifiedSearch, type Hit } from './unified-search';
import { rgNearSection, replayHtml, dealFormBody, dealFormValues, downloadCsv, dealCsvRows, leadOf, isRgDeal, DEFAULT_NEAR, type NearFilter, type EvidenceKind } from './history';
import { offersLogHtml, offerCsvRows, filterOffers, offerDetailBody, newOfferBody, estimateBody, addOffersLayer, setOffersLayer, OFFER_COLOR, EMPTY_OFFER_FILTER, type OfferFilter } from './offers-log';
import { addNeighborhoodLayers, setNeighborhoodLayer, createDrawer, drawBanner, nbhListHtml, nbhDetailHtml, nbhStats, suggestClusters, neighborhoodAt, inRing, type Drawer, type Ring } from './neighborhoods';
import { trendHtml } from './trends';
import { geocodeLookup } from './subject';
import type { DealRecord, OfferRecord, NeighborhoodRecord } from './api';

type Mode = 'deals' | 'offers';
interface SearchResult { label: string; deals: Deal[]; comps: Comp[]; point?: [number, number] }

const state = {
  mode: 'deals' as Mode,
  tier: 'medium' as Tier,
  zone: null as string | null,
  hoverZone: null as string | null,
  deal: null as string | null,
  comp: null as string | null,
  /** Comp-layer source filter (live mode): Atlas, USA Property Hunters, RG closings. */
  compSources: new Set<SourceId>(COMP_SOURCES),
  photo: 0,
  statuses: new Set<DealStatus>(STATUS_ORDER),
  search: null as SearchResult | null,
  /** Panel shows the subject workspace (details → guidance → comps). "Browse zones" turns it off. */
  subjectOpen: false,
  /** Comp requirements for the subject's candidate list. */
  req: { ...DEFAULT_REQ } as Requirements,
  reqOpen: false,
  theme: 'dark' as 'dark' | 'light',
  /** Waiting for a map click: move the subject pin, or propose a corrected pin for a record. */
  pinMode: null as null | { kind: 'subject' } | { kind: 'comp'; id: string; reason: string },
  /** Saved reports for the current subject address (null until loaded). */
  pastCount: null as number | null,
  /** "What has RG done near here?" filters. */
  near: { ...DEFAULT_NEAR } as NearFilter,
  /** Deal Map lead-source filter (null = all lead sources). */
  leads: null as Set<string> | null,
  /** Offer Map side views: the offers log, the neighborhood list, or one neighborhood. */
  panel: null as null | 'offers' | 'nbh' | `nbh:${string}`,
  offerFilter: { ...EMPTY_OFFER_FILTER } as OfferFilter,
  offersLayer: false,
  nbhPreview: null as null | { polygon: Ring; name: string },
  /** Neighborhood being re-drawn (null while drawing a new one). */
  drawEdit: null as string | null,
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
let workset: CompSet;
let baseStyle: StyleSpecification;
let who: { email: string; via: string } | null = null;
let subjectMarker: maplibregl.Marker | null = null;
let store: StoreState;
let groups = new Map<string, PropertyGroup>();
let lightP: Promise<StyleSpecification> | null = null;
let pickPopup: maplibregl.Popup | null = null;
let drawer: Drawer;
const sheet = createSheet($('#panel'), () => syncPadding());

// ---------------------------------------------------------------- URL (deep links)
// /map?view=offers[&zip=39209][&tier=light]      Offer Map (Acquisitions)
// /map?view=deals[&status=closed][&deal=RG-003]  Deal Map (Dispositions); status takes a comma list
//   status=closed | active | fell_through (Deal Map views) · lead=PPC,Referral (lead sources)
// /map?view=offers&panel=offers-log | neighborhoods  Offers log / neighborhood zones
// /map?view=offers&layers=offers-made               Offers Made map layer on
// &demo=1                                         sample data instead of live records
const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';
const initial = {
  mode: (params.get('view') === 'offers' || (!params.get('view') && location.hash.includes('offers')) ? 'offers' : 'deals') as Mode,
  tier: (TIERS as string[]).includes(params.get('tier') ?? '') ? (params.get('tier') as Tier) : null,
  zip: params.get('zip'),
  deal: params.get('deal'),
  comp: params.get('comp'),
  compSources: (params.get('sources') ?? '').split(',').map((x) => x.trim().toLowerCase()).filter((x): x is SourceId => (COMP_SOURCES as string[]).includes(x)),
  statuses: (params.get('status') ?? '').split(',').map((x) => x.trim().toLowerCase().replace(/[\s-]+/g, '_')).flatMap((x) => DEAL_VIEWS.find((v) => v.id === x && v.id !== 'all')?.statuses ?? [x]).filter((x): x is DealStatus => (STATUS_ORDER as string[]).includes(x)),
  leads: (params.get('lead') ?? '').split(',').map((x) => x.trim()).filter(Boolean),
  panel: params.get('panel') === 'offers-log' ? 'offers' as const : params.get('panel') === 'neighborhoods' ? 'nbh' as const : null,
  offersLayer: (params.get('layers') ?? '').split(',').includes('offers-made'),
};
let urlReady = false;
function syncUrl() {
  if (!urlReady) return;
  const q = new URLSearchParams();
  q.set('view', state.mode);
  if (state.mode === 'deals') {
    if (state.statuses.size < STATUS_ORDER.length) { const v = currentDealView(); q.set('status', v && v !== 'all' ? v : STATUS_ORDER.filter((s) => state.statuses.has(s)).join(',')); }
    if (state.leads) q.set('lead', [...state.leads].join(','));
    if (state.deal) q.set('deal', state.deal);
  } else {
    q.set('tier', state.tier);
    if (state.zone) q.set('zip', state.zone);
    if (data?.live && state.compSources.size < COMP_SOURCES.length) q.set('sources', COMP_SOURCES.filter((x) => state.compSources.has(x)).join(','));
    if (data?.live && state.comp) q.set('comp', state.comp);
    if (state.panel === 'offers') q.set('panel', 'offers-log'); else if (state.panel) q.set('panel', 'neighborhoods');
    if (state.offersLayer) q.set('layers', 'offers-made');
  }
  if (DEMO) q.set('demo', '1');
  history.replaceState(null, '', `${location.pathname}?${q.toString().replace(/%2C/g, ',')}`);
}

boot().catch((err) => {
  if (err?.status === 401) { location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`); return; }
  console.error(err);
  panelBody.innerHTML = `<div class="empty"><h2>Map failed to load</h2><p>${esc(String(err.message || err))}</p></div>`;
});

async function session(): Promise<{ email: string; via: string } | null> {
  const r = await fetch('/api/session', { credentials: 'same-origin' });
  if (r.status === 401) throw Object.assign(new Error('Sign-in required'), { status: 401 });
  return r.ok ? r.json() : null;
}

async function boot() {
  who = await session();
  // Dialogs must sit above the report overlay, which is a direct child of <body>.
  document.body.append($('#dialog-host'));
  const [d, style] = await Promise.all([DEMO ? loadData() : loadLiveData(), charcoalStyle()]);
  data = d; baseStyle = JSON.parse(JSON.stringify(style));
  store = await loadStore();
  refreshOverlay();
  workset = createCompSet(DEMO ? 'demo' : 'live');
  workset.prune(new Set(data.comps.map((c) => c.id)));
  renderIdentity(who);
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
  addNeighborhoodLayers(map);
  addOffersLayer(map);
  drawer = createDrawer(map, () => { if (drawer.active) renderPanel({ animateFrom: true }); });
  dealLayer = createDealLayer(map, data.deals, {
    onSelect: (deal) => selectDeal(deal.id),
    onHover: (deal) => markList('deal', deal?.id ?? null),
  });
  map.on('moveend', () => { if (state.mode === 'deals' && !state.deal && !state.search) renderPanel(); });

  wireTopbar();
  wirePanel();
  wireKeys();
  wireTray();
  workset.onChange(onWorksetChange);
  if (workset.subject) { placeSubjectMarker(workset.subject); state.subjectOpen = initial.mode === 'offers' && !initial.zip && !initial.comp; void loadPastCount(); }
  // Deep-link state, applied before the first render.
  if (initial.tier) state.tier = initial.tier; else if (workset.subject?.tier) state.tier = workset.subject.tier;
  syncTierControls(); (map.getSource('zone-labels') as GeoJSONSource).setData(zoneLabelData());
  if (initial.leads.length) state.leads = new Set(initial.leads);
  if (initial.statuses.length) state.statuses = new Set(initial.statuses);
  dealLayer.setDeals(visibleDeals());
  state.panel = initial.panel; state.offersLayer = initial.offersLayer;
  if (state.panel) state.subjectOpen = false;
  setMode(initial.mode, false);
  if (initial.compSources.length) state.compSources = new Set(initial.compSources);
  if (initial.mode === 'offers' && initial.zip && data.zones[initial.zip]) selectZone(initial.zip);
  if (initial.mode === 'offers' && data.live && initial.comp && data.comps.some((c) => c.id === initial.comp)) selectComp(initial.comp, { fly: true });
  if (initial.mode === 'offers') { updateComps(); renderLegend(); }
  if (initial.mode === 'deals' && initial.deal && data.deals.some((x) => x.id === initial.deal)) selectDeal(initial.deal, { fly: true });
  urlReady = true; syncUrl();
  renderTray();
  try { if (localStorage.getItem('rgmaps.theme') === 'light') void toggleStyle(); } catch { /* ignore */ }
  document.body.classList.add('ready');
}

function renderIdentity(who: { email: string; via: string } | null) {
  document.body.classList.toggle('demo', DEMO);
  const q = new URLSearchParams(location.search); if (DEMO) q.delete('demo'); else q.set('demo', '1');
  const other = `${location.pathname}?${q.toString().replace(/%2C/g, ',')}`;
  $('#data-mode').innerHTML = DEMO
    ? `<span class="mode-chip demo" title="Seeded sample records on real streets">Demo · sample data</span><a href="${esc(other)}">Live data</a>`
    : `<span class="mode-chip live">Live data</span><a href="${esc(other)}" title="Seeded sample records for demos and training">Demo</a>`;
  $('#account').innerHTML = who ? `<span class="who" title="Signed in via ${esc(who.via)}">${esc(who.email)}${store?.config?.approver ? ' <span class="role-chip" title="Can approve offer ranges and pin corrections">Approver</span>' : ''}</span><form method="post" action="/logout"><button type="submit">Sign out</button></form>` : '';
  const note = $('#data-note');
  note.textContent = DEMO
    ? 'Demo mode: sample comps & deals on real streets'
    : `Live: ${data.sources.filter((x) => x.loaded).map((x) => `${x.label} (${x.count}${x.mapped < x.count ? `, ${x.count - x.mapped} not on map` : ''})`).join(', ')} · offer bands are Draft until approved`;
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
  // Muted hatch for zones without approved pricing (re-added after a basemap switch).
  addHatch();
  map.on('styleimagemissing', (e) => { if (e.id === 'hatch') addHatch(); });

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
    if (state.pinMode) { void onPinClick(e.lngLat.lng, e.lngLat.lat); return; }
    if (drawer.active) { drawer.add(e.lngLat.lng, e.lngLat.lat); return; }
    if (state.mode !== 'offers') return;
    const off = state.offersLayer ? map.queryRenderedFeatures(e.point, { layers: ['offers-made'] })[0] : null;
    if (off) { openOfferDialog(off.properties!.id); return; }
    const comp = map.queryRenderedFeatures(e.point, { layers: ['comps-picked', 'comps-dots'] })[0];
    if (comp) { selectComp(comp.properties!.id, { scroll: true }); showPickPopup(comp.properties!.id); return; }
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
      ? `<div class="tip-range">${bandText(z, state.tier)} <span class="tag ${z.bandStatus}">${bandLabel(z)}</span></div><div class="tip-meta">${TIER_LABEL[state.tier]} rehab · ${evidenceText(g.evidence)}${g.market ? ` · ${g.market} market comps` : ''}</div>`
      : `<div class="tip-review">Review needed</div><div class="tip-meta">No pricing inputs · ${evidenceText(data.live ? g.evidence : Object.values(z.guidance).reduce((s, x) => s + x.evidence, 0), true)}${g.market ? ` · ${g.market} market comps` : ''}</div>`}`;
  tip.hidden = false;
  const r = tip.getBoundingClientRect(); const mr = map.getContainer().getBoundingClientRect();
  tip.style.transform = `translate(${Math.min(x + 16, mr.width - r.width - 8)}px, ${Math.max(8, y - r.height - 14)}px)`;
}
function evidenceText(n: number, onFile = false) {
  return data.live ? `${n} ${n === 1 ? 'record' : 'records'}${onFile ? ' on file' : ''}` : `${n} comps${onFile ? ' on file' : ''}`;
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
  queueMicrotask(syncUrl);
  for (const z of Object.keys(data.zones)) map.setFeatureState({ source: 'zones', id: +z }, { dim: !!zip && z !== zip });
  state.zone = zip; state.comp = null; if (zip) state.subjectOpen = false;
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
const compVisible = (c: Comp) => !data.live || state.compSources.has(compSource(c));
/** Tiered evidence for a zone: RG closings (live) / sample comps (demo). */
function compsFor(zip: string | null, tier: Tier) {
  if (!zip) return [];
  const z = data.zones[zip];
  return data.comps.filter((c) => c.zip === zip && compVisible(c) && (data.live ? c.tier != null && (!z.approved || c.tier === tier) : !z.approved || c.tier === tier)).sort((a, b) => (b.soldDate ?? '').localeCompare(a.soldDate ?? '') || a.address.localeCompare(b.address));
}
/** Market comps in a zone with no rehab tier recorded (Atlas, USA Property Hunters). */
function marketCompsFor(zip: string | null) {
  if (!zip || !data.live) return [];
  return data.comps.filter((c) => c.zip === zip && c.tier == null && compVisible(c)).sort((a, b) => a.address.localeCompare(b.address));
}
const compPrice = (c: Comp) => c.price ?? c.soldPrice ?? null;
function addCompLayers() {
  map.addSource('comps', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'comps-halo', type: 'circle', source: 'comps', filter: ['==', ['get', 'id'], ''], paint: { 'circle-radius': 17, 'circle-color': '#ffffff', 'circle-opacity': 0.25, 'circle-blur': 0.35 } });
  map.addLayer({ id: 'comps-dots', type: 'circle', source: 'comps', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, ['case', ['==', ['get', 'cand'], 1], 5, 3.5], 15, ['case', ['==', ['get', 'cand'], 1], 8, 5.5]],
    'circle-color': ['get', 'fill'], 'circle-stroke-color': ['get', 'stroke'], 'circle-stroke-width': ['case', ['==', ['get', 'cand'], 1], 2.5, 1],
    'circle-opacity': ['case', ['==', ['get', 'cand'], 1], 1, 0.35], 'circle-stroke-opacity': ['case', ['==', ['get', 'cand'], 1], 1, 0.35],
  } });
  // Candidates for the current subject: a light ring so they read apart from other records.
  map.addLayer({ id: 'comps-cand', type: 'circle', source: 'comps', filter: ['all', ['==', ['get', 'cand'], 1], ['==', ['get', 'ws'], 1], ['==', ['get', 'pick'], 0]], paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 8, 15, 12], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#dbe6ff', 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.8,
  } }, 'comps-dots');
  map.addLayer({ id: 'comps-label', type: 'symbol', source: 'comps', minzoom: 12.5, filter: ['==', ['get', 'cand'], 1], layout: {
    'text-field': ['get', 'price'], 'text-font': FONT_BOLD, 'text-size': 12, 'text-offset': [0, 1.2], 'text-anchor': 'top',
  }, paint: { 'text-color': '#dbe6ff', 'text-halo-color': '#121418', 'text-halo-width': 1.6 } });
  // Selected comps: white ring and their number in the comp set (kept through pans, zooms and filters).
  map.addLayer({ id: 'comps-picked', type: 'circle', source: 'comps', filter: ['>', ['get', 'pick'], 0], paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 9, 15, 13], 'circle-color': ['get', 'fill'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5,
  } });
  map.addLayer({ id: 'comps-picked-num', type: 'symbol', source: 'comps', filter: ['>', ['get', 'pick'], 0], layout: {
    'text-field': ['to-string', ['get', 'pick']], 'text-font': FONT_BOLD, 'text-size': 12, 'text-allow-overlap': true, 'text-ignore-placement': true,
  }, paint: { 'text-color': '#0d0f12' } });
  map.on('mousemove', 'comps-dots', (e) => { map.getCanvas().style.cursor = 'pointer'; highlightComp(e.features![0].properties!.id); });
  map.on('mouseleave', 'comps-dots', () => { map.getCanvas().style.cursor = ''; highlightComp(state.comp); });
}
function updateComps() {
  // Demo: the selected zone's comps. Live: every pinned record of the visible sources, metro-wide.
  const shown = state.mode !== 'offers' ? [] : data.live ? data.comps.filter((c) => c.lon != null && compVisible(c)) : compsFor(state.zone, state.tier);
  // Picked comps stay on the map whatever the filter or zone.
  const ids = new Set(shown.map((c) => c.id));
  const list = state.mode !== 'offers' ? [] : [...shown, ...data.comps.filter((c) => c.lon != null && workset.has(c.id) && !ids.has(c.id))];
  // Workspace open: candidates (meet the requirements) at full strength, other records dimmed.
  const ws = workspaceActive();
  const cand = ws ? new Set(candidates().list.flatMap((x) => x.group)) : null;
  // One pin per property: several source records at one address share the pin of the record that is
  // selected, else the strongest record (RG closing, then verified, then listing).
  const listIds = new Set(list.map((c) => c.id)); const seen = new Set<string>();
  const features = [];
  for (const c of list) {
    const g = groupOf(c);
    if (g && g.ids.length > 1) {
      const rep = g.ids.find((x) => workset.has(x) && listIds.has(x)) ?? g.ids.find((x) => listIds.has(x));
      if (c.id !== rep || seen.has(g.key)) continue; seen.add(g.key);
    }
    const src = compSource(c); const p = compPrice(c);
    const isCand = !cand || cand.has(c.id) || workset.has(c.id);
    features.push({ type: 'Feature' as const, properties: { id: c.id, source: src, pick: workset.number(c.id), cand: isCand ? 1 : 0, ws: ws ? 1 : 0, n: g?.ids.length ?? 1, price: p == null ? '' : k(p), fill: data.live ? COMP_COLOR[src] : '#dbe6ff', stroke: data.live ? (state.theme === 'light' ? '#ffffff' : '#121418') : '#4c8dff' }, geometry: { type: 'Point' as const, coordinates: [c.lon!, c.lat!] } });
  }
  (map.getSource('comps') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
  highlightComp(state.comp);
}
function highlightComp(id: string | null) {
  map.setFilter('comps-halo', ['==', ['get', 'id'], id ?? '']);
  map.setPaintProperty('comps-dots', 'circle-color', ['case', ['==', ['get', 'id'], id ?? ''], '#ffffff', ['get', 'fill']]);
  map.setPaintProperty('comps-dots', 'circle-stroke-color', ['case', ['==', ['get', 'id'], id ?? ''], '#4c8dff', ['get', 'stroke']]);
  markList('comp', id);
}
function selectComp(id: string | null, opts: { scroll?: boolean; fly?: boolean } = {}) {
  if (data.live) { selectLiveComp(id, opts); return; }
  if (!id) return;
  const c = data.comps.find((x) => x.id === id); if (!c || !c.zip || !c.tier || c.lon == null || c.lat == null) return;
  if (state.mode !== 'offers') setMode('offers', false);
  if (state.zone !== c.zip) { if (data.zones[c.zip].approved) state.tier = c.tier; syncTierControls(); selectZone(c.zip, { fly: false }); }
  else if (data.zones[c.zip].approved && c.tier !== state.tier) { setTier(c.tier); }
  state.comp = id;
  highlightComp(id);
  if (opts.fly) fly(map, { center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 15) });
  const el = panelBody.querySelector<HTMLElement>(`[data-comp="${id}"]`);
  if (el) { el.classList.add('is-active'); if (opts.scroll) el.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); }
}
/** Live mode: a record opens its own property drawer. Records without a pin still open (no camera move). */
function selectLiveComp(id: string | null, opts: { fly?: boolean } = {}) {
  const c = id ? data.comps.find((x) => x.id === id) : null;
  if (state.mode !== 'offers') setMode('offers', false);
  state.comp = c ? c.id : null; state.photo = 0;
  if (c && !state.compSources.has(compSource(c))) { state.compSources.add(compSource(c)); updateComps(); renderLegend(); }
  highlightComp(state.comp);
  queueMicrotask(syncUrl);
  if (c && isMobile()) sheet.set('half');
  if (c && opts.fly && c.lon != null && c.lat != null) fly(map, { center: [c.lon, c.lat], zoom: Math.max(map.getZoom(), 15) });
  renderPanel();
}
function toggleCompSource(src: SourceId) {
  if (state.compSources.has(src)) state.compSources.delete(src); else state.compSources.add(src);
  if (state.comp) { const c = data.comps.find((x) => x.id === state.comp); if (c && !state.compSources.has(compSource(c))) state.comp = null; }
  updateComps(); syncUrl(); renderLegend(); renderPanel({ animateFrom: true });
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
function visibleDeals() { return data.deals.filter((d) => state.statuses.has(d.status) && (!state.leads || state.leads.has(leadOf(d)))); }
/** The Deal Map view (All / Closed / Active / Fell Through) the status filter matches, if any. */
function currentDealView() { return DEAL_VIEWS.find((v) => v.statuses.length === state.statuses.size && v.statuses.every((x) => state.statuses.has(x)))?.id ?? null; }
function setDealView(id: string) {
  const v = DEAL_VIEWS.find((x) => x.id === id); if (!v) return;
  state.statuses = new Set(v.statuses); dealLayer.setDeals(visibleDeals()); syncUrl(); renderLegend(); renderPanel({ animateFrom: true });
}
function toggleLead(l: string) {
  const all = [...new Set(data.deals.filter(isRgDeal).map(leadOf))];
  const cur = state.leads ?? new Set(all);
  if (state.leads == null) state.leads = new Set([l]); else if (cur.has(l)) cur.delete(l); else cur.add(l);
  if (state.leads && (state.leads.size === 0 || state.leads.size === all.length)) state.leads = null;
  dealLayer.setDeals(visibleDeals()); syncUrl(); renderPanel({ animateFrom: true });
}
/** Neighborhood outlines and the Offers Made layer show on the Offer Map only. */
function syncOverlayLayers() {
  if (!map?.getSource('nbh')) return;
  const offers = state.mode === 'offers';
  setNeighborhoodLayer(map, store.neighborhoods, state.nbhPreview, offers);
  setOffersLayer(map, store.offers, offers && state.offersLayer);
}
function selectDeal(id: string | null, opts: { fly?: boolean } = {}) {
  state.deal = id; state.photo = 0;
  queueMicrotask(syncUrl);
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
function setMode(mode: Mode, animate = true) {
  state.mode = mode;
  document.body.classList.toggle('mode-deals', mode === 'deals');
  document.body.classList.toggle('mode-offers', mode === 'offers');
  for (const b of document.querySelectorAll<HTMLButtonElement>('.modes button')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
  syncUrl();
  const zoneVis = mode === 'offers' ? 'visible' : 'none';
  for (const id of ['zones-fill', 'zones-hatch', 'zones-line', 'zones-line-review', 'zones-glow', 'zones-active', 'zones-label', 'comps-halo', 'comps-cand', 'comps-dots', 'comps-label', 'comps-picked', 'comps-picked-num']) map.setLayoutProperty(id, 'visibility', zoneVis);
  dealLayer.setVisible(mode === 'deals');
  syncOverlayLayers();
  tip.hidden = true;
  if (mode === 'offers') { if (state.deal) selectDeal(null); }
  else if (state.zone) { selectZone(null); }
  if (animate && !state.search && map.getZoom() > 11.5) fit(map, metroBounds, { padding: FIT });
  updateComps();
  renderLegend();
  renderPanel();
}
function setTier(t: Tier) {
  state.tier = t; if (!data.live) state.comp = null;
  if (workset?.subject && workset.subject.tier !== t) workset.patchSubject({ tier: t });
  syncUrl();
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
    const sources = data.live ? `<div class="legend-title sub">Sources</div>${data.sources.map((x) => `<div class="legend-item static source"><span>${esc(x.label)}</span><span class="count" title="${x.mapped} on the map">${x.loaded ? `${x.count}${x.mapped < x.count ? ` · ${x.count - x.mapped} unpinned` : ''}` : 'awaiting export'}</span></div>`).join('')}` : '';
    legend.innerHTML = `<div class="legend-title">Deal status</div>${STATUS_ORDER.map((s) => `<button type="button" class="legend-item" data-status="${s}" aria-pressed="${state.statuses.has(s)}"><span class="dot" style="--c:${STATUS[s].color}"></span>${STATUS[s].label}<span class="count">${counts[s]}</span></button>`).join('')}${sources}`;
  } else {
    const anyApproved = Object.values(data.zones).some((z) => z.approved && z.bandStatus === 'approved');
    legend.innerHTML = `<div class="legend-title">Offer zones</div>
      <div class="legend-item static"><span class="swatch approved"></span>${anyApproved ? 'Offer band (Draft / Approved)' : 'Offer band · Draft'}</div>
      <div class="legend-item static"><span class="swatch review"></span>Review needed</div>
      ${workspaceActive() ? `<div class="ws-legend"><div class="legend-title sub">Subject workspace</div><div class="legend-item static"><span class="dot subj"></span>Subject (temporary pin)</div><div class="legend-item static"><span class="dot cand"></span>Candidate (meets requirements)</div><div class="legend-item static"><span class="dot picked">1</span>Selected comp (numbered)</div><div class="legend-item static"><span class="dot dim"></span>Other records (dimmed)</div></div>` : ''}
      ${data.live ? `<div class="legend-title sub">Overlays</div><button type="button" class="legend-item" data-legend-offers aria-pressed="${state.offersLayer}"><span class="dot" style="--c:${OFFER_COLOR.sent}"></span>Offers Made<span class="count">${store.offers.length}</span></button>${store.neighborhoods.length ? `<div class="legend-item static"><span class="swatch nbh"></span>Neighborhood (dashed = candidate)</div>` : ''}` : ''}
      ${data.live ? `<div class="legend-title sub">Comps by source</div>${COMP_SOURCES.map((src) => `<button type="button" class="legend-item" data-comp-source="${src}" aria-pressed="${state.compSources.has(src)}"><span class="dot" style="--c:${COMP_COLOR[src]}"></span>${COMP_SOURCE_LABEL[src]}<span class="count">${data.comps.filter((c) => compSource(c) === src).length}</span></button>`).join('')}` : '<div class="legend-item static"><span class="dot comp"></span>Comp (evidence)</div>'}`;
  }
}

// ---------------------------------------------------------------- panel
function renderPanel(opts: { animateFrom?: boolean } = {}) {
  const scrollKeep = panelBody.scrollTop;
  let html = '';
  if (state.search) html = searchView(state.search);
  else if (state.mode === 'deals') html = state.deal ? dealView(data.deals.find((d) => d.id === state.deal)!) : dealListView();
  else if (data.live && state.comp) html = compView(data.comps.find((c) => c.id === state.comp)!);
  else if (state.panel) html = sidePanelHtml();
  else if (state.subjectOpen && workset.subject) html = workspaceHtml();
  else html = state.zone ? zoneView(data.zones[state.zone]) : zoneListView();
  panelBody.innerHTML = (state.pinMode ? pinBanner() : '') + (drawer?.active ? drawBanner(drawer.points.length, state.drawEdit ? store.neighborhoods.find((n) => n.id === state.drawEdit)?.name ?? null : null) : '') + html;
  sheet.setPeekLabel(panelBody.querySelector('.panel-head h2')?.textContent ?? '');
  if (opts.animateFrom) { panelBody.scrollTop = scrollKeep; animateNumbers(); }
  else panelBody.scrollTop = 0;
}

function dealListView() {
  const b = uncoveredBounds();
  const c = map.getCenter();
  const list = visibleDeals().filter((d) => b.contains([d.lon, d.lat])).sort((a, z) => miles([c.lng, c.lat], [a.lon, a.lat]) - miles([c.lng, c.lat], [z.lon, z.lat]));
  const total = visibleDeals().length;
  const view = currentDealView();
  const leads = [...new Set(data.deals.filter(isRgDeal).map(leadOf))].sort();
  const n = (id: string) => { const v = DEAL_VIEWS.find((x) => x.id === id)!; return data.deals.filter((d) => v.statuses.includes(d.status) && (!state.leads || state.leads.has(leadOf(d)))).length; };
  return `<div class="panel-head"><div><h2>Deals in view</h2><p class="muted">${list.length} of ${total} ${data.live ? 'records' : 'sample deals'}${state.statuses.size < STATUS_ORDER.length ? ` · ${STATUS_ORDER.filter((s) => state.statuses.has(s)).map((s) => STATUS[s].label).join(', ')}` : ''}${state.leads ? ` · lead: ${esc([...state.leads].join(', '))}` : ''}</p></div></div>
    <div class="seg deal-views" role="radiogroup" aria-label="Deal Map view">${DEAL_VIEWS.map((v) => `<button type="button" role="radio" data-action="deal-view" data-view="${v.id}" aria-checked="${view === v.id}">${v.label} <span class="count">${n(v.id)}</span></button>`).join('')}</div>
    <div class="chips lead-chips" role="group" aria-label="Filter by lead source"><span class="chips-label">Lead source</span>${leads.map((l) => `<button type="button" class="chip" data-action="lead" data-lead="${esc(l)}" aria-pressed="${!state.leads || state.leads.has(l)}">${esc(l)}</button>`).join('')}</div>
    <div class="record-tools"><button type="button" class="btn ghost" data-action="deals-export"${total ? '' : ' disabled'}>Export CSV (${total})</button>${data.live ? `<button type="button" class="btn ghost" data-action="deal-add"${store.offline ? ' disabled' : ''}>Add a closed RG deal</button>` : ''}</div>
    <div class="chips" role="group" aria-label="Filter by status">${STATUS_ORDER.map((s) => `<button type="button" class="chip" data-status="${s}" aria-pressed="${state.statuses.has(s)}"><span class="dot" style="--c:${STATUS[s].color}"></span>${STATUS[s].label}</button>`).join('')}</div>
    ${list.length ? `<ul class="list">${list.slice(0, 80).map((d) => dealRow(d)).join('')}</ul>` : `<div class="empty"><p>No deals in this view. Zoom out or clear filters.</p></div>`}`;
}
function dealRow(d: Deal, extra = '') {
  const st = STATUS[d.status]; const thumb = dealPhotos(d.photoSeed, 1)[0];
  return `<li><button type="button" class="row" data-action="deal" data-deal="${d.id}">
    <span class="thumb" style="background-image:url('${thumb}')"></span>
    <span class="row-main"><span class="row-title">${esc(d.address)}${d.notes.length ? ' <span class="flag-dot" title="Has data flags">!</span>' : ''}</span><span class="row-sub"><span class="dot" style="--c:${st.color}"></span>${st.label} · ${esc(d.zone)}${d.source !== 'sample' && d.source !== 'rg' ? ` · ${SOURCE_LABEL[d.source]}` : ''}</span>
    <span class="row-sub">${opt(d.beds)} bd · ${opt(d.baths)} ba · ${opt(d.sqft, (n) => n.toLocaleString())} sqft${extra}</span></span>
    <span class="row-price">${opt(dealPrice(d), k)}</span></button></li>`;
}
function dealView(d: Deal) {
  const st = STATUS[d.status];
  const photos = dealPhotos(d.photoSeed, d.photoCount);
  const z = data.zones[d.zip];
  const nearby = visibleDeals().filter((x) => x.id !== d.id).map((x) => ({ x, m: miles([d.lon, d.lat], [x.lon, x.lat]) })).sort((a, b) => a.m - b.m).slice(0, 4);
  const spread = d.arv != null && d.askingPrice != null && d.repairEstimate != null ? d.arv - d.askingPrice - d.repairEstimate : null;
  const m = (v: number | null) => (v == null ? '<em>Not recorded</em>' : money(v));
  const stats = d.source === 'sample'
    ? `<div><span>Contract</span><strong>${m(d.contractPrice)}</strong></div>
      <div><span>Asking (dispo)</span><strong>${m(d.askingPrice)}</strong></div>
      <div><span>ARV</span><strong>${m(d.arv)}</strong></div>
      <div><span>Repairs est.</span><strong>${m(d.repairEstimate)}</strong></div>
      <div><span>Assignment</span><strong>${m(d.assignmentFee)}</strong></div>
      <div><span>Buyer spread</span><strong class="${(spread ?? 0) < 0 ? 'neg' : ''}">${m(spread)}</strong></div>`
    : `<div><span>Agreement (RG buy)</span><strong>${m(d.contractPrice)}</strong></div>
      <div><span>Dispo price</span><strong>${m(d.askingPrice)}</strong></div>
      <div><span>RG spread</span><strong>${m(d.assignmentFee)}</strong></div>
      <div><span>Spread / buy</span><strong>${d.assignmentFee != null && d.contractPrice ? `${Math.round((d.assignmentFee / d.contractPrice) * 100)}%` : '—'}</strong></div>
      <div><span>ARV</span><strong>${m(d.arv)}</strong></div>
      <div><span>Occupancy</span><strong>${d.rented == null ? '—' : d.rented ? 'Rented' : 'Not rented'}</strong></div>`;
  return `<div class="panel-head"><button type="button" class="back" data-action="back" aria-label="Back to deals">←</button>
      <div><h2>${esc(d.address)}</h2><p class="muted">${esc(d.zone)} · ${esc(d.city)}, MS ${d.zip} · ${d.id}${d.source === 'sample' ? ' · sample' : ` · ${SOURCE_LABEL[d.source]}`}</p></div>
      <span class="pill" style="--c:${st.color}">${st.label}</span></div>
    ${d.notes.length ? `<section class="flags" role="note"><span class="label">Data flags</span>${d.notes.map((n) => `<p>${esc(n)}</p>`).join('')}</section>` : ''}
    <figure class="gallery">
      <div class="gallery-main"><img src="${photos[state.photo]}" alt="${PHOTO_CAPTIONS[state.photo]} (illustration)" />
        <button type="button" class="gal-nav prev" data-action="photo" data-idx="${(state.photo + photos.length - 1) % photos.length}" aria-label="Previous photo">‹</button>
        <button type="button" class="gal-nav next" data-action="photo" data-idx="${(state.photo + 1) % photos.length}" aria-label="Next photo">›</button>
        <figcaption>${PHOTO_CAPTIONS[state.photo]} · ${state.photo + 1}/${photos.length} · illustration</figcaption></div>
      <div class="thumbs">${photos.map((p, i) => `<button type="button" data-action="photo" data-idx="${i}" aria-label="Photo ${i + 1}" aria-current="${i === state.photo}" style="background-image:url('${p}')"></button>`).join('')}</div>
    </figure>
    <section class="stats">${stats}</section>
    ${isRgDeal(d) ? replayHtml(d, d.txId ? store.deals.find((t) => t.id === d.txId) ?? null : null, store.offers, { approver: !!store.config?.approver, offline: store.offline }) : ''}
    ${conflictsTable(d.conflicts)}
    ${picturesSection(d.drive)}
    <section class="facts">
      <div><span>Rehab tier</span><strong title="${esc(d.rehabLevel ?? '')}">${TIER_LABEL[d.tier]}</strong></div>
      <div><span>Type</span><strong>${esc(d.propertyType)}${d.units > 1 ? ` · ${d.units} units` : ''}</strong></div>
      <div><span>Beds / baths</span><strong>${opt(d.beds)} / ${opt(d.baths)}</strong></div>
      <div><span>Sq ft</span><strong>${opt(d.sqft, (n) => n.toLocaleString())}</strong></div>
      ${d.yearBuilt ? `<div><span>Built</span><strong>${d.yearBuilt}</strong></div>` : ''}
      <div><span>${d.closeDate ? 'Closed' : 'Contract date'}</span><strong>${d.closeDate ? shortDate(d.closeDate) : d.contractDate ? shortDate(d.contractDate) : 'Not recorded'}</strong></div>
      ${d.daysToClose ? `<div><span>Days to close</span><strong>${d.daysToClose}</strong></div>` : ''}
    </section>
    <section class="crosslink"><div><span class="muted">${esc(z.name)} offer band · ${TIER_LABEL[d.tier]}${z.approved ? ` · ${bandLabel(z)}` : ''}</span><strong>${zoneRangeText(z, d.tier)}</strong></div>
      <button type="button" class="btn ghost" data-action="open-zone" data-zip="${d.zip}" data-t="${d.tier}">Open in Offer Map</button></section>
    ${nearby.length ? `<h3>Nearby deals</h3>
    <ul class="list">${nearby.map(({ x, m: mi }) => dealRow(x, ` · ${mi.toFixed(1)} mi`)).join('')}</ul>` : ''}`;
}

function zoneListView() {
  const zones = Object.values(data.zones).sort((a, b) => Number(b.approved) - Number(a.approved) || a.name.localeCompare(b.name));
  const row = (z: Zone) => `<li><button type="button" class="row zone-row ${z.approved ? '' : 'review'}" data-action="zone" data-zone="${z.zip}">
      <span class="zone-swatch"></span><span class="row-main"><span class="row-title">${esc(z.name)}</span><span class="row-sub">ZIP ${z.zip} · ${z.approved ? `${bandLabel(z)} · ${evidenceText(z.guidance[state.tier].evidence)}` : `no pricing inputs${data.live && z.guidance[state.tier].evidence ? ` · ${evidenceText(z.guidance[state.tier].evidence)}` : ''}`}</span></span>
      <span class="row-price ${z.approved ? '' : 'muted'}">${zoneRangeText(z, state.tier)}</span></button></li>`;
  return `<div class="panel-head"><div><h2>Offer zones</h2><p class="muted">Hover or focus a zone to preview, select to lock it.</p></div></div>
    ${data.live ? `<div class="record-tools side-links"><button type="button" class="btn ghost" data-action="open-offers-log">Offers log (${store.offers.length})</button><button type="button" class="btn ghost" data-action="open-nbh">Neighborhoods (${store.neighborhoods.length})</button></div>` : ''}
    ${subjectCard()}<div class="tier-control panel-tier" role="radiogroup" aria-label="Rehab tier">${tierButtons()}</div>
    <h3>Offer bands <span class="tag draft">Draft until approved</span></h3><ul class="list">${zones.filter((z) => z.approved).map(row).join('')}</ul>
    <h3>Review needed</h3><ul class="list">${zones.filter((z) => !z.approved).map(row).join('')}</ul>
    ${offerZoneRefs()}`;
}
function subjectCard() {
  const s = workset.subject; if (!s) return '';
  return `<button type="button" class="subject-card" data-action="subject"><span class="subject-badge" aria-hidden="true">S</span><span><span class="row-title">Back to subject: ${esc(s.label)}</span><span class="row-sub">${s.zoneName ? esc(s.zoneName) : 'Outside the mapped offer zones'} · ${workset.picks.length} comp${workset.picks.length === 1 ? '' : 's'} selected</span></span></button>`;
}
function offerZoneRefs() {
  const refs = data.offerZoneReferences ?? [];
  if (!refs.length) return '';
  return `<details class="zone-refs"><summary>Offer-zone references (workbook, not approved) <span class="muted">(${refs.length})</span></summary>
    <p class="muted small">From the workbook's Offer Zones tab. Pricing reference only: these are not mapped areas and not approved bands.</p>
    <table class="ref-table"><thead><tr><th>Approximate zone</th><th>Screenshot cap</th><th>Status</th><th>Basis</th></tr></thead><tbody>
    ${refs.map((r) => `<tr><td>${esc(r.zone)}</td><td>${esc(r.cap ?? '')}</td><td>${esc(r.status ?? '')}</td><td>${esc(r.basis ?? '')}</td></tr>`).join('')}</tbody></table></details>`;
}

function zoneView(z: Zone) {
  const g = z.guidance[state.tier];
  const comps = compsFor(z.zip, state.tier);
  const tier = { light: [15000, 20000], medium: [25000, 30000], heavy: [35000, 40000] }[state.tier];
  const head = `<div class="panel-head"><button type="button" class="back" data-action="back" aria-label="Back to all zones">←</button>
      <div><h2>${esc(z.name)}</h2><p class="muted">ZIP ${z.zip} · Jackson metro</p></div>
      ${z.approved ? `<span class="badge ${z.bandStatus === 'approved' ? 'approved' : 'draft'}">${bandLabel(z)}</span>` : '<span class="badge review">Review needed</span>'}</div>
    <div class="tier-control panel-tier" role="radiogroup" aria-label="Rehab tier">${tierButtons()}</div>`;
  const otherTiers = data.live && z.approved ? data.comps.filter((c) => c.zip === z.zip && c.tier != null && c.tier !== state.tier).length : 0;
  const market = marketCompsFor(z.zip);
  const evidence = `<h3>${z.approved ? `${data.live ? 'RG closings' : 'Evidence'} · ${TIER_LABEL[state.tier]} rehab` : data.live ? 'RG closings on file' : 'Comps on file'} <span class="muted">(${comps.length})</span></h3>
    <ul class="list evidence">${comps.map((c, i) => compRow(c, i)).join('') || `<li class="empty"><p>${data.live ? `No RG closings in this zone${z.approved ? ' at this tier' : ''}${otherTiers ? ` (${otherTiers} at other tiers)` : ''}.` : 'No comps yet.'}</p></li>`}</ul>
    ${data.live ? `<h3>Market comps <span class="muted">(${market.length})</span></h3><p class="muted small">Atlas and USA Property Hunters listings. Rehab tier not recorded, so they are not counted in the band. Prices are advertised unless marked verified.</p>
    <ul class="list evidence">${market.map((c, i) => compRow(c, i)).join('') || `<li class="empty"><p>No ${[...state.compSources].filter((x) => x !== 'rg').map((x) => COMP_SOURCE_LABEL[x]).join(' or ') || 'market'} comps in this zone${state.compSources.size < COMP_SOURCES.length ? ' with the current source filter' : ''}.</p></li>`}</ul>` : ''}`;
  if (!z.approved) {
    return `${head}<section class="guidance review"><span class="label">Offer guidance</span><div class="big">Review needed</div>
      <p>This zone has no RG pricing inputs yet. Use the ${data.live ? 'records' : 'comps'} below as research only; don't quote a range to sellers.</p>
      ${z.draftOfferMin ? `<p class="draft">Draft anchor (not approved): <strong>${range(z.draftOfferMin, z.draftOfferMax)}</strong></p>` : ''}
      ${z.anchor ? `<p class="muted">${esc(z.anchor)}</p>` : ''}</section>${evidence}`;
  }
  const maoNote = (g.maoHigh ?? 0) <= 0 ? `<p class="flag">Formula spread is negative at this tier: flag for manual review.</p>` : '';
  const draft = z.bandStatus !== 'approved' ? `<p class="draft-note">Draft band: not approved for quoting sellers. An approver sets <code>bandStatus: "approved"</code> for ZIP ${z.zip} in <code>data/pricing.json</code>.</p>` : '';
  const bought = comps.map((c) => c.soldPrice).filter((v): v is number => v != null);
  const big = (g.high ?? 0) <= 0 ? `<div class="big neg-band">No formula spread</div>`
    : (g.low ?? 0) < 0 ? `<div class="big">Up to <span data-num="${g.high}">${k(g.high!)}</span></div>`
    : `<div class="big"><span data-num="${g.low}">${k(g.low!)}</span> – <span data-num="${g.high}">${k(g.high!)}</span></div>`;
  const basis = z.bandBasis === 'formula'
    ? `<p class="muted">RG cheat-sheet MAO over this zone's ARV range (${range(z.arvMin, z.arvMax)}) and the ${TIER_LABEL[state.tier].toLowerCase()} repair band. Raw formula: ${range(g.maoLow, g.maoHigh)}.${bought.length ? ` RG actually bought ${bought.length} here at this tier for ${range(Math.min(...bought), Math.max(...bought))}.` : ''}</p>`
    : `<p class="muted">Middle 50% of ${g.evidence} as-is investor sales at this tier (${range(g.asIsLow, g.asIsHigh)}), less the ${k(g.fee ?? 10000)} assignment target.</p>`;
  return `${head}<section class="guidance ${z.bandStatus}"><span class="label">Offer band · ${TIER_LABEL[state.tier]} rehab · <span class="tag ${z.bandStatus}">${bandLabel(z)}</span></span>
      ${big}
      ${basis}${draft}</section>
    <section class="facts three">
      <div><span>ARV range</span><strong>${range(z.arvMin, z.arvMax)}</strong></div>
      <div><span>Repair band</span><strong>${range(tier[0], tier[1])}</strong></div>
      <div><span>Evidence</span><strong>${evidenceText(g.evidence)}</strong></div>
    </section>
    ${z.bandBasis === 'formula' ? '' : `<p class="formula"><strong>Formula check: ${range(g.maoLow, g.maoHigh)}</strong><br>`}${z.bandBasis === 'formula' ? '<p class="formula">' : ''}MAO = ARV × ${Math.round((g.buyPct ?? 0.7) * 100)}% − (repairs + $10K cushion) − $8K closing − $10K assignment${g.buyPct === 0.65 ? ' · 65% conservative-ZIP cap applies' : ''}</p>
    ${maoNote}
    <section class="notes"><div><span>Wholesale</span><p>${esc(z.wholesale ?? '')}</p></div><div><span>Buy &amp; hold</span><p>${esc(z.hold ?? '')}</p></div></section>
    ${evidence}`;
}
function pickButton(id: string) {
  const on = workset.has(id);
  return `<button type="button" class="pick" data-action="pick" data-comp="${esc(id)}" aria-pressed="${on}" aria-label="${on ? 'Remove from comp set' : 'Select comp'}">${on ? `<span class="pick-n">${workset.number(id)}</span>Selected` : 'Select Comp'}</button>`;
}
function compRow(c: Comp, i: number, extra = '') {
  const src = compSource(c);
  if (data.live && !c.dealId) {
    const p = compPrice(c);
    return `<li class="pickable" style="--i:${i}"><button type="button" class="row comp-row" data-action="comp" data-comp="${c.id}">
    <span class="comp-dot" style="--c:${COMP_COLOR[src]}"></span><span class="row-main"><span class="row-title">${esc(c.address)}${c.flags?.length ? ' <span class="flag-dot" title="Needs review">!</span>' : ''}</span>
    <span class="row-sub">${esc(COMP_SOURCE_LABEL[src])} · ${esc(c.status ?? 'Status not stated')}${c.lon == null ? ' · location needs review' : ''}${extra}</span>
    <span class="row-sub">${opt(c.beds)} bd · ${opt(c.baths)} ba · ${opt(c.sqft, (n) => n.toLocaleString())} sqft${c.rent?.inPlace ? ` · rent ${money(c.rent.inPlace)}/mo` : ''}</span></span>
    <span class="row-price">${opt(p, k)}<small>${p == null ? '' : c.closingVerified ? 'verified' : 'advertised'}</small></span></button>${pickButton(c.id)}</li>`;
  }
  const ppsf = c.soldPrice && c.sqft ? ` · $${Math.round(c.soldPrice / c.sqft)}/sqft` : '';
  const tier = c.tier ? `${TIER_LABEL[c.tier]} rehab` : 'tier not recorded';
  const sub = c.dealId
    ? `${esc(c.sourceLabel ?? c.source)} · bought ${opt(c.soldPrice, k)}${c.dispoPrice != null ? ` · dispo ${k(c.dispoPrice)}` : ''}`
    : `Sold ${c.soldDate ? shortDate(c.soldDate) : '—'} · ${tier}`;
  return `<li class="pickable" style="--i:${i}"><button type="button" class="row comp-row" data-action="comp" data-comp="${c.id}">
    <span class="comp-dot"${data.live ? ` style="--c:${COMP_COLOR[src]}"` : ''}></span><span class="row-main"><span class="row-title">${esc(c.address)}</span>
    <span class="row-sub">${sub}${extra}</span>
    <span class="row-sub">${opt(c.beds)} bd · ${opt(c.baths)} ba · ${opt(c.sqft, (n) => n.toLocaleString())} sqft${ppsf}${c.dealId ? ` · ${tier}` : ''}</span></span>
    <span class="row-price">${opt(c.soldPrice, k)}</span></button>${pickButton(c.id)}</li>`;
}

/** Pictures section: one entry per source folder, each labelled by source when there are several.
 *  "Drive access verified" = the folder was opened with Drive access during import; "Folder linked from
 *  workbook" = the workbook's exact link, not independently verified. Links are signed-in only. */
function picturesSection(links: DriveLink[] | undefined) {
  if (!links?.length) return '';
  const many = links.length > 1;
  const row = (l: DriveLink) => {
    const who = many ? ` (${esc(l.label)})` : '';
    if (l.url) {
      const check = l.status === 'verified'
        ? `<span class="drive-check ok" title="Opened with Drive access on ${esc(l.verifiedAt ?? 'import')}">Drive access verified</span>`
        : `<span class="drive-check" title="Access could not be verified in the import session">Folder linked from workbook</span><span class="drive-note muted">Drive access could not be verified in this session.</span>`;
      const count = l.empty ? '<span class="drive-note">No photos uploaded</span>' : l.photosSaved != null ? `<span class="drive-note muted">${l.photosSaved} photo${l.photosSaved === 1 ? '' : 's'} saved (workbook)</span>` : '';
      return `<div class="drive-row"><a class="btn drive" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" data-drive-source="${l.source}" data-drive-status="${l.status}">Open pictures in Drive${who}</a>${check}${count}</div>`;
    }
    const why: Record<string, string> = { missing: 'no pictures folder on file', unverified: 'awaiting Drive verification', ambiguous: 'match is ambiguous; needs review', unmatched: 'no matching address folder found', 'no-pictures-folder': 'address folder has no pictures subfolder', linked: 'link missing', verified: 'link missing' };
    return `<div class="drive-row muted">Pictures folder${who}: ${why[l.status] ?? l.status}</div>`;
  };
  return `<section class="drive" aria-label="Pictures"><span class="label">Pictures · private Drive</span>${links.map(row).join('')}</section>`;
}
function conflictsTable(list: { field: string; dealSheet: string; source: string; sourceValue: string }[] | undefined) {
  if (!list?.length) return '';
  return `<section class="conflicts"><span class="label">Source values for review · deal sheet kept</span><table><thead><tr><th>Field</th><th>Deal sheet</th><th>Other source</th></tr></thead><tbody>${list.map((c) => `<tr><td>${esc(c.field)}</td><td>${esc(c.dealSheet)}</td><td>${esc(c.sourceValue)}<small>${esc(c.source)}</small></td></tr>`).join('')}</tbody></table></section>`;
}

/** Atlas gallery images are multi-megabyte originals on Wix; ask Wix for a drawer-sized JPEG. */
const listingPhoto = (u: string) => (/^https:\/\/static\.wixstatic\.com\/media\/[^/]+$/.test(u) ? `${u}/v1/fit/w_960,h_720,q_80/photo.jpg` : u);
function compView(c: Comp) {
  if (!c) return zoneListView();
  const src = compSource(c);
  const m = (v: number | null | undefined) => (v == null ? '<em>Not stated</em>' : money(v));
  const p = c.prices; const r = c.rent;
  const z = c.zip ? data.zones[c.zip] : null;
  const head = `<div class="panel-head"><button type="button" class="back" data-action="back" aria-label="Back">←</button>
      <div><h2>${esc(c.address)}</h2><p class="muted">${esc(c.city ?? '')}${c.zip ? `, MS ${c.zip}` : ''}${z ? ` · ${esc(z.name)}` : ''} · ${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[src])}</p></div>
      <span class="pill" style="--c:${COMP_COLOR[src]}">${esc(c.status ?? 'Status not stated')}</span></div>`;
  const flags = c.flags?.length ? `<section class="flags" role="note"><span class="label">Needs review</span>${c.flags.map((f) => `<p>${esc(f)}</p>`).join('')}</section>` : '';
  const unpinned = c.lon == null ? `<p class="flag loc-review"><strong>Location needs review.</strong> The address could not be placed on the map, so it has no pin. It stays searchable here.</p>`
    : c.locationReview?.length ? `<p class="flag loc-review"><strong>Location needs review:</strong> ${esc(c.locationReview.join(', ').toLowerCase())}. Pin placed by the geocoder; see flags.</p>` : '';
  const pickBtn = `<button type="button" class="pick big" data-action="pick" data-comp="${esc(c.id)}" aria-pressed="${workset.has(c.id)}">${workset.has(c.id) ? `<span class="pick-n">${workset.number(c.id)}</span>Selected · remove` : 'Select Comp'}</button>`;
  const dist = workset.subject && c.lon != null ? `<span class="muted">${miles([workset.subject.lon, workset.subject.lat], [c.lon, c.lat!]).toFixed(2)} mi from subject</span>` : '';
  if (c.dealId) {
    return `${head}<div class="pick-bar">${pickBtn}${dist}</div>${unpinned}${flags}${conflictsTable(c.conflicts)}
    <section class="stats"><div><span>Agreement (RG buy)</span><strong>${m(c.soldPrice)}</strong></div><div><span>Dispo price</span><strong>${m(c.dispoPrice)}</strong></div>
      <div><span>Rehab tier</span><strong>${c.tier ? TIER_LABEL[c.tier] : '—'}</strong></div><div><span>Beds / baths</span><strong>${opt(c.beds)} / ${opt(c.baths)}</strong></div></section>
    ${picturesSection(c.drive)}${recordTools(c)}
    <section class="crosslink"><div><span class="muted">RG closing ${esc(c.dealId)}</span><strong>Full deal record</strong></div><button type="button" class="btn ghost" data-action="deal" data-deal="${esc(c.dealId)}">Open in Deal Map</button></section>`;
  }
  const gallery = c.photos?.gallery?.length
    ? `<figure class="gallery listing"><div class="gallery-main"><img src="${esc(listingPhoto(c.photos.gallery[state.photo % c.photos.gallery.length]))}" alt="Listing photo ${state.photo % c.photos.gallery.length + 1} of ${c.photos.gallery.length}" loading="lazy" referrerpolicy="no-referrer" />
        ${c.photos.gallery.length > 1 ? `<button type="button" class="gal-nav prev" data-action="photo" data-idx="${(state.photo + c.photos.gallery.length - 1) % c.photos.gallery.length}" aria-label="Previous photo">‹</button><button type="button" class="gal-nav next" data-action="photo" data-idx="${(state.photo + 1) % c.photos.gallery.length}" aria-label="Next photo">›</button>` : ''}
        <figcaption>Public listing photo · ${state.photo % c.photos.gallery.length + 1}/${c.photos.gallery.length}</figcaption></div></figure>` : '';
  const rgPrices = p && (p.sellerAgreement != null || p.buyerDispo != null || p.reportedContract != null)
    ? `<div><span>RG seller agreement</span><strong>${m(p.sellerAgreement)}</strong></div><div><span>RG buyer dispo</span><strong>${m(p.buyerDispo)}</strong></div>${p.reportedContract != null ? `<div><span>Reported contract (pending reconciliation)</span><strong>${money(p.reportedContract)}</strong></div>` : ''}` : '';
  const rentRows = r && (r.inPlace != null || r.projected != null || r.unspecifiedBasis != null || r.stated)
    ? `<section class="stats"><div><span>In-place rent</span><strong>${r.inPlace == null ? '<em>Not stated</em>' : `${money(r.inPlace)}/mo`}</strong></div><div><span>Projected rent</span><strong>${r.projected == null ? '<em>Not stated</em>' : `${money(r.projected)}/mo`}</strong></div>
      ${r.unspecifiedBasis != null ? `<div><span>Rent (basis not stated)</span><strong>${money(r.unspecifiedBasis)}/mo</strong></div>` : ''}${r.stated ? `<div class="wide"><span>As stated</span><strong>${esc(r.stated)}</strong></div>` : ''}</section>` : '';
  const fact = (label: string, v: string | number | null | undefined) => (v == null || v === '' ? '' : `<div><span>${label}</span><strong>${esc(String(v))}</strong></div>`);
  const obs = c.observations ?? [];
  const also = c.alsoListedBy?.length ? `<p class="muted">Also listed by ${c.alsoListedBy.map((x) => `<button type="button" class="linkish" data-action="comp" data-comp="${esc(x.id)}">${esc(COMP_SOURCE_LABEL[x.source])}</button>`).join(', ')}.</p>` : '';
  return `${head}<div class="pick-bar">${pickBtn}${dist}</div>${unpinned}${flags}${gallery}
    <section class="stats">
      <div><span>${esc(c.priceLabel ?? 'Advertised price')}</span><strong>${m(c.price)}</strong></div>
      <div><span>Verified closing price</span><strong>${c.closingVerified && p?.verifiedClosing != null ? money(p.verifiedClosing) : '<em>Not verified</em>'}</strong></div>
      ${p && p.packetPosted != null && p.livePosted != null && p.packetPosted !== p.livePosted ? `<div><span>Packet price</span><strong>${money(p.packetPosted)}</strong></div><div><span>Live site price</span><strong>${money(p.livePosted)}</strong></div>` : ''}
      ${rgPrices}
    </section>
    ${c.soldBySource && !c.closingVerified ? '<p class="muted small">Marked Sold by the source. A Sold badge is not a verified closing price.</p>' : ''}
    ${rentRows}
    <section class="facts">
      ${fact('Status in packet', c.statusPacket)}${fact('Status on site', c.statusSite)}
      <div><span>Beds / baths</span><strong>${c.bedsBathsText ? esc(c.bedsBathsText) : `${opt(c.beds)} / ${opt(c.baths)}`}</strong></div>
      <div><span>Sq ft</span><strong>${opt(c.sqft, (n) => n.toLocaleString())}</strong></div>
      <div><span>Rehab tier</span><strong>${c.tier ? TIER_LABEL[c.tier] : 'Unknown'}</strong></div>
      ${fact('Type', c.propertyType)}${fact('Rehab (as stated)', c.rehab)}${fact('Floors', c.floors)}${fact('Built', c.yearBuilt)}${fact('Occupancy', c.occupancy)}
      ${fact('Observed', c.observedDate ? shortDate(c.observedDate) : null)}${fact('Packet page', c.pdfPage)}
    </section>
    ${c.summary ? `<section class="notes"><div><span>Listing summary</span><p>${esc(c.summary)}</p></div></section>` : ''}
    ${c.conditionNotes ? `<section class="notes"><div><span>Condition notes</span><p>${esc(c.conditionNotes)}</p></div></section>` : ''}
    ${c.notes ? `<section class="notes"><div><span>Source notes</span><p>${esc(c.notes)}</p></div></section>` : ''}
    ${picturesSection(c.drive)}${recordTools(c)}
    ${c.listingUrl ? `<p><a class="btn ghost" href="${esc(c.listingUrl)}" target="_blank" rel="noopener noreferrer">Open listing</a></p>` : ''}
    ${also}
    ${obs.length ? `<h3>Source observations <span class="muted">(${obs.length})</span></h3><ul class="obs">${obs.map((o) => `<li>${o.observedDate ? shortDate(o.observedDate) : 'Undated'}${o.pdfPage ? ` · packet p.${esc(o.pdfPage)}` : o.siteOnly ? ' · site only' : ''} · packet status ${esc(o.statusPacket ?? '—')} / site ${esc(o.statusSite ?? '—')} · packet ${opt(o.packetPosted, k)} / live ${opt(o.livePosted, k)}<small>${esc((o.origins ?? [o.file]).map((f) => (f.startsWith('workbook/') ? 'workbook tab' : 'packet export')).join(' + '))}</small></li>`).join('')}</ul>` : ''}
    ${z ? `<section class="crosslink"><div><span class="muted">${esc(z.name)} offer band</span><strong>${zoneRangeText(z, state.tier)}</strong></div><button type="button" class="btn ghost" data-action="zone" data-zone="${c.zip}">Open zone</button></section>` : ''}`;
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
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action],[data-status],[data-tier],[data-subject-tier],[data-req-days]'); if (!el) return;
    if (el.dataset.tier) { setTier(el.dataset.tier as Tier); return; }
    if (el.dataset.subjectTier) { workset.patchSubject({ tier: el.dataset.subjectTier as Tier }); setTier(el.dataset.subjectTier as Tier); return; }
    if (el.dataset.reqDays) { state.req = { ...state.req, days: Number(el.dataset.reqDays) as Requirements['days'] }; rerenderWorkspace(); return; }
    if (workspaceAction(el)) return;
    if (el.dataset.status && !el.dataset.action) { toggleStatus(el.dataset.status as DealStatus); return; }
    switch (el.dataset.action) {
      case 'deal': { const id = el.dataset.deal!; if (state.mode !== 'deals') setMode('deals', false); const fromSearch = !!state.search; state.search = fromSearch ? state.search : null; if (fromSearch) { state.search = null; setSearchHits([]); } selectDeal(id, { fly: fromSearch }); break; }
      case 'zone': if (state.comp && data.live) state.comp = null; selectZone(el.dataset.zone!); break;
      case 'comp': { const fromSearch = !!state.search; if (fromSearch) { state.search = null; setSearchHits([]); } selectComp(el.dataset.comp!, { fly: true }); if (fromSearch) renderPanel(); break; }
      case 'back': if (state.mode === 'deals') selectDeal(null); else if (data.live && state.comp) { selectLiveComp(null); pickPopup?.remove(); } else { selectZone(null); fit(map, metroBounds, { padding: FIT }); } break;
      case 'comp-source': toggleCompSource(el.dataset.src as SourceId); break;
      case 'pick': workset.toggle(el.dataset.comp!); break;
      case 'subject': state.subjectOpen = true; state.comp = null; if (state.zone) selectZone(null); state.subjectOpen = true; renderPanel(); updateComps(); renderLegend(); fitComps(); break;
      case 'subject-back': state.subjectOpen = false; renderPanel(); updateComps(); renderLegend(); break;
      case 'subject-clear': clearSubject(); break;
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
  panelBody.addEventListener('change', onPanelChange);
  panelBody.addEventListener('toggle', (e) => { if ((e.target as HTMLElement).matches?.('details.req')) state.reqOpen = (e.target as HTMLDetailsElement).open; }, true);
  panelBody.addEventListener('mouseover', hoverHandler); panelBody.addEventListener('focusin', hoverHandler);
  panelBody.addEventListener('mouseout', leaveHandler); panelBody.addEventListener('focusout', leaveHandler);
  legend.addEventListener('click', (e) => {
    const src = (e.target as HTMLElement).closest<HTMLElement>('[data-comp-source]'); if (src) { toggleCompSource(src.dataset.compSource as SourceId); return; }
    if ((e.target as HTMLElement).closest('[data-legend-offers]')) { state.offersLayer = !state.offersLayer; syncOverlayLayers(); syncUrl(); renderLegend(); if (state.panel === 'offers') renderPanel({ animateFrom: true }); return; }
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-status]'); if (el) toggleStatus(el.dataset.status as DealStatus);
  });
}
function toggleStatus(s: DealStatus) {
  if (state.statuses.has(s) && state.statuses.size === 1) state.statuses = new Set(STATUS_ORDER);
  else if (state.statuses.size === STATUS_ORDER.length) state.statuses = new Set([s]);
  else state.statuses.has(s) ? state.statuses.delete(s) : state.statuses.add(s);
  dealLayer.setDeals(visibleDeals());
  syncUrl();
  renderLegend(); renderPanel({ animateFrom: true });
}
function wireTopbar() {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.modes button')) b.addEventListener('click', () => { if (state.search) clearSearch(false); setMode(b.dataset.mode as Mode); });
  const top = $('.top-tier'); top.innerHTML = tierButtons();
  top.addEventListener('click', (e) => { const t = (e.target as HTMLElement).closest<HTMLElement>('[data-tier]')?.dataset.tier; if (t) setTier(t as Tier); });
  createUnifiedSearch($('#search') as HTMLInputElement, $('#suggest'), () => data, () => ({ properties: store.properties, neighborhoods: store.neighborhoods }), { onHit, mode: () => state.mode });
  $('#style-toggle').addEventListener('click', () => { void toggleStyle(); });
  const mt = $('#motion-toggle');
  mt.addEventListener('click', () => { const r = document.documentElement.dataset.motion === 'reduced'; document.documentElement.dataset.motion = r ? '' : 'reduced'; mt.textContent = `Motion: ${r ? 'system' : 'reduced'}`; });
  window.addEventListener('resize', () => { syncPadding(); });
}
function wireKeys() {
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).matches('input, textarea')) return;
    if (e.key === 'Escape' && drawer?.active) { drawer.clear(); state.drawEdit = null; renderPanel({ animateFrom: true }); return; }
    if (e.key === 'Escape' && state.pinMode) { state.pinMode = null; map.getCanvas().style.cursor = ''; renderPanel({ animateFrom: true }); return; }
    if (e.key === 'Escape') { if (state.search) clearSearch(); else if (state.deal) selectDeal(null); else if (data.live && state.comp) selectLiveComp(null); else if (state.zone) { selectZone(null); fit(map, metroBounds, { padding: FIT }); } }
    if (state.mode === 'offers' && ['1', '2', '3'].includes(e.key)) setTier(TIERS[Number(e.key) - 1]);
    if (e.key === '/') { e.preventDefault(); ($('#search') as HTMLInputElement).focus(); }
  });
}

// ---------------------------------------------------------------- search
function onHit(hit: Hit, query: string) {
  tip.hidden = true;
  if (hit.kind === 'address') { void confirmSubject(hit.c, query); return; }
  if (hit.kind === 'zone') { state.search = null; setSearchHits([]); if (state.mode !== 'offers') setMode('offers', false); selectZone(hit.zip); return; }
  if (hit.kind === 'deal') { state.search = null; setSearchHits([]); if (state.mode !== 'deals') setMode('deals', false); selectDeal(hit.id, { fly: true }); return; }
  if (hit.kind === 'neighborhood') { openNeighborhood(hit.id); return; }
  if (hit.kind === 'record') { state.search = null; setSearchHits([]); selectComp(hit.id, { fly: true, scroll: true }); return; }
  const deals = data.deals.filter((d) => d.street === hit.street);
  const comps = data.comps.filter((c) => !c.dealId && c.street === hit.street && compVisible(c));
  showSearch({ label: hit.street, deals, comps });
}
function showSearch(s: SearchResult) {
  if (state.deal) { state.deal = null; dealLayer.setSelected(null); }
  state.search = s;
  const pts: [number, number][] = [...s.deals.map((d) => [d.lon, d.lat] as [number, number]), ...s.comps.filter((c) => c.lon != null).map((c) => [c.lon!, c.lat!] as [number, number])];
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

// ---------------------------------------------------------------- subject property
/** ZIP polygon (offer zone) containing a point, from the zone geometry already on the page. */
function zoneAt(lon: number, lat: number): string | null {
  const inRing = (x: number, y: number, ring: number[][]) => { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; } return ins; };
  for (const f of data.zonesGeo.features) {
    const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    if (polys.some((poly) => inRing(lon, lat, poly[0]) && !poly.slice(1).some((h) => inRing(lon, lat, h)))) return String(f.properties?.zip ?? f.id);
  }
  return null;
}
function placeSubjectMarker(s: Subject | null) {
  subjectMarker?.remove(); subjectMarker = null;
  if (!s) return;
  const el = document.createElement('div');
  el.className = 'subject-pin'; el.setAttribute('role', 'img'); el.setAttribute('aria-label', `Subject property: ${s.label}`);
  el.innerHTML = '<span>S</span>';
  el.addEventListener('click', (e) => { e.stopPropagation(); if (state.mode !== 'offers') setMode('offers', false); state.comp = null; if (state.zone) selectZone(null); state.subjectOpen = true; renderPanel(); });
  subjectMarker = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([s.lon, s.lat]).addTo(map);
}
function flyToSubject() { const s = workset.subject; if (s) fly(map, { center: [s.lon, s.lat], zoom: Math.max(map.getZoom(), 14) }); }

/** Ask whether to keep the current comp set when the subject changes. */
function askKeepPicks(next: string): Promise<'keep' | 'clear' | 'cancel'> {
  return new Promise((resolve) => {
    const host = $('#dialog-host');
    host.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="keep-title"><div class="modal-card">
      <h2 id="keep-title">New subject property</h2>
      <p>You have <strong>${workset.picks.length}</strong> selected comp${workset.picks.length === 1 ? '' : 's'} for <strong>${esc(workset.subject?.label ?? 'the current subject')}</strong>. Keep them for <strong>${esc(next)}</strong>, or start a new comp set?</p>
      <div class="modal-actions"><button type="button" class="btn" data-k="keep">Keep comps</button><button type="button" class="btn ghost" data-k="clear">Clear comps</button><button type="button" class="btn ghost" data-k="cancel">Cancel</button></div></div></div>`;
    const done = (v: 'keep' | 'clear' | 'cancel') => { host.innerHTML = ''; resolve(v); };
    host.querySelector('.modal')!.addEventListener('click', (e) => { const k2 = (e.target as HTMLElement).closest<HTMLElement>('[data-k]')?.dataset.k as 'keep' | 'clear' | 'cancel' | undefined; if (k2) done(k2); });
    host.querySelector('.modal')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') done('cancel'); });
    (host.querySelector('[data-k="keep"]') as HTMLElement).focus();
  });
}
async function confirmSubject(c: SubjectCandidate, query: string) {
  if (c.lon == null || c.lat == null) return;
  const prev = workset.subject;
  const same = prev && Math.abs(prev.lon - c.lon) < 1e-5 && Math.abs(prev.lat - c.lat) < 1e-5;
  if (prev && !same && workset.picks.length) {
    const choice = await askKeepPicks(c.label);
    if (choice === 'cancel') return;
    if (choice === 'clear') workset.clear();
  }
  const zoneZip = zoneAt(c.lon, c.lat);
  const zone = zoneZip ? data.zones[zoneZip] : null;
  const s: Subject = {
    query, label: c.label, lon: c.lon, lat: c.lat, zip: c.zip ?? zoneZip, zoneZip: zone ? zoneZip : null, zoneName: zone?.name ?? null,
    provider: c.provider, precision: c.precision, recordId: c.recordId ?? null, recordLabel: c.recordLabel ?? null, confirmedAt: new Date().toISOString(),
    city: c.label.split(',')[1]?.trim() ?? null, tier: state.tier, propertyId: c.provider === 'saved' ? c.recordId ?? null : null, ...prefill(c),
  };
  workset.setParentReport(null);
  workset.setSubject(s);
  state.pastCount = null; void loadPastCount();
  placeSubjectMarker(s);
  if (state.search) clearSearch(false);
  if (state.mode !== 'offers') setMode('offers', false);
  state.comp = null; pickPopup?.remove();
  if (state.zone) selectZone(null);
  state.subjectOpen = true;
  if (isMobile()) sheet.set('half');
  renderPanel(); updateComps(); renderLegend();
  fitComps();
}
function clearSubject() {
  workset.setSubject(null); workset.setParentReport(null); placeSubjectMarker(null); state.subjectOpen = false; state.pastCount = null;
  ($('#search') as HTMLInputElement).value = '';
  renderPanel(); updateComps(); renderLegend();
}
// ---------------------------------------------------------------- comp set (tray, map popup)
function showPickPopup(id: string) {
  const c = data.comps.find((x) => x.id === id); if (!c || c.lon == null) return;
  pickPopup?.remove();
  const el = document.createElement('div');
  el.className = 'pick-popup';
  const render = () => {
    const on = workset.has(id);
    el.innerHTML = `<strong>${esc(c.address)}</strong><span class="muted">${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[compSource(c)])}</span>
      <button type="button" class="pick" data-map-pick="${esc(id)}" aria-pressed="${on}">${on ? `<span class="pick-n">${workset.number(id)}</span>Selected · remove` : 'Select Comp'}</button>`;
  };
  render();
  el.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-map-pick]')) workset.toggle(id); });
  pickPopup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, offset: 14, className: 'rg-pick-popup', maxWidth: '260px' }).setLngLat([c.lon, c.lat!]).setDOMContent(el).addTo(map);
  (pickPopup as unknown as { _rgRender: () => void })._rgRender = render;
}
function onWorksetChange() {
  updateComps();
  // Selecting or removing a comp changes the gap check and guidance: re-render the workspace in place.
  if (workspaceActive() && !state.comp) { rerenderWorkspace(); }
  // Update Select buttons in place so scroll position and focus are kept.
  for (const b of document.querySelectorAll<HTMLButtonElement>('#panel-body .pick[data-comp]')) {
    const id = b.dataset.comp!; const on = workset.has(id);
    b.setAttribute('aria-pressed', String(on));
    b.innerHTML = b.classList.contains('big') ? (on ? `<span class="pick-n">${workset.number(id)}</span>Selected · remove` : 'Select Comp') : (on ? `<span class="pick-n">${workset.number(id)}</span>Selected` : 'Select Comp');
    b.setAttribute('aria-label', on ? 'Remove from comp set' : 'Select comp');
  }
  (pickPopup as unknown as { _rgRender?: () => void } | null)?._rgRender?.();
  renderTray();
}
function renderTray() {
  const tray = $('#tray');
  const picks = workset.picks;
  const open = tray.dataset.open === 'true';
  const s = workset.subject;
  const rows = picks.map((p, i) => {
    const c = data.comps.find((x) => x.id === p.id); if (!c) return '';
    const src = compSource(c); const price = c.dealId ? c.dispoPrice : compPrice(c);
    const hidden = data.live && !state.compSources.has(src);
    return `<li data-tray="${esc(p.id)}"><div class="tray-row"><span class="num" style="--c:${data.live ? COMP_COLOR[src] : '#dbe6ff'}">${i + 1}</span>
      <button type="button" class="tray-open" data-tray-open="${esc(p.id)}"><strong>${esc(c.address)}</strong><small>${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[src])} · ${opt(price ?? null, k)}${s && c.lon != null ? ` · ${miles([s.lon, s.lat], [c.lon, c.lat!]).toFixed(2)} mi` : ''}${hidden ? ' · source hidden on map' : ''}</small></button>
      <button type="button" class="tray-remove" data-tray-remove="${esc(p.id)}" aria-label="Remove ${esc(c.address)}">×</button></div>
      <textarea data-tray-note="${esc(p.id)}" rows="1" placeholder="Comparison note (optional)" aria-label="Note for ${esc(c.address)}">${esc(p.note)}</textarea></li>`;
  }).join('');
  tray.innerHTML = `<button type="button" class="tray-toggle" aria-expanded="${open}" aria-controls="tray-body"><span class="tray-count">${picks.length}</span>Comp set${s ? ` · ${esc(s.label.split(',')[0])}` : ''}</button>
    <div id="tray-body" class="tray-body" ${open ? '' : 'hidden'}>
      <p class="tray-subject">${s ? `Subject: <strong>${esc(s.label)}</strong>${workset.parentReportId ? ' · revising a saved report' : ''}` : 'No subject set. Search an address and choose it to set the subject.'}</p>
      ${picks.length ? `<ol class="tray-list">${rows}</ol>` : '<p class="muted small">No comps selected. Use <strong>Select Comp</strong> on a pin or in a list.</p>'}
      <div class="tray-actions"><button type="button" class="btn" data-tray-print ${picks.length ? '' : 'disabled'}>Preview Report</button><button type="button" class="btn ghost" data-tray-past>Past reports</button>${picks.length ? '<button type="button" class="btn ghost" data-tray-clear>Clear</button>' : ''}</div>
    </div>`;
  tray.classList.toggle('has-picks', picks.length > 0);
}
function wireTray() {
  const tray = $('#tray');
  tray.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.tray-toggle')) { tray.dataset.open = String(tray.dataset.open !== 'true'); renderTray(); return; }
    const rm = t.closest<HTMLElement>('[data-tray-remove]'); if (rm) { workset.remove(rm.dataset.trayRemove!); return; }
    const op = t.closest<HTMLElement>('[data-tray-open]');
    if (op) { const id = op.dataset.trayOpen!; if (state.search) clearSearch(false); if (data.live) selectLiveComp(id, { fly: true }); else selectComp(id, { fly: true }); return; }
    if (t.closest('[data-tray-clear]')) { if (confirm(`Clear all ${workset.picks.length} selected comps?`)) workset.clear(); return; }
    if (t.closest('[data-tray-print]')) void openCompReport();
    if (t.closest('[data-tray-past]')) void openPastReports(rctx(), { q: workset.subject?.label.split(',')[0] ?? '' });
  });
  tray.addEventListener('input', (e) => { const ta = (e.target as HTMLElement).closest<HTMLTextAreaElement>('[data-tray-note]'); if (ta) workset.setNote(ta.dataset.trayNote!, ta.value); });
}

// ---------------------------------------------------------------- staff corrections & property grouping
let groupById = new Map<string, PropertyGroup>();
function refreshOverlay() {
  applyOverlay(data, store);
  groups = groupProperties(data.comps);
  groupById = new Map([...groups.values()].flatMap((g) => g.ids.map((id) => [id, g] as [string, PropertyGroup])));
}
const groupOf = (c: Comp) => groupById.get(c.id) ?? null;
const compById = (id: string) => data.comps.find((x) => x.id === id) ?? null;
async function reloadAndApply(...cols: ('ranges' | 'locations' | 'overrides' | 'properties' | 'deals' | 'offers' | 'estimates' | 'neighborhoods' | 'proofmaps')[]) {
  await Promise.all(cols.map((c) => reloadCol(store, c)));
  refreshOverlay(); updateComps(); dealLayer.setDeals(visibleDeals()); syncOverlayLayers(); renderPanel({ animateFrom: true });
}
function toast(msg: string, bad = false) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.append(el); }
  el.className = `toast${bad ? ' bad' : ''}`; el.textContent = msg; el.hidden = false;
  clearTimeout((el as unknown as { _t?: number })._t);
  (el as unknown as { _t?: number })._t = window.setTimeout(() => { el!.hidden = true; }, 6000);
}

// ---------------------------------------------------------------- subject workspace
const workspaceActive = () => state.mode === 'offers' && !!workset?.subject && state.subjectOpen && !state.search;
const sourcesForReq = () => (data.live ? state.compSources : new Set<SourceId>(COMP_SOURCES));
/** Candidates for the subject: records that meet the requirements, one row per property (source
 *  records at the same address grouped), nearest first. Selected comps hidden by the requirements
 *  are reported, never dropped. */
function candidates() {
  const s = workset.subject!;
  const ctx = { at: [s.lon, s.lat] as [number, number], zip: s.zoneZip ?? s.zip, sources: sourcesForReq(), today: new Date().toISOString().slice(0, 10) };
  const byKey = new Map<string, { c: Comp; mi: number | null; group: string[] }>();
  const hidden: { c: Comp; why: string[] }[] = [];
  for (const c of data.comps) {
    const m = matches(c, state.req, ctx);
    if (!m.ok) { if (workset.has(c.id)) hidden.push({ c, why: m.why }); continue; }
    const key = groupOf(c)?.key ?? c.id;
    const cur = byKey.get(key);
    if (!cur) byKey.set(key, { c, mi: m.mi, group: [c.id] });
    else { cur.group.push(c.id); if (workset.has(c.id) && !workset.has(cur.c.id)) cur.c = c; }
  }
  return { list: [...byKey.values()].sort((a, b) => (a.mi ?? 99) - (b.mi ?? 99)), hidden };
}
function guidanceFor(): Guidance {
  const s = workset.subject!;
  return computeGuidance(data, {
    subject: s, zip: s.zoneZip, tier: state.tier, selected: workset.picks.map((p) => compById(p.id)).filter((c): c is Comp => !!c), ranges: store.ranges,
    radiusMi: state.req.radius, approver: !!store.config?.approver, locationPrecision: s.precision, factConflicts: s.conflicts ?? [],
    neighborhood: (() => { const n = subjectNeighborhood(); return n ? { id: n.id, name: n.name } : null; })(),
  });
}
/** Active neighborhood containing the subject (ZIP → neighborhood → subject). */
function subjectNeighborhood(): NeighborhoodRecord | null { const s = workset.subject; return s ? neighborhoodAt(s.lon, s.lat, store.neighborhoods) : null; }
function workspaceHtml() {
  const s = workset.subject!;
  const { list, hidden } = candidates();
  const types = [...new Set(data.comps.map((c) => c.propertyType ?? 'Unknown'))].sort();
  return workspaceView({
    subject: s, tier: state.tier, guidance: guidanceFor(), req: state.req, reqOpen: state.reqOpen, sources: sourcesForReq(), types, candidates: list, hiddenPicked: hidden,
    picks: workset.picks.length, approver: !!store.config?.approver, isPicked: (id) => workset.has(id), pickNumber: (id) => workset.number(id), pastReports: state.pastCount,
    savedProperty: !!s.propertyId, offline: store.offline, zoneName: s.zoneName, neighborhood: subjectNeighborhood()?.name ?? null, revising: workset.parentReportId,
    rgNear: data.live ? rgNearSection(data, store, [s.lon, s.lat], state.near, { offline: store.offline }) : undefined,
  });
}
/** Re-render in place, keeping scroll and the focused control. */
function rerenderWorkspace() {
  const a = document.activeElement as HTMLElement | null;
  const sel = a && panelBody.contains(a) ? (a.dataset.req ? `[data-req="${a.dataset.req}"]${(a as HTMLInputElement).type === 'checkbox' ? `[value="${CSS.escape((a as HTMLInputElement).value)}"]` : ''}` : a.dataset.subjectField ? `[data-subject-field="${a.dataset.subjectField}"]` : a.dataset.reqDays ? `[data-req-days="${a.dataset.reqDays}"]` : a.dataset.action ? `[data-action="${a.dataset.action}"]` : null) : null;
  renderPanel({ animateFrom: true });
  updateComps();
  if (sel) (panelBody.querySelector(sel) as HTMLElement | null)?.focus({ preventScroll: true });
}
async function loadPastCount() {
  const s = workset.subject; if (!s || store.offline) { state.pastCount = null; return; }
  try {
    const rows = await apiGet<ReportSummary[]>(`/api/reports?q=${encodeURIComponent(s.label.split(',')[0])}`);
    if (workset.subject !== s && workset.subject?.label !== s.label) return;
    state.pastCount = rows.length;
    const b = panelBody.querySelector<HTMLElement>('[data-action="past-reports"]'); if (b) b.textContent = `Past reports${rows.length ? ` (${rows.length})` : ''}`;
  } catch { state.pastCount = null; }
}
/** Subject facts from every on-file record at the same address (or the saved property). Unknowns stay
 *  blank; disagreements between records are listed for review. */
function prefill(c: SubjectCandidate): Partial<Subject> {
  const details: Record<string, string | number | null> = {}; const src: Record<string, string> = {}; const conflicts: string[] = [];
  if (c.provider === 'saved') {
    const p = store.properties.find((x) => x.id === c.recordId);
    for (const f of SUBJECT_FIELDS) { const v = p?.details?.[f.key] as string | number | null | undefined; if (v != null && v !== '') { details[f.key] = v; src[f.key] = 'saved property'; } }
    return { details, detailSource: src, conflicts };
  }
  const [addr, city] = c.label.split(',').map((x) => x.trim());
  const base = c.recordId ? compById(c.recordId) : null;
  const deal = c.recordId && !base ? data.deals.find((x) => x.id === c.recordId) : null;
  const key = base?.propertyKey ?? (deal ? addressKey(deal.address, deal.city) : addressKey(addr ?? c.label, city));
  const recs: { label: string; v: Record<string, unknown> }[] = [];
  for (const x of data.comps) if (x.propertyKey === key) recs.push({ label: x.sourceLabel ?? COMP_SOURCE_LABEL[compSource(x)], v: { propertyType: x.propertyType, beds: x.beds, baths: x.baths, sqft: x.sqft, yearBuilt: x.yearBuilt, condition: x.conditionNotes ?? x.rehab ?? null } });
  for (const d of data.deals) if (addressKey(d.address, d.city) === key && !data.comps.some((x) => x.dealId === d.id)) recs.push({ label: d.source === 'sample' ? 'RG deal (sample)' : 'RG deal sheet', v: { propertyType: d.propertyType || null, beds: d.beds, baths: d.baths, sqft: d.sqft, yearBuilt: d.yearBuilt } });
  for (const f of SUBJECT_FIELDS) {
    const vals = recs.filter((r) => r.v[f.key] != null && r.v[f.key] !== '');
    if (!vals.length) continue;
    details[f.key] = vals[0].v[f.key] as string | number; src[f.key] = vals[0].label;
    if (f.kind !== 'text' && new Set(vals.map((r) => String(r.v[f.key]))).size > 1) conflicts.push(`${f.label}: ${vals.map((r) => `${r.v[f.key]} (${r.label})`).join(' vs ')}. Prefilled with the first; correct it if wrong.`);
  }
  return { details, detailSource: src, conflicts };
}
function onPanelChange(e: Event) {
  const t = e.target as HTMLInputElement;
  if (m2Change(t)) return;
  const rk = t.dataset.req;
  if (rk) {
    if (rk === 'source') { toggleCompSource(t.value as SourceId); return; }
    const r = { ...state.req } as Requirements & Record<string, unknown>;
    if (rk === 'types') { const set = new Set(r.types); if (t.checked) set.add(t.value); else set.delete(t.value); r.types = [...set]; }
    else if (rk === 'conditions') { const set = new Set(r.conditions); if (t.checked) set.add(t.value as Condition); else set.delete(t.value as Condition); r.conditions = [...set]; }
    else if (rk === 'priceTypes') { const set = new Set(r.priceTypes); if (t.checked) set.add(t.value as PriceType); else set.delete(t.value as PriceType); r.priceTypes = [...set]; }
    else if (rk === 'sameZone' || rk === 'verifiedOnly' || rk === 'includeUndated') r[rk] = t.checked;
    else if (rk === 'radius') r.radius = Number(t.value);
    else if (rk === 'from' || rk === 'to') r[rk] = t.value || null;
    else r[rk] = t.value === '' ? null : Number(t.value);
    state.req = r; rerenderWorkspace(); return;
  }
  const f = t.dataset.subjectField;
  if (f && workset.subject) {
    const s = workset.subject; const def = SUBJECT_FIELDS.find((x) => x.key === f);
    const raw = (t as HTMLInputElement).value.trim();
    const v = raw === '' ? null : def?.kind === 'number' ? Number(raw) : raw;
    workset.patchSubject({ details: { ...(s.details ?? {}), [f]: v }, detailSource: { ...(s.detailSource ?? {}), [f]: 'staff' }, conflicts: (s.conflicts ?? []).filter((c) => !c.startsWith(`${def?.label}:`)) });
    rerenderWorkspace();
  }
}
function workspaceAction(el: HTMLElement): boolean {
  const s = workset.subject;
  if (m2Action(el)) return true;
  switch (el.dataset.action) {
    case 'browse-zones': state.subjectOpen = false; renderPanel(); updateComps(); renderLegend(); fit(map, metroBounds, { padding: FIT }); return true;
    case 'subject-save': void saveProperty(); return true;
    case 'fit-comps': fitComps(); return true;
    case 'tray-open': { const tray = $('#tray'); tray.dataset.open = 'true'; renderTray(); (tray.querySelector('.tray-toggle') as HTMLElement | null)?.focus(); return true; }
    case 'preview-report': void openCompReport(); return true;
    case 'past-reports': void openPastReports(rctx(), { q: s?.label.split(',')[0] ?? '' }); return true;
    case 'req-reset': state.req = { ...DEFAULT_REQ }; rerenderWorkspace(); return true;
    case 'req-widen': state.req = widen(state.req); state.reqOpen = true; rerenderWorkspace(); toast(`Search widened to ${state.req.radius} mi; size and same-ZIP limits removed.`); return true;
    case 'req-verified': state.req = { ...state.req, verifiedOnly: true }; state.reqOpen = true; rerenderWorkspace(); return true;
    case 'req-show-picked': {
      if (!s) return true;
      const far = Math.max(0, ...workset.picks.map((p) => compById(p.id)).filter((c): c is Comp => !!c && c.lon != null).map((c) => miles([s.lon, s.lat], [c.lon!, c.lat!])));
      state.req = { ...DEFAULT_REQ, radius: [0.5, 1, 2, 3, 5, 10, 25].find((m) => m >= far) ?? 25 };
      for (const p of workset.picks) { const c = compById(p.id); if (c) state.compSources.add(compSource(c)); }
      renderLegend(); rerenderWorkspace(); return true;
    }
    case 'range-propose': openRangeDialog(el.dataset.scope === 'neighborhood' ? 'neighborhood' : 'zip', el.dataset.key ?? '', (el.dataset.rtier as Tier) ?? state.tier); return true;
    case 'range-approve': openApproveDialog(el.dataset.id ?? ''); return true;
    case 'subject-research': { const i = $('#search') as HTMLInputElement; i.value = s?.query || s?.label || ''; i.focus(); i.dispatchEvent(new Event('input')); return true; }
    case 'subject-move': state.pinMode = { kind: 'subject' }; map.getCanvas().style.cursor = 'crosshair'; renderPanel({ animateFrom: true }); return true;
    case 'subject-edit': (panelBody.querySelector('[data-subject-field]') as HTMLElement | null)?.focus(); return true;
    case 'fix-details': openOverrideDialog(el.dataset.comp!); return true;
    case 'flag-location': openLocationDialog(el.dataset.comp!); return true;
    case 'loc-approve': case 'loc-reject': void decideLocation(el.dataset.comp!, el.dataset.action === 'loc-approve'); return true;
    case 'pin-cancel': state.pinMode = null; map.getCanvas().style.cursor = ''; renderPanel({ animateFrom: true }); return true;
  }
  return false;
}
function fitComps() {
  const s = workset.subject; if (!s) return;
  const pts: [number, number][] = [[s.lon, s.lat]];
  if (workspaceActive()) for (const x of candidates().list.slice(0, 15)) if (x.c.lon != null) pts.push([x.c.lon, x.c.lat!]);
  for (const p of workset.picks) { const c = compById(p.id); if (c?.lon != null) pts.push([c.lon, c.lat!]); }
  if (pts.length === 1) { fly(map, { center: pts[0], zoom: 15 }); return; }
  const b = new maplibregl.LngLatBounds(pts[0], pts[0]); for (const p of pts) b.extend(p);
  fit(map, b, { padding: FIT, maxZoom: 15.5 });
}
function pinBanner() {
  const pm = state.pinMode!;
  return `<div class="pin-banner" role="status"><strong>${pm.kind === 'subject' ? 'Click the map where the subject property is.' : 'Click the map where this property actually is.'}</strong> ${pm.kind === 'subject' ? 'The subject pin moves now (it is temporary until saved).' : 'This proposes a corrected pin; an approver must approve it. The original location is kept.'} <button type="button" class="btn ghost" data-action="pin-cancel">Cancel</button></div>`;
}
async function onPinClick(lon: number, lat: number) {
  const pm = state.pinMode!; state.pinMode = null; map.getCanvas().style.cursor = '';
  if (pm.kind === 'subject') {
    const s = workset.subject; if (!s) return;
    const zoneZip = zoneAt(lon, lat); const zone = zoneZip ? data.zones[zoneZip] : null;
    workset.patchSubject({ lon, lat, zoneZip: zone ? zoneZip : null, zoneName: zone?.name ?? null, precision: 'staff-placed', zip: s.zip ?? zoneZip }, true);
    placeSubjectMarker(workset.subject); renderPanel({ animateFrom: true }); updateComps();
    toast('Subject pin moved. Distances and the offer zone now use the new location.');
    return;
  }
  const c = compById(pm.id); if (!c) return;
  try {
    await apiPost('/api/locations', { compId: c.id, reason: pm.reason, lon, lat, original: { lon: c.locationOriginal?.lon ?? c.lon, lat: c.locationOriginal?.lat ?? c.lat } });
    await reloadAndApply('locations');
    toast('Pin correction proposed. The map keeps the original pin until an approver approves it.');
  } catch (e) { toast(`Not saved: ${(e as Error).message}`, true); renderPanel({ animateFrom: true }); }
}
async function decideLocation(id: string, approve: boolean) {
  const note = prompt(approve ? 'Approval note (what confirms the new location?)' : 'Why is this correction rejected?') ?? '';
  try { await apiPost(`/api/locations/${encodeURIComponent(id)}/${approve ? 'approve' : 'reject'}`, { note }); await reloadAndApply('locations'); toast(approve ? 'Pin correction approved. The original location is kept in the history.' : 'Pin correction rejected.'); }
  catch (e) { toast((e as Error).message, true); }
}
async function saveProperty() {
  const s = workset.subject; if (!s) return;
  try {
    const r = await apiPost<PropertyRecord>('/api/properties', { address: s.label, zip: s.zip, lon: s.lon, lat: s.lat, details: s.details ?? {} });
    workset.patchSubject({ propertyId: r.id });
    await reloadCol(store, 'properties');
    renderPanel({ animateFrom: true });
    toast('Saved as a property. It now appears first in search.');
  } catch (e) { toast(`Not saved: ${(e as Error).message}`, true); }
}
function openNeighborhood(id: string) {
  const n = store.neighborhoods.find((x) => x.id === id); if (!n || !n.polygon.length) return;
  if (state.mode !== 'offers') setMode('offers', false);
  const b = new maplibregl.LngLatBounds(n.polygon[0], n.polygon[0]); for (const p of n.polygon) b.extend(p);
  fit(map, b, { padding: FIT, maxZoom: 15 });
}
// ---------------------------------------------------------------- Milestone 2: deal history, offers log, neighborhoods
function sidePanelHtml() {
  if (state.panel === 'offers') return offersLogHtml(store.offers, state.offerFilter, { offline: store.offline, layerOn: state.offersLayer, sheet: sheetNote() });
  if (state.panel === 'nbh') return nbhListHtml(store.neighborhoods, data, suggestions(), { offline: store.offline });
  const n = store.neighborhoods.find((x) => `nbh:${x.id}` === state.panel);
  if (!n) { state.panel = 'nbh'; return sidePanelHtml(); }
  const st = nbhStats(n, data);
  const offers = store.offers.filter((o) => o.lon != null && inRing([o.lon, o.lat!], n.polygon));
  return nbhDetailHtml(n, st, store.ranges, { approver: !!store.config?.approver, offline: store.offline, zoneName: n.zip ? data.zones[n.zip]?.name ?? null : null,
    trend: trendHtml({ closings: st.deals, offers, listings: st.comps }, `Trends in ${n.name}`) });
}
function sheetNote() {
  const sh = store.config?.sheet;
  return !sh ? 'Offer sheet sync unavailable.' : !sh.configured ? `Offer-tracking sheet not configured (needs ${sh.needs ?? 'server settings'}); offers are kept here only.` : sh.fixture ? 'FIXTURE: offer rows are written to a server outbox, not to Google Sheets.' : 'Each offer is also written to the offer-tracking Google Sheet.';
}
let suggCache: { key: string; list: ReturnType<typeof suggestClusters> } | null = null;
function suggestions() {
  const key = `${data.comps.length}:${store.neighborhoods.map((n) => n.id + n.updatedAt).join()}`;
  if (suggCache?.key !== key) suggCache = { key, list: suggestClusters(data, store.neighborhoods, zoneAt) };
  return suggCache.list;
}
function openSide(panel: typeof state.panel) {
  if (state.mode !== 'offers') setMode('offers', false);
  if (state.search) clearSearch(false);
  state.comp = null; if (state.zone) selectZone(null);
  state.panel = panel; state.nbhPreview = null; syncOverlayLayers(); syncUrl(); renderPanel();
}
function fitRing(ring: Ring) { const b = new maplibregl.LngLatBounds(ring[0], ring[0]); for (const p of ring) b.extend(p); fit(map, b, { padding: FIT, maxZoom: 15.5 }); }
function openReplay(id: string) {
  const d = data.deals.find((x) => x.id === id); if (!d) { toast(`Deal ${id} is not on file.`, true); return; }
  if (!state.statuses.has(d.status) || (state.leads && !state.leads.has(leadOf(d)))) { state.statuses = new Set(STATUS_ORDER); state.leads = null; }
  if (state.mode !== 'deals') setMode('deals', false);
  dealLayer.setDeals(visibleDeals()); renderLegend();
  selectDeal(id, { fly: true });
  requestAnimationFrame(() => panelBody.querySelector('.replay')?.scrollIntoView({ block: 'start' }));
}

function openDealDialog(existingId?: string) {
  if (store.offline) { toast(store.offline, true); return; }
  const d = existingId ? data.deals.find((x) => x.id === existingId) ?? null : null;
  const s = workset?.subject ?? null;
  formDialog({
    title: d ? `Correct deal · ${d.address}` : 'Add a closed RG deal',
    body: `${dealFormBody(d, { subjectLabel: d ? null : s?.label ?? null })}<datalist id="lead-sources">${[...new Set(data.deals.map((x) => x.leadSource).filter(Boolean))].map((l) => `<option value="${esc(l!)}">`).join('')}</datalist>`,
    submit: d ? 'Save correction' : 'Add deal',
    onSubmit: async (f) => {
      const v = dealFormValues(f);
      if (!v.note) throw new Error('Say where this information comes from.');
      if (d) {
        const txId = d.txId ?? `CORR-${d.id}`;
        // Send only what changed, so the history shows exactly what was corrected.
        const cur: Record<string, unknown> = { status: d.status, tier: d.tier, leadSource: d.leadSource ?? undefined, originalOffer: d.originalOffer ?? undefined, counterOffers: d.counterOffers?.length ? d.counterOffers : undefined, contractPrice: d.contractPrice ?? undefined, contractDate: d.contractDate ?? undefined,
          dispoPrice: d.askingPrice ?? undefined, assignmentFee: d.assignmentFee ?? undefined, closeDate: d.closeDate ?? undefined, propertyType: d.propertyType || undefined, beds: d.beds ?? undefined, baths: d.baths ?? undefined, sqft: d.sqft ?? undefined,
          condition: d.condition ?? d.rehabLevel ?? undefined, whyItWorked: d.whyItWorked ?? undefined, doDifferently: d.doDifferently ?? undefined };
        const body: Record<string, unknown> = { note: v.note };
        for (const [kk, val] of Object.entries(v)) if (kk !== 'note' && kk !== 'address' && kk !== 'city' && kk !== 'zip' && val !== undefined && JSON.stringify(val) !== JSON.stringify(cur[kk])) body[kk] = val;
        if (Object.keys(body).length === 1) throw new Error('Nothing changed.');
        // What the record showed before (deal-sheet values are not on the server), for the history.
        body.previous = Object.fromEntries(Object.keys(body).filter((kk) => kk !== 'note').map((kk) => [kk, cur[kk] ?? null]));
        if (!d.txId && !d.id.startsWith('TX:')) body.dealId = d.id;
        await apiPost<DealRecord>(`/api/deals/${encodeURIComponent(txId)}`, body);
        await reloadAndApply('deals');
        toast('Deal corrected. The previous values are kept in the record history.');
        return;
      }
      if (!v.address) throw new Error('Enter the property address.');
      let lon: number | undefined, lat: number | undefined, zip = v.zip;
      const loc = (f.querySelector('input[name=loc]:checked') as HTMLInputElement | null)?.value ?? 'lookup';
      if (loc === 'subject' && s) { lon = s.lon; lat = s.lat; zip = zip ?? s.zip ?? undefined; }
      else {
        const hits = await geocodeLookup([v.address, v.city, zip].filter(Boolean).join(', '));
        const best = hits.find((h) => h.precision === 'address' && h.lon != null);
        if (!best) throw new Error('That address could not be placed on the map. Check it, add the city and ZIP, or set it as the subject first and use the subject pin.');
        lon = best.lon!; lat = best.lat!; zip = zip ?? best.zip ?? undefined;
      }
      const txId = `MAN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
      const rec = await apiPost<DealRecord>(`/api/deals/${txId}`, { ...v, zip, lon, lat, transactionSource: 'manual' });
      await reloadAndApply('deals');
      toast(`Added ${rec.address} as Closed · not verified. An approver can verify it in Deal Replay.`);
    },
  });
}
function openVerifyDialog(id: string, verify: boolean) {
  const d = data.deals.find((x) => x.id === id); if (!d) return;
  if (!store.config?.approver) { toast('Only approvers can verify closings.', true); return; }
  formDialog({
    title: verify ? 'Verify closing' : 'Withdraw verification',
    body: `<p><strong>${esc(d.address)}</strong> · bought ${opt(d.contractPrice, money)} · dispo ${opt(d.askingPrice, money)} · closed ${d.closeDate ? shortDate(d.closeDate) : '<em>no close date</em>'}</p>
      <label>${verify ? 'What confirms this closing?' : 'Why is verification withdrawn?'}<textarea name="note" rows="2" required placeholder="${verify ? 'e.g. settlement statement reviewed; title company confirmation 12/12' : ''}"></textarea></label>
      <p class="muted small">Your name, the date and this note are recorded on the transaction.</p>`,
    submit: verify ? 'Verify closing' : 'Withdraw verification',
    onSubmit: async (f) => {
      if (!fval(f, 'note')) throw new Error('Add a note.');
      let txId = d.txId;
      if (!txId) { // RG deal-sheet record with no transaction yet: create its transaction first (no field changes).
        txId = `CORR-${d.id}`;
        await apiPost(`/api/deals/${encodeURIComponent(txId)}`, { dealId: d.id, note: 'Opened to record verification' });
      }
      await apiPost(`/api/deals/${encodeURIComponent(txId)}/${verify ? 'verify' : 'unverify'}`, { note: fval(f, 'note'), facts: { status: d.status, closeDate: d.closeDate, contractPrice: d.contractPrice, dispoPrice: d.askingPrice } });
      await reloadAndApply('deals');
      toast(verify ? 'Closing verified. It now counts as a verified closing.' : 'Verification withdrawn.');
    },
  });
}
function openOfferDialog(id: string) {
  const o = store.offers.find((x) => x.id === id); if (!o) return;
  const near = data.deals.filter((d) => isRgDeal(d) && (o.lon == null || miles([o.lon, o.lat!], [d.lon, d.lat]) < 1));
  formDialog({
    title: `Offer · ${o.address ?? o.id}`, body: offerDetailBody(o, near), submit: 'Save update',
    onSubmit: async (f) => {
      const amount = fval(f, 'amount') === '' ? undefined : Number(fval(f, 'amount'));
      await apiPost<OfferRecord>(`/api/offers/${encodeURIComponent(o.id)}`, { status: fval(f, 'status'), amount, dealId: fval(f, 'dealId') || undefined, note: fval(f, 'note') || undefined });
      await reloadAndApply('offers');
      toast('Offer updated. The original amount and every status change are kept.');
    },
  });
}
function openNewOffer() {
  if (store.offline) { toast(store.offline, true); return; }
  const s = workset?.subject ?? null;
  formDialog({
    title: 'Log an offer', body: newOfferBody(s?.label ?? null), submit: 'Log offer',
    onSubmit: async (f) => {
      const amount = Number(fval(f, 'amount')); if (!fval(f, 'amount') || !(amount > 0)) throw new Error('Enter the offer amount.');
      const base = s ? { address: s.label.split(',')[0], city: s.city, zip: s.zip, lon: s.lon, lat: s.lat, zone: s.zoneName, tier: s.tier, propertyId: s.propertyId ?? undefined, ...(s.details ?? {}) }
        : { address: fval(f, 'address'), zip: fval(f, 'zip') || undefined };
      if (!base.address) throw new Error('Enter the address.');
      await apiPost<OfferRecord>('/api/offers', { ...base, amount, status: fval(f, 'status'), note: fval(f, 'note') || undefined });
      await reloadAndApply('offers');
      toast(fval(f, 'status') === 'sent' ? 'Offer logged as sent.' : 'Offer recorded (not marked sent).');
    },
  });
}
function openEstimate(id: string) {
  const e = store.estimates.find((x) => x.id === id); if (!e) return;
  formDialog({ title: 'Estimate', body: estimateBody(e), submit: 'Close', onSubmit: async () => {} });
}
function startDraw(edit: NeighborhoodRecord | null) {
  if (store.offline) { toast(store.offline, true); return; }
  if (state.mode !== 'offers') setMode('offers', false);
  state.drawEdit = edit?.id ?? null; state.nbhPreview = null; syncOverlayLayers();
  drawer.start(edit?.polygon ?? []);
  if (edit) fitRing(edit.polygon);
  renderPanel();
}
function saveDrawn() {
  const pts = drawer.points; if (pts.length < 3) return;
  const edit = state.drawEdit ? store.neighborhoods.find((n) => n.id === state.drawEdit) ?? null : null;
  openNbhNameDialog(edit, pts, null);
}
function openNbhNameDialog(edit: NeighborhoodRecord | null, polygon: Ring, suggested: string | null) {
  const c = polygon.reduce((a, p) => [a[0] + p[0] / polygon.length, a[1] + p[1] / polygon.length], [0, 0]);
  const zip = edit?.zip ?? zoneAt(c[0], c[1]);
  formDialog({
    title: edit ? `Save boundary · ${edit.name}` : 'Confirm neighborhood',
    body: `<p class="muted">${polygon.length}-corner boundary${zip ? ` in ZIP ${esc(zip)}` : ''}. It is saved as a <strong>candidate</strong>${edit ? ' (status unchanged)' : ''}; make it active when the boundary is right. Only active neighborhoods feed offer guidance.</p>
      <label>Name<input name="name" required value="${esc(edit?.name ?? suggested ?? '')}" placeholder="e.g. Fondren"></label>
      <label>Note<input name="note" placeholder="What defines this neighborhood?"></label>`,
    submit: 'Save neighborhood',
    onSubmit: async (f) => {
      if (!fval(f, 'name')) throw new Error('Name the neighborhood.');
      const rec = await apiPost<NeighborhoodRecord>(`/api/neighborhoods${edit ? `/${encodeURIComponent(edit.id)}` : ''}`, { name: fval(f, 'name'), zip, polygon, status: edit?.status ?? 'candidate', note: fval(f, 'note') || undefined });
      drawer.clear(); state.drawEdit = null; state.nbhPreview = null;
      state.panel = `nbh:${rec.id}`;
      await reloadAndApply('neighborhoods');
      toast(edit ? 'Boundary saved.' : 'Neighborhood saved as a candidate.');
    },
  });
}
async function setNbhStatus(id: string) {
  const n = store.neighborhoods.find((x) => x.id === id); if (!n) return;
  const next = n.status === 'active' ? 'candidate' : 'active';
  try {
    await apiPost(`/api/neighborhoods/${encodeURIComponent(id)}`, { name: n.name, zip: n.zip, polygon: n.polygon, status: next, note: next === 'active' ? 'Made active' : 'Returned to candidate' });
    await reloadAndApply('neighborhoods');
    toast(next === 'active' ? `${n.name} is active: subjects inside it now use its bands (ZIP guidance where it has none).` : `${n.name} is a candidate again.`);
  } catch (e) { toast((e as Error).message, true); }
}
function renameNbh(id: string) {
  const n = store.neighborhoods.find((x) => x.id === id); if (!n) return;
  formDialog({ title: 'Rename neighborhood', body: `<label>Name<input name="name" required value="${esc(n.name)}"></label>`, submit: 'Save', onSubmit: async (f) => {
    if (!fval(f, 'name')) throw new Error('Name the neighborhood.');
    await apiPost(`/api/neighborhoods/${encodeURIComponent(id)}`, { name: fval(f, 'name'), zip: n.zip, polygon: n.polygon, status: n.status, note: `Renamed from ${n.name}` });
    await reloadAndApply('neighborhoods');
  } });
}
/** Panel actions added in Milestone 2. Returns true when handled. */
function m2Action(el: HTMLElement): boolean {
  const a = el.dataset.action;
  switch (a) {
    case 'deal-replay': openReplay(el.dataset.deal!); return true;
    case 'deal-add': openDealDialog(); return true;
    case 'deal-edit': openDealDialog(el.dataset.deal!); return true;
    case 'deal-verify': case 'deal-unverify': openVerifyDialog(el.dataset.deal!, a === 'deal-verify'); return true;
    case 'deal-view': setDealView(el.dataset.view!); return true;
    case 'lead': toggleLead(el.dataset.lead!); return true;
    case 'deals-export': downloadCsv(`rg-deals-${currentDealView() ?? 'filtered'}-${new Date().toISOString().slice(0, 10)}.csv`, dealCsvRows(visibleDeals())); toast(`Exported ${visibleDeals().length} deals (property facts only; no Drive links).`); return true;
    case 'offer-open': openOfferDialog(el.dataset.offer!); return true;
    case 'offer-new': openNewOffer(); return true;
    case 'estimate-open': openEstimate(el.dataset.estimate!); return true;
    case 'offers-export': { const rows = filterOffers(store.offers, state.offerFilter); downloadCsv(`rg-offers-${new Date().toISOString().slice(0, 10)}.csv`, offerCsvRows(rows)); toast(`Exported ${rows.length} offers.`); return true; }
    case 'offers-layer': state.offersLayer = !state.offersLayer; syncOverlayLayers(); syncUrl(); renderLegend(); renderPanel({ animateFrom: true }); return true;
    case 'open-offers-log': openSide('offers'); void reloadAndApply('offers', 'estimates'); return true;
    case 'open-nbh': case 'nbh-list': openSide('nbh'); return true;
    case 'panel-close': state.panel = null; state.nbhPreview = null; syncOverlayLayers(); syncUrl(); renderPanel(); return true;
    case 'nbh-open': { const n = store.neighborhoods.find((x) => x.id === el.dataset.nbh); if (n) { openSide(`nbh:${n.id}`); fitRing(n.polygon); } return true; }
    case 'nbh-preview': { const sg = suggestions().find((x) => x.id === el.dataset.sugg); if (sg) { state.nbhPreview = { polygon: sg.polygon, name: sg.name }; syncOverlayLayers(); fitRing(sg.polygon); } return true; }
    case 'nbh-confirm': { const sg = suggestions().find((x) => x.id === el.dataset.sugg); if (sg) { state.nbhPreview = { polygon: sg.polygon, name: sg.name }; syncOverlayLayers(); fitRing(sg.polygon); openNbhNameDialog(null, sg.polygon, sg.name); } return true; }
    case 'nbh-draw': startDraw(null); return true;
    case 'nbh-edit': startDraw(store.neighborhoods.find((x) => x.id === el.dataset.nbh) ?? null); return true;
    case 'nbh-rename': renameNbh(el.dataset.nbh!); return true;
    case 'nbh-status': void setNbhStatus(el.dataset.nbh!); return true;
    case 'draw-save': saveDrawn(); return true;
    case 'draw-undo': drawer.undo(); return true;
    case 'draw-cancel': drawer.clear(); state.drawEdit = null; renderPanel({ animateFrom: true }); return true;
  }
  return false;
}
/** Filter inputs in the near-here section and the offers log. */
function m2Change(t: HTMLInputElement): boolean {
  const nk = t.dataset.near;
  if (nk) {
    const f = { ...state.near };
    if (nk === 'radius') f.radius = Number(t.value);
    else if (nk === 'lead') f.lead = t.value;
    else if (nk === 'tier') f.tier = t.value as NearFilter['tier'];
    else if (nk === 'kinds') { const set = new Set(f.kinds); if (t.checked) set.add(t.value as EvidenceKind); else set.delete(t.value as EvidenceKind); f.kinds = [...set]; }
    state.near = f; rerenderWorkspace(); return true;
  }
  const ok = t.dataset.ofilter as keyof OfferFilter | undefined;
  if (ok) { state.offerFilter = { ...state.offerFilter, [ok]: t.value }; renderPanel({ animateFrom: true }); (panelBody.querySelector(`[data-ofilter="${ok}"]`) as HTMLElement | null)?.focus(); return true; }
  return false;
}

/** Source records, staff corrections and location review for a record's drawer. */
function recordTools(c: Comp) {
  if (!data.live) return '';
  const g = groupOf(c);
  const others = g && g.ids.length > 1 ? `<section class="src-records"><span class="label">Source records for this property (${g.ids.length})</span><ul>${g.ids.map((id) => { const x = compById(id)!; return `<li${id === c.id ? ' aria-current="true"' : ''}><button type="button" class="linkish" data-action="comp" data-comp="${esc(id)}">${esc(x.sourceLabel ?? COMP_SOURCE_LABEL[compSource(x)])}</button> · ${esc(x.status ?? 'status not stated')} · ${opt(compPrice(x), k)}</li>`; }).join('')}</ul>${g.ambiguous ? `<p class="flag">${esc(g.ambiguous)}</p>` : ''}</section>` : '';
  const corr = c.corrections?.length ? `<section class="corrections"><span class="label">Staff corrections · originals kept</span><table><thead><tr><th>Field</th><th>Original</th><th>Corrected</th><th>By</th></tr></thead><tbody>${c.corrections.map((x) => `<tr><td>${esc(x.field)}</td><td>${esc(x.from == null ? '—' : String(x.from))}</td><td>${esc(x.to == null ? '—' : String(x.to))}</td><td>${esc(x.by)}<small>${esc(x.at.slice(0, 10))}</small></td></tr>`).join('')}</tbody></table></section>` : '';
  const loc = store.locations.find((l) => l.id === c.id);
  const pt = (p: { lon: number | null; lat: number | null } | null | undefined) => (p && p.lon != null && p.lat != null ? `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}` : 'no pin');
  const locHtml = loc ? `<section class="loc-status"><span class="label">Location review · ${esc(loc.status)}</span><p>${esc(loc.reason)} <span class="muted">(flagged by ${esc(loc.flaggedBy)})</span></p>
    ${loc.proposed ? `<p>Proposed pin ${pt(loc.proposed)} · original ${pt(loc.original)}</p>` : ''}
    ${loc.status === 'proposed' ? (store.config?.approver ? `<div class="rv-actions"><button type="button" class="btn" data-action="loc-approve" data-comp="${esc(c.id)}">Approve pin move</button><button type="button" class="btn ghost" data-action="loc-reject" data-comp="${esc(c.id)}">Reject</button></div>` : '<p class="muted small">Waiting for an approver. The map keeps the original pin until then.</p>') : ''}
    ${loc.status === 'flagged' ? '<p class="muted small">Flagged for review. Use “Flag location / propose pin” to suggest where it should be.</p>' : ''}
    ${loc.status === 'approved' ? `<p class="muted small">Moved after approval by ${esc(loc.approvedBy ?? '')} on ${esc((loc.approvedAt ?? '').slice(0, 10))}. Original location: ${pt(loc.original)}.</p>` : ''}</section>` : '';
  const off = store.offline ? ' disabled title="Saved work is unavailable in this session"' : '';
  return `${others}${corr}${locHtml}<div class="record-tools"><button type="button" class="btn ghost" data-action="fix-details" data-comp="${esc(c.id)}"${off}>Correct details</button><button type="button" class="btn ghost" data-action="flag-location" data-comp="${esc(c.id)}"${off}>Flag location / propose pin</button></div>`;
}

// ---------------------------------------------------------------- dialogs
function formDialog(opts: { title: string; body: string; submit: string; onSubmit: (f: HTMLFormElement, submitter: string) => Promise<void>; extraSubmit?: { id: string; label: string } }) {
  const host = $('#dialog-host');
  const prev = document.activeElement as HTMLElement | null;
  host.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="fd-title"><form class="modal-card form-card" novalidate><h2 id="fd-title">${esc(opts.title)}</h2>${opts.body}
    <p class="fd-err err" role="alert"></p><div class="modal-actions"><button type="submit" class="btn" value="main">${esc(opts.submit)}</button>${opts.extraSubmit ? `<button type="submit" class="btn ghost" value="${opts.extraSubmit.id}">${esc(opts.extraSubmit.label)}</button>` : ''}<button type="button" class="btn ghost" data-cancel>Cancel</button></div></form></div>`;
  const form = host.querySelector('form') as HTMLFormElement;
  const close = () => { host.innerHTML = ''; prev?.focus?.(); };
  host.querySelector('[data-cancel]')!.addEventListener('click', close);
  host.querySelector('.modal')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); close(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sub = ((e as SubmitEvent).submitter as HTMLButtonElement | null)?.value ?? 'main';
    const btns = form.querySelectorAll<HTMLButtonElement>('[type=submit]'); btns.forEach((b) => { b.disabled = true; });
    try { await opts.onSubmit(form, sub); close(); } catch (err) { (form.querySelector('.fd-err') as HTMLElement).textContent = (err as Error).message; btns.forEach((b) => { b.disabled = false; }); }
  });
  (form.querySelector('input:not([type=hidden]),select,textarea') as HTMLElement | null)?.focus();
}
const fval = (f: HTMLFormElement, n: string) => ((f.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '').trim();

function openRangeDialog(scope: 'zip' | 'neighborhood', key: string, tier: Tier) {
  if (store.offline) { toast(store.offline, true); return; }
  const g = workset.subject ? guidanceFor() : null;
  const existing = store.ranges.find((r) => r.id === `${scope}:${key}:${tier}`);
  const sug = existing ? [existing.low, existing.high] : g?.compOffer ?? (g?.formula.available && (g.formula.high ?? 0) > 0 ? [Math.max(0, g.formula.low ?? 0), g.formula.high!] : [null, null]);
  const ev = [...new Map([...(g?.exits ?? []).map((x) => [x.id, `${x.address} · ${k(x.price)} ${x.basis}`]), ...workset.picks.map((p) => { const c = compById(p.id); return [p.id, c ? `${c.address} · selected comp` : p.id]; })] as [string, string][]).entries()];
  const zoneName = scope === 'zip' ? data.zones[key]?.name ?? `ZIP ${key}` : store.neighborhoods.find((n) => n.id === key)?.name ?? key;
  formDialog({
    title: existing ? 'Revise draft range' : 'Propose a draft range',
    body: `<p class="muted">${esc(zoneName)} · ${TIER_LABEL[tier]} rehab. This saves a <strong>Draft</strong>: it is shown as research, not approved for quoting sellers, until an approver approves it.</p>
      <div class="fd-row"><label>Low offer <input name="low" type="number" min="0" step="500" required value="${sug[0] ?? ''}"></label><label>High offer <input name="high" type="number" min="0" step="500" required value="${sug[1] ?? ''}"></label></div>
      <label>Rationale <textarea name="rationale" rows="3" required placeholder="What evidence supports this range? e.g. three verified buyer exits within 1 mi, last 12 months">${esc(existing?.rationale ?? '')}</textarea></label>
      ${ev.length ? `<fieldset><legend>Evidence</legend>${ev.map(([id, label]) => `<label class="chk"><input type="checkbox" name="ev" value="${esc(id)}" checked>${esc(label)}</label>`).join('')}</fieldset>` : '<p class="notice">No verified exits or selected comps to cite. Select comps first if you have evidence.</p>'}`,
    submit: 'Save draft range',
    onSubmit: async (f) => {
      const low = Number(fval(f, 'low')), high = Number(fval(f, 'high'));
      if (!fval(f, 'low') || !fval(f, 'high') || low > high) throw new Error('Enter a low and a high offer (low ≤ high).');
      if (!fval(f, 'rationale')) throw new Error('Add a rationale: what evidence supports this range?');
      const evidence = [...f.querySelectorAll<HTMLInputElement>('input[name=ev]:checked')].map((x) => x.value);
      await apiPost<RangeRecord>('/api/ranges', { scope, key, tier, low, high, rationale: fval(f, 'rationale'), evidence });
      await reloadAndApply('ranges');
      toast('Draft range saved. An approver can now review it.');
    },
  });
}
function openApproveDialog(id: string) {
  const r = store.ranges.find((x) => x.id === id);
  if (!r) { toast('No draft range to approve yet. Propose one first.', true); return; }
  if (!store.config?.approver) { toast('Only approvers can approve ranges. Ask an approver to review this draft.', true); return; }
  formDialog({
    title: 'Approve range',
    body: `<p><strong>${k(r.low)}–${k(r.high)}</strong> · ${esc(r.key)} · ${esc(r.tier)} rehab</p><p class="muted small">Proposed by ${esc(r.proposedBy)} on ${esc(r.proposedAt.slice(0, 10))}: “${esc(r.rationale)}”${r.evidence.length ? ` · ${r.evidence.length} evidence record${r.evidence.length === 1 ? '' : 's'}` : ''}</p>
      <label>Reviewer rationale <textarea name="rationale" rows="3" required placeholder="Why this range is (or is not) supported"></textarea></label>
      <p class="muted small">Your name, the date and this rationale are recorded in the range history.</p>`,
    submit: 'Approve range', extraSubmit: { id: 'reject', label: 'Reject' },
    onSubmit: async (f, sub) => {
      if (!fval(f, 'rationale')) throw new Error('Add the reviewer rationale.');
      await apiPost(`/api/ranges/${encodeURIComponent(id)}/${sub === 'reject' ? 'reject' : 'approve'}`, { rationale: fval(f, 'rationale') });
      await reloadAndApply('ranges');
      toast(sub === 'reject' ? 'Range rejected.' : 'Range approved. It now shows as Approved with your name, date and rationale.');
    },
  });
}
const OVERRIDE_UI: { key: string; label: string; kind: 'number' | 'text' }[] = [
  { key: 'beds', label: 'Beds', kind: 'number' }, { key: 'baths', label: 'Baths', kind: 'number' }, { key: 'sqft', label: 'Sq ft', kind: 'number' }, { key: 'yearBuilt', label: 'Year built', kind: 'number' },
  { key: 'propertyType', label: 'Property type', kind: 'text' }, { key: 'conditionNotes', label: 'Condition notes', kind: 'text' }, { key: 'zip', label: 'ZIP', kind: 'text' },
];
function openOverrideDialog(id: string) {
  const c = compById(id); if (!c) return;
  const cur = c as unknown as Record<string, unknown>;
  formDialog({
    title: 'Correct details',
    body: `<p class="muted">${esc(c.address)} · ${esc(c.sourceLabel ?? '')}. Corrections are layered over the imported record; the original values are kept and shown. Saved reports keep the values they were saved with.</p>
      <div class="fd-grid">${OVERRIDE_UI.map((f) => `<label>${f.label}<input name="${f.key}" type="${f.kind}" value="${esc(cur[f.key] == null ? '' : String(cur[f.key]))}"></label>`).join('')}</div>
      <label>Source of the correction <input name="note" required placeholder="e.g. county assessor record, site visit 12/10"></label>`,
    submit: 'Save correction',
    onSubmit: async (f) => {
      if (!fval(f, 'note')) throw new Error('Say where the corrected values come from.');
      const fields: Record<string, string | number | null> = {};
      for (const x of OVERRIDE_UI) { const v = fval(f, x.key); const old = cur[x.key] == null ? '' : String(cur[x.key]); if (v !== old) fields[x.key] = v === '' ? '' : x.kind === 'number' ? Number(v) : v; }
      if (!Object.keys(fields).length) throw new Error('Nothing changed.');
      await apiPost(`/api/overrides/${encodeURIComponent(id)}`, { fields, note: fval(f, 'note') });
      await reloadAndApply('overrides');
      toast('Correction saved. The original values are kept in the record history.');
    },
  });
}
function openLocationDialog(id: string) {
  const c = compById(id); if (!c) return;
  formDialog({
    title: 'Flag location',
    body: `<p class="muted">${esc(c.address)}. ${c.lon == null ? 'This record has no pin.' : 'The current pin stays until an approver approves a correction.'}</p>
      <label>What is wrong? <textarea name="reason" rows="2" required placeholder="e.g. pin is on the wrong block; house is at the corner of Maria and Hemlock"></textarea></label>
      <fieldset><legend>Next step</legend><label class="chk"><input type="radio" name="next" value="pick" checked>Propose a corrected pin: click the map after saving</label><label class="chk"><input type="radio" name="next" value="flag">Flag only (someone else will place it)</label></fieldset>`,
    submit: 'Continue',
    onSubmit: async (f) => {
      const reason = fval(f, 'reason'); if (!reason) throw new Error('Say what is wrong with the location.');
      if ((f.querySelector('input[name=next]:checked') as HTMLInputElement).value === 'pick') { state.pinMode = { kind: 'comp', id, reason }; map.getCanvas().style.cursor = 'crosshair'; renderPanel({ animateFrom: true }); return; }
      await apiPost('/api/locations', { compId: id, reason, original: { lon: c.lon, lat: c.lat } });
      await reloadAndApply('locations');
      toast('Location flagged for review.');
    },
  });
}

// ---------------------------------------------------------------- reports
function rctx(style?: StyleSpecification): ReportsCtx {
  return {
    config: () => store.config, offline: () => store.offline, style: () => style ?? baseStyle,
    onSaved: () => { void loadPastCount(); void reloadAndApply('offers'); },
    useAsStart: (snap, reportId) => {
      const ok = snap.rows.filter((r) => compById(r.comp.id));
      workset.load(snap.subject, ok.map((r) => ({ id: r.comp.id, note: r.note })), reportId);
      if (snap.subject) { if (snap.subject.tier) { state.tier = snap.subject.tier; syncTierControls(); } placeSubjectMarker(snap.subject); }
      if (state.mode !== 'offers') setMode('offers', false);
      state.comp = null; if (state.zone) selectZone(null); state.subjectOpen = true;
      renderPanel(); updateComps(); renderLegend(); fitComps(); void loadPastCount();
      toast(`Working from the saved report. Saving creates a new linked version; the saved one stays unchanged.${ok.length < snap.rows.length ? ` ${snap.rows.length - ok.length} comp(s) no longer on file were left out.` : ''}`);
    },
  };
}
function confirmGaps(gaps: { text: string; fix: string }[]): Promise<boolean> {
  return new Promise((resolve) => {
    const host = $('#dialog-host');
    host.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="gap-title"><div class="modal-card">
      <h2 id="gap-title">Check before printing: ${gaps.length} evidence gap${gaps.length === 1 ? '' : 's'}</h2>
      <ul class="gap-list">${gaps.map((g) => `<li><strong>${esc(g.text)}</strong><span class="muted">${esc(g.fix)}</span></li>`).join('')}</ul>
      <p class="muted small">You can still preview, print or save. The report lists these gaps so readers see them.</p>
      <div class="modal-actions"><button type="button" class="btn" data-g="go">Preview with gaps disclosed</button><button type="button" class="btn ghost" data-g="back">Back to comps</button></div></div></div>`;
    const done = (v: boolean) => { host.innerHTML = ''; resolve(v); };
    host.querySelector('.modal')!.addEventListener('click', (e) => { const g = (e.target as HTMLElement).closest<HTMLElement>('[data-g]')?.dataset.g; if (g) done(g === 'go'); });
    host.querySelector('.modal')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') done(false); });
    (host.querySelector('[data-g="go"]') as HTMLElement).focus();
  });
}
/** Snapshot the subject and exactly the selected comps, run the gap check, then open the preview. */
async function openCompReport() {
  const s = workset.subject;
  const rows: ReportRow[] = workset.picks.map((p, i) => {
    const c = compById(p.id)!;
    return { n: i + 1, comp: c, note: p.note, distanceMi: s && c && c.lon != null ? miles([s.lon, s.lat], [c.lon, c.lat!]) : null };
  }).filter((r) => r.comp);
  if (!rows.length) { toast('Select at least one comp first.', true); return; }
  const zone = s?.zoneZip ? data.zones[s.zoneZip] : null;
  const gaps = gapCheck(rows, s);
  const g = s ? guidanceFor() : null;
  const snap: ReportSnapshot = snapshotReport({
    createdAt: new Date().toISOString(), preparedBy: who?.email ?? null, live: data.live, dataAsOf: data.dataAsOf ?? null,
    subject: s, zone: zone ? { name: zone.name, zip: zone.zip, band: `${zoneRangeText(zone, state.tier)} (${TIER_LABEL[state.tier]} rehab)`, status: zone.approved ? bandLabel(zone) : 'Review needed' } : null, rows,
    gaps, parentId: workset.parentReportId,
    guidance: g ? {
      scope: g.scopeLabel, tier: TIER_LABEL[g.tier], status: g.status === 'approved' ? 'Approved' : g.status === 'draft' ? 'Draft' : 'Review needed',
      formula: g.formula.available ? ((g.formula.high ?? 0) <= 0 ? 'No formula spread' : `${k(g.formula.low!)}–${k(g.formula.high!)}`) : 'Not available (no approved ARV range)',
      compBased: g.compOffer ? `${k(g.compOffer[0])}–${k(g.compOffer[1])} from ${g.exits.length} verified exit${g.exits.length === 1 ? '' : 's'}` : 'No verified exits in the selection',
      approved: g.range?.status === 'approved' ? `${k(g.range.low)}–${k(g.range.high)} approved by ${g.range.approvedBy} on ${(g.range.approvedAt ?? '').slice(0, 10)}` : null,
      review: g.review.filter((r) => r.tone !== 'info').map((r) => r.title),
    } : null,
  });
  if (gaps.length && !(await confirmGaps(gaps))) return;
  const light = await (lightP ??= lightStyle()).catch(() => baseStyle);
  await previewReport(rctx(light), snap, () => ($('#tray .tray-toggle') as HTMLElement | null)?.focus());
}

// ---------------------------------------------------------------- dark / light map
function addHatch() {
  if (map.hasImage('hatch')) return;
  const L = state.theme === 'light';
  const c = document.createElement('canvas'); c.width = c.height = 12; const g = c.getContext('2d')!;
  g.strokeStyle = L ? 'rgba(90,96,108,0.45)' : 'rgba(160,166,178,0.35)'; g.lineWidth = 1.2; g.beginPath(); g.moveTo(0, 12); g.lineTo(12, 0); g.moveTo(-3, 3); g.lineTo(3, -3); g.moveTo(9, 15); g.lineTo(15, 9); g.stroke();
  map.addImage('hatch', { width: 12, height: 12, data: new Uint8Array(g.getImageData(0, 0, 12, 12).data.buffer) });
}
/** Switch basemaps without losing the view, filters, subject, selections or the open panel. */
async function toggleStyle() {
  const btn = $('#style-toggle') as HTMLButtonElement;
  const next = state.theme === 'dark' ? 'light' : 'dark';
  btn.disabled = true;
  let target: StyleSpecification; let current: StyleSpecification;
  try { const light = await (lightP ??= lightStyle()); target = next === 'light' ? light : baseStyle; current = state.theme === 'light' ? light : baseStyle; }
  catch { lightP = null; toast('The light map could not be loaded. Staying on the dark map.', true); btn.disabled = false; return; }
  const baseSources = new Set(Object.keys(current.sources));
  const under = new Set(['zones-fill', 'zones-hatch', 'zones-line', 'zones-line-review']);
  state.theme = next;
  map.once('style.load', () => { addHatch(); restoreFeatureStates(); applyThemePaint(); btn.disabled = false; });
  map.setStyle(JSON.parse(JSON.stringify(target)), { diff: false, transformStyle: (prev, nx) => {
    const custom = Object.fromEntries(Object.entries(prev!.sources).filter(([id]) => !baseSources.has(id)));
    const mine = prev!.layers.filter((l) => 'source' in l && typeof l.source === 'string' && l.source in custom);
    const layers = [...nx.layers]; const firstSym = layers.findIndex((l) => l.type === 'symbol');
    layers.splice(firstSym < 0 ? layers.length : firstSym, 0, ...mine.filter((l) => under.has(l.id)));
    return { ...nx, sources: { ...nx.sources, ...custom }, layers: [...layers, ...mine.filter((l) => !under.has(l.id))] };
  } });
  btn.setAttribute('aria-pressed', String(next === 'light')); btn.textContent = next === 'light' ? 'Dark map' : 'Light map';
  document.body.classList.toggle('theme-light', next === 'light');
  try { localStorage.setItem('rgmaps.theme', next); } catch { /* ignore */ }
}
function restoreFeatureStates() {
  for (const z of Object.keys(data.zones)) map.setFeatureState({ source: 'zones', id: +z }, { dim: !!state.zone && z !== state.zone, selected: z === state.zone });
}
function applyThemePaint() {
  const L = state.theme === 'light';
  const set = (id: string, key: string, v: unknown) => { if (map.getLayer(id)) map.setPaintProperty(id, key, v); };
  set('zones-label', 'text-color', ['case', ['get', 'approved'], L ? '#173a7a' : '#e8eefc', L ? '#4a4f59' : '#9aa0aa']);
  set('zones-label', 'text-halo-color', L ? '#ffffff' : '#121418');
  set('zones-line-review', 'line-color', L ? '#5d636e' : '#8a909b');
  set('comps-label', 'text-color', L ? '#1d2a44' : '#dbe6ff'); set('comps-label', 'text-halo-color', L ? '#ffffff' : '#121418');
  set('comps-cand', 'circle-stroke-color', L ? '#1d2a44' : '#dbe6ff');
  for (const l of map.getStyle().layers) if (l.type === 'symbol' && /-labels$/.test(l.id) && !l.id.startsWith('zones')) { set(l.id, 'text-color', L ? '#1d2230' : '#f1f3f6'); set(l.id, 'text-halo-color', L ? '#ffffff' : '#15171a'); }
  updateComps(); highlightComp(state.comp);
}
