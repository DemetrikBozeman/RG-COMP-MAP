// Spreadsheet filters: one definition list per map, shared by the spreadsheet and the map pins. Each filter reads one
// named field; a record with no value for it shows under "Not recorded" (where offered) and never passes a min/max.
//
// Some filters are the map's own controls (deal status, lead source, ZIP on the Deal Map; property type, beds, baths,
// square feet and rehab level in the Offer Map's Layers). Those have `ext`: the drawer reads and writes the same state
// the map uses, and the host applies them as before. The rest are kept here and applied with `applyFilters`.
import { esc } from './data';

export const NONE = '__none';
export type MultiVal = string[];
export interface RangeVal { min: number | null; max: number | null; none?: boolean; end?: 'low' | 'high' }
export interface DateVal { preset: DatePreset | null; from: string | null; to: string | null; none?: boolean }
export type FVal = MultiVal | RangeVal | DateVal;
export type DatePreset = 'last30' | 'last90' | 'last365' | 'ytd' | 'lastYear' | 'custom';
export const DATE_PRESETS: [DatePreset, string][] = [['last30', 'Last 30 days'], ['last90', 'Last 90 days'], ['last365', 'Last 12 months'], ['ytd', 'This year'], ['lastYear', 'Last year'], ['custom', 'Custom range']];

export interface FDef<R> {
  id: string; label: string; group: string; type: 'multi' | 'range' | 'date';
  /** The value compared. Range filters with `ends` return [low, high]. */
  get?: (r: R) => string | number | null | [number | null, number | null];
  /** Choices for a multi filter (value, label, how many of the current records have it). */
  options?: () => { value: string; label: string; count?: number }[];
  unit?: 'money' | 'number' | 'days';
  /** Offer "Not recorded": records with no value for this field. */
  none?: boolean;
  /** A low–high value: the person chooses which end the min/max compares. */
  ends?: boolean;
  /** Plain words for what is compared (shown under the filter). */
  note?: string;
  /** Set when the person may not use this filter (financial actuals): not offered, ignored if present in a saved view. */
  restricted?: string | null;
  /** Set when RG Maps has no source for this field yet. */
  unmapped?: string | null;
  /** Controlled by the map's own state (applied by the host, not by applyFilters). */
  ext?: { read: () => FVal | null; write: (v: FVal | null) => void };
}
export type FState = Record<string, FVal>;

const isRange = (v: FVal | null | undefined): v is RangeVal => !!v && !Array.isArray(v) && 'min' in v;
const isDate = (v: FVal | null | undefined): v is DateVal => !!v && !Array.isArray(v) && 'preset' in v;
export function isActive(v: FVal | null | undefined): boolean {
  if (!v) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isRange(v)) return !!v.none || v.min != null || v.max != null;
  if (isDate(v)) return !!v.none || (v.preset != null && (v.preset !== 'custom' || !!v.from || !!v.to));
  return false;
}
export const usable = <R>(d: FDef<R>) => !d.restricted && !d.unmapped;
export const valueOf = <R>(d: FDef<R>, st: FState): FVal | null => (d.ext ? d.ext.read() : st[d.id] ?? null);

const ymd = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
/** The from–to days a date filter covers (inclusive), resolved against today. */
export function dateSpan(v: DateVal, today = new Date()): { from: string | null; to: string | null } {
  const back = (n: number) => { const t = new Date(today); t.setDate(t.getDate() - n); return ymd(t); };
  const y = today.getFullYear();
  switch (v.preset) {
    case 'last30': return { from: back(29), to: ymd(today) };
    case 'last90': return { from: back(89), to: ymd(today) };
    case 'last365': return { from: back(364), to: ymd(today) };
    case 'ytd': return { from: `${y}-01-01`, to: ymd(today) };
    case 'lastYear': return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'custom': return { from: v.from || null, to: v.to || null };
    default: return { from: null, to: null };
  }
}
const missing = (x: unknown) => x == null || x === '' || (typeof x === 'number' && !Number.isFinite(x));

