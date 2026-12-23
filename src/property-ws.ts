// Property workspace, one task at a time. Selecting a searched property or a pin opens a compact
// overview (address, Offer Zone link, status) with one primary action and a compact set of others; each opens its own view with the address
// kept on screen and a Back to Property action:
//   Generate Offer Estimate → guided 3-step assessment (facts, condition, review and generate)
//   View Offer Zone         → zone boundary, rehab-based ranges, evidence, approval status
//   Find / Continue Comps   → nearby comps, filters, Quick Compare, report actions
//   View Property Profile   → saved facts, condition, sources, lists, estimates, offers, cash buyers
//   Log Offer · Save to List → their dialogs.
// Map position, comp selection and saved estimate progress are kept between views.
import { esc, k, money, TIER_LABEL, type Tier } from './data';
import { apiGet, apiPost, type PropertyRecord, type EstimateRecord, type OfferRecord, type Condition, type IntegrationState, type StoreState } from './api';
import type { Subject } from './compset';
import { PROPERTY_TYPES } from './workspace';
import { OFFER_STATUS_LABEL } from './history';
import { ICON } from './icons';
import { PRICE_BOOK, REPAIR_TIERS, UNIT_TEXT, BASIS_TEXT, emptyRepairs, findItem, tierLabel, allowance, defaultQty, calculate, snapshot, evidenceSig, type RepairAssessment, type RepairTier, type Calc, type Line, type TierDecision } from './repair-estimate';

export type WsView = 'overview' | 'estimate' | 'zone' | 'comps' | 'profile';
export const WS_VIEW_LABEL: Record<WsView, string> = { overview: 'Property', estimate: 'Generate Offer Estimate', zone: 'View Offer Zone', comps: 'Comps', profile: 'Property Profile' };
const FACT_FIELDS: { key: string; label: string; kind: 'type' | 'number' | 'occupancy'; step?: string; min?: number; max?: number }[] = [
  { key: 'propertyType', label: 'Property type', kind: 'type' }, { key: 'beds', label: 'Beds', kind: 'number', step: '1', min: 0, max: 40 }, { key: 'baths', label: 'Baths', kind: 'number', step: '0.5', min: 0, max: 40 },
  { key: 'sqft', label: 'Square footage', kind: 'number', step: '1', min: 100, max: 30000 }, { key: 'yearBuilt', label: 'Year built', kind: 'number', step: '1', min: 1800, max: 2100 }, { key: 'occupancy', label: 'Occupancy', kind: 'occupancy' },
];
const OCCUPANCY = ['Vacant', 'Owner-occupied', 'Tenant-occupied'];
const OVERALL = ['Excellent', 'Good', 'Fair', 'Poor', 'Not assessed'];
export const REPAIRS = ['Roof', 'Foundation', 'HVAC', 'Electrical', 'Plumbing', 'Water heater', 'Windows', 'Flooring', 'Kitchen', 'Bathrooms', 'Paint', 'Termite / pest', 'Mold', 'Fire or water damage'];

export interface PwHost {
  store: StoreState;
  subject: () => Subject | null;
  property: () => PropertyRecord | null;
  ensureProperty: () => Promise<PropertyRecord | null>;
  /** The subject's facts and rehab level changed (assessment saved): update the working copy. */
  applyAssessment: (p: PropertyRecord) => void;
  setView: (v: WsView, opts?: { step?: number }) => void;
  view: () => WsView;
  rerender: () => void;
  /** Phones: open the bottom sheet fully so a menu that opened below the fold is reachable. */
  expandSheet: () => void;
  toast: (m: string, bad?: boolean) => void;
  reload: (...cols: string[]) => Promise<void>;
  /** Zone pricing guidance for a rehab level, as plain values for the estimator inputs. */
  zoneInputs: (tier: Tier | null) => Record<string, unknown> | null;
}
let H: PwHost;
export function initPropertyWs(h: PwHost) { H = h; }

/// ---------------------------------------------------------------- shared head
/** Property header: address first; other views put Back to Property in a sticky bar above it. */
export function wsHead(s: Subject, view: WsView, sub: string) {
  const nav = view === 'overview' ? '' : `<div class="ws-topnav"><button type="button" class="btn quiet sm back-prop" data-action="ws-back">← Back to Property</button><p class="ws-crumb">${esc(WS_VIEW_LABEL[view])}</p></div>`;
  return `${nav}<div class="panel-head ws-head"><span class="subject-badge" aria-hidden="true">S</span>
      <div>${view === 'overview' ? '<p class="ws-crumb">Property</p>' : ''}<h2>${esc(s.label)}</h2><p class="muted ws-zone-line">${sub}</p></div></div>`;
}
export function zoneLine(s: Subject, neighborhood: string | null) {
  return `${s.zoneName ? `${esc(s.zoneName)} Offer Zone` : 'Outside the mapped Offer Zones'}${neighborhood ? ` · ${esc(neighborhood)}` : ''}`;
}
/** The Offer Zone name, once, as the way into View Offer Zone. */
export function zoneLink(s: Subject, neighborhood: string | null) {
  return `${s.zoneName ? `<button type="button" class="linkish zone-link" data-action="ws-zone" title="View Offer Zone">${esc(s.zoneName)} Offer Zone</button>` : 'Outside the mapped Offer Zones'}${neighborhood ? ` · ${esc(neighborhood)}` : ''}`;
}

// ---------------------------------------------------------------- overview
export interface OverviewCtx {
  subject: Subject; property: PropertyRecord | null; neighborhood: string | null; zoneStatus: string; picks: number; lists: { id: string; name: string }[];
  milestones: string[]; drafts: number; listNav: string; oppBar: string; offline: string | null; estimator?: IntegrationState;
}
let moreOpen = false;
/** Overview: a clear header, one primary action (Generate Offer Estimate), Find / Continue Comps, a compact row for the
 * frequent record actions, and More actions for the rest. Status chips appear only when they say something. */
export function overviewHtml(x: OverviewCtx) {
  const s = x.subject; const p = x.property; const a = p?.assessment;
  const status: string[] = [];
  if (x.picks) status.push(`${x.picks} comp${x.picks === 1 ? '' : 's'} selected`);
  if (a) status.push(a.status === 'saved' ? 'Assessment saved' : `Estimate draft · step ${a.step} of 3`);
  const rr = a?.repairs?.range; if (rr) status.push(`Repairs ${k(rr.low)}–${k(rr.high)}`);
  const est = p ? genEstimates(p.id).pop() : null; if (est?.result) status.push(`Estimate ${k(est.result.low ?? 0)}–${k(est.result.high ?? 0)}`);
  for (const m of x.milestones) if (!/comps? picked|^Saved$/.test(m)) status.push(m);
  const off = x.offline ? ' disabled' : '';
  const chips = status.map((m) => `<span class="ms">${esc(m)}</span>`).join('') + x.lists.map((l) => `<button type="button" class="chip" data-action="open-list" data-list="${esc(l.id)}">${ICON.save}<span>${esc(l.name)}</span></button>`).join('');
  return `${wsHead(s, 'overview', zoneLink(s, x.neighborhood))}
    ${x.listNav}
    ${chips ? `<p class="ws-status" aria-label="Status">${chips}</p>` : ''}
    ${x.offline ? `<p class="notice warn">${esc(x.offline)}</p>` : ''}
    <div class="ws-actions" role="group" aria-label="Property actions">
      <div class="ws-main">
        <button type="button" class="btn primary ws-primary" data-action="ws-estimate"${off}>${ICON.estimate}<span>Generate Offer Estimate</span></button>
        <button type="button" class="btn secondary ws-comps-btn" data-action="ws-comps">${ICON.comps}<span>${x.picks ? 'Continue Comps' : 'Find Comps'}</span></button>
      </div>
      <div class="ws-row">
        <button type="button" class="btn secondary sm" data-action="ws-profile">${ICON.home}<span>Property Profile</span></button>
        <button type="button" class="btn secondary sm" data-action="log-offer"${off} title="Record an offer made to a seller">${ICON.offer}<span>Log Offer</span></button>
        <button type="button" class="btn secondary sm" data-action="save-to-list"${off}>${ICON.save}<span>Save to List</span></button>
      </div>
      <div class="ws-more">
        <button type="button" class="btn quiet sm" data-action="ws-more" aria-expanded="${moreOpen}" aria-controls="ws-more-menu">${ICON.more}<span>More actions</span></button>
        <div class="ws-more-menu" id="ws-more-menu"${moreOpen ? '' : ' hidden'}>
          <button type="button" class="btn quiet sm" data-action="draft-offer"${x.drafts ? '' : off} title="An internal draft, not sent to the seller">${x.drafts ? `Review Draft Offer${x.drafts > 1 ? `s (${x.drafts})` : ''}` : 'Draft Offer'}</button>
          <button type="button" class="btn quiet sm" data-action="offer-proof" data-kind="preliminary"${off} title="Prepare a preliminary range for the seller and review the exact message first">Preliminary Offer Range</button>
          <button type="button" class="btn quiet sm" data-action="offer-proof" data-kind="formal"${off} title="Prepare a formal offer letter with a response deadline and review it first">Formal Offer Letter</button>
          <button type="button" class="btn quiet sm" data-action="subject-clear">Clear Property</button>
        </div>
      </div>
    </div>
    ${x.oppBar}`;
}
/** Overview-only actions (More actions). */
export function overviewAction(el: HTMLElement): boolean {
  if (el.dataset.action !== 'ws-more') return false;
  moreOpen = !moreOpen; if (moreOpen) H.expandSheet(); H.rerender();
  const b = document.querySelector('[data-action="ws-more"]') as HTMLElement | null; b?.focus({ preventScroll: true });
  if (moreOpen) document.getElementById('ws-more-menu')?.scrollIntoView({ block: 'nearest' });
  return true;
}

