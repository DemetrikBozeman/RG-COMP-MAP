// Layers: choose what the Offer Map shows (toolbar Layers button, right sidebar). Property dots can be filtered (source, price, beds,
// baths, size, rehab level, date, type); offers from the offers log can be shown by status; saved lists
// can be drawn on the map (hollow rings, one color per list); and the map can be limited to the
// properties in the chosen lists. Map filters only change what is drawn: zone pricing evidence and
// reports are never filtered by them. The choice is remembered in this browser.
import type { Map as MLMap, GeoJSONSource } from 'maplibre-gl';
import { esc, k, COMP_SOURCES, COMP_SOURCE_LABEL, COMP_COLOR, compSource, type Comp, type SourceId } from './data';
import type { OfferRecord, PropertyRecord, ListRecord, ListEntryRecord } from './api';
import { compDate } from './requirements';
import { OFFER_STATUS_LABEL } from './history';
import { OFFER_COLOR } from './offers-log';
import { FONT_BOLD } from './basemap';

export type PropType = 'single' | 'multi' | 'manufactured' | 'other';
export interface MapView {
  props: boolean; priceMin: number | null; priceMax: number | null; bedsMin: number | null; bathsMin: number | null;
  /** Upper bounds, set from the Spreadsheet Filters (Layers offers "at least" steps). */
  bedsMax: number | null; bathsMax: number | null;
  sqftMin: number | null; sqftMax: number | null; tiers: string[]; days: number; types: PropType[];
  offerStatuses: string[]; lists: string[]; only: boolean;
  /** Layer switches: Saved Lists rings and Offer Zones (Property Pins is props; Offer Activity is the offers layer). */
  listsOn: boolean; zones: boolean; zoneKinds: ('range' | 'none')[];
}
export const OFFER_STATUSES = ['draft', 'recorded', 'sent', 'countered', 'accepted', 'declined', 'withdrawn', 'closed'];
const TIERS = ['light', 'medium', 'heavy', 'unknown'];
const TIER_TEXT: Record<string, string> = { light: 'Light', medium: 'Medium', heavy: 'Heavy', unknown: 'Not set' };
export const TYPE_TEXT: Record<PropType, string> = { single: 'Single family', multi: 'Multi-family', manufactured: 'Manufactured', other: 'Other / unknown' };
const DAYS: [number, string][] = [[0, 'Any time'], [90, '90 days'], [180, '6 months'], [365, '1 year'], [730, '2 years']];
/** Ring colors for lists on the map, in a fixed order (at most three lists at once), one set per basemap so every ring
 * reads on both. Shape (a hollow ring) and the legend name carry identity too; never white (invisible on the light map). */
export const LIST_COLORS = { dark: ['#a3e635', '#fb923c', '#60a5fa'], light: ['#4d7c0f', '#c2410c', '#1d4ed8'] };
export const listColors = (light: boolean) => (light ? LIST_COLORS.light : LIST_COLORS.dark);
export const MAX_MAP_LISTS = 3;

export const DEFAULT_VIEW: MapView = { props: true, priceMin: null, priceMax: null, bedsMin: null, bathsMin: null, bedsMax: null, bathsMax: null, sqftMin: null, sqftMax: null, tiers: [], days: 0, types: [], offerStatuses: [], lists: [], only: false, listsOn: true, zones: true, zoneKinds: [] };
const KEY = 'rgmaps.mapView';
export function loadView(): MapView {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? 'null'); return v && typeof v === 'object' ? { ...DEFAULT_VIEW, ...v } : { ...DEFAULT_VIEW }; } catch { return { ...DEFAULT_VIEW }; }
}
export function saveView(v: MapView) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private mode: kept for this visit only */ } }

