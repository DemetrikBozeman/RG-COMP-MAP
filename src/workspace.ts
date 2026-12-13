// Subject workspace (right panel once a subject is confirmed):
// Subject Details → Offer Guidance → Nearby Comps (with requirements and the comp-set bar).
import { esc, k, money, opt, shortDate, TIER_LABEL, TIERS, COMP_COLOR, COMP_SOURCE_LABEL, compSource, type Comp, type Tier } from './data';
import type { Subject } from './compset';
import type { Guidance, ReviewItem } from './guidance';
import { REPAIR, FORMULA } from './guidance';
import { compDate, priceTypes, PRICE_TYPE_LABEL, requirementsForm, type Requirements } from './requirements';
import type { SourceId } from './data';
import type { RangeRecord } from './api';

export const SUBJECT_FIELDS: { key: string; label: string; kind: 'text' | 'number' | 'type' }[] = [
  { key: 'propertyType', label: 'Property type', kind: 'type' }, { key: 'beds', label: 'Beds', kind: 'number' }, { key: 'baths', label: 'Baths', kind: 'number' },
  { key: 'sqft', label: 'Sq ft', kind: 'number' }, { key: 'yearBuilt', label: 'Year built', kind: 'number' }, { key: 'condition', label: 'Condition notes', kind: 'text' },
];
export interface WorkspaceCtx {
  subject: Subject; tier: Tier; guidance: Guidance; req: Requirements; reqOpen: boolean; sources: Set<SourceId>; types: string[];
  candidates: { c: Comp; mi: number | null; group: string[] }[]; hiddenPicked: { c: Comp; why: string[] }[]; picks: number; approver: boolean;
  isPicked: (id: string) => boolean; pickNumber: (id: string) => number; pastReports: number | null; savedProperty: boolean; offline: string | null;
  rgNear?: string; zoneName: string | null; neighborhood: string | null; revising?: string | null;
}

