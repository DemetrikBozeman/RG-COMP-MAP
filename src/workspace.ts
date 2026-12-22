// Property workspace (right panel once a property is selected):
//   title + primary actions (Draft Offer · Log Offer · Save to List)
//   compact facts for comp comparison (one subject rehab selector)
//   Nearby Comps (Comp Filters, why each comp qualifies, Compare / Add to report)
//   Offer Zone and RG Deals Nearby: collapsible secondary sections.
// The full property form lives behind "Edit property details" and Draft Offer.
import { esc, k, money, opt, shortDate, TIER_LABEL, TIERS, COMP_COLOR, COMP_SOURCE_LABEL, compSource, type Comp, type Tier } from './data';
import type { Subject } from './compset';
import type { Guidance, ReviewItem } from './guidance';
import { REPAIR, FORMULA } from './guidance';
import { compDate, priceTypes, PRICE_TYPE_LABEL, requirementsForm, nextRadius, type Requirements } from './requirements';
import type { SourceId } from './data';
import type { RangeRecord } from './api';
import { ICON } from './icons';

export const SUBJECT_FIELDS: { key: string; label: string; kind: 'text' | 'number' | 'type' }[] = [
  { key: 'propertyType', label: 'Property type', kind: 'type' }, { key: 'beds', label: 'Beds', kind: 'number' }, { key: 'baths', label: 'Baths', kind: 'number' },
  { key: 'sqft', label: 'Sq ft', kind: 'number' }, { key: 'yearBuilt', label: 'Year built', kind: 'number' }, { key: 'condition', label: 'Condition notes', kind: 'text' },
];
export const PROPERTY_TYPES = ['SFH', 'Duplex', 'Triplex', 'Fourplex', 'Mobile home', 'Condo / townhome'];
export interface WorkspaceCtx {
  subject: Subject; tier: Tier; guidance: Guidance; req: Requirements; reqOpen: boolean; sources: Set<SourceId>; types: string[];
  candidates: { c: Comp; mi: number | null; group: string[] }[]; hiddenPicked: { c: Comp; why: string[] }[]; picks: number; approver: boolean;
  isPicked: (id: string) => boolean; pickNumber: (id: string) => number; isCompared: (id: string) => boolean; pastReports: number | null; savedProperty: boolean; offline: string | null;
  rgNear?: string; zoneName: string | null; neighborhood: string | null; revising?: string | null;
  lists: { id: string; name: string }[]; milestones: string[]; drafts: number; open: { guidance: boolean; rgNear: boolean };
  /** Buy Box section (whether RG buys here), the Acquisitions opportunity bar, and attachments. */
  buyBox?: string; oppBar?: string; attachments?: string;
}

