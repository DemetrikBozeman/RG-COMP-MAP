// Neighborhood zones: the step between a ZIP and the subject. Staff confirm suggested clusters (or draw
// their own), name them and draw / edit the boundary. A neighborhood is a "candidate" until staff make it
// "active"; only active neighborhoods feed offer guidance. Bands per rehab tier go through the same
// draft → approved review as ZIP bands (/api/ranges, scope "neighborhood").
import maplibregl, { type Map as MLMap, type GeoJSONSource } from 'maplibre-gl';
import { esc, k, miles, shortDate, TIER_LABEL, TIERS, type Comp, type Dataset, type Deal, type Tier } from './data';
import type { NeighborhoodRecord, OriginalZoneRef, RangeRecord } from './api';
import { exitPrice } from './guidance';
import { FONT_BOLD } from './basemap';

export type Ring = [number, number][];
export function inRing([x, y]: [number, number], ring: Ring) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; }
  return ins;
}
/** Active neighborhood containing a point (the guidance hierarchy only uses active ones). */
export const neighborhoodAt = (lon: number, lat: number, list: NeighborhoodRecord[]) => smallest(list.filter((n) => n.status === 'active' && inRing([lon, lat], n.polygon)));
const ringArea = (r: Ring) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); };
const smallest = (list: NeighborhoodRecord[]) => list.sort((a, b) => ringArea(a.polygon) - ringArea(b.polygon))[0] ?? null;

// ---------------------------------------------------------------- restored original Offer Zones
/** A smaller area restored from the original RG offer map (imported with its workbook reference cap). */
export const isOriginal = (n: NeighborhoodRecord) => !!n.original;
/** The restored original zone containing a point, approved or not (smallest wins where they overlap). */
export const originalZoneAt = (lon: number, lat: number, list: NeighborhoodRecord[]) => smallest(list.filter((n) => n.original && inRing([lon, lat], n.polygon)));
/** The workbook figure as it appeared on the original map; never an approved range. */
export function originalCapText(o: OriginalZoneRef | null | undefined, short = false): string {
  if (!o || (o.capLow == null && o.capHigh == null && !o.useMls)) return 'No cap on the original map';
  if (o.useMls) return short ? `Use MLS · ${k(o.capLow ?? 0)}+` : `Use MLS · ${k(o.capLow ?? 0)} lower bound · upper bound unknown`;
  if (o.capHigh == null || o.capLow === o.capHigh) return `${o.approximate ? 'Around' : 'Max'} ${k(o.capLow ?? o.capHigh!)}`;
  return `Max ${k(o.capLow!)}–${k(o.capHigh)}`;
}
export function boundaryReview(n: NeighborhoodRecord): { text: string; cls: string } {
  if (n.status === 'active') return { text: 'Boundary approved', cls: 'ev-verified' };
  if (n.boundaryReview === 'edited') return { text: 'Edited · needs approval', cls: 'ev-active' };
  return { text: 'Needs boundary review', cls: 'ev-review' };
}
export function originalSection(n: NeighborhoodRecord, opts: { approver: boolean }) {
  const o = n.original!; const r = boundaryReview(n);
  return `<section class="oz-ref" aria-label="Original offer map reference">
    <div class="oz-ref-head"><span class="oz-kicker">Original offer map${o.workbookRow ? ` · workbook row ${o.workbookRow}` : ''}</span><span class="ev-chip ${r.cls}">${r.text}</span></div>
    <dl class="oz-facts"><div><dt>Original reference cap</dt><dd><strong>${esc(originalCapText(o))}</strong><small>${o.capText ? `Workbook: ${esc(o.capText)} · ` : ''}${esc(o.status)}</small></dd></div>
      <div><dt>Boundary</dt><dd>${n.trace?.method === 'hand-traced' ? 'Hand-traced' : 'Traced'} from the original screenshot${n.boundaryEditedBy ? ` · edited by ${esc(n.boundaryEditedBy)}` : ''}<small>${esc(n.boundarySource ?? '')}</small></dd></div></dl>
    ${o.notes || n.trace?.detail || n.trace?.touchesFrameEdge ? `<p class="muted small">${[o.notes, n.trace?.method === 'hand-traced' ? n.trace.detail : null, n.trace?.touchesFrameEdge && !/cropped/.test(o.notes ?? '') ? 'This shape touches the edge of the original screenshot, so part of it may be missing.' : null].filter(Boolean).map((x) => esc(x!)).join(' ')}</p>` : ''}
    <p class="muted small">${o.workbookRow ? 'The workbook name is approximate and the cap is a reference from the original map, not an approved range. ' : ''}${n.status === 'active' ? 'This boundary is approved: subjects inside it use its approved bands below, and the parent ZIP zone where it has none.' : `Until the boundary is approved, subjects inside it use the parent ZIP zone. Adjust the boundary with <strong>Edit boundary</strong>${opts.approver ? ', then approve it.' : '; an approver then approves it.'}`}</p></section>`;
}

