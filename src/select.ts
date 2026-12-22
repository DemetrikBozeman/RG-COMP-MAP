// Select Properties on the map: drag a box, tap pins to add or remove them, take every property in a
// cluster, an Offer Zone or neighborhood, or a drawn boundary, or everything in view (tap-only, for
// phones). Every method applies the map's active filters; clusters and areas show their count before
// anything is added. Pan and zoom stay available.
//
// While selecting, the side panel (the bottom sheet on phones) shows the working selection live: one
// row per property with its record type, a Remove button, and the address to locate its pin. The
// count, Review Selection and Clear Selection stay above the rows. The selection is a working set until
// staff save it; leaving selection mode puts the previous panel back. Review Selection opens a popup
// (full screen on phones) with Save to List first and the other group actions in its toolbar.
import maplibregl, { type Map as MLMap, type GeoJSONSource, type MapMouseEvent } from 'maplibre-gl';
import { esc } from './data';
import { ICON } from './icons';
import type { GroupItem } from './lists';

export interface SelItem extends GroupItem { kind: 'deal' | 'comp'; id: string }
export interface Area { kind: 'zone' | 'neighborhood'; id: string; name: string; ring: [number, number][][]; contains: (lon: number, lat: number) => boolean }
export type SelAction = 'save' | 'export' | 'fit' | 'comps' | 'assign' | 'drafts';
export interface SelectCtx {
  map: MLMap;
  mode: () => 'deals' | 'offers';
  /** Properties shown on the map under the active filters (status, lead source, comp sources). */
  eligible: () => SelItem[];
  /** Map layers whose features are selectable pins, and the cluster layer (if any) for the mode. */
  pinLayers: () => string[];
  clusterSource: () => { source: string; layer: string } | null;
  areasAt: (lon: number, lat: number) => Area[];
  toast: (m: string, bad?: boolean) => void;
  /** The selection changed (rows, count), or selection mode started or ended (modeChanged). */
  onChange: (modeChanged: boolean) => void;
  /** Run a group action from Review Selection. */
  run: (a: SelAction) => void;
  /** Move the map to a point without changing the view's mode. */
  locate: (lon: number, lat: number) => void;
  /** The open property's short address, when there is one (Use as Comps needs it). */
  subject: () => string | null;
  offline: () => string | null;
  /** The part of the map not covered by the side panel or sheet. */
  viewBounds: () => maplibregl.LngLatBounds;
}
type Tool = 'tap' | 'box' | 'cluster' | 'area' | 'draw' | 'view';
const TOOL_LABEL: Record<Tool, string> = { tap: 'Tap pins', box: 'Drag a box', cluster: 'Cluster', area: 'Zone or neighborhood', draw: 'Draw boundary', view: 'All in view' };
let X: SelectCtx;
let active = false; let tool: Tool = 'tap';
const picked = new Map<string, SelItem>();
let fresh = new Set<string>();
let focusKey: string | null = null;
let pending: { label: string; items: SelItem[]; ring?: [number, number][][] } | null = null;
let pendingChoices: { label: string; items: SelItem[]; ring: [number, number][][] }[] | null = null;
let drawPts: [number, number][] = [];
let bar: HTMLElement; let btn: HTMLButtonElement; let boxEl: HTMLElement;
let review: HTMLElement | null = null; let reviewReturn: HTMLElement | null = null;

export const selectionActive = () => active;
export const selectedItems = () => [...picked.values()];
export const selectionCount = () => picked.size;
export const reviewOpen = () => !!review;

