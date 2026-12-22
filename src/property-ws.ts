// Property workspace, one task at a time. Selecting a searched property or a pin opens a compact
// overview (address, Offer Zone, status) with six actions; each opens its own view with the address
// kept on screen and a Back to Property action:
//   Generate Offer Estimate → guided 3-step assessment (facts, condition, review and generate)
//   View Offer Zone         → zone boundary, rehab-based ranges, evidence, approval status
//   Find / Continue Comps   → nearby comps, filters, Quick Compare, report actions
//   View Property Profile   → saved facts, condition, sources, lists, estimates, offers, cash buyers
//   Log Offer · Save to List → their dialogs.
// Map position, comp selection and saved estimate progress are kept between views.
import { esc, k, money, TIER_LABEL, TIERS, type Tier } from './data';
import { apiGet, apiPost, type PropertyRecord, type EstimateRecord, type OfferRecord, type Condition, type IntegrationState, type StoreState } from './api';
import type { Subject } from './compset';
import { REHAB_HELP, PROPERTY_TYPES } from './workspace';
import { REPAIR } from './guidance';
import { OFFER_STATUS_LABEL } from './history';
import { ICON } from './icons';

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
  toast: (m: string, bad?: boolean) => void;
  reload: (...cols: string[]) => Promise<void>;
  /** Zone pricing guidance for a rehab level, as plain values for the estimator inputs. */
  zoneInputs: (tier: Tier | null) => Record<string, unknown> | null;
}
let H: PwHost;
export function initPropertyWs(h: PwHost) { H = h; }

// ---------------------------------------------------------------- shared head
export function wsHead(s: Subject, view: WsView, sub: string) {
  return `<div class="panel-head ws-head"><span class="subject-badge" aria-hidden="true">S</span>
      <div><p class="ws-crumb">${view === 'overview' ? 'Property' : esc(WS_VIEW_LABEL[view])}</p><h2>${esc(s.label)}</h2><p class="muted">${sub}</p></div></div>
    ${view === 'overview' ? '' : `<button type="button" class="btn ghost back-prop" data-action="ws-back">← Back to Property</button>`}`;
}
export function zoneLine(s: Subject, neighborhood: string | null) {
  return `${s.zoneName ? `${esc(s.zoneName)} Offer Zone` : 'Outside the mapped Offer Zones'}${neighborhood ? ` · ${esc(neighborhood)}` : ''}`;
}

