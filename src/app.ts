import maplibregl, { type Map as MLMap, type GeoJSONSource, type MapLayerMouseEvent, type ExpressionSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import './workset.css';
import './workspace.css';
import './history.css';
import './stage.css';
import {
  loadData, loadLiveData, STATUS, STATUS_ORDER, TIERS, TIER_LABEL, SOURCE_LABEL, k, range, money, esc, shortDate, miles, zoneRangeText, bandText, bandLabel, dealPrice, opt,
  COMP_SOURCES, COMP_COLOR, COMP_SOURCE_LABEL, compSource, DEAL_VIEWS, noPhotoHtml,
  type Dataset, type Deal, type Comp, type Zone, type Tier, type DealStatus, type DriveLink, type SourceId,
} from './data';
import { charcoalStyle, lightStyle, FONT_BOLD, FONT_REGULAR } from './basemap';
import { createDealLayer, type DealLayer } from './deal-layer';
import { dealPhotos, PHOTO_CAPTIONS } from './photos';
import { fly, fit, ease, reducedMotion } from './motion';
import { ICON } from './icons';
import { createSheet } from './sheet';
import { createCompSet, type CompSet, type Subject } from './compset';
import type { SubjectCandidate } from './subject';
import { snapshotReport, type ReportRow, type ReportSnapshot } from './report';
import type { StyleSpecification, FilterSpecification } from 'maplibre-gl';
import { loadStore, reloadCol, apiGet, apiPost, COLS, type StoreState, type RangeRecord, type ReportSummary, type PropertyRecord } from './api';
import { applyOverlay, groupProperties, addressKey, type PropertyGroup } from './overlay';
import { computeGuidance, gapCheck, exitPrice, type Guidance } from './guidance';
import { DEFAULT_REQ, matches, widen, type Requirements, type PriceType, type Condition } from './requirements';
import { compsSection, guidanceSection, zoneStatusText, SUBJECT_FIELDS, propertyFormBody, PROPERTY_FORM_KEYS, NUMERIC_KEYS, type WorkspaceCtx } from './workspace';
import { initPropertyWs, overviewHtml, estimateHtml, zoneViewHtml, profileHtml, wizardAction, wizardChange, overviewAction, wsHead, zoneLine, loadBuyers, resetWizard, type WsView, type TierRow } from './property-ws';
import { initSelect, selectClick, selectionActive, selectedItems, selectionSidebarHtml, openReview, locateKey, removeKey, clearSelection, refreshSelectBar, type SelItem, type Area } from './select';
import { loadBuyBox, addBuyBoxLayer, setBuyBoxLayer, resolveAt, buyBoxSection, legendHtml as buyBoxLegend, rulesListHtml, ruleDetailHtml, ruleAction, MARKET_ID, type AreaRef } from './buybox';
import { enterFromUrl, confirmHtml, confirmCandidate, clearOpp, oppBar, attachmentsHtml, openAttach, retrySync, refreshOpp, currentOpp } from './acq';
import { openSavedReport } from './reports-ui';
import { openOfferProof } from './offer-proof-ui';
import { openSellerDealMap, loadCardIndex, cardFor, refreshSellerDealMap, STATUS as SDM_STATUS, type SdmStart } from './proof-ui';
import { openClosingForm } from './closing-form';
import { daysToClose, kpiExclusion } from '../server/closings.mjs';
import { quickViewHtml, wireQuickView, listingPhotos, type QuickPhoto } from './quickview';
import { loadView, saveView, DEFAULT_VIEW, propPasses, listIndex, compInLists, offersShown, addMapListLayer, setMapListLayer, layersHtml, listLegendHtml, viewChanged, toggleLayerFilters, setLayerOpen, toggleMoreFilters, toggleExtras, collapseLayers, listColors, MAX_MAP_LISTS, TYPE_TEXT, type LayerId, type MapView, type ListIndex, type PropType } from './mapview';
import { photosFor as storedPhotos, openListDock, dockTabOpen, closeDock } from './stage';
import { initStage, listAction, listChange, listsHtml, listDetailHtml, listsFor, milestones, openDraftOffer, openSaveToList, saveChipsHtml, saveGroupToList, useAsCompsDialog, draftOffersDialog, listNavHtml, propertyForTarget, type SaveTarget, isCompared, toggleCompare, openDock, refreshDock, dockHeight, closingBadge, conflictsHtml, dealActionsHtml, openConfirmClosing, photosSection, photoChange, makeCover, attachAddressSuggest, LEAD_UNKNOWN } from './stage';
import { previewReport, openPastReports, type ReportsCtx } from './reports-ui';
import { createUnifiedSearch, type Hit } from './unified-search';
import { rgNearSection, replayHtml, dealFormBody, dealFormValues, downloadCsv, dealCsvRows, leadOf, isRgDeal, DEFAULT_NEAR, OFFER_STATUS_LABEL, type NearFilter, type EvidenceKind } from './history';
import { offersLogHtml, offerCsvRows, filterOffers, offerDetailBody, newOfferBody, estimateBody, addOffersLayer, setOffersLayer, offerScope, offerSel, OFFER_COLOR, OFFER_STATUSES as LOG_STATUSES, EMPTY_OFFER_FILTER, type OfferFilter } from './offers-log';
import { offerCounts } from './offer-rules';
import { addNeighborhoodLayers, setNeighborhoodLayer, createDrawer, drawBanner, nbhListHtml, nbhDetailHtml, nbhStats, suggestClusters, neighborhoodAt, inRing, addOriginalZoneLayers, setOriginalZoneLayer, originalZoneAt, originalCapText, boundaryReview, OZ_MINZOOM, type Drawer, type Ring } from './neighborhoods';
import { trendHtml } from './trends';
import { geocodeLookup } from './subject';
import type { DealRecord, OfferRecord, NeighborhoodRecord } from './api';
import { createGrid, type Grid } from './grid';
import { dealColumns, dealRows, offerColumns, offerRows, offerRowValues, DEAL_DEFAULTS, OFFER_DEFAULTS, RESTRICTED, UNMAPPED, type DealRow, type OfferRow, type Ctx as GridCtx } from './grid-columns';
import { applyFilters, activeDefs, chipText, countOptions, isActive, permitted, valueOf, NONE, type FDef, type FState, type FVal, type MultiVal, type RangeVal } from './grid-filters';
import { offerInLists } from './mapview';
import { openBackup } from './backup-ui';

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
  /** Deal Map ZIP filter (empty = every ZIP). Pins, the deal list and the Spreadsheet all use it. */
  dealZips: [] as string[],
  /** Offer Map side views: the offers log, the neighborhood list, or one neighborhood. */
  mapView: loadView() as MapView,
  panel: null as null | 'mapview' | 'offers' | 'nbh' | `nbh:${string}` | 'lists' | `list:${string}` | 'buybox' | `buybox:${string}` | 'opp-confirm',
  /** Optional Buy Box map layer (off by default). */
  buyBoxLayer: false,
  /** Neighborhood boundaries on the Offer Map (off by default; shown from street zoom when on). */
  nbhLayer: false,
  refsOpen: false,
  /** Restored original Offer Zones (the smaller areas from the original offer map), shown from zoom 11. */
  ozLayer: true,
  /** Which collapsible workspace sections are open (Offer Zone, RG Deals Nearby). */
  wsOpen: { guidance: false, rgNear: false, buyBox: false },
  offerFilter: (() => { try { return { ...EMPTY_OFFER_FILTER, ...JSON.parse(sessionStorage.getItem('rgmaps.offerFilter') ?? '{}') }; } catch { return { ...EMPTY_OFFER_FILTER }; } })() as OfferFilter,
  offersLayer: false,
  nbhPreview: null as null | { polygon: Ring; name: string },
  /** Neighborhood being re-drawn (null while drawing a new one). */
  drawEdit: null as string | null,
  /** Property workspace: the one task view open (the compact overview by default). */
  wsView: 'overview' as WsView,
  /** Opening the estimate at a given step (e.g. Edit condition → step 2). */
  wsStep: 0,
  /** Rehab level previewed in View Offer Zone; never changes the property's saved assessment. */
  zonePreview: null as Tier | null,
  /** Map or Spreadsheet View (one choice for both maps; Map unless the person chose Spreadsheet before). */
  display: 'map' as 'map' | 'grid',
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
// &display=spreadsheet                            Spreadsheet View of the same map (filters and selection kept)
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
  panel: params.get('panel') === 'offers-log' ? 'offers' as const : params.get('panel') === 'neighborhoods' ? 'nbh' as const : params.get('panel') === 'lists' ? 'lists' as const : params.get('panel') === 'buybox' ? 'buybox' as const : null,
  offersLayer: (params.get('layers') ?? '').split(',').includes('offers-made'),
  buyBoxLayer: (params.get('layers') ?? '').split(',').includes('buybox'),
  nbhLayer: (params.get('layers') ?? '').split(',').includes('neighborhoods'),
  /** display=spreadsheet|map wins; a link to one record opens the map; otherwise the person's last choice (Map by default). */
  display: (params.get('display') === 'spreadsheet' ? 'grid' : params.get('display') === 'map' || params.get('deal') || params.get('comp') || params.get('zip') ? 'map'
    : (() => { try { return localStorage.getItem('rgmaps.display') === 'spreadsheet' ? 'grid' : 'map'; } catch { return 'map'; } })()) as 'map' | 'grid',
};
/** Spreadsheet filters kept here (the map's own filters live in state and mapView). Shared by the map pins and the
 *  spreadsheet; remembered in this browser (rgmaps.filters) and saved with named views. */
const ADV_KEY = 'rgmaps.filters';
let adv: { deals: FState; offers: FState } = (() => { try { const x = JSON.parse(localStorage.getItem(ADV_KEY) ?? '{}'); return { deals: x.deals && typeof x.deals === 'object' ? x.deals : {}, offers: x.offers && typeof x.offers === 'object' ? x.offers : {} }; } catch { return { deals: {}, offers: {} }; } })();
/** Offer Map records that pass the Spreadsheet filters (null when none are set): the map draws only these. */
let offerPass: { comps: Set<string>; offers: Set<string> } | null = null;
let urlReady = false;
function syncUrl() {
  if (!urlReady) return;
  const q = new URLSearchParams();
  q.set('view', state.mode);
  if (state.mode === 'deals') {
    if (state.statuses.size < STATUS_ORDER.length) { const v = currentDealView(); q.set('status', v && v !== 'all' ? v : STATUS_ORDER.filter((s) => state.statuses.has(s)).join(',')); }
    if (state.leads) q.set('lead', [...state.leads].join(','));
    if (state.dealZips.length) q.set('zip', state.dealZips.join(','));
    if (state.deal) q.set('deal', state.deal);
  } else {
    q.set('tier', state.tier);
    if (state.zone) q.set('zip', state.zone);
    if (data?.live && state.compSources.size < COMP_SOURCES.length) q.set('sources', COMP_SOURCES.filter((x) => state.compSources.has(x)).join(','));
    if (data?.live && state.comp) q.set('comp', state.comp);
    if (state.panel === 'offers') q.set('panel', 'offers-log'); else if (state.panel?.startsWith('list')) q.set('panel', 'lists'); else if (state.panel?.startsWith('nbh')) q.set('panel', 'neighborhoods');
    const layers = [state.offersLayer && 'offers-made', state.buyBoxLayer && 'buybox', state.nbhLayer && 'neighborhoods'].filter(Boolean); if (layers.length) q.set('layers', layers.join(','));
    if (state.panel === 'buybox' || state.panel?.startsWith('buybox:')) q.set('panel', 'buybox');
  }
  if (state.display === 'grid') q.set('display', 'spreadsheet');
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
  if (!store.offline) await loadBuyBox();
  refreshOverlay();
  // Seller Deal Map status per confirmed deal (for the deal drawer's shortcut); the deal list does not wait for it.
  if (!store.offline && data.live) void loadCardIndex().then(() => { if (map && state.mode === 'deals' && state.deal) renderPanel({ animateFrom: true }); }, () => {});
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
  addOriginalZoneLayers(map);
  addOffersLayer(map);
  addMapListLayer(map);
  addBuyBoxLayer(map);
  drawer = createDrawer(map, () => { if (drawer.active) renderPanel({ animateFrom: true }); });
  dealLayer = createDealLayer(map, data.deals, {
    suppress: () => selectionActive(),
    onSelect: (deal) => selectDeal(deal.id),
    onHover: (deal) => markList('deal', deal?.id ?? null),
  });
  map.on('moveend', () => { if (state.mode === 'deals' && !state.deal && !state.search && !state.panel) renderPanel(); });
  addListFocusLayer();
  initSelect({
    map, mode: () => state.mode, eligible: selectableItems,
    pinLayers: () => (state.mode === 'deals' ? ['deals-pins'] : ['comps-picked', 'comps-dots']),
    clusterSource: () => (state.mode === 'deals' ? { source: 'deals', layer: 'deals-clusters' } : null),
    areasAt, toast, viewBounds: uncoveredBounds,
    subject: () => (workset.subject ? workset.subject.label.split(',')[0] : null), offline: () => store.offline,
    locate: (lon, lat) => fly(map, { center: [lon, lat], zoom: Math.max(map.getZoom(), 15) }),
    run: (a) => {
      const items = selectedItems();
      if (a === 'save') void saveGroupToList(items, 'existing');
      else if (a === 'assign') void saveGroupToList(items, 'existing', undefined, { assign: true });
      else if (a === 'export') exportSelection();
      else if (a === 'comps') useAsCompsDialog(items);
      else if (a === 'drafts') draftOffersDialog(items);
      else if (a === 'fit' && items.length) { if (items.length === 1) fly(map, { center: [items[0].lon, items[0].lat], zoom: 15 }); else { const b = new maplibregl.LngLatBounds([items[0].lon, items[0].lat], [items[0].lon, items[0].lat]); for (const x of items) b.extend([x.lon, x.lat]); fit(map, b, { padding: FIT, maxZoom: 15.5 }); } }
    },
    // Rows appear as staff add them; leaving selection mode puts the previous panel back as it was.
    onChange: (modeChanged) => { if (modeChanged && selectionActive()) sheet.set('peek'); renderPanel(modeChanged ? {} : { animateFrom: true }); },
  });

  initGrids();
  wireDisplayToggle();
  wireTopbar();
  wirePanel();
  wireKeys();
  wireTray();
  workset.onChange(onWorksetChange);
  initStage({
    store, data: () => data, toast, formDialog, fval, reload: async (...cols) => { await reloadAndApply(...(cols as Parameters<typeof reloadAndApply>)); },
    subject: () => workset.subject, picks: () => workset.picks, ensureProperty, openProperty, openSide: (p) => openSide(p as typeof state.panel),
    rerender: () => { if (workspaceActive()) rerenderWorkspace(); else renderPanel({ animateFrom: true }); refreshDock(); }, fitPoints, compById,
    togglePick: (id) => workset.toggle(id), isPicked: (id) => workset.has(id), roles: () => store.config?.roles ?? null,
    mapFocus: (pts, meta) => (pts ? setFocus(pts, { kind: 'list', label: meta?.label ?? 'Saved list', scope: meta?.scope ?? '', missing: meta?.missing ?? [], onExit: meta?.onExit }) : clearFocus('list')), addComp: (id) => workset.add(id), groupIds: (id) => groupById.get(id)?.ids ?? [id],
    openDraftFor: (p) => { openProperty(p); queueMicrotask(() => openDraftOffer()); },
    listOnMap, toggleListOnMap,
    action: (el) => { if (listAction(el)) return; if (!workspaceAction(el) && !m2Action(el)) { if (el.dataset.action === 'comp') { if (state.mode !== 'offers') setMode('offers', false); selectComp(el.dataset.comp!, { fly: true }); } } },
    onLayout: () => syncPadding(),
    live: () => data.live, offersLayerOn: () => state.offersLayer,
    offersLog: () => offersLogHtml(store.offers, state.offerFilter, { offline: store.offline, sheet: sheetNote(), unavailable: store.unavailable?.offers ?? null, mapped: focus?.kind === 'offers' }),
    offerInput, offersMade: () => offerCounts(store.offers).made,
    toggleOffersLayer: () => { if (state.mode !== 'offers') setMode('offers', false); state.offersLayer = !state.offersLayer; syncOverlayLayers(); syncUrl(); renderLegend(); },
  });
  initPropertyWs({
    store, subject: () => workset.subject, property: () => subjectProperty(), ensureProperty: () => ensureProperty(), view: () => state.wsView,
    setView: (v, o) => setWsView(v, o?.step), rerender: () => rerenderWorkspace(), expandSheet: () => { if (isMobile()) sheet.set('full'); }, toast, reload: async (...cols) => { await reloadAndApply(...(cols as Parameters<typeof reloadAndApply>)); },
    applyAssessment, zoneInputs,
  });
  // The offers log opens in its own bottom panel; ?panel=offers-log deep links there.
  if (state.panel === 'offers') { state.panel = null; queueMicrotask(() => openOffersLog()); }
  workset.onChange(syncWork);
  if (workset.subject) { placeSubjectMarker(workset.subject); state.subjectOpen = initial.mode === 'offers' && !initial.zip && !initial.comp; void loadPastCount(); }
  // Deep-link state, applied before the first render.
  if (initial.tier) state.tier = initial.tier; else if (workset.subject?.tier) state.tier = workset.subject.tier;
  syncTierControls(); (map.getSource('zone-labels') as GeoJSONSource).setData(zoneLabelData());
  if (initial.leads.length) state.leads = new Set(initial.leads);
  if (initial.mode === 'deals' && initial.zip) state.dealZips = initial.zip.split(',').map((z) => z.trim()).filter((z) => data.deals.some((d) => d.zip === z));
  if (initial.statuses.length) state.statuses = new Set(initial.statuses);
  dealLayer.setDeals(visibleDeals());
  state.panel = initial.panel; state.offersLayer = initial.offersLayer; state.buyBoxLayer = initial.buyBoxLayer; state.nbhLayer = initial.nbhLayer;
  if (state.panel) state.subjectOpen = false;
  setMode(initial.mode, false);
  if (initial.compSources.length) state.compSources = new Set(initial.compSources);
  if (initial.mode === 'offers' && initial.zip && data.zones[initial.zip]) selectZone(initial.zip);
  if (initial.mode === 'offers' && data.live && initial.comp && data.comps.some((c) => c.id === initial.comp)) selectComp(initial.comp, { fly: true });
  if (initial.mode === 'offers') { updateComps(); renderLegend(); }
  if (initial.mode === 'deals' && initial.deal && data.deals.some((x) => x.id === initial.deal)) selectDeal(initial.deal, { fly: true });
  // "Open in RG Maps" from an Acquisitions opportunity (reads the URL before it is rewritten).
  const reportParam = new URLSearchParams(location.search).get('report');
  void enterFromUrl(acqHooks()).then((ok) => { if (ok && reportParam) void openSavedReport(rctx(), reportParam); });
  urlReady = true;
  if (initial.display === 'grid') setDisplay('grid', { remember: false }); else syncGridChrome();
  syncUrl();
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
  $('#account').innerHTML = who ? `<span class="who" title="Signed in via ${esc(who.via)}">${esc(who.email)}${store?.config?.roles?.admin ? ' <span class="role-chip" title="Can change deal information, confirm closings and export internal reports">Admin</span>' : ''}${store?.config?.roles?.dispoManager ? ' <span class="role-chip" title="Can change deal information and confirm closings">Dispositions manager</span>' : ''}${store?.config?.approver ? ' <span class="role-chip" title="Can approve offer ranges and pin corrections">Approver</span>' : ''}</span>${store?.config?.roles?.admin ? '<button type="button" class="backup-open" data-open-backup title="Google Sheets backup: status, Retry and Backup Now (admins)">Backup</button>' : ''}<form method="post" action="/logout"><button type="submit">Sign out</button></form>` : '';
  $('#account').querySelector('[data-open-backup]')?.addEventListener('click', () => void openBackup());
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
  return { top: 0, left: 0, bottom: dockHeight(), right: (panel?.offsetWidth ?? 400) + 12 };
}
function syncPadding() { if (map) map.setPadding(panelInset()); }
/** Map bounds of the part of the viewport not covered by the panel. */
function uncoveredBounds() {
  const c = map.getContainer(); const p = panelInset();
  return new maplibregl.LngLatBounds(map.unproject([p.left, c.clientHeight - p.bottom]), map.unproject([c.clientWidth - p.right, p.top]));
}

