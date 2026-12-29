// Spreadsheet View: one reusable grid for the Deal Map and the Offer Map. The host gives it the rows its map is showing
// (same records, same filters), the column definitions and the actions; the grid owns layout only: which columns show,
// their order and widths, the sort, the Manage fields drawer and named saved views.
//
// Where preferences live
//   - The working layout (columns, order, widths, sort, active view) is kept per map in this browser:
//     localStorage rgmaps.grid.deals / rgmaps.grid.offers.
//   - Named saved views are personal records on the server (collection gridviews, visible only to their owner), so they
//     follow the person to another browser. If the server cannot be reached they are kept in this browser instead
//     (localStorage rgmaps.gridviews.local) and say so.
import { esc } from './data';
import { apiGet, apiPost } from './api';
import { activeDefs, chipText, filtersDrawerHtml, nextValue, valueOf, type FDef, type FState, type FVal } from './grid-filters';
import './grid.css';

export type Cell = string | number | null | undefined;
export interface Col<R> {
  id: string; label: string;
  /** Value used for sorting and CSV export (null/undefined = missing, shown as a dash; 0 is a real zero). */
  get: (r: R) => Cell;
  /** Cell HTML; defaults to the escaped value (or a dash). */
  html?: (r: R) => string;
  kind?: 'text' | 'money' | 'number' | 'date';
  width?: number;
  /** Set when the person may not see this field: it is never offered and never shown or exported. */
  restricted?: string | null;
  /** Set when RG Maps has no source for this field: listed in Manage fields as not available, with who owns it. */
  unmapped?: string | null;
  /** Shown in the grid but never written to a CSV (seller contact details, as in list exports). */
  noExport?: boolean;
  /** Where the value comes from (shown as the header tooltip and in Manage fields). */
  source?: string;
}
export interface Layout { cols: string[]; widths: Record<string, number>; sort: { col: string; dir: 'asc' | 'desc' } | null; viewId: string | null }
export interface SavedView { id: string; owner?: string; map: string; name: string; columns: string[]; widths: Record<string, number>; sort: Layout['sort']; filters: unknown; updatedAt?: string; local?: boolean }
export interface GridHost<R> {
  key: 'deals' | 'offers'; title: string; noun: [string, string];
  columns: () => Col<R>[]; defaults: string[];
  rowId: (r: R) => string; rows: () => R[];
  selected: () => string | null;
  /** Filters shown above the grid (the same controls and state the map uses). */
  filtersHtml: () => string; filterNote: () => string;
  getFilters: () => unknown;
  /** Apply a saved view's filters. May return a note for the person (filters it could not apply). */
  setFilters: (f: unknown) => string | void;
  /** Row-level HTML for the pinned Address cell's actions (Show on Map, Open). */
  addressHtml: (r: R) => string;
  onClick: (el: HTMLElement, e: MouseEvent) => boolean;
  onChange?: (el: HTMLElement) => boolean;
  toast: (m: string, bad?: boolean) => void;
  exportName: () => string;
  /** The Filters control: definitions, the current values, and how to change them (the host re-renders map and grid). */
  filters?: { defs: () => FDef<R>[]; state: () => FState; set: (id: string, v: FVal | null) => void; clear: () => void };
}
/** JSON with sorted keys, so a saved view compares equal whatever order its fields were written in. */
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Record<string, unknown>)[k]])) : x));
export const PINNED = 'address';
const MIN_W = 60, MAX_W = 640;
const DEFAULT_W: Record<NonNullable<Col<unknown>['kind']>, number> = { text: 150, money: 120, number: 90, date: 120 };
const dash = '<span class="gv-dash" aria-label="Not recorded">—</span>';

export interface Grid { render: () => void; root: HTMLElement; layout: () => Layout; openFields: () => void; closeFields: () => void; reloadViews: () => Promise<void> }