// ---------------------------------------------------------------- guided offer estimate
// Three steps: 1 Property Information · 2 Condition & Repairs · 3 Review & Generate.
// Condition & Repairs asks one question (the rehab level) with two optional, collapsed substeps: Known Repairs and
// Condition Notes. The working repair range and Continue stay in a footer that never scrolls away.
interface Wizard { key: string; step: 1 | 2 | 3; facts: Record<string, string | number | null>; source: Record<string, string>; condition: Condition; repairs: RepairAssessment; open: { repairs: boolean; notes: boolean }; dirty: boolean; status: 'none' | 'draft' | 'saved'; busy: boolean; error: string }
const wizards = new Map<string, Wizard>();
const keyOf = (s: Subject) => s.propertyId ?? `${s.label}|${s.lon.toFixed(5)},${s.lat.toFixed(5)}`;
/** Earlier assessments stored repairs as labels; map them to price-book items (default scope). */
const LEGACY: Record<string, string> = { Roof: 'roof', Foundation: 'foundation', HVAC: 'hvac', Electrical: 'electrical', Plumbing: 'plumbing', 'Water heater': 'water-heater', Windows: 'windows', Flooring: 'flooring', Kitchen: 'kitchen', Bathrooms: 'bathrooms', Paint: 'paint', 'Termite / pest': 'pest', Mold: 'mold', 'Fire or water damage': 'damage' };
function wizardFor(s: Subject, p: PropertyRecord | null): Wizard {
  const key = keyOf(s);
  // A draft started before the property was saved is keyed by address until the property id exists.
  let w = wizards.get(key) ?? wizards.get(`${s.label}|${s.lon.toFixed(5)},${s.lat.toFixed(5)}`) ?? null;
  if (w) { if (w.key !== key) { wizards.delete(w.key); w.key = key; wizards.set(key, w); } return w; }
  const a = p?.assessment;
  const facts: Record<string, string | number | null> = {}; const source: Record<string, string> = {};
  for (const f of FACT_FIELDS) {
    const saved = a?.facts?.[f.key]; const known = s.details?.[f.key] ?? p?.details?.[f.key];
    const v = saved !== undefined && saved !== null ? saved : known ?? null;
    facts[f.key] = v === '' ? null : (v as string | number | null);
    source[f.key] = saved != null ? (a!.status === 'saved' ? 'confirmed' : 'draft') : v != null ? s.detailSource?.[f.key] ?? 'saved property' : '';
  }
  const condition: Condition = a?.condition ?? p?.condition ?? { overall: 'Not assessed', rehab: (s.tier as Condition['rehab']) ?? 'unknown', repairs: [], notes: String(s.details?.condition ?? '') };
  // A saved repair assessment reopens exactly as saved (its own prices and rule); otherwise start from the condition.
  const repairs: RepairAssessment = a?.repairs ? JSON.parse(JSON.stringify(a.repairs)) : {
    ...emptyRepairs(), tier: (condition.level ?? condition.rehab ?? 'unknown') as RepairTier, notes: condition.notes ?? '', overall: condition.overall ?? 'Not assessed',
    items: (condition.repairs ?? []).map((l) => LEGACY[l]).filter((id): id is string => !!id && !!findItem(id)).map((id) => { const d = findItem(id)!; return { id, scope: d.scopes[0].id, area: d.area ? 'whole' as const : undefined, qty: null, status: 'known' as const }; }),
  };
  if (repairs.sqftEstimated && facts.sqft != null) source.sqft = 'estimated';
  w = { key, step: (a?.status === 'saved' ? 3 : a?.step ?? 1) as 1 | 2 | 3, facts, source, condition: { ...condition, repairs: [...condition.repairs] }, repairs, open: { repairs: false, notes: false }, dirty: false, status: a?.status ?? 'none', busy: false, error: '' };
  wizards.set(key, w); return w;
}
export function resetWizard(s: Subject | null) { if (s) wizards.delete(keyOf(s)); }
const genEstimates = (propertyId: string) => H.store.estimates.filter((e) => e.propertyId === propertyId && e.kind === 'generated').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const fmtFact = (f: (typeof FACT_FIELDS)[number], v: unknown) => (v == null || v === '' ? '<span class="miss">Unknown</span>' : esc(f.key === 'sqft' ? Number(v).toLocaleString() : String(v)));
const numOr = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
function calcFor(w: Wizard): Calc { w.repairs.sqft = numOr(w.facts.sqft); w.repairs.baths = numOr(w.facts.baths); return calculate(w.repairs); }
const STEP_NAMES = ['Property Information', 'Condition & Repairs', 'Review & Generate'];
function stepper(w: Wizard) {
  const st = (n: 1 | 2 | 3) => `<li${w.step === n ? ' aria-current="step"' : ''}${w.step > n ? ' class="done"' : ''}><button type="button" class="linkish" data-action="wz-step" data-step="${n}"><span class="n" aria-hidden="true">${n}</span><span>${STEP_NAMES[n - 1]}</span></button></li>`;
  return `<ol class="wz-steps" aria-label="Offer estimate steps">${st(1)}${st(2)}${st(3)}</ol>`;
}
const usd = money;
const span = (r: { low: number; high: number }) => `${usd(r.low)}–${usd(r.high)}`;
const testTag = (r: RepairAssessment) => (r.bookStatus === 'test' ? `<span class="tag draft" title="Price book ${esc(r.book)}">Test rates</span>` : `<span class="tag approved" title="Price book ${esc(r.book)}">RG rates</span>`);