// ---------------------------------------------------------------- overview
export interface OverviewCtx {
  subject: Subject; property: PropertyRecord | null; neighborhood: string | null; zoneStatus: string; picks: number; lists: { id: string; name: string }[];
  milestones: string[]; drafts: number; listNav: string; oppBar: string; offline: string | null; estimator?: IntegrationState;
}
export function overviewHtml(x: OverviewCtx) {
  const s = x.subject; const p = x.property; const a = p?.assessment;
  const facts = FACT_FIELDS.filter((f) => s.details?.[f.key] != null && s.details?.[f.key] !== '').length;
  const status: string[] = [];
  if (x.picks) status.push(`${x.picks} comp${x.picks === 1 ? '' : 's'} selected`);
  if (a) status.push(a.status === 'saved' ? 'Assessment saved' : `Estimate draft · step ${a.step} of 3`);
  const est = p ? genEstimates(p.id).pop() : null; if (est?.result) status.push(`Estimate ${k(est.result.low ?? 0)}–${k(est.result.high ?? 0)}`);
  for (const m of x.milestones) if (!/comps? picked|^Saved$/.test(m)) status.push(m);
  const off = x.offline ? ' disabled' : '';
  const tile = (action: string, title: string, sub: string, extra = '', icon = '') => `<button type="button" class="ws-tile" data-action="${action}"${extra}><span class="t">${icon}${esc(title)}</span><span class="s">${sub}</span></button>`;
  return `${wsHead(s, 'overview', zoneLine(s, x.neighborhood))}
    ${x.listNav}
    <p class="ws-status" aria-label="Status">${status.length ? status.map((m) => `<span class="ms">${esc(m)}</span>`).join('') : '<span class="muted small">Nothing saved for this property yet.</span>'}
      ${x.lists.map((l) => `<button type="button" class="chip" data-action="open-list" data-list="${esc(l.id)}">Saved to ${esc(l.name)}</button>`).join('')}</p>
    ${x.offline ? `<p class="notice warn">${esc(x.offline)}</p>` : ''}
    <div class="ws-tiles" role="group" aria-label="Property actions">
      ${tile('ws-estimate', 'Generate Offer Estimate', a ? (a.status === 'saved' ? 'Assessment saved · review or generate' : `Continue at step ${a.step} of 3`) : 'Confirm facts and condition', off)}
      ${tile('ws-zone', 'View Offer Zone', esc(s.zoneName ? `${s.zoneName} · ${x.zoneStatus}` : 'Outside the mapped zones'))}
      ${tile('ws-comps', x.picks ? 'Continue Comps' : 'Find Comps', x.picks ? `${x.picks} comp${x.picks === 1 ? '' : 's'} selected` : 'Nearby sales and listings')}
      ${tile('ws-profile', 'View Property Profile', `${facts} of ${FACT_FIELDS.length} facts known${p?.condition ? ` · ${esc(p.condition.overall)}` : ''}`)}
      ${tile('log-offer', 'Log Offer', 'Record an offer made to a seller', off)}
      ${tile('save-to-list', 'Save to List', x.lists.length ? `On ${x.lists.length} list${x.lists.length === 1 ? '' : 's'}` : 'Personal or team list', off, ICON.save)}
    </div>
    ${x.oppBar}
    <p class="ws-secondary">${x.drafts ? `<button type="button" class="linkish" data-action="draft-offer">Review draft offer${x.drafts > 1 ? `s (${x.drafts})` : ''}</button> · ` : x.offline ? '' : '<button type="button" class="linkish" data-action="draft-offer" title="An internal draft, not sent to the seller">Draft an offer</button> · '}<button type="button" class="linkish" data-action="subject-clear">Clear property</button></p>`;
}

