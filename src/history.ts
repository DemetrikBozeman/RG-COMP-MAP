// Deal history: "What has RG done near here?", Deal Replay, the add/correct deal form and CSV export.
// Four kinds of evidence are kept apart everywhere they appear:
//   verified closing  – a closed RG transaction an approver verified (name, date, note on record)
//   closed, unverified – closed per the RG deal sheet or a Dispo closing record, not yet verified
//   offer             – an offer RG logged (recorded, or actually sent), with its status
//   estimate          – a website or staff estimate; never an offer and never a sale
import { esc, k, money, miles, shortDate, STATUS, TIER_LABEL, TIERS, type Dataset, type Deal, type Tier } from './data';
import type { DealRecord, EstimateRecord, HistoryEntry, OfferRecord, StoreState } from './api';
import { daysToClose } from '../server/closings.mjs';

export type EvidenceKind = 'verified' | 'closed' | 'active' | 'fell' | 'offer' | 'estimate';
export const EVIDENCE: Record<EvidenceKind, { label: string; hint: string }> = {
  verified: { label: 'Confirmed closing', hint: 'Closed RG deal confirmed by an admin or dispositions manager' },
  closed: { label: 'Pending closing confirmation', hint: 'Closed per the RG deal sheet or a Dispo closing record; not confirmed yet' },
  active: { label: 'In progress', hint: 'Offer made, under contract, marketing or assigned' },
  fell: { label: 'Fell through', hint: 'Transaction that did not close' },
  offer: { label: 'Offer', hint: 'Offer RG logged; “sent” only when it actually went to the seller' },
  estimate: { label: 'Estimate', hint: 'Website or staff estimate: not an offer and not a sale' },
};
export const OFFER_STATUS_LABEL: Record<string, string> = { draft: 'Draft (not sent)', recorded: 'Recorded (not sent)', sent: 'Sent', countered: 'Countered', accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn', closed: 'Closed' };

export interface NearFilter { radius: number; kinds: EvidenceKind[]; lead: string; tier: 'all' | Tier }
export const DEFAULT_NEAR: NearFilter = { radius: 2, kinds: ['verified', 'closed', 'active', 'fell', 'offer', 'estimate'], lead: '', tier: 'all' };
export interface NearItem { kind: EvidenceKind; id: string; address: string; mi: number; date: string | null; price: string; sub: string; lead: string | null; tier: Tier | null; action: { name: string; attr: string } }

export const dealKind = (d: Deal): EvidenceKind => (d.status === 'closed' ? (d.verified ? 'verified' : 'closed') : d.status === 'fell_through' ? 'fell' : 'active');
export const leadOf = (d: { leadSource?: string | null }) => d.leadSource?.trim() || 'Not recorded';
export const isRgDeal = (d: Deal) => d.source === 'rg' || d.source === 'sample';

export function nearItems(data: Dataset, store: StoreState, at: [number, number], f: NearFilter): NearItem[] {
  const out: NearItem[] = [];
  for (const d of data.deals) {
    if (!isRgDeal(d)) continue;
    const mi = miles(at, [d.lon, d.lat]); if (mi > f.radius) continue;
    const kind = dealKind(d);
    const date = d.closeDate ?? d.contractDate ?? null;
    out.push({ kind, id: d.id, address: d.address, mi, date, lead: leadOf(d), tier: d.tier,
      price: d.status === 'closed' ? `${d.contractPrice != null ? `bought ${k(d.contractPrice)}` : 'buy price not recorded'}${d.askingPrice != null ? ` · dispo ${k(d.askingPrice)}` : ''}` : d.contractPrice != null ? `contract ${k(d.contractPrice)}` : '—',
      sub: `${STATUS[d.status].label} · ${TIER_LABEL[d.tier]} rehab · ${d.closeDate ? `closed ${shortDate(d.closeDate)}` : d.status === 'closed' ? 'close date not recorded' : d.contractDate ? `contract ${shortDate(d.contractDate)}` : 'no dates recorded'}${d.verified ? ` · verified by ${d.verifiedBy}` : ''}`,
      action: { name: 'deal-replay', attr: `data-deal="${esc(d.id)}"` } });
  }
  for (const o of store.offers) {
    if (o.lon == null || o.lat == null) continue;
    const mi = miles(at, [o.lon, o.lat]); if (mi > f.radius) continue;
    out.push({ kind: 'offer', id: o.id, address: o.address ?? 'Address not recorded', mi, date: (o.sentAt ?? o.createdAt).slice(0, 10), lead: null, tier: (o.tier as Tier) ?? null,
      price: o.amount != null ? `${k(o.amount)}${o.originalAmount != null && o.originalAmount !== o.amount ? ` (first ${k(o.originalAmount)})` : ''}` : 'amount not recorded',
      sub: `${OFFER_STATUS_LABEL[o.status] ?? o.status} · ${o.source}${o.dealId ? ` · deal ${o.dealId}` : ''}`, action: { name: 'offer-open', attr: `data-offer="${esc(o.id)}"` } });
  }
  for (const e of store.estimates) {
    const s = e.subject as { lon?: number; lat?: number; address?: string; label?: string } | null;
    if (s?.lon == null || s?.lat == null) continue;
    const mi = miles(at, [s.lon, s.lat]); if (mi > f.radius) continue;
    out.push({ kind: 'estimate', id: e.id, address: s.address ?? s.label ?? 'Address not recorded', mi, date: e.createdAt.slice(0, 10), lead: null, tier: null,
      price: e.result?.low != null && e.result?.high != null ? `${k(e.result.low)}–${k(e.result.high)}` : 'no range', sub: `${e.source === 'website' ? 'Website estimate' : 'Staff estimate'} · ${e.status}${e.funnel ? ` · ${e.funnel}` : ''}`,
      action: { name: 'estimate-open', attr: `data-estimate="${esc(e.id)}"` } });
  }
  return out.filter((x) => f.kinds.includes(x.kind) && (!f.lead || x.lead === f.lead) && (f.tier === 'all' || x.tier === f.tier)).sort((a, b) => a.mi - b.mi);
}

/** Workspace section 3. */
export function rgNearSection(data: Dataset, store: StoreState, at: [number, number], f: NearFilter, opts: { offline: string | null }) {
  const all = nearItems(data, store, at, { ...f, kinds: DEFAULT_NEAR.kinds, lead: '', tier: 'all' });
  const items = nearItems(data, store, at, f);
  const count = (kind: EvidenceKind) => all.filter((x) => x.kind === kind).length;
  const leads = [...new Set(data.deals.filter(isRgDeal).map(leadOf))].sort();
  const off = opts.offline ? ' disabled title="Saved work is unavailable in this session"' : '';
  return `<section class="ws-section" id="ws-rgnear" aria-labelledby="ws-rgnear-h"><h3 id="ws-rgnear-h" class="sr-only">RG Deals Nearby</h3>
    <p class="near-summary">${(Object.keys(EVIDENCE) as EvidenceKind[]).map((kind) => `<span class="ev ev-${kind}" title="${esc(EVIDENCE[kind].hint)}"><b>${count(kind)}</b> ${EVIDENCE[kind].label.toLowerCase()}${count(kind) === 1 || kind === 'closed' || kind === 'fell' || kind === 'active' ? '' : 's'}</span>`).join('')} <span class="muted">within ${f.radius} mi</span></p>
    <div class="near-filters">
      <label>Within <select data-near="radius">${[0.5, 1, 2, 3, 5, 10, 25].map((r) => `<option value="${r}"${r === f.radius ? ' selected' : ''}>${r} mi</option>`).join('')}</select></label>
      <label>Lead source <select data-near="lead"><option value="">Any</option>${leads.map((l) => `<option${l === f.lead ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label>Rehab <select data-near="tier"><option value="all">Any</option>${TIERS.map((t) => `<option value="${t}"${t === f.tier ? ' selected' : ''}>${TIER_LABEL[t]}</option>`).join('')}</select></label>
      <fieldset class="near-kinds"><legend class="sr-only">Show</legend>${(Object.keys(EVIDENCE) as EvidenceKind[]).map((kind) => `<label class="chk ev-${kind}"><input type="checkbox" data-near="kinds" value="${kind}"${f.kinds.includes(kind) ? ' checked' : ''}>${EVIDENCE[kind].label}</label>`).join('')}</fieldset>
    </div>
    ${items.length ? `<ul class="list near-list">${items.slice(0, 40).map((x) => `<li><button type="button" class="row near-row" data-action="${x.action.name}" ${x.action.attr}>
        <span class="ev-chip ev-${x.kind}">${EVIDENCE[x.kind].label}</span>
        <span class="row-main"><span class="row-title">${esc(x.address)}</span><span class="row-sub near-price">${esc(x.price)}</span><span class="row-sub">${esc(x.sub)}</span>${x.lead && x.kind !== 'offer' && x.kind !== 'estimate' ? `<span class="row-sub">Lead: ${esc(x.lead)}</span>` : ''}</span>
        <span class="row-price near-mi">${x.mi.toFixed(2)} mi</span></button></li>`).join('')}</ul>`
      : `<div class="empty"><p>Nothing ${f.kinds.length < DEFAULT_NEAR.kinds.length || f.lead || f.tier !== 'all' ? 'matches these filters ' : ''}within ${f.radius} mi.${all.length ? ` ${all.length} item${all.length === 1 ? '' : 's'} hidden by the filters.` : ''}</p></div>`}
    <div class="record-tools"><button type="button" class="btn ghost" data-action="deal-add"${off}>Add a closed RG deal</button><button type="button" class="btn ghost" data-action="offer-new"${off}>Log Offer</button></div>
  </section>`;
}

// ---------------------------------------------------------------- Deal Replay
const nr = '<span class="missing">Not recorded</span>';
const m = (v: number | null | undefined) => (v == null ? nr : money(v));
function milestone(label: string, present: boolean, body: string, when?: string | null) {
  return `<li class="ms ${present ? 'done' : 'gap'}"><span class="ms-dot" aria-hidden="true"></span><div><span class="ms-label">${label}${when ? ` <span class="muted">· ${esc(when)}</span>` : ''}</span><div class="ms-body">${present ? body : `${nr}${body ? ` <span class="muted">${body}</span>` : ''}`}</div></div></li>`;
}
function historyRows(h: HistoryEntry[]) {
  const fmt = (v: unknown) => (v == null || v === '' ? '—' : Array.isArray(v) ? v.join(', ') : typeof v === 'number' ? money(v) : String(v));
  return h.slice().reverse().map((e) => {
    const d = e.data ?? {};
    const changes = Object.entries(d).map(([f, v]) => (v && typeof v === 'object' && 'to' in (v as object) ? `${esc(f)}: ${esc(fmt((v as { from: unknown }).from))} → <strong>${esc(fmt((v as { to: unknown }).to))}</strong>` : `${esc(f)}: <strong>${esc(fmt(v))}</strong>`)).join('; ');
    return `<li><span class="muted">${esc(e.at.slice(0, 16).replace('T', ' '))}</span> · ${esc(e.by)} · <strong>${esc(e.action)}</strong>${changes ? `<br>${changes}` : ''}${e.note ? `<br><em>${esc(e.note)}</em>` : ''}</li>`;
  }).join('');
}
export function replayHtml(d: Deal, tx: DealRecord | null, offers: OfferRecord[], opts: { approver: boolean; offline: string | null; editor?: boolean }) {
  const linked = offers.filter((o) => o.dealId === d.id || (tx && o.dealId === tx.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const first = d.originalOffer ?? linked[0]?.originalAmount ?? null;
  const counters = d.counterOffers?.length ? d.counterOffers : linked.flatMap((o) => o.history.filter((h) => h.action === 'status' && h.data?.to === 'countered').map((h) => Number(h.data?.amount))).filter(Number.isFinite);
  const spread = d.contractPrice != null && d.askingPrice != null ? d.askingPrice - d.contractPrice : null;
  const off = opts.offline ? ' disabled title="Saved work is unavailable in this session"' : '';
  const dtc = daysToClose(d.contractDate, d.closeDate ?? null);
  const lessonEdits = (tx?.history ?? []).filter((e) => e.data && ('whyItWorked' in e.data || 'doDifferently' in e.data) && e.action === 'update').length;
  const missing = ([[first == null, 'original offer', 'originalOffer'], [d.contractDate == null, 'contract date', 'contractDate'], [d.status === 'closed' && !d.closeDate, 'close date', 'closeDate'], [!d.leadSource, 'lead source', 'leadSource'], [!d.whyItWorked, 'what worked', 'whyItWorked'], [!d.doDifferently, "what we'd do differently", 'doDifferently']] as [boolean, string, string][]).filter((x) => x[0]);
  const verify = d.status !== 'closed' ? '' : d.verified
    ? `<p class="ok small">Verified by ${esc(d.verifiedBy ?? '')} on ${esc((d.verifiedAt ?? '').slice(0, 10))}${d.verifyNote ? `: “${esc(d.verifyNote)}”` : ''}.</p>${opts.approver ? `<button type="button" class="btn ghost" data-action="deal-unverify" data-deal="${esc(d.id)}"${off}>Withdraw verification</button>` : ''}`
    : `<p class="warn small">Not verified. ${d.txSource === 'dispo-hook' ? 'Reported by the Dispo closing record.' : d.txId ? 'Entered by staff.' : 'From the RG deal sheet.'} Verified closings need an approver.</p>${opts.approver ? `<button type="button" class="btn" data-action="deal-verify" data-deal="${esc(d.id)}"${off}>Verify closing…</button>` : '<span class="rv-locked">Verify closing: approver only</span>'}`;
  return `<section class="replay" aria-labelledby="replay-h"><h3 id="replay-h">Deal Replay <span class="ev-chip ev-${dealKind(d)}">${EVIDENCE[dealKind(d)].label}</span>${d.classification === 'jv' ? ' <span class="badge jv">JV</span>' : ''}</h3>
    ${missing.length ? `<p class="notice warn small">Missing information: ${opts.editor && !opts.offline ? missing.map(([, label, f]) => `<button type="button" class="linkish" data-action="deal-edit" data-deal="${esc(d.id)}" data-field="${f}">${esc(label)}</button>`).join(', ') : esc(missing.map((x) => x[1]).join(', '))}.${opts.editor ? '' : ' An admin or dispositions manager can add it.'}</p>` : ''}
    <ol class="timeline">
      ${milestone('Lead', !!d.leadSource, esc(d.leadSource ?? ''))}
      ${milestone('Original offer', first != null, first != null ? money(first) : '', null)}
      ${milestone('Counter offers', counters.length > 0, counters.map((c) => money(c)).join(' → '), null)}
      ${milestone('Under contract', d.contractPrice != null, `RG buy price ${m(d.contractPrice)}`, d.contractDate ? shortDate(d.contractDate) : null)}
      ${milestone('Disposition', d.askingPrice != null, `Dispo price ${m(d.askingPrice)}${d.assignmentFee != null ? ` · assignment ${m(d.assignmentFee)}` : ''}`, null)}
      ${d.status === 'fell_through' ? milestone('Fell through', true, 'Did not close') : milestone('Closed', d.status === 'closed' && !!d.closeDate, d.status === 'closed' ? (d.closeDate ? `${shortDate(d.closeDate)}${dtc != null ? ` · ${dtc} day${dtc === 1 ? '' : 's'} to close` : ''}` : 'closed; date not recorded') : 'Not closed yet', null)}
    </ol>
    <div class="replay-figs"><div><span>Original offer</span><strong>${m(first)}</strong></div><div><span>RG buy</span><strong>${m(d.contractPrice)}</strong></div><div><span>Dispo</span><strong>${m(d.askingPrice)}</strong></div><div><span>Spread</span><strong>${m(spread)}${spread != null && d.contractPrice ? ` <small>${Math.round((spread / d.contractPrice) * 100)}%</small>` : ''}</strong></div>${d.status === 'closed' ? `<div><span>Days to Close</span><strong>${dtc ?? '<em>Dates incomplete</em>'}</strong></div>` : ''}</div>
    ${d.classification === 'jv' ? `<p class="small jv-line"><span class="label">JV partner</span> ${d.jvPartner ? `${esc(d.jvPartner.name ?? '')}${d.jvPartner.email ? ` · ${esc(d.jvPartner.email)}` : ''}${d.jvPartner.phone ? ` · ${esc(d.jvPartner.phone)}` : ''}` : '<em>Not linked</em>'}${d.jvPartnerFee != null ? ` · partner share ${money(d.jvPartnerFee)}` : ''}</p>` : ''}
    <div class="lessons">${lessonEdits ? `<p class="muted small wide">Earlier versions of these notes are kept in the record history below (${lessonEdits} change${lessonEdits === 1 ? '' : 's'}).</p>` : ''}<div><span class="label">What worked</span><p>${d.whyItWorked ? esc(d.whyItWorked) : nr}</p></div><div><span class="label">What we'd do differently</span><p>${d.doDifferently ? esc(d.doDifferently) : nr}</p></div></div>
    <div class="verify-box">${verify}</div>
    ${linked.length ? `<div class="replay-offers"><span class="label">Offers linked to this deal (${linked.length})</span><ul>${linked.map((o) => `<li><button type="button" class="linkish" data-action="offer-open" data-offer="${esc(o.id)}">${esc(o.id)}</button> · ${OFFER_STATUS_LABEL[o.status] ?? esc(o.status)} · ${o.amount != null ? money(o.amount) : '—'}</li>`).join('')}</ul></div>` : ''}
    <div class="record-tools">${opts.editor ? `<button type="button" class="btn ghost" data-action="deal-edit" data-deal="${esc(d.id)}"${off}>Edit deal information</button>` : ''}${d.txId ? `<span class="muted small">Transaction ${esc(d.txId)}${d.addedBy ? ` · added by ${esc(d.addedBy)}${d.addedAt ? ` on ${esc(d.addedAt.slice(0, 10))}` : ''}` : ''}</span>` : ''}</div>
    ${tx?.history.length ? `<details class="tx-history"><summary>Record history (${tx.history.length})</summary><ul>${historyRows(tx.history)}</ul></details>` : ''}
  </section>`;
}

// ---------------------------------------------------------------- deal form
export const DEAL_STATUS_OPTIONS: [string, string][] = [['closed', 'Closed'], ['under_contract', 'Under Contract'], ['marketing', 'Marketing'], ['assigned', 'Assigned'], ['offer_made', 'Offer Made'], ['fell_through', 'Fell Through']];
export function dealFormBody(d: Deal | null, ctx: { subjectLabel: string | null; leads?: string[]; leadUnknown?: string }) {
  const v = (x: unknown) => (x == null ? '' : esc(String(x)));
  const num = (name: string, label: string, val: unknown, step = 500) => `<label>${label}<input name="${name}" type="number" min="0" step="${step}" value="${v(val)}"></label>`;
  const date = (name: string, label: string, val: unknown) => `<label>${label}<input name="${name}" type="date" value="${v(val)}"></label>`;
  return `${d ? `<p class="muted">${esc(d.address)} · ${esc(d.id)}. Changes are recorded with your name, the time, the previous value and your reason; nothing is overwritten silently.${d.verified ? ' <strong>Changing confirmed prices, dates or status puts the closing back to pending confirmation.</strong>' : ''}</p><div class="fd-grid"><label>ZIP<input name="zip" inputmode="numeric" pattern="\\d{5}" value="${v(d.zip)}"></label></div>`
      : `<p class="muted">Adds an RG transaction. A closing shows as <strong>Pending closing confirmation</strong> until an admin or dispositions manager confirms it. Seller names and contact details do not belong here.</p><p class="prefill-note small"></p>
      <div class="fd-grid"><label class="wide">Address<input name="address" required placeholder="1234 Example St" value="${v(ctx.subjectLabel?.split(',')[0])}"></label><label>City<input name="city" value="${v(ctx.subjectLabel?.split(',')[1]?.trim())}"></label><label>ZIP<input name="zip" inputmode="numeric" maxlength="5"></label></div>
      <fieldset><legend>Map location</legend>${ctx.subjectLabel ? `<label class="chk"><input type="radio" name="loc" value="subject" checked>Use the subject pin (${esc(ctx.subjectLabel)})</label>` : ''}<label class="chk"><input type="radio" name="loc" value="lookup"${ctx.subjectLabel ? '' : ' checked'}>Look up the address</label></fieldset>`}
    <div class="fd-grid">
      <label>Status<select name="status">${DEAL_STATUS_OPTIONS.map(([id, label]) => `<option value="${id}"${(d?.status ?? 'closed') === id ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Rehab tier<select name="tier"><option value="">—</option>${TIERS.map((t) => `<option value="${t}"${d?.tier === t ? ' selected' : ''}>${TIER_LABEL[t]}</option>`).join('')}</select></label>
      <label>Lead source${d ? '' : ' <span class="req-mark">required</span>'}<select name="leadSource"${d ? '' : ' required'}><option value="">${d ? '—' : 'Choose…'}</option>${[...new Set([...(ctx.leads ?? []), ...(d?.leadSource && d.leadSource !== ctx.leadUnknown ? [d.leadSource] : [])])].map((l) => `<option${d?.leadSource === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}${ctx.leadUnknown ? `<option${d?.leadSource === ctx.leadUnknown ? ' selected' : ''}>${esc(ctx.leadUnknown)}</option>` : ''}</select></label>
      ${num('originalOffer', 'Original offer', d?.originalOffer)}
      <label class="wide">Counter offers <span class="muted">(in order, comma separated)</span><input name="counterOffers" value="${v(d?.counterOffers?.join(', '))}" placeholder="e.g. 18000, 21000"></label>
      ${num('contractPrice', 'RG contract price', d?.contractPrice)}${date('contractDate', 'Contract date', d?.contractDate)}
      ${num('dispoPrice', 'Dispo price', d?.askingPrice)}${num('assignmentFee', 'Spread (assignment fee)', d?.assignmentFee)}
      ${date('closeDate', 'Close date', d?.closeDate)}
      <label>Property type<input name="propertyType" value="${v(d?.propertyType)}"></label>
      ${num('beds', 'Beds', d?.beds, 1)}${num('baths', 'Baths', d?.baths, 0.5)}${num('sqft', 'Sq ft', d?.sqft, 1)}
      <label class="wide">Condition<input name="condition" value="${v(d?.condition ?? d?.rehabLevel)}"></label>
      <label class="wide">What worked<textarea name="whyItWorked" rows="2">${v(d?.whyItWorked)}</textarea></label>
      <label class="wide">What we'd do differently<textarea name="doDifferently" rows="2">${v(d?.doDifferently)}</textarea></label>
    </div>
    <label>Source of this information <input name="note" required placeholder="e.g. settlement statement, Dispo sheet row 14, acquisitions call 12/12"></label>`;
}
export function dealFormValues(f: HTMLFormElement) {
  const g = (n: string) => ((f.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '').trim();
  const n = (x: string) => (g(x) === '' ? undefined : Number(g(x)));
  const counters = g('counterOffers') ? g('counterOffers').split(/[,;\s]+/).map((x) => Number(x.replace(/[$k]/gi, ''))).filter(Number.isFinite) : undefined;
  return {
    address: g('address') || undefined, city: g('city') || undefined, zip: g('zip') || undefined, status: g('status') || undefined, tier: g('tier') || undefined, leadSource: g('leadSource') || undefined,
    originalOffer: n('originalOffer'), counterOffers: counters, contractPrice: n('contractPrice'), contractDate: g('contractDate') || undefined, dispoPrice: n('dispoPrice'), assignmentFee: n('assignmentFee'),
    closeDate: g('closeDate') || undefined, propertyType: g('propertyType') || undefined, beds: n('beds'), baths: n('baths'), sqft: n('sqft'), condition: g('condition') || undefined,
    whyItWorked: g('whyItWorked') || undefined, doDifferently: g('doDifferently') || undefined, note: g('note'),
  };
}

// ---------------------------------------------------------------- CSV export
/** CSV with spreadsheet-formula prefixes neutralised in text cells. */
export function toCsv(rows: Record<string, unknown>[]) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown) => { const s = v == null ? '' : Array.isArray(v) ? v.join('; ') : String(v); const safe = typeof v !== 'number' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
}
export function downloadCsv(name: string, rows: Record<string, unknown>[]) {
  const blob = new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
/** Deal Map export: property-level facts only (no Drive links, no seller details). */
/** Deal export rows. Without financial access the assignment fee column is left out (the server already withholds the values). */
export const dealCsvRows = (deals: Deal[], financials = true) => deals.map((d) => { const r: Record<string, unknown> = {
  id: d.id, transaction_id: d.txId ?? '', address: d.address, city: d.city, zip: d.zip, zone: d.zone, status: STATUS[d.status].label, evidence: EVIDENCE[dealKind(d)].label,
  verified_by: d.verifiedBy ?? '', verified_at: (d.verifiedAt ?? '').slice(0, 10), lead_source: leadOf(d), tier: d.tier, property_type: d.propertyType, beds: d.beds, baths: d.baths, sqft: d.sqft,
  original_offer: d.originalOffer ?? '', counter_offers: d.counterOffers ?? [], contract_price: d.contractPrice, contract_date: d.contractDate ?? '', dispo_price: d.askingPrice, assignment_fee: d.assignmentFee, close_date: d.closeDate ?? '',
}; if (!financials) delete r.assignment_fee; return r; });
export type { EstimateRecord };