export interface NbhStats { properties: number; records: number; verified: number; window: [string, string] | null; undated: number; deals: Deal[]; comps: Comp[] }
export function nbhStats(n: { polygon: Ring }, data: Dataset): NbhStats {
  const comps = data.comps.filter((c) => c.lon != null && inRing([c.lon, c.lat!], n.polygon));
  const deals = data.deals.filter((d) => (d.source === 'rg' || d.source === 'sample') && inRing([d.lon, d.lat], n.polygon));
  const dates = comps.map((c) => c.soldDate ?? c.observedDate ?? null).filter((d): d is string => !!d).sort();
  return {
    properties: new Set(comps.map((c) => c.propertyKey ?? c.id)).size, records: comps.length, deals, comps,
    verified: comps.filter((c) => (c.dealId ? data.deals.find((d) => d.id === c.dealId)?.verified : !!exitPrice(c) && c.closingVerified)).length,
    window: dates.length ? [dates[0], dates[dates.length - 1]] : null, undated: comps.length - dates.length,
  };
}

// ---------------------------------------------------------------- suggestions
/** Density clusters of on-file records (0.5 mi reach, at least 5 records) not already inside a neighborhood.
 *  Each comes with a padded convex-hull boundary for staff to confirm and edit. */
export function suggestClusters(data: Dataset, existing: NeighborhoodRecord[], zoneAt: (lon: number, lat: number) => string | null) {
  const pts = [...data.comps.filter((c) => c.lon != null).map((c) => ({ p: [c.lon!, c.lat!] as [number, number], street: c.street })), ...data.deals.filter((d) => d.source === 'rg').map((d) => ({ p: [d.lon, d.lat] as [number, number], street: d.street }))]
    .filter((x) => !existing.some((n) => inRing(x.p, n.polygon)));
  const EPS = 0.5, MIN = 5; const label = new Array(pts.length).fill(-1); let cid = 0;
  const nb = (i: number) => pts.map((_, j) => j).filter((j) => miles(pts[i].p, pts[j].p) <= EPS);
  for (let i = 0; i < pts.length; i++) {
    if (label[i] !== -1) continue; const n = nb(i); if (n.length < MIN) continue;
    label[i] = cid; const queue = [...n];
    while (queue.length) { const j = queue.pop()!; if (label[j] !== -1) continue; label[j] = cid; const n2 = nb(j); if (n2.length >= MIN) queue.push(...n2); }
    cid++;
  }
  return [...Array(cid).keys()].map((c) => {
    const members = pts.filter((_, i) => label[i] === c);
    const cx = members.reduce((s, m) => s + m.p[0], 0) / members.length, cy = members.reduce((s, m) => s + m.p[1], 0) / members.length;
    const zip = zoneAt(cx, cy); const zone = zip ? data.zones[zip] : null;
    const streets = new Map<string, number>(); for (const m of members) streets.set(m.street, (streets.get(m.street) ?? 0) + 1);
    const street = [...streets].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    return { id: `cluster-${c}`, name: `${street} area${zone ? ` (${zone.name})` : ''}`, zip, count: members.length, polygon: padHull(hull(members.map((m) => m.p)), [cx, cy]) };
  }).sort((a, b) => b.count - a.count);
}
function hull(points: [number, number][]): Ring {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Ring = []; for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  const upper: Ring = []; for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
function padHull(h: Ring, c: [number, number]): Ring {
  const pad = 0.0035; // ~0.2 mi
  if (h.length < 3) return [[c[0] - pad, c[1] - pad], [c[0] + pad, c[1] - pad], [c[0] + pad, c[1] + pad], [c[0] - pad, c[1] + pad]];
  return h.map(([x, y]) => { const dx = x - c[0], dy = y - c[1]; const d = Math.hypot(dx, dy) || 1; return [+(x + (dx / d) * pad).toFixed(6), +(y + (dy / d) * pad).toFixed(6)] as [number, number]; });
}

// ---------------------------------------------------------------- panel views
export function nbhListHtml(list: NeighborhoodRecord[], data: Dataset, suggestions: ReturnType<typeof suggestClusters>, opts: { offline: string | null }) {
  const off = opts.offline ? ' disabled title="Saved work is unavailable in this session"' : '';
  const row = (n: NeighborhoodRecord) => { const s = nbhStats(n, data); return `<li><button type="button" class="row" data-action="nbh-open" data-nbh="${esc(n.id)}"><span class="ev-chip ${n.status === 'active' ? 'ev-verified' : 'ev-active'}">${n.status === 'active' ? 'Active' : 'Candidate'}</span><span class="row-main"><span class="row-title">${esc(n.name)}</span><span class="row-sub">${n.zip ? `ZIP ${esc(n.zip)} · ` : ''}${s.properties} propert${s.properties === 1 ? 'y' : 'ies'} · ${s.verified} verified sale${s.verified === 1 ? '' : 's'} · ${s.deals.length} RG deal${s.deals.length === 1 ? '' : 's'}</span></span></button></li>`; };
  const orig = list.filter(isOriginal); list = list.filter((n) => !isOriginal(n));
  const oRow = (n: NeighborhoodRecord) => { const r = boundaryReview(n); return `<li><button type="button" class="row" data-action="nbh-open" data-nbh="${esc(n.id)}"><span class="ev-chip ${r.cls}">${r.text}</span><span class="row-main"><span class="row-title">${esc(n.name)}</span><span class="row-sub">${esc(originalCapText(n.original, true))}${n.zip ? ` · ZIP ${esc(n.zip)}` : ''}</span></span></button></li>`; };
  const origHtml = orig.length ? `<h3>Restored original Offer Zones <span class="muted">(${orig.length})</span></h3><p class="muted small">Smaller areas from the original RG offer map, with their original reference caps. Each boundary needs review before it is used for pricing.</p><ul class="list">${orig.map(oRow).join('')}</ul>` : '';
  return `<div class="panel-head"><button type="button" class="back" data-action="panel-close" aria-label="Back to offer zones">←</button><div><h2>Neighborhoods</h2><p class="muted">ZIP → neighborhood → subject. Only active neighborhoods feed offer guidance.</p></div></div>
    <div class="record-tools"><button type="button" class="btn" data-action="nbh-draw"${off}>Draw a neighborhood</button><label class="btn ghost upload-btn"${off}>Import boundaries (GeoJSON)<input type="file" accept=".geojson,.json,application/geo+json,application/json" data-nbh-import hidden${off}></label></div>
    <p class="muted small">Reference boundaries (for example a city subdivision file) are imported as <strong>candidates</strong> with their source and version. Each one is reviewed before it can be made active.${list.some((n) => /ridgeland_subdivisions/i.test(n.boundarySource ?? '')) ? '' : ' The Ridgeland subdivisions file and the Belhaven, LeFleur East and Fondren North boundaries have not been imported yet.'}</p>
    ${origHtml}<h3>Confirmed <span class="muted">(${list.length})</span></h3>
    ${list.length ? `<ul class="list">${list.map(row).join('')}</ul>` : '<div class="empty"><p>None yet. Confirm a suggestion below or draw one.</p></div>'}
    <h3>Suggested clusters <span class="muted">(${suggestions.length})</span></h3>
    <p class="muted small">Groups of at least 5 on-file records within half a mile of each other that are not inside a neighborhood yet. A suggestion is not saved until staff confirm and name it.</p>
    ${suggestions.length ? `<ul class="list">${suggestions.map((s) => `<li class="sugg"><div class="row"><span class="row-main"><span class="row-title">${esc(s.name)}</span><span class="row-sub">${s.count} records${s.zip ? ` · ZIP ${esc(s.zip)}` : ''}</span></span>
      <span class="sugg-actions"><button type="button" class="btn ghost" data-action="nbh-preview" data-sugg="${esc(s.id)}">Show</button><button type="button" class="btn ghost" data-action="nbh-confirm" data-sugg="${esc(s.id)}"${off}>Confirm…</button></span></div></li>`).join('')}</ul>` : '<div class="empty"><p>No dense clusters outside existing neighborhoods.</p></div>'}`;
}

export function nbhDetailHtml(n: NeighborhoodRecord, s: NbhStats, ranges: RangeRecord[], opts: { approver: boolean; offline: string | null; zoneName: string | null; trend: string }) {
  const off = opts.offline ? ' disabled title="Saved work is unavailable in this session"' : '';
  const thin = s.verified < 3;
  const band = (t: Tier) => {
    const r = ranges.find((x) => x.id === `neighborhood:${n.id}:${t}` && x.status !== 'rejected');
    return `<tr><th>${TIER_LABEL[t]}</th><td>${r ? `${k(r.low)}–${k(r.high)}` : '—'}</td><td>${r ? `<span class="tag ${r.status}">${r.status === 'approved' ? 'Approved' : 'Draft'}</span>${r.status === 'approved' ? `<small>${esc(r.approvedBy ?? '')} · ${esc((r.approvedAt ?? '').slice(0, 10))}</small>` : `<small>${esc(r.proposedBy)}</small>`}` : '<span class="muted">No band · ZIP guidance applies</span>'}</td>
      <td><button type="button" class="btn ghost" data-action="range-propose" data-scope="neighborhood" data-key="${esc(n.id)}" data-rtier="${t}"${off}>${r ? 'Revise' : 'Propose'}</button>${r && r.status === 'draft' ? (opts.approver ? `<button type="button" class="btn ghost" data-action="range-approve" data-id="${esc(r.id)}">Approve…</button>` : '<span class="rv-locked">approve: approver only</span>') : ''}</td></tr>`;
  };
  return `<div class="panel-head"><button type="button" class="back" data-action="nbh-list" aria-label="Back to neighborhoods">←</button><div><h2>${esc(n.name)}</h2><p class="muted">${n.zip ? `ZIP ${esc(n.zip)}${opts.zoneName ? ` · ${esc(opts.zoneName)}` : ''} → ` : ''}${n.original ? 'restored zone' : 'neighborhood'} · ${n.status === 'active' ? 'Active' : 'Candidate (not used for guidance yet)'}</p></div></div>
    ${n.original ? originalSection(n, opts) : ''}
    <section class="facts three"><div><span>Distinct properties</span><strong>${s.properties}</strong><small>${s.records} source records</small></div><div><span>Verified sales</span><strong>${s.verified}</strong></div><div><span>Date window</span><strong class="wrap">${s.window ? (s.window[0] === s.window[1] ? shortDate(s.window[0]) : `${shortDate(s.window[0])} –<br>${shortDate(s.window[1])}`) : 'No dates'}</strong>${s.undated ? `<small>${s.undated} undated</small>` : ''}</div></section>
    ${thin ? `<p class="notice warn small">Thin evidence: ${s.verified} verified sale${s.verified === 1 ? '' : 's'} inside this boundary. Subjects here use ZIP-level guidance, labelled as such, until a neighborhood band is approved.</p>` : ''}
    <h3>${n.original ? 'Active approved range by rehab tier' : 'Offer bands by rehab tier'}</h3>
    <table class="band-table"><tbody>${TIERS.map(band).join('')}</tbody></table>
    <h3>Supporting RG deals <span class="muted">(${s.deals.length})</span></h3>
    ${s.deals.length ? `<ul class="list">${s.deals.map((d) => `<li><button type="button" class="row" data-action="deal-replay" data-deal="${esc(d.id)}"><span class="row-main"><span class="row-title">${esc(d.address)}</span><span class="row-sub">${esc(d.status.replace('_', ' '))} · ${TIER_LABEL[d.tier]} rehab${d.verified ? ' · verified' : ''}</span></span><span class="row-price">${d.contractPrice != null ? k(d.contractPrice) : '—'}</span></button></li>`).join('')}</ul>` : '<div class="empty"><p>No RG deals inside this boundary.</p></div>'}
    ${opts.trend}
    <div class="record-tools"><button type="button" class="btn ghost" data-action="nbh-edit" data-nbh="${esc(n.id)}"${off}>Edit boundary</button><button type="button" class="btn ghost" data-action="nbh-rename" data-nbh="${esc(n.id)}"${off}>Rename</button>
      <button type="button" class="btn${n.status === 'active' ? ' ghost' : ''}" data-action="nbh-status" data-nbh="${esc(n.id)}"${off}>${n.status === 'active' ? 'Return to candidate' : n.original ? 'Approve boundary' : 'Make active'}</button></div>
    <details class="tx-history"><summary>History (${n.history.length})</summary><ul>${n.history.slice().reverse().map((h) => `<li><span class="muted">${esc(h.at.slice(0, 16).replace('T', ' '))}</span> · ${esc(h.by)} · <strong>${esc(h.action)}</strong>${h.note ? ` · <em>${esc(h.note)}</em>` : ''}</li>`).join('')}</ul></details>`;
}

// ---------------------------------------------------------------- map layers
export function addNeighborhoodLayers(map: MLMap) {
  map.addSource('nbh', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'nbh-fill', type: 'fill', source: 'nbh', paint: { 'fill-color': ['case', ['==', ['get', 'status'], 'active'], '#2dd4bf', '#a78bfa'], 'fill-opacity': ['case', ['==', ['get', 'preview'], 1], 0.22, 0.06] } });
  map.addLayer({ id: 'nbh-line', type: 'line', source: 'nbh', paint: { 'line-color': ['case', ['==', ['get', 'status'], 'active'], '#2dd4bf', '#a78bfa'], 'line-width': 2, 'line-dasharray': ['case', ['==', ['get', 'status'], 'active'], ['literal', [1, 0]], ['literal', [2, 1.5]]] } });
  map.addLayer({ id: 'nbh-label', type: 'symbol', source: 'nbh', minzoom: 11.5, layout: { 'text-field': ['get', 'name'], 'text-font': FONT_BOLD, 'text-size': 12 }, paint: { 'text-color': '#e8eefc', 'text-halo-color': '#121418', 'text-halo-width': 1.6 } });
  map.addSource('nbh-draw', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'nbh-draw-fill', type: 'fill', source: 'nbh-draw', paint: { 'fill-color': '#fbbf24', 'fill-opacity': 0.15 } });
  map.addLayer({ id: 'nbh-draw-line', type: 'line', source: 'nbh-draw', paint: { 'line-color': '#fbbf24', 'line-width': 2.5 } });
}
/** closeOnly: draw boundaries only from street-level zoom, so the broad Offer Zones stay readable at metro zoom. */
export function setNeighborhoodLayer(map: MLMap, list: NeighborhoodRecord[], preview: { polygon: Ring; name: string } | null, visible: boolean, closeOnly = false) {
  const src = map.getSource('nbh') as GeoJSONSource | undefined; if (!src) return;
  const feats = list.filter((n) => !isOriginal(n)).map((n) => ({ type: 'Feature' as const, properties: { id: n.id, name: n.name, status: n.status, preview: 0 }, geometry: { type: 'Polygon' as const, coordinates: [[...n.polygon, n.polygon[0]]] } }));
  if (preview) feats.push({ type: 'Feature', properties: { id: 'preview', name: `${preview.name} (suggested)`, status: 'candidate', preview: 1 }, geometry: { type: 'Polygon', coordinates: [[...preview.polygon, preview.polygon[0]]] } });
  src.setData({ type: 'FeatureCollection', features: feats });
  for (const id of ['nbh-fill', 'nbh-line', 'nbh-label']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  for (const id of ['nbh-fill', 'nbh-line']) if (map.getLayer(id)) map.setLayerZoomRange(id, closeOnly ? 11.5 : 0, 24);
}

/** Restored original zones: drawn from zoom 11 so the broad ZIP Offer Zones stay readable at metro zoom. */
export const OZ_MINZOOM = 11;
export function addOriginalZoneLayers(map: MLMap) {
  map.addSource('oz', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const active = ['==', ['get', 'status'], 'active'] as maplibregl.ExpressionSpecification;
  const sel = ['==', ['get', 'sel'], 1] as maplibregl.ExpressionSpecification;
  map.addLayer({ id: 'oz-fill', type: 'fill', source: 'oz', minzoom: OZ_MINZOOM, paint: { 'fill-color': ['case', active, '#2dd4bf', '#f59e0b'], 'fill-opacity': ['interpolate', ['linear'], ['zoom'], OZ_MINZOOM, 0, OZ_MINZOOM + 0.6, ['case', sel, 0.3, 0.12]] } });
  map.addLayer({ id: 'oz-line', type: 'line', source: 'oz', minzoom: OZ_MINZOOM, filter: active, layout: { 'line-join': 'round' }, paint: { 'line-color': '#2dd4bf', 'line-width': ['case', sel, 3, 1.8] } });
  map.addLayer({ id: 'oz-line-review', type: 'line', source: 'oz', minzoom: OZ_MINZOOM, filter: ['!', active], layout: { 'line-join': 'round' }, paint: { 'line-color': '#fbbf24', 'line-width': ['case', sel, 3, 1.6], 'line-dasharray': [2.5, 1.5] } });
  map.addLayer({ id: 'oz-label', type: 'symbol', source: 'oz', minzoom: OZ_MINZOOM + 0.8, layout: { 'text-field': ['format', ['get', 'name'], { 'font-scale': 0.9 }, '\n', {}, ['get', 'cap'], { 'font-scale': 1 }], 'text-font': FONT_BOLD, 'text-size': 11.5, 'text-max-width': 10, 'text-padding': 3 }, paint: { 'text-color': '#fde68a', 'text-halo-color': '#121418', 'text-halo-width': 1.6 } });
}
export function setOriginalZoneLayer(map: MLMap, list: NeighborhoodRecord[], visible: boolean, selectedId: string | null, light: boolean) {
  const src = map.getSource('oz') as GeoJSONSource | undefined; if (!src) return;
  src.setData({ type: 'FeatureCollection', features: list.filter(isOriginal).map((n) => ({ type: 'Feature' as const, properties: { id: n.id, name: n.name, cap: n.original?.workbookRow ? originalCapText(n.original, true) : 'No cap on the original', status: n.status, review: boundaryReview(n).text, area: ringArea(n.polygon), sel: n.id === selectedId ? 1 : 0 }, geometry: { type: 'Polygon' as const, coordinates: [[...n.polygon, n.polygon[0]]] } })) });
  for (const id of ['oz-fill', 'oz-line', 'oz-line-review', 'oz-label']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  if (map.getLayer('oz-label')) { map.setPaintProperty('oz-label', 'text-color', light ? '#7c2d12' : '#fde68a'); map.setPaintProperty('oz-label', 'text-halo-color', light ? '#ffffff' : '#121418'); }
  if (map.getLayer('oz-line-review')) map.setPaintProperty('oz-line-review', 'line-color', light ? '#b45309' : '#fbbf24');
  if (map.getLayer('oz-line')) map.setPaintProperty('oz-line', 'line-color', light ? '#0f766e' : '#2dd4bf');
}

/** Boundary drawing / editing: click to add corners, drag corners to adjust, then Save. */
export function createDrawer(map: MLMap, onChange: (n: number) => void) {
  let pts: Ring = []; let markers: maplibregl.Marker[] = []; let active = false;
  const render = () => {
    const ring = pts.length >= 3 ? [[...pts, pts[0]]] : null;
    (map.getSource('nbh-draw') as GeoJSONSource).setData({ type: 'FeatureCollection', features: ring ? [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: ring } }] : pts.length === 2 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts } }] : [] });
    onChange(pts.length);
  };
  const addMarker = (p: [number, number], i: number) => {
    const el = document.createElement('div'); el.className = 'nbh-vertex'; el.setAttribute('aria-label', `Boundary corner ${i + 1}`);
    const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(p).addTo(map);
    mk.on('drag', () => { const ll = mk.getLngLat(); pts[markers.indexOf(mk)] = [+ll.lng.toFixed(6), +ll.lat.toFixed(6)]; render(); });
    markers.push(mk);
  };
  return {
    get active() { return active; },
    get points() { return pts.slice(); },
    start(initial: Ring = []) { this.clear(); active = true; pts = initial.map((p) => [p[0], p[1]]); pts.forEach(addMarker); map.getCanvas().style.cursor = 'crosshair'; render(); },
    add(lon: number, lat: number) { if (!active) return; const p: [number, number] = [+lon.toFixed(6), +lat.toFixed(6)]; pts.push(p); addMarker(p, pts.length - 1); render(); },
    undo() { if (!pts.length) return; pts.pop(); markers.pop()?.remove(); render(); },
    clear() { active = false; pts = []; for (const m of markers) m.remove(); markers = []; map.getCanvas().style.cursor = ''; if (map.getSource('nbh-draw')) (map.getSource('nbh-draw') as GeoJSONSource).setData({ type: 'FeatureCollection', features: [] }); },
  };
}
export type Drawer = ReturnType<typeof createDrawer>;
export function drawBanner(n: number, editing: string | null) {
  return `<div class="pin-banner draw-banner" role="status"><strong>${editing ? `Editing the boundary of ${esc(editing)}.` : 'Drawing a neighborhood.'}</strong> Click the map to add corners; drag a corner to move it. ${n} corner${n === 1 ? '' : 's'}${n < 3 ? ' (at least 3 needed)' : ''}.
    <span class="draw-actions"><button type="button" class="btn" data-action="draw-save"${n < 3 ? ' disabled' : ''}>Save boundary…</button><button type="button" class="btn ghost" data-action="draw-undo"${n ? '' : ' disabled'}>Undo corner</button><button type="button" class="btn ghost" data-action="draw-cancel">Cancel</button></span></div>`;
}