// ---------------------------------------------------------------- guided offer estimate
interface Wizard { key: string; step: 1 | 2 | 3; facts: Record<string, string | number | null>; source: Record<string, string>; condition: Condition; dirty: boolean; status: 'none' | 'draft' | 'saved'; busy: boolean; error: string }
const wizards = new Map<string, Wizard>();
const keyOf = (s: Subject) => s.propertyId ?? `${s.label}|${s.lon.toFixed(5)},${s.lat.toFixed(5)}`;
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
  w = { key, step: (a?.status === 'saved' ? 3 : a?.step ?? 1) as 1 | 2 | 3, facts, source, condition: { ...condition, repairs: [...condition.repairs] }, dirty: false, status: a?.status ?? 'none', busy: false, error: '' };
  wizards.set(key, w); return w;
}
export function resetWizard(s: Subject | null) { if (s) wizards.delete(keyOf(s)); }
const genEstimates = (propertyId: string) => H.store.estimates.filter((e) => e.propertyId === propertyId && e.kind === 'generated').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
const fmtFact = (f: (typeof FACT_FIELDS)[number], v: unknown) => (v == null || v === '' ? '<span class="miss">Unknown</span>' : esc(f.key === 'sqft' ? Number(v).toLocaleString() : String(v)));
function stepper(w: Wizard) {
  const st = (n: 1 | 2 | 3, label: string) => `<li${w.step === n ? ' aria-current="step"' : ''}><button type="button" class="linkish" data-action="wz-step" data-step="${n}">${n}. ${label}</button></li>`;
  return `<ol class="wz-steps">${st(1, 'Property information')}${st(2, 'Condition and repairs')}${st(3, 'Review and generate')}</ol>`;
}
export function estimateHtml(s: Subject, p: PropertyRecord | null, neighborhood: string | null, opts: { crm?: IntegrationState; estimator?: IntegrationState; zoneSummary: string; picks: number; offline: string | null }, stepOverride?: number) {
  const w = wizardFor(s, p);
  if (stepOverride && [1, 2, 3].includes(stepOverride)) w.step = stepOverride as 1 | 2 | 3;
  const crmNote = !opts.crm?.configured ? 'CRM not connected: facts come from RG Maps records only.' : p?.crm?.crmPropertyId ? `CRM property ${esc(p.crm.crmPropertyId)} is linked; CRM facts are not read yet, so check them against the CRM.` : 'CRM connected, but no CRM property is linked to this address.';
  const saveState = w.busy ? 'Saving…' : w.error ? `<span class="err">${esc(w.error)}</span>` : w.dirty ? 'Unsaved changes' : w.status === 'saved' ? `Saved to the property profile${p?.assessment?.savedAt ? ` ${esc(p.assessment.savedAt.slice(0, 10))}` : ''}` : w.status === 'draft' ? `Draft saved at step ${p?.assessment?.step ?? w.step}` : 'Not saved yet';
  let body = '';
  if (w.step === 1) {
    body = `<section class="ws-section"><h3>Step 1 · Property information</h3><p class="muted small">Prefilled from what RG Maps knows. Confirm or update each fact; leave it blank if unknown. ${crmNote}</p>
      <div class="wz-grid">${FACT_FIELDS.map((f) => {
        const v = w.facts[f.key]; const val = v == null ? '' : String(v);
        const input = f.kind === 'type' ? `<select data-wz-fact="${f.key}"><option value="">Unknown</option>${PROPERTY_TYPES.map((t) => `<option${t === val ? ' selected' : ''}>${t}</option>`).join('')}</select>`
          : f.kind === 'occupancy' ? `<select data-wz-fact="${f.key}"><option value="">Unknown</option>${OCCUPANCY.map((t) => `<option${t === val ? ' selected' : ''}>${t}</option>`).join('')}</select>`
          : `<input type="number" inputmode="decimal" data-wz-fact="${f.key}" value="${esc(val)}" placeholder="Unknown" min="${f.min}" max="${f.max}" step="${f.step}">`;
        return `<label class="wz-field"><span>${f.label} ${w.source[f.key] ? `<span class="src" title="Where this value came from">${esc(w.source[f.key])}</span>` : '<span class="src unknown">unknown</span>'}</span>${input}</label>`;
      }).join('')}</div></section>
      <div class="wz-actions"><button type="button" class="btn" data-action="wz-next">Save and continue</button><button type="button" class="btn ghost" data-action="wz-draft">Save draft</button><span class="muted small" role="status">${saveState}</span></div>`;
  } else if (w.step === 2) {
    const c = w.condition;
    body = `<section class="ws-section"><h3>Step 2 · Condition and repairs</h3>
      <label class="wz-field"><span>Overall condition</span><select data-wz-cond="overall">${OVERALL.map((o) => `<option${o === c.overall ? ' selected' : ''}>${o}</option>`).join('')}</select></label>
      <fieldset class="wz-rehab"><legend>Rehab level</legend>
        ${TIERS.map((t) => `<label class="wz-tier${c.rehab === t ? ' on' : ''}"><input type="radio" name="wz-rehab" data-wz-cond="rehab" value="${t}"${c.rehab === t ? ' checked' : ''}><strong>${TIER_LABEL[t]}</strong><span>${REHAB_HELP[t]} Estimated repairs ${k(REPAIR[t][0])}–${k(REPAIR[t][1])}.</span></label>`).join('')}
        <label class="wz-tier${c.rehab === 'unknown' ? ' on' : ''}"><input type="radio" name="wz-rehab" data-wz-cond="rehab" value="unknown"${c.rehab === 'unknown' ? ' checked' : ''}><strong>Not assessed</strong><span>No one has assessed the work yet. The estimate inputs will say so.</span></label></fieldset>
      <fieldset class="wz-repairs"><legend>Known repairs</legend>${REPAIRS.map((r) => `<label class="chk"><input type="checkbox" data-wz-repair value="${esc(r)}"${c.repairs.includes(r) ? ' checked' : ''}> ${esc(r)}</label>`).join('')}</fieldset>
      <label class="wz-field wide"><span>Condition notes</span><textarea rows="3" data-wz-cond="notes" placeholder="What you saw or were told, and by whom">${esc(c.notes)}</textarea></label></section>
      <div class="wz-actions"><button type="button" class="btn ghost" data-action="wz-prev">← Property information</button><button type="button" class="btn" data-action="wz-next">Save and continue</button><button type="button" class="btn ghost" data-action="wz-draft">Save draft</button><span class="muted small" role="status">${saveState}</span></div>`;
  } else {
    const c = w.condition;
    const row = (label: string, value: string, step: number) => `<tr><th scope="row">${label}</th><td>${value}</td><td><button type="button" class="linkish" data-action="wz-step" data-step="${step}" aria-label="Edit ${esc(label)}">Edit</button></td></tr>`;
    const gens = p ? genEstimates(p.id) : [];
    const est = opts.estimator;
    body = `<section class="ws-section"><h3>Step 3 · Review and generate</h3><p class="muted small">These are the inputs the estimator will use.</p>
      <table class="wz-review"><tbody>${FACT_FIELDS.map((f) => row(f.label, fmtFact(f, w.facts[f.key]), 1)).join('')}
        ${row('Overall condition', esc(c.overall), 2)}${row('Rehab level', c.rehab === 'unknown' ? '<span class="miss">Not assessed</span>' : esc(TIER_LABEL[c.rehab]), 2)}
        ${row('Known repairs', c.repairs.length ? esc(c.repairs.join(', ')) : '<span class="miss">None recorded</span>', 2)}${row('Condition notes', c.notes ? esc(c.notes) : '<span class="miss">None</span>', 2)}
        <tr><th scope="row">Zone pricing guidance</th><td colspan="2">${opts.zoneSummary}</td></tr><tr><th scope="row">Comps selected</th><td colspan="2">${opts.picks}</td></tr></tbody></table></section>
      <div class="wz-actions"><button type="button" class="btn ghost" data-action="wz-prev">← Condition and repairs</button><button type="button" class="btn${w.status === 'saved' && !w.dirty ? ' ghost' : ''}" data-action="wz-save"${opts.offline ? ' disabled' : ''}>${w.status === 'saved' && !w.dirty ? 'Saved to profile' : 'Save assessment'}</button><span class="muted small" role="status">${saveState}</span></div>
      <section class="ws-section wz-generate"><h3>Generate estimate</h3>
        ${est?.configured ? `<p class="muted small">Uses the saved assessment above. The result is saved to this property's history as a generated estimate. It is not an offer made to a seller.</p><button type="button" class="btn" data-action="wz-generate"${opts.offline ? ' disabled' : ''}>Generate Offer Estimate</button>`
          : `<p class="notice" role="status"><strong>Estimator not connected.</strong> Save the assessment now; generation becomes available once the estimator is connected${est?.needs ? ` (needs ${esc(est.needs)})` : ''}.</p><button type="button" class="btn" disabled aria-disabled="true">Generate Offer Estimate</button>`}
        ${gens.length ? `<h4>Generated estimates <span class="muted small">(not offers made to sellers)</span></h4><ul class="gen-list">${gens.slice().reverse().map((e) => `<li><strong>${k(e.result?.low ?? 0)}–${k(e.result?.high ?? 0)}</strong> <span class="muted small">${esc(e.createdAt.slice(0, 16).replace('T', ' '))} · ${esc(e.createdBy)}${e.result?.basis ? ` · ${esc(e.result.basis)}` : ''}</span></li>`).join('')}</ul>` : ''}</section>`;
  }
  return `${wsHead(s, 'estimate', zoneLine(s, neighborhood))}${stepper(w)}${body}`;
}
/** Read the wizard inputs on screen into its state (no re-render, so typing is never interrupted). */
export function wizardChange(t: HTMLInputElement): boolean {
  const s = H.subject(); if (!s) return false;
  const w = wizardFor(s, H.property());
  if (t.dataset.wzFact) {
    const f = FACT_FIELDS.find((x) => x.key === t.dataset.wzFact)!; const raw = t.value.trim();
    w.facts[f.key] = raw === '' ? null : f.kind === 'number' ? Number(raw) : raw; w.source[f.key] = raw === '' ? '' : 'staff'; w.dirty = true; w.error = '';
    return true;
  }
  if (t.dataset.wzCond) { const key = t.dataset.wzCond as 'overall' | 'rehab' | 'notes'; (w.condition as unknown as Record<string, string>)[key] = t.value; w.dirty = true; w.error = ''; if (key === 'rehab') H.rerender(); return true; }
  if (t.matches('[data-wz-repair]')) { const set = new Set(w.condition.repairs); if (t.checked) set.add(t.value); else set.delete(t.value); w.condition.repairs = REPAIRS.filter((r) => set.has(r)); w.dirty = true; return true; }
  return false;
}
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
    const rec = await apiPost<PropertyRecord>(`/api/properties/${encodeURIComponent(prop.id)}/assessment`, { facts: w.facts, condition: w.condition, step: w.step, final });
    const i = H.store.properties.findIndex((p) => p.id === rec.id); if (i >= 0) H.store.properties[i] = rec; else H.store.properties.push(rec);
    w.status = final ? 'saved' : w.status === 'saved' ? 'saved' : 'draft'; w.dirty = false;
    if (final) { for (const f of FACT_FIELDS) if (w.facts[f.key] != null) w.source[f.key] = 'confirmed'; H.applyAssessment(rec); }
    return true;
  } catch (e) { w.error = `Not saved: ${(e as Error).message}`; return false; }
  finally { w.busy = false; H.rerender(); }
}
export function wizardAction(el: HTMLElement): boolean {
  const s = H.subject(); if (!s) return false;
  const a = el.dataset.action; if (!a?.startsWith('wz-')) return false;
  const w = wizardFor(s, H.property());
  switch (a) {
    case 'wz-step': w.step = Number(el.dataset.step) as 1 | 2 | 3; H.rerender(); return true;
    case 'wz-prev': w.step = Math.max(1, w.step - 1) as 1 | 2 | 3; H.rerender(); return true;
    case 'wz-next': { const to = Math.min(3, w.step + 1) as 1 | 2 | 3; w.step = to; void persist(false).then((ok) => { if (!ok) { w.step = (to - 1) as 1 | 2; H.rerender(); } else H.toast(`Draft saved. Step ${to} of 3.`); }); return true; }
    case 'wz-draft': void persist(false).then((ok) => { if (ok) H.toast('Estimate draft saved to the property. You can leave and come back.'); }); return true;
    case 'wz-save': void persist(true).then((ok) => { if (ok) H.toast('Property facts and condition saved to the shared property profile.'); }); return true;
    case 'wz-generate': void (async () => {
      if (w.dirty || w.status !== 'saved') { if (!(await persist(true))) return; }
      const p = H.property(); if (!p) return;
      try {
        const rec = await apiPost<EstimateRecord>(`/api/properties/${encodeURIComponent(p.id)}/estimate`, { zone: H.zoneInputs(w.condition.rehab === 'unknown' ? null : w.condition.rehab) });
        H.store.estimates.push(rec); await H.reload('properties', 'estimates'); H.rerender();
        H.toast(`Estimate generated: ${k(rec.result?.low ?? 0)}–${k(rec.result?.high ?? 0)}. Saved to the property history (not an offer).`);
      } catch (e) { w.error = (e as Error).message; H.rerender(); H.toast((e as Error).message, true); }
    })(); return true;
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
      ${c ? `<dl class="pf-facts"><div><dt>Overall</dt><dd>${esc(c.overall)}</dd></div><div><dt>Rehab level</dt><dd>${c.rehab === 'unknown' ? '<span class="miss">Not assessed</span>' : TIER_LABEL[c.rehab]}</dd></div><div class="wide"><dt>Known repairs</dt><dd>${c.repairs.length ? esc(c.repairs.join(', ')) : '<span class="miss">None recorded</span>'}</dd></div>${c.notes ? `<div class="wide"><dt>Notes</dt><dd>${esc(c.notes)}</dd></div>` : ''}</dl>`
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