function rangeHtml(w: Wizard, c: Calc) {
  const miss = [c.missing.price ? `${c.missing.price} need${c.missing.price === 1 ? 's' : ''} a price` : '', c.missing.qty ? `${c.missing.qty} need${c.missing.qty === 1 ? 's' : ''} a quantity` : '', c.missing.inspect ? `${c.missing.inspect} need${c.missing.inspect === 1 ? 's' : ''} inspection` : ''].filter(Boolean);
  return `<div class="wz-range"><span class="wz-range-k">Working repair range</span><strong class="wz-range-v">${c.range ? span(c.range) : '—'}</strong>${c.basis ? `<span class="wz-range-b">${BASIS_TEXT[c.basis]}</span>` : ''}${testTag(w.repairs)}</div>
    <p class="wz-range-x">${esc(c.explain)}${miss.length ? ` <span class="wz-miss">Not in the range yet: ${esc(miss.join(', '))}.</span>` : ''}</p>`;
}
/** Whether the known work points to a different level that staff have not resolved for this evidence yet. */
function pendingRec(w: Wizard, c: Calc): { tier: RepairTier; reasons: string[]; sig: string } | null {
  const sg = c.suggestion; if (!sg) return null;
  const r = w.repairs; const sig = evidenceSig(r, c);
  if (r.dismissed && r.dismissed.sig === sig) return null;
  if (r.decision && r.decision.choice === 'kept' && r.decision.sig === sig && r.decision.selected === r.tier) return null;
  return { tier: sg.tier, reasons: sg.reasons, sig };
}
const fmtWhen = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
function suggestHtml(w: Wizard, c: Calc) {
  const sg = c.suggestion; const r = w.repairs;
  if (!sg) return r.decision?.choice === 'changed' && r.decision.selected === r.tier ? `<p class="wz-kept">Level changed to ${esc(tierLabel(r.tier))} on the recommendation${r.decision.by ? ` · ${esc(r.decision.by)}, ${esc(fmtWhen(r.decision.at))}` : ''}.</p>` : '';
  const sig = evidenceSig(r, c);
  if (r.dismissed && r.dismissed.sig === sig) return `<p class="wz-kept">Recommendation hidden for this estimate (${esc(tierLabel(sg.tier))}).${r.decision?.reason ? ` Kept ${esc(tierLabel(r.decision.selected))}: “${esc(r.decision.reason)}”` : ''} <button type="button" class="linkish" data-action="wz-unkeep">Show it again</button></p>`;
  if (r.decision?.choice === 'kept' && r.decision.sig === sig && r.decision.selected === r.tier) return `<p class="wz-kept">Kept ${esc(tierLabel(r.tier))} (the known work points to ${esc(tierLabel(sg.tier))}): “${esc(r.decision.reason ?? '')}”${r.decision.by ? ` · ${esc(r.decision.by)}, ${esc(fmtWhen(r.decision.at))}` : ' · saved with the next save'} <button type="button" class="linkish" data-action="wz-unkeep">Review again</button></p>`;
  return `<div class="wz-warn" role="alert"><p class="wz-warn-t"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20L12 3z"/><path d="M12 10v5M12 18h.01"/></svg><strong>The known work points to ${esc(tierLabel(sg.tier))}.</strong></p>
    <p>You selected ${esc(tierLabel(r.tier))}. ${sg.reasons.map(esc).join(' ')}</p>
    <div class="wz-suggest-acts"><button type="button" class="btn primary sm" data-action="wz-accept" data-to-tier="${sg.tier}">Change to ${esc(tierLabel(sg.tier))}</button><button type="button" class="btn secondary sm" data-action="wz-keep">Keep ${esc(tierLabel(r.tier))}</button></div></div>`;
}
/** The decision dialog shown before Continue, Save or Generate while a recommendation is unresolved. */
function decisionDialog(w: Wizard, rec: { tier: RepairTier; reasons: string[]; sig: string }, then: (() => void) | null, keepFirst = false) {
  const host = document.getElementById('dialog-host'); if (!host) return;
  const sel = w.repairs.tier; const to = rec.tier;
  host.innerHTML = `<div class="modal" role="presentation"><div class="modal-card wz-decide" role="alertdialog" aria-modal="true" aria-labelledby="wz-decide-t" aria-describedby="wz-decide-d">
    <h2 id="wz-decide-t"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20L12 3z"/><path d="M12 10v5M12 18h.01"/></svg>The known work points to ${esc(tierLabel(to))}</h2>
    <div id="wz-decide-d"><p>You selected <strong>${esc(tierLabel(sel))}</strong>. Before ${then ? 'continuing' : 'going on'}, change the level or say why it stays.</p><ul>${rec.reasons.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    <div class="modal-actions wz-decide-acts"><button type="button" class="btn primary" data-decide="change">Change to ${esc(tierLabel(to))}</button><button type="button" class="btn secondary" data-decide="keep" aria-expanded="${keepFirst}" aria-controls="wz-keep-form">Keep ${esc(tierLabel(sel))}</button><button type="button" class="btn quiet" data-decide="cancel">Cancel</button></div>
    <form id="wz-keep-form" class="wz-keep-form" novalidate${keepFirst ? '' : ' hidden'}><label for="wz-keep-reason">Why keep ${esc(tierLabel(sel))}? <span class="req">Required</span></label>
      <textarea id="wz-keep-reason" rows="3" required placeholder="e.g. roof is covered by a pending insurance claim; foundation report shows minor settling only">${w.repairs.decision?.selected === sel && w.repairs.decision.choice === 'kept' ? esc(w.repairs.decision.reason ?? '') : ''}</textarea>
      <label class="chk"><input type="checkbox" id="wz-keep-hide"> Don’t show this recommendation again for this offer estimate</label>
      <p class="muted small">Hidden only while the evidence stays the same; a new major system, a different recommendation or a different cost band shows a fresh warning. The decision, reason, evidence, your name and the time are saved with the assessment.</p>
      <p class="err" id="wz-keep-err" role="alert" hidden>Enter a reason to keep ${esc(tierLabel(sel))}.</p>
      <div class="modal-actions"><button type="submit" class="btn primary">Keep ${esc(tierLabel(sel))}${then ? ' and continue' : ''}</button></div></form></div></div>`;
  const card = host.querySelector('.wz-decide') as HTMLElement; const form = host.querySelector('#wz-keep-form') as HTMLFormElement;
  const close = () => { host.innerHTML = ''; };
  const record = (d: TierDecision, hide: boolean) => {
    w.repairs.decision = d; w.repairs.dismissed = hide ? { recommended: d.recommended, sig: d.sig } : null;
    w.repairs.kept = d.choice === 'kept' ? { tier: d.selected, suggested: d.recommended } : null; w.dirty = true;
  };
  card.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); close(); H.rerender(); } });
  card.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-decide]'); if (!b) return;
    if (b.dataset.decide === 'cancel') { close(); H.rerender(); (document.querySelector('[data-action="wz-keep"], [data-action="wz-next"]') as HTMLElement | null)?.focus(); return; }
    if (b.dataset.decide === 'keep') { form.hidden = false; b.setAttribute('aria-expanded', 'true'); (form.querySelector('textarea') as HTMLTextAreaElement).focus(); return; }
    record({ selected: to, recommended: to, choice: 'changed', reason: null, evidence: rec.reasons, sig: rec.sig }, false);
    applyTier(w, to); close(); H.rerender(); H.toast(`Rehab level changed to ${tierLabel(to)}.`);
    if (then) then(); else (document.getElementById(`wz-tier-${to}`) as HTMLElement | null)?.focus();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault(); const reason = (form.querySelector('textarea') as HTMLTextAreaElement).value.trim();
    if (!reason) { (form.querySelector('#wz-keep-err') as HTMLElement).hidden = false; (form.querySelector('textarea') as HTMLTextAreaElement).focus(); return; }
    record({ selected: sel, recommended: to, choice: 'kept', reason, evidence: rec.reasons, sig: rec.sig }, (form.querySelector('#wz-keep-hide') as HTMLInputElement).checked);
    close(); H.rerender(); H.toast(`Kept ${tierLabel(sel)}. The reason is saved with the assessment.`);
    if (then) then(); else (document.getElementById(`wz-tier-${sel}`) as HTMLElement | null)?.focus();
  });
  (card.querySelector(keepFirst ? '#wz-keep-reason' : '[data-decide="change"]') as HTMLElement).focus();
}
function applyTier(w: Wizard, t: RepairTier) { w.repairs.tier = t; w.repairs.rule = null; w.condition.rehab = zoneTierOf(t); w.condition.level = t; w.dirty = true; }
/** Run an action that continues or generates, after the level recommendation is resolved. */
function gated(w: Wizard, go: () => void) { const rec = pendingRec(w, calcFor(w)); if (rec) decisionDialog(w, rec, go); else go(); }
function lineHtml(l: Line, tier: RepairTier) {
  const tl = tierLabel(tier);
  if (l.state === 'inspect') return '<span class="tag draft">Needs inspection</span> Not priced until someone inspects it.';
  if (l.state === 'price') return `<span class="tag review">Price needed</span> RG has not supplied a rate for ${esc(l.def.label.toLowerCase())} (${esc(l.scope.label.toLowerCase())}).`;
  if (l.state === 'qty') return `<span class="tag review">Quantity needed</span> ${esc(l.basis)} · ${esc(l.assumption)}.`;
  if (l.state === 'covered') return `${esc(l.basis)} · <span class="tag approved">Included in ${esc(tl)} allowance</span> <span class="muted">(${span(l)}, not added again)</span>`;
  return `${esc(l.basis)} = <strong>${span(l)}</strong>${l.qtySource === 'assumed' ? ` <span class="muted">· ${esc(l.assumption)}</span>` : l.qtySource === 'entered' ? ' <span class="muted">· entered measurement</span>' : ''}`;
}
const lineAmt = (l: Line) => (l.state === 'priced' ? span(l) : l.state === 'covered' ? 'In allowance' : l.state === 'price' ? 'Price needed' : l.state === 'qty' ? 'Quantity needed' : 'Needs inspection');
function repairsSummary(c: Calc) {
  const n = c.lines.length; if (!n) return 'None added';
  const flags = [c.missing.price ? `${c.missing.price} need${c.missing.price === 1 ? 's' : ''} price` : '', c.missing.qty ? `${c.missing.qty} need${c.missing.qty === 1 ? 's' : ''} quantity` : '', c.missing.inspect ? `${c.missing.inspect} to inspect` : ''].filter(Boolean);
  return `${n} repair${n === 1 ? '' : 's'} selected${c.itemized.high ? ` · ${span(c.itemized)}` : ''}${flags.length ? ` · ${flags.join(' · ')}` : ''}`;
}
const notesSummary = (w: Wizard) => [w.repairs.notes.trim() ? 'Notes added' : '', w.condition.overall !== 'Not assessed' ? `Overall: ${w.condition.overall}` : '', w.repairs.buyerNote?.text ? (w.repairs.buyerNote.reviewed ? 'Buyer note reviewed' : 'Buyer note needs review') : ''].filter(Boolean).join(' · ') || 'None added';