export function initSelect(ctx: SelectCtx) {
  X = ctx;
  const map = X.map;
  map.addSource('sel', { type: 'geojson', data: fc([]) });
  map.addSource('sel-draw', { type: 'geojson', data: fc([]) });
  map.addLayer({ id: 'sel-area-fill', type: 'fill', source: 'sel-draw', filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#facc15', 'fill-opacity': 0.12 } });
  map.addLayer({ id: 'sel-area-line', type: 'line', source: 'sel-draw', paint: { 'line-color': '#facc15', 'line-width': 2, 'line-dasharray': [2, 1.5] } });
  map.addLayer({ id: 'sel-draw-pts', type: 'circle', source: 'sel-draw', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 5, 'circle-color': '#facc15', 'circle-stroke-color': '#15171a', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'sel-ring', type: 'circle', source: 'sel', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 8, 16, 13], 'circle-color': 'rgba(250,204,21,0.18)', 'circle-stroke-color': '#facc15', 'circle-stroke-width': 2.5 } });
  map.addLayer({ id: 'sel-focus', type: 'circle', source: 'sel', filter: ['==', ['get', 'key'], ''], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 14, 16, 20], 'circle-color': 'rgba(255,255,255,0.08)', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 3 } });
  btn = document.createElement('button'); btn.type = 'button'; btn.id = 'select-btn'; btn.className = 'map-btn select-btn'; btn.setAttribute('aria-pressed', 'false');
  bar = document.createElement('div'); bar.id = 'sel-bar'; bar.className = 'sel-bar'; bar.hidden = true; bar.setAttribute('role', 'region'); bar.setAttribute('aria-label', 'Selection tools');
  boxEl = document.createElement('div'); boxEl.className = 'sel-box'; boxEl.hidden = true;
  document.querySelector('main')!.append(btn, bar);
  map.getContainer().append(boxEl);
  btn.addEventListener('click', () => (active ? stop() : start()));
  bar.addEventListener('click', onBar);
  wireBox();
  render();
}
const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features });
function start() { active = true; tool = 'tap'; document.body.classList.add('selecting'); applyTool(); render(); X.onChange(true); }
export function stop() {
  active = false; pending = null; pendingChoices = null; drawPts = []; drawArea(null); setFocus(null); closeReview();
  document.body.classList.remove('selecting'); applyTool(); render(); X.onChange(true);
}
function applyTool() {
  const map = X.map;
  if (active && tool === 'box') map.dragPan.disable(); else map.dragPan.enable();
  map.getCanvas().style.cursor = active && (tool === 'box' || tool === 'draw') ? 'crosshair' : '';
  if (tool !== 'draw') { drawPts = []; if (!pending) drawArea(null); }
}
function syncLayer() {
  (X.map.getSource('sel') as GeoJSONSource | undefined)?.setData(fc([...picked.values()].map((x) => ({ type: 'Feature', properties: { key: x.key }, geometry: { type: 'Point', coordinates: [x.lon, x.lat] } }))));
}
function drawArea(ring: [number, number][][] | null, pts: [number, number][] = []) {
  const feats: GeoJSON.Feature[] = [];
  if (ring) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: ring } });
  if (pts.length >= 2 && !ring) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts } });
  for (const p of pts) feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: p } });
  (X.map.getSource('sel-draw') as GeoJSONSource | undefined)?.setData(fc(feats));
}
function setFocus(key: string | null) {
  focusKey = key && picked.has(key) ? key : null;
  if (X.map.getLayer('sel-focus')) X.map.setFilter('sel-focus', ['==', ['get', 'key'], focusKey ?? '']);
}
function changed(newKeys: string[] = []) {
  fresh = new Set(newKeys);
  if (focusKey && !picked.has(focusKey)) setFocus(null);
  syncLayer(); render(); renderReview(); X.onChange(false);
}
export function toggle(item: SelItem) { if (picked.has(item.key)) { picked.delete(item.key); changed(); } else { picked.set(item.key, item); changed([item.key]); } }
export function removeKey(key: string) { picked.delete(key); changed(); }
export function clearSelection() { picked.clear(); pending = null; pendingChoices = null; drawArea(null); changed(); }
/** Locate and highlight a selected property's pin; the group stays as it is. */
export function locateKey(key: string) {
  const x = picked.get(key); if (!x) return;
  fresh = new Set(); setFocus(key); X.locate(x.lon, x.lat); X.onChange(false);
}
function addAll(items: SelItem[]) { const keys: string[] = []; for (const x of items) if (!picked.has(x.key)) { picked.set(x.key, x); keys.push(x.key); } changed(keys); return keys.length; }
function propose(label: string, items: SelItem[], ring?: [number, number][][]) {
  pendingChoices = null;
  if (!items.length) { X.toast(`No properties ${label} match the active map filters.`, true); pending = null; drawArea(null); render(); return; }
  pending = { label, items, ring }; drawArea(ring ?? null); render();
}