// ---------------------------------------------------------------- zones
/** Zone colours per basemap. One hue (blue = has an offer band); the borders, not extra hues, separate zones. */
function zonePaint(light: boolean) {
  return light
    ? { fill: '#2f6fe0', fillOpacity: 0.16, fillHover: 0.24, fillSel: 0.28, line: '#1f5fd6', casing: '#ffffff', review: '#5d636e' }
    : { fill: '#4c8dff', fillOpacity: 0.2, fillHover: 0.27, fillSel: 0.31, line: '#7fb0ff', casing: '#121418', review: '#9aa0aa' };
}
/** Zone tint, stronger at street zoom so a property's zone still reads once the map zooms in on it. */
function zoneFillOpacity(zp: ReturnType<typeof zonePaint>): ExpressionSpecification {
  const at = (m: number): ExpressionSpecification => ['case', ['boolean', ['feature-state', 'selected'], false], Math.min(0.5, zp.fillSel * m), ['boolean', ['feature-state', 'hover'], false], Math.min(0.45, zp.fillHover * m), ['boolean', ['feature-state', 'dim'], false], 0.04, ['get', 'approved'], zp.fillOpacity * m, 0.03];
  return ['interpolate', ['linear'], ['zoom'], 10, at(1), 13, at(1.3), 15, at(1.5)];
}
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
  const zp = zonePaint(state.theme === 'light');
  // Priced zones: a clear tint and a crisp border; a surface-coloured casing under every border
  // leaves a gap between neighbours so adjacent zones read as separate shapes.
  map.addLayer({ id: 'zones-fill', type: 'fill', source: 'zones', paint: {
    'fill-color': ['case', ['get', 'approved'], zp.fill, '#7d828c'],
    'fill-opacity': zoneFillOpacity(zp),
    'fill-opacity-transition': { duration: 250 },
  } }, before);
  map.addLayer({ id: 'zones-hatch', type: 'fill', source: 'zones', filter: ['!', ['get', 'approved']], paint: { 'fill-pattern': 'hatch', 'fill-opacity': ['case', anySel, 0.25, 0.5] } }, before);
  map.addLayer({ id: 'zones-casing', type: 'line', source: 'zones', layout: { 'line-join': 'round' }, paint: { 'line-color': zp.casing, 'line-opacity': ['case', ['get', 'approved'], 0.9, 0.5], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 4.4, 12, 4.8, 14, 5.4] } }, before);
  map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', filter: ['get', 'approved'], layout: { 'line-join': 'round' }, paint: { 'line-color': zp.line, 'line-opacity': 0.95, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.6, 12, 2, 14, 2.6] } }, before);
  map.addLayer({ id: 'zones-line-review', type: 'line', source: 'zones', filter: ['!', ['get', 'approved']], paint: { 'line-color': zp.review, 'line-opacity': 0.75, 'line-width': 1.2, 'line-dasharray': [3, 2] } }, before);
  map.addLayer({ id: 'zones-glow', type: 'line', source: 'zones', layout: { 'line-join': 'round' }, paint: { 'line-color': '#6ea0ff', 'line-width': 9, 'line-blur': 6, 'line-opacity': ['case', sel, 0.55, 0] } });
  map.addLayer({ id: 'zones-active', type: 'line', source: 'zones', layout: { 'line-join': 'round' }, paint: {
    'line-color': ['case', ['get', 'approved'], '#a9c6ff', '#c3c7cf'],
    'line-width': ['case', sel, 2.6, hover, 2, 0], 'line-opacity': ['case', sel, 1, hover, 0.9, 0],
  } });
  map.addLayer({ id: 'zones-label', type: 'symbol', source: 'zone-labels', minzoom: 8.6, layout: {
    // At metro zoom only zones with a range show it; "No zone range yet" appears once zoomed in.
    'text-field': ['step', ['zoom'],
      ['case', ['get', 'approved'], ['format', ['upcase', ['get', 'name']], { 'font-scale': 0.78, 'text-font': ['literal', FONT_BOLD] }, '\n', {}, ['get', 'range'], { 'font-scale': 1.08, 'text-font': ['literal', FONT_BOLD] }], ['format', ['upcase', ['get', 'name']], { 'font-scale': 0.78, 'text-font': ['literal', FONT_BOLD] }]],
      11.5, ['format', ['upcase', ['get', 'name']], { 'font-scale': 0.78, 'text-font': ['literal', FONT_BOLD] }, '\n', {}, ['get', 'range'], { 'font-scale': 1.08, 'text-font': ['literal', FONT_BOLD] }]],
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
    const oz = ozUnder(e.point);
    if (oz) showOzTip(oz, e.point.x, e.point.y); else showZoneTip(zip, e.point.x, e.point.y);
  });
  map.on('mouseleave', 'zones-fill', () => { map.getCanvas().style.cursor = ''; setHoverZone(null); tip.hidden = true; });
  map.on('click', (e) => {
    if (selectClick(e)) return;
    if (state.pinMode) { void onPinClick(e.lngLat.lng, e.lngLat.lat); return; }
    if (drawer.active) { drawer.add(e.lngLat.lng, e.lngLat.lat); return; }
    if (state.mode !== 'offers') return;
    const off = state.offersLayer ? map.queryRenderedFeatures(e.point, { layers: ['offers-made'] })[0] : null;
    if (off) { openOfferDialog(off.properties!.id); return; }
    const comp = map.queryRenderedFeatures(e.point, { layers: ['comps-picked', 'comps-dots'] })[0];
    if (comp) { selectComp(comp.properties!.id, { scroll: true }); showPickPopup(comp.properties!.id); return; }
    const bbN = state.buyBoxLayer ? map.queryRenderedFeatures(e.point, { layers: ['buybox-fill'] }).find((f) => f.properties?.kind === 'nbh') : null;
    if (bbN) { tip.hidden = true; openSide(`nbh:${bbN.properties!.id}`); return; }
    const oz = ozUnder(e.point);
    if (oz) { tip.hidden = true; openSide(`nbh:${oz}`); return; }
    const z = map.queryRenderedFeatures(e.point, { layers: ['zones-fill'] })[0];
    if (z) { tip.hidden = true; selectZone(z.properties!.zip); }
  });
}
/** Restored original zone under a map point (smallest wins), only where those zones are drawn. */
function ozUnder(pt: maplibregl.PointLike): string | null {
  if (!state.ozLayer || map.getZoom() < OZ_MINZOOM + 0.3 || !map.getLayer('oz-fill')) return null;
  const f = map.queryRenderedFeatures(pt, { layers: ['oz-fill'] }).sort((a, b) => (a.properties!.area as number) - (b.properties!.area as number))[0];
  return f ? String(f.properties!.id) : null;
}
function showOzTip(id: string, x: number, y: number) {
  const n = store.neighborhoods.find((q) => q.id === id); if (!n) return;
  const r = boundaryReview(n);
  tip.innerHTML = `<div class="tip-head"><strong>${esc(n.name)}</strong><span>${n.zip ?? ''}</span></div>
    <div class="tip-meta">Original reference cap: <strong>${esc(originalCapText(n.original))}</strong></div><div class="tip-meta">${r.text}${n.status === 'active' ? '' : ' · parent ZIP zone applies'}</div>`;
  tip.hidden = false;
  const rc = tip.getBoundingClientRect(); const mr = map.getContainer().getBoundingClientRect();
  tip.style.transform = `translate(${Math.min(x + 16, mr.width - rc.width - 8)}px, ${Math.max(8, y - rc.height - 14)}px)`;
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
/** The lists drawn on the map (Customize map), recomputed from the store each time it is needed. */
const mapLists = (): ListIndex => listIndex(state.mapView, store.lists, store.listentries, store.properties);
/** Whether a property dot is drawn: its source is on, and Customize map lets it through. */
function onMap(c: Comp, ix: ListIndex = mapLists()) {
  if (!compVisible(c)) return false;
  if (!data.live) return true;
  const v = state.mapView;
  if (!v.props || !propPasses(c, v)) return false;
  if (offerPass && !offerPass.comps.has(c.id)) return false;
  return !v.only || compInLists(c, ix);
}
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
  refreshOfferPass();
  // Demo: the selected zone's comps. Live: every pinned record of the visible sources, metro-wide.
  const ix = mapLists();
  const shown = state.mode !== 'offers' ? [] : data.live ? data.comps.filter((c) => c.lon != null && onMap(c, ix)) : compsFor(state.zone, state.tier);
  // Picked comps stay on the map whatever the filter or zone.
  const ids = new Set(shown.map((c) => c.id));
  const list = state.mode !== 'offers' ? [] : [...shown, ...data.comps.filter((c) => c.lon != null && workset.has(c.id) && !ids.has(c.id))];
  // Workspace open: candidates (meet the requirements) at full strength, other records dimmed.
  const ws = workspaceActive() && state.wsView === 'comps';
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
  scheduleGrid();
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
/** Financial actuals (assignment fee, JV share, profit): admins, dispositions managers, approvers and finance viewers. Sample data has no restriction. */
const canSeeFinancials = () => !data?.live || !!store?.config?.roles?.financials;
function visibleDeals() {
  const base = data.deals.filter((d) => state.statuses.has(d.status) && (!state.leads || state.leads.has(leadOf(d))) && (!state.dealZips.length || state.dealZips.includes(d.zip)));
  // Spreadsheet filters (property, dates, prices…) apply to the pins too.
  const defs = dealFilterDefs(); if (!activeDefs(defs.filter((x) => !x.ext), adv.deals).length) return base;
  const ok = new Set(applyFilters(defs, adv.deals, dealRows(base, gridCtx())).map((r) => r.d.id));
  return base.filter((d) => ok.has(d.id));
}
/** ZIP filter control for the Deal Map (panel and Spreadsheet): ZIPs that have deals, with counts. */
function dealZipSelect() {
  const counts = new Map<string, number>(); for (const d of data.deals) if (d.zip) counts.set(d.zip, (counts.get(d.zip) ?? 0) + 1);
  const zips = [...counts.keys()].sort();
  const several = state.dealZips.length > 1;
  return `<label class="zip-filter"><span class="chips-label">ZIP</span><select data-deal-zip aria-label="Filter deals by ZIP"><option value="">All ZIPs</option>${several ? `<option value="__several" selected>${state.dealZips.length} ZIPs (Filters)</option>` : ''}${zips.map((z) => `<option value="${z}"${!several && z === state.dealZips[0] ? ' selected' : ''}>${z} (${counts.get(z)})</option>`).join('')}</select></label>`;
}
function setDealZip(zip: string | null) {
  if (zip === '__several') return;
  state.dealZips = zip ? [zip] : [];
  if (state.deal && !visibleDeals().some((d) => d.id === state.deal)) { state.deal = null; dealLayer.setSelected(null); }
  dealLayer.setDeals(visibleDeals()); syncUrl(); renderPanel({ animateFrom: true });
}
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
  // Neighborhoods never hide the Offer Zones: off unless toggled on (then street zoom only), or while working in the Neighborhoods panel.
  const nbhPanel = !!state.panel && String(state.panel).startsWith('nbh');
  setNeighborhoodLayer(map, store.neighborhoods, state.nbhPreview, offers && (state.nbhLayer || nbhPanel || !!state.nbhPreview), !nbhPanel && !state.nbhPreview);
  setOriginalZoneLayer(map, store.neighborhoods, offers && state.ozLayer, state.panel?.startsWith('nbh:') ? state.panel.slice(4) : null, state.theme === 'light');
  const ix = mapLists();
  setOffersLayer(map, data.live ? offersShown(store.offers, state.mapView, ix).filter((o) => !offerPass || offerPass.offers.has(o.id)) : store.offers, offers && state.offersLayer);
  setMapListLayer(map, state.mapView, ix, store.lists, offers && data.live && state.mapView.listsOn, state.theme === 'light');
  syncZoneLayers(); renderFocusBar();
  setBuyBoxLayer(map, data, store.neighborhoods, offers && state.buyBoxLayer);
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
  for (const id of ['comps-halo', 'comps-cand', 'comps-dots', 'comps-label', 'comps-picked', 'comps-picked-num']) map.setLayoutProperty(id, 'visibility', zoneVis);
  syncZoneLayers();
  dealLayer.setVisible(mode === 'deals');
  syncOverlayLayers();
  tip.hidden = true;
  if (mode === 'offers') { if (state.deal) selectDeal(null); }
  else if (state.zone) { selectZone(null); }
  // Switching Deal Map ↔ Offer Map keeps the center and zoom (staff compare the same streets on both maps).
  void animate;
  if (mode !== 'offers' && focus) clearFocus();
  updateComps();
  renderLegend();
  renderPanel();
  refreshSelectBar();
}
function setTier(t: Tier) {
  state.tier = t; if (!data.live) state.comp = null;
  syncUrl();
  syncTierControls();
  (map.getSource('zone-labels') as GeoJSONSource).setData(zoneLabelData());
  if (state.hoverZone && !tip.hidden) { const m = tip.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/); if (m) showZoneTip(state.hoverZone, +m[1] - 16, +m[2] + tip.offsetHeight + 14); }
  updateComps();
  renderPanel({ animateFrom: true });
}
/** Zone browsing only: previews every zone's pricing at a rehab level. The property's own level is set in its workspace. */
function zonePreviewControl() {
  return `<div class="zone-preview"><span class="zp-label" id="zp-label">Preview zone pricing by rehab level</span><div class="tier-control panel-tier" role="radiogroup" aria-labelledby="zp-label">${tierButtons()}</div></div>`;
}
function tierButtons() {
  return TIERS.map((t) => `<button type="button" role="radio" data-tier="${t}" aria-checked="${t === state.tier}">${TIER_LABEL[t]}</button>`).join('');
}
function syncTierControls() {
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-tier]')) b.setAttribute('aria-checked', String(b.dataset.tier === state.tier));
}

// ---------------------------------------------------------------- legend
let keyOpen = (() => { try { return localStorage.getItem('rgmaps.keyOpen') !== '0'; } catch { return true; } })();
const keyHelp = new Set<string>();
function renderLegend() {
  if (state.mode === 'deals') {
    const counts = Object.fromEntries(STATUS_ORDER.map((s) => [s, data.deals.filter((d) => d.status === s).length]));
    const sources = data.live ? `<div class="legend-title sub">Sources</div>${data.sources.map((x) => `<div class="legend-item static source"><span>${esc(x.label)}</span><span class="count" title="${x.mapped} on the map">${x.loaded ? `${x.count}${x.mapped < x.count ? ` · ${x.count - x.mapped} unpinned` : ''}` : 'awaiting export'}</span></div>`).join('')}` : '';
    legend.innerHTML = `<div class="legend-title">Deal status</div>${STATUS_ORDER.map((s) => `<button type="button" class="legend-item" data-status="${s}" aria-pressed="${state.statuses.has(s)}"><span class="dot" style="--c:${STATUS[s].color}"></span>${STATUS[s].label}<span class="count">${counts[s]}</span></button>`).join('')}${sources}${advLegendHtml('deals')}`;
  } else {
    const anyApproved = Object.values(data.zones).some((z) => z.approved && z.bandStatus === 'approved');
    const mvOn = data.live && viewChanged(state.mapView, state.compSources.size === COMP_SOURCES.length);
    const v = state.mapView; const L = state.theme === 'light';
    const oc = offerCounts(store.offers);
    // Map Key: a compact, collapsible key to the symbols drawn right now. Every show/hide and filter control is in Layers.
    const help = (id: string, label: string, note: string) => `<button type="button" class="key-help" data-key-help="${id}" aria-expanded="${keyHelp.has(id)}" aria-label="About ${label}">?</button>${keyHelp.has(id) ? `<div class="key-note" role="note">${note}</div>` : ''}`;
    const sec = (title: string, body: string, meta = '') => body ? `<div class="key-sec"><div class="key-title"><span>${title}</span>${meta ? `<span class="key-meta">${meta}</span>` : ''}</div>${body}</div>` : '';
    const row = (sw: string, label: string, extra = '') => `<div class="legend-item static">${sw}<span class="key-label">${label}</span>${extra}</div>`;
    const zonesKey = v.zones ? sec('Offer Zones', `${v.zoneKinds.length !== 1 || v.zoneKinds[0] === 'range' ? row('<span class="swatch approved"></span>', anyApproved ? 'Zone with a range' : 'Zone · Draft range', help('zones', 'Offer Zones', 'Each ZIP zone has offer ranges by rehab level. Draft ranges are awaiting approval.')) : ''}${v.zoneKinds.length !== 1 || v.zoneKinds[0] === 'none' ? row('<span class="swatch review"></span>', 'No zone range yet') : ''}`) : '';
    const ws = workspaceActive() ? sec('Property workspace', `${row('<span class="dot subj"></span>', 'Property you are working')}${row('<span class="dot cand"></span>', 'Comp matching your filters')}${row('<span class="dot picked">1</span>', 'Comp in the report')}${row('<span class="dot dim"></span>', 'Other records (dimmed)')}`) : '';
    const pins = !data.live ? row('<span class="dot comp"></span>', 'Comp (evidence)')
      : v.props ? sec('Property Pins', COMP_SOURCES.filter((src) => state.compSources.has(src)).map((src) => row(`<span class="dot" style="--c:${COMP_COLOR[src]}"></span>`, COMP_SOURCE_LABEL[src], `<span class="count">${data.comps.filter((c) => compSource(c) === src).length}</span>`)).join('')) : '';
    const shownStatuses = v.offerStatuses.length ? LOG_STATUSES.filter((x) => v.offerStatuses.includes(x)) : LOG_STATUSES.filter((x) => store.offers.some((o) => o.status === x));
    const offersKey = data.live && state.offersLayer ? sec('Offer Activity', shownStatuses.map((x) => row(`<span class="dot" style="--c:${OFFER_COLOR[x]}"></span>`, esc(OFFER_STATUS_LABEL[x] ?? x))).join('') || '<div class="legend-item static muted">No offers logged</div>', `${oc.made} Offer${oc.made === 1 ? '' : 's'} Made · ${oc.total} logged`) : '';
    const listsKey = data.live && v.listsOn && v.lists.length ? sec('Saved Lists', listLegendHtml(v, store.lists, listCount, L)) : '';
    const extras = data.live ? sec('Additional layers', `${state.buyBoxLayer ? buyBoxLegend() : ''}${state.ozLayer ? row('<span class="swatch oz"></span>', 'Original zones', help('oz', 'Original zones', 'Shown when zoomed in. Dashed outline = boundary needs review.')) : ''}${state.nbhLayer ? row('<span class="swatch nbh"></span>', 'Neighborhoods', help('nbh', 'Neighborhoods', 'Shown when zoomed in. Dashed outline = candidate boundary.')) : ''}`) : '';
    const body = `${zonesKey}${ws}${pins}${offersKey}${listsKey}${extras}`;
    const head = `<button type="button" class="key-toggle" data-key-toggle aria-expanded="${keyOpen}" aria-controls="key-body">${ICON.chevron}<span>Map key</span>${mvOn ? '<span class="mv-badge" title="Some layers are hidden or filtered. Open Layers to change them.">Filtered</span>' : ''}</button>`;
    legend.classList.toggle('collapsed', !keyOpen);
    legend.innerHTML = `${head}<div class="key-body" id="key-body"${keyOpen ? '' : ' hidden'}>${body}${data.live ? '<button type="button" class="btn quiet sm legend-layers" data-legend-mapview>Layers</button>' : ''}</div>${advLegendHtml('offers')}`;
  }
}