function repairItemsHtml(w: Wizard, c: Calc) {
  return `<p class="wz-hint">Check the areas you know need work. Choose the scope; quantities start from the property facts and can be replaced with known measurements. ${testTag(w.repairs)} <span class="muted small">Price book ${esc(w.repairs.book)}</span></p>
    <ul class="rp-list">${PRICE_BOOK.items.map((d) => {
      const it = w.repairs.items.find((x) => x.id === d.id); const l = c.lines.find((x) => x.item.id === d.id);
      const head = `<div class="rp-head"><label class="rp-check"><input type="checkbox" id="wz-item-${d.id}" data-wz-item="${d.id}"${it ? ' checked' : ''}><span>${esc(d.label)}</span></label>${l ? `<span class="rp-amt rp-${l.state}" id="wz-amt-${d.id}">${lineAmt(l)}</span>` : ''}</div>`;
      if (!it || !l) return `<li class="rp-item" data-ref="${d.ref}">${head}</li>`;
      const sc = l.scope; const def = defaultQty(sc, it, { sqft: w.repairs.sqft, baths: w.repairs.baths });
      const seg = (name: string, attr: string, opts: [string, string][], cur: string, label: string) => `<div class="rp-seg" role="radiogroup" aria-label="${esc(label)}">${opts.map(([v, t]) => `<label><input type="radio" name="${name}" id="${name}-${v}" ${attr} value="${v}"${v === cur ? ' checked' : ''}><span>${esc(t)}</span></label>`).join('')}</div>`;
      return `<li class="rp-item on" data-ref="${esc(sc.ref)}">${head}<div class="rp-detail">
        <div class="rp-controls">${d.scopes.length > 1 ? seg(`wz-scope-${d.id}`, `data-wz-scope="${d.id}"`, d.scopes.map((x) => [x.id, x.label]), sc.id, `${d.label} scope`) : `<span class="rp-scope1">${esc(sc.label)}</span>`}
          ${sc.areaPct ? seg(`wz-area-${d.id}`, `data-wz-area="${d.id}"`, [['partial', 'Partial area'], ['whole', 'Whole house']], it.area ?? 'whole', `${d.label} area`) : ''}
          ${l.unit !== 'allowance' ? `<label class="rp-qty"><span>${UNIT_TEXT[l.unit].input}</span><input type="number" min="0" step="1" inputmode="decimal" id="wz-qty-${d.id}" data-wz-qty="${d.id}" value="${it.qty ?? ''}" placeholder="${def.qty != null ? def.qty.toLocaleString() : 'Needed'}"></label>${it.qty != null ? `<button type="button" class="linkish small" data-action="wz-qty-reset" data-item="${d.id}">Use assumed${def.qty != null ? ` (${def.qty.toLocaleString()})` : ''}</button>` : ''}` : ''}
          <label class="rp-inspect"><input type="checkbox" id="wz-insp-${d.id}" data-wz-inspect="${d.id}"${it.status === 'inspect' ? ' checked' : ''}> Unknown · needs inspection</label></div>
        <p class="rp-line" id="wz-line-${d.id}">${lineHtml(l, w.repairs.tier)}</p></div></li>`;
    }).join('')}</ul>`;
}
function subHtml(w: Wizard, id: 'repairs' | 'notes', title: string, summary: string, body: string) {
  const open = w.open[id];
  return `<section class="wz-sub${open ? ' open' : ''}"><h4><button type="button" class="wz-sub-btn" data-action="wz-sub" data-sub="${id}" aria-expanded="${open}" aria-controls="wz-sub-${id}">${ICON.chevron}<span class="wz-sub-t">${title}</span><span class="wz-sub-s" id="wz-sum-${id}">${esc(summary)}</span></button></h4>
    <div class="wz-sub-body" id="wz-sub-${id}"${open ? '' : ' hidden'}>${body}</div></section>`;
}
export function estimateHtml(s: Subject, p: PropertyRecord | null, neighborhood: string | null, opts: { crm?: IntegrationState; estimator?: IntegrationState; zoneSummary: string; picks: number; offline: string | null }, stepOverride?: number) {
  const w = wizardFor(s, p);
  if (stepOverride && [1, 2, 3].includes(stepOverride)) w.step = stepOverride as 1 | 2 | 3;
  const c = calcFor(w);
  const crmNote = !opts.crm?.configured ? 'CRM not connected: facts come from RG Maps records only.' : p?.crm?.crmPropertyId ? `CRM property ${esc(p.crm.crmPropertyId)} is linked; CRM facts are not read yet, so check them against the CRM.` : 'CRM connected, but no CRM property is linked to this address.';
  const saveState = w.busy ? 'Saving…' : w.error ? `<span class="err">${esc(w.error)}</span>` : w.dirty ? 'Unsaved changes' : w.status === 'saved' ? `Saved to the property profile${p?.assessment?.savedAt ? ` ${esc(p.assessment.savedAt.slice(0, 10))}` : ''}` : w.status === 'draft' ? `Draft saved at step ${p?.assessment?.step ?? w.step}` : 'Not saved yet';
  const status = `<span class="muted small wz-save" role="status">${saveState}</span>`;
  let body = '';
  if (w.step === 1) {
    const sq = numOr(w.facts.sqft);
    body = `<section class="ws-section"><h3>Property Information</h3><p class="muted small">Prefilled from what RG Maps knows. Confirm or correct each fact; leave it blank if unknown. ${crmNote}</p>
      <div class="wz-grid">${FACT_FIELDS.map((f) => {
        const v = w.facts[f.key]; const val = v == null ? '' : String(v);
        const input = f.kind === 'type' ? `<select id="wz-f-${f.key}" data-wz-fact="${f.key}"><option value="">Unknown</option>${PROPERTY_TYPES.map((t) => `<option${t === val ? ' selected' : ''}>${t}</option>`).join('')}</select>`
          : f.kind === 'occupancy' ? `<select id="wz-f-${f.key}" data-wz-fact="${f.key}"><option value="">Unknown</option>${OCCUPANCY.map((t) => `<option${t === val ? ' selected' : ''}>${t}</option>`).join('')}</select>`
          : `<input id="wz-f-${f.key}" type="number" inputmode="decimal" data-wz-fact="${f.key}" value="${esc(val)}" placeholder="Unknown" min="${f.min}" max="${f.max}" step="${f.step}">`;
        const label = f.key === 'sqft' ? 'Finished sq ft' : f.label;
        return `<div class="wz-field${f.key === 'sqft' ? ' wz-sqft' : ''}"><label for="wz-f-${f.key}">${label} ${w.source[f.key] ? `<span class="src${w.source[f.key] === 'estimated' ? ' est' : ''}" title="Where this value came from">${esc(w.source[f.key])}</span>` : '<span class="src unknown">unknown</span>'}</label>${input}
          ${f.key === 'sqft' ? `<label class="chk small"><input type="checkbox" id="wz-sqft-est" data-wz-sqft-est${w.repairs.sqftEstimated ? ' checked' : ''}> Estimated</label>` : ''}</div>`;
      }).join('')}</div>
      <p class="wz-dep${sq ? '' : ' warn'}" id="wz-dep">${depHtml(sq, c)}</p></section>
      <div class="wz-foot"><div class="wz-actions"><button type="button" class="btn primary" data-action="wz-next">Continue</button><button type="button" class="btn secondary" data-action="wz-draft">Save draft</button>${status}</div></div>`;
  } else if (w.step === 2) {
    const r = w.repairs;
    const amt = (t: Exclude<RepairTier, 'unknown'>) => { const al = allowance(t, r.sqft, r.tier === t ? r.rule ?? undefined : undefined); return al.sized ? `${k(al.low)}–${k(al.high)}` : `from ${k(al.low)}`; };
    body = `<section class="ws-section wz-cond"><h3 class="wz-q" id="wz-q">What level of work does this property need?</h3>
      <div class="tier-pick" role="radiogroup" aria-labelledby="wz-q">${[...REPAIR_TIERS, 'unknown' as const].map((t) => `<label class="tier-opt${r.tier === t ? ' on' : ''}"><input type="radio" name="wz-tier" id="wz-tier-${t}" data-wz-tier value="${t}"${r.tier === t ? ' checked' : ''}>
        <span class="tier-top"><strong>${esc(tierLabel(t))}</strong>${t === 'unknown' ? '' : `<span class="tier-amt">${amt(t)}</span>`}</span><span class="tier-desc">${esc(t === 'unknown' ? 'No one has assessed the work yet. The estimate inputs will say so.' : PRICE_BOOK.tiers[t].desc)}</span></label>`).join('')}</div>
      <p class="muted small tier-note">${r.sqft ? `Allowances at ${r.sqft.toLocaleString()} sq ft${r.sqftEstimated ? ' (estimated)' : ''}.` : 'Square footage unknown: allowances show the minimum. Add it in Property Information.'} ${testTag(r)}</p>
      <div id="wz-suggest">${suggestHtml(w, c)}</div>
      <div class="wz-subs">${subHtml(w, 'repairs', 'Known repairs', repairsSummary(c), repairItemsHtml(w, c))}
        ${subHtml(w, 'notes', 'Condition notes', notesSummary(w), `<div class="wz-field"><label for="wz-overall">Overall condition</label><select id="wz-overall" data-wz-cond="overall">${OVERALL.map((o) => `<option${o === w.condition.overall ? ' selected' : ''}>${o}</option>`).join('')}</select></div>
          <div class="wz-field"><label for="wz-notes">Observations, unknowns and questions to verify at the walkthrough</label><textarea id="wz-notes" rows="4" data-wz-cond="notes" placeholder="What you saw or were told, and by whom; what to check on site">${esc(r.notes)}</textarea><p class="muted small">Internal only. Never shared with buyers or sellers.</p></div>
          ${buyerNoteHtml(w)}`)}</div></section>
      <div class="wz-foot"><div id="wz-calc">${rangeHtml(w, c)}</div><div class="wz-actions"><button type="button" class="btn secondary" data-action="wz-prev">← Back</button><button type="button" class="btn primary" data-action="wz-next">Continue</button><button type="button" class="btn quiet" data-action="wz-draft">Save draft</button>${status}</div></div>`;
  } else {
    const r = w.repairs;
    const row = (label: string, value: string, step: number) => `<tr><th scope="row">${label}</th><td>${value}</td><td><button type="button" class="linkish" data-action="wz-step" data-step="${step}" aria-label="Edit ${esc(label)}">Edit</button></td></tr>`;
    const gens = p ? genEstimates(p.id) : [];
    const est = opts.estimator;
    const coverText = (k2: string) => { const [id, sc, ar] = k2.split(':'); const d = findItem(id); const scope = d?.scopes.find((x) => x.id === sc); return `${d?.label ?? id}${scope ? ` (${scope.label.toLowerCase()}${ar ? `, ${ar}` : ''})` : ''}`; };
    const assumptions = [
      ...(r.sqft ? [`Finished sq ft ${r.sqft.toLocaleString()}${r.sqftEstimated ? ' (estimated by staff)' : ''}.`] : ['Square footage unknown: the tier allowance uses the rule minimum.']),
      ...c.lines.filter((l) => l.qtySource === 'assumed').map((l) => `${l.def.label} (${l.scope.label.toLowerCase()}): ${l.qty?.toLocaleString()} ${UNIT_TEXT[l.unit].many}, from ${l.assumption.charAt(0).toLowerCase()}${l.assumption.slice(1)}.`),
      ...(c.allowance && r.tier !== 'unknown' ? [`${tierLabel(r.tier)} allowance ${span(c.allowance)} includes: ${(r.rule?.covers ?? PRICE_BOOK.tiers[r.tier].covers).map(coverText).join(', ')}.`] : []),
    ];
    const sg = c.suggestion;
    body = `<section class="ws-section"><h3>Review & Generate</h3><p class="muted small">These are the inputs the estimator will use.</p>
      <table class="wz-review"><tbody>${FACT_FIELDS.map((f) => row(f.key === 'sqft' ? 'Finished sq ft' : f.label, `${fmtFact(f, w.facts[f.key])}${f.key === 'sqft' && r.sqftEstimated && w.facts.sqft != null ? ' <span class="src est">estimated</span>' : ''}`, 1)).join('')}
        ${row('Rehab level', r.tier === 'unknown' ? '<span class="miss">Not assessed</span>' : esc(tierLabel(r.tier)), 2)}
        ${sg ? row('Suggested level', `${esc(tierLabel(sg.tier))}${r.kept?.suggested === sg.tier && r.kept.tier === r.tier ? ' <span class="muted">(staff kept the selected level)</span>' : ''}<br><span class="muted small">${sg.reasons.map(esc).join(' ')}</span>`, 2) : ''}
        ${r.decision ? row('Level decision', `${r.decision.choice === 'kept' ? `Kept ${esc(tierLabel(r.decision.selected))} over ${esc(tierLabel(r.decision.recommended))}: “${esc(r.decision.reason ?? '')}”` : `Changed to ${esc(tierLabel(r.decision.selected))} on the recommendation`}<br><span class="muted small">${r.decision.by ? `${esc(r.decision.by)} · ${esc(fmtWhen(r.decision.at))}` : 'Saved with the next save'}${r.dismissed ? ' · recommendation hidden for this estimate' : ''}</span>`, 2) : ''}
        ${row('Overall condition', esc(w.condition.overall), 2)}${row('Condition notes', r.notes ? esc(r.notes) : '<span class="miss">None</span>', 2)}${row('Buyer condition note', r.buyerNote?.text ? `${esc(r.buyerNote.text)}<br><span class="tag ${r.buyerNote.reviewed ? 'approved' : 'review'}">${r.buyerNote.reviewed ? 'Reviewed for sharing' : 'Not reviewed: not shared'}</span>` : '<span class="miss">None</span>', 2)}
        <tr><th scope="row">Zone pricing guidance</th><td colspan="2">${opts.zoneSummary}</td></tr><tr><th scope="row">Comps selected</th><td colspan="2">${opts.picks}</td></tr></tbody></table>
      <h4>Known repairs</h4>${c.lines.length ? `<div class="table-scroll"><table class="wz-review rp-review"><thead><tr><th scope="col">Repair</th><th scope="col">Quantity and price basis</th><th scope="col">Cost</th></tr></thead><tbody>${c.lines.map((l) => `<tr><th scope="row">${esc(l.def.label)}<br><span class="muted small">${esc(l.scope.label)}${l.item.area ? ` · ${l.item.area === 'whole' ? 'whole house' : 'partial area'}` : ''}</span></th><td>${esc(l.basis)}${l.qtySource === 'assumed' ? `<br><span class="muted small">${esc(l.assumption)}</span>` : l.qtySource === 'entered' ? '<br><span class="muted small">Entered measurement</span>' : ''}</td><td>${l.state === 'priced' ? span(l) : l.state === 'covered' ? `<span class="muted">${span(l)}</span><br><span class="tag approved">In allowance</span>` : `<span class="tag ${l.state === 'inspect' ? 'draft' : 'review'}">${lineAmt(l)}</span>`}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">None recorded.</p>'}
      <h4>Assumptions</h4><ul class="wz-assume">${assumptions.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      <div class="wz-total">${rangeHtml(w, c)}<p class="muted small">Price book ${esc(r.book)}${r.bookStatus === 'test' ? ' · test rates, not RG-approved pricing' : ''}.</p></div></section>
      <div class="wz-actions"><button type="button" class="btn secondary" data-action="wz-prev">← Back</button><button type="button" class="btn ${w.status === 'saved' && !w.dirty ? 'secondary' : 'primary'}" data-action="wz-save"${opts.offline ? ' disabled' : ''}>${w.status === 'saved' && !w.dirty ? 'Saved to profile' : 'Save assessment'}</button>${status}</div>
      <section class="ws-section wz-generate"><h3>Generate estimate</h3>
        ${est?.configured ? `<p class="muted small">Uses the saved assessment above, including the working repair range ${c.range ? span(c.range) : '(none)'}. The result is saved to this property's history as a generated estimate. It is not an offer made to a seller.</p><button type="button" class="btn primary" data-action="wz-generate"${opts.offline ? ' disabled' : ''}>Generate Offer Estimate</button>`
          : `<p class="notice" role="status"><strong>Estimator not connected.</strong> Save the assessment now; it reopens with the same repairs and pricing. Generation becomes available once the Offer Estimator is connected${est?.needs ? ` (needs ${esc(est.needs)})` : ''}; the reviewed repair range will be passed to it.</p><button type="button" class="btn primary" disabled aria-disabled="true">Generate Offer Estimate</button>`}
        ${gens.length ? `<h4>Generated estimates <span class="muted small">(not offers made to sellers)</span></h4><ul class="gen-list">${gens.slice().reverse().map((e) => `<li><strong>${k(e.result?.low ?? 0)}–${k(e.result?.high ?? 0)}</strong> <span class="muted small">${esc(e.createdAt.slice(0, 16).replace('T', ' '))} · ${esc(e.createdBy)}${e.result?.basis ? ` · ${esc(e.result.basis)}` : ''}</span></li>`).join('')}</ul>` : ''}</section>`;
  }
  return `${wsHead(s, 'estimate', zoneLine(s, neighborhood))}${stepper(w)}${body}`;
}
const depHtml = (sq: number | null, c: Calc) => `${sq ? '' : '<strong>Square footage is not on file.</strong> Enter an estimate and tick Estimated. '}Finished sq ft sizes the rehab tier allowance, paint and flooring areas, roof area, and per-sq-ft repairs (major electrical, repipe).${c.sqftUsers.length ? ` In this estimate: ${esc(c.sqftUsers.join(', '))}.` : ''}`;
const buyerNoteState = (w: Wizard) => { const b = w.repairs.buyerNote; if (!b?.text) return 'No buyer note. Buyer Comp Reports show no condition note for this property.'; if (!b.reviewed) return '<span class="tag review">Not reviewed</span> Not shared until someone reviews it.'; return `<span class="tag approved">Reviewed for sharing</span>${b.reviewedBy ? ` ${esc(b.reviewedBy)} · ${esc(fmtWhen(b.reviewedAt))}` : ' Saved with the next save.'}`; };
function buyerNoteHtml(w: Wizard) {
  const b = w.repairs.buyerNote;
  return `<div class="wz-field wz-buyer"><label for="wz-buyer-note">Condition note for buyers</label>
    <textarea id="wz-buyer-note" rows="3" data-wz-buyer="text" placeholder="What a buyer should know about the condition, in plain words. No prices, codes or contact details.">${esc(b?.text ?? '')}</textarea>
    <label class="chk"><input type="checkbox" id="wz-buyer-ok" data-wz-buyer="reviewed"${b?.reviewed ? ' checked' : ''}${b?.text ? '' : ' disabled'}> Reviewed: OK to share in Buyer Comp Reports</label>
    <p class="muted small" id="wz-buyer-st" aria-live="polite">${buyerNoteState(w)}</p>
    <p class="muted small">Separate from the internal notes. Links, phone numbers, emails and access codes are removed from what buyers see.</p></div>`;
}
function patchDep(w: Wizard) { const el = document.getElementById('wz-dep'); if (!el) return; const sq = numOr(w.facts.sqft); el.innerHTML = depHtml(sq, calcFor(w)); el.classList.toggle('warn', !sq); }
/** Refresh the calculated parts of Condition & Repairs in place (typing a quantity never re-renders the panel). */
function patchCalc(w: Wizard) {
  const c = calcFor(w);
  const set = (id: string, html: string) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  set('wz-calc', rangeHtml(w, c)); set('wz-suggest', suggestHtml(w, c)); set('wz-sum-repairs', esc(repairsSummary(c))); set('wz-sum-notes', esc(notesSummary(w)));
  for (const l of c.lines) { set(`wz-line-${l.item.id}`, lineHtml(l, w.repairs.tier)); const a = document.getElementById(`wz-amt-${l.item.id}`); if (a) { a.textContent = lineAmt(l); a.className = `rp-amt rp-${l.state}`; } }
}
const zoneTierOf = (t: RepairTier): Condition['rehab'] => (t === 'unknown' ? 'unknown' : PRICE_BOOK.tiers[t].zoneTier);
/** Read the wizard inputs on screen into its state. Typing never re-renders; choices that change the layout do. */
export function wizardChange(t: HTMLInputElement, live = false): boolean {
  const s = H.subject(); if (!s) return false;
  const w = wizardFor(s, H.property());
  const touch = () => { w.dirty = true; w.error = ''; };
  const itemOf = (id: string) => w.repairs.items.find((x) => x.id === id);
  if (t.dataset.wzFact) {
    if (live) return false;
    const f = FACT_FIELDS.find((x) => x.key === t.dataset.wzFact)!; const raw = t.value.trim();
    w.facts[f.key] = raw === '' ? null : f.kind === 'number' ? Number(raw) : raw; w.source[f.key] = raw === '' ? '' : f.key === 'sqft' && w.repairs.sqftEstimated ? 'estimated' : 'staff'; touch();
    if (f.key === 'sqft') patchDep(w);
    return true;
  }
  if (t.dataset.wzBuyer === 'text') {
    const txt = t.value; const was = w.repairs.buyerNote;
    w.repairs.buyerNote = txt.trim() ? { text: txt, reviewed: was?.text === txt ? !!was?.reviewed : false } : null; touch();
    const ok = document.getElementById('wz-buyer-ok') as HTMLInputElement | null; if (ok) { ok.checked = !!w.repairs.buyerNote?.reviewed; ok.disabled = !w.repairs.buyerNote; }
    const st = document.getElementById('wz-buyer-st'); if (st) st.innerHTML = buyerNoteState(w);
    const el = document.getElementById('wz-sum-notes'); if (el) el.textContent = notesSummary(w); return true;
  }
  if (t.dataset.wzBuyer === 'reviewed') {
    if (w.repairs.buyerNote) w.repairs.buyerNote = { text: w.repairs.buyerNote.text, reviewed: t.checked }; touch();
    const st = document.getElementById('wz-buyer-st'); if (st) st.innerHTML = buyerNoteState(w);
    const el = document.getElementById('wz-sum-notes'); if (el) el.textContent = notesSummary(w); return true;
  }
  if (live && !t.dataset.wzQty && t.dataset.wzCond !== 'notes') return false;
  if (t.matches('[data-wz-sqft-est]')) { w.repairs.sqftEstimated = t.checked; if (w.facts.sqft != null) w.source.sqft = t.checked ? 'estimated' : 'staff'; touch(); H.rerender(); return true; }
  if (t.matches('[data-wz-tier]')) { const v = t.value as RepairTier; applyTier(w, v); w.repairs.kept = null; touch(); H.rerender(); return true; }
  if (t.dataset.wzCond) {
    const key = t.dataset.wzCond as 'overall' | 'notes';
    if (key === 'notes') { w.repairs.notes = t.value; w.condition.notes = t.value; } else { w.condition.overall = t.value; w.repairs.overall = t.value; }
    touch(); const el = document.getElementById('wz-sum-notes'); if (el) el.textContent = notesSummary(w); return true;
  }
  if (t.dataset.wzItem) {
    const id = t.dataset.wzItem; const d = findItem(id)!;
    if (t.checked && !itemOf(id)) w.repairs.items.push({ id, scope: d.scopes[0].id, area: d.area ? 'whole' : undefined, qty: null, status: 'known' });
    if (!t.checked) w.repairs.items = w.repairs.items.filter((x) => x.id !== id);
    w.repairs.items.sort((a, b) => PRICE_BOOK.items.findIndex((x) => x.id === a.id) - PRICE_BOOK.items.findIndex((x) => x.id === b.id));
    syncConditionRepairs(w); touch(); H.rerender(); return true;
  }
  if (t.dataset.wzScope) { const it = itemOf(t.dataset.wzScope); if (it) { it.scope = t.value; delete it.price; delete it.unit; delete it.ref; it.qty = null; } touch(); H.rerender(); return true; }
  if (t.dataset.wzArea) { const it = itemOf(t.dataset.wzArea); if (it) it.area = t.value as 'whole' | 'partial'; touch(); H.rerender(); return true; }
  if (t.dataset.wzInspect) { const it = itemOf(t.dataset.wzInspect); if (it) it.status = t.checked ? 'inspect' : 'known'; touch(); H.rerender(); return true; }
  if (t.dataset.wzQty) { const it = itemOf(t.dataset.wzQty); if (it) { const raw = t.value.trim(); const n = Number(raw); it.qty = raw === '' || !Number.isFinite(n) || n < 0 ? null : n; } touch(); patchCalc(w); return true; }
  return false;
}
function syncConditionRepairs(w: Wizard) { w.condition.repairs = w.repairs.items.map((it) => findItem(it.id)?.label ?? it.id); }
function validate(w: Wizard): string | null {
  for (const f of FACT_FIELDS) { const v = w.facts[f.key]; if (f.kind === 'number' && v != null && (!Number.isFinite(Number(v)) || Number(v) < f.min! || Number(v) > f.max!)) return `${f.label} must be between ${f.min!.toLocaleString()} and ${f.max!.toLocaleString()}, or blank if unknown.`; }
  return null;
}
async function persist(final: boolean): Promise<boolean> {
  const s = H.subject(); if (!s) return false;
  const w = wizardFor(s, H.property());
  const bad = validate(w); if (bad) { w.error = bad; H.rerender(); return false; }
  w.busy = true; w.error = ''; H.rerender();
  try {
    const prop = await H.ensureProperty(); if (!prop) throw new Error('The property could not be saved.');
    calcFor(w); syncConditionRepairs(w);
    const repairs = { ...snapshot(w.repairs), opportunityId: prop.crm?.crmOpportunityId ?? null };
    const condition = { ...w.condition, rehab: zoneTierOf(w.repairs.tier), level: w.repairs.tier, notes: w.repairs.notes, overall: w.condition.overall };
    const rec = await apiPost<PropertyRecord>(`/api/properties/${encodeURIComponent(prop.id)}/assessment`, { facts: w.facts, condition, repairs, step: w.step, final });
    const i = H.store.properties.findIndex((p) => p.id === rec.id); if (i >= 0) H.store.properties[i] = rec; else H.store.properties.push(rec);
    if (rec.assessment?.repairs) w.repairs = JSON.parse(JSON.stringify(rec.assessment.repairs));
    w.status = final ? 'saved' : w.status === 'saved' ? 'saved' : 'draft'; w.dirty = false;
    if (final) { for (const f of FACT_FIELDS) if (w.facts[f.key] != null) w.source[f.key] = f.key === 'sqft' && w.repairs.sqftEstimated ? 'estimated' : 'confirmed'; H.applyAssessment(rec); }
    return true;
  } catch (e) { w.error = `Not saved: ${(e as Error).message}`; return false; }
  finally { w.busy = false; H.rerender(); }
}
export function wizardAction(el: HTMLElement): boolean {
  const s = H.subject(); if (!s) return false;
  const a = el.dataset.action; if (!a?.startsWith('wz-')) return false;
  const w = wizardFor(s, H.property());
  const focus = (sel: string) => (document.querySelector(sel) as HTMLElement | null)?.focus({ preventScroll: true });
  switch (a) {
    case 'wz-step': { const to = Number(el.dataset.step) as 1 | 2 | 3; const go = () => { w.step = to; H.rerender(); focus('.wz-steps [aria-current] button'); }; if (to === 3 && w.step === 2) gated(w, go); else go(); return true; }
    case 'wz-prev': w.step = Math.max(1, w.step - 1) as 1 | 2 | 3; H.rerender(); focus('.wz-steps [aria-current] button'); return true;
    case 'wz-next': { const go = () => { const to = Math.min(3, w.step + 1) as 1 | 2 | 3; w.step = to; void persist(false).then((ok) => { if (!ok) { w.step = (to - 1) as 1 | 2; H.rerender(); } else { H.toast(`Draft saved. Step ${to} of 3: ${STEP_NAMES[to - 1]}.`); focus('.wz-steps [aria-current] button'); } }); }; if (w.step === 2) gated(w, go); else go(); return true; }
    case 'wz-draft': void persist(false).then((ok) => { if (ok) H.toast('Estimate draft saved to the property. You can leave and come back.'); }); return true;
    case 'wz-save': gated(w, () => void persist(true).then((ok) => { if (ok) H.toast('Assessment saved to the shared property profile, with its repairs and pricing.'); })); return true;
    case 'wz-sub': { const id = el.dataset.sub as 'repairs' | 'notes'; w.open[id] = !w.open[id]; H.rerender(); focus(`[data-action="wz-sub"][data-sub="${id}"]`); return true; }
    case 'wz-accept': { const c = calcFor(w); const t = el.dataset.toTier as RepairTier; if (c.suggestion) w.repairs.decision = { selected: t, recommended: c.suggestion.tier, choice: 'changed', reason: null, evidence: c.suggestion.reasons, sig: evidenceSig(w.repairs, c) }; w.repairs.dismissed = null; w.repairs.kept = null; applyTier(w, t); H.rerender(); focus(`#wz-tier-${t}`); H.toast(`Rehab level changed to ${tierLabel(t)}.`); return true; }
    case 'wz-keep': { const c = calcFor(w); if (c.suggestion) decisionDialog(w, { tier: c.suggestion.tier, reasons: c.suggestion.reasons, sig: evidenceSig(w.repairs, c) }, null, true); return true; }
    case 'wz-unkeep': w.repairs.kept = null; w.repairs.dismissed = null; if (w.repairs.decision?.choice === 'kept') w.repairs.decision = { ...w.repairs.decision, sig: '' }; w.dirty = true; H.rerender(); focus('[data-action="wz-keep"]'); return true;
    case 'wz-qty-reset': { const it = w.repairs.items.find((x) => x.id === el.dataset.item); if (it) it.qty = null; w.dirty = true; H.rerender(); focus(`#wz-qty-${el.dataset.item}`); return true; }
    case 'wz-generate': gated(w, () => void (async () => {
      if (w.dirty || w.status !== 'saved') { if (!(await persist(true))) return; }
      const p = H.property(); if (!p) return;
      try {
        const rec = await apiPost<EstimateRecord>(`/api/properties/${encodeURIComponent(p.id)}/estimate`, { zone: H.zoneInputs(w.condition.rehab === 'unknown' ? null : w.condition.rehab) });
        H.store.estimates.push(rec); await H.reload('properties', 'estimates'); H.rerender();
        H.toast(`Estimate generated: ${k(rec.result?.low ?? 0)}–${k(rec.result?.high ?? 0)}. Saved to the property history (not an offer).`);
      } catch (e) { w.error = (e as Error).message; H.rerender(); H.toast((e as Error).message, true); }
    })()); return true;
  }
  return false;
}
// ---------------------------------------------------------------- Offer Zone (pricing guidance by rehab level)
export interface TierRow { tier: Tier; text: string; status: 'Approved' | 'Draft' | 'No zone range' }
export function zoneViewHtml(s: Subject, neighborhood: string | null, rows: TierRow[], preview: Tier, assessed: Tier | null, approvalBadge: string, guidance: string, extra: string, original = '') {
  return `${wsHead(s, 'zone', zoneLine(s, neighborhood))}${original}
    <section class="ws-section"><h3>${s.zoneName ? `${esc(s.zoneName)} Offer Zone` : 'Outside the mapped Offer Zones'} ${approvalBadge}</h3>
      <p class="muted small">${s.zoneZip ? `ZIP ${esc(s.zoneZip)}. The zone boundary is outlined on the map. <button type="button" class="linkish" data-action="ws-zone-frame">Frame the zone</button>` : 'This address is outside every mapped Offer Zone, so no zone range applies.'}</p>
      <h4>Zone pricing guidance</h4>
      <p class="muted small">A zone range covers the whole area at a rehab level. It is not this property’s offer. Previewing a level here does not change the property’s saved rehab assessment${assessed ? ` (${TIER_LABEL[assessed]})` : ' (not assessed)'}.</p>
      <table class="tier-table"><thead><tr><th scope="col">Rehab level</th><th scope="col">Zone pricing guidance</th><th scope="col">Status</th></tr></thead><tbody>
        ${rows.map((r) => `<tr class="${r.tier === preview ? 'on' : ''}"><th scope="row"><button type="button" role="radio" class="linkish" data-zone-preview="${r.tier}" aria-checked="${r.tier === preview}">${TIER_LABEL[r.tier]}</button>${r.tier === assessed ? ' <span class="tag approved" title="The rehab level saved for this property">This property</span>' : ''}</th><td>${esc(r.text)}</td><td><span class="tag ${r.status === 'Approved' ? 'approved' : r.status === 'Draft' ? 'draft' : 'review'}">${r.status}</span></td></tr>`).join('')}</tbody></table>
    </section>
    ${guidance}${extra}`;
}

// ---------------------------------------------------------------- Property Profile and cash buyers
let buyerCache: { propertyId: string; at: number; res: BuyerResult } | null = null;
interface BuyerMatch { id: string; name: string; url: string | null; label: 'Potential match' | 'Confirmed interest'; interest: { at: string | null; note: string | null } | null; matched: string[]; unknown: string[]; missed: string[] }
interface BuyerResult { available: boolean; reason?: string; fixture?: boolean; matches: BuyerMatch[]; error?: string }
export function profileHtml(s: Subject, p: PropertyRecord | null, neighborhood: string | null, o: { offers: OfferRecord[]; lists: { id: string; name: string; next: string | null }[]; recordTypes: string; photos: string; attachments: string; crm?: IntegrationState; buyers?: { available: boolean; reason?: string }; offline: string | null }) {
  const d = (s.details ?? {}) as Record<string, unknown>; const c = p?.condition;
  const gens = p ? genEstimates(p.id) : [];
  const logged = o.offers.filter((x) => x.status !== 'draft'); const drafts = o.offers.filter((x) => x.status === 'draft');
  const sync = p?.crmSync;
  const crmLine = !o.crm?.configured ? 'CRM not connected. Saved facts are in RG Maps and sync once the CRM is connected.' : sync ? `CRM: ${esc(sync.status.replace(/-/g, ' '))} · ${esc(sync.detail)}` : 'CRM connected. Facts sync when the assessment is saved.';
  const buyers = buyerCache && p && buyerCache.propertyId === p.id ? buyerCache.res : null;
  return `${wsHead(s, 'profile', zoneLine(s, neighborhood))}
    <section class="ws-section"><h3>Saved facts</h3>
      <dl class="pf-facts">${FACT_FIELDS.map((f) => `<div><dt>${f.label}</dt><dd>${fmtFact(f, d[f.key])}${d[f.key] != null && d[f.key] !== '' && s.detailSource?.[f.key] ? ` <span class="src">${esc(s.detailSource[f.key])}</span>` : ''}</dd></div>`).join('')}
        <div><dt>ZIP</dt><dd>${esc(s.zip ?? 'Unknown')}</dd></div><div><dt>Record</dt><dd>${esc(o.recordTypes)}</dd></div></dl>
      <p class="rv-actions"><button type="button" class="btn ghost" data-action="edit-property"${o.offline ? ' disabled' : ''}>Edit facts</button></p></section>
    <section class="ws-section"><h3>Condition</h3>
      ${c ? `<dl class="pf-facts"><div><dt>Overall</dt><dd>${esc(c.overall)}</dd></div><div><dt>Rehab level</dt><dd>${(c.level ?? c.rehab) === 'unknown' ? '<span class="miss">Not assessed</span>' : esc(tierLabel((c.level ?? c.rehab) as RepairTier))}</dd></div>${p?.assessment?.repairs?.range ? `<div><dt>Working repairs</dt><dd>${money(p.assessment.repairs.range.low)}–${money(p.assessment.repairs.range.high)}${p.assessment.repairs.bookStatus === 'test' ? ' <span class="tag draft">Test rates</span>' : ''}</dd></div>` : ''}<div class="wide"><dt>Known repairs</dt><dd>${c.repairs.length ? esc(c.repairs.join(', ')) : '<span class="miss">None recorded</span>'}</dd></div>${c.notes ? `<div class="wide"><dt>Notes</dt><dd>${esc(c.notes)}</dd></div>` : ''}</dl>`
        : `<p class="muted small">${p?.assessment ? `Assessment draft at step ${p.assessment.step} of 3, not saved to the profile yet.` : 'No condition assessment yet.'}</p>`}
      <p class="rv-actions"><button type="button" class="btn ghost" data-action="ws-estimate" data-step="2"${o.offline ? ' disabled' : ''}>${c ? 'Edit condition' : 'Assess condition'}</button></p>
      <p class="muted small">${crmLine}</p></section>
    <section class="ws-section"><h3>Generated estimates <span class="muted small">(not offers)</span></h3>${gens.length ? `<ul class="gen-list">${gens.slice().reverse().map((e) => `<li><strong>${k(e.result?.low ?? 0)}–${k(e.result?.high ?? 0)}</strong> <span class="muted small">${esc(e.createdAt.slice(0, 10))} · ${esc(e.createdBy)}</span></li>`).join('')}</ul>` : '<p class="muted small">None yet.</p>'}
      <h3>Offers made to the seller</h3>${logged.length ? `<ul class="gen-list">${logged.map((x) => `<li><button type="button" class="linkish" data-action="offer-open" data-offer="${esc(x.id)}">${esc(OFFER_STATUS_LABEL[x.status] ?? x.status)} ${x.amount != null ? money(x.amount) : '(no amount)'}</button> <span class="muted small">${esc(x.updatedAt.slice(0, 10))} · ${esc(x.createdBy)}</span></li>`).join('')}</ul>` : '<p class="muted small">No offers logged.</p>'}
      ${drafts.length ? `<p class="small"><button type="button" class="linkish" data-action="draft-offer">Draft offer${drafts.length > 1 ? `s (${drafts.length})` : ''} not sent · review</button></p>` : ''}</section>
    <section class="ws-section"><h3>Lists</h3>${o.lists.length ? `<ul class="gen-list">${o.lists.map((l) => `<li><button type="button" class="linkish" data-action="open-list" data-list="${esc(l.id)}">${esc(l.name)}</button>${l.next ? ` <span class="muted small">· next step ${esc(l.next)}</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted small">Not on a list.</p>'}</section>
    ${o.buyers?.available ? `<section class="ws-section" id="ws-buyers"><h3>Cash buyers</h3>
      <p class="muted small">Matches against buyer criteria in the CRM. Viewing matches does not contact anyone.</p>
      ${!p ? '<p class="muted small">Save the property (Save to List or Generate Offer Estimate) to match buyers.</p>' : `<button type="button" class="btn ghost" data-action="ws-buyers">${buyers ? 'Refresh matches' : 'Match Cash Buyers'}</button>`}
      ${buyers ? buyersHtml(buyers) : ''}</section>` : `<p class="muted small">Cash buyer matching: ${esc(o.buyers?.reason ?? 'unavailable')}</p>`}
    ${o.photos}${o.attachments}`;
}
function buyersHtml(r: BuyerResult) {
  if (r.error) return `<p class="notice err">${esc(r.error)}</p>`;
  if (!r.available) return `<p class="muted small">${esc(r.reason ?? 'Buyer data unavailable.')}</p>`;
  if (!r.matches.length) return '<p class="muted small">No buyer criteria match this property.</p>';
  return `${r.fixture ? '<p class="small"><span class="tag draft">Test data</span> Fixture buyers, not real CRM records.</p>' : ''}<ul class="buyer-list">${r.matches.map((b) => `<li class="buyer ${b.label === 'Confirmed interest' ? 'confirmed' : 'potential'}"><div class="b-top"><strong>${esc(b.name)}</strong> <span class="tag ${b.label === 'Confirmed interest' ? 'approved' : 'draft'}">${b.label}</span>${b.url ? ` <a href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">CRM buyer profile</a>` : ''}</div>
    ${b.interest ? `<p class="small">Interest recorded${b.interest.at ? ` ${esc(b.interest.at)}` : ''}${b.interest.note ? `: ${esc(b.interest.note)}` : ''}</p>` : ''}
    ${b.matched.length ? `<p class="small"><span class="rv-k">Why:</span> ${esc(b.matched.join(' · '))}</p>` : ''}${b.unknown.length ? `<p class="small muted"><span class="rv-k">Unknown:</span> ${esc(b.unknown.join(' · '))}</p>` : ''}${b.missed.length ? `<p class="small muted"><span class="rv-k">Does not fit:</span> ${esc(b.missed.join(' · '))}</p>` : ''}</li>`).join('')}</ul>`;
}
export async function loadBuyers(p: PropertyRecord, zoneName: string | null, nbh: string | null) {
  try { const r = await apiGet<BuyerResult>(`/api/buyers/match?propertyId=${encodeURIComponent(p.id)}${zoneName ? `&zone=${encodeURIComponent(zoneName)}` : ''}${nbh ? `&nbh=${encodeURIComponent(nbh)}` : ''}`); buyerCache = { propertyId: p.id, at: Date.now(), res: r }; }
  catch (e) { buyerCache = { propertyId: p.id, at: Date.now(), res: { available: true, matches: [], error: `Buyer matches could not be loaded: ${(e as Error).message}` } }; }
}