function sourceChip(src: string | undefined) {
  if (!src) return '<span class="src unknown">unknown</span>';
  return `<span class="src${src === 'staff' ? ' staff' : ''}" title="Where this value came from">${esc(src)}</span>`;
}
/** Compact facts used for comp comparison; the full form is behind "Edit property details". */
/** RG's configured rehab levels (data/pricing.json "tiers"): plain-language meaning and the repair budget each uses. */
export const REHAB_HELP: Record<Tier, string> = {
  light: 'Light repairs only, such as paint, flooring and fixtures. The home is livable as is.',
  medium: 'The average rehab: several systems or rooms need work, but no gut.',
  heavy: 'Gut rehab or severe issues, such as structural, roof or foundation problems.',
};
/** The one subject rehab control: what the home needs sets the estimated offer range (its location sets the zone). */
export function rehabSection(s: Subject, g: Guidance) {
  const t = s.tier ?? null;
  const radio = (v: Tier | 'unknown', label: string) => `<button type="button" role="radio" data-subject-tier="${v}" aria-checked="${(v === 'unknown' ? t == null : v === t)}">${label}</button>`;
  const est = estimateFor(g);
  const range = t == null
    ? `<div class="rr-label">Estimated offer range · Rehab level not assessed</div><div class="rr-big muted">Choose a rehab level</div><p class="muted small">No range is shown until someone assesses the work the home needs.</p>`
    : `<div class="rr-label">Estimated offer range · ${TIER_LABEL[t]} rehab</div><div class="rr-big">${est.text}</div>
       <p class="rr-tags">${est.tags.map((x) => `<span class="tag ${x.cls}">${esc(x.label)}</span>`).join(' ')}</p><p class="muted small">${esc(est.note)}</p>`;
  return `<section class="ws-section ws-rehab" id="ws-rehab" aria-labelledby="ws-rehab-h">
    <h3 id="ws-rehab-h">What rehab level is the home in?</h3>
    <p class="muted small">This changes the estimated rehab cost used in the zone's pricing guidance. The home's location determines its Offer Zone. The work it needs affects the estimated offer range.</p>
    <div class="rehab-grid"><div>
      <div class="seg rehab-seg" role="radiogroup" aria-labelledby="ws-rehab-h">${TIERS.map((x) => radio(x, TIER_LABEL[x])).join('')}${radio('unknown', 'Not assessed')}</div>
      <dl class="rehab-help">${TIERS.map((x) => `<div${x === t ? ' class="on"' : ''}><dt>${TIER_LABEL[x]}</dt><dd>${REHAB_HELP[x]} Estimated repairs ${k(REPAIR[x][0])}–${k(REPAIR[x][1])}.</dd></div>`).join('')}</dl></div>
      <div class="rehab-range" id="ws-rehab-range" aria-live="polite">${range}</div></div>
  </section>`;
}
/** The range for the chosen rehab level: an approved or draft zone range first, else the RG formula; always labelled. */
function estimateFor(g: Guidance): { text: string; tags: { label: string; cls: string }[]; note: string } {
  const tags: { label: string; cls: string }[] = [];
  const thin = g.exits.length < 3;
  let text: string; let note: string;
  if (g.range) {
    text = `${k(g.range.low)}–${k(g.range.high)}`; tags.push(g.range.status === 'approved' ? { label: 'Approved', cls: 'approved' } : { label: 'Draft', cls: 'draft' });
    note = g.range.status === 'approved' ? 'Approved zone range for this rehab level.' : 'Proposed zone range, awaiting approval.';
  } else if (g.formula.available && (g.formula.high ?? 0) > 0) {
    text = `${k(Math.max(0, g.formula.low ?? 0))}–${k(g.formula.high!)}`; tags.push({ label: 'Draft', cls: 'draft' });
    note = `RG formula: zone ARV × ${Math.round((g.formula.buyPct ?? 0.7) * 100)}% less estimated repairs and costs. Not approved for quoting sellers.`;
  } else if (g.formula.available) { text = 'No offer at this rehab level'; note = 'Estimated repairs and costs exceed the formula limit for this zone.'; }
  else { text = 'No zone range yet'; note = g.zone ? 'This zone has no pricing inputs on file.' : 'The home is outside the mapped Offer Zones.'; }
  if (thin) tags.push({ label: `Limited evidence · ${g.exits.length} confirmed sale${g.exits.length === 1 ? '' : 's'}`, cls: 'review' });
  return { text, tags, note: `${note} It is a zone estimate, not this property’s offer.` };
}
export function detailsSection(s: Subject, _tier: Tier) {
  const d = (s.details ?? {}) as Record<string, string | number | null>;
  const src = (s.detailSource ?? {}) as Record<string, string>;
  const field = (f: (typeof SUBJECT_FIELDS)[number]) => {
    const v = d[f.key]; const val = v == null ? '' : String(v);
    const input = f.kind === 'type'
      ? `<select data-subject-field="${f.key}" aria-label="${f.label}"><option value="">Unknown</option>${PROPERTY_TYPES.map((t) => `<option${t === val ? ' selected' : ''}>${t}</option>`).join('')}</select>`
      : `<input type="number" inputmode="decimal" data-subject-field="${f.key}" value="${esc(val)}" placeholder="Unknown" aria-label="${f.label}">`;
    return `<label class="sd-field compact"><span>${f.label} ${sourceChip(v == null || v === '' ? undefined : src[f.key])}</span>${input}</label>`;
  };
  return `<section class="ws-section ws-facts" id="ws-details" aria-labelledby="ws-details-h"><h3 id="ws-details-h">Property facts <span class="muted">for comp comparison</span></h3>
    <div class="sd-grid compact">${SUBJECT_FIELDS.filter((f) => f.kind !== 'text').map(field).join('')}
      <div class="sd-field ro compact"><span>ZIP ${sourceChip(s.zip ? (s.provider === 'record' ? 'on-file record' : s.provider === 'census' ? 'US Census' : s.provider === 'photon' ? 'OpenStreetMap' : 'staff') : undefined)}</span><strong>${esc(s.zip ?? 'Unknown')}</strong></div></div>
    ${d.condition ? `<p class="muted small">Condition notes: ${esc(String(d.condition))}</p>` : ''}
  </section>`;
}

