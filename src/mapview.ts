// Customize map: choose what the Offer Map shows. Property dots can be filtered (source, price, beds,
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
  sqftMin: number | null; sqftMax: number | null; tiers: string[]; days: number; types: PropType[];
  offerStatuses: string[]; lists: string[]; only: boolean;
}
export const OFFER_STATUSES = ['draft', 'recorded', 'sent', 'countered', 'accepted', 'declined', 'withdrawn', 'closed'];
const TIERS = ['light', 'medium', 'heavy', 'unknown'];
const TIER_TEXT: Record<string, string> = { light: 'Light', medium: 'Medium', heavy: 'Heavy', unknown: 'Not set' };
const TYPE_TEXT: Record<PropType, string> = { single: 'Single family', multi: 'Multi-family', manufactured: 'Manufactured', other: 'Other / unknown' };
const DAYS: [number, string][] = [[0, 'Any time'], [90, '90 days'], [180, '6 months'], [365, '1 year'], [730, '2 years']];
/** Ring colors for lists on the map, in a fixed order (at most three lists at once). Shape (a hollow ring) and the legend name carry identity too. */
export const LIST_COLORS = ['#f8fafc', '#a3e635', '#fb923c'];
export const MAX_MAP_LISTS = LIST_COLORS.length;

export const DEFAULT_VIEW: MapView = { props: true, priceMin: null, priceMax: null, bedsMin: null, bathsMin: null, sqftMin: null, sqftMax: null, tiers: [], days: 0, types: [], offerStatuses: [], lists: [], only: false };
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
export const propFiltered = (v: MapView) => v.priceMin != null || v.priceMax != null || v.bedsMin != null || v.bathsMin != null || v.sqftMin != null || v.sqftMax != null || v.tiers.length > 0 || v.days > 0 || v.types.length > 0;
export const viewChanged = (v: MapView, allSources: boolean) => !v.props || propFiltered(v) || v.offerStatuses.length > 0 || v.lists.length > 0 || v.only || !allSources;

/** A property dot passes the filters. A value that is not on file fails a filter that needs it. */
export function propPasses(c: Comp, v: MapView, today = new Date()): boolean {
  const p = priceOf(c);
  if (v.priceMin != null && (p == null || p < v.priceMin)) return false;
  if (v.priceMax != null && (p == null || p > v.priceMax)) return false;
  if (v.bedsMin != null && (c.beds == null || c.beds < v.bedsMin)) return false;
  if (v.bathsMin != null && (c.baths == null || c.baths < v.bathsMin)) return false;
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
export function addMapListLayer(map: MLMap) {
  map.addSource('map-lists', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'map-lists', type: 'circle', source: 'map-lists', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 6, 15, 11], 'circle-color': 'rgba(0,0,0,0)',
    'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 2, 15, 3],
  } });
  map.addLayer({ id: 'map-lists-label', type: 'symbol', source: 'map-lists', minzoom: 13.5, layout: { 'text-field': ['get', 'name'], 'text-font': FONT_BOLD, 'text-size': 10.5, 'text-offset': [0, 1.5], 'text-anchor': 'top', 'text-optional': true },
    paint: { 'text-color': '#f1f3f6', 'text-halo-color': '#15171a', 'text-halo-width': 1.5 } });
}
export function setMapListLayer(map: MLMap, v: MapView, ix: ListIndex, lists: ListRecord[], visible: boolean) {
  const src = map.getSource('map-lists') as GeoJSONSource | undefined; if (!src) return;
  const features = visible ? v.lists.flatMap((id, i) => (ix.byList.get(id) ?? []).filter((p) => p.lon != null && p.lat != null).map((p) => ({ type: 'Feature' as const,
    properties: { id: p.id, color: LIST_COLORS[i] ?? LIST_COLORS[0], name: lists.find((l) => l.id === id)?.name ?? '' }, geometry: { type: 'Point' as const, coordinates: [p.lon, p.lat] } }))) : [];
  src.setData({ type: 'FeatureCollection', features });
}

