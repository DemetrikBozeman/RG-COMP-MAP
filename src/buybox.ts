// RG Buy Box: whether RG buys in an area, when a manager must review, and area-specific offer rules.
// Kept apart from the Offer Zone range (pricing guidance). Resolution: the active neighborhood's published
// rule, then the ZIP zone's, then the market-wide rule; otherwise "Buy Box criteria pending".
import type { Map as MLMap, GeoJSONSource, ExpressionSpecification } from 'maplibre-gl';
import { esc, type Dataset } from './data';
import { apiGet, apiPost, type HistoryEntry, type NeighborhoodRecord } from './api';
import { PROPERTY_TYPES } from './workspace';
import { inRing } from './neighborhoods';

export type BuyStatus = 'buy' | 'review' | 'no-buy';
export interface Criteria { status: BuyStatus; propertyTypes: string[]; purchaseCriteria: string; pricingRule: string; reviewTriggers: string[]; exceptions: string[] }
export interface BuyVersion { v: number; criteria: Criteria; effectiveFrom: string; publishedBy: string; publishedAt: string; note: string | null }
export interface BuyRule { id: string; scope: 'market' | 'zip' | 'neighborhood'; key: string; name: string; draft: Criteria | null; draftBy?: string | null; draftAt?: string | null; versions: BuyVersion[]; history: HistoryEntry[] }
export const MARKET_ID = 'market:jackson';
export const BUY_LABEL: Record<BuyStatus | 'pending', string> = { buy: 'RG buys here', review: 'Manager review required', 'no-buy': 'RG does not buy here', pending: 'Buy Box criteria pending' };
export const BUY_COLOR: Record<BuyStatus | 'pending', string> = { buy: '#2ea05a', review: '#e5a23a', 'no-buy': '#d9534f', pending: '#8a909b' };
const SCOPE_LABEL = { market: 'market-wide rule', zip: 'ZIP zone rule', neighborhood: 'neighborhood rule' };