export function reviewList(items: ReviewItem[], approver: boolean) {
  if (!items.length) return '';
  return `<ul class="review-list">${items.map((r) => `<li class="review-item ${r.tone ?? 'review'}" data-review="${esc(r.id)}">
    <strong>${r.tone === 'info' ? '' : '<span class="rv-tag">Review needed</span> '}${esc(r.title)}</strong>
    <p><span class="rv-k">What:</span> ${esc(r.what)}</p><p><span class="rv-k">Why it matters:</span> ${esc(r.why)}</p>
    <div class="rv-actions">${r.actions.map((a) => a.approverOnly && !approver
      ? `<span class="rv-locked" title="Approvers are set in RG_MAPS_APPROVERS">${esc(a.label.replace('…', ''))}: approver only</span>`
      : `<button type="button" class="btn ghost" data-action="${esc(a.action)}"${Object.entries(a.data ?? {}).map(([k2, v]) => ` data-${k2}="${esc(v)}"`).join('')}>${esc(a.label)}</button>`).join('')}</div></li>`).join('')}</ul>`;
}
function rangeHistory(r: RangeRecord | null) {
  if (!r) return '';
  return `<details class="rv-history"><summary>Range history (${r.history.length})</summary><ol>${r.history.map((h) => `<li><strong>${esc(h.action)}</strong> · ${esc(h.by)} · ${esc(h.at.slice(0, 16).replace('T', ' '))}${h.data && 'low' in h.data ? ` · ${k(Number(h.data.low))}–${k(Number(h.data.high))}` : ''}${h.note ? `<br><span class="muted">${esc(h.note)}</span>` : ''}</li>`).join('')}</ol></details>`;
}
/** One plain-language line: the zone, rehab level, approval status. */
export function zoneStatusText(g: Guidance) {
  if (g.range?.status === 'approved') return 'Approved zone range';
  if (g.range?.status === 'draft' || (g.status === 'draft' && g.formula.available)) return 'Draft zone range · awaiting approval';
  return 'No zone range yet · review needed';
}
export function guidanceSection(g: Guidance, approver: boolean, radiusMi: number, open: boolean) {
  const f = g.formula;
  const tier = TIER_LABEL[g.tier];
  const status = zoneStatusText(g);
  const badge = status.startsWith('Approved') ? '<span class="badge approved">Approved</span>' : status.startsWith('Draft') ? '<span class="badge draft">Draft</span>' : '<span class="badge review">Review needed</span>';
  const approved = g.range?.status === 'approved' ? `<div class="gd-approved"><span class="label">Approved zone range · ${tier} rehab</span><div class="big">${k(g.range.low)}–${k(g.range.high)}</div>
      <p class="muted small">Approved by ${esc(g.range.approvedBy ?? '')} on ${esc((g.range.approvedAt ?? '').slice(0, 10))}: “${esc(g.range.approvalRationale ?? '')}”. Proposed by ${esc(g.range.proposedBy)}.</p></div>`
    : g.range?.status === 'draft' ? `<div class="gd-row"><span>Proposed zone range · ${tier} rehab</span><strong>${k(g.range.low)}–${k(g.range.high)}</strong><small>Draft zone range · awaiting approval. Proposed by ${esc(g.range.proposedBy)}.</small></div>` : '';
  const formula = f.available
    ? `<div class="gd-row"><span>RG formula (pricing inputs)</span><strong>${f.high != null && f.high <= 0 ? `No offer at ${tier} rehab` : `${k(f.low!)}–${k(f.high!)}`}</strong>
       <small>${f.high != null && f.high <= 0 ? `At ${tier} rehab, estimated repairs and costs are more than ${Math.round((f.buyPct ?? 0.7) * 100)}% of the zone’s ARV, so the formula gives no offer. ` : ''}ARV ${k(f.arv[0]!)}–${k(f.arv[1]!)} × ${Math.round((f.buyPct ?? 0.7) * 100)}% − (repairs ${k(REPAIR[g.tier][0])}–${k(REPAIR[g.tier][1])} + ${k(FORMULA.cushion)} cushion) − ${k(FORMULA.closing)} closing − ${k(FORMULA.assignment)} assignment</small></div>`
    : `<div class="gd-row muted"><span>RG formula (pricing inputs)</span><strong>No pricing inputs</strong><small>This zone has no ARV range on file, so there is no formula range.</small></div>`;
  const comp = g.exitRange
    ? `<div class="gd-row"><span>Confirmed as-is sales (${g.exits.length} within ${radiusMi} mi)</span><strong>${k(g.exitRange[0])}–${k(g.exitRange[1])}</strong>
        <small>${g.exits.length < 4 ? 'Lowest to highest' : 'Middle 50%'} of ${g.exits.slice(0, 6).map((x) => `${esc(x.address)} ${k(x.price)}${x.mi != null ? ` (${x.mi.toFixed(1)} mi)` : ''}`).join(', ')}${g.exits.length > 6 ? '…' : ''}</small></div>
       <div class="gd-row"><span>Less target assignment spread and RG-paid costs</span><strong>${k(g.compOffer![0])}–${k(g.compOffer![1])}</strong><small>Sale − ${k(FORMULA.assignment)} target assignment spread − ${k(FORMULA.closing)} RG-paid closing costs${g.exits.length < 3 ? ' · thin evidence: reference only' : ''}</small></div>`
    : `<div class="gd-row muted"><span>Evidence</span><strong>No confirmed as-is sales within ${radiusMi} mi for ${tier} rehab</strong><small>Asking prices and Sold listings are not counted: their final sale price is not confirmed.</small></div>`;
  return `<details class="ws-section ws-collapse" id="ws-guidance"${open ? ' open' : ''}><summary><h3 id="ws-guidance-h">Offer Zone ${badge}</h3><span class="muted small">${esc(g.zone?.name ?? 'Outside the mapped zones')} · ${tier} rehab · ${esc(status)} · ${g.exits.length} confirmed sale${g.exits.length === 1 ? '' : 's'}</span></summary>
    <p class="muted small">${esc(g.scopeLabel)}. A zone range covers the whole area at this rehab level; it is not this property’s offer. Use <strong>Draft Offer</strong> for a property-specific offer.</p>
    ${approved}${formula}${comp}
    ${reviewList(g.review, approver)}${rangeHistory(g.range)}
  </details>`;
}