/** Whether one record passes one filter value. */
export function passes<R>(d: FDef<R>, v: FVal, r: R, today = new Date()): boolean {
  if (!d.get || !isActive(v)) return true;
  const raw = d.get(r);
  if (Array.isArray(v)) {
    const x = Array.isArray(raw) ? null : raw;
    return missing(x) ? v.includes(NONE) : v.includes(String(x));
  }
  if (isRange(v)) {
    const x = Array.isArray(raw) ? raw[v.end === 'high' ? 1 : 0] : (raw as number | null);
    if (missing(x)) return !!v.none;
    if (v.none && v.min == null && v.max == null) return false; // "Not recorded" only
    const n = Number(x);
    return (v.min == null || n >= v.min) && (v.max == null || n <= v.max);
  }
  if (isDate(v)) {
    const x = Array.isArray(raw) ? null : raw;
    if (missing(x)) return !!v.none;
    const onlyNone = v.none && (v.preset == null || (v.preset === 'custom' && !v.from && !v.to));
    if (onlyNone) return false;
    const day = String(x).slice(0, 10); const s = dateSpan(v, today);
    return (!s.from || day >= s.from) && (!s.to || day <= s.to);
  }
  return true;
}
/** Rows that pass every filter kept here (the map's own filters are applied by the host). */
export function applyFilters<R>(defs: FDef<R>[], st: FState, rows: R[], today = new Date()): R[] {
  const act = defs.filter((d) => !d.ext && usable(d) && isActive(st[d.id]));
  if (!act.length) return rows;
  return rows.filter((r) => act.every((d) => passes(d, st[d.id], r, today)));
}
export const activeDefs = <R>(defs: FDef<R>[], st: FState) => defs.filter((d) => usable(d) && isActive(valueOf(d, st)));
/** Remove filters a person may not use (financial filters in a saved view opened without access). */
export function permitted<R>(defs: FDef<R>[], st: FState): FState {
  const ok = new Set(defs.filter(usable).map((d) => d.id));
  return Object.fromEntries(Object.entries(st ?? {}).filter(([k]) => ok.has(k)));
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const num = (d: FDef<unknown>, n: number) => (d.unit === 'money' ? money(n) : d.unit === 'days' ? `${n} days` : n.toLocaleString('en-US'));
const short = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
/** The words on a filter's chip, e.g. "Closed date: Jan 1, 2026 – Jun 30, 2026". */
export function chipText<R>(d: FDef<R>, v: FVal): string {
  if (Array.isArray(v)) {
    const opts = d.options?.() ?? []; const lab = (x: string) => (x === NONE ? 'Not recorded' : opts.find((o) => o.value === x)?.label ?? x);
    return `${d.label}: ${v.length > 3 ? `${v.slice(0, 2).map(lab).join(', ')} +${v.length - 2}` : v.map(lab).join(', ')}`;
  }
  if (isRange(v)) {
    const g = d as unknown as FDef<unknown>;
    const r = v.min != null && v.max != null ? `${num(g, v.min)}–${num(g, v.max)}` : v.min != null ? `≥ ${num(g, v.min)}` : v.max != null ? `≤ ${num(g, v.max)}` : '';
    const end = d.ends ? ` (${v.end === 'high' ? 'high' : 'low'} end)` : '';
    return `${d.label}${end}: ${[r, v.none ? 'Not recorded' : ''].filter(Boolean).join(' or ')}`;
  }
  if (isDate(v)) {
    const s = dateSpan(v); const p = DATE_PRESETS.find(([k]) => k === v.preset);
    const r = v.preset === 'custom' ? (s.from && s.to ? `${short(s.from)} – ${short(s.to)}` : s.from ? `from ${short(s.from)}` : s.to ? `through ${short(s.to)}` : '') : p ? p[1] : '';
    return `${d.label}: ${[r, v.none ? 'Not recorded' : ''].filter(Boolean).join(' or ')}`;
  }
  return d.label;
}

// ------------------------------------------------------------------ drawer
const numIn = (id: string, k: 'min' | 'max', v: number | null, label: string) => `<label class="gf-num"><span>${label}</span><input inputmode="decimal" data-gf-num="${id}" data-k="${k}" value="${v == null ? '' : v}" aria-label="${label}"></label>`;
/** The Filters drawer body: groups of filters, each with its controls. */
export function filtersDrawerHtml<R>(defs: FDef<R>[], st: FState, open: Set<string>): string {
  const groups = [...new Set(defs.map((d) => d.group))];
  return groups.map((g) => `<section class="gf-group"><h3>${esc(g)}</h3>${defs.filter((d) => d.group === g).map((d) => defHtml(d, valueOf(d, st), open)).join('')}</section>`).join('');
}
function defHtml<R>(d: FDef<R>, v: FVal | null, open: Set<string>): string {
  if (d.unmapped || d.restricted) return `<div class="gf-def na"><span class="gf-name">${esc(d.label)}</span><span class="muted small">${esc(d.unmapped ? `Awaiting mapping. ${d.unmapped}` : d.restricted!)}</span></div>`;
  const on = isActive(v); const isOpen = open.has(d.id) || on;
  const body = d.type === 'multi' ? multiHtml(d, (v as MultiVal) ?? []) : d.type === 'range' ? rangeHtml(d, isRange(v) ? v : { min: null, max: null }) : dateHtml(d, isDate(v) ? v : { preset: null, from: null, to: null });
  return `<details class="gf-def${on ? ' on' : ''}" data-gf-def="${d.id}"${isOpen ? ' open' : ''}><summary><span class="gf-name">${esc(d.label)}</span>${on ? `<span class="gf-val">${esc(chipText(d, v!).slice(d.label.length + 2))}</span>` : '<span class="muted small">Any</span>'}</summary>
    <div class="gf-body">${d.note ? `<p class="muted small gf-note">${esc(d.note)}</p>` : ''}${body}${on ? `<button type="button" class="linkish small" data-gf-clear="${d.id}">Clear ${esc(d.label.toLowerCase())}</button>` : ''}</div></details>`;
}
function multiHtml<R>(d: FDef<R>, v: MultiVal): string {
  const opts = d.options?.() ?? [];
  const list = [...opts, ...(d.none ? [{ value: NONE, label: 'Not recorded', count: undefined as number | undefined }] : [])];
  return `<div class="gf-opts" role="group" aria-label="${esc(d.label)}">${list.map((o) => `<label class="gf-opt"><input type="checkbox" data-gf-opt="${d.id}" value="${esc(o.value)}"${v.includes(o.value) ? ' checked' : ''}> <span>${esc(o.label)}</span>${o.count != null ? `<span class="muted small">${o.count}</span>` : ''}</label>`).join('') || '<span class="muted small">No values in these records.</span>'}</div>`;
}
function rangeHtml<R>(d: FDef<R>, v: RangeVal): string {
  const unit = d.unit === 'money' ? ' ($)' : '';
  return `${d.ends ? `<div class="seg sm gf-ends" role="radiogroup" aria-label="Compare which end of the range">${(['low', 'high'] as const).map((e) => `<label><input type="radio" name="gf-end-${d.id}" data-gf-end="${d.id}" value="${e}"${(v.end ?? 'low') === e ? ' checked' : ''}><span>Compare ${e} end</span></label>`).join('')}</div>` : ''}
    <div class="gf-range">${numIn(d.id, 'min', v.min, `Min${unit}`)}<span aria-hidden="true">–</span>${numIn(d.id, 'max', v.max, `Max${unit}`)}</div>
    ${d.none ? `<label class="gf-opt"><input type="checkbox" data-gf-none="${d.id}"${v.none ? ' checked' : ''}> <span>Include not recorded</span></label>` : ''}`;
}
function dateHtml<R>(d: FDef<R>, v: DateVal): string {
  return `<div class="gf-presets" role="radiogroup" aria-label="${esc(d.label)} range">${[[null, 'Any'] as [DatePreset | null, string], ...DATE_PRESETS].map(([k, l]) => `<label class="gf-opt"><input type="radio" name="gf-p-${d.id}" data-gf-preset="${d.id}" value="${k ?? ''}"${v.preset === k ? ' checked' : ''}> <span>${l}</span></label>`).join('')}</div>
    ${v.preset === 'custom' ? `<div class="gf-range"><label class="gf-num"><span>From</span><input type="date" data-gf-date="${d.id}" data-k="from" value="${esc(v.from ?? '')}"></label><label class="gf-num"><span>To</span><input type="date" data-gf-date="${d.id}" data-k="to" value="${esc(v.to ?? '')}"></label></div>` : ''}
    ${d.none ? `<label class="gf-opt"><input type="checkbox" data-gf-none="${d.id}"${v.none ? ' checked' : ''}> <span>Include not recorded</span></label>` : ''}`;
}
/** Read a drawer control change into the filter's next value (null when nothing is chosen). */
export function nextValue<R>(d: FDef<R>, cur: FVal | null, el: HTMLInputElement): FVal | null {
  const done = (v: FVal) => (isActive(v) ? v : null);
  if (el.dataset.gfOpt) { const v = new Set(Array.isArray(cur) ? cur : []); if (el.checked) v.add(el.value); else v.delete(el.value); return done([...v]); }
  if (d.type === 'range') {
    const v: RangeVal = isRange(cur) ? { ...cur } : { min: null, max: null };
    if (el.dataset.gfNum) { const t = el.value.replace(/[$,\s]/g, ''); const n = t === '' ? null : Number(t); v[el.dataset.k as 'min' | 'max'] = n != null && Number.isFinite(n) ? n : null; }
    if (el.dataset.gfNone) v.none = el.checked || undefined;
    if (el.dataset.gfEnd) v.end = el.value === 'high' ? 'high' : 'low';
    return isActive(v) ? v : null;
  }
  if (d.type === 'date') {
    const v: DateVal = isDate(cur) ? { ...cur } : { preset: null, from: null, to: null };
    if (el.dataset.gfPreset != null) { v.preset = (el.value || null) as DatePreset | null; if (v.preset !== 'custom') { v.from = null; v.to = null; } }
    if (el.dataset.gfDate) v[el.dataset.k as 'from' | 'to'] = el.value || null;
    if (el.dataset.gfNone) v.none = el.checked || undefined;
    // A custom range with no dates yet stays open in the drawer (kept as "custom") without filtering anything.
    return v.preset === 'custom' || isActive(v) ? v : null;
  }
  return cur;
}
/** Count of distinct values in the records, for multi filter choices. */
export function countOptions<R>(rows: R[], get: (r: R) => string | number | null | undefined, label: (v: string) => string = (v) => v, order?: string[]) {
  const m = new Map<string, number>();
  for (const r of rows) { const x = get(r); if (x == null || x === '') continue; m.set(String(x), (m.get(String(x)) ?? 0) + 1); }
  const keys = order ? [...order.filter((k) => m.has(k)), ...[...m.keys()].filter((k) => !order.includes(k)).sort()] : [...m.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return keys.map((k) => ({ value: k, label: label(k), count: m.get(k) }));
}