export function propType(c: Comp): PropType {
  const t = `${c.propertyType ?? ''} ${c.summary ?? ''}`.toLowerCase();
  if (/duplex|triplex|fourplex|quadplex|multi|\bunits?\b|apartment/.test(t)) return 'multi';
  if (/manufactured|mobile/.test(t)) return 'manufactured';
  if (/single|sfr|house|ranch|cottage|bungalow/.test(t)) return 'single';
  return 'other';
}
const priceOf = (c: Comp) => (c.dealId ? c.dispoPrice ?? c.soldPrice : c.price ?? c.soldPrice) ?? null;
/** Whether any property-dot filter is set (sources are counted by the caller). */
export const propFiltered = (v: MapView) => v.priceMin != null || v.priceMax != null || v.bedsMin != null || v.bathsMin != null || v.bedsMax != null || v.bathsMax != null || v.sqftMin != null || v.sqftMax != null || v.tiers.length > 0 || v.days > 0 || v.types.length > 0;
export const viewChanged = (v: MapView, allSources: boolean) => !v.props || propFiltered(v) || v.offerStatuses.length > 0 || v.lists.length > 0 || v.only || !allSources || !v.listsOn || !v.zones || v.zoneKinds.length > 0;

/** A property dot passes the filters. A value that is not on file fails a filter that needs it. */
export function propPasses(c: Comp, v: MapView, today = new Date()): boolean {
  const p = priceOf(c);
  if (v.priceMin != null && (p == null || p < v.priceMin)) return false;
  if (v.priceMax != null && (p == null || p > v.priceMax)) return false;
  if (v.bedsMin != null && (c.beds == null || c.beds < v.bedsMin)) return false;
  if (v.bathsMin != null && (c.baths == null || c.baths < v.bathsMin)) return false;
  if (v.bedsMax != null && (c.beds == null || c.beds > v.bedsMax)) return false;
  if (v.bathsMax != null && (c.baths == null || c.baths > v.bathsMax)) return false;
  if (v.sqftMin != null && (c.sqft == null || c.sqft < v.sqftMin)) return false;
  if (v.sqftMax != null && (c.sqft == null || c.sqft > v.sqftMax)) return false;
  if (v.tiers.length && !v.tiers.includes(c.tier ?? 'unknown')) return false;
  if (v.types.length && !v.types.includes(propType(c))) return false;
  if (v.days > 0) { const d = compDate(c).date; if (!d || (today.getTime() - new Date(`${d.slice(0, 10)}T12:00:00`).getTime()) / 864e5 > v.days) return false; }
  return true;
}

const street = (a: string | null | undefined) => (a ?? '').split(',')[0].trim().toLowerCase().replace(/\s+/g, ' ');
export interface ListIndex { props: PropertyRecord[]; byList: Map<string, PropertyRecord[]>; streets: Set<string>; compIds: Set<string>; propIds: Set<string> }
/** The properties in the lists shown on the map. */
export function listIndex(v: MapView, lists: ListRecord[], entries: ListEntryRecord[], properties: PropertyRecord[]): ListIndex {
  const byId = new Map(properties.map((p) => [p.id, p]));
  const byList = new Map<string, PropertyRecord[]>();
  for (const id of v.lists) if (lists.some((l) => l.id === id)) byList.set(id, entries.filter((e) => e.listId === id && !e.removed).map((e) => byId.get(e.propertyId)).filter((p): p is PropertyRecord => !!p));
  const props = [...byList.values()].flat();
  return { props, byList, streets: new Set(props.map((p) => street(p.address))), compIds: new Set(props.flatMap((p) => (p.sources ?? []).filter((s) => s.kind === 'comp' && s.id).map((s) => String(s.id)))), propIds: new Set(props.map((p) => p.id)) };
}
export const compInLists = (c: Comp, ix: ListIndex) => ix.compIds.has(c.id) || ix.streets.has(street(c.address));
export const offerInLists = (o: OfferRecord, ix: ListIndex) => (!!o.propertyId && ix.propIds.has(o.propertyId)) || ix.streets.has(street(o.address));
export function offersShown(offers: OfferRecord[], v: MapView, ix: ListIndex) {
  return offers.filter((o) => (!v.offerStatuses.length || v.offerStatuses.includes(o.status)) && (!v.only || offerInLists(o, ix)));
}