/** Why a candidate qualifies, and what still needs checking before relying on it. */
export function qualifies(c: Comp, mi: number | null, r: Requirements) {
  const why: string[] = [];
  if (mi != null) why.push(`${mi.toFixed(2)} mi (within ${r.radius} mi)`);
  if (r.types.length && c.propertyType) why.push(c.propertyType);
  if (r.bedsMin != null || r.bedsMax != null) why.push(`${c.beds} bd`);
  if (r.sqftMin != null || r.sqftMax != null) why.push(`${c.sqft?.toLocaleString()} sq ft`);
  if (r.conditions.length) why.push(`${c.tier ? TIER_LABEL[c.tier] : 'Unknown'} rehab`);
  if (r.days !== 0) why.push('in the date window');
  const verify: string[] = [];
  const confirmed = c.dealId ? !!(c as Comp & { closeVerified?: boolean }).closeVerified : !!c.closingVerified;
  if (!confirmed) verify.push(c.dealId ? 'RG closing not confirmed' : c.soldBySource ? 'Sold listing: final sale price not confirmed' : 'asking price, not a sale price');
  if (!c.tier) verify.push('rehab level unknown');
  if (!compDate(c).date) verify.push('no date');
  if (c.locationReview?.length || c.lon == null) verify.push('location');
  if (c.beds == null || c.sqft == null) verify.push('beds / sq ft missing');
  return { why, verify };
}
export function priceBasis(c: Comp) {
  if (c.dealId) return c.dispoPrice != null ? 'RG dispo price' : 'RG contract price';
  if (c.closingVerified) return 'Confirmed sale price';
  if (c.soldBySource) return 'Sold listing · price not confirmed';
  return 'Asking price (advertised)';
}
export function candidateRow(c: Comp, mi: number | null, i: number, picked: boolean, n: number, group: string[], compared: boolean, r: Requirements) {
  const src = compSource(c); const d = compDate(c); const pts = priceTypes(c);
  const price = c.dealId ? c.dispoPrice ?? c.soldPrice : c.price ?? null;
  const q = qualifies(c, mi, r);
  return `<li class="pickable cand" style="--i:${i}"><button type="button" class="row comp-row" data-action="comp" data-comp="${esc(c.id)}">
    <span class="comp-dot" style="--c:${COMP_COLOR[src]}"></span><span class="row-main">
    <span class="row-title">${esc(c.address)}${c.locationReview?.length || c.lon == null ? ' <span class="flag-dot" title="Location needs review">!</span>' : ''}${group.length > 1 ? ` <span class="multi" title="${group.length} source records for this property">×${group.length}</span>` : ''}</span>
    <span class="row-sub">${mi == null ? 'no pin' : `<strong>${mi.toFixed(2)} mi</strong>`} · ${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[src])} · ${esc(c.status ?? 'status not stated')}</span>
    <span class="row-sub">${d.date ? `${esc(shortDate(d.date))} (${d.basis})` : `no ${d.basis}`}</span>
    <span class="row-sub">${esc(c.propertyType ?? 'type not stated')} · ${opt(c.beds)} bd · ${opt(c.baths)} ba · ${opt(c.sqft, (x) => x.toLocaleString())} sqft · ${c.tier ? `${TIER_LABEL[c.tier]} rehab` : 'Rehab: Unknown'}</span>
    <span class="row-sub qual"><span class="ok-chip">Comp matches your filters</span> ${esc(q.why.join(' · '))}</span>
    ${q.verify.length ? `<span class="row-sub verify">Still to verify: ${esc(q.verify.join('; '))}</span>` : ''}</span>
    <span class="row-price">${opt(price, k)}<small>${priceBasis(c)}</small>${pts.length > 1 ? `<small title="${pts.map((t) => PRICE_TYPE_LABEL[t]).join(', ')}">+${pts.length - 1} price type</small>` : ''}</span></button>
    <div class="cand-actions"><button type="button" class="btn ghost compare-btn" data-action="compare" data-comp="${esc(c.id)}" aria-pressed="${compared}">${ICON.compare}<span>${compared ? 'Comparing' : 'Compare'}</span></button>
    <button type="button" class="pick" data-action="pick" data-comp="${esc(c.id)}" aria-pressed="${picked}" aria-label="${picked ? 'Remove from report' : 'Add to report'}">${picked ? `<span class="pick-n">${n}</span>In report` : 'Add to report'}</button></div></li>`;
}