// ---------------------------------------------------------------- panel
function renderPanel(opts: { animateFrom?: boolean } = {}) {
  const scrollKeep = panelBody.scrollTop;
  let html = '';
  if (selectionActive()) html = selectionSidebarHtml();
  else if (state.search) html = searchView(state.search);
  else if (state.mode === 'deals') html = state.deal ? dealView(data.deals.find((d) => d.id === state.deal)!) : state.subjectOpen && workset.subject ? dealSubjectView() : dealListView();
  else if (data.live && state.comp) html = compView(data.comps.find((c) => c.id === state.comp)!);
  else if (state.panel) html = sidePanelHtml();
  else if (state.subjectOpen && workset.subject) html = workspaceHtml();
  else html = state.zone ? zoneView(data.zones[state.zone]) : zoneListView();
  document.body.classList.toggle('ws-active', workspaceActive() && !state.comp && !state.panel && !selectionActive());
  panelBody.innerHTML = (state.pinMode ? pinBanner() : '') + (drawer?.active ? drawBanner(drawer.points.length, state.drawEdit ? store.neighborhoods.find((n) => n.id === state.drawEdit)?.name ?? null : null) : '') + html;
  sheet.setPeekLabel(panelBody.querySelector('.panel-head h2')?.textContent ?? '');
  if (opts.animateFrom) { panelBody.scrollTop = scrollKeep; animateNumbers(); }
  else panelBody.scrollTop = 0;
  syncGridChrome(); scheduleGrid();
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
    ${data.live ? dealZipSelect() : ''}
    <div class="record-tools"><button type="button" class="btn ghost" data-action="deals-export"${total ? '' : ' disabled'}>${ICON.csv}<span>Export CSV (${total})</span></button>${data.live ? `<button type="button" class="btn ghost" data-action="deal-add"${store.offline ? ' disabled' : ''}>Add a closed RG deal</button>` : ''}</div>
    ${data.live ? (() => { const k2 = closingKpi(); return `<p class="kpi-line"><span class="kpi"><strong>${k2.avg ?? '—'}</strong> avg Days to Close</span> <span class="muted small">over ${k2.n} closing${k2.n === 1 ? '' : 's'} with both dates${k2.excluded.length ? ` · ${k2.excluded.length} legacy record${k2.excluded.length === 1 ? '' : 's'} with incomplete dates left out until corrected` : ''}</span></p>`; })() : ''}
    <div class="chips" role="group" aria-label="Filter by status">${STATUS_ORDER.map((s) => `<button type="button" class="chip" data-status="${s}" aria-pressed="${state.statuses.has(s)}"><span class="dot" style="--c:${STATUS[s].color}"></span>${STATUS[s].label}</button>`).join('')}</div>
    ${list.length ? `<ul class="list">${list.slice(0, 80).map((d) => dealRow(d)).join('')}</ul>` : `<div class="empty"><p>No deals in this view. Zoom out or clear filters.</p></div>`}`;
}
function dealRow(d: Deal, extra = '') {
  const st = STATUS[d.status]; const thumb = dealPhotos(d.photoSeed, 1)[0];
  return `<li><button type="button" class="row" data-action="deal" data-deal="${d.id}">
    <span class="thumb" style="background-image:url('${thumb}')"></span>
    <span class="row-main"><span class="row-title">${esc(d.address)}${d.classification === 'jv' ? ' <span class="badge jv">JV</span>' : ''}${d.notes.length ? ' <span class="flag-dot" title="Has data flags">!</span>' : ''}</span><span class="row-sub"><span class="dot" style="--c:${st.color}"></span>${st.label} · ${esc(d.zone)}${d.source !== 'sample' && d.source !== 'rg' ? ` · ${SOURCE_LABEL[d.source]}` : ''}</span>
    <span class="row-sub">${opt(d.beds)} bd · ${opt(d.baths)} ba · ${opt(d.sqft, (n) => n.toLocaleString())} sqft${extra}</span></span>
    <span class="row-price">${opt(dealPrice(d), k)}</span></button></li>`;
}
/** Days to Close from the two calendar dates (null when a date is missing or out of order). */
const dtcOf = (d: Deal) => daysToClose(d.contractDate, d.closeDate ?? null);
/** Closing KPI: average Days to Close over closed RG deals with both dates; incomplete legacy records are left out. */
function closingKpi() {
  const closed = data.deals.filter((d) => isRgDeal(d) && d.status === 'closed');
  const counted = closed.map((d) => ({ d, n: dtcOf(d) })).filter((x) => x.n != null);
  const excluded = closed.filter((d) => kpiExclusion({ status: d.status, contractDate: d.contractDate, closeDate: d.closeDate ?? null }));
  const avg = counted.length ? Math.round(counted.reduce((a, x) => a + x.n!, 0) / counted.length) : null;
  return { avg, n: counted.length, excluded };
}
const jvBadge = (d: Deal) => (d.classification === 'jv' ? '<span class="badge jv" title="Joint venture closing">JV</span>' : '');
/** The Seller Deal Map action beside a confirmed deal's main actions. */
function sdmActionHtml(d: Deal) {
  if (!data.live || !d.txId || !d.verified || d.status !== 'closed') return '';
  const c = cardFor(d.txId); const pub = !!store.config?.roles?.proofPublisher;
  if (!c) return `<button type="button" class="btn ghost" data-action="deal-sdm" data-deal="${esc(d.id)}" data-mode="continue">Seller Deal Map</button>`;
  const st = SDM_STATUS[c.status] ?? SDM_STATUS['not-started'];
  const chip = `<span class="tag ${st.cls}" title="Seller Deal Map status">Seller Deal Map: ${esc(st.label)}</span>`;
  if (c.status === 'published' || c.status === 'published-edits') return `${chip}<button type="button" class="btn ghost" data-action="deal-sdm" data-deal="${esc(d.id)}" data-mode="view">View Seller Map Public Card</button>`;
  if (!pub) return chip;
  return `${chip}<button type="button" class="btn ghost" data-action="deal-sdm" data-deal="${esc(d.id)}" data-mode="${c.status === 'not-started' ? 'add' : 'continue'}">${c.status === 'not-started' ? 'Add to Seller Deal Map' : 'Continue Seller Card Draft'}</button>`;
}
/** A searched address on the Deal Map: the RG deals there and nearby, without leaving the Deal Map. */
function dealSubjectView() {
  const s = workset.subject!;
  const at = (d: Deal) => miles([s.lon, s.lat], [d.lon, d.lat]);
  const key = s.label.split(',')[0].trim().toLowerCase();
  const here = data.deals.filter((d) => d.address.toLowerCase() === key || at(d) < 0.03);
  const vis = new Set(visibleDeals().map((d) => d.id));
  const near = visibleDeals().filter((d) => !here.includes(d)).map((d) => ({ d, m: at(d) })).sort((a, b) => a.m - b.m).slice(0, 5);
  const filtered = state.statuses.size < STATUS_ORDER.length || !!state.leads;
  return `<div class="panel-head"><button type="button" class="back" data-action="subject-close" aria-label="Back to deals">←</button>
      <div><h2>${esc(s.label.split(',')[0])}</h2><p class="muted">${esc(s.label.split(',').slice(1).join(',').trim())} · searched address${s.zoneName ? ` · ${esc(s.zoneName)}` : ''}</p></div><span class="subject-badge" aria-hidden="true">S</span></div>
    <div class="record-tools deal-actions">${data.live ? '<button type="button" class="btn ghost" data-action="deal-add-here">Add a closed RG deal here</button>' : ''}<button type="button" class="btn ghost" data-action="subject-offer">Open in Offer Map</button></div>
    <h3>RG deals at this address</h3>
    ${here.length ? `<ul class="list">${here.map((d) => dealRow(d, vis.has(d.id) ? '' : ' · hidden by the current filters')).join('')}</ul>` : '<p class="muted small">No RG deal at this address.</p>'}
    <h3>Nearby deals${filtered ? ' <span class="muted small">(current filters)</span>' : ''}</h3>
    ${near.length ? `<ul class="list">${near.map(({ d, m: mi }) => dealRow(d, ` · ${mi.toFixed(1)} mi`)).join('')}</ul>` : '<p class="muted small">No deals nearby with the current filters.</p>'}`;
}
/** The explicit switch to underwriting: the searched property opens in the Offer Map. */
function openInOfferMap() {
  if (state.mode !== 'offers') setMode('offers', false);
  if (workset.subject) { state.subjectOpen = true; state.wsView = 'overview'; renderPanel(); updateComps(); renderLegend(); flyToSubject(); }
}
function openClosing(deal: Deal | null = null, address: { label: string; lon: number; lat: number; zip?: string | null } | null = null) {
  if (store.offline) { toast(store.offline, true); return; }
  const leads = [...new Set([...data.deals.map((x) => x.leadSource).filter((x): x is string => !!x), 'PPC', 'Direct mail', 'Referral', 'Cold call', 'Website', 'Driving for dollars'])];
  void openClosingForm({
    toast, rgDeals: () => data.deals.filter(isRgDeal), tx: (id) => store.deals.find((t) => t.id === id) ?? null, properties: () => store.properties, photos: () => store.photos,
    canConfirm: !!store.config?.roles?.dealEditor, leads, leadUnknown: LEAD_UNKNOWN,
    after: async (txId) => {
      await reloadAndApply('deals', 'photos', 'properties');
      const d = data.deals.find((x) => x.txId === txId); if (!d) return;
      if (state.mode !== 'deals') setMode('deals', false);
      // Show the saved closing without resetting the staff member's filters, unless they hide it.
      if (!visibleDeals().some((x) => x.id === d.id)) { state.statuses.add(d.status); dealLayer.setDeals(visibleDeals()); renderLegend(); }
      selectDeal(d.id, { fly: true });
      void loadCardIndex().then(() => renderPanel({ animateFrom: true }), () => {});
    },
  }, { deal, address });
}
/** Open the Seller Deal Map workspace; "Back to Deal" returns to the deal, map view and filters it was opened from. */
function openSdm(start: SdmStart = {}) {
  const view = { center: map.getCenter(), zoom: map.getZoom() }; const fromDeal = start.from ?? null; const mode = state.mode;
  void openSellerDealMap({
    toast,
    editDeal: (txId, field) => { const d = data.deals.find((x) => x.txId === txId); if (!d) { toast('That deal is not on the Deal Map.', true); return; } if (field === 'photos') openClosing(d); else openDealDialog(d.id, field); },
    back: fromDeal ? () => { if (state.mode !== mode) setMode(mode, false); map.jumpTo(view); if (data.deals.some((x) => x.id === fromDeal)) selectDeal(fromDeal); (panelBody.querySelector('[data-action="deal-sdm"]') as HTMLElement | null)?.focus(); } : undefined,
    onClose: () => renderPanel({ animateFrom: true }),
  }, start);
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
    : `<div><span>RG contract price</span><strong>${m(d.contractPrice)}</strong></div>
      <div><span>Dispo price</span><strong>${m(d.askingPrice)}</strong></div>
      ${!canSeeFinancials() ? '<div><span>Spread (assignment)</span><strong><em title="Financial actuals are shown to admins, dispositions managers, approvers and finance viewers.">Restricted</em></strong></div><div><span>Spread / buy</span><strong><em>Restricted</em></strong></div>' : `<div><span>Spread (assignment)</span><strong>${m(d.assignmentFee ?? (d.askingPrice != null && d.contractPrice != null ? d.askingPrice - d.contractPrice : null))}</strong></div>
      <div><span>Spread / buy</span><strong>${(() => { const sp = d.assignmentFee ?? (d.askingPrice != null && d.contractPrice != null ? d.askingPrice - d.contractPrice : null); return sp != null && d.contractPrice ? `${Math.round((sp / d.contractPrice) * 100)}%` : '—'; })()}</strong></div>`}
      <div><span>ARV</span><strong>${m(d.arv)}</strong></div>
      <div><span>Occupancy</span><strong>${d.rented == null ? '—' : d.rented ? 'Rented' : 'Not rented'}</strong></div>`;
  return `<div class="panel-head"><button type="button" class="back" data-action="back" aria-label="Back to deals">←</button>
      <div><h2>${esc(d.address)}</h2><p class="muted">${esc(d.zone)} · ${esc(d.city)}, MS ${d.zip} · ${d.id}${d.source === 'sample' ? ' · sample' : ` · ${SOURCE_LABEL[d.source]}`}</p></div>
      <span class="pill" style="--c:${st.color}">${st.label}</span></div>
    ${data.live && isRgDeal(d) ? `<div class="deal-status-row">${closingBadge(d)}${jvBadge(d)}${d.status === 'closed' && dtcOf(d) != null ? `<span class="badge dtc" title="Calendar days from contract to close">Days to Close: ${dtcOf(d)}</span>` : ''}</div>
      <div class="record-tools deal-actions">${dealActionsHtml(d)}${!d.verified && d.status === 'closed' && store.config?.roles?.dealEditor && !store.offline ? `<button type="button" class="btn ghost" data-action="deal-complete" data-deal="${esc(d.id)}">Complete closing record</button>` : ''}${sdmActionHtml(d)}${z ? `<button type="button" class="btn ghost" data-action="open-zone" data-zip="${d.zip}" data-t="${d.tier}">Open in Offer Map</button>` : ''}</div>` : ''}
    ${data.live ? saveChipsHtml(dealTarget(d)) : ''}
    ${data.live && isRgDeal(d) && d.status === 'closed' && kpiExclusion({ status: d.status, contractDate: d.contractDate, closeDate: d.closeDate ?? null }) ? `<p class="notice warn small">Dates incomplete (${esc(kpiExclusion({ status: d.status, contractDate: d.contractDate, closeDate: d.closeDate ?? null })!)}): left out of the Days to Close KPI until corrected.${store.config?.roles?.dealEditor ? ` <button type="button" class="linkish" data-action="deal-edit" data-deal="${esc(d.id)}" data-field="${d.contractDate ? 'closeDate' : 'contractDate'}">Correct the dates</button>` : ''}</p>` : ''}
    ${data.live ? conflictsHtml(d) : ''}
    ${d.notes.length ? `<section class="flags" role="note"><span class="label">Data flags</span>${d.notes.map((n) => `<p>${esc(n)}</p>`).join('')}</section>` : ''}
    ${photos.length && !(d.txId && store.photos.some((p) => p.for === `deal:${d.txId}`)) ? `    <figure class="gallery">
      <div class="gallery-main"><img src="${photos[state.photo]}" alt="${PHOTO_CAPTIONS[state.photo]} (illustration)" />
        <button type="button" class="gal-nav prev" data-action="photo" data-idx="${(state.photo + photos.length - 1) % photos.length}" aria-label="Previous photo">‹</button>
        <button type="button" class="gal-nav next" data-action="photo" data-idx="${(state.photo + 1) % photos.length}" aria-label="Next photo">›</button>
        <figcaption>${PHOTO_CAPTIONS[state.photo]} · ${state.photo + 1}/${photos.length} · illustration</figcaption></div>
      <div class="thumbs">${photos.map((p, i) => `<button type="button" data-action="photo" data-idx="${i}" aria-label="Photo ${i + 1}" aria-current="${i === state.photo}" style="background-image:url('${p}')"></button>`).join('')}</div>
    </figure>` : ''}
    ${data.live && isRgDeal(d) ? dealPhotoSection(d) : ''}
    <section class="stats">${stats}</section>
    ${isRgDeal(d) ? replayHtml(d, d.txId ? store.deals.find((t) => t.id === d.txId) ?? null : null, store.offers, { approver: !!store.config?.approver, offline: store.offline, editor: !!store.config?.roles?.dealEditor }) : ''}
    ${conflictsTable(d.conflicts)}
    ${picturesSection(d.drive)}
    <section class="facts">
      <div><span>Rehab tier</span><strong title="${esc(d.rehabLevel ?? '')}">${TIER_LABEL[d.tier]}</strong></div>
      <div><span>Type</span><strong>${esc(d.propertyType)}${d.units > 1 ? ` · ${d.units} units` : ''}</strong></div>
      <div><span>Beds / baths</span><strong>${opt(d.beds)} / ${opt(d.baths)}</strong></div>
      <div><span>Sq ft</span><strong>${opt(d.sqft, (n) => n.toLocaleString())}</strong></div>
      ${d.yearBuilt ? `<div><span>Built</span><strong>${d.yearBuilt}</strong></div>` : ''}
      <div><span>${d.closeDate ? 'Closed' : 'Contract date'}</span><strong>${d.closeDate ? shortDate(d.closeDate) : d.contractDate ? shortDate(d.contractDate) : 'Not recorded'}</strong></div>
      ${d.status === 'closed' ? `<div><span>Days to Close</span><strong>${dtcOf(d) ?? '<em>Dates incomplete</em>'}</strong></div>` : ''}
      ${d.classification === 'jv' ? `<div><span>Classification</span><strong>JV${d.jvPartner ? ` · ${esc(d.jvPartner.name ?? '')}` : ''}</strong></div>` : ''}
    </section>
    ${z ? `<section class="crosslink"><div><span class="muted">${esc(z.name)} Offer Zone · ${TIER_LABEL[d.tier]} rehab${z.approved ? ` · ${bandLabel(z)}` : ''}</span><strong>${zoneRangeText(z, d.tier)}</strong></div>
      <button type="button" class="btn ghost" data-action="open-zone" data-zip="${d.zip}" data-t="${d.tier}">Open in Offer Map</button></section>` : ''}
    ${nearby.length ? `<h3>Nearby deals</h3>
    <ul class="list">${nearby.map(({ x, m: mi }) => dealRow(x, ` · ${mi.toFixed(1)} mi`)).join('')}</ul>` : ''}`;
}

function zoneListView() {
  const zones = Object.values(data.zones).sort((a, b) => Number(b.approved) - Number(a.approved) || a.name.localeCompare(b.name));
  const row = (z: Zone) => `<li><button type="button" class="row zone-row ${z.approved ? '' : 'review'}" data-action="zone" data-zone="${z.zip}">
      <span class="zone-swatch"></span><span class="row-main"><span class="row-title">${esc(z.name)}</span><span class="row-sub">ZIP ${z.zip} · ${z.approved ? `${bandLabel(z)} · ${evidenceText(z.guidance[state.tier].evidence)}` : `no pricing inputs${data.live && z.guidance[state.tier].evidence ? ` · ${evidenceText(z.guidance[state.tier].evidence)}` : ''}`}</span></span>
      <span class="row-price ${z.approved ? '' : 'muted'}">${zoneRangeText(z, state.tier)}</span></button></li>`;
  return `<div class="panel-head"><div><h2>Offer Zones</h2><p class="muted">Hover or focus a zone to preview, select to lock it. A zone range covers the whole area; it is not a property’s offer.</p></div></div>
    ${data.live ? `<div class="record-tools side-links"><button type="button" class="btn secondary sm" data-action="open-offers-log" title="${store.offers.length} logged">Offers Log · ${offerCounts(store.offers).made} Offers Made</button><button type="button" class="btn secondary sm" data-action="open-layers">Layers</button><button type="button" class="btn ghost" data-action="open-nbh">Neighborhoods (${store.neighborhoods.length})</button><button type="button" class="btn ghost" data-action="lists-open">Saved Lists (${store.lists.length})</button><button type="button" class="btn ghost" data-action="buybox-open">Buy Box rules</button></div>` : ''}
    ${subjectCard()}${zonePreviewControl()}
    <h3>Zones with a range <span class="tag draft">Draft until approved</span></h3><ul class="list">${zones.filter((z) => z.approved).map(row).join('')}</ul>
    <h3>No zone range yet</h3><ul class="list">${zones.filter((z) => !z.approved).map(row).join('')}</ul>
    ${offerZoneRefs()}`;
}
function subjectCard() {
  const s = workset.subject; if (!s) return '';
  return `<button type="button" class="subject-card" data-action="subject"><span class="subject-badge" aria-hidden="true">S</span><span><span class="row-title">Back to property: ${esc(s.label)}</span><span class="row-sub">${s.zoneName ? esc(s.zoneName) : 'Outside the mapped Offer Zones'} · ${workset.picks.length} comp${workset.picks.length === 1 ? '' : 's'} in the report</span></span></button>`;
}
function offerZoneRefs() {
  const refs = data.offerZoneReferences ?? [];
  if (!refs.length) return '';
  const orig = store.neighborhoods.filter((n) => n.original);
  const row = (r: (typeof refs)[number], i: number) => {
    const n = orig.find((x) => x.original!.workbookRow === i + 1);
    const c = n ? n.polygon.reduce((a, p) => [a[0] + p[0] / n.polygon.length, a[1] + p[1] / n.polygon.length], [0, 0]) : null;
    const zip = n ? n.zip ?? zoneAt(c![0], c![1]) : null;
    const where = n ? `<span class="tag approved">Own zone</span><small>${n.trace?.method === 'hand-traced' ? 'Hand-traced' : 'Traced'}${zip ? ` · inside ZIP ${esc(zip)}${data.zones[zip] ? ` ${esc(data.zones[zip].name)}` : ''}` : ' · outside the ZIP zones'}</small>` : '<span class="tag review">Missing</span>';
    const rv = n ? boundaryReview(n) : null;
    return `<tr><td>${esc(r.zone)}</td><td>${esc(r.cap ?? '')}<small>Original reference cap</small></td><td>${where}</td><td>${rv ? `<span class="ev-chip ${rv.cls}">${rv.text}</span>` : '—'}</td><td>${n ? `<button type="button" class="btn ghost" data-action="nbh-open" data-nbh="${esc(n.id)}" aria-label="Show ${esc(r.zone)} on the map">Show</button>` : ''}</td></tr>`;
  };
  const mapped = refs.filter((_, i) => orig.some((x) => x.original!.workbookRow === i + 1)).length;
  const unlabeled = orig.filter((n) => !n.original!.workbookRow);
  return `<details class="zone-refs"${state.refsOpen ? ' open' : ''}><summary>Original Offer Zones (workbook) <span class="muted">(${mapped} of ${refs.length} restored)</span></summary>
    <p class="muted small">The workbook's Offer Zones tab. Each entry is restored as its own zone from the original offer map, traced from the original screenshot and aligned to roads. Caps are the original reference figures, not approved ranges; names are approximate. Smaller zones show on the map from zoom 11.</p>
    <div class="ref-scroll"><table class="ref-table"><thead><tr><th>Approximate zone</th><th>Original cap</th><th>On the map</th><th>Boundary</th><th><span class="sr-only">Show</span></th></tr></thead><tbody>
    ${refs.map(row).join('')}</tbody></table></div>
    ${unlabeled.length ? `<p class="muted small">The original map also has ${unlabeled.length} shapes without a cap: ${unlabeled.map((n) => `<button type="button" class="linkish" data-action="nbh-open" data-nbh="${esc(n.id)}">${esc(n.name.replace(/^Unlabeled area on the original map \((.*)\)$/, '$1'))}</button>`).join(', ')}. They are imported for review, without a cap.</p>` : ''}</details>`;
}

function zoneView(z: Zone) {
  const g = z.guidance[state.tier];
  const comps = compsFor(z.zip, state.tier);
  const tier = { light: [15000, 20000], medium: [25000, 30000], heavy: [35000, 40000] }[state.tier];
  const head = `${workset.subject ? `<button type="button" class="btn ghost back-prop" data-action="subject">← Back to property: ${esc(workset.subject.label.split(',')[0])}</button>` : ''}<div class="panel-head"><button type="button" class="back" data-action="back" aria-label="Back to all zones">←</button>
      <div><h2>${esc(z.name)} <span class="muted small">Offer Zone</span></h2><p class="muted">ZIP ${z.zip} · Jackson metro</p></div>
      ${z.approved ? `<span class="badge ${z.bandStatus === 'approved' ? 'approved' : 'draft'}">${bandLabel(z)}</span>` : '<span class="badge review">No zone range yet</span>'}</div>
    ${zonePreviewControl()}`;
  const otherTiers = data.live && z.approved ? data.comps.filter((c) => c.zip === z.zip && c.tier != null && c.tier !== state.tier).length : 0;
  const market = marketCompsFor(z.zip);
  const evidence = `<h3>${z.approved ? `${data.live ? 'RG closings' : 'Evidence'} · ${TIER_LABEL[state.tier]} rehab` : data.live ? 'RG closings on file' : 'Comps on file'} <span class="muted">(${comps.length})</span></h3>
    <ul class="list evidence">${comps.map((c, i) => compRow(c, i)).join('') || `<li class="empty"><p>${data.live ? `No RG closings in this zone${z.approved ? ' at this tier' : ''}${otherTiers ? ` (${otherTiers} at other tiers)` : ''}.` : 'No comps yet.'}</p></li>`}</ul>
    ${data.live ? `<h3>Market comps <span class="muted">(${market.length})</span></h3><p class="muted small">Atlas and USA Property Hunters listings. Rehab tier not recorded, so they are not counted in the band. Prices are advertised unless marked verified.</p>
    <ul class="list evidence">${market.map((c, i) => compRow(c, i)).join('') || `<li class="empty"><p>No ${[...state.compSources].filter((x) => x !== 'rg').map((x) => COMP_SOURCE_LABEL[x]).join(' or ') || 'market'} comps in this zone${state.compSources.size < COMP_SOURCES.length ? ' with the current source filter' : ''}.</p></li>`}</ul>` : ''}`;
  if (!z.approved) {
    return `${head}${zoneBuyBox(z)}<section class="guidance review"><span class="label">Offer guidance</span><div class="big">Review needed</div>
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
  return `${head}${zoneBuyBox(z)}<section class="guidance ${z.bandStatus}"><span class="label">Offer Zone range · ${TIER_LABEL[state.tier]} rehab · <span class="tag ${z.bandStatus}">${bandLabel(z)}</span></span>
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
  return `<button type="button" class="pick" data-action="pick" data-comp="${esc(id)}" aria-pressed="${on}" aria-label="${on ? 'Remove from report' : 'Add to report'}">${on ? `<span class="pick-n">${workset.number(id)}</span>Selected` : 'Select Comp'}</button>`;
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
  const pickBtn = `<button type="button" class="pick big" data-action="pick" data-comp="${esc(c.id)}" aria-pressed="${workset.has(c.id)}">${workset.has(c.id) ? `<span class="pick-n">${workset.number(c.id)}</span>In report · remove` : 'Add to report'}</button>`;
  const dist = workset.subject && c.lon != null ? `<span class="muted">${miles([workset.subject.lon, workset.subject.lat], [c.lon, c.lat!]).toFixed(2)} mi from subject</span>` : '';
  const save = c.lon != null ? saveChipsHtml(compTarget(c)) : '<p class="muted small">Save to List needs a map location; flag the location first.</p>';
  if (c.dealId) {
    return `${head}<div class="pick-bar">${pickBtn}${dist}</div>${save}${unpinned}${flags}${conflictsTable(c.conflicts)}
    <section class="stats"><div><span>Agreement (RG buy)</span><strong>${m(c.soldPrice)}</strong></div><div><span>Dispo price</span><strong>${m(c.dispoPrice)}</strong></div>
      <div><span>Rehab tier</span><strong>${c.tier ? TIER_LABEL[c.tier] : '—'}</strong></div><div><span>Beds / baths</span><strong>${opt(c.beds)} / ${opt(c.baths)}</strong></div></section>
    ${picturesSection(c.drive)}${recordTools(c)}
    <section class="crosslink"><div><span class="muted">RG closing ${esc(c.dealId)}</span><strong>Full deal record</strong></div><button type="button" class="btn ghost" data-action="deal" data-deal="${esc(c.dealId)}">Open in Deal Map</button></section>`;
  }
  const gallery = c.photos?.gallery?.length
    ? `<figure class="gallery listing"><div class="gallery-main"><img src="${esc(listingPhoto(c.photos.gallery[state.photo % c.photos.gallery.length]))}" alt="Listing photo ${state.photo % c.photos.gallery.length + 1} of ${c.photos.gallery.length}" loading="lazy" referrerpolicy="no-referrer" />
        ${c.photos.gallery.length > 1 ? `<button type="button" class="gal-nav prev" data-action="photo" data-idx="${(state.photo + c.photos.gallery.length - 1) % c.photos.gallery.length}" aria-label="Previous photo">‹</button><button type="button" class="gal-nav next" data-action="photo" data-idx="${(state.photo + 1) % c.photos.gallery.length}" aria-label="Next photo">›</button>` : ''}
        <figcaption>Public listing photo · ${state.photo % c.photos.gallery.length + 1}/${c.photos.gallery.length}</figcaption></div></figure>` : noPhotoHtml();
  const rgPrices = p && (p.sellerAgreement != null || p.buyerDispo != null || p.reportedContract != null)
    ? `<div><span>RG seller agreement</span><strong>${m(p.sellerAgreement)}</strong></div><div><span>RG buyer dispo</span><strong>${m(p.buyerDispo)}</strong></div>${p.reportedContract != null ? `<div><span>Reported contract (pending reconciliation)</span><strong>${money(p.reportedContract)}</strong></div>` : ''}` : '';
  const rentRows = r && (r.inPlace != null || r.projected != null || r.unspecifiedBasis != null || r.stated)
    ? `<section class="stats"><div><span>In-place rent</span><strong>${r.inPlace == null ? '<em>Not stated</em>' : `${money(r.inPlace)}/mo`}</strong></div><div><span>Projected rent</span><strong>${r.projected == null ? '<em>Not stated</em>' : `${money(r.projected)}/mo`}</strong></div>
      ${r.unspecifiedBasis != null ? `<div><span>Rent (basis not stated)</span><strong>${money(r.unspecifiedBasis)}/mo</strong></div>` : ''}${r.stated ? `<div class="wide"><span>As stated</span><strong>${esc(r.stated)}</strong></div>` : ''}</section>` : '';
  const fact = (label: string, v: string | number | null | undefined) => (v == null || v === '' ? '' : `<div><span>${label}</span><strong>${esc(String(v))}</strong></div>`);
  const obs = c.observations ?? [];
  const also = c.alsoListedBy?.length ? `<p class="muted">Also listed by ${c.alsoListedBy.map((x) => `<button type="button" class="linkish" data-action="comp" data-comp="${esc(x.id)}">${esc(COMP_SOURCE_LABEL[x.source])}</button>`).join(', ')}.</p>` : '';
  return `${head}<div class="pick-bar">${pickBtn}${dist}</div>${save}${unpinned}${flags}${gallery}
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
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action],[data-status],[data-tier],[data-subject-tier],[data-req-days],[data-zone-preview]'); if (!el) return;
    if (el.dataset.tier) { setTier(el.dataset.tier as Tier); return; }
    if (el.dataset.subjectTier) {
      const t = el.dataset.subjectTier; const prev = workset.subject?.tier ?? null;
      if (t === 'unknown') { workset.patchSubject({ tier: undefined }, true); rerenderWorkspace(); }
      else { workset.patchSubject({ tier: t as Tier }, true); setTier(t as Tier); }
      if (prev !== (t === 'unknown' ? null : t)) queueMicrotask(() => (panelBody.querySelector('#ws-rehab-range') as HTMLElement | null)?.classList.add('updated'));
      return;
    }
    if (el.dataset.reqDays) { state.req = { ...state.req, days: Number(el.dataset.reqDays) as Requirements['days'] }; rerenderWorkspace(); return; }
    if (listAction(el)) return;
    if (mapViewAction(el)) return;
    if (workspaceAction(el)) return;
    if (el.dataset.status && !el.dataset.action) { toggleStatus(el.dataset.status as DealStatus); return; }
    switch (el.dataset.action) {
      case 'deal': { const id = el.dataset.deal!; if (state.mode !== 'deals') setMode('deals', false); const fromSearch = !!state.search; state.search = fromSearch ? state.search : null; if (fromSearch) { state.search = null; setSearchHits([]); } selectDeal(id, { fly: fromSearch }); break; }
      case 'zone': if (state.comp && data.live) state.comp = null; selectZone(el.dataset.zone!); break;
      case 'comp': { const fromSearch = !!state.search; if (fromSearch) { state.search = null; setSearchHits([]); } selectComp(el.dataset.comp!, { fly: true }); if (fromSearch) renderPanel(); break; }
      case 'back': if (state.mode === 'deals') selectDeal(null); else if (data.live && state.comp) { selectLiveComp(null); pickPopup?.remove(); } else { selectZone(null); fit(map, metroBounds, { padding: FIT }); } break;
      case 'comp-source': toggleCompSource(el.dataset.src as SourceId); break;
      case 'pick': workset.toggle(el.dataset.comp!); break;
      case 'subject': state.subjectOpen = true; state.comp = null; if (state.zone) selectZone(null); state.subjectOpen = true; renderPanel(); updateComps(); renderLegend(); break;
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
  panelBody.addEventListener('submit', (e) => { if ((e.target as HTMLElement).matches('form[data-bb-form]')) e.preventDefault(); });
  panelBody.addEventListener('toggle', (e) => {
    const t = e.target as HTMLDetailsElement;
    if (t.matches?.('details.req')) state.reqOpen = t.open;
    if (t.matches?.('details.zone-refs')) state.refsOpen = t.open;
    if (t.id === 'ws-guidance') state.wsOpen.guidance = t.open;
    if (t.id === 'ws-rgnear') state.wsOpen.rgNear = t.open;
    if (t.id === 'ws-buybox') state.wsOpen.buyBox = t.open;
  }, true);
  panelBody.addEventListener('input', (e) => { const t = e.target as HTMLInputElement; if (wizardChange(t, true)) return; if ((t.dataset.entryField && t.tagName === 'TEXTAREA') || t.matches('[data-list-q]')) listChange(t); });
  panelBody.addEventListener('mouseover', hoverHandler); panelBody.addEventListener('focusin', hoverHandler);
  panelBody.addEventListener('mouseout', leaveHandler); panelBody.addEventListener('focusout', leaveHandler);
  legend.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('[data-legend-mapview]')) { openLayers(); return; }
    if ((e.target as HTMLElement).closest('[data-adv-clear]')) { clearGridFilters(state.mode === 'deals' ? 'deals' : 'offers', true); (legend.querySelector('button') as HTMLElement | null)?.focus(); return; }
    const ar = (e.target as HTMLElement).closest<HTMLElement>('[data-adv-remove]'); if (ar) { setGridFilter(state.mode === 'deals' ? 'deals' : 'offers', ar.dataset.advRemove!, null); return; }
    if ((e.target as HTMLElement).closest('[data-adv-grid]')) { setDisplay('grid'); activeGrid()?.root.querySelector<HTMLElement>('[data-gv="filters"]')?.click(); return; }
    if ((e.target as HTMLElement).closest('[data-key-toggle]')) { keyOpen = !keyOpen; try { localStorage.setItem('rgmaps.keyOpen', keyOpen ? '1' : '0'); } catch { /* ignore */ } renderLegend(); (legend.querySelector('[data-key-toggle]') as HTMLElement | null)?.focus(); return; }
    const kh = (e.target as HTMLElement).closest<HTMLElement>('[data-key-help]'); if (kh) { const id = kh.dataset.keyHelp!; if (keyHelp.has(id)) keyHelp.delete(id); else keyHelp.add(id); renderLegend(); (legend.querySelector('[data-key-help="' + id + '"]') as HTMLElement | null)?.focus(); return; }
    if ((e.target as HTMLElement).closest('[data-legend-oz]')) { state.ozLayer = !state.ozLayer; syncOverlayLayers(); renderLegend(); return; }
    if ((e.target as HTMLElement).closest('[data-legend-nbh]')) { state.nbhLayer = !state.nbhLayer; syncOverlayLayers(); syncUrl(); renderLegend(); return; }
    if ((e.target as HTMLElement).closest('[data-legend-buybox]')) { state.buyBoxLayer = !state.buyBoxLayer; syncOverlayLayers(); syncUrl(); renderLegend(); return; }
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
  document.getElementById('lists-btn')?.addEventListener('click', () => openSide('lists'));
  document.getElementById('offers-log-btn')?.addEventListener('click', () => openOffersLog());
  document.getElementById('sdm-btn')?.addEventListener('click', () => { if (store.offline || !data.live) { toast(store.offline ?? 'The Seller Deal Map works with live data.', true); return; } openSdm(); });
  document.getElementById('layers-btn')?.addEventListener('click', () => openLayers());
  for (const b of document.querySelectorAll<HTMLButtonElement>('.modes button')) b.addEventListener('click', () => { if (state.search) clearSearch(false); setMode(b.dataset.mode as Mode); });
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
  el.addEventListener('click', (e) => { e.stopPropagation(); if (state.mode === 'deals') { if (state.deal) selectDeal(null); state.subjectOpen = true; renderPanel(); return; } state.comp = null; if (state.zone) selectZone(null); state.subjectOpen = true; renderPanel(); });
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
  // A saved property (chosen from search, or the same address looked up again) reopens with its facts, comps and drafts.
  const saved = c.provider === 'saved' ? store.properties.find((p) => p.id === c.recordId) ?? null : propertyForTarget({ address: c.label, lon: c.lon, lat: c.lat });
  if (saved) {
    const prev0 = workset.subject;
    if (prev0 && prev0.propertyId !== saved.id && workset.picks.length && !(saved.work?.picks.length)) { const choice = await askKeepPicks(saved.address); if (choice === 'cancel') return; if (choice === 'keep') { const keep = workset.picks.map((p) => ({ id: p.id, note: p.note })); openProperty(saved, keep); return; } }
    if (state.search) clearSearch(false);
    openProperty(saved); return;
  }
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
    city: c.label.split(',')[1]?.trim() ?? null, tier: undefined, propertyId: c.provider === 'saved' ? c.recordId ?? null : null, ...prefill(c),
  };
  workset.setParentReport(null);
  workset.setSubject(s);
  state.pastCount = null; void loadPastCount();
  placeSubjectMarker(s);
  if (state.search) clearSearch(false);
  // On the Deal Map a searched address stays on the Deal Map (filters and view kept); Open in Offer Map is explicit.
  if (state.mode === 'deals') { if (state.deal) selectDeal(null); state.subjectOpen = true; if (state.panel) { state.panel = null; syncUrl(); } if (isMobile()) sheet.set('half'); renderPanel(); flyToSubject(); return; }
  state.comp = null; pickPopup?.remove();
  if (state.zone) selectZone(null);
  state.subjectOpen = true; state.wsView = 'overview'; resetWizard(s);
  // A chosen property always opens its workspace, whatever side panel (a list, Neighborhoods, Buy Box) was open.
  if (state.panel) { state.panel = null; state.nbhPreview = null; syncOverlayLayers(); syncUrl(); }
  if (isMobile()) sheet.set('half');
  renderPanel(); updateComps(); renderLegend();
  flyToSubject();
}
function clearSubject() {
  workset.setSubject(null); workset.setParentReport(null); placeSubjectMarker(null); state.subjectOpen = false; state.pastCount = null;
  ($('#search') as HTMLInputElement).value = '';
  renderPanel(); updateComps(); renderLegend();
}
// ---------------------------------------------------------------- comp set (tray, map popup)
/** Pan the map just enough that an open popup sits fully in the visible map (not under the side panel or legend edge). */
function fitPopup(el: HTMLElement) {
  const box = el.closest('.maplibregl-popup')?.getBoundingClientRect(); if (!box) return;
  const m = map.getContainer().getBoundingClientRect(); const panel = document.getElementById('panel')?.getBoundingClientRect();
  const right = panel && panel.width && panel.left > m.left + 320 ? panel.left : m.right;
  const pad = 12;
  const dy = box.bottom > m.bottom - pad ? box.bottom - (m.bottom - pad) : box.top < m.top + pad ? box.top - (m.top + pad) : 0;
  const dx = box.right > right - pad ? box.right - (right - pad) : box.left < m.left + pad ? box.left - (m.left + pad) : 0;
  if (dx || dy) map.panBy([dx, dy], { duration: reducedMotion() ? 0 : 250 });
}
/** Photos for a property's quick view: photos uploaded in RG Maps (to the RG deal, then the shared
 *  property record; cover first), then the public listing photos. */