// ---------------------------------------------------------------- side panel
export interface ViewCounts { propsShown: number; propsAll: number; offersShown: number; offersAll: number }
const chip = (on: boolean, attrs: string, label: string, dot = '') => `<button type="button" class="chip" ${attrs} aria-pressed="${on}">${dot}${label}</button>`;
const num = (name: string, value: number | null, label: string, step: number) => `<label class="mv-num"><span class="sr-only">${label}</span><input type="number" inputmode="numeric" min="0" step="${step}" data-mv="${name}" value="${value ?? ''}" placeholder="${name.endsWith('Min') ? 'Min' : 'Max'}" aria-label="${label}"></label>`;
const stepper = (name: 'bedsMin' | 'bathsMin', v: MapView, opts: number[]) => `<div class="seg mv-seg" role="radiogroup" aria-label="${name === 'bedsMin' ? 'Beds at least' : 'Baths at least'}">${[null, ...opts].map((o) => `<button type="button" role="radio" data-action="mv-set" data-key="${name}" data-val="${o ?? ''}" aria-checked="${v[name] === o}">${o == null ? 'Any' : `${o}+`}</button>`).join('')}</div>`;

export function mapViewHtml(v: MapView, ctx: { sources: Set<SourceId>; lists: ListRecord[]; listCount: (id: string) => number; counts: ViewCounts; live: boolean; offline: boolean; offersOn: boolean }) {
  const changed = viewChanged(v, ctx.sources.size === COMP_SOURCES.length);
  const listRows = ctx.lists.length ? ctx.lists.map((l) => {
    const i = v.lists.indexOf(l.id); const on = i >= 0; const full = !on && v.lists.length >= MAX_MAP_LISTS;
    return `<label class="chk mv-list${full ? ' disabled' : ''}"><input type="checkbox" data-mv-list value="${esc(l.id)}"${on ? ' checked' : ''}${full ? ' disabled' : ''}>
      <span class="ring" style="--c:${on ? LIST_COLORS[i] : 'var(--line)'}" aria-hidden="true"></span><span class="mv-list-name">${esc(l.name)}</span><span class="muted small">${ctx.listCount(l.id)}${l.kind === 'team' ? ' · team' : ''}</span>
      <button type="button" class="linkish small" data-action="open-list" data-list="${esc(l.id)}">Open</button></label>`;
  }).join('') : '<p class="muted small">No saved lists yet. Use Save to List on a property, or select properties on the map.</p>';
  return `<div class="panel-head"><button type="button" class="back" data-action="panel-close" aria-label="Close Customize map">←</button><div><h2>Customize map</h2><p class="muted">Choose what the Offer Map shows. Filters change only what is drawn; zone pricing and reports are not filtered.</p></div></div>
  <div class="mv-summary" role="status"><strong>${ctx.counts.propsShown}</strong> of ${ctx.counts.propsAll} properties${ctx.live ? ` · <strong>${ctx.counts.offersShown}</strong> offers` : ''}${v.lists.length ? ` · ${v.lists.length} list${v.lists.length === 1 ? '' : 's'}` : ''}
    ${changed ? '<button type="button" class="btn text" data-action="mv-reset">Reset map</button>' : ''}</div>

  <section class="mv-sec"><label class="mv-toggle"><input type="checkbox" data-mv-toggle="props"${v.props ? ' checked' : ''}><span><strong>Property dots</strong><small>Listings and RG closings</small></span><span class="count">${ctx.counts.propsShown}</span></label>
    <fieldset class="mv-fields"${v.props ? '' : ' disabled'}><legend class="sr-only">Property filters</legend>
      <div class="mv-row"><span class="mv-lab">Source</span><div class="chips">${COMP_SOURCES.map((s) => chip(ctx.sources.has(s), `data-action="mv-source" data-source="${s}"`, COMP_SOURCE_LABEL[s], `<span class="dot" style="--c:${COMP_COLOR[s]}"></span>`)).join('')}</div></div>
      <div class="mv-row"><span class="mv-lab">Price</span><div class="mv-range">${num('priceMin', v.priceMin, 'Minimum price', 5000)}<span>–</span>${num('priceMax', v.priceMax, 'Maximum price', 5000)}</div></div>
      <div class="mv-row"><span class="mv-lab">Beds</span>${stepper('bedsMin', v, [1, 2, 3, 4])}</div>
      <div class="mv-row"><span class="mv-lab">Baths</span>${stepper('bathsMin', v, [1, 2, 3])}</div>
      <div class="mv-row"><span class="mv-lab">Sq ft</span><div class="mv-range">${num('sqftMin', v.sqftMin, 'Minimum square feet', 100)}<span>–</span>${num('sqftMax', v.sqftMax, 'Maximum square feet', 100)}</div></div>
      <div class="mv-row"><span class="mv-lab">Rehab</span><div class="chips">${TIERS.map((t) => chip(v.tiers.includes(t), `data-action="mv-tier" data-val="${t}"`, TIER_TEXT[t])).join('')}</div></div>
      <div class="mv-row"><span class="mv-lab">Type</span><div class="chips">${(Object.keys(TYPE_TEXT) as PropType[]).map((t) => chip(v.types.includes(t), `data-action="mv-type" data-val="${t}"`, TYPE_TEXT[t])).join('')}</div></div>
      <div class="mv-row"><span class="mv-lab">Date</span><div class="seg mv-seg" role="radiogroup" aria-label="Listed or closed within">${DAYS.map(([d, l]) => `<button type="button" role="radio" data-action="mv-set" data-key="days" data-val="${d}" aria-checked="${v.days === d}">${l}</button>`).join('')}</div></div>
      ${propFiltered(v) ? '<p class="muted small">A property missing a value you filter on (for example no price on file) is hidden.</p>' : ''}
    </fieldset></section>

  ${ctx.live ? `<section class="mv-sec"><label class="mv-toggle"><input type="checkbox" data-mv-toggle="offers"${ctx.offersOn ? ' checked' : ''}><span><strong>Offers log properties</strong><small>Colored by status</small></span><span class="count">${ctx.counts.offersShown}</span></label>
    <fieldset class="mv-fields" data-mv-offers${ctx.offersOn ? '' : ' disabled'}><legend class="sr-only">Offer statuses</legend>
      <div class="mv-row"><span class="mv-lab">Status</span><div class="chips">${OFFER_STATUSES.map((s) => chip(v.offerStatuses.includes(s), `data-action="mv-offer-status" data-val="${s}"`, OFFER_STATUS_LABEL[s] ?? s, `<span class="dot" style="--c:${OFFER_COLOR[s] ?? '#9aa0aa'}"></span>`)).join('')}</div></div>
      <p class="muted small">No status chosen shows every status.</p></fieldset></section>` : ''}

  <section class="mv-sec"><h3>Saved lists on the map <span class="muted small">up to ${MAX_MAP_LISTS}</span></h3>
    ${ctx.offline ? '<p class="muted small">Saved lists are not available right now.</p>' : listRows}
    <label class="chk mv-only"><input type="checkbox" data-mv-toggle="only"${v.only ? ' checked' : ''}${v.lists.length ? '' : ' disabled'}><span><strong>Only show properties in these lists</strong><small>Hides property dots and offers that are not in a checked list</small></span></label>
  </section>`;
}

/** Legend rows for the lists on the map (ring + name), so color is never the only cue. */
export function listLegendHtml(v: MapView, lists: ListRecord[], count: (id: string) => number) {
  if (!v.lists.length) return '';
  return v.lists.map((id, i) => { const l = lists.find((x) => x.id === id); return l ? `<div class="legend-item static"><span class="ring" style="--c:${LIST_COLORS[i]}"></span>${esc(l.name)}<span class="count">${count(id)}</span></div>` : ''; }).join('');
}
export const priceText = (v: MapView) => (v.priceMin != null || v.priceMax != null ? `${v.priceMin != null ? k(v.priceMin) : 'Any'}–${v.priceMax != null ? k(v.priceMax) : 'any'}` : '');