// ---------------------------------------------------------------- map layer for lists
// Hollow rings, one color per list, readable on both basemaps (each theme has its own steps, with a casing in the
// opposite tone). A property in two shown lists gets two concentric rings and one label naming both lists.
export function addMapListLayer(map: MLMap) {
  map.addSource('map-lists', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const r = (extra: number) => ['interpolate', ['linear'], ['zoom'], 9, ['+', 6 + extra, ['*', 4, ['get', 'i']]], 15, ['+', 11 + extra, ['*', 5, ['get', 'i']]]] as unknown as number;
  map.addLayer({ id: 'map-lists-casing', type: 'circle', source: 'map-lists', paint: { 'circle-radius': r(0), 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ['get', 'casing'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 4, 15, 5.5], 'circle-stroke-opacity': 0.85 } });
  map.addLayer({ id: 'map-lists', type: 'circle', source: 'map-lists', paint: {
    'circle-radius': r(0), 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 2, 15, 3],
  } });
  map.addLayer({ id: 'map-lists-label', type: 'symbol', source: 'map-lists', minzoom: 13.5, filter: ['!=', ['get', 'label'], ''], layout: { 'text-field': ['get', 'label'], 'text-font': FONT_BOLD, 'text-size': 10.5, 'text-offset': [0, 1.9], 'text-anchor': 'top', 'text-optional': true },
    paint: { 'text-color': ['get', 'text'], 'text-halo-color': ['get', 'casing'], 'text-halo-width': 1.5 } });
}
export function setMapListLayer(map: MLMap, v: MapView, ix: ListIndex, lists: ListRecord[], visible: boolean, light = false) {
  const src = map.getSource('map-lists') as GeoJSONSource | undefined; if (!src) return;
  const colors = listColors(light);
  const casing = light ? '#ffffff' : '#0b0d10'; const text = light ? '#1f2328' : '#f1f3f6';
  // Every list each property is in (among the shown lists), so a shared property shows every membership. The same
  // address saved as two property records still counts as one place.
  const member = new Map<string, { p: PropertyRecord; idx: number[] }>();
  v.lists.forEach((id, i) => { for (const p of ix.byList.get(id) ?? []) { if (p.lon == null || p.lat == null) continue; const key = `${street(p.address)}|${p.zip ?? ''}`; const m = member.get(key) ?? { p, idx: [] }; if (!m.idx.includes(i)) m.idx.push(i); member.set(key, m); } });
  const features = visible ? [...member.values()].flatMap(({ p, idx }) => idx.map((i, n) => ({ type: 'Feature' as const,
    properties: { id: p.id, i: n, color: colors[i] ?? colors[0], casing, text, label: n === 0 ? idx.map((j) => lists.find((l) => l.id === v.lists[j])?.name ?? '').filter(Boolean).join(' · ') : '' },
    geometry: { type: 'Point' as const, coordinates: [p.lon, p.lat] } }))) : [];
  src.setData({ type: 'FeatureCollection', features });
}