/** Map clicks while selecting. Returns true when the click was used. */
export function selectClick(e: MapMouseEvent): boolean {
  if (!active) return false;
  const map = X.map; const pt = e.point; const ll = e.lngLat;
  if (tool === 'draw') { drawPts.push([+ll.lng.toFixed(6), +ll.lat.toFixed(6)]); drawArea(null, drawPts); render(); return true; }
  if (tool === 'area') {
    const areas = X.areasAt(ll.lng, ll.lat);
    if (!areas.length) { X.toast('No Offer Zone or neighborhood here.', true); return true; }
    const el = X.eligible();
    pending = null; pendingChoices = areas.map((a) => ({ label: `in ${a.name}`, items: el.filter((x) => a.contains(x.lon, x.lat)), ring: a.ring }));
    drawArea(pendingChoices[0].ring); render(); return true;
  }
  const box: [[number, number], [number, number]] = [[pt.x - 6, pt.y - 6], [pt.x + 6, pt.y + 6]];
  const cl = X.clusterSource();
  if (cl && (tool === 'cluster' || tool === 'tap')) {
    const f = map.queryRenderedFeatures(box, { layers: [cl.layer] })[0];
    if (f) {
      void (map.getSource(cl.source) as GeoJSONSource).getClusterLeaves(f.properties!.cluster_id, 5000, 0).then((leaves) => {
        const ids = new Set(leaves.map((x) => String(x.properties?.id)));
        propose(`in this cluster`, X.eligible().filter((x) => x.kind === 'deal' && ids.has(x.id)));
      });
      return true;
    }
    if (tool === 'cluster') { X.toast(cl ? 'Tap a numbered cluster to select its properties.' : 'Clusters appear on the Deal Map.', true); return true; }
  }
  if (tool === 'tap' || tool === 'cluster') {
    const hits = map.queryRenderedFeatures(box, { layers: [...X.pinLayers(), 'sel-ring'] });
    const f = hits.find((h) => h.layer.id !== 'sel-ring') ?? hits[0];
    if (!f) return true; // a tap on empty map does nothing while selecting (no zone or card opens)
    if (f.layer.id === 'sel-ring') { removeKey(String(f.properties?.key)); return true; }
    const id = String(f.properties?.id); const kind = X.mode() === 'deals' ? 'deal' : 'comp';
    const item = X.eligible().find((x) => x.kind === kind && x.id === id) ?? picked.get(`${kind}:${id}`);
    if (item) toggle(item); else X.toast('That pin is hidden by the active filters.', true);
    return true;
  }
  return true;
}
function wireBox() {
  const map = X.map; const host = map.getContainer();
  let s: { x: number; y: number } | null = null;
  const rel = (e: PointerEvent) => { const r = host.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  host.addEventListener('pointerdown', (e) => {
    if (!active || tool !== 'box' || !(e.target as HTMLElement).closest('canvas')) return;
    s = rel(e); host.setPointerCapture(e.pointerId); Object.assign(boxEl.style, { left: `${s.x}px`, top: `${s.y}px`, width: '0px', height: '0px' }); boxEl.hidden = false; e.preventDefault();
  });
  host.addEventListener('pointermove', (e) => {
    if (!s) return; const p = rel(e);
    Object.assign(boxEl.style, { left: `${Math.min(s.x, p.x)}px`, top: `${Math.min(s.y, p.y)}px`, width: `${Math.abs(p.x - s.x)}px`, height: `${Math.abs(p.y - s.y)}px` });
  });
  const end = (e: PointerEvent) => {
    if (!s) return; const p = rel(e); const a = s; s = null; boxEl.hidden = true;
    if (Math.abs(p.x - a.x) < 6 && Math.abs(p.y - a.y) < 6) return;
    const x0 = Math.min(a.x, p.x), x1 = Math.max(a.x, p.x), y0 = Math.min(a.y, p.y), y1 = Math.max(a.y, p.y);
    const inBox = X.eligible().filter((x) => { const q = map.project([x.lon, x.lat]); return q.x >= x0 && q.x <= x1 && q.y >= y0 && q.y <= y1; });
    const n = addAll(inBox);
    X.toast(inBox.length ? `Added ${n} propert${n === 1 ? 'y' : 'ies'} from the box${inBox.length > n ? ` (${inBox.length - n} already selected)` : ''}. Tap a pin to remove it.` : 'No properties in that box match the active map filters.', !inBox.length);
    tool = 'tap'; applyTool(); render();
  };
  host.addEventListener('pointerup', end); host.addEventListener('pointercancel', () => { s = null; boxEl.hidden = true; });
}
function onBar(e: Event) {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-sel]'); if (!b) return;
  const a = b.dataset.sel;
  if (a === 'tool') {
    tool = b.dataset.tool as Tool; pending = null; pendingChoices = null; drawPts = []; drawArea(null); applyTool();
    if (tool === 'view') { const vb = X.viewBounds(); propose('in view', X.eligible().filter((x) => vb.contains([x.lon, x.lat]))); tool = 'tap'; applyTool(); }
    render(); return;
  }
  if (a === 'add' && pending) { const n = addAll(pending.items); X.toast(`Added ${n} propert${n === 1 ? 'y' : 'ies'} ${pending.label}${pending.items.length > n ? ` (${pending.items.length - n} already selected)` : ''}. Tap a pin to remove it.`); pending = null; drawArea(null); if (tool === 'draw') tool = 'tap'; applyTool(); render(); return; }
  if (a === 'choose' && pendingChoices) { const c = pendingChoices[Number(b.dataset.i)]; propose(c.label, c.items, c.ring); return; }
  if (a === 'cancel') { pending = null; pendingChoices = null; drawPts = []; drawArea(null); render(); return; }
  if (a === 'draw-undo') { drawPts.pop(); drawArea(null, drawPts); render(); return; }
  if (a === 'draw-finish' && drawPts.length >= 3) {
    const ring: [number, number][][] = [[...drawPts, drawPts[0]]];
    const inside = (lon: number, lat: number) => { let ins = false; const r = ring[0]; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) ins = !ins; } return ins; };
    drawPts = []; propose('inside the boundary', X.eligible().filter((x) => inside(x.lon, x.lat)), ring); return;
  }
}
/** The floating bar holds the selection tools; the count and the group actions live in the sidebar. */
function render() {
  const n = picked.size;
  btn.innerHTML = `${ICON.select}<span>${active ? 'Done selecting' : n ? `Select Properties (${n})` : 'Select Properties'}</span>`;
  btn.setAttribute('aria-pressed', String(active));
  bar.hidden = !active;
  if (!active) { bar.innerHTML = ''; return; }
  const deals = X.mode() === 'deals';
  const tools: Tool[] = ['tap', 'box', 'cluster', 'area', 'draw', 'view'];
  const conf = pending ? `<div class="sel-confirm" role="alert"><span><strong>${pending.items.length}</strong> propert${pending.items.length === 1 ? 'y' : 'ies'} ${esc(pending.label)} match the active filters.</span><button type="button" class="btn" data-sel="add">Add ${pending.items.length}</button><button type="button" class="btn ghost" data-sel="cancel">Cancel</button></div>`
    : pendingChoices ? `<div class="sel-confirm" role="alert"><span>Select every property</span>${pendingChoices.map((c, i) => `<button type="button" class="btn ghost" data-sel="choose" data-i="${i}">${esc(c.label.replace(/^in /, ''))} (${c.items.length})</button>`).join('')}<button type="button" class="btn ghost" data-sel="cancel">Cancel</button></div>` : '';
  const draw = tool === 'draw' && !pending ? `<div class="sel-confirm"><span>Tap the map to add corners · ${drawPts.length} corner${drawPts.length === 1 ? '' : 's'}${drawPts.length < 3 ? ' (at least 3)' : ''}</span><button type="button" class="btn" data-sel="draw-finish"${drawPts.length >= 3 ? '' : ' disabled'}>Finish boundary</button><button type="button" class="btn ghost" data-sel="draw-undo"${drawPts.length ? '' : ' disabled'}>Undo corner</button></div>` : '';
  const hint = tool === 'tap' ? 'Tap or click pins to add or remove them. Pan and zoom as usual.' : tool === 'box' ? 'Drag a box around properties. Zoom with the wheel or buttons.' : tool === 'cluster' ? (deals ? 'Tap a numbered cluster.' : 'Clusters appear on the Deal Map; switch views to use them.') : tool === 'area' ? 'Tap inside an Offer Zone or neighborhood.' : '';
  bar.innerHTML = `<div class="sel-tools" role="radiogroup" aria-label="Selection method">${tools.map((t) => `<button type="button" role="radio" data-sel="tool" data-tool="${t}" aria-checked="${t === tool}"${t === 'cluster' && !deals ? ' title="Clusters appear on the Deal Map"' : ''}>${TOOL_LABEL[t]}</button>`).join('')}</div>
    ${hint ? `<p class="sel-hint">${hint}</p>` : ''}${conf}${draw}`;
}
export function refreshSelectBar() { if (bar) render(); }