let rules: BuyRule[] = []; let manager = false; let today = new Date().toISOString().slice(0, 10);
export async function loadBuyBox() { try { const r = await apiGet<{ records: BuyRule[]; manager: boolean; today: string }>('/api/buybox'); rules = r.records; manager = r.manager; today = r.today; } catch { rules = []; } }
export const isBuyBoxManager = () => manager;
export const activeVersion = (r: BuyRule | undefined | null) => (r?.versions ?? []).filter((v) => v.effectiveFrom <= today).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.v - a.v)[0] ?? null;
const ruleFor = (id: string) => rules.find((r) => r.id === id) ?? null;
export interface Resolved { rule: BuyRule; version: BuyVersion; scope: BuyRule['scope']; considered: string[] }
/** The rule that applies at a point: neighborhood → ZIP zone → market. Only published, in-force versions count. */
export function resolveAt(opts: { lon?: number; lat?: number; zip?: string | null; neighborhoodId?: string | null }, nbhs: NeighborhoodRecord[]): Resolved | null {
  const considered: string[] = [];
  const nbh = opts.neighborhoodId ? nbhs.find((n) => n.id === opts.neighborhoodId && n.status === 'active') : opts.lon != null ? nbhs.find((n) => n.status === 'active' && inRing([opts.lon!, opts.lat!], n.polygon)) : null;
  const ids = [nbh ? `neighborhood:${nbh.id}` : null, opts.zip ? `zip:${opts.zip}` : null, MARKET_ID].filter((x): x is string => !!x);
  for (const id of ids) { const r = ruleFor(id); const v = activeVersion(r); considered.push(id); if (r && v) return { rule: r, version: v, scope: r.scope, considered }; }
  return null;
}
const list = (xs: string[], empty: string) => (xs.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p class="muted small">${empty}</p>`);
export function badge(s: BuyStatus | 'pending') { return `<span class="bb-badge bb-${s}"><span class="bb-dot" aria-hidden="true"></span>${BUY_LABEL[s]}</span>`; }
function criteriaHtml(c: Criteria) {
  return `<dl class="bb-dl"><dt>Property types</dt><dd>${c.propertyTypes.length ? esc(c.propertyTypes.join(', ')) : '<span class="muted">Not limited by type</span>'}</dd>
    <dt>Purchase criteria</dt><dd>${c.purchaseCriteria ? esc(c.purchaseCriteria) : '<span class="muted">None stated</span>'}</dd>
    <dt>Pricing rule</dt><dd>${c.pricingRule ? esc(c.pricingRule) : '<span class="muted">Use the Offer Zone guidance</span>'}</dd>
    <dt>Manager review when</dt><dd>${list(c.reviewTriggers, 'No review triggers stated')}</dd>
    <dt>Exceptions</dt><dd>${list(c.exceptions, 'No exceptions stated')}</dd></dl>`;
}
/** Buy Box section for a zone, neighborhood or property: whether RG buys here (separate from the Offer Zone range). */
export function buyBoxSection(res: Resolved | null, opts: { where: string; editId?: string | null; open?: boolean; collapsible?: boolean }) {
  const s: BuyStatus | 'pending' = res ? res.version.criteria.status : 'pending';
  const body = res
    ? `<p class="muted small">From the ${SCOPE_LABEL[res.scope]} (${esc(res.rule.name)}) · version ${res.version.v}, effective ${esc(res.version.effectiveFrom)}, published by ${esc(res.version.publishedBy)}.</p>${criteriaHtml(res.version.criteria)}`
    : `<p class="muted small">RG has not approved a Buy Box rule that covers ${esc(opts.where)}. Ask a manager before treating it as a buy area.</p>`;
  const tools = `<div class="record-tools"><button type="button" class="btn ghost" data-action="bb-open" data-bb="${esc(opts.editId ?? res?.rule.id ?? MARKET_ID)}">${manager ? 'Edit Buy Box rules' : 'Buy Box rules'}</button></div>`;
  const head = `<h3>Buy Box ${badge(s)}</h3>`;
  const note = '<p class="bb-note small">Buy Box answers <strong>whether RG buys here</strong>. The Offer Zone range is separate pricing guidance.</p>';
  return opts.collapsible
    ? `<details class="ws-section ws-collapse bb-box" id="ws-buybox"${opts.open ? ' open' : ''}><summary>${head}<span class="muted small">${res ? `${esc(res.rule.name)} · v${res.version.v}` : 'No approved rule for this area'}</span></summary>${note}${body}${tools}</details>`
    : `<section class="bb-box">${head}${note}${body}${tools}</section>`;
}

// ---------------------------------------------------------------- map layer (optional)
export function addBuyBoxLayer(map: MLMap) {
  if (map.getSource('buybox')) return;
  map.addSource('buybox', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const color: ExpressionSpecification = ['match', ['get', 'bb'], 'buy', BUY_COLOR.buy, 'review', BUY_COLOR.review, 'no-buy', BUY_COLOR['no-buy'], BUY_COLOR.pending];
  map.addLayer({ id: 'buybox-fill', type: 'fill', source: 'buybox', layout: { visibility: 'none' }, paint: { 'fill-color': color, 'fill-opacity': ['case', ['==', ['get', 'bb'], 'pending'], 0.04, ['==', ['get', 'kind'], 'nbh'], 0.16, 0.08] } });
  map.addLayer({ id: 'buybox-line', type: 'line', source: 'buybox', layout: { visibility: 'none', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': ['case', ['==', ['get', 'kind'], 'nbh'], 3, 2.2], 'line-dasharray': [3, 1.5], 'line-offset': 2 } });
}
export function setBuyBoxLayer(map: MLMap, data: Dataset, nbhs: NeighborhoodRecord[], visible: boolean) {
  const src = map.getSource('buybox') as GeoJSONSource | undefined; if (!src) return;
  if (visible) {
    const feats: GeoJSON.Feature[] = data.zonesGeo.features.map((f) => ({ ...f, properties: { kind: 'zip', zip: f.properties!.zip, bb: resolveAt({ zip: String(f.properties!.zip) }, [])?.version.criteria.status ?? 'pending' } }));
    for (const n of nbhs) {
      if (n.status !== 'active' || n.polygon.length < 3) continue;
      const v = activeVersion(ruleFor(`neighborhood:${n.id}`)); if (!v) continue;
      feats.push({ type: 'Feature', properties: { kind: 'nbh', id: n.id, bb: v.criteria.status }, geometry: { type: 'Polygon', coordinates: [[...n.polygon, n.polygon[0]]] } });
    }
    src.setData({ type: 'FeatureCollection', features: feats });
  }
  for (const id of ['buybox-fill', 'buybox-line']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
}
export function legendHtml() {
  return `<div class="bb-legend">${(['buy', 'review', 'no-buy', 'pending'] as const).map((s) => `<div class="legend-item static"><span class="swatch bb" style="--c:${BUY_COLOR[s]}"></span>${BUY_LABEL[s]}</div>`).join('')}</div>`;
}

// ---------------------------------------------------------------- rules screen
export interface AreaRef { id: string; name: string; scope: BuyRule['scope']; sub: string }
export function rulesListHtml(areas: AreaRef[]) {
  const row = (a: AreaRef) => {
    const r = ruleFor(a.id); const v = activeVersion(r); const next = (r?.versions ?? []).filter((x) => x.effectiveFrom > today).sort((x, y) => x.effectiveFrom.localeCompare(y.effectiveFrom))[0];
    return `<li><button type="button" class="row" data-action="bb-open" data-bb="${esc(a.id)}"><span class="row-main"><span class="row-title">${esc(a.name)}</span><span class="row-sub">${esc(a.sub)}${r?.draft ? ' · <strong>draft</strong>' : ''}${next ? ` · v${next.v} from ${esc(next.effectiveFrom)}` : ''}</span></span>
      <span class="row-price">${badge(v ? v.criteria.status : 'pending')}</span></button></li>`;
  };
  const by = (s: BuyRule['scope']) => areas.filter((a) => a.scope === s);
  return `<div class="panel-head"><button type="button" class="back" data-action="panel-close" aria-label="Close Buy Box rules">←</button><div><h2>Buy Box rules</h2><p class="muted">Where RG buys, when a manager must review, and area-specific offer rules. The most specific published rule applies: neighborhood, then ZIP zone, then market-wide.</p></div></div>
    ${manager ? '' : '<p class="notice small">Read only. Buy Box managers (RG_MAPS_BUYBOX_MANAGERS) and admins edit and publish rules.</p>'}
    <h3>Market-wide</h3><ul class="list">${by('market').map(row).join('')}</ul>
    <h3>Neighborhoods</h3>${by('neighborhood').length ? `<ul class="list">${by('neighborhood').map(row).join('')}</ul>` : '<p class="muted small">No active neighborhoods yet.</p>'}
    <h3>ZIP zones</h3><ul class="list">${by('zip').map(row).join('')}</ul>`;
}
const textLines = (xs: string[] | undefined) => esc((xs ?? []).join('\n'));
export function ruleDetailHtml(a: AreaRef, offline: string | null) {
  const r = ruleFor(a.id); const v = activeVersion(r);
  const c: Criteria = r?.draft ?? v?.criteria ?? { status: 'review', propertyTypes: [], purchaseCriteria: '', pricingRule: '', reviewTriggers: [], exceptions: [] };
  const off = offline ? ' disabled' : '';
  const versions = (r?.versions ?? []).slice().sort((x, y) => y.v - x.v);
  const form = manager ? `<form class="bb-form" data-bb-form="${esc(a.id)}">
      <h3>${r?.draft ? `Draft <span class="muted">(saved by ${esc(r.draftBy ?? '')} ${esc((r.draftAt ?? '').slice(0, 10))})</span>` : 'New draft'}</h3>
      <label>Does RG buy here?<select name="status">${(['buy', 'review', 'no-buy'] as const).map((s) => `<option value="${s}"${c.status === s ? ' selected' : ''}>${BUY_LABEL[s]}</option>`).join('')}</select></label>
      <fieldset><legend>Property types RG buys (none checked = not limited)</legend>${PROPERTY_TYPES.map((t) => `<label class="chk"><input type="checkbox" name="propertyTypes" value="${esc(t)}"${c.propertyTypes.includes(t) ? ' checked' : ''}>${esc(t)}</label>`).join('')}</fieldset>
      <label>Purchase criteria<textarea name="purchaseCriteria" rows="3" placeholder="e.g. what RG buys here and in what condition">${esc(c.purchaseCriteria)}</textarea></label>
      <label>Pricing rule<textarea name="pricingRule" rows="2" placeholder="e.g. how offers differ from the Offer Zone guidance here">${esc(c.pricingRule)}</textarea></label>
      <label>Manager review required when (one per line)<textarea name="reviewTriggers" rows="3">${textLines(c.reviewTriggers)}</textarea></label>
      <label>Exceptions RG will make (one per line)<textarea name="exceptions" rows="3">${textLines(c.exceptions)}</textarea></label>
      <label>Reason for this change<input name="note" placeholder="e.g. criteria from Erik, 12/15"></label>
      <div class="record-tools"><button type="button" class="btn" data-action="bb-save" data-bb="${esc(a.id)}"${off}>Save draft</button>${r?.draft ? `<button type="button" class="btn ghost" data-action="bb-discard" data-bb="${esc(a.id)}"${off}>Discard draft</button>` : ''}</div>
      ${r?.draft ? `<div class="bb-publish"><label>Effective from<input type="date" name="effectiveFrom" value="${today}" min="${today}"></label><button type="button" class="btn" data-action="bb-publish" data-bb="${esc(a.id)}"${off}>Publish draft</button><span class="muted small">Published versions are kept; a later effective date schedules the change.</span></div>` : '<p class="muted small">Save a draft, then publish it with an effective date.</p>'}
    </form>` : (r?.draft ? '<p class="muted small">A manager has an unpublished draft for this area.</p>' : '');
  return `<div class="panel-head"><button type="button" class="back" data-action="bb-list" aria-label="Back to Buy Box rules">←</button><div><h2>${esc(a.name)}</h2><p class="muted">Buy Box · ${esc(SCOPE_LABEL[a.scope])} · ${esc(a.sub)}</p></div></div>
    <section class="bb-box"><h3>In force today ${badge(v ? v.criteria.status : 'pending')}</h3>${v ? `<p class="muted small">Version ${v.v}, effective ${esc(v.effectiveFrom)}, published by ${esc(v.publishedBy)}${v.note ? `: “${esc(v.note)}”` : ''}.</p>${criteriaHtml(v.criteria)}` : `<p class="muted small">No published rule for this area. ${a.scope === 'market' ? 'Areas without their own rule show Buy Box criteria pending.' : 'The broader rule (ZIP zone or market-wide) applies if one is published.'}</p>`}</section>
    ${form}
    ${versions.length ? `<details class="rv-history"><summary>Published versions (${versions.length})</summary><ol>${versions.map((x) => `<li><strong>v${x.v}</strong> · ${BUY_LABEL[x.criteria.status]} · effective ${esc(x.effectiveFrom)}${x.effectiveFrom > today ? ' (scheduled)' : x === v ? ' (in force)' : ''} · ${esc(x.publishedBy)} ${esc(x.publishedAt.slice(0, 10))}${x.note ? `<br><span class="muted">${esc(x.note)}</span>` : ''}</li>`).join('')}</ol></details>` : ''}
    ${r?.history.length ? `<details class="rv-history"><summary>Change history (${r.history.length})</summary><ol>${r.history.slice().reverse().map((h) => `<li><strong>${esc(h.action)}</strong> · ${esc(h.by)} · ${esc(h.at.slice(0, 16).replace('T', ' '))}${h.data ? `<br><span class="muted small">${esc(Object.entries(h.data).map(([k2, d]) => (d && typeof d === 'object' && 'to' in (d as object) ? `${k2}: ${JSON.stringify((d as { from: unknown }).from)} → ${JSON.stringify((d as { to: unknown }).to)}` : `${k2}: ${JSON.stringify(d)}`)).join('; '))}</span>` : ''}${h.note ? `<br><em>${esc(h.note)}</em>` : ''}</li>`).join('')}</ol></details>` : ''}`;
}
/** Save / publish / discard from the rules screen. Returns a message for the toast. */
export async function ruleAction(kind: 'save' | 'publish' | 'discard', a: AreaRef, form: HTMLFormElement | null) {
  const g = (n: string) => ((form?.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '').trim();
  const id = encodeURIComponent(a.id);
  if (kind === 'save') {
    const types = [...(form?.querySelectorAll<HTMLInputElement>('input[name=propertyTypes]:checked') ?? [])].map((x) => x.value);
    await apiPost(`/api/buybox/${id}/draft`, { name: a.name, status: g('status'), propertyTypes: types, purchaseCriteria: g('purchaseCriteria'), pricingRule: g('pricingRule'), reviewTriggers: g('reviewTriggers'), exceptions: g('exceptions'), note: g('note') || undefined });
  } else if (kind === 'publish') await apiPost(`/api/buybox/${id}/publish`, { effectiveFrom: g('effectiveFrom'), note: g('note') || undefined });
  else await apiPost(`/api/buybox/${id}/discard`, { note: g('note') || undefined });
  await loadBuyBox();
  return kind === 'save' ? 'Draft saved. It does not apply until it is published.' : kind === 'publish' ? `Published${g('effectiveFrom') > today ? `; takes effect ${g('effectiveFrom')}` : ' and in force today'}.` : 'Draft discarded.';
}