// ---------------------------------------------------------------- Layers (right sidebar)
// A compact list of map layers. Each row: map symbol, label, short status, a settings button (Filters / Manage Lists) and its
// own visibility switch. Visibility and settings are separate: the switch shows or hides the layer, the button opens its
// controls. Settings start collapsed, one layer section open at a time; values are kept when a section collapses or a layer
// is hidden. Map filters only change what is drawn: zone pricing evidence, comp selection and report content never are.
export type LayerId = 'props' | 'offers' | 'lists' | 'zones';
let openLayer: LayerId | null = null;
let moreOpen = false;
let extrasOpen = false;
export const layerOpen = () => openLayer;
export function toggleLayerFilters(id: LayerId) { openLayer = openLayer === id ? null : id; }
export function setLayerOpen(id: LayerId | null) { openLayer = id; }
export function toggleMoreFilters() { moreOpen = !moreOpen; }
export function toggleExtras() { extrasOpen = !extrasOpen; }
/** Opening Layers starts with every section collapsed. */
export function collapseLayers() { openLayer = null; extrasOpen = false; }
export interface ViewCounts { propsShown: number; propsAll: number; offersShown: number; offersAll: number; offersMade: number; zonesShown: number; zonesAll: number }
export interface Overlay { id: string; label: string; on: boolean; note: string; swatch: string }
export interface LayerCtx { sources: Set<SourceId>; lists: ListRecord[]; listCount: (id: string) => number; counts: ViewCounts; live: boolean; offline: boolean; offersOn: boolean; light: boolean; overlays: Overlay[] }
/** Active filters per layer (what the badge and the status line count). */
export function filterCount(id: LayerId, v: MapView, allSources = true) {
  if (id === 'props') return [v.priceMin != null || v.priceMax != null, v.bedsMin != null || v.bedsMax != null, v.bathsMin != null || v.bathsMax != null, v.sqftMin != null || v.sqftMax != null, v.tiers.length > 0, v.types.length > 0, v.days > 0, !allSources].filter(Boolean).length;
  if (id === 'offers') return v.offerStatuses.length ? 1 : 0;
  if (id === 'lists') return v.only ? 1 : 0;
  return v.zoneKinds.length ? 1 : 0;
}
/** Filters under More filters (beds, baths, size, rehab, date). */
const moreCount = (v: MapView) => [v.bedsMin != null || v.bedsMax != null, v.bathsMin != null || v.bathsMax != null, v.sqftMin != null || v.sqftMax != null, v.tiers.length > 0, v.days > 0].filter(Boolean).length;
const chip = (on: boolean, attrs: string, label: string, dot = '') => `<button type="button" class="chip" ${attrs} aria-pressed="${on}">${dot}${label}</button>`;
const num = (name: string, value: number | null, label: string, step: number) => `<label class="mv-num"><span class="sr-only">${label}</span><input type="number" inputmode="numeric" min="0" step="${step}" data-mv="${name}" value="${value ?? ''}" placeholder="${name.endsWith('Min') ? 'Min' : 'Max'}" aria-label="${label}"></label>`;
const stepper = (name: 'bedsMin' | 'bathsMin', v: MapView, opts: number[]) => `<div class="seg mv-seg" role="radiogroup" aria-label="${name === 'bedsMin' ? 'Beds at least' : 'Baths at least'}">${[null, ...opts].map((o) => `<button type="button" role="radio" data-action="mv-set" data-key="${name}" data-val="${o ?? ''}" aria-checked="${v[name] === o}">${o == null ? 'Any' : `${o}+`}</button>`).join('')}</div>`;
const NAMES: Record<LayerId, string> = { props: 'Property Pins', offers: 'Offer Activity', lists: 'Saved Lists', zones: 'Offer Zones' };
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const ICO = (d: string) => `<svg class="ico" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I_FILTER = ICO('<path d="M4 5h16l-6 7.5V19l-4-2v-4.5z"/>');
const I_LIST = ICO('<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>');
const I_CHEV = ICO('<path d="m6 9 6 6 6-6"/>');

/** The status line for each layer: "2 filters · 13 pins", kept short. Also used by the in-place count refresh. */
export function layerStatus(id: LayerId, v: MapView, ctx: LayerCtx) {
  const all = ctx.sources.size === COMP_SOURCES.length; const n = filterCount(id, v, all); const c = ctx.counts;
  const f = n ? `${plural(n, 'filter')} · ` : '';
  if (id === 'props') return v.props ? `${f}${plural(c.propsShown, 'pin')}${n ? ` of ${c.propsAll}` : ''}` : `Hidden${n ? ` · ${plural(n, 'filter')} kept` : ''}`;
  if (id === 'offers') return ctx.offersOn ? `${f}${c.offersShown} drawn · ${plural(c.offersMade, 'Offer Made', 'Offers Made')} of ${c.offersAll} logged` : `Hidden · ${plural(c.offersMade, 'Offer Made', 'Offers Made')} of ${c.offersAll} logged`;
  if (id === 'lists') return !v.listsOn ? `Hidden${v.lists.length ? ` · ${plural(v.lists.length, 'list')} kept` : ''}` : v.lists.length ? `${plural(v.lists.length, 'list')} drawn${v.only ? ' · Focus on' : ''}` : 'No lists chosen';
  return v.zones ? `${f}${c.zonesShown} of ${c.zonesAll} zones` : 'Hidden';
}

function layerRow(id: LayerId, on: boolean, status: string, swatch: string, n: number, body: string) {
  const open = openLayer === id; const lists = id === 'lists';
  return `<section class="layer-row${on ? '' : ' off'}${open ? ' open' : ''}" data-layer="${id}">
    <div class="layer-head">${swatch}<div class="layer-name"><strong>${NAMES[id]}</strong><small>${esc(status)}</small></div>
      <button type="button" class="btn quiet sm layer-cfg" data-action="layer-filters" data-layer="${id}" aria-expanded="${open}" aria-controls="lf-${id}" aria-label="${lists ? 'Manage Lists' : `${NAMES[id]} filters`}${n ? `, ${n} active` : ''}">${lists ? I_LIST : I_FILTER}<span>${lists ? 'Manage Lists' : 'Filters'}</span>${n ? `<span class="badge" aria-hidden="true">${n}</span>` : ''}</button>
      <label class="switch" title="${on ? 'Hide' : 'Show'} ${NAMES[id]}"><input type="checkbox" role="switch" data-layer-toggle="${id}"${on ? ' checked' : ''} aria-label="Show ${NAMES[id]}"><span class="track" aria-hidden="true"></span></label></div>
    <div class="layer-filters" id="lf-${id}"${open ? '' : ' hidden'}>${on ? '' : `<p class="layer-off-note">${NAMES[id]} ${id === 'offers' ? 'is' : 'are'} hidden. Settings are kept for when you show ${id === 'offers' ? 'it' : 'them'} again.</p>`}${body}
      ${n ? `<div class="layer-foot"><button type="button" class="btn quiet sm" data-action="layer-reset" data-layer="${id}">Reset ${lists ? 'list focus' : `${NAMES[id]} filters`}</button></div>` : ''}</div></section>`;
}

export function layersHtml(v: MapView, ctx: LayerCtx) {
  const all = ctx.sources.size === COMP_SOURCES.length;
  const nP = filterCount('props', v, all), nO = filterCount('offers', v), nL = filterCount('lists', v), nZ = filterCount('zones', v);
  const extrasOn = ctx.overlays.filter((o) => o.on).length;
  const changed = nP + nO + nL + nZ > 0 || !v.props || !v.listsOn || !v.zones || v.lists.length > 0 || ctx.offersOn || extrasOn > 0;
  const colors = listColors(ctx.light);
  const nMore = moreCount(v);
  const props = layerRow('props', v.props, layerStatus('props', v, ctx), `<span class="layer-sw dots" aria-hidden="true">${COMP_SOURCES.slice(0, 3).map((s) => `<i style="--c:${COMP_COLOR[s]}"></i>`).join('')}</span>`, nP, `
      <div class="mv-row"><span class="mv-lab">Source</span><div class="chips">${COMP_SOURCES.map((s) => chip(ctx.sources.has(s), `data-action="mv-source" data-source="${s}"`, COMP_SOURCE_LABEL[s], `<span class="dot" style="--c:${COMP_COLOR[s]}"></span>`)).join('')}</div></div>
      <div class="mv-row"><span class="mv-lab">Price</span><div class="mv-range">${num('priceMin', v.priceMin, 'Minimum price', 5000)}<span aria-hidden="true">–</span>${num('priceMax', v.priceMax, 'Maximum price', 5000)}</div></div>
      <div class="mv-row"><span class="mv-lab">Type</span><div class="chips">${(Object.keys(TYPE_TEXT) as PropType[]).map((t) => chip(v.types.includes(t), `data-action="mv-type" data-val="${t}"`, TYPE_TEXT[t])).join('')}</div></div>
      <button type="button" class="btn quiet sm more-toggle" data-action="mv-more" aria-expanded="${moreOpen}" aria-controls="mv-more">${I_CHEV}<span>More filters</span>${nMore ? `<span class="badge" aria-label="${nMore} active">${nMore}</span>` : ''}<small class="muted">Beds, baths, sq ft, rehab, date</small></button>
      <div class="mv-more" id="mv-more"${moreOpen ? '' : ' hidden'}>
        <div class="mv-row"><span class="mv-lab">Beds</span>${stepper('bedsMin', v, [1, 2, 3, 4])}</div>
        <div class="mv-row"><span class="mv-lab">Baths</span>${stepper('bathsMin', v, [1, 2, 3])}</div>
        <div class="mv-row"><span class="mv-lab">Sq ft</span><div class="mv-range">${num('sqftMin', v.sqftMin, 'Minimum square feet', 100)}<span aria-hidden="true">–</span>${num('sqftMax', v.sqftMax, 'Maximum square feet', 100)}</div></div>
        <div class="mv-row"><span class="mv-lab">Rehab</span><div class="chips">${TIERS.map((t) => chip(v.tiers.includes(t), `data-action="mv-tier" data-val="${t}"`, TIER_TEXT[t])).join('')}</div></div>
        <div class="mv-row"><span class="mv-lab">Date</span><div class="seg mv-seg" role="radiogroup" aria-label="Listed or closed within">${DAYS.map(([d, l]) => `<button type="button" role="radio" data-action="mv-set" data-key="days" data-val="${d}" aria-checked="${v.days === d}">${l}</button>`).join('')}</div></div>
      </div>
      <p class="layer-help">A pin missing a filtered value (for example no price on file) is hidden. Map filters never change zone pricing or report content.</p>`);
  const offers = ctx.live ? layerRow('offers', ctx.offersOn, layerStatus('offers', v, ctx), `<span class="layer-sw dots" aria-hidden="true"><i style="--c:${OFFER_COLOR.sent}"></i><i style="--c:${OFFER_COLOR.countered}"></i><i style="--c:${OFFER_COLOR.recorded}"></i></span>`, nO, `
      <div class="mv-row"><span class="mv-lab">Status</span><div class="chips">${chip(!v.offerStatuses.length, 'data-action="mv-offer-all"', 'All statuses')}${OFFER_STATUSES.map((s) => chip(v.offerStatuses.includes(s), `data-action="mv-offer-status" data-val="${s}"`, OFFER_STATUS_LABEL[s] ?? s, `<span class="dot" style="--c:${OFFER_COLOR[s] ?? '#9aa0aa'}"></span>`)).join('')}</div></div>
      <p class="layer-help">Logged offers include drafts and recorded offers. Offers Made counts only offers communicated to the seller.</p>`) : '';
  const full = v.lists.length >= MAX_MAP_LISTS;
  const listRows = ctx.lists.length ? `<ul class="mv-lists">${ctx.lists.map((l) => {
    const i = v.lists.indexOf(l.id); const on = i >= 0; const dis = !on && full;
    return `<li class="mv-list${dis ? ' disabled' : ''}${on ? ' on' : ''}"><label><input type="checkbox" data-mv-list value="${esc(l.id)}"${on ? ' checked' : ''}${dis ? ' disabled' : ''}>
      <span class="ring" style="--c:${on ? colors[i] : 'var(--text-3)'}" aria-hidden="true"></span><span class="mv-list-name">${esc(l.name)}</span><span class="mv-list-n">${ctx.listCount(l.id)}${l.kind === 'team' ? ' · team' : ''}</span></label>
      <button type="button" class="btn quiet sm" data-action="open-list" data-list="${esc(l.id)}" aria-label="Open ${esc(l.name)}">Open</button></li>`;
  }).join('')}</ul>${full ? `<p class="layer-help">Up to ${MAX_MAP_LISTS} lists at once. Untick one to choose another.</p>` : ''}` : '<p class="layer-help">No saved lists yet. Use Save to List on a property, or select properties on the map.</p>';
  const lists = layerRow('lists', v.listsOn, layerStatus('lists', v, ctx), `<span class="layer-sw rings" aria-hidden="true">${colors.map((c) => `<i style="--c:${c}"></i>`).join('')}</span>`, nL, `
      <p class="layer-sub">Show on the map</p>
      ${ctx.offline ? '<p class="layer-help">Saved lists are not available right now.</p>' : listRows}
      <label class="mv-only${v.lists.length ? '' : ' disabled'}"><span class="switch"><input type="checkbox" role="switch" data-mv-toggle="only"${v.only ? ' checked' : ''}${v.lists.length ? '' : ' disabled'} aria-label="Focus the map on these lists"><span class="track" aria-hidden="true"></span></span><span><strong>Focus the map on these lists</strong><small>${v.lists.length ? 'Hides pins and offers outside the chosen lists. Exit focus from the bar on the map.' : 'Choose a list first.'}</small></span></label>`);
  const zones = layerRow('zones', v.zones, layerStatus('zones', v, ctx), '<span class="layer-sw zone" aria-hidden="true"></span>', nZ, `
      <div class="mv-row"><span class="mv-lab">Show</span><div class="chips">${chip(!v.zoneKinds.length, 'data-action="mv-zone-all"', 'All zones')}${chip(v.zoneKinds.includes('range'), 'data-action="mv-zone-kind" data-val="range"', 'With a zone range')}${chip(v.zoneKinds.includes('none'), 'data-action="mv-zone-kind" data-val="none"', 'No zone range yet')}</div></div>
      <p class="layer-help">Hiding zones changes only the map. Zone pricing still applies to the property you are working.</p>`);
  const extras = ctx.overlays.length ? `<section class="layer-extras${extrasOpen ? ' open' : ''}">
    <button type="button" class="extras-toggle" data-action="mv-extras" aria-expanded="${extrasOpen}" aria-controls="mv-extras">${I_CHEV}<span class="layer-name"><strong>Additional layers</strong><small>${extrasOn ? `${extrasOn} of ${ctx.overlays.length} on` : `${ctx.overlays.map((o) => o.label).join(', ')}`}</small></span>${extrasOn ? `<span class="badge" aria-hidden="true">${extrasOn}</span>` : ''}</button>
    <div class="extras-body" id="mv-extras"${extrasOpen ? '' : ' hidden'}>${ctx.overlays.map((o) => `<div class="switch-row">${o.swatch}<span class="layer-name"><strong>${esc(o.label)}</strong><small>${esc(o.note)}</small></span><label class="switch" title="${o.on ? 'Hide' : 'Show'} ${esc(o.label)}"><input type="checkbox" role="switch" data-overlay-toggle="${esc(o.id)}"${o.on ? ' checked' : ''} aria-label="Show ${esc(o.label)}"><span class="track" aria-hidden="true"></span></label></div>`).join('')}</div></section>` : '';
  return `<div class="panel-head layers-head"><button type="button" class="back" data-action="panel-close" aria-label="Close Layers">←</button><div><h2>Layers</h2><p class="muted mv-summary" role="status"><strong>${ctx.counts.propsShown}</strong> of ${ctx.counts.propsAll} pins${ctx.live && ctx.offersOn ? ` · <strong>${ctx.counts.offersShown}</strong> offers` : ''}${v.lists.length && v.listsOn ? ` · ${plural(v.lists.length, 'list')}` : ''}</p></div>
    ${changed ? '<button type="button" class="btn quiet sm mv-reset" data-action="mv-reset" title="Put every layer and filter back to the default">Reset map</button>' : ''}</div>
  <div class="layer-list">${props}${offers}${lists}${zones}</div>
  ${extras}`;
}

/** Legend rows for the lists on the map (ring + name), so color is never the only cue. */
export function listLegendHtml(v: MapView, lists: ListRecord[], count: (id: string) => number, light = false) {
  if (!v.lists.length || !v.listsOn) return '';
  const colors = listColors(light);
  return v.lists.map((id, i) => { const l = lists.find((x) => x.id === id); return l ? `<div class="legend-item static"><span class="ring" style="--c:${colors[i]}"></span>${esc(l.name)}<span class="count">${count(id)}</span></div>` : ''; }).join('');
}
export const priceText = (v: MapView) => (v.priceMin != null || v.priceMax != null ? `${v.priceMin != null ? k(v.priceMin) : 'Any'}–${v.priceMax != null ? k(v.priceMax) : 'any'}` : '');