function quickPhotos(c: Comp): QuickPhoto[] {
  const out: QuickPhoto[] = [];
  const up = (target: string, cover: string | null | undefined) => storedPhotos(target).filter((p) => /^image\//.test(p.type))
    .sort((a, b) => Number(b.id === cover) - Number(a.id === cover))
    .forEach((p) => out.push({ src: `/api/photos/${encodeURIComponent(p.id)}`, caption: p.filename ?? 'RG photo' }));
  if (c.dealId) { const tx = store.deals.find((t) => (c.txId && t.id === c.txId) || `TX:${t.id}` === c.dealId); if (tx) up(`deal:${tx.id}`, tx.coverPhotoId); }
  const street = (a: string) => addressKey(a, null).split('|')[0];
  const prop = store.properties.find((p) => street(p.address) === street(c.address) && (p.lon == null || c.lon == null || Math.abs(p.lon - c.lon) < 0.003));
  if (prop) up(`property:${prop.id}`, prop.coverPhotoId);
  return [...out, ...listingPhotos(c)];
}
/** Clicking a property dot opens a quick view next to it (photos, configuration, date, condition); the side panel keeps the full record.
 *  On phones the record's bottom sheet (address, photos with arrows, details) is the quick view, so no map popup covers it. */
function showPickPopup(id: string) {
  const c = data.comps.find((x) => x.id === id); if (!c || c.lon == null) return;
  pickPopup?.remove(); pickPopup = null;
  if (isMobile()) return;
  tip.hidden = true; // the zone hover tooltip would sit on top of the quick view
  const el = document.createElement('div');
  el.className = 'pick-popup quick-view';
  const photos = quickPhotos(c);
  const privateDrive = !photos.length && !!c.drive?.some((l) => l.url);
  el.innerHTML = quickViewHtml(c, photos, { on: workset.has(id), n: workset.number(id) }, { privateDrive });
  wireQuickView(el, photos);
  const render = () => { // only the report button changes; the photo position is kept
    const b = el.querySelector<HTMLButtonElement>('[data-map-pick]'); if (!b) return; const on = workset.has(id);
    b.setAttribute('aria-pressed', String(on)); b.innerHTML = on ? `<span class="pick-n">${workset.number(id)}</span>In report · remove` : 'Add to report';
  };
  el.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-map-pick]')) workset.toggle(id); });
  pickPopup = new maplibregl.Popup({ closeButton: true, closeOnClick: true, offset: 14, className: 'rg-pick-popup rg-quick-view', maxWidth: '320px', focusAfterOpen: false }).setLngLat([c.lon, c.lat!]).setDOMContent(el).addTo(map);
  requestAnimationFrame(() => fitPopup(el));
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
    b.innerHTML = b.classList.contains('big') ? (on ? `<span class="pick-n">${workset.number(id)}</span>In report · remove` : 'Add to report') : (on ? `<span class="pick-n">${workset.number(id)}</span>In report` : 'Add to report');
    b.setAttribute('aria-label', on ? 'Remove from report' : 'Add to report');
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
  tray.innerHTML = `<button type="button" class="tray-toggle" aria-expanded="${open}" aria-controls="tray-body"><span class="tray-count">${picks.length}</span>Comp report${s ? ` · ${esc(s.label.split(',')[0])}` : ''}</button>
    <div id="tray-body" class="tray-body" ${open ? '' : 'hidden'}>
      <p class="tray-subject">${s ? `Subject: <strong>${esc(s.label)}</strong>${workset.parentReportId ? ' · revising a saved report' : ''}` : 'No subject set. Search an address and choose it to set the subject.'}</p>
      ${picks.length ? `<ol class="tray-list">${rows}</ol>` : '<p class="muted small">No comps in the report yet. Use <strong>Add to report</strong> on a pin or in Nearby Comps.</p>'}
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
async function reloadAndApply(...cols: (typeof COLS)[number][]) {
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
function guidanceFor(tier?: Tier): Guidance {
  const s = workset.subject!;
  return computeGuidance(data, {
    subject: s, zip: s.zoneZip, tier: tier ?? s.tier ?? state.tier, selected: workset.picks.map((p) => compById(p.id)).filter((c): c is Comp => !!c), ranges: store.ranges,
    radiusMi: state.req.radius, approver: !!store.config?.approver, locationPrecision: s.precision, factConflicts: s.conflicts ?? [],
    neighborhood: (() => { const n = subjectNeighborhood(); return n ? { id: n.id, name: n.name } : null; })(),
  });
}
/** Active neighborhood containing the subject (ZIP → neighborhood → subject). */
function subjectNeighborhood(): NeighborhoodRecord | null { const s = workset.subject; return s ? neighborhoodAt(s.lon, s.lat, store.neighborhoods) : null; }
function workspaceHtml() {
  const s = workset.subject!;
  const nbh = subjectNeighborhood()?.name ?? null;
  const prop = subjectProperty();
  syncWsZone();
  const drafts = store.offers.filter((o) => o.status === 'draft' && ((s.propertyId && o.propertyId === s.propertyId) || o.address?.toLowerCase() === s.label.split(',')[0].toLowerCase())).length;
  if (state.wsView === 'overview') {
    return overviewHtml({ subject: s, property: prop, neighborhood: nbh, zoneStatus: zoneStatusText(guidanceFor()), picks: workset.picks.length, lists: listsFor(s.propertyId).map((l) => ({ id: l.id, name: l.name })),
      milestones: milestones({ id: s.propertyId ?? null, address: s.label }), drafts, listNav: listNavHtml(s.propertyId), oppBar: oppBar(s.propertyId), offline: store.offline, estimator: store.config?.estimator });
  }
  if (state.wsView === 'estimate') {
    const step = state.wsStep; state.wsStep = 0;
    const assessed = prop?.assessment?.condition?.rehab;
    const t = assessed && assessed !== 'unknown' ? assessed : s.tier ?? null;
    return estimateHtml(s, prop, nbh, { crm: store.config?.crm, estimator: store.config?.estimator, zoneSummary: zoneSummary(t), picks: workset.picks.length, offline: store.offline }, step);
  }
  if (state.wsView === 'zone') {
    const assessed = s.tier ?? null; const preview = state.zonePreview ?? assessed ?? state.tier;
    const g = guidanceFor(preview);
    const status = zoneStatusText(g);
    const badge = status.startsWith('Approved') ? '<span class="badge approved">Approved</span>' : status.startsWith('Draft') ? '<span class="badge draft">Draft · awaiting approval</span>' : '<span class="badge review">Review needed</span>';
    const guidance = guidanceSection(g, !!store.config?.approver, state.req.radius, true).replace('<h3 id="ws-guidance-h">Offer Zone ', '<h3 id="ws-guidance-h">Supporting evidence · ').replace('Offer Zone</h3>', '</h3>');
    const nb = subjectNeighborhood();
    const bbId = nb ? 'neighborhood:' + nb.id : s.zoneZip ? 'zip:' + s.zoneZip : MARKET_ID;
    const extra = (data.live ? buyBoxSection(resolveAt({ lon: s.lon, lat: s.lat, zip: s.zoneZip ?? s.zip }, store.neighborhoods), { where: 'this property', collapsible: true, open: state.wsOpen.buyBox, editId: bbId }) : '')
      + (data.live ? '<details class="ws-section ws-collapse" id="ws-rgnear"' + (state.wsOpen.rgNear ? ' open' : '') + '><summary><h3>RG Deals Nearby</h3></summary>' + rgNearSection(data, store, [s.lon, s.lat], state.near, { offline: store.offline }) + '</details>' : '');
    return zoneViewHtml(s, nbh, tierRows(), preview, assessed, badge, guidance, extra, originalRefHtml(preview));
  }
  if (state.wsView === 'profile') {
    const offers = store.offers.filter((o) => (s.propertyId && o.propertyId === s.propertyId) || o.address?.toLowerCase() === s.label.split(',')[0].toLowerCase()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const lists = listsFor(s.propertyId).map((l) => ({ id: l.id, name: l.name, next: store.listentries.find((e) => e.listId === l.id && e.propertyId === s.propertyId && !e.removed)?.nextStep ?? null }));
    const kinds = [...new Set((prop?.sources ?? []).map((x) => (x.kind === 'deal' ? 'RG deal' : x.kind === 'comp' ? (compById(x.id ?? '')?.dealId ? 'RG closing' : 'Outside listing') : x.kind === 'search' ? 'Searched address' : 'Saved property')))];
    return profileHtml(s, prop, nbh, { offers, lists, recordTypes: kinds.join(' + ') || (prop ? 'Saved property' : 'Not saved yet'), crm: store.config?.crm, buyers: store.config?.buyers, offline: store.offline,
      photos: prop ? photosSection(`property:${prop.id}`, prop.coverPhotoId, !store.offline, 'Photos cannot be added while saved work is unavailable.') : '',
      attachments: prop ? attachmentsHtml(store.attachments.filter((a) => a.propertyId === prop.id)) : '' });
  }
  const { list, hidden } = candidates();
  const types = [...new Set(data.comps.map((c) => c.propertyType ?? 'Unknown'))].sort();
  const wctx: WorkspaceCtx = {
    subject: s, tier: s.tier ?? state.tier, guidance: guidanceFor(), req: state.req, reqOpen: state.reqOpen, sources: sourcesForReq(), types, candidates: list, hiddenPicked: hidden,
    picks: workset.picks.length, approver: !!store.config?.approver, isPicked: (id) => workset.has(id), pickNumber: (id) => workset.number(id), pastReports: state.pastCount,
    savedProperty: !!s.propertyId, offline: store.offline, zoneName: s.zoneName, neighborhood: subjectNeighborhood()?.name ?? null, revising: workset.parentReportId,
    rgNear: data.live ? rgNearSection(data, store, [s.lon, s.lat], state.near, { offline: store.offline }) : undefined,
    isCompared, lists: listsFor(s.propertyId).map((l) => ({ id: l.id, name: l.name })), milestones: milestones({ id: s.propertyId ?? null, address: s.label }),
    drafts: store.offers.filter((o) => o.status === 'draft' && ((s.propertyId && o.propertyId === s.propertyId) || o.address?.toLowerCase() === s.label.split(',')[0].toLowerCase())).length,
    open: state.wsOpen,
    buyBox: data.live ? buyBoxSection(resolveAt({ lon: s.lon, lat: s.lat, zip: s.zoneZip ?? s.zip }, store.neighborhoods), { where: 'this property', collapsible: true, open: state.wsOpen.buyBox, editId: (() => { const n = subjectNeighborhood(); return n ? `neighborhood:${n.id}` : s.zoneZip ? `zip:${s.zoneZip}` : MARKET_ID; })() }) : undefined,
    oppBar: oppBar(s.propertyId),
    attachments: s.propertyId ? attachmentsHtml(store.attachments.filter((a) => a.propertyId === s.propertyId)) : '',
  };
  const tierNote = s.tier ? `Rehab level for comparison: <strong>${TIER_LABEL[s.tier]}</strong> (from the assessment).` : 'Rehab level not assessed. Set it in Generate Offer Estimate.';
  const pickNote = workset.picks.length ? workset.picks.length + ' comp' + (workset.picks.length === 1 ? '' : 's') + ' selected; the selection is kept when you go back to the property.' : '';
  return `${wsHead(s, 'comps', zoneLine(s, nbh))}<p class="muted small ws-comps-note">${tierNote} ${pickNote}</p>${compsSection(wctx)}`;
}
/** The saved property record behind the subject, if any. */
function subjectProperty(): PropertyRecord | null { const s = workset?.subject; return s?.propertyId ? store.properties.find((p) => p.id === s.propertyId) ?? null : null; }
/** Open one task view; the map, comps and estimate progress stay as they are. */
function setWsView(v: WsView, step = 0) {
  const prev = state.wsView;
  state.wsView = v; state.wsStep = step; if (v !== 'zone') state.zonePreview = null;
  state.comp = null; state.subjectOpen = true;
  // Phones: a task view (estimate form, zone, comps, profile) opens the sheet full height so its Back bar and footer
  // actions are on screen; Back to Property returns it to half height so the map and its controls show again.
  if (isMobile()) { if (v !== 'overview') sheet.set('full'); else if (prev && prev !== 'overview') sheet.set('half'); }
  // The map stays where it is; Find Comps has its own "Show comps on map".
  renderPanel(); updateComps(); renderLegend();
  (panelBody.querySelector('.back-prop, .ws-primary') as HTMLElement | null)?.focus({ preventScroll: true });
}
/** Outline the subject's Offer Zone while View Offer Zone is open (the camera does not move). */
let wsZoneLit: string | null = null;
function syncWsZone() {
  const want = workspaceActive() && state.wsView === 'zone' ? workset.subject?.zoneZip ?? null : null;
  if (want === wsZoneLit || !map?.getSource('zones')) return;
  if (wsZoneLit && wsZoneLit !== state.zone) map.setFeatureState({ source: 'zones', id: +wsZoneLit }, { selected: false });
  if (want) map.setFeatureState({ source: 'zones', id: +want }, { selected: true });
  wsZoneLit = want;
}
/** View Offer Zone: the restored original zone around the subject, its workbook cap (reference only)
 *  and, separately, the range in use: the zone's approved band once its boundary is approved, else the parent ZIP zone. */
function originalRefHtml(preview: Tier): string {
  const s = workset.subject; if (!s) return '';
  const n = originalZoneAt(s.lon, s.lat, store.neighborhoods); if (!n) return '';
  const r = boundaryReview(n);
  const band = store.ranges.find((x) => x.id === `neighborhood:${n.id}:${preview}` && x.status === 'approved');
  const parent = s.zoneName ? `the ${esc(s.zoneName)} Offer Zone (ZIP ${esc(s.zoneZip ?? '')})` : 'no parent zone (outside the mapped ZIP zones)';
  const active = n.status === 'active' && band ? `<strong>${k(band.low)}–${k(band.high)}</strong><small>Approved band for ${esc(n.name)} · ${TIER_LABEL[preview]} rehab</small>`
    : `<strong>Parent zone applies</strong><small>${n.status === 'active' ? `No approved band for this area at ${TIER_LABEL[preview].toLowerCase()} rehab, so the guidance below comes from ${parent}.` : `This boundary is not approved yet, so the guidance below comes from ${parent}.`}</small>`;
  return `<section class="ws-section oz-ref ws-oz"><div class="oz-ref-head"><span class="oz-kicker">Original offer map area</span><span class="ev-chip ${r.cls}">${r.text}</span></div>
    <h3 class="oz-name">${esc(n.name)}</h3>
    <dl class="oz-facts"><div><dt>Original reference cap</dt><dd><strong>${esc(originalCapText(n.original))}</strong><small>From the original map and workbook · not an approved range</small></dd></div>
      <div><dt>Active approved range</dt><dd>${active}</dd></div></dl>
    <p class="rv-actions"><button type="button" class="btn ghost" data-action="nbh-open" data-nbh="${esc(n.id)}">Open this area</button></p></section>`;
}
function tierRows(): TierRow[] {
  return TIERS.map((t) => {
    const g = guidanceFor(t);
    if (g.range) return { tier: t, text: `${k(g.range.low)}–${k(g.range.high)}${g.range.status === 'approved' ? '' : ' (proposed)'}`, status: g.range.status === 'approved' ? 'Approved' : 'Draft' };
    if (g.formula.available && (g.formula.high ?? 0) > 0) return { tier: t, text: `${k(Math.max(0, g.formula.low ?? 0))}–${k(g.formula.high!)} (RG formula)`, status: 'Draft' };
    if (g.formula.available) return { tier: t, text: 'No offer at this rehab level (formula)', status: 'Draft' };
    return { tier: t, text: g.zone ? 'No pricing inputs on file' : 'Outside the mapped zones', status: 'No zone range' };
  });
}
function zoneSummary(t: Tier | null) {
  const s = workset.subject!; if (!s.zoneName) return 'Outside the mapped Offer Zones: no zone pricing guidance.';
  if (!t) return `${esc(s.zoneName)}: rehab level not assessed, so no zone range is used.`;
  const r = tierRows().find((x) => x.tier === t)!;
  return `${esc(s.zoneName)} · ${TIER_LABEL[t]} rehab · ${esc(r.text)} · <span class="tag ${r.status === 'Approved' ? 'approved' : r.status === 'Draft' ? 'draft' : 'review'}">${r.status}</span>`;
}
function zoneInputs(t: Tier | null): Record<string, unknown> | null {
  const s = workset.subject; if (!s) return null;
  const g = guidanceFor(t ?? state.tier);
  return { name: s.zoneName, zip: s.zoneZip, tier: t, range: g.range ? { low: g.range.low, high: g.range.high, status: g.range.status } : null, formula: g.formula.available ? { low: g.formula.low, high: g.formula.high } : null, confirmedSales: g.exits.length };
}
/** The assessment was saved: the working copy of the property takes the confirmed facts and rehab level. */
function applyAssessment(p: PropertyRecord) {
  const s = workset.subject; if (!s) return;
  const rehab = p.condition?.rehab && p.condition.rehab !== 'unknown' ? (p.condition.rehab as Tier) : undefined;
  const src = { ...(s.detailSource ?? {}) }; for (const [kk, v] of Object.entries(p.assessment?.facts ?? {})) if (v != null) src[kk] = 'confirmed';
  workset.patchSubject({ propertyId: p.id, details: { ...(s.details ?? {}), ...(p.details as Record<string, string | number | null>) }, detailSource: src, tier: rehab });
  if (rehab) { state.tier = rehab; syncTierControls(); }
  syncWork();
}
/** Re-render in place, keeping scroll and the focused control. */
function rerenderWorkspace() {
  const a = document.activeElement as HTMLElement | null;
  const sel = a && panelBody.contains(a) ? (a.id ? `#${CSS.escape(a.id)}` : a.dataset.req ? `[data-req="${a.dataset.req}"]${(a as HTMLInputElement).type === 'checkbox' ? `[value="${CSS.escape((a as HTMLInputElement).value)}"]` : ''}` : a.dataset.subjectField ? `[data-subject-field="${a.dataset.subjectField}"]` : a.dataset.reqDays ? `[data-req-days="${a.dataset.reqDays}"]` : a.dataset.action ? `[data-action="${a.dataset.action}"]` : null) : null;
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
    const b = panelBody.querySelector<HTMLElement>('[data-action="past-reports"]'); if (b) b.textContent = `Comp Report History${rows.length ? ` (${rows.length})` : ''}`;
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
  if (wizardChange(t)) return;
  if (t.matches('[data-deal-zip]')) { setDealZip((t as unknown as HTMLSelectElement).value); return; }
  if (listChange(t) || photoChange(t)) return;
  if (mapViewChange(t)) return;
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
  if (wizardAction(el) || overviewAction(el)) return true;
  if (el.dataset.zonePreview) { state.zonePreview = el.dataset.zonePreview as Tier; rerenderWorkspace(); return true; }
  switch (el.dataset.action) {
    case 'ws-back': setWsView('overview'); return true;
    case 'ws-estimate': setWsView('estimate', Number(el.dataset.step) || 0); return true;
    case 'ws-zone': setWsView('zone'); return true;
    case 'ws-comps': setWsView('comps'); return true;
    case 'ws-profile': setWsView('profile'); return true;
    case 'ws-zone-frame': { const z = s?.zoneZip ? data.zones[s.zoneZip] : null; if (z) fit(map, [[z.bbox[0], z.bbox[1]], [z.bbox[2], z.bbox[3]]], { padding: FIT, maxZoom: 14 }); return true; }
    case 'ws-buyers': { const p = subjectProperty(); if (!p) return true; el.setAttribute('disabled', ''); el.textContent = 'Matching…'; void loadBuyers(p, s?.zoneName ?? null, subjectNeighborhood()?.name ?? null).then(() => rerenderWorkspace()); return true; }
    case 'save-record': { const t = cardTarget(); if (t) void openSaveToList(t); return true; }
    case 'sel-create-list': case 'sel-add-list': void saveGroupToList(selectedItems(), el.dataset.action === 'sel-create-list' ? 'create' : 'existing'); return true;
    case 'sel-export': exportSelection(); return true;
    case 'sel-drafts': draftOffersDialog(selectedItems()); return true;
    case 'sel-comps': useAsCompsDialog(selectedItems()); return true;
    case 'sel-fit': { const pts = selectedItems().map((x) => [x.lon, x.lat] as [number, number]); if (pts.length) fitPoints(pts); return true; }
    case 'sel-remove': removeKey(el.dataset.key!); return true;
    case 'sel-clear': clearSelection(); return true;
    case 'sel-review': openReview(); return true;
    case 'sel-locate': locateKey(el.dataset.key!); return true;
    case 'draft-offer': openDraftOffer(); return true;
    case 'offer-proof': void (async () => { const p = await ensureProperty({ where: 'offer-proof' }); if (!p) { toast('Save the property first: offer proofs belong to a saved property.', true); return; } void openOfferProof(el.dataset.kind === 'formal' ? 'formal' : 'preliminary', { property: p, config: () => store?.config ?? null, toast, onChanged: () => void 0 }); })(); return true;
    case 'log-offer': openNewOffer(); return true;
    case 'edit-property': openEditProperty(); return true;
    case 'compare': toggleCompare(el.dataset.comp!); return true;
    case 'compare-open': openDock('compare'); return true;
    case 'open-offers-dock': openDock('offers'); return true;
    case 'subject-save': void saveProperty(); return true;
    case 'fit-comps': fitComps(); return true;
    case 'tray-open': { const tray = $('#tray'); tray.dataset.open = 'true'; renderTray(); (tray.querySelector('.tray-toggle') as HTMLElement | null)?.focus(); return true; }
    case 'preview-report': void openCompReport(); return true;
    case 'past-reports': void openPastReports(rctx(), { q: s?.label.split(',')[0] ?? '' }); return true;
    case 'req-reset': state.req = { ...DEFAULT_REQ }; rerenderWorkspace(); return true;
    case 'req-widen': state.req = widen(state.req); rerenderWorkspace(); toast(`Widened to ${state.req.radius} mi. Your other Comp Filters are kept.`); return true;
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
  if (state.panel === 'mapview') return mapViewPanel();
  if (state.panel === 'lists') return listsHtml();
  if (state.panel === 'opp-confirm') return confirmHtml();
  if (state.panel === 'buybox') return rulesListHtml(buyBoxAreas());
  if (state.panel?.startsWith('buybox:')) { const a = buyBoxAreas().find((x) => x.id === state.panel!.slice(7)); if (a) return ruleDetailHtml(a, store.offline); state.panel = 'buybox'; return rulesListHtml(buyBoxAreas()); }
  if (state.panel?.startsWith('list:')) { const id = state.panel.slice(5); state.panel = 'lists'; queueMicrotask(() => openListDock(id)); return listsHtml(); }
  if (state.panel === 'offers') { state.panel = null; queueMicrotask(() => openOffersLog()); return zoneListView(); } // one Offers Log: the bottom panel
  if (state.panel === 'nbh') return nbhListHtml(store.neighborhoods, data, suggestions(), { offline: store.offline });
  const n = store.neighborhoods.find((x) => `nbh:${x.id}` === state.panel);
  if (!n) { state.panel = 'nbh'; return sidePanelHtml(); }
  const st = nbhStats(n, data);
  const offers = store.offers.filter((o) => o.lon != null && inRing([o.lon, o.lat!], n.polygon));
  return nbhDetailHtml(n, st, store.ranges, { approver: !!store.config?.approver, offline: store.offline, zoneName: n.zip ? data.zones[n.zip]?.name ?? null : null,
    trend: `${n.status === 'active' ? buyBoxSection(resolveAt({ neighborhoodId: n.id, zip: n.zip }, store.neighborhoods), { where: n.name, editId: `neighborhood:${n.id}` }) : '<section class="bb-box"><h3>Buy Box</h3><p class="muted small">Neighborhood Buy Box rules apply once the neighborhood is active.</p></section>'}${trendHtml({ closings: st.deals, offers, listings: st.comps }, `Trends in ${n.name}`)}` });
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
/** Offers log: its own bottom panel over the Offer Map. Needs no property, and leaves the map, panel and property as they are. */
function openOffersLog() {
  if (state.mode !== 'offers') setMode('offers', false);
  if (isMobile()) sheet.set('peek'); // phones: one sheet at a time
  openDock('offers');
  void reloadAndApply('offers', 'estimates').then(() => refreshDock(), () => refreshDock());
}
function openSide(panel: typeof state.panel) {
  if (panel === 'offers') { openOffersLog(); return; }
  if (panel === 'mapview') setLayersPressed(true); else setLayersPressed(false);
  if (panel?.startsWith('list:')) { const id = panel.slice(5); panel = 'lists'; openListDock(id); }
  else if (isMobile() && dockTabOpen()) closeDock(); // phones have room for one sheet: the side panel replaces the bottom one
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

function openDealDialog(existingId?: string, field?: string) {
  if (store.offline) { toast(store.offline, true); return; }
  const d = existingId ? data.deals.find((x) => x.id === existingId) ?? null : null;
  if (d && !store.config?.roles?.dealEditor) { toast('Only an admin or a dispositions manager can change deal information.', true); return; }
  const s = workset?.subject ?? null;
  const leads = [...new Set([...data.deals.map((x) => x.leadSource).filter((x): x is string => !!x), 'PPC', 'Direct mail', 'Referral', 'Cold call', 'Website', 'Driving for dollars'])].filter((x) => x !== LEAD_UNKNOWN).sort();
  formDialog({
    title: d ? `Edit deal information · ${d.address}` : 'Add a closed RG deal', wide: true,
    body: dealFormBody(d, { subjectLabel: d ? null : s?.label ?? null, leads, leadUnknown: LEAD_UNKNOWN }),
    submit: d ? 'Save changes' : 'Add deal',
    onSubmit: async (f) => {
      const v = dealFormValues(f);
      if (!v.note) throw new Error('Say where this information comes from.');
      if (d) {
        const txId = d.txId ?? `CORR-${d.id}`;
        // Send only what changed, so the history shows exactly what was corrected.
        const cur: Record<string, unknown> = { zip: d.zip, status: d.status, tier: d.tier, leadSource: d.leadSource ?? undefined, originalOffer: d.originalOffer ?? undefined, counterOffers: d.counterOffers?.length ? d.counterOffers : undefined, contractPrice: d.contractPrice ?? undefined, contractDate: d.contractDate ?? undefined,
          dispoPrice: d.askingPrice ?? undefined, assignmentFee: d.assignmentFee ?? undefined, closeDate: d.closeDate ?? undefined, propertyType: d.propertyType || undefined, beds: d.beds ?? undefined, baths: d.baths ?? undefined, sqft: d.sqft ?? undefined,
          condition: d.condition ?? d.rehabLevel ?? undefined, whyItWorked: d.whyItWorked ?? undefined, doDifferently: d.doDifferently ?? undefined };
        const body: Record<string, unknown> = { note: v.note };
        for (const [kk, val] of Object.entries(v)) if (kk !== 'note' && kk !== 'address' && kk !== 'city' && val !== undefined && JSON.stringify(val) !== JSON.stringify(cur[kk])) body[kk] = val;
        if (Object.keys(body).length === 1) throw new Error('Nothing changed.');
        // What the record showed before (deal-sheet values are not on the server), for the history.
        body.previous = Object.fromEntries(Object.keys(body).filter((kk) => kk !== 'note').map((kk) => [kk, cur[kk] ?? null]));
        if (!d.txId && !d.id.startsWith('TX:')) body.dealId = d.id;
        body.where = field ? `deal-map/conflict:${field}` : 'deal-map/edit';
        await apiPost<DealRecord>(`/api/deals/${encodeURIComponent(txId)}`, body);
        await reloadAndApply('deals');
        void refreshSellerDealMap();
        toast(`Deal updated.${d.verified ? ' Confirmed facts changed, so the closing is pending confirmation again.' : ''} The previous values are kept in the record history.`);
        return;
      }
      if (!v.address) throw new Error('Enter the property address.');
      if (!v.leadSource) throw new Error(`Choose the lead source (or “${LEAD_UNKNOWN}”).`);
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
      const rec = await apiPost<DealRecord>(`/api/deals/${txId}`, { ...v, zip, lon, lat, transactionSource: 'manual', where: 'deal-map/add-deal' });
      await reloadAndApply('deals');
      toast(`Added ${rec.address}${rec.status === 'closed' ? ' · Pending closing confirmation. An admin or dispositions manager confirms it.' : '.'}`);
    },
  });
  const form = $('#dialog-host').querySelector('form');
  if (field) { const inp = form?.querySelector<HTMLElement>(`[name="${field}"]`); if (inp) { inp.closest('label')?.classList.add('focus-field'); inp.focus(); inp.scrollIntoView({ block: 'center' }); } }
  const addr = form?.querySelector<HTMLInputElement>('input[name=address]');
  if (!d && addr) attachAddressSuggest(addr, (label) => {
    const [, city, rest] = label.split(',').map((x) => x.trim()); const zip = rest?.match(/\d{5}/)?.[0];
    const c = form!.querySelector<HTMLInputElement>('input[name=city]'); if (c && city) c.value = city;
    const z = form!.querySelector<HTMLInputElement>('input[name=zip]'); if (z && zip) z.value = zip;
    const lk = form!.querySelector<HTMLInputElement>('input[name=loc][value=lookup]'); if (lk) lk.checked = true;
    // Prefill from what RG already knows about this address, and show its offer history.
    const a0 = label.split(',')[0].toLowerCase();
    const prop = store.properties.find((p) => p.address.split(',')[0].toLowerCase() === a0);
    const offers = store.offers.filter((o) => o.address?.toLowerCase() === a0);
    for (const [kk, val] of Object.entries(prop?.details ?? {})) { const i = form!.querySelector<HTMLInputElement>(`[name="${kk}"]`); if (i && !i.value && val != null) i.value = String(val); }
    const first = offers.sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0]; const oo = form!.querySelector<HTMLInputElement>('input[name=originalOffer]'); if (oo && !oo.value && first?.originalAmount != null) oo.value = String(first.originalAmount);
    const box = form!.querySelector('.prefill-note'); if (box) box.innerHTML = prop || offers.length ? `Known to RG: ${prop ? 'saved property' : ''}${prop && offers.length ? ' · ' : ''}${offers.length ? `offers: ${offers.map((o) => `${o.status} ${o.amount != null ? k(o.amount) : ''}`).join(', ')}` : ''}. Known values were filled in; check them.` : '';
  });
}
function zoneBuyBox(z: Zone) {
  if (!data.live) return '';
  return buyBoxSection(resolveAt({ zip: z.zip }, store.neighborhoods), { where: `${z.name} (ZIP ${z.zip})`, editId: `zip:${z.zip}` });
}
/** Areas on the Buy Box rules screen: market-wide, active neighborhoods (and any with a rule), and every ZIP zone. */
function buyBoxAreas(): AreaRef[] {
  return [
    { id: MARKET_ID, name: 'Jackson metro (all areas)', scope: 'market', sub: 'Applies where no ZIP or neighborhood rule is published' },
    ...store.neighborhoods.filter((n) => n.status === 'active').map((n) => ({ id: `neighborhood:${n.id}`, name: n.name, scope: 'neighborhood' as const, sub: `Neighborhood${n.zip ? ` in ZIP ${n.zip}` : ''}` })),
    ...Object.values(data.zones).sort((a, b) => a.name.localeCompare(b.name)).map((z) => ({ id: `zip:${z.zip}`, name: z.name, scope: 'zip' as const, sub: `ZIP ${z.zip}` })),
  ];
}
function acqHooks() {
  return { toast, openProperty, showConfirm: () => openSide('opp-confirm'), reloadProps: async () => { await reloadAndApply('properties', 'attachments', 'opplinks'); } };
}
function dealPhotoSection(d: Deal) {
  const tx = d.txId ? store.deals.find((t) => t.id === d.txId) ?? null : null;
  const r = store.config?.roles; const me = store.config?.user;
  const eligible = !!tx && (tx.source === 'manual' || !!tx.crmOpportunityId || !!tx.crmPropertyId);
  const can = eligible && !store.offline && (!!r?.dealEditor || tx!.createdBy === me);
  const why = !tx ? 'Deal-sheet photos stay in the deal’s Drive folder. Photos can be added to deals entered in RG Maps or linked to the CRM.'
    : !eligible ? 'Photos can be added to deals entered in RG Maps or linked to the CRM.' : 'Only the person who added this deal, an admin or a dispositions manager can add photos.';
  return photosSection(tx ? `deal:${tx.id}` : null, tx?.coverPhotoId, can, why);
}
/** Save the subject as (or update) its shared property record. */
async function ensureProperty(extra: { details?: Record<string, unknown>; note?: string; where?: string } = {}): Promise<PropertyRecord | null> {
  const s = workset.subject; if (!s) return null;
  const details = { ...(s.details ?? {}), ...(extra.details ?? {}) };
  const r = await apiPost<PropertyRecord>(`/api/properties${s.propertyId ? `/${encodeURIComponent(s.propertyId)}` : ''}`, { address: s.label, zip: s.zip, lon: s.lon, lat: s.lat, details, note: extra.note, where: extra.where ?? 'workspace' });
  workset.patchSubject({ propertyId: r.id, details: details as Record<string, string | number | null> });
  const i = store.properties.findIndex((p) => p.id === r.id); if (i >= 0) store.properties[i] = r; else store.properties.push(r);
  void syncWorkNow();
  return r;
}
/** Re-open a saved property: it becomes the property being worked, with its comps and rehab level. */
function openProperty(p: PropertyRecord, keepPicks?: { id: string; note: string }[]) {
  const zoneZip = zoneAt(p.lon, p.lat); const zone = zoneZip ? data.zones[zoneZip] : null;
  const assessed = (p.work?.tier as Tier | null) ?? null; const tier = assessed ?? state.tier;
  const s: Subject = { query: p.address, label: p.address, lon: p.lon, lat: p.lat, zip: p.zip ?? zoneZip, zoneZip: zone ? zoneZip : null, zoneName: zone?.name ?? null, provider: 'saved', precision: 'saved property',
    recordId: p.id, confirmedAt: new Date().toISOString(), city: p.address.split(',')[1]?.trim() ?? null, tier: assessed ?? undefined, propertyId: p.id,
    details: (p.details ?? {}) as Record<string, string | number | null>, detailSource: Object.fromEntries(Object.keys(p.details ?? {}).map((kk) => [kk, 'saved property'])), conflicts: [] };
  const valid = new Set(data.comps.map((c) => c.id));
  workset.load(s, (keepPicks ?? p.work?.picks ?? []).filter((x) => valid.has(x.id)), null);
  state.wsView = 'overview'; state.zonePreview = null;
  state.tier = tier; syncTierControls();
  placeSubjectMarker(s); state.panel = null; state.comp = null; if (state.zone) selectZone(null);
  if (state.mode === 'deals' && state.deal) selectDeal(null);
  state.subjectOpen = true; state.pastCount = null; void loadPastCount();
  // Phones show one sheet at a time: the property replaces the bottom panel; Back to list reopens it as it was
  // (filters, selection and scroll are kept). On a desktop the list stays open below the property.
  if (isMobile()) { if (dockTabOpen()) closeDock(); sheet.set('half'); }
  renderPanel(); updateComps(); renderLegend(); flyToSubject(); syncUrl();
  toast(p.work?.picks.length ? `Resumed ${p.address.split(',')[0]} with ${p.work.picks.length} comp${p.work.picks.length === 1 ? '' : 's'} in the report.` : `Opened ${p.address.split(',')[0]}.`);
}
let workTimer = 0; let lastWork = '';
/** Keep the saved property's work (comps in the report, rehab level) in step with the working set. */
function syncWork() { clearTimeout(workTimer); workTimer = window.setTimeout(() => void syncWorkNow(), 800); }
async function syncWorkNow() {
  const s = workset.subject; if (!s?.propertyId || store.offline) return;
  const body = { picks: workset.picks.map((p) => ({ id: p.id, note: p.note })), tier: s.tier ?? null };
  const key = `${s.propertyId}:${JSON.stringify(body)}`; if (key === lastWork) return; lastWork = key;
  try { const r = await apiPost<PropertyRecord>(`/api/properties/${encodeURIComponent(s.propertyId)}/work`, body); const i = store.properties.findIndex((p) => p.id === r.id); if (i >= 0) store.properties[i] = r; }
  catch { lastWork = ''; }
}
function fitPoints(pts: [number, number][]) {
  if (state.mode !== 'offers') setMode('offers', false);
  if (pts.length === 1) { fly(map, { center: pts[0], zoom: 15 }); return; }
  const b = new maplibregl.LngLatBounds(pts[0], pts[0]); for (const p of pts) b.extend(p); fit(map, b, { padding: FIT, maxZoom: 15.5 });
}
function openEditProperty() {
  const s = workset.subject; if (!s) return;
  formDialog({
    title: 'Edit property details', wide: true,
    body: `<p class="muted"><strong>${esc(s.label)}</strong>. Saved to the shared property record with your name and the previous values.</p>${propertyFormBody(s)}<label>Source of this information <input name="note" placeholder="e.g. seller call, walkthrough, county record"></label>`,
    submit: 'Save details',
    onSubmit: async (f) => {
      const details: Record<string, string | number | null> = {};
      for (const key of PROPERTY_FORM_KEYS) { const v = fval(f, key); details[key] = v === '' ? null : NUMERIC_KEYS.has(key) ? Number(v) : v; }
      const src = { ...(s.detailSource ?? {}) }; for (const [kk, v] of Object.entries(details)) if (v != null && String(v) !== String(s.details?.[kk] ?? '')) src[kk] = 'staff';
      workset.patchSubject({ details: { ...(s.details ?? {}), ...details }, detailSource: src });
      if (!store.offline) await ensureProperty({ details, note: fval(f, 'note') || 'Edited property details', where: 'workspace/edit-property' });
      rerenderWorkspace(); toast('Property details saved.');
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
      await apiPost<OfferRecord>(`/api/offers/${encodeURIComponent(o.id)}`, { status: fval(f, 'status'), amount, channel: fval(f, 'channel') || undefined, dealId: fval(f, 'dealId') || undefined, note: fval(f, 'note') || undefined });
      await reloadAndApply('offers');
      refreshDock(); toast('Offer updated. The original amount, the send date and every status change are kept.');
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
      const st = fval(f, 'status'); const verbal = st === 'verbal';
      await apiPost<OfferRecord>('/api/offers', { ...base, amount, status: verbal ? 'sent' : st, channel: verbal ? 'verbal' : undefined, note: fval(f, 'note') || undefined });
      await reloadAndApply('offers'); refreshDock();
      toast(verbal ? 'Verbal offer logged. It counts in Offers Made.' : st === 'sent' ? 'Offer logged as sent. It counts in Offers Made.' : st === 'draft' ? 'Draft offer saved. It is in the Offers Log but not counted as made.' : 'Offer recorded (not sent). It is in the Offers Log but not counted as made.');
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
/** Import reference boundaries from a GeoJSON file as candidate neighborhoods (reviewed before they go active). */
async function importBoundaries(input: HTMLInputElement) {
  const file = input.files?.[0]; input.value = ''; if (!file) return;
  let fc: GeoJSON.FeatureCollection;
  try { fc = JSON.parse(await file.text()); } catch { toast('That file is not valid GeoJSON.', true); return; }
  const feats = (fc.type === 'FeatureCollection' ? fc.features : [fc as unknown as GeoJSON.Feature]).filter((f) => f?.geometry && (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon'));
  if (!feats.length) { toast('No polygon boundaries found in that file.', true); return; }
  const version = new Date().toISOString().slice(0, 10);
  let made = 0, skipped = 0;
  for (const f of feats) {
    const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
    const outer = (g.type === 'Polygon' ? g.coordinates[0] : g.coordinates.slice().sort((a, b) => b[0].length - a[0].length)[0][0]) as [number, number][];
    const ring = outer.slice(0, outer.length > 1 && outer[0][0] === outer[outer.length - 1][0] && outer[0][1] === outer[outer.length - 1][1] ? -1 : undefined).map((p) => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6] as [number, number]);
    const pr = (f.properties ?? {}) as Record<string, unknown>;
    const name = String(pr.name ?? pr.NAME ?? pr.subdivision ?? pr.SUBDIVISION ?? pr.SUBD_NAME ?? pr.label ?? '').trim();
    if (!name || ring.length < 3) { skipped++; continue; }
    if (store.neighborhoods.some((n) => n.name.toLowerCase() === name.toLowerCase())) { skipped++; continue; }
    const c = ring.reduce((a, p) => [a[0] + p[0] / ring.length, a[1] + p[1] / ring.length], [0, 0]);
    try { await apiPost('/api/neighborhoods', { name, zip: zoneAt(c[0], c[1]), polygon: ring.slice(0, 2000), status: 'candidate', boundarySource: file.name, boundaryVersion: version, note: `Imported from ${file.name}` }); made++; }
    catch { skipped++; }
  }
  await reloadAndApply('neighborhoods');
  toast(`Imported ${made} boundar${made === 1 ? 'y' : 'ies'} from ${file.name} as candidates${skipped ? `; ${skipped} skipped (no name, duplicate or invalid)` : ''}. Review each before making it active.`);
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
    case 'deal-add': openClosing(); return true;
    case 'deal-add-here': { const s = workset.subject; openClosing(null, s ? { label: s.label, lon: s.lon, lat: s.lat, zip: s.zip } : null); return true; }
    case 'deal-complete': { const d = data.deals.find((x) => x.id === el.dataset.deal); if (d) openClosing(d); return true; }
    case 'deal-edit': openDealDialog(el.dataset.deal!, el.dataset.field); return true;
    case 'deal-sdm': { const d = data.deals.find((x) => x.id === el.dataset.deal); if (d) openSdm({ cardId: `CARD-${d.txId}`, mode: el.dataset.mode as SdmStart['mode'], from: d.id }); return true; }
    case 'subject-offer': openInOfferMap(); return true;
    case 'subject-close': state.subjectOpen = false; renderPanel(); return true;
    case 'deal-verify': case 'deal-confirm': { const d = data.deals.find((x) => x.id === el.dataset.deal); if (d) openConfirmClosing(d, async () => { await reloadAndApply('deals'); await loadCardIndex().then(() => { if (state.mode === 'deals' && state.deal) renderPanel({ animateFrom: true }); }, () => {}); }); return true; }
    case 'deal-unverify': openVerifyDialog(el.dataset.deal!, false); return true;
    case 'photo-cover': void makeCover(el.dataset.photo!); return true;
    case 'bb-open': openSide(`buybox:${el.dataset.bb}`); return true;
    case 'bb-list': case 'buybox-open': openSide('buybox'); return true;
    case 'bb-save': case 'bb-publish': case 'bb-discard': {
      const a = buyBoxAreas().find((x) => x.id === el.dataset.bb); if (!a) return true;
      const form = panelBody.querySelector<HTMLFormElement>(`form[data-bb-form="${CSS.escape(a.id)}"]`);
      el.setAttribute('disabled', '');
      void ruleAction(el.dataset.action!.slice(3) as 'save' | 'publish' | 'discard', a, form).then((m) => { toast(m); syncOverlayLayers(); renderPanel({ animateFrom: true }); }, (e: Error) => { toast(e.message, true); el.removeAttribute('disabled'); });
      return true;
    }
    case 'opp-confirm': void confirmCandidate(Number(el.dataset.i), acqHooks()).catch((e: Error) => toast(e.message, true)); return true;
    case 'opp-cancel': clearOpp(); state.panel = null; renderPanel(); return true;
    case 'opp-attach': void openAttach({ toast, formDialog, subject: workset.subject, picks: workset.picks.map((p) => p.id), previewReport: () => void openCompReport(), ensureProperty, after: async () => { await reloadAndApply('attachments', 'opplinks', 'properties'); } }, store.attachments.filter((x) => x.propertyId === workset.subject?.propertyId)); return true;
    case 'opp-sync': void retrySync(el.dataset.opp!, el.dataset.att!).then(() => reloadAndApply('attachments')).then(() => refreshOpp()).then(() => toast('Delivery retried. Acquisitions receives one attachment per action.'), (e: Error) => toast(e.message, true)); return true;
    case 'open-report': void openSavedReport(rctx(), el.dataset.report!); return true;
    case 'offer-sync': void apiPost(`/api/offers/${encodeURIComponent(el.dataset.offer!)}/sync`, {}).then(() => reloadAndApply('offers')).then(() => { refreshDock(); toast('Sync retried.'); }, (e: Error) => toast(e.message, true)); return true;
    case 'deal-view': setDealView(el.dataset.view!); return true;
    case 'lead': toggleLead(el.dataset.lead!); return true;
    case 'deals-export': downloadCsv(`rg-deals-${currentDealView() ?? 'filtered'}-${new Date().toISOString().slice(0, 10)}.csv`, dealCsvRows(visibleDeals(), canSeeFinancials())); toast(`Exported ${visibleDeals().length} deals (property facts only; no Drive links).`); return true;
    case 'offer-open': openOfferDialog(el.dataset.offer!); return true;
    case 'offer-new': openNewOffer(); return true;
    case 'estimate-open': openEstimate(el.dataset.estimate!); return true;
    case 'offers-show-map': if (focus?.kind === 'offers') exitFocus(); else applyOffersFocus(true); return true;
    case 'offers-filter-clear': state.offerFilter = { ...EMPTY_OFFER_FILTER }; saveOfferFilter(); afterOfferChange(); return true;
    case 'exit-focus': exitFocus(); return true;
    case 'offers-export': { const rows = filterOffers(store.offers, state.offerFilter); downloadCsv(`rg-offers-${new Date().toISOString().slice(0, 10)}.csv`, offerCsvRows(rows)); toast(`Exported ${rows.length} offers.`); return true; }
    case 'offers-layer': state.offersLayer = !state.offersLayer; syncOverlayLayers(); syncUrl(); renderLegend(); renderPanel({ animateFrom: true }); return true;
    case 'open-offers-log': openOffersLog(); return true;
    case 'open-offers-side': openOffersLog(); return true;
    case 'open-nbh': case 'nbh-list': openSide('nbh'); return true;
    case 'panel-close': state.panel = null; state.nbhPreview = null; syncOverlayLayers(); syncUrl(); renderPanel(); renderLegend(); return true;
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
  if (t.matches('[data-nbh-import]')) { void importBoundaries(t); return true; }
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
  if (ok) { state.offerFilter = { ...state.offerFilter, [ok]: t.value }; saveOfferFilter(); afterOfferChange(); return true; }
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
function formDialog(opts: { title: string; body: string; submit: string; onSubmit: (f: HTMLFormElement, submitter: string) => Promise<void>; extraSubmit?: { id: string; label: string }; wide?: boolean }) {
  const host = $('#dialog-host');
  const prev = document.activeElement as HTMLElement | null;
  host.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="fd-title"><form class="modal-card form-card${opts.wide ? ' wide' : ''}" novalidate><h2 id="fd-title">${esc(opts.title)}</h2>${opts.body}
    <p class="fd-err err" role="alert"></p><div class="modal-actions"><button type="submit" class="btn" value="main">${esc(opts.submit)}</button>${opts.extraSubmit ? `<button type="submit" class="btn ghost" value="${opts.extraSubmit.id}">${esc(opts.extraSubmit.label)}</button>` : ''}<button type="button" class="btn ghost" data-cancel>Cancel</button></div></form></div>`;
  const form = host.querySelector('form') as HTMLFormElement;
  const close = () => { host.innerHTML = ''; prev?.focus?.(); };
  host.querySelector('[data-cancel]')!.addEventListener('click', close);
  host.querySelector('.modal')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); close(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sub = ((e as SubmitEvent).submitter as HTMLButtonElement | null)?.value ?? 'main';
    const btns = form.querySelectorAll<HTMLButtonElement>('[type=submit]'); btns.forEach((b) => { b.disabled = true; });
    const busy = ((e as SubmitEvent).submitter as HTMLButtonElement | null) ?? btns[0]; busy?.setAttribute('aria-busy', 'true');
    try { await opts.onSubmit(form, sub); close(); } catch (err) { (form.querySelector('.fd-err') as HTMLElement).textContent = (err as Error).message; btns.forEach((b) => { b.disabled = false; }); busy?.removeAttribute('aria-busy'); }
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
  const under = new Set(['zones-fill', 'zones-hatch', 'zones-casing', 'zones-line', 'zones-line-review']);
  state.theme = next;
  map.once('style.load', () => { addHatch(); restoreFeatureStates(); applyThemePaint(); btn.disabled = false; syncOverlayLayers(); renderLegend(); if (state.panel === 'mapview') renderPanel({ animateFrom: true }); });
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
  const zp = zonePaint(L);
  const sel: ExpressionSpecification = ['boolean', ['feature-state', 'selected'], false];
  const hover: ExpressionSpecification = ['boolean', ['feature-state', 'hover'], false];
  const dim: ExpressionSpecification = ['boolean', ['feature-state', 'dim'], false];
  set('zones-fill', 'fill-color', ['case', ['get', 'approved'], zp.fill, '#7d828c']);
  set('zones-fill', 'fill-opacity', zoneFillOpacity(zp)); void sel; void hover; void dim;
  set('zones-casing', 'line-color', zp.casing);
  set('zones-line', 'line-color', zp.line);
  set('zones-line-review', 'line-color', zp.review);
  set('comps-label', 'text-color', L ? '#1d2a44' : '#dbe6ff'); set('comps-label', 'text-halo-color', L ? '#ffffff' : '#121418');
  set('comps-cand', 'circle-stroke-color', L ? '#1d2a44' : '#dbe6ff');
  for (const l of map.getStyle().layers) if (l.type === 'symbol' && /-labels$/.test(l.id) && !l.id.startsWith('zones')) { set(l.id, 'text-color', L ? '#1d2230' : '#f1f3f6'); set(l.id, 'text-halo-color', L ? '#ffffff' : '#15171a'); }
  updateComps(); highlightComp(state.comp);
}

// ---------------------------------------------------------------- Save to List from map cards, and map selection
const dealTarget = (d: Deal): SaveTarget => ({ label: d.address, address: [d.address, d.city ? `${d.city}, MS ${d.zip}` : d.zip].filter(Boolean).join(', '), lon: d.lon, lat: d.lat, zip: d.zip, recordType: `RG deal · ${STATUS[d.status].label}`,
  details: { propertyType: d.propertyType || null, beds: d.beds, baths: d.baths, sqft: d.sqft, yearBuilt: d.yearBuilt ?? null }, sources: [{ kind: 'deal', id: d.id, label: d.txId ?? null }] });
const compTarget = (c: Comp): SaveTarget => ({ label: c.address, address: [c.address, c.city ? `${c.city}, MS ${c.zip ?? ''}`.trim() : c.zip].filter(Boolean).join(', '), lon: c.lon!, lat: c.lat!, zip: c.zip ?? null,
  recordType: c.dealId ? 'RG closing' : `${COMP_SOURCE_LABEL[compSource(c)]} listing`, details: { propertyType: c.propertyType ?? null, beds: c.beds ?? null, baths: c.baths ?? null, sqft: c.sqft ?? null, yearBuilt: c.yearBuilt ?? null }, sources: [{ kind: 'comp', id: c.id, label: c.sourceLabel ?? null }] });
/** The record whose card is open (a deal on the Deal Map, a listing or RG closing on the Offer Map). */
function cardTarget(): SaveTarget | null {
  if (state.mode === 'deals' && state.deal) { const d = data.deals.find((x) => x.id === state.deal); return d ? dealTarget(d) : null; }
  if (state.comp) { const c = compById(state.comp); return c && c.lon != null ? compTarget(c) : null; }
  return null;
}
// ---------------------------------------------------------------- Layers (right sidebar; toolbar Layers button)
const listCount = (id: string) => store.listentries.filter((e) => e.listId === id && !e.removed).length;
const ZONE_LAYERS = ['zones-fill', 'zones-hatch', 'zones-casing', 'zones-line', 'zones-line-review', 'zones-glow', 'zones-active', 'zones-label'];
/** Offer Zones layer: shown on the Offer Map unless hidden in Layers; its filter picks zones with or without a range. */
function syncZoneLayers() {
  if (!map?.getLayer('zones-fill')) return;
  const v = state.mapView; const on = state.mode === 'offers' && v.zones;
  const want = v.zoneKinds.length === 1 ? v.zoneKinds[0] : null;
  const f: FilterSpecification | null = want === 'range' ? ['==', ['get', 'approved'], true] : want === 'none' ? ['!', ['get', 'approved']] : null;
  for (const id of ZONE_LAYERS) {
    const hideForKind = (want === 'range' && (id === 'zones-hatch' || id === 'zones-line-review')) || (want === 'none' && id === 'zones-line');
    map.setLayoutProperty(id, 'visibility', on && !hideForKind ? 'visible' : 'none');
  }
  for (const id of ['zones-fill', 'zones-casing', 'zones-glow', 'zones-active', 'zones-label']) map.setFilter(id, f);
}
function zoneCounts() {
  const all = Object.values(data.zones); const v = state.mapView; const want = v.zoneKinds.length === 1 ? v.zoneKinds[0] : null;
  return { zonesAll: all.length, zonesShown: !v.zones ? 0 : all.filter((z) => !want || (want === 'range') === !!z.approved).length };
}
function mapViewPanel() {
  const ix = mapLists();
  const all = data.comps.filter((c) => c.lon != null);
  const overlays = data.live ? [
    { id: 'buybox', label: 'Buy Box', on: state.buyBoxLayer, note: 'Where buyers are looking, by rule', swatch: '<span class="layer-sw swatch bb" style="--c:#2ea05a" aria-hidden="true"></span>' },
    ...(store.neighborhoods.some((n) => n.original) ? [{ id: 'oz', label: 'Original zones', on: state.ozLayer, note: `${store.neighborhoods.filter((n) => n.original && n.name).length} named zones · shown when zoomed in`, swatch: '<span class="layer-sw swatch oz" aria-hidden="true"></span>' }] : []),
    ...(store.neighborhoods.length ? [{ id: 'nbh', label: 'Neighborhoods', on: state.nbhLayer, note: `${store.neighborhoods.length} outlines · shown when zoomed in`, swatch: '<span class="layer-sw swatch nbh" aria-hidden="true"></span>' }] : []),
  ] : [];
  return layersHtml(state.mapView, { sources: state.compSources, lists: store.lists, listCount, live: data.live, offline: !!store.offline, offersOn: state.offersLayer, light: state.theme === 'light', overlays,
    counts: { propsShown: !state.mapView.props ? 0 : all.filter((c) => onMap(c, ix)).length, propsAll: all.length, offersShown: state.offersLayer ? offersShown(store.offers, state.mapView, ix).filter((o) => o.lon != null).length : 0, offersAll: store.offers.length, offersMade: offerCounts(store.offers).made, ...zoneCounts() } });
}
function setLayersPressed(on: boolean) { document.getElementById('layers-btn')?.setAttribute('aria-pressed', String(on)); }
/** Every Customize map / Layers entry point opens the Layers sidebar. */
function openLayers(layer?: LayerId) {
  if (state.panel === 'mapview' && !layer) { state.panel = null; setLayersPressed(false); renderPanel({ animateFrom: true }); renderLegend(); return; }
  if (layer) setLayerOpen(layer); else collapseLayers();
  if (isMobile()) { if (dockTabOpen()) closeDock(); sheet.set('half'); }
  openSide('mapview');
}
/** Apply a Layers change: redraw the dots, offers, list rings and zones, the legend and (in place) the panel. */
function applyMapView(opts: { panel?: 'full' | 'counts' } = { panel: 'full' }) {
  saveView(state.mapView);
  if (state.comp) { const c = data.comps.find((x) => x.id === state.comp); if (c && !onMap(c) && !workset.has(c.id)) state.comp = null; }
  updateComps(); syncOverlayLayers(); renderLegend(); refreshSelectBar();
  if (state.panel !== 'mapview') return;
  if (opts.panel === 'counts') { // typing in a number box: keep focus, refresh only the counts
    const tmp = document.createElement('div'); tmp.innerHTML = mapViewPanel();
    const sum = tmp.querySelector('.mv-summary'); const cur = panelBody.querySelector('.mv-summary'); if (sum && cur) cur.replaceWith(sum);
    for (const sel of ['.layer-name small', '.layer-head .btn[data-action="layer-filters"]']) { const nc = tmp.querySelectorAll(sel); panelBody.querySelectorAll(sel).forEach((el, i) => { if (nc[i]) el.innerHTML = nc[i].innerHTML; }); }
    return;
  }
  renderPanel({ animateFrom: true });
}
function resetLayer(id: LayerId) {
  const v = state.mapView; const d = DEFAULT_VIEW;
  if (id === 'props') { state.mapView = { ...v, priceMin: d.priceMin, priceMax: d.priceMax, bedsMin: d.bedsMin, bathsMin: d.bathsMin, bedsMax: d.bedsMax, bathsMax: d.bathsMax, sqftMin: d.sqftMin, sqftMax: d.sqftMax, tiers: [], days: 0, types: [] }; state.compSources = new Set(COMP_SOURCES); }
  if (id === 'offers') state.mapView = { ...v, offerStatuses: [] };
  if (id === 'lists') state.mapView = { ...v, only: false };
  if (id === 'zones') state.mapView = { ...v, zoneKinds: [] };
  syncUrl(); applyMapView();
}
function mapViewAction(el: HTMLElement): boolean {
  const a = el.dataset.action; const v = state.mapView;
  const flip = <T,>(arr: T[], x: T) => (arr.includes(x) ? arr.filter((y) => y !== x) : [...arr, x]);
  switch (a) {
    case 'mv-reset': state.mapView = { ...DEFAULT_VIEW }; state.compSources = new Set(COMP_SOURCES); state.offersLayer = false; state.buyBoxLayer = false; state.nbhLayer = false; state.ozLayer = false; syncUrl(); applyMapView(); toast('Map reset: every layer is back to its default and every filter is cleared.'); return true;
    case 'layer-filters': toggleLayerFilters(el.dataset.layer as LayerId); renderPanel({ animateFrom: true }); (panelBody.querySelector(`[data-action="layer-filters"][data-layer="${el.dataset.layer}"]`) as HTMLElement | null)?.focus(); return true;
    case 'layer-reset': resetLayer(el.dataset.layer as LayerId); toast('Layer filters reset.'); return true;
    case 'mv-zone-kind': state.mapView = { ...v, zoneKinds: flip(v.zoneKinds, el.dataset.val as 'range' | 'none') }; applyMapView(); return true;
    case 'mv-set': { const key = el.dataset.key as 'bedsMin' | 'bathsMin' | 'days'; const val = el.dataset.val === '' ? null : Number(el.dataset.val); state.mapView = { ...v, [key]: key === 'days' ? val ?? 0 : val }; applyMapView(); return true; }
    case 'mv-source': { const src = el.dataset.source as SourceId; if (state.compSources.has(src) && state.compSources.size === 1) { toast('Keep at least one source on, or hide Property Pins.', true); return true; } toggleCompSource(src); applyMapView(); return true; }
    case 'mv-tier': state.mapView = { ...v, tiers: flip(v.tiers, el.dataset.val!) }; applyMapView(); return true;
    case 'mv-type': state.mapView = { ...v, types: flip(v.types, el.dataset.val! as PropType) }; applyMapView(); return true;
    case 'mv-offer-status': state.mapView = { ...v, offerStatuses: flip(v.offerStatuses, el.dataset.val!) }; applyMapView(); return true;
    case 'mv-offer-all': state.mapView = { ...v, offerStatuses: [] }; applyMapView(); return true;
    case 'mv-zone-all': state.mapView = { ...v, zoneKinds: [] }; applyMapView(); return true;
    case 'mv-more': toggleMoreFilters(); renderPanel({ animateFrom: true }); (panelBody.querySelector('[data-action="mv-more"]') as HTMLElement | null)?.focus(); return true;
    case 'mv-extras': toggleExtras(); renderPanel({ animateFrom: true }); (panelBody.querySelector('[data-action="mv-extras"]') as HTMLElement | null)?.focus(); return true;
    case 'open-mapview': case 'open-layers': openLayers(el.dataset.layer as LayerId | undefined); return true;
  }
  return false;
}
function mapViewChange(t: HTMLInputElement): boolean {
  const v = state.mapView;
  if (t.dataset.mv) { const n = t.value === '' ? null : Math.max(0, Number(t.value)); state.mapView = { ...v, [t.dataset.mv]: Number.isFinite(n as number) ? n : null }; applyMapView({ panel: 'counts' }); return true; }
  const lt = t.dataset.layerToggle as LayerId | undefined;
  if (lt) {
    if (lt === 'props') state.mapView = { ...v, props: t.checked };
    if (lt === 'offers') { state.offersLayer = t.checked; syncUrl(); }
    if (lt === 'lists') state.mapView = { ...v, listsOn: t.checked };
    if (lt === 'zones') state.mapView = { ...v, zones: t.checked };
    applyMapView(); (panelBody.querySelector(`[data-layer-toggle="${lt}"]`) as HTMLElement | null)?.focus(); return true;
  }
  const ov = t.dataset.overlayToggle;
  if (ov) { if (ov === 'buybox') state.buyBoxLayer = t.checked; if (ov === 'oz') state.ozLayer = t.checked; if (ov === 'nbh') state.nbhLayer = t.checked; syncUrl(); applyMapView(); (panelBody.querySelector(`[data-overlay-toggle="${ov}"]`) as HTMLElement | null)?.focus(); return true; }
  if (t.dataset.mvToggle === 'only') { state.mapView = { ...v, only: t.checked }; applyMapView(); return true; }
  if (t.matches('[data-mv-list]')) {
    const id = t.value; const on = v.lists.includes(id);
    if (!on && v.lists.length >= MAX_MAP_LISTS) { t.checked = false; toast(`Up to ${MAX_MAP_LISTS} lists can be on the map at once.`, true); return true; }
    const lists = on ? v.lists.filter((x) => x !== id) : [...v.lists, id];
    state.mapView = { ...v, lists, only: lists.length ? v.only : false, listsOn: true }; applyMapView(); refreshDock(); return true;
  }
  return false;
}
/** Show or hide a list's rings on the map (Layers → Saved Lists). */
function toggleListOnMap(id: string) {
  const v = state.mapView; const on = v.lists.includes(id);
  if (!on && v.lists.length >= MAX_MAP_LISTS) { toast(`Up to ${MAX_MAP_LISTS} lists can be on the map at once. Turn one off in Layers.`, true); return; }
  if (state.mode !== 'offers') setMode('offers', false);
  const lists = on ? v.lists.filter((x) => x !== id) : [...v.lists, id];
  state.mapView = { ...v, lists, only: lists.length ? v.only : false, listsOn: true }; applyMapView(); refreshDock();
}
const listOnMap = (id: string) => state.mapView.lists.includes(id);

// ---------------------------------------------------------------- map focus (on-map Exit focus)
// A focused view draws just the chosen rows, numbered or labelled, over the map: a saved list's filtered or selected
// rows, the Offers Log's filtered or selected rows, or (Layers) only the properties in the chosen lists. The bar on the
// map says what is in focus, how many rows are pinned and which have no location, and Exit focus undoes it.
interface FocusPt { lon: number; lat: number; label: string; on: boolean }
interface MapFocus { kind: 'list' | 'offers'; label: string; scope: string; missing: string[]; onExit?: () => void; pts: FocusPt[] }
let focus: MapFocus | null = null;
function setFocus(pts: FocusPt[], meta: Omit<MapFocus, 'pts'>) { focus = { ...meta, pts }; setListFocus(pts); renderFocusBar(); }
function clearFocus(kind?: MapFocus['kind']) { if (!focus || (kind && focus.kind !== kind)) return; focus = null; setListFocus(null); renderFocusBar(); }
function exitFocus() {
  if (focus) { const f = focus; focus = null; setListFocus(null); f.onExit?.(); }
  else if (state.mapView.only) { state.mapView = { ...state.mapView, only: false }; applyMapView(); }
  renderFocusBar(); refreshDock();
}
function renderFocusBar() {
  let bar = document.getElementById('focus-bar');
  if (!bar) { bar = Object.assign(document.createElement('div'), { id: 'focus-bar', className: 'focus-bar' }); bar.setAttribute('role', 'status'); bar.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('[data-focus-exit]')) exitFocus(); }); document.querySelector('main')!.append(bar); }
  const v = state.mapView; const listsOnly = state.mode === 'offers' && data.live && v.only && v.lists.length > 0;
  if (!focus && !listsOnly) { bar.hidden = true; bar.innerHTML = ''; return; }
  let text: string;
  if (focus) {
    const miss = focus.missing.length ? `<span class="focus-miss" title="${esc(focus.missing.join('\n'))}">${focus.missing.length} without a location (${esc(focus.missing.slice(0, 2).join('; '))}${focus.missing.length > 2 ? '…' : ''})</span>` : '';
    text = [`<strong>${esc(focus.label)}</strong>`, focus.scope ? esc(focus.scope) : '', `${focus.pts.length} pinned`, miss].filter(Boolean).join(' · ');
  } else text = `<strong>Focus: ${esc(v.lists.map((id) => store.lists.find((l) => l.id === id)?.name ?? '').filter(Boolean).join(', '))}</strong> · only properties in ${v.lists.length === 1 ? 'this list' : 'these lists'}`;
  bar.innerHTML = `<span class="focus-text">${text}</span><button type="button" class="btn primary sm" data-focus-exit>Exit focus</button>`;
  bar.hidden = false;
}
/** Offers Log → Show on Map: the selected rows, else the filtered rows. Kept in step as filters or selection change. */
function applyOffersFocus(fitTo: boolean) {
  const sc = offerScope(store.offers, state.offerFilter);
  const pinned = sc.rows.filter((o) => o.lon != null && o.lat != null);
  if (state.mode !== 'offers') setMode('offers', false);
  setFocus(pinned.map((o) => ({ lon: o.lon!, lat: o.lat!, label: o.amount != null ? k(o.amount).replace('$', '') : '•', on: offerSel.has(o.id) })),
    { kind: 'offers', label: 'Offers Log', scope: sc.label, missing: sc.rows.filter((o) => o.lon == null || o.lat == null).map((o) => o.address ?? o.id) });
  if (fitTo && pinned.length) fitPoints(pinned.map((o) => [o.lon!, o.lat!] as [number, number]));
  refreshDock();
}
function saveOfferFilter() { try { sessionStorage.setItem('rgmaps.offerFilter', JSON.stringify(state.offerFilter)); } catch { /* ignore */ } }
function afterOfferChange() { if (focus?.kind === 'offers') applyOffersFocus(false); else refreshDock(); }
/** Offers Log inputs in the bottom panel. Text filters apply while typing; selects and dates on change. */
function offerInput(t: HTMLInputElement, final: boolean): boolean {
  if (t.matches('[data-offer-sel]')) { if (!final) return true; if (t.checked) offerSel.add(t.value); else offerSel.delete(t.value); afterOfferChange(); return true; }
  if (t.matches('[data-offer-all]')) { if (!final) return true; for (const o of filterOffers(store.offers, state.offerFilter)) { if (t.checked) offerSel.add(o.id); else offerSel.delete(o.id); } afterOfferChange(); return true; }
  const key = t.dataset.ofilter as keyof OfferFilter | undefined; if (!key) return false;
  const textual = t.tagName === 'INPUT' && (t.type === 'search' || t.type === 'text');
  if (textual === final) return true; // text: applied on input (change on blur is a repeat); selects and dates: on change
  if (state.offerFilter[key] === t.value) return true;
  state.offerFilter = { ...state.offerFilter, [key]: t.value }; saveOfferFilter(); afterOfferChange(); return true;
}

/** Properties a selection can take: what the map shows under its active filters. */
function selectableItems(): SelItem[] {
  if (state.mode === 'deals') return visibleDeals().filter((d) => Number.isFinite(d.lon)).map((d) => ({ ...dealTarget(d), key: `deal:${d.id}`, kind: 'deal' as const, id: d.id }));
  const seen = new Set<string>(); const out: SelItem[] = [];
  const ix = mapLists();
  for (const c of data.comps) {
    if (c.lon == null || !onMap(c, ix)) continue;
    const g = groupOf(c); if (g && g.ids.length > 1) { if (seen.has(g.key)) continue; seen.add(g.key); }
    out.push({ ...compTarget(c), key: `comp:${c.id}`, kind: 'comp', id: c.id });
  }
  return out;
}
function areasAt(lon: number, lat: number): Area[] {
  const out: Area[] = [];
  const n = neighborhoodAt(lon, lat, store.neighborhoods);
  if (n) out.push({ kind: 'neighborhood', id: n.id, name: `${n.name} neighborhood`, ring: [[...n.polygon, n.polygon[0]]], contains: (x, y) => inRing([x, y], n.polygon) });
  const zip = zoneAt(lon, lat);
  if (zip) {
    const f = data.zonesGeo.features.find((x) => String(x.properties?.zip ?? x.id) === zip);
    const g = f?.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon | undefined;
    const ring = g ? (g.type === 'Polygon' ? g.coordinates : g.coordinates[0]) as [number, number][][] : [];
    out.push({ kind: 'zone', id: zip, name: `${data.zones[zip]?.name ?? zip} Offer Zone`, ring, contains: (x, y) => zoneAt(x, y) === zip });
  }
  return out;
}
function exportSelection() {
  const items = selectedItems(); if (!items.length) return;
  downloadCsv(`rg-map-selection-${new Date().toISOString().slice(0, 10)}.csv`, items.map((x) => ({ address: x.address, zip: x.zip ?? '', record_type: x.recordType ?? '', property_type: x.details?.propertyType ?? '', beds: x.details?.beds ?? '', baths: x.details?.baths ?? '', sqft: x.details?.sqft ?? '' })));
  toast(`Exported ${items.length} properties (property facts only; no links or seller details).`);
}
// A list's properties, numbered, while its Show on Map view is open.
function addListFocusLayer() {
  map.addSource('list-focus', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'list-focus', type: 'circle', source: 'list-focus', paint: { 'circle-radius': ['+', ['case', ['get', 'on'], 12, 9], ['*', 2.6, ['max', 0, ['-', ['length', ['get', 'label']], 2]]]], 'circle-color': ['case', ['get', 'on'], '#facc15', '#38bdf8'], 'circle-stroke-color': '#15171a', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'list-focus-n', type: 'symbol', source: 'list-focus', layout: { 'text-field': ['get', 'label'], 'text-font': FONT_BOLD, 'text-size': 11, 'text-allow-overlap': true }, paint: { 'text-color': '#0b0d10' } });
}
function setListFocus(pts: { lon: number; lat: number; label: string; on: boolean }[] | null) {
  (map?.getSource('list-focus') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: (pts ?? []).map((p) => ({ type: 'Feature', properties: { label: p.label, on: p.on }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } })) });
}

// ---------------------------------------------------------------- Spreadsheet View (Deal Map and Offer Map)
// The grid shows the same records as the map it belongs to, through the same filter state (Deal Map status views and
// lead sources; Offer Map sources and Layers filters; the toolbar search on both). Panning and zooming never change it:
// no map filter limits records to the map area. Opening a record from the grid uses the map's own drawers and dialogs.
const DISPLAY_KEY = 'rgmaps.display';
const GRID_EXTRAS_KEY = 'rgmaps.grid.offerExtras';
let dealGrid: Grid | null = null; let offerGrid: Grid | null = null;
let gridExtras: { saved: boolean; offerOnly: boolean } = (() => { try { return { saved: true, offerOnly: true, ...JSON.parse(localStorage.getItem(GRID_EXTRAS_KEY) ?? '{}') }; } catch { return { saved: true, offerOnly: true }; } })();
let gridQueued = 0;
const gridOn = () => state.display === 'grid';
const activeGrid = () => (state.mode === 'deals' ? dealGrid : offerGrid);
function gridCtx(): GridCtx {
  return {
    data, store, financials: canSeeFinancials(), card: (tx) => cardFor(tx), cardLabel: (s) => SDM_STATUS[s]?.label ?? s, photos: (t) => storedPhotos(t),
    ceiling: (zip, tier) => {
      if (!zip || !tier) return null;
      const r = store.ranges.find((x) => x.id === `zip:${zip}:${tier}` && x.status !== 'rejected');
      if (r) return { high: r.high, status: r.status === 'approved' ? 'approved' : 'draft', basis: 'ZIP range' };
      const z = data.zones[zip]; const g = z?.guidance[tier];
      return z?.approved && g?.high != null ? { high: g.high, status: z.bandStatus === 'approved' ? 'approved' : 'draft', basis: 'zone band' } : null;
    },
  };
}
const searchZip = () => (state.search && /^\d{5}$/.test(state.search.label.trim()) ? state.search.label.trim() : null);
const searchStreet = () => (state.search ? state.search.label.split(',')[0].trim().toLowerCase() : '');
function gridDeals() {
  const list = visibleDeals();
  if (!state.search) return list;
  const ids = new Set(state.search.deals.map((d) => d.id));
  return list.filter((d) => ids.has(d.id));
}
const ICON_PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';
const showOnMapHtml = (id: string, label: string, pinned: boolean, why: string) => pinned
  ? `<button type="button" class="gv-act" data-gv-map="${esc(id)}" aria-label="Show ${esc(label)} on the map" title="Show on Map">${ICON_PIN}</button>`
  : `<span class="gv-nopin" id="np-${esc(id.replace(/[^\w-]/g, '_'))}" title="${esc(why)}">No pin</span><button type="button" class="gv-act" disabled aria-label="Show on Map is unavailable: ${esc(why)}" aria-describedby="np-${esc(id.replace(/[^\w-]/g, '_'))}">${ICON_PIN}</button>`;
function searchChip() {
  return state.search ? `<span class="gv-chip-search">Search: ${esc(state.search.label)}<button type="button" data-gv-clear-search aria-label="Clear the search">✕</button></span>` : '';
}
function initGrids() {
  const main = document.querySelector('main')!;
  dealGrid = createGrid<DealRow>({
    key: 'deals', title: 'Deal Map', noun: ['deal', 'deals'],
    columns: () => dealColumns(gridCtx()), defaults: DEAL_DEFAULTS,
    rowId: (r) => r.d.id, rows: () => dealRows(gridDeals(), gridCtx()), selected: () => state.deal,
    filtersHtml: () => {
      const view = currentDealView(); const leads = [...new Set(data.deals.filter(isRgDeal).map(leadOf))].sort();
      const n = (id: string) => { const v = DEAL_VIEWS.find((x) => x.id === id)!; return data.deals.filter((d) => v.statuses.includes(d.status) && (!state.leads || state.leads.has(leadOf(d)))).length; };
      return `<div class="seg deal-views" role="radiogroup" aria-label="Deal Map view">${DEAL_VIEWS.map((v) => `<button type="button" role="radio" data-action="deal-view" data-view="${v.id}" aria-checked="${view === v.id}">${v.label} <span class="count">${n(v.id)}</span></button>`).join('')}</div>
        ${leads.length > 1 ? `<div class="chips lead-chips" role="group" aria-label="Filter by lead source"><span class="chips-label">Lead source</span>${leads.map((l) => `<button type="button" class="chip" data-action="lead" data-lead="${esc(l)}" aria-pressed="${!state.leads || state.leads.has(l)}">${esc(l)}</button>`).join('')}</div>` : ''}
        ${dealZipSelect()}
        ${view ? '' : `<span class="muted small">Statuses: ${STATUS_ORDER.filter((s) => state.statuses.has(s)).map((s) => STATUS[s].label).join(', ')}</span>`}${searchChip()}`;
    },
    filterNote: () => 'Same records and filters as the Deal Map. Moving the map does not change this list.',
    getFilters: () => ({ statuses: STATUS_ORDER.filter((s) => state.statuses.has(s)), leads: state.leads ? [...state.leads] : null, zips: [...state.dealZips], adv: adv.deals }),
    setFilters: (f) => {
      const x = f as { statuses?: string[]; leads?: string[] | null; zip?: string | null; zips?: string[]; adv?: FState };
      state.dealZips = Array.isArray(x.zips) ? x.zips.map(String) : x.zip ? [x.zip] : [];
      adv.deals = reopenAdv(dealFilterDefs(), x.adv); saveAdv();
      const st = (x.statuses ?? []).filter((s): s is DealStatus => (STATUS_ORDER as string[]).includes(s));
      state.statuses = new Set(st.length ? st : STATUS_ORDER); state.leads = x.leads?.length ? new Set(x.leads) : null;
      if (state.deal && !visibleDeals().some((d) => d.id === state.deal)) state.deal = null;
      dealLayer.setDeals(visibleDeals()); syncUrl(); renderLegend(); renderPanel({ animateFrom: true });
      return reopenNote;
    },
    filters: { defs: () => dealFilterDefs(), state: () => adv.deals, set: (id, v) => setGridFilter('deals', id, v), clear: () => clearGridFilters('deals') },
    addressHtml: (r) => showOnMapHtml(r.d.id, r.d.address, Number.isFinite(r.d.lon) && Number.isFinite(r.d.lat), 'This deal has no map location.'),
    onClick: (el) => gridClick(el), toast,
    onChange: (el) => { if (el.matches('[data-deal-zip]')) { setDealZip((el as HTMLSelectElement).value); return true; } return false; },
    exportName: () => `rg-deal-map-spreadsheet-${new Date().toISOString().slice(0, 10)}.csv`,
  }, main);
  offerGrid = createGrid<OfferRow>({
    key: 'offers', title: 'Offer Map', noun: ['property', 'properties'],
    columns: () => offerColumns(gridCtx()), defaults: OFFER_DEFAULTS,
    rowId: (r) => r.id, rows: () => offerGridRows(),
    selected: () => state.comp ?? (workset?.subject?.propertyId && state.subjectOpen ? `PROP:${workset.subject.propertyId}` : null),
    filtersHtml: () => {
      const v = state.mapView; const nFilters = [v.priceMin != null || v.priceMax != null, v.bedsMin != null, v.bathsMin != null, v.sqftMin != null || v.sqftMax != null, v.tiers.length > 0, v.days > 0, v.types.length > 0, v.offerStatuses.length > 0, v.only].filter(Boolean).length;
      const src = data.live ? `<div class="chips" role="group" aria-label="Record sources (same as the map)"><span class="chips-label">Sources</span>${COMP_SOURCES.map((s) => `<button type="button" class="chip" data-action="comp-source" data-src="${s}" aria-pressed="${state.compSources.has(s)}"><span class="dot" style="--c:${COMP_COLOR[s]}"></span>${COMP_SOURCE_LABEL[s]}</button>`).join('')}</div>` : '';
      const extra = `<div class="chips" role="group" aria-label="Also list"><span class="chips-label">Also list</span><button type="button" class="chip" data-gv-extra="saved" aria-pressed="${gridExtras.saved}">Saved properties</button><button type="button" class="chip" data-gv-extra="offerOnly" aria-pressed="${gridExtras.offerOnly}">Offer Log addresses</button></div>`;
      return `${src}${extra}${data.live ? `<button type="button" class="btn ghost sm" data-gv-layers aria-expanded="${state.panel === 'mapview'}">Layers filters${nFilters ? ` (${nFilters})` : ''}</button>` : ''}${searchChip()}`;
    },
    filterNote: () => `Same records and Layers filters as the Offer Map (Layers on/off switches change only what the map draws). Moving the map does not change this list.${!state.mapView.props && data.live ? ' Property Pins are hidden on the map right now; their records are still listed here.' : ''}`,
    getFilters: () => ({ mapView: state.mapView, sources: [...state.compSources], extras: gridExtras, adv: adv.offers }),
    setFilters: (f) => {
      const x = f as { mapView?: MapView; sources?: SourceId[]; extras?: typeof gridExtras; adv?: FState };
      adv.offers = reopenAdv(offerFilterDefs(), x.adv); saveAdv();
      if (x.mapView) state.mapView = { ...DEFAULT_VIEW, ...x.mapView };
      if (x.sources) state.compSources = new Set(x.sources.filter((s) => (COMP_SOURCES as string[]).includes(s)));
      if (x.extras) { gridExtras = { saved: x.extras.saved !== false, offerOnly: x.extras.offerOnly !== false }; saveGridExtras(); }
      syncUrl(); applyMapView();
      renderPanel({ animateFrom: true });
      return reopenNote;
    },
    filters: { defs: () => offerFilterDefs(), state: () => adv.offers, set: (id, v) => setGridFilter('offers', id, v), clear: () => clearGridFilters('offers') },
    addressHtml: (r) => showOnMapHtml(r.id, r.address, r.lon != null && r.lat != null, r.comp?.geocode?.status ? `The address could not be placed on the map (${r.comp.geocode.status}). Fix the pin from the record.` : 'This record has no map location.'),
    onClick: (el) => gridClick(el), toast,
    exportName: () => `rg-offer-map-spreadsheet-${new Date().toISOString().slice(0, 10)}.csv`,
  }, main);
}
function saveGridExtras() { try { localStorage.setItem(GRID_EXTRAS_KEY, JSON.stringify(gridExtras)); } catch { /* ignore */ } }
function offerGridRows(): OfferRow[] { return applyFilters(offerFilterDefs(), adv.offers, offerBaseRows(true)); }
/** Offer Map rows with the map's own filters (and the toolbar search when asked), before the Spreadsheet filters. */
function offerBaseRows(withSearch: boolean): OfferRow[] {
  const v = state.mapView; const ix = mapLists();
  const sz = searchZip(); const sst = searchStreet();
  const sComps = state.search && withSearch ? new Set(state.search.comps.map((c) => c.id)) : null;
  const textOk = (address: string | null | undefined, zip: string | null | undefined) => !state.search || !withSearch || (sz ? zip === sz : (address ?? '').toLowerCase().includes(sst));
  const fake = (p: PropertyRecord): Comp => ({ id: p.id, address: p.address, street: '', city: '', zip: p.zip, lon: p.lon, lat: p.lat, tier: (p.work?.tier as Tier | null) ?? null, soldPrice: null, arv: null, soldDate: null, observedDate: (p.updatedAt ?? p.createdAt).slice(0, 10),
    sqft: Number(p.details?.sqft) || null, beds: Number(p.details?.beds) || null, baths: Number(p.details?.baths) || null, yearBuilt: Number(p.details?.yearBuilt) || null, propertyType: (p.details?.propertyType as string) ?? null, source: 'saved' });
  return offerRows(gridCtx(), {
    comp: (c) => compVisible(c) && (!data.live || propPasses(c, v)) && (!v.only || compInLists(c, ix)) && (!sComps || sComps.has(c.id)),
    prop: (p) => propPasses(fake(p), v) && (!v.only || ix.propIds.has(p.id)) && textOk(p.address, p.zip),
    offer: (o) => (!v.offerStatuses.length || v.offerStatuses.includes(o.status)) && (!v.only || offerInLists(o, ix)) && textOk(o.address, o.zip),
    saved: gridExtras.saved, offerOnly: gridExtras.offerOnly, groupOf: (c) => groupOf(c), selected: state.comp,
  });
}
/** Grid row actions and filter chips. Returns true when handled. */
function gridClick(el: HTMLElement): boolean {
  const t = el.closest<HTMLElement>('[data-action],[data-gv-open],[data-gv-map],[data-gv-offer],[data-gv-offers],[data-gv-clear-search],[data-gv-extra],[data-gv-layers]');
  if (!t) return false;
  if (t.dataset.action === 'deal-view') { setDealView(t.dataset.view!); return true; }
  if (t.dataset.action === 'lead') { toggleLead(t.dataset.lead!); return true; }
  if (t.dataset.action === 'comp-source') { toggleCompSource(t.dataset.src as SourceId); return true; }
  if (t.hasAttribute('data-gv-clear-search')) { clearSearch(); (document.getElementById('search') as HTMLInputElement | null)?.focus(); return true; }
  if (t.dataset.gvExtra) { const k2 = t.dataset.gvExtra as keyof typeof gridExtras; gridExtras = { ...gridExtras, [k2]: !gridExtras[k2] }; saveGridExtras(); scheduleGrid(); return true; }
  if (t.hasAttribute('data-gv-layers')) { openLayers(); return true; }
  if (t.dataset.gvOffer) { void reloadAndApply('offers').then(() => openOfferDialog(t.dataset.gvOffer!), () => openOfferDialog(t.dataset.gvOffer!)); return true; }
  if (t.dataset.gvOffers != null) { openOfferHistory(t.dataset.gvOffers); return true; }
  const openId = t.dataset.gvOpen; const mapId = t.dataset.gvMap;
  if (openId || mapId) { gridRecord((openId ?? mapId)!, !!mapId); return true; }
  return false;
}
/** Every Offer Log entry for one address, in the Offer Log (no offer is started). */
function openOfferHistory(address: string) {
  state.offerFilter = { ...EMPTY_OFFER_FILTER, q: address.split(',')[0] }; saveOfferFilter();
  openDock('offers'); void reloadAndApply('offers', 'estimates').then(() => refreshDock(), () => refreshDock());
}
/** Open a grid row's record: in its drawer over the grid (Open), or on the map (Show on Map, filters kept). */
function gridRecord(id: string, onMap: boolean) {
  if (state.mode === 'deals') {
    const d = data.deals.find((x) => x.id === id); if (!d) return;
    if (onMap) { setDisplay('map'); selectDeal(d.id, { fly: true }); } else selectDeal(d.id);
    return;
  }
  if (id.startsWith('PROP:')) {
    const p = store.properties.find((x) => x.id === id.slice(5)); if (!p) return;
    if (onMap) setDisplay('map');
    openProperty(p); return;
  }
  if (id.startsWith('OFR:')) {
    const o = store.offers.find((x) => x.id === id.slice(4)); if (!o) return;
    if (onMap && o.lon != null && o.lat != null) { setDisplay('map'); setSearchHits([[o.lon, o.lat]]); fly(map, { center: [o.lon, o.lat], zoom: Math.max(map.getZoom(), 16) }); }
    openOfferDialog(o.id); return;
  }
  const c = data.comps.find((x) => x.id === id); if (!c) return;
  if (onMap) { setDisplay('map'); selectComp(c.id, { fly: true }); return; }
  if (data.live) selectLiveComp(c.id); else selectComp(c.id);
}
function scheduleGrid() {
  if (!gridOn() || gridQueued) return;
  gridQueued = requestAnimationFrame(() => { gridQueued = 0; activeGrid()?.render(); });
}
/** Body classes and which grid is visible; the side panel shows over the grid only while a record is open. */
function syncGridChrome() {
  const on = gridOn();
  document.body.classList.toggle('display-grid', on);
  const record = on && (selectionActive() || (state.mode === 'deals' ? !!state.deal || (state.subjectOpen && !!workset?.subject)
    : !!state.comp || !!state.panel || (state.subjectOpen && !!workset?.subject)));
  document.body.classList.toggle('grid-record', !!record);
  if (dealGrid) dealGrid.root.hidden = !(on && state.mode === 'deals');
  if (offerGrid) offerGrid.root.hidden = !(on && state.mode === 'offers');
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-display]')) { const on2 = b.dataset.display === state.display; b.setAttribute('aria-checked', String(on2)); b.tabIndex = on2 ? 0 : -1; }
}
let viewsLoaded = false;
function setDisplay(d: 'map' | 'grid', opts: { remember?: boolean } = {}) {
  const was = state.display; state.display = d;
  if (opts.remember !== false) { try { localStorage.setItem(DISPLAY_KEY, d === 'grid' ? 'spreadsheet' : 'map'); } catch { /* ignore */ } }
  syncGridChrome(); syncUrl();
  if (d === 'grid') {
    if (!viewsLoaded) { viewsLoaded = true; void Promise.all([dealGrid?.reloadViews(), offerGrid?.reloadViews()]).then(() => scheduleGrid()); }
    activeGrid()?.render();
  } else if (was === 'grid') { map.resize(); renderLegend(); }
}
function wireDisplayToggle() {
  const group = document.querySelector<HTMLElement>('.display-toggle'); if (!group) return;
  group.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-display]'); if (b) setDisplay(b.dataset.display as 'map' | 'grid'); });
  group.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault(); const next = state.display === 'map' ? 'grid' : 'map'; setDisplay(next);
    group.querySelector<HTMLButtonElement>(`[data-display="${next}"]`)?.focus();
  });
}

// ---------------------------------------------------------------- Spreadsheet filters (shared with the map)
// Deal status, lead source and ZIP (Deal Map) and property type, beds, baths, square feet and rehab level (Offer Map
// Layers) are the map's own filters: the Filters drawer changes the same state. The others are kept in `adv`.
let reopenNote = '';
function saveAdv() { try { localStorage.setItem(ADV_KEY, JSON.stringify(adv)); } catch { /* private mode: this visit only */ } }
/** Filters from a saved view, re-checked against what this person may use now (financial filters need access). */
function reopenAdv<R>(defs: FDef<R>[], raw: unknown): FState {
  const st = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as FState : {};
  const own = Object.fromEntries(Object.entries(st).filter(([k]) => defs.some((d) => d.id === k && !d.ext)));
  const ok = permitted(defs, own);
  const dropped = Object.keys(own).filter((k) => !(k in ok)).map((k) => defs.find((d) => d.id === k)?.label ?? k);
  reopenNote = dropped.length ? `Not applied: ${dropped.join(', ')}. These filters need financial access.` : '';
  return ok;
}
const cfgOf = (b: number | null | undefined, ba: number | null | undefined) => (b == null || ba == null ? null : `${b}|${ba}`);
const cfgLabel = (v: string) => { const [b, ba] = v.split('|'); return `${b} bed / ${ba} bath`; };
const cfgOrder = (vals: { value: string; label: string; count?: number }[]) => vals.sort((x, y) => { const [a1, a2] = x.value.split('|').map(Number); const [b1, b2] = y.value.split('|').map(Number); return a1 - b1 || a2 - b2; });
const rangeOf = (min: number | null, max: number | null): RangeVal | null => (min == null && max == null ? null : { min, max });
function dealFilterDefs(): FDef<DealRow>[] {
  const ctx = gridCtx(); const R = ctx.financials ? null : RESTRICTED;
  let rows: DealRow[] | null = null; const all = () => (rows ??= dealRows(data.deals, ctx));
  const opts = (get: (r: DealRow) => string | number | null | undefined, label?: (v: string) => string, order?: string[]) => () => countOptions(all(), get, label, order);
  const closed = (r: DealRow) => r.d.status === 'closed';
  return [
    { id: 'propertyType', label: 'Property type', group: 'Property', type: 'multi', none: true, get: (r) => r.d.propertyType || null, options: opts((r) => r.d.propertyType || null) },
    { id: 'beds', label: 'Bedrooms', group: 'Property', type: 'range', unit: 'number', none: true, get: (r) => r.d.beds },
    { id: 'baths', label: 'Bathrooms', group: 'Property', type: 'range', unit: 'number', none: true, get: (r) => r.d.baths },
    { id: 'config', label: 'Bed / bath', group: 'Property', type: 'multi', none: true, note: 'Exact bedroom and bathroom counts together, e.g. 3 bed / 2 bath.', get: (r) => cfgOf(r.d.beds, r.d.baths), options: () => cfgOrder(countOptions(all(), (r) => cfgOf(r.d.beds, r.d.baths), cfgLabel)) },
    { id: 'sqft', label: 'Square feet', group: 'Property', type: 'range', unit: 'number', none: true, get: (r) => r.d.sqft },
    { id: 'tier', label: 'Rehab level', group: 'Property', type: 'multi', none: true, get: (r) => r.d.tier ?? null, options: opts((r) => r.d.tier ?? null, (v) => TIER_LABEL[v as Tier] ?? v, ['light', 'medium', 'heavy']) },
    { id: 'zip', label: 'ZIP', group: 'Property', type: 'multi', options: opts((r) => r.d.zip || null), ext: { read: () => (state.dealZips.length ? [...state.dealZips] : null), write: (v) => { state.dealZips = (v as MultiVal | null) ?? []; } } },
    { id: 'zone', label: 'Offer Zone', group: 'Property', type: 'multi', none: true, note: 'The Offer Zone for the deal’s ZIP.', get: (r) => r.d.zone || null, options: opts((r) => r.d.zone || null) },
    { id: 'status', label: 'Deal status', group: 'Deal', type: 'multi', options: () => STATUS_ORDER.map((s) => ({ value: s, label: STATUS[s].label, count: data.deals.filter((d) => d.status === s).length })), ext: { read: () => (state.statuses.size < STATUS_ORDER.length ? STATUS_ORDER.filter((s) => state.statuses.has(s)) : null), write: (v) => { const l = ((v as MultiVal | null) ?? []).filter((s): s is DealStatus => (STATUS_ORDER as string[]).includes(s)); state.statuses = new Set(l.length ? l : STATUS_ORDER); } } },
    { id: 'dealType', label: 'Standard / JV', group: 'Deal', type: 'multi', none: true, note: 'Closing classification on the RG transaction.', get: (r) => r.d.classification ?? null, options: () => countOptions(all(), (r) => r.d.classification ?? null, (v) => (v === 'jv' ? 'JV' : v === 'standard' ? 'Standard' : v), ['standard', 'jv']) },
    { id: 'lead', label: 'Lead source', group: 'Deal', type: 'multi', options: opts((r) => leadOf(r.d)), ext: { read: () => (state.leads ? [...state.leads] : null), write: (v) => { const l = (v as MultiVal | null) ?? []; state.leads = l.length ? new Set(l) : null; } } },
    { id: 'rep', label: 'Assigned rep', group: 'Deal', type: 'multi', unmapped: UNMAPPED.rep },
    { id: 'contractDate', label: 'Contract date', group: 'Deal', type: 'date', none: true, get: (r) => r.d.contractDate },
    { id: 'closeDate', label: 'Closed date', group: 'Deal', type: 'date', none: true, note: 'The recorded closing date on the deal (closed deals).', get: (r) => r.d.closeDate ?? null },
    { id: 'daysToClose', label: 'Days to Close', group: 'Deal', type: 'range', unit: 'days', none: true, note: 'Calendar days from contract date to closing date (closed deals).', get: (r) => (closed(r) ? daysToClose(r.d.contractDate, r.d.closeDate ?? null) : null) },
    { id: 'contractPrice', label: 'RG contract price', group: 'Deal', type: 'range', unit: 'money', none: true, get: (r) => r.d.contractPrice },
    { id: 'dispoPrice', label: 'Final dispo price', group: 'Deal', type: 'range', unit: 'money', none: true, note: 'Dispo (buyer) price on the deal record.', get: (r) => r.d.askingPrice },
    { id: 'spread', label: 'Deal spread', group: 'Financial', type: 'range', unit: 'money', restricted: R, note: 'Final dispo price minus RG contract price, when both are recorded.', get: (r) => (r.d.askingPrice != null && r.d.contractPrice != null ? r.d.askingPrice - r.d.contractPrice : null) },
    { id: 'assignmentFee', label: 'Assignment fee (recorded)', group: 'Financial', type: 'range', unit: 'money', none: true, restricted: R, note: 'Total assignment fee recorded on closed deals.', get: (r) => (closed(r) ? r.d.assignmentFee : null) },
    { id: 'jvShare', label: 'JV partner share', group: 'Financial', type: 'range', unit: 'money', none: true, restricted: R, note: 'Partner share recorded on JV closings.', get: (r) => r.d.jvPartnerFee ?? null },
  ];
}
function offerFilterDefs(): FDef<OfferRow>[] {
  const ctx = gridCtx(); const V = offerRowValues;
  let rows: OfferRow[] | null = null; const all = () => (rows ??= offerBaseRows(false));
  const mv = (patch: Partial<MapView>) => { state.mapView = { ...state.mapView, ...patch }; };
  const rng = (lo: 'bedsMin' | 'bathsMin' | 'sqftMin', hi: 'bedsMax' | 'bathsMax' | 'sqftMax') => ({ read: () => rangeOf(state.mapView[lo], state.mapView[hi]), write: (v: FVal | null) => { const r = v as RangeVal | null; mv({ [lo]: r?.min ?? null, [hi]: r?.max ?? null } as Partial<MapView>); } });
  const ceilOf = (r: OfferRow) => ctx.ceiling(r.zip, V.tier(r))?.high ?? null;
  return [
    { id: 'propertyType', label: 'Property type', group: 'Property', type: 'multi', note: 'Same as Layers › Property type (from the record’s property type and description).', options: () => (Object.keys(TYPE_TEXT) as PropType[]).map((t) => ({ value: t, label: TYPE_TEXT[t] })), ext: { read: () => (state.mapView.types.length ? [...state.mapView.types] : null), write: (v) => mv({ types: ((v as MultiVal | null) ?? []) as PropType[] }) } },
    { id: 'beds', label: 'Bedrooms', group: 'Property', type: 'range', unit: 'number', note: 'Same as Layers › Beds.', ext: rng('bedsMin', 'bedsMax') },
    { id: 'baths', label: 'Bathrooms', group: 'Property', type: 'range', unit: 'number', note: 'Same as Layers › Baths.', ext: rng('bathsMin', 'bathsMax') },
    { id: 'config', label: 'Bed / bath', group: 'Property', type: 'multi', none: true, note: 'Exact bedroom and bathroom counts together (saved property details, else the source record).', get: (r) => cfgOf(V.detail(r, 'beds'), V.detail(r, 'baths')), options: () => cfgOrder(countOptions(all(), (r) => cfgOf(V.detail(r, 'beds'), V.detail(r, 'baths')), cfgLabel)) },
    { id: 'sqft', label: 'Square feet', group: 'Property', type: 'range', unit: 'number', note: 'Same as Layers › Square feet.', ext: rng('sqftMin', 'sqftMax') },
    { id: 'tier', label: 'Rehab level', group: 'Property', type: 'multi', note: 'Same as Layers › Rehab level.', options: () => [['light', 'Light'], ['medium', 'Medium'], ['heavy', 'Heavy'], ['unknown', 'Not recorded']].map(([value, label]) => ({ value, label })), ext: { read: () => (state.mapView.tiers.length ? [...state.mapView.tiers] : null), write: (v) => mv({ tiers: (v as MultiVal | null) ?? [] }) } },
    { id: 'zip', label: 'ZIP', group: 'Property', type: 'multi', none: true, get: (r) => r.zip, options: () => countOptions(all(), (r) => r.zip) },
    { id: 'zone', label: 'Offer Zone', group: 'Property', type: 'multi', none: true, note: 'The Offer Zone for the record’s ZIP.', get: (r) => (r.zip ? data.zones[r.zip]?.name ?? null : null), options: () => countOptions(all(), (r) => (r.zip ? data.zones[r.zip]?.name ?? null : null)) },
    { id: 'source', label: 'Source', group: 'Pricing and offers', type: 'multi', note: 'Map record sources (same as the Sources chips). Saved properties and Offer Log addresses follow “Also list”.', options: () => COMP_SOURCES.map((s) => ({ value: s, label: COMP_SOURCE_LABEL[s] })), ext: { read: () => (state.compSources.size < COMP_SOURCES.length ? COMP_SOURCES.filter((s) => state.compSources.has(s)) : null), write: (v) => { const l = ((v as MultiVal | null) ?? []).filter((s): s is SourceId => (COMP_SOURCES as string[]).includes(s)); state.compSources = new Set(l.length ? l : COMP_SOURCES); } } },
    { id: 'listedPrice', label: 'Listed price', group: 'Pricing and offers', type: 'range', unit: 'money', none: true, note: 'Posted price on Atlas and USA Property Hunters listings (not the seller’s asking price; RG closings have none).', get: V.listedPrice },
    { id: 'asking', label: 'Seller asking price', group: 'Pricing and offers', type: 'range', unmapped: UNMAPPED.asking },
    { id: 'arv', label: 'ARV', group: 'Pricing and offers', type: 'range', unit: 'money', none: true, note: 'ARV stated on the source record.', get: (r) => r.comp?.arv ?? null },
    { id: 'repairs', label: 'Estimated repairs', group: 'Pricing and offers', type: 'range', unit: 'money', none: true, ends: true, note: 'The saved repair estimate is a low–high range. Choose whether min and max compare its low end or its high end.', get: (r) => { const g = V.repairs(r); return g ? [g.low ?? null, g.high ?? null] : null; } },
    { id: 'ceiling', label: 'Offer ceiling', group: 'Pricing and offers', type: 'range', unit: 'money', none: true, note: 'Top of the zone’s offer range for the record’s rehab level (approved range, else the Draft band).', get: ceilOf },
    { id: 'hasOffers', label: 'Has offer history', group: 'Pricing and offers', type: 'multi', get: (r) => (r.offers.length ? 'yes' : 'no'), options: () => [{ value: 'yes', label: 'Has offers' }, { value: 'no', label: 'No offers' }] },
    { id: 'latestStatus', label: 'Latest offer status', group: 'Pricing and offers', type: 'multi', none: true, note: 'Status of the newest Offer Log entry. “Not recorded” = no offer logged.', get: (r) => r.offers[0]?.status ?? null, options: () => LOG_STATUSES.map((s) => ({ value: s, label: OFFER_STATUS_LABEL[s] ?? s })) },
    { id: 'latestDate', label: 'Latest offer date', group: 'Pricing and offers', type: 'date', none: true, note: 'When the newest offer was sent (else logged).', get: V.latestAt },
    { id: 'latestAmount', label: 'Latest offer amount', group: 'Pricing and offers', type: 'range', unit: 'money', none: true, note: 'Amount on the newest Offer Log entry.', get: (r) => r.offers[0]?.amount ?? null },
  ];
}
/** Change one filter from the Filters drawer, a chip or the map legend, then redraw the map and the spreadsheet. */
function setGridFilter(m: 'deals' | 'offers', id: string, v: FVal | null) {
  const defs = m === 'deals' ? dealFilterDefs() : offerFilterDefs();
  const d = (defs as FDef<unknown>[]).find((x) => x.id === id); if (!d) return;
  if (d.ext) d.ext.write(v);
  else { const st = { ...adv[m] }; if (v && isActive(v) || (v && !Array.isArray(v) && 'preset' in v && v.preset === 'custom')) st[id] = v; else delete st[id]; adv[m] = st; saveAdv(); }
  refreshFiltered(m);
}
function clearGridFilters(m: 'deals' | 'offers', fromMap = false) {
  if (m === 'deals') { state.statuses = new Set(STATUS_ORDER); state.leads = null; state.dealZips = []; }
  else { state.mapView = { ...state.mapView, types: [], bedsMin: null, bedsMax: null, bathsMin: null, bathsMax: null, sqftMin: null, sqftMax: null, tiers: [] }; state.compSources = new Set(COMP_SOURCES); }
  adv[m] = {}; saveAdv(); refreshFiltered(m);
  if (fromMap) toast(`${m === 'deals' ? 'Deal Map' : 'Offer Map'} filters cleared.`);
}
function refreshFiltered(m: 'deals' | 'offers') {
  if (m === 'deals') {
    if (state.deal && !visibleDeals().some((d) => d.id === state.deal)) { state.deal = null; dealLayer.setSelected(null); }
    dealLayer.setDeals(visibleDeals()); syncUrl(); renderLegend(); renderPanel({ animateFrom: true });
  } else { syncUrl(); applyMapView(); scheduleGrid(); }
  scheduleGrid();
}
function refreshOfferPass() {
  if (state.mode !== 'offers' || !data?.live) { offerPass = null; return; }
  const defs = offerFilterDefs();
  if (!activeDefs(defs.filter((d) => !d.ext), adv.offers).length) { offerPass = null; return; }
  const ok = applyFilters(defs, adv.offers, offerBaseRows(false));
  offerPass = { comps: new Set(ok.flatMap((r) => (r.comp ? groupOf(r.comp)?.ids ?? [r.comp.id] : []))), offers: new Set(ok.flatMap((r) => r.offers.map((o) => o.id))) };
}
/** On the map: the Spreadsheet filters that are not the map's own controls, with Remove and Clear. */
function advLegendHtml(m: 'deals' | 'offers') {
  if (!data?.live && m === 'offers') return '';
  const defs = (m === 'deals' ? dealFilterDefs() : offerFilterDefs()) as FDef<unknown>[];
  const act = activeDefs(defs.filter((d) => !d.ext), adv[m]); if (!act.length) return '';
  return `<div class="adv-key" role="group" aria-label="Spreadsheet filters on this map"><div class="legend-title sub">Filters <span class="count">${act.length}</span></div>
    <ul class="adv-chips">${act.map((d) => { const t = chipText(d, valueOf(d, adv[m])!); return `<li><span title="${esc(t)}">${esc(t)}</span><button type="button" data-adv-remove="${d.id}" aria-label="Remove filter ${esc(t)}">✕</button></li>`; }).join('')}</ul>
    <div class="adv-acts"><button type="button" class="btn quiet sm" data-adv-grid>Edit filters</button><button type="button" class="btn quiet sm" data-adv-clear>Clear Filters</button></div></div>`;
}
void NONE;