const plural = (n: number) => `${n} propert${n === 1 ? 'y' : 'ies'}`;
/** The working selection in the side panel while selecting. Newest rows first. */
export function selectionSidebarHtml() {
  const items = selectedItems().reverse(); const n = items.length;
  return `<div class="sel-side">
    <div class="sel-side-top">
      <div class="panel-head"><div><h2><span data-sel-count>${n} selected</span></h2><p class="muted">Working selection · not saved until you save it</p></div></div>
      <div class="sel-side-actions"><button type="button" class="btn" data-action="sel-review"${n ? '' : ' disabled'}>${ICON.review}<span>Review Selection</span></button><button type="button" class="btn text" data-action="sel-clear"${n ? '' : ' disabled'}>Clear Selection</button></div>
    </div>
    ${n ? `<ul class="sel-rows" aria-label="Selected properties">${items.map((x) => `<li class="sel-row${x.key === focusKey ? ' on' : ''}${fresh.has(x.key) ? ' fresh' : ''}" data-sel-key="${esc(x.key)}">
        <button type="button" class="sel-loc" data-action="sel-locate" data-key="${esc(x.key)}" title="Show on the map" aria-label="Show ${esc(x.address)} on the map"><span class="row-title">${esc(x.address)}</span><span class="row-sub">${esc(x.recordType ?? '')}</span></button>
        <button type="button" class="icon-btn" data-action="sel-remove" data-key="${esc(x.key)}" aria-label="Remove ${esc(x.address)} from the selection">${ICON.x}</button></li>`).join('')}</ul>`
      : '<div class="empty sel-empty"><p>Nothing selected yet.</p><p class="muted small">Tap pins, drag a box, or pick a cluster, zone, neighborhood or boundary with the tools above the map. Properties appear here as you add them.</p></div>'}
  </div>`;
}