export function compsSection(x: WorkspaceCtx) {
  const next = nextRadius(x.req.radius);
  const bar = `<div class="compset-bar" role="toolbar" aria-label="Comp report">
      <button type="button" class="btn ghost" data-action="tray-open"><span class="tray-count">${x.picks}</span> In report</button>
      <button type="button" class="btn" data-action="preview-report"${x.picks ? '' : ' disabled title="Add at least one comp to the report"'}>Preview Report</button>
      <button type="button" class="btn ghost" data-action="compare-open">${ICON.compare}<span>Quick Compare</span></button>
      <button type="button" class="btn ghost" data-action="past-reports">Comp Report History${x.pastReports ? ` (${x.pastReports})` : ''}</button>
      <button type="button" class="btn ghost" data-action="fit-comps" title="Frame the property and nearby comps">Show comps on map</button></div>`;
  const hidden = x.hiddenPicked.length ? `<p class="notice"><strong>${x.hiddenPicked.length} comp${x.hiddenPicked.length === 1 ? ' in the report is' : 's in the report are'} hidden by the current Comp Filters</strong> (${x.hiddenPicked.map((h) => `${esc(h.c.address)}: ${esc(h.why.join(', '))}`).join('; ')}). They stay in the report. <button type="button" class="linkish" data-action="req-show-picked">Show them</button></p>` : '';
  const thin = x.candidates.length < 3 && next ? `<p class="notice">Only ${x.candidates.length} comp${x.candidates.length === 1 ? '' : 's'} match your filters. <button type="button" class="btn ghost" data-action="req-widen">Widen to ${next} mi</button> <span class="muted small">Your other filters are kept.</span></p>` : '';
  const props = x.candidates.length; const recs = x.candidates.reduce((n, c) => n + c.group.length, 0);
  return `<section class="ws-section" id="ws-comps" aria-labelledby="ws-comps-h"><h3 id="ws-comps-h">Nearby Comps <span class="comp-count" title="${recs} source record${recs === 1 ? '' : 's'}">${props}</span></h3>
    ${bar}${requirementsForm(x.req, x.sources, x.types, x.reqOpen)}${hidden}${thin}
    <p class="muted small">Compare a comp without adding it to the report. <strong>Add to report</strong> puts it in the comp report.</p>
    <ul class="list evidence">${x.candidates.map(({ c, mi, group }, i) => candidateRow(c, mi, i, x.isPicked(c.id), x.pickNumber(c.id), group, x.isCompared(c.id), x.req)).join('') || `<li class="empty"><p>No comps match your filters.${next ? ` <button type="button" class="btn ghost" data-action="req-widen">Widen to ${next} mi</button>` : ''}</p></li>`}</ul>
  </section>`;
}