function sourceChip(src: string | undefined) {
  if (!src) return '<span class="src unknown">unknown</span>';
  return `<span class="src${src === 'staff' ? ' staff' : ''}" title="Where this value came from">${esc(src)}</span>`;
}
export function detailsSection(s: Subject, tier: Tier) {
  const d = (s.details ?? {}) as Record<string, string | number | null>;
  const src = (s.detailSource ?? {}) as Record<string, string>;
  const field = (f: (typeof SUBJECT_FIELDS)[number]) => {
    const v = d[f.key]; const val = v == null ? '' : String(v);
    const input = f.kind === 'type'
      ? `<select data-subject-field="${f.key}"><option value="">Unknown</option>${['SFH', 'Duplex', 'Triplex', 'Fourplex', 'Mobile home', 'Condo / townhome'].map((t) => `<option${t === val ? ' selected' : ''}>${t}</option>`).join('')}</select>`
      : f.kind === 'number' ? `<input type="number" inputmode="decimal" data-subject-field="${f.key}" value="${esc(val)}" placeholder="Unknown">`
      : `<input type="text" data-subject-field="${f.key}" value="${esc(val)}" placeholder="Unknown">`;
    return `<label class="sd-field"><span>${f.label} ${sourceChip(v == null || v === '' ? undefined : src[f.key])}</span>${input}</label>`;
  };
  return `<section class="ws-section" id="ws-details" aria-labelledby="ws-details-h"><h3 id="ws-details-h">1 · Subject details</h3>
    <div class="sd-grid">
      <div class="sd-field ro"><span>Address</span><strong>${esc(s.label)}</strong></div>
      <div class="sd-field ro"><span>ZIP ${sourceChip(s.zip ? (s.provider === 'record' ? 'on-file record' : s.provider === 'census' ? 'US Census' : s.provider === 'photon' ? 'OpenStreetMap' : 'staff') : undefined)}</span><strong>${esc(s.zip ?? 'Unknown')}</strong></div>
      <div class="sd-field ro"><span>Offer zone</span><strong>${s.zoneName ? esc(s.zoneName) : 'Outside mapped zones'}</strong></div>
      ${SUBJECT_FIELDS.map(field).join('')}
      <div class="sd-field wide"><span>Subject rehab <span class="muted">(drives the offer band; comp condition is a separate filter)</span></span>
        <div class="seg" role="radiogroup" aria-label="Subject rehab">${TIERS.map((t) => `<button type="button" role="radio" data-subject-tier="${t}" aria-checked="${t === tier}">${TIER_LABEL[t]}</button>`).join('')}</div></div>
    </div>
    <p class="muted small">Prefilled values show their source. Edit anything that is wrong; unknowns stay blank. Edits stay with this subject and go into the report.</p>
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
export function guidanceSection(g: Guidance, approver: boolean) {
  const f = g.formula;
  const badge = g.status === 'approved' ? '<span class="badge approved">Approved</span>' : g.status === 'draft' ? '<span class="badge draft">Draft</span>' : '<span class="badge review">Review needed</span>';
  const approved = g.range?.status === 'approved' ? `<div class="gd-approved"><span class="label">Approved range · ${TIER_LABEL[g.tier]} rehab</span><div class="big">${k(g.range.low)}–${k(g.range.high)}</div>
      <p class="muted small">Approved by ${esc(g.range.approvedBy ?? '')} on ${esc((g.range.approvedAt ?? '').slice(0, 10))}: “${esc(g.range.approvalRationale ?? '')}”. Proposed by ${esc(g.range.proposedBy)}.</p></div>` : '';
  const formula = f.available
    ? `<div class="gd-row"><span>RG formula (cross-check)</span><strong>${f.high != null && f.high <= 0 ? 'No formula spread' : `${k(f.low!)}–${k(f.high!)}`}</strong>
       <small>ARV ${k(f.arv[0]!)}–${k(f.arv[1]!)} × ${Math.round((f.buyPct ?? 0.7) * 100)}% − (repairs ${k(REPAIR[g.tier][0])}–${k(REPAIR[g.tier][1])} + ${k(FORMULA.cushion)} cushion) − ${k(FORMULA.closing)} closing − ${k(FORMULA.assignment)} assignment</small></div>`
    : `<div class="gd-row muted"><span>RG formula (cross-check)</span><strong>Not available</strong><small>No approved ARV range for this zone.</small></div>`;
  const comp = g.exitRange
    ? `<div class="gd-row"><span>Comp-based exit range (${g.exits.length} verified as-is buyer exit${g.exits.length === 1 ? '' : 's'})</span><strong>${k(g.exitRange[0])}–${k(g.exitRange[1])}</strong>
        <small>${g.exits.length < 4 ? 'Lowest to highest' : 'Middle 50%'} of ${g.exits.slice(0, 6).map((x) => `${esc(x.address)} ${k(x.price)}${x.mi != null ? ` (${x.mi.toFixed(1)} mi)` : ''}`).join(', ')}${g.exits.length > 6 ? '…' : ''}</small></div>
       <div class="gd-row"><span>Less target assignment spread and RG-paid costs</span><strong>${k(g.compOffer![0])}–${k(g.compOffer![1])}</strong><small>Exit − ${k(FORMULA.assignment)} target assignment spread − ${k(FORMULA.closing)} RG-paid closing costs${g.exits.length < 3 ? ' · thin evidence: reference only' : ''}</small></div>`
    : `<div class="gd-row muted"><span>Comp-based exit range</span><strong>No verified exits</strong><small>Asking prices and Sold badges are not counted as exits.</small></div>`;
  return `<section class="ws-section" id="ws-guidance" aria-labelledby="ws-guidance-h"><h3 id="ws-guidance-h">2 · Offer guidance ${badge}</h3>
    <p class="muted small">${esc(g.scopeLabel)} · ${TIER_LABEL[g.tier]} rehab</p>
    ${approved}${formula}${comp}
    ${reviewList(g.review, approver)}${rangeHistory(g.range)}
  </section>`;
}

export function candidateRow(c: Comp, mi: number | null, i: number, picked: boolean, n: number, group: string[]) {
  const src = compSource(c); const d = compDate(c); const pts = priceTypes(c);
  const price = c.dealId ? c.dispoPrice ?? c.soldPrice : c.price ?? null;
  const priceLabel = c.dealId ? (c.dispoPrice != null ? 'RG dispo' : 'RG contract') : c.closingVerified ? 'verified sale' : 'advertised';
  return `<li class="pickable cand" style="--i:${i}"><button type="button" class="row comp-row" data-action="comp" data-comp="${esc(c.id)}">
    <span class="comp-dot" style="--c:${COMP_COLOR[src]}"></span><span class="row-main">
    <span class="row-title">${esc(c.address)}${c.locationReview?.length || c.lon == null ? ' <span class="flag-dot" title="Location needs review">!</span>' : ''}${group.length > 1 ? ` <span class="multi" title="${group.length} source records for this property">×${group.length}</span>` : ''}</span>
    <span class="row-sub">${mi == null ? 'no pin' : `<strong>${mi.toFixed(2)} mi</strong>`} · ${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[src])} · ${esc(c.status ?? 'status not stated')}</span>
    <span class="row-sub">${d.date ? `${esc(shortDate(d.date))} (${d.basis})` : `no ${d.basis}`}</span>
    <span class="row-sub">${esc(c.propertyType ?? 'type not stated')} · ${opt(c.beds)} bd · ${opt(c.baths)} ba · ${opt(c.sqft, (x) => x.toLocaleString())} sqft · ${c.tier ? `${TIER_LABEL[c.tier]} rehab` : 'condition not recorded'}</span></span>
    <span class="row-price">${opt(price, k)}<small>${priceLabel}</small>${pts.length > 1 ? `<small title="${pts.map((t) => PRICE_TYPE_LABEL[t]).join(', ')}">+${pts.length - 1} price type</small>` : ''}</span></button>
    <button type="button" class="pick" data-action="pick" data-comp="${esc(c.id)}" aria-pressed="${picked}" aria-label="${picked ? 'Remove from comp set' : 'Select comp'}">${picked ? `<span class="pick-n">${n}</span>Selected` : 'Select Comp'}</button></li>`;
}

export function compsSection(x: WorkspaceCtx) {
  const bar = `<div class="compset-bar" role="toolbar" aria-label="Comp set">
      <button type="button" class="btn ghost" data-action="tray-open"><span class="tray-count">${x.picks}</span> Comp set</button>
      <button type="button" class="btn" data-action="preview-report"${x.picks ? '' : ' disabled title="Select at least one comp"'}>Preview Report</button>
      <button type="button" class="btn ghost" data-action="past-reports">Past reports${x.pastReports ? ` (${x.pastReports})` : ''}</button>
      <button type="button" class="btn ghost" data-action="fit-comps" title="Frame the subject and candidate comps">Fit comps</button></div>`;
  const hidden = x.hiddenPicked.length ? `<p class="notice"><strong>${x.hiddenPicked.length} selected comp${x.hiddenPicked.length === 1 ? ' is' : 's are'} hidden by the current requirements</strong> (${x.hiddenPicked.map((h) => `${esc(h.c.address)}: ${esc(h.why.join(', '))}`).join('; ')}). They stay in the comp set and the report. <button type="button" class="linkish" data-action="req-show-picked">Show them</button></p>` : '';
  const thin = x.candidates.length < 3 ? `<p class="notice">Only ${x.candidates.length} comp${x.candidates.length === 1 ? '' : 's'} meet these requirements. <button type="button" class="btn ghost" data-action="req-widen">Widen search</button></p>` : '';
  const props = x.candidates.length; const recs = x.candidates.reduce((n, c) => n + c.group.length, 0);
  return `<section class="ws-section" id="ws-comps" aria-labelledby="ws-comps-h"><h3 id="ws-comps-h">${x.rgNear ? '4' : '3'} · Nearby comps <span class="muted">(${props} distinct propert${props === 1 ? 'y' : 'ies'} · ${recs} source record${recs === 1 ? '' : 's'})</span></h3>
    ${bar}${requirementsForm(x.req, x.sources, x.types, x.reqOpen)}${hidden}${thin}
    <p class="muted small">Nearby comps are candidates only. A report contains exactly the comps you select.</p>
    <ul class="list evidence">${x.candidates.map(({ c, mi, group }, i) => candidateRow(c, mi, i, x.isPicked(c.id), x.pickNumber(c.id), group)).join('') || '<li class="empty"><p>No comps match. Widen the search or change the requirements.</p></li>'}</ul>
  </section>`;
}

export function workspaceView(x: WorkspaceCtx) {
  const s = x.subject;
  return `<div class="panel-head"><span class="subject-badge" aria-hidden="true">S</span>
      <div><h2>${esc(s.label)}</h2><p class="muted">${x.savedProperty ? 'Saved property' : 'Temporary subject · not saved as a property'} · ${s.zoneName ? esc(s.zoneName) : 'outside mapped zones'}${x.neighborhood ? ` · ${esc(x.neighborhood)}` : ''}</p></div></div>
    <div class="ws-actions">
      ${x.savedProperty ? '' : '<button type="button" class="btn ghost" data-action="subject-save">Save as property</button>'}
      <button type="button" class="btn ghost" data-action="fit-comps">Fit comps</button>
      <button type="button" class="btn ghost" data-action="browse-zones">Browse zones</button>
      <button type="button" class="btn ghost" data-action="subject-clear">Clear subject</button></div>
    ${x.offline ? `<p class="notice warn">${esc(x.offline)}</p>` : ''}
    ${x.revising ? `<p class="notice">Revising saved report <strong>${esc(x.revising)}</strong>. Save Report creates a new linked version; the saved one is never changed.</p>` : ''}
    ${!s.zoneName ? '<p class="flag outside-zone"><strong>Outside the mapped offer zones.</strong> No ZIP band applies here. Nearby evidence is still listed below.</p>' : ''}
    ${detailsSection(s, x.tier)}
    ${guidanceSection(x.guidance, x.approver)}
    ${x.rgNear ?? ''}
    ${compsSection(x)}`;
}
export const fmtMoney = (v: number | null | undefined) => (v == null ? '—' : money(v));