export function createGrid<R>(host: GridHost<R>, mount: HTMLElement): Grid {
  const LKEY = `rgmaps.grid.${host.key}`;
  const root = document.createElement('section');
  root.className = 'grid-view'; root.dataset.grid = host.key; root.setAttribute('aria-label', `${host.title} spreadsheet`); root.hidden = true;
  mount.append(root);
  let layout: Layout = load();
  let views: SavedView[] = []; let viewsWhere: 'server' | 'local' = 'server'; let viewsLoaded = false;
  let drawerOpen = false; let viewsOpen = false; let fieldQ = ''; let announce = '';
  let filtersOpen = false; const fOpen = new Set<string>(); let focusSaveAs = false;
  let lastSelected: string | null = null;

  const cols = () => host.columns();
  const allowed = () => cols().filter((c) => !c.restricted && !c.unmapped);
  const colById = (id: string) => allowed().find((c) => c.id === id) ?? null;
  function load(): Layout {
    try {
      const v = JSON.parse(localStorage.getItem(LKEY) ?? 'null');
      if (v && Array.isArray(v.cols)) return { cols: v.cols.map(String), widths: v.widths && typeof v.widths === 'object' ? v.widths : {}, sort: v.sort ?? null, viewId: v.viewId ?? null };
    } catch { /* fall through */ }
    return { cols: [...host.defaults], widths: {}, sort: null, viewId: null };
  }
  function save() { try { localStorage.setItem(LKEY, JSON.stringify(layout)); } catch { /* private mode: this visit only */ } }
  /** Columns to draw: Address pinned first, then the chosen order, dropping any the person may not see. */
  function shown(): Col<R>[] {
    const out: Col<R>[] = []; const pin = colById(PINNED); if (pin) out.push(pin);
    for (const id of layout.cols) { if (id === PINNED) continue; const c = colById(id); if (c && !out.some((x) => x.id === c.id)) out.push(c); }
    return out;
  }
  const widthOf = (c: Col<R>) => Math.max(MIN_W, Math.min(MAX_W, layout.widths[c.id] ?? c.width ?? DEFAULT_W[c.kind ?? 'text']));
  const cellHtml = (c: Col<R>, r: R) => { if (c.html) return c.html(r); const v = c.get(r); return v == null || v === '' ? dash : esc(String(v)); };

  function sorted(rows: R[]): R[] {
    const s = layout.sort; const c = s ? colById(s.col) : null; if (!s || !c) return rows;
    const dir = s.dir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = c.get(a), y = c.get(b);
      const xm = x == null || x === '', ym = y == null || y === '';
      if (xm || ym) return xm && ym ? 0 : xm ? 1 : -1; // missing values last, whichever direction
      if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
      return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' }) * dir;
    });
  }

  // ------------------------------------------------------------------ render
  function render() {
    if (root.hidden) return;
    const scroller = root.querySelector<HTMLElement>('.gv-scroll');
    const keep = scroller ? { x: scroller.scrollLeft, y: scroller.scrollTop } : null;
    const fBody = root.querySelector<HTMLElement>('.gv-fdrawer .gv-drawer-body'); const fKeep = fBody?.scrollTop ?? 0;
    const focusSel = focusKey();
    const rows = sorted(host.rows());
    const list = shown();
    const total = list.reduce((n, c) => n + widthOf(c), 0);
    const sel = host.selected();
    const active = views.find((v) => v.id === layout.viewId) ?? null;
    const dirty = active ? isDirty(active) : false;
    const F = host.filters; const fDefs = F ? F.defs() : []; const fState = F ? F.state() : {};
    const act = F ? activeDefs(fDefs, fState) : [];
    root.innerHTML = `
      <div class="gv-bar">
        <div class="gv-filters">${host.filtersHtml()}</div>
        ${F ? `<div class="gv-frow">
          <button type="button" class="btn ${act.length ? 'secondary' : 'ghost'} sm" data-gv="filters" aria-expanded="${filtersOpen}" aria-controls="gv-filters-${host.key}">Filters${act.length ? ` <span class="gv-fcount" aria-label="${act.length} active">${act.length}</span>` : ''}</button>
          ${act.length ? `<ul class="gv-fchips" aria-label="Active filters">${act.map((d) => { const t = chipText(d, valueOf(d, fState)!); return `<li class="gv-fchip"><span title="${esc(t)}">${esc(t)}</span><button type="button" data-gv-fremove="${d.id}" aria-label="Remove filter ${esc(t)}">✕</button></li>`; }).join('')}</ul>
          <button type="button" class="btn ghost sm" data-gv="filters-clear">Clear Filters</button>` : ''}
        </div>` : ''}
        <div class="gv-tools">
          <span class="gv-count" aria-live="polite"><strong>${rows.length}</strong> ${rows.length === 1 ? host.noun[0] : host.noun[1]}</span>
          <div class="gv-views-wrap">
            <button type="button" class="btn ghost sm gv-views-btn" data-gv="views" aria-expanded="${viewsOpen}" aria-haspopup="true">View: <strong>${esc(active?.name ?? 'Default')}</strong></button>
            ${viewsOpen ? viewsMenu(active, dirty) : ''}
          </div>
          ${active && dirty ? `<span class="gv-unsaved" role="status">Unsaved changes</span><button type="button" class="btn primary sm" data-gv="view-update">Update Saved View</button><button type="button" class="btn ghost sm" data-gv="view-saveas">Save as New View</button>` : ''}
          <button type="button" class="btn ghost sm" data-gv="fields" aria-expanded="${drawerOpen}" aria-controls="gv-fields-${host.key}">Manage fields</button>
          <button type="button" class="btn ghost sm" data-gv="export"${rows.length ? '' : ' disabled'}>Export CSV</button>
        </div>
        ${host.filterNote() ? `<p class="gv-note muted small">${host.filterNote()}</p>` : ''}
      </div>
      <div class="gv-scroll" tabindex="0" role="region" aria-label="${esc(host.title)} records">
        <table class="gv-table" style="width:${total}px" aria-rowcount="${rows.length + 1}">
          <colgroup>${list.map((c) => `<col data-col="${c.id}" style="width:${widthOf(c)}px">`).join('')}</colgroup>
          <thead><tr>${list.map((c, i) => headHtml(c, i)).join('')}</tr></thead>
          <tbody>${rows.length ? rows.slice(0, 3000).map((r) => { const id = host.rowId(r); return `<tr data-row="${esc(id)}"${id === sel ? ' class="is-selected" aria-selected="true"' : ''}>${list.map((c, i) => `<td class="${c.id === PINNED ? 'gv-pin' : ''} ${c.kind === 'money' || c.kind === 'number' ? 'num' : ''}"${i === 0 ? ' scope="row"' : ''}>${c.id === PINNED ? `<div class="gv-addr-cell">${cellHtml(c, r)}${host.addressHtml(r)}</div>` : cellHtml(c, r)}</td>`).join('')}</tr>`; }).join('')
            : `<tr class="gv-empty"><td colspan="${list.length}"><div><p>No ${host.noun[1]} match these filters.</p><p class="muted small">Change the filters above (they are the same filters the map uses).</p></div></td></tr>`}</tbody>
        </table>
      </div>
      <div class="gv-live sr-only" aria-live="polite">${esc(announce)}</div>
      ${drawerOpen ? drawerHtml() : ''}
      ${filtersOpen && F ? `<aside class="gv-drawer gv-fdrawer" id="gv-filters-${host.key}" role="dialog" aria-modal="false" aria-labelledby="gv-filters-title-${host.key}">
        <header><h2 id="gv-filters-title-${host.key}">Filters</h2><button type="button" class="icon-btn" data-gv="filters-close" aria-label="Close Filters">✕</button></header>
        <p class="muted small">${esc(host.title)}: the map and this spreadsheet use the same filters. A record with no value for a field is left out by that field’s min/max; choose “Not recorded” or “Include not recorded” to keep it.</p>
        <div class="gv-drawer-body">${filtersDrawerHtml(fDefs, fState, fOpen)}</div>
        <footer><button type="button" class="btn ghost" data-gv="filters-clear"${act.length ? '' : ' disabled'}>Clear Filters</button><button type="button" class="btn primary" data-gv="filters-close">Done</button></footer>
      </aside>` : ''}`;
    announce = '';
    const fb = root.querySelector<HTMLElement>('.gv-fdrawer .gv-drawer-body'); if (fb) fb.scrollTop = fKeep;
    const sc = root.querySelector<HTMLElement>('.gv-scroll')!;
    if (keep) { sc.scrollLeft = keep.x; sc.scrollTop = keep.y; }
    if (sel && sel !== lastSelected) root.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(sel)}"]`)?.scrollIntoView({ block: 'nearest' });
    lastSelected = sel;
    if (focusSel) (root.querySelector<HTMLElement>(focusSel))?.focus();
    if (focusSaveAs) { focusSaveAs = false; root.querySelector<HTMLElement>('[data-gv-viewname="new"]')?.focus(); }
  }
  function focusKey(): string | null {
    const a = document.activeElement as HTMLElement | null; if (!a || !root.contains(a)) return null;
    for (const attr of ['data-gf-num', 'data-gf-date']) if (a.hasAttribute(attr)) return `[${attr}="${CSS.escape(a.getAttribute(attr) ?? '')}"][data-k="${a.dataset.k}"]`;
    for (const attr of ['data-gf-opt', 'data-gf-preset', 'data-gf-end']) if (a.hasAttribute(attr)) return `[${attr}="${CSS.escape(a.getAttribute(attr) ?? '')}"][value="${CSS.escape((a as HTMLInputElement).value)}"]`;
    if (a.hasAttribute('data-gf-none')) return `[data-gf-none="${CSS.escape(a.getAttribute('data-gf-none') ?? '')}"]`;
    if (a.tagName === 'SUMMARY' && a.parentElement?.dataset.gfDef) return `[data-gf-def="${CSS.escape(a.parentElement.dataset.gfDef)}"] > summary`;
    for (const attr of ['data-gv-move', 'data-gv-handle', 'data-gv-check', 'data-gv-sort', 'data-gv-resize', 'data-gv-fq', 'data-gv-viewname']) if (a.hasAttribute(attr)) return `[${attr}="${CSS.escape(a.getAttribute(attr) ?? '')}"]${a.dataset.dir ? `[data-dir="${a.dataset.dir}"]` : ''}`;
    if (a.dataset.gv) return `[data-gv="${CSS.escape(a.dataset.gv)}"]`;
    return null;
  }
  function headHtml(c: Col<R>, i: number) {
    const s = layout.sort?.col === c.id ? layout.sort.dir : null;
    const aria = s === 'asc' ? 'ascending' : s === 'desc' ? 'descending' : 'none';
    return `<th scope="col" class="${c.id === PINNED ? 'gv-pin' : ''} ${c.kind === 'money' || c.kind === 'number' ? 'num' : ''}" aria-sort="${aria}" data-col="${c.id}"${i === 0 ? '' : ''}>
      <button type="button" class="gv-sort" data-gv-sort="${c.id}" title="${esc(c.source ? `${c.label}: ${c.source}` : c.label)}. Select to sort.">${esc(c.label)}<span class="gv-arrow" aria-hidden="true">${s === 'asc' ? '▲' : s === 'desc' ? '▼' : ''}</span></button>
      <span class="gv-resize" role="separator" aria-orientation="vertical" tabindex="0" data-gv-resize="${c.id}" aria-label="Resize ${esc(c.label)} column" aria-valuemin="${MIN_W}" aria-valuemax="${MAX_W}" aria-valuenow="${widthOf(c)}" title="Drag to resize. With the keyboard: arrow keys."></span></th>`;
  }

  // ------------------------------------------------------------------ Manage fields drawer
  function drawerHtml() {
    const all = cols();
    const q = fieldQ.trim().toLowerCase();
    const match = (c: Col<R>) => !q || c.label.toLowerCase().includes(q);
    const vis = shown().filter((c) => c.id !== PINNED);
    const visIds = new Set(vis.map((c) => c.id));
    const hidden = allowed().filter((c) => c.id !== PINNED && !visIds.has(c.id)).sort((a, b) => a.label.localeCompare(b.label));
    const unavailable = all.filter((c) => c.restricted || c.unmapped);
    const pin = colById(PINNED);
    const item = (c: Col<R>, i: number, n: number) => `<li class="gv-field" data-field="${c.id}">
        <button type="button" class="gv-handle" data-gv-handle="${c.id}" aria-label="Reorder ${esc(c.label)}: position ${i + 2} of ${n + 1}. Use the up and down arrow keys to move it." title="Drag to reorder, or focus and use the arrow keys"><svg viewBox="0 0 12 18" width="10" height="16" aria-hidden="true"><g fill="currentColor"><circle cx="3" cy="3" r="1.5"/><circle cx="9" cy="3" r="1.5"/><circle cx="3" cy="9" r="1.5"/><circle cx="9" cy="9" r="1.5"/><circle cx="3" cy="15" r="1.5"/><circle cx="9" cy="15" r="1.5"/></g></svg></button>
        <label><input type="checkbox" data-gv-check="${c.id}" checked> <span>${esc(c.label)}</span></label>
        <span class="gv-move"><button type="button" class="gv-mv" data-gv-move="${c.id}" data-dir="up" aria-label="Move ${esc(c.label)} up"${i === 0 ? ' disabled' : ''}>↑</button><button type="button" class="gv-mv" data-gv-move="${c.id}" data-dir="down" aria-label="Move ${esc(c.label)} down"${i === n - 1 ? ' disabled' : ''}>↓</button></span></li>`;
    return `<aside class="gv-drawer" id="gv-fields-${host.key}" role="dialog" aria-modal="false" aria-labelledby="gv-fields-title-${host.key}">
      <header><h2 id="gv-fields-title-${host.key}">Manage fields</h2><button type="button" class="icon-btn" data-gv="fields-close" aria-label="Close Manage fields">✕</button></header>
      <p class="muted small">${esc(host.title)} only. Changes apply right away and are remembered in this browser; save them as a named view to keep them with your filters and sort.</p>
      <label class="gv-fsearch"><span class="sr-only">Search fields</span><input type="search" placeholder="Search fields" value="${esc(fieldQ)}" data-gv-fq="1"></label>
      <div class="gv-drawer-body">
        <h3>Shown <span class="muted">(${vis.length + (pin ? 1 : 0)})</span></h3>
        <ul class="gv-fields" data-gv-list="shown">
          ${pin ? `<li class="gv-field pinned"><span class="gv-lock" aria-hidden="true">📌</span><span class="gv-pinned-label">${esc(pin.label)}</span><span class="muted small">Pinned on the left</span></li>` : ''}
          ${vis.filter(match).map((c) => item(c, vis.indexOf(c), vis.length)).join('')}
        </ul>
        <h3>Hidden <span class="muted">(${hidden.length})</span></h3>
        <ul class="gv-fields">${hidden.filter(match).map((c) => `<li class="gv-field off" data-field="${c.id}"><span class="gv-handle-sp" aria-hidden="true"></span><label><input type="checkbox" data-gv-check="${c.id}"> <span>${esc(c.label)}</span></label></li>`).join('') || '<li class="muted small gv-none">None</li>'}</ul>
        ${unavailable.filter(match).length ? `<h3>Not available</h3><ul class="gv-fields na">${unavailable.filter(match).map((c) => `<li class="gv-field na"><span class="gv-handle-sp" aria-hidden="true"></span><span><span class="gv-na-label">${esc(c.label)}</span><span class="muted small">${esc(c.restricted ?? c.unmapped ?? '')}</span></span></li>`).join('')}</ul>` : ''}
      </div>
      <footer><button type="button" class="btn ghost" data-gv="reset">Reset to defaults</button><button type="button" class="btn primary" data-gv="fields-close">Done</button></footer>
    </aside>`;
  }
  function visibleOrder() { return shown().filter((c) => c.id !== PINNED).map((c) => c.id); }
  function move(id: string, to: number) {
    const order = visibleOrder(); const from = order.indexOf(id); if (from < 0) return;
    to = Math.max(0, Math.min(order.length - 1, to)); if (to === from) return;
    order.splice(from, 1); order.splice(to, 0, id);
    layout = { ...layout, cols: [PINNED, ...order] }; save();
    announce = `${colById(id)?.label ?? id} moved to position ${to + 2} of ${order.length + 1}.`;
    render();
  }

  // ------------------------------------------------------------------ saved views
  function viewsMenu(active: SavedView | null, dirty: boolean) {
    const mine = views.filter((v) => v.map === host.key).sort((a, b) => a.name.localeCompare(b.name));
    return `<div class="gv-menu" role="menu" aria-label="Saved views">
      <button type="button" role="menuitemradio" aria-checked="${!active}" data-gv="view-default">Default <span class="muted small">default columns</span></button>
      ${mine.map((v) => `<button type="button" role="menuitemradio" aria-checked="${v.id === active?.id}" data-gv="view-open" data-view="${esc(v.id)}">${esc(v.name)}${v.local ? ' <span class="muted small">this browser</span>' : ''}</button>`).join('')}
      <hr>
      ${active && dirty ? `<button type="button" role="menuitem" data-gv="view-update">Update Saved View “${esc(active.name)}”</button>` : ''}
      <form class="gv-newview" data-gv-form="save"><label><span class="small">Save as New View: the current filters, sort, columns, order and widths</span><input name="name" data-gv-viewname="new" placeholder="View name" maxlength="80" required></label><button type="submit" class="btn primary sm">Save as New View</button></form>
      ${active ? `<button type="button" role="menuitem" class="danger-text" data-gv="view-delete">Delete “${esc(active.name)}”</button>` : ''}
      <p class="muted small gv-where">${viewsWhere === 'server' ? 'Saved views are personal and follow your sign-in.' : 'Saved views are kept in this browser: the server could not be reached.'}</p>
    </div>`;
  }
  function snapshot() { return { columns: [PINNED, ...visibleOrder()], widths: { ...layout.widths }, sort: layout.sort, filters: host.getFilters() }; }
  function isDirty(v: SavedView) { const s = snapshot(); return stable([s.columns, s.widths, s.sort, s.filters]) !== stable([v.columns, v.widths ?? {}, v.sort ?? null, v.filters ?? null]); }
  const LOCAL = 'rgmaps.gridviews.local';
  const localViews = (): SavedView[] => { try { return (JSON.parse(localStorage.getItem(LOCAL) ?? '[]') as SavedView[]).map((v) => ({ ...v, local: true })); } catch { return []; } };
  const saveLocal = (list: SavedView[]) => { try { localStorage.setItem(LOCAL, JSON.stringify(list.filter((v) => v.local))); } catch { /* ignore */ } };
  async function reloadViews() {
    try { views = [...await apiGet<SavedView[]>('/api/store/gridviews'), ...localViews()]; viewsWhere = 'server'; }
    catch { views = localViews(); viewsWhere = 'local'; }
    viewsLoaded = true;
    if (layout.viewId && !views.some((v) => v.id === layout.viewId)) { layout = { ...layout, viewId: null }; save(); }
  }
  function applyView(v: SavedView | null) {
    if (!v) { layout = { cols: [...host.defaults], widths: {}, sort: null, viewId: null }; save(); viewsOpen = false; render(); return; }
    layout = { cols: v.columns?.length ? v.columns : [...host.defaults], widths: v.widths ?? {}, sort: v.sort ?? null, viewId: v.id }; save();
    viewsOpen = false;
    const note = v.filters != null ? host.setFilters(v.filters) : undefined; // the host re-renders the map and the grid
    render();
    host.toast(`Opened view “${v.name}”.${note ? ` ${note}` : ''}`, !!note);
  }
  async function saveNew(name: string) {
    const body = { map: host.key, name, ...snapshot() };
    if (viewsWhere === 'local') {
      if (views.some((v) => v.map === host.key && v.name.toLowerCase() === name.toLowerCase())) throw new Error('You already have a view with this name on this map.');
      const v: SavedView = { id: `LGV-${Date.now().toString(36)}`, ...body, local: true }; views.push(v); saveLocal(views); return v;
    }
    const v = await apiPost<SavedView>('/api/gridviews', body); views.push(v); return v;
  }
  async function update(v: SavedView) {
    const body = { name: v.name, ...snapshot() };
    if (v.local) { Object.assign(v, body); saveLocal(views); return; }
    const nv = await apiPost<SavedView>(`/api/gridviews/${encodeURIComponent(v.id)}`, body); Object.assign(v, nv);
  }
  async function remove(v: SavedView) {
    if (!v.local) await apiPost(`/api/gridviews/${encodeURIComponent(v.id)}/delete`, {});
    views = views.filter((x) => x.id !== v.id); if (v.local) saveLocal(views);
    if (layout.viewId === v.id) { layout = { ...layout, viewId: null }; save(); }
  }

  // ------------------------------------------------------------------ CSV
  function exportCsv() {
    const all = shown(); const list = all.filter((c) => !c.noExport); const left = all.filter((c) => c.noExport); const rows = sorted(host.rows());
    const cell = (v: Cell) => { const t = v == null ? '' : String(v); return /[",\n\r]/.test(t) || /^[=+\-@]/.test(t) ? `"${(/^[=+\-@]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"` : t; };
    const csv = [list.map((c) => cell(c.label)).join(','), ...rows.map((r) => list.map((c) => cell(c.get(r))).join(','))].join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = host.exportName(); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    host.toast(`Exported ${rows.length} ${rows.length === 1 ? host.noun[0] : host.noun[1]} with ${list.length} of the columns shown${left.length ? ` (${left.map((c) => c.label).join(', ')} not exported: seller contact details stay in RG Maps)` : ''}.`);
  }

  // ------------------------------------------------------------------ events
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const sortB = t.closest<HTMLElement>('[data-gv-sort]');
    if (sortB) {
      const id = sortB.dataset.gvSort!; const s = layout.sort;
      layout = { ...layout, sort: s?.col !== id ? { col: id, dir: 'asc' } : s.dir === 'asc' ? { col: id, dir: 'desc' } : null }; save();
      const c = colById(id); announce = layout.sort ? `Sorted by ${c?.label}, ${layout.sort.dir === 'asc' ? 'ascending' : 'descending'}.` : 'Sort cleared.';
      render(); return;
    }
    const fr = t.closest<HTMLElement>('[data-gv-fremove]'); if (fr) { const id = fr.dataset.gvFremove!; const d = host.filters?.defs().find((x) => x.id === id); host.filters?.set(id, null); announce = `${d?.label ?? 'Filter'} removed.`; queueMicrotask(() => root.querySelector<HTMLElement>('[data-gv-fremove], [data-gv="filters"]')?.focus()); return; }
    const fc = t.closest<HTMLElement>('[data-gf-clear]'); if (fc) { host.filters?.set(fc.dataset.gfClear!, null); return; }
    const mv = t.closest<HTMLElement>('[data-gv-move]');
    if (mv) { const id = mv.dataset.gvMove!; const i = visibleOrder().indexOf(id); move(id, mv.dataset.dir === 'up' ? i - 1 : i + 1); return; }
    const g = t.closest<HTMLElement>('[data-gv]');
    if (g) {
      switch (g.dataset.gv) {
        case 'filters': filtersOpen = !filtersOpen; drawerOpen = false; viewsOpen = false; render(); if (filtersOpen) root.querySelector<HTMLElement>('.gv-fdrawer summary, .gv-fdrawer input')?.focus(); return;
        case 'filters-close': filtersOpen = false; render(); root.querySelector<HTMLElement>('[data-gv="filters"]')?.focus(); return;
        case 'filters-clear': host.filters?.clear(); announce = 'All filters cleared.'; host.toast(`${host.title} filters cleared.${layout.viewId ? ' The saved view is still available in Views.' : ''}`); queueMicrotask(() => root.querySelector<HTMLElement>('[data-gv="filters"]')?.focus()); return;
        case 'view-saveas': viewsOpen = true; drawerOpen = false; focusSaveAs = true; if (!viewsLoaded) void reloadViews().then(render); render(); return;
        case 'fields': drawerOpen = !drawerOpen; filtersOpen = false; viewsOpen = false; render(); if (drawerOpen) root.querySelector<HTMLElement>('.gv-drawer [data-gv-fq]')?.focus(); return;
        case 'fields-close': drawerOpen = false; render(); root.querySelector<HTMLElement>('[data-gv="fields"]')?.focus(); return;
        case 'reset': layout = { ...layout, cols: [...host.defaults], widths: {}, sort: null }; save(); announce = 'Fields reset to the defaults.'; render(); host.toast(`${host.title} fields reset to the defaults.`); return;
        case 'export': exportCsv(); return;
        case 'views': viewsOpen = !viewsOpen; drawerOpen = false; if (viewsOpen && !viewsLoaded) void reloadViews().then(render); render(); return;
        case 'view-default': applyView(null); return;
        case 'view-open': { const v = views.find((x) => x.id === g.dataset.view); if (v) applyView(v); return; }
        case 'view-update': { const v = views.find((x) => x.id === layout.viewId); if (!v) return; void update(v).then(() => { viewsOpen = false; render(); host.toast(`Saved changes to “${v.name}”.`); }, (er: Error) => host.toast(er.message, true)); return; }
        case 'view-delete': { const v = views.find((x) => x.id === layout.viewId); if (!v || !confirm(`Delete the view “${v.name}”? The records are not changed.`)) return; void remove(v).then(() => { viewsOpen = false; render(); host.toast(`Deleted view “${v.name}”.`); }, (er: Error) => host.toast(er.message, true)); return; }
      }
    }
    if (host.onClick(t, e)) return;
    if (viewsOpen && !t.closest('.gv-menu')) { viewsOpen = false; render(); }
  });
  root.addEventListener('submit', (e) => {
    const f = (e.target as HTMLElement).closest<HTMLFormElement>('[data-gv-form="save"]'); if (!f) return;
    e.preventDefault();
    const name = (new FormData(f).get('name') as string ?? '').trim(); if (!name) return;
    void saveNew(name).then((v) => { layout = { ...layout, viewId: v.id }; save(); viewsOpen = false; render(); host.toast(`Saved view “${v.name}” for the ${host.title}.`); },
      (er: Error) => { host.toast(er.message, true); const inp = f.querySelector<HTMLInputElement>('input[name="name"]'); inp?.setAttribute('aria-invalid', 'true'); inp?.focus(); });
  });
  root.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.gvCheck) {
      const id = t.dataset.gvCheck; const order = visibleOrder();
      layout = { ...layout, cols: [PINNED, ...(t.checked ? [...order.filter((x) => x !== id), id] : order.filter((x) => x !== id))] }; save();
      announce = `${colById(id)?.label} ${t.checked ? 'shown' : 'hidden'}.`; render(); return;
    }
    const fid = t.dataset.gfOpt ?? t.dataset.gfNum ?? t.dataset.gfNone ?? t.dataset.gfEnd ?? t.dataset.gfPreset ?? t.dataset.gfDate;
    if (fid != null && host.filters && t.closest('.gv-fdrawer')) {
      const d = host.filters.defs().find((x) => x.id === fid); if (!d) return;
      host.filters.set(d.id, nextValue(d, valueOf(d, host.filters.state()), t)); return;
    }
    host.onChange?.(t);
  });
  // Which filter sections are expanded survives re-rendering.
  root.addEventListener('toggle', (e) => { const d = e.target as HTMLDetailsElement; const id = d.dataset?.gfDef; if (id) { if (d.open) fOpen.add(id); else fOpen.delete(id); } }, true);
  root.addEventListener('input', (e) => { const t = e.target as HTMLInputElement; if (t.dataset.gvFq) { fieldQ = t.value; render(); } });
  root.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.key === 'Enter' && (t.dataset.gfNum != null || t.dataset.gfDate != null)) { t.dispatchEvent(new Event('change', { bubbles: true })); return; }
    if (e.key === 'Escape' && filtersOpen && !viewsOpen) { filtersOpen = false; render(); root.querySelector<HTMLElement>('[data-gv="filters"]')?.focus(); e.stopPropagation(); return; }
    if (e.key === 'Escape') { if (viewsOpen) { viewsOpen = false; render(); root.querySelector<HTMLElement>('[data-gv="views"]')?.focus(); e.stopPropagation(); return; } if (drawerOpen) { drawerOpen = false; render(); root.querySelector<HTMLElement>('[data-gv="fields"]')?.focus(); e.stopPropagation(); return; } }
    if (t.dataset.gvHandle && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); const id = t.dataset.gvHandle; const i = visibleOrder().indexOf(id); move(id, e.key === 'ArrowUp' ? i - 1 : i + 1); return; }
    if (t.dataset.gvResize && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault(); const c = colById(t.dataset.gvResize); if (!c) return;
      setWidth(c.id, widthOf(c) + (e.key === 'ArrowRight' ? 16 : -16), true); return;
    }
  });
  function setWidth(id: string, w: number, rerender: boolean) {
    w = Math.round(Math.max(MIN_W, Math.min(MAX_W, w)));
    layout = { ...layout, widths: { ...layout.widths, [id]: w } };
    if (rerender) { save(); render(); return; }
    const col = root.querySelector<HTMLElement>(`col[data-col="${CSS.escape(id)}"]`); if (col) col.style.width = `${w}px`;
    const tbl = root.querySelector<HTMLElement>('.gv-table'); if (tbl) tbl.style.width = `${shown().reduce((n, c) => n + widthOf(c), 0)}px`;
    root.querySelector(`[data-gv-resize="${CSS.escape(id)}"]`)?.setAttribute('aria-valuenow', String(w));
  }
  // Column resize and field drag both use pointer events (mouse, pen and touch).
  root.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    const rz = t.closest<HTMLElement>('[data-gv-resize]');
    if (rz) {
      e.preventDefault(); const c = colById(rz.dataset.gvResize!); if (!c) return;
      const x0 = e.clientX, w0 = widthOf(c); rz.classList.add('dragging');
      const mv = (ev: PointerEvent) => setWidth(c.id, w0 + ev.clientX - x0, false);
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); save(); render(); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
      return;
    }
    const h = t.closest<HTMLElement>('[data-gv-handle]');
    if (h && e.button === 0) {
      e.preventDefault();
      const li = h.closest<HTMLElement>('li')!; const ul = li.parentElement!; const id = h.dataset.gvHandle!;
      li.classList.add('dragging'); // listeners on window: moving the row in the DOM would drop pointer capture
      const mv = (ev: PointerEvent) => {
        const items = [...ul.querySelectorAll<HTMLElement>('li.gv-field[data-field]')].filter((x) => x !== li);
        const after = items.find((x) => { const r = x.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
        if (after) ul.insertBefore(li, after); else ul.append(li);
      };
      const up = () => {
        window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); li.classList.remove('dragging');
        const domOrder = [...ul.querySelectorAll<HTMLElement>('li.gv-field[data-field]')].map((x) => x.dataset.field!);
        // A field search hides some rows: keep hidden ones where they were, in order.
        const order = visibleOrder(); const shownIds = new Set(domOrder);
        let k = 0; const merged = order.map((x) => (shownIds.has(x) ? domOrder[k++] : x));
        if (JSON.stringify(merged) !== JSON.stringify(order)) { layout = { ...layout, cols: [PINNED, ...merged] }; save(); announce = `${colById(id)?.label} moved to position ${merged.indexOf(id) + 2} of ${merged.length + 1}.`; }
        render(); root.querySelector<HTMLElement>(`[data-gv-handle="${CSS.escape(id)}"]`)?.focus();
      };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    }
  });
  // Close the views menu on a click elsewhere (a click that re-rendered the grid leaves a detached target: not "elsewhere").
  document.addEventListener('click', (e) => { const t = e.target as Node; if (viewsOpen && t.isConnected && !root.contains(t)) { viewsOpen = false; render(); } });

  return {
    root, render, layout: () => layout, reloadViews,
    openFields: () => { drawerOpen = true; render(); }, closeFields: () => { drawerOpen = false; render(); },
  };
}

/** Formatting helpers shared by the column definitions. */
export const fmt = {
  money: (v: number | null | undefined) => (v == null ? dash : `${v < 0 ? '−' : ''}$${Math.abs(Math.round(v)).toLocaleString('en-US')}`),
  num: (v: number | null | undefined) => (v == null ? dash : v.toLocaleString('en-US')),
  date: (iso: string | null | undefined) => (!iso ? dash : new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })),
  text: (v: string | null | undefined) => (v == null || v === '' ? dash : esc(v)),
  dash,
};