// ---------------------------------------------------------------- Review Selection popup
export function openReview() {
  if (!picked.size) return;
  reviewReturn = document.activeElement as HTMLElement | null;
  if (!review) {
    review = document.createElement('div'); review.id = 'sel-review'; review.className = 'sel-review-backdrop';
    review.setAttribute('role', 'dialog'); review.setAttribute('aria-modal', 'true'); review.setAttribute('aria-labelledby', 'sr-title');
    review.addEventListener('click', onReview);
    review.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (review?.querySelector('.sr-menu-list:not([hidden])')) { toggleMenu(false); return; }
      closeReview();
    });
    document.body.append(review);
  }
  renderReview();
  review.querySelector<HTMLElement>('.sr-toolbar [data-sr="save"]')?.focus();
}
export function closeReview() {
  if (!review) return;
  review.remove(); review = null;
  const r = reviewReturn; reviewReturn = null;
  if (r && document.contains(r)) r.focus();
}
function toggleMenu(open?: boolean) {
  const b = review?.querySelector<HTMLButtonElement>('[data-sr="more"]'); const m = review?.querySelector<HTMLElement>('.sr-menu-list'); if (!b || !m) return;
  const show = open ?? m.hidden; m.hidden = !show; b.setAttribute('aria-expanded', String(show));
  if (show) m.querySelector<HTMLElement>('button:not([disabled])')?.focus();
}
function renderReview() {
  if (!review) return;
  const items = selectedItems(); const n = items.length;
  const subj = X.subject(); const off = X.offline();
  const scroll = review.querySelector('.sr-body')?.scrollTop ?? 0;
  const dis = (cond: boolean) => (cond ? ' disabled' : '');
  review.innerHTML = `<div class="sel-review">
    <header class="sr-head">
      <div class="sr-title"><h2 id="sr-title">Review Selection</h2><p class="muted"><strong data-sr-count>${plural(n)}</strong> selected · working selection, not saved yet</p></div>
      <button type="button" class="icon-btn sr-close" data-sr="close" aria-label="Close Review Selection">${ICON.x}</button>
      <div class="sr-toolbar" role="toolbar" aria-label="Selection actions">
        <button type="button" class="btn" data-sr="save"${dis(!n || !!off)}>${ICON.save}<span>Save to List</span></button>
        <button type="button" class="btn ghost" data-sr="export"${dis(!n)}>${ICON.csv}<span>Export CSV</span></button>
        <button type="button" class="btn ghost" data-sr="fit"${dis(!n)}>${ICON.pin}<span>Show on Map</span></button>
        <div class="sr-menu"><button type="button" class="btn ghost" data-sr="more" aria-haspopup="menu" aria-expanded="false"${dis(!n)}>${ICON.more}<span>More Actions</span></button>
          <div class="sr-menu-list" role="menu" hidden>
            <button type="button" role="menuitem" data-sr="comps"${dis(!subj)}>Use as Comps<small>${subj ? `Add eligible properties to the comp set for ${esc(subj)}` : 'Open a property first'}</small></button>
            <button type="button" role="menuitem" data-sr="assign"${dis(!!off)}>Assign and follow up…<small>Save to a list with an assignee, next step and due date</small></button>
            <button type="button" role="menuitem" data-sr="drafts"${dis(!!off)}>Draft Offers…<small>Shows which properties are eligible before anything is created</small></button>
            <hr><button type="button" role="menuitem" data-sr="clear" class="danger-text">Clear Selection</button>
          </div></div>
      </div>
    </header>
    <div class="sr-body">${n ? `<table class="sr-table"><thead><tr><th scope="col">Address</th><th scope="col">Record type</th><th scope="col">ZIP</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead><tbody>
      ${items.map((x) => `<tr data-sel-key="${esc(x.key)}"><th scope="row">${esc(x.address)}</th><td>${esc(x.recordType ?? '')}</td><td>${esc(x.zip ?? '')}</td><td class="acts"><button type="button" class="icon-btn" data-sr="remove" data-key="${esc(x.key)}" aria-label="Remove ${esc(x.address)} from the selection">${ICON.x}</button></td></tr>`).join('')}
      </tbody></table>` : '<p class="empty">Nothing selected. Close this and select properties on the map.</p>'}</div>
  </div>`;
  const body = review.querySelector('.sr-body'); if (body) body.scrollTop = scroll;
}
function onReview(e: Event) {
  const t = e.target as HTMLElement;
  if (t === review) { closeReview(); return; } // the backdrop
  const b = t.closest<HTMLElement>('[data-sr]');
  if (!b) { if (!t.closest('.sr-menu')) toggleMenu(false); return; }
  const a = b.dataset.sr!;
  if (a === 'close') { closeReview(); return; }
  if (a === 'more') { toggleMenu(); return; }
  if (a === 'remove') { removeKey(b.dataset.key!); (review?.querySelector<HTMLElement>('[data-sr="remove"]') ?? review?.querySelector<HTMLElement>('[data-sr="close"]'))?.focus(); return; }
  if (a === 'clear') { clearSelection(); return; }
  toggleMenu(false);
  if (a === 'fit') { closeReview(); X.run('fit'); return; }
  X.run(a as SelAction);
}