export function workspaceView(x: WorkspaceCtx) {
  const s = x.subject;
  return `<div class="panel-head ws-head"><span class="subject-badge" aria-hidden="true">S</span>
      <div><h2>${esc(s.label)}</h2><p class="muted">${s.zoneZip ? `<button type="button" class="linkish" data-action="zone" data-zone="${esc(s.zoneZip)}" title="Open this Offer Zone">${esc(s.zoneName ?? '')} Offer Zone</button>` : 'Outside the mapped Offer Zones'}${x.neighborhood ? ` · ${esc(x.neighborhood)}` : ''}</p>
      ${x.lists.length ? `<p class="ws-lists">${x.lists.map((l) => `<button type="button" class="chip" data-action="open-list" data-list="${esc(l.id)}">Saved to ${esc(l.name)}</button>`).join('')}</p>` : ''}
      ${x.milestones.length ? `<p class="ws-milestones">${x.milestones.map((m) => `<span class="ms">${esc(m)}</span>`).join('')}</p>` : ''}</div></div>
    <div class="ws-primary" role="toolbar" aria-label="Property actions">
      <button type="button" class="btn" data-action="draft-offer"${x.offline ? ' disabled' : ''}>Draft Offer${x.drafts ? ` (${x.drafts})` : ''}</button>
      <button type="button" class="btn ghost" data-action="log-offer"${x.offline ? ' disabled' : ''}>Log Offer</button>
      <button type="button" class="btn ghost" data-action="save-to-list"${x.offline ? ' disabled' : ''}>Save to List</button></div>
    ${x.oppBar ?? ''}
    <div class="ws-secondary"><button type="button" class="linkish" data-action="edit-property">Edit property details</button> · <button type="button" class="linkish" data-action="fit-comps">Show comps on map</button> · <button type="button" class="linkish" data-action="subject-clear">Clear property</button></div>
    ${x.offline ? `<p class="notice warn">${esc(x.offline)}</p>` : ''}
    ${x.revising ? `<p class="notice">Revising saved report <strong>${esc(x.revising)}</strong>. Save Report creates a new linked version; the saved one is never changed.</p>` : ''}
    ${!s.zoneName ? '<p class="flag outside-zone"><strong>Outside the mapped Offer Zones.</strong> No zone range applies here. Nearby evidence is still listed below.</p>' : ''}
    ${rehabSection(s, x.guidance)}
    ${detailsSection(s, x.tier)}
    ${compsSection(x)}
    ${x.buyBox ?? ''}
    ${guidanceSection(x.guidance, x.approver, x.req.radius, x.open.guidance)}
    ${x.rgNear ? `<details class="ws-section ws-collapse" id="ws-rgnear"${x.open.rgNear ? ' open' : ''}><summary><h3>RG Deals Nearby</h3></summary>${x.rgNear}</details>` : ''}
    ${x.attachments ?? ''}`;
}
/** Full property form (Edit property details and Draft Offer). */
export function propertyFormBody(s: Subject) {
  const d = (s.details ?? {}) as Record<string, string | number | null>;
  const v = (key: string) => (d[key] == null ? '' : esc(String(d[key])));
  return `<div class="fd-grid">
    <label>Property type<select name="propertyType"><option value="">Unknown</option>${PROPERTY_TYPES.map((t) => `<option${t === d.propertyType ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Beds<input name="beds" type="number" min="0" step="1" value="${v('beds')}"></label><label>Baths<input name="baths" type="number" min="0" step="0.5" value="${v('baths')}"></label>
    <label>Sq ft<input name="sqft" type="number" min="0" step="1" value="${v('sqft')}"></label><label>Year built<input name="yearBuilt" type="number" min="1800" max="2100" value="${v('yearBuilt')}"></label>
    <label>Units<input name="units" type="number" min="1" step="1" value="${v('units')}"></label><label>Occupancy<input name="occupancy" value="${v('occupancy')}" placeholder="e.g. vacant, tenant"></label>
    <label class="wide">Condition notes<textarea name="condition" rows="2">${v('condition')}</textarea></label></div>`;
}
export const PROPERTY_FORM_KEYS = ['propertyType', 'beds', 'baths', 'sqft', 'yearBuilt', 'units', 'occupancy', 'condition'];
export const NUMERIC_KEYS = new Set(['beds', 'baths', 'sqft', 'yearBuilt', 'units']);
export const fmtMoney = (v: number | null | undefined) => (v == null ? '—' : money(v));
