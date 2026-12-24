// "Add a closed RG deal" as a step window: Property → Closing Details → (JV Partner & Split) → Photos & Lessons →
// Review & Save, one step at a time, with Back / Continue in a sticky footer. A new closing starts at Property; an
// existing CRM or RG deal is prefilled and starts at Review & Save with a short list of missing or conflicting items.
// The address is resolved to the closing's subject and pin (Adjust Pin opens the map on demand); an uncertain or failed
// lookup says so and lets staff confirm the match or place the pin. The same rules run here and on the server:
// Continue checks the current step, saving checks the whole record and opens the step of the first problem. A failed
// save keeps everything entered and writes nothing.
import maplibregl from 'maplibre-gl';
import './closing-form.css';
import { esc, TIER_LABEL, type Deal } from './data';
import { apiGet, apiPost, type DealRecord, type PhotoRecord, type PropertyRecord } from './api';
import { addressSuggest, geocodeLookup } from './subject';
import { charcoalStyle } from './basemap';
import { closingProblems, daysToClose, FIELD_ORDER, OTHER, DEFAULT_OPTIONS, STEP_OF } from '../server/closings.mjs';

interface Options { worked: string[]; differently: string[]; other: string; jvTag: string; crmDeals: { available: boolean; reason?: string; fixture?: boolean } }
interface CrmDeal { id: string; txId: string | null; crmPropertyId?: string; address: string; city?: string; zip?: string; lon?: number; lat?: number; propertyType?: string; beds?: number; baths?: number; sqft?: number; tier?: string;
  contractDate?: string; closeDate?: string; contractPrice?: number; dispoPrice?: number; assignmentFee?: number; leadSource?: string; classification?: string; jvPartnerFee?: number; partners?: { contactId: string; name: string; role?: string }[] }
interface Partner { id: string; name: string; email: string | null; phone: string | null; tags: string[] }
type Source = { kind: 'new' } | { kind: 'tx'; id: string } | { kind: 'sheet'; id: string } | { kind: 'crm'; id: string };
type TxExtra = DealRecord & { classification?: string; jvPartner?: { contactId: string; name: string; email?: string | null; phone?: string | null; tagged?: boolean } | null; jvPartnerFee?: number | null; lessons?: Record<string, { choice: string; other: string | null } | null>; daysToClose?: number | null; propertyId?: string };
export interface ClosingHooks {
  toast: (m: string, bad?: boolean) => void;
  rgDeals: () => Deal[]; tx: (id: string) => TxExtra | null; properties: () => PropertyRecord[]; photos: () => PhotoRecord[];
  canConfirm: boolean; leads: string[]; leadUnknown: string;
  /** After a successful save: reload records and show the closing on the Deal Map. */
  after: (txId: string, confirmed: boolean) => Promise<void>;
}

type Step = 'property' | 'closing' | 'jv' | 'photos' | 'review';
const STEP_TITLE: Record<Step, string> = { property: 'Property', closing: 'Closing Details', jv: 'JV Partner & Split', photos: 'Photos & Lessons', review: 'Review & Save' };
const TYPES: [string, string][] = [['SFH', 'Single-family'], ['Duplex', 'Duplex'], ['Triplex', 'Triplex'], ['Fourplex', 'Fourplex'], ['Townhouse', 'Townhouse'], ['Condo', 'Condo'], ['Mobile home', 'Mobile home']];
const LABEL: Record<string, string> = { address: 'Address and pin', propertyType: 'Property type', beds: 'Bedrooms', baths: 'Bathrooms', sqft: 'Finished square footage', tier: 'Rehab level', classification: 'Deal type', leadSource: 'Lead source', contractDate: 'Contract date', closeDate: 'Closing date', contractPrice: 'RG contract price', dispoPrice: 'Final dispo price', assignmentFee: 'Assignment fee (total)', jvPartner: 'JV partner', jvPartnerFee: 'Partner share', photos: 'Deal photos', worked: 'What worked', workedOther: 'What worked: explain “Other”', differently: 'What we’d do differently', differentlyOther: 'What we’d do differently: explain “Other”', evidence: 'Closing evidence' };
const uid = () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`).replace(/[^A-Za-z0-9-]/g, '').slice(0, 36);
const req = '<abbr class="req" title="required">*</abbr>';
const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `${n < 0 ? '−' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`);
const longDate = (s: string | null | undefined) => { if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return '—'; const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };

/** One field: short label, required mark, one plain-language helper sentence, the input, and its error slot. */
const field = (name: string, label: string, help: string, input: string, opt = '') => `<div class="cf-field ${opt}" data-f="${name}">
  <label for="cf-${name}" class="cf-lab">${label}${opt.includes('optional') ? ' <span class="muted">(optional)</span>' : ` ${req}`}</label>
  <p class="cf-help" id="cf-h-${name}">${help}</p>${input}<p class="fe" data-fe="${name}" id="cf-e-${name}"></p></div>`;
const numIn = (name: string, attrs: string) => `<input id="cf-${name}" name="${name}" type="number" ${attrs} aria-describedby="cf-h-${name}">`;
const money = (name: string) => `<span class="cf-money"><span aria-hidden="true">$</span>${numIn(name, 'min="0" step="1" inputmode="numeric"')}</span>`;

export async function openClosingForm(h: ClosingHooks, start: { deal?: Deal | null; address?: { label: string; lon: number; lat: number; zip?: string | null } | null } = {}) {
  let opts: Options;
  try { opts = await apiGet<Options>('/api/closing-options'); } catch { opts = { ...DEFAULT_OPTIONS, other: OTHER, jvTag: 'JV Partner', crmDeals: { available: false } }; }
  const requestId = uid(); const intakeId = uid();
  let source: Source = { kind: 'new' };
  let loc: { lon: number; lat: number; label: string; how: 'geocoder' | 'crm' | 'sheet' | 'pin' | 'saved' } | null = null;
  let locState: 'none' | 'looking' | 'ok' | 'choose' | 'failed' = 'none';
  let propertyId: string | null = null;
  let partner: Partner | null = null; let creatingPartner = false;
  const staged: { id: string; name: string }[] = [];
  let mini: maplibregl.Map | null = null; let pin: maplibregl.Marker | null = null;
  let step: Step = 'property'; const visited = new Set<Step>(['property']);
  let fromRecord = '';

  const host = document.getElementById('dialog-host')!;
  const prev = document.activeElement as HTMLElement | null;
  const leadOpts = [...new Set(h.leads)].filter((x) => x !== h.leadUnknown).sort();
  const lessonField = (name: 'worked' | 'differently', label: string, help: string, list: string[]) => `${field(name, label, help,
    `<select id="cf-${name}" name="${name}" aria-describedby="cf-h-${name}"><option value="">Choose one…</option>${list.map((o) => `<option>${esc(o)}</option>`).join('')}<option value="${OTHER}">${OTHER}…</option></select>`)}
    <div class="cf-other" data-other="${name}" hidden>${field(`${name}Other`, 'Explain “Other”', 'Say in a sentence what you mean, so the team can learn from it.', `<textarea id="cf-${name}Other" name="${name}Other" rows="2" maxlength="1000" aria-describedby="cf-h-${name}Other"></textarea>`)}</div>`;

  host.innerHTML = `<div class="modal cf-modal" role="dialog" aria-modal="true" aria-labelledby="cf-title"><form class="modal-card form-card cf-form cf-wiz" novalidate>
    <header class="cf-top">
      <div class="cf-titlebar"><h2 id="cf-title">Add a closed RG deal</h2><button type="button" class="x" data-cancel aria-label="Close without saving">×</button></div>
      <ol class="cf-steps" aria-label="Steps"></ol>
    </header>
    <div class="cf-body">
      <section class="cf-step" data-step="property" aria-labelledby="cf-st-property">
        <h3 id="cf-st-property" class="cf-step-h">Property</h3>
        <p class="cf-intro">Find the deal or the property. Fields marked ${req} are required.</p>
        <div class="cf-field cf-addr" data-f="address">
          <label for="cf-address" class="cf-lab">Deal or property address ${req}</label>
          <p class="cf-help" id="cf-h-address">Search for an existing CRM deal or type the property address and select the correct match.</p>
          <span class="ac-wrap"><input id="cf-address" name="address" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="cf-ac" aria-describedby="cf-h-address" placeholder="1234 Example St, Jackson"><ul class="ac-list cf-ac" id="cf-ac" role="listbox" hidden></ul></span>
          <p class="fe" data-fe="address" id="cf-e-address"></p>
          <div class="cf-source small" aria-live="polite"></div>
          <div class="cf-loc" hidden><div class="cf-loc-text" aria-live="polite"></div><button type="button" class="btn ghost sm" data-cf-adjust aria-expanded="false" hidden>Adjust Pin</button><div class="cf-mini" aria-label="Closing location (drag the pin to correct it)" hidden></div></div>
        </div>
        <div class="cf-row">
          ${field('propertyType', 'Property type', 'Choose the kind of property, such as single-family or duplex.', `<select id="cf-propertyType" name="propertyType" aria-describedby="cf-h-propertyType"><option value="">Choose…</option>${TYPES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>`)}
          ${field('tier', 'Rehab level', 'Choose the amount of work the home needed at the time of the deal.', `<select id="cf-tier" name="tier" aria-describedby="cf-h-tier"><option value="">Choose…</option>${(['light', 'medium', 'heavy'] as const).map((t) => `<option value="${t}">${TIER_LABEL[t]}</option>`).join('')}</select>`)}
        </div>
        <div class="cf-row cf-row3">
          ${field('beds', 'Bedrooms', 'Enter the total number of bedrooms.', numIn('beds', 'min="0" max="30" step="1" inputmode="numeric"'))}
          ${field('baths', 'Bathrooms', 'Enter the total number of bathrooms. For example, enter 1.5 for one full bath and one half bath.', numIn('baths', 'min="0" max="20" step="0.5" inputmode="decimal"'))}
          ${field('sqft', 'Finished square footage', 'Enter the finished living area shown in the property record.', numIn('sqft', 'min="100" max="20000" step="1" inputmode="numeric"'))}
        </div>
        ${field('condition', 'Condition notes', 'A short note on the home’s condition, if it helps the team.', '<input id="cf-condition" name="condition" maxlength="200" aria-describedby="cf-h-condition">', 'optional')}
      </section>

      <section class="cf-step" data-step="closing" aria-labelledby="cf-st-closing" hidden>
        <h3 id="cf-st-closing" class="cf-step-h">Closing Details</h3>
        <div class="cf-row">
          <div class="cf-field" data-f="classification" role="radiogroup" aria-labelledby="cf-l-classification" aria-describedby="cf-h-classification">
            <span id="cf-l-classification" class="cf-lab">Deal type ${req}</span>
            <p class="cf-help" id="cf-h-classification">Choose Standard for an RG-only deal or JV if RG completed it with a joint venture partner.</p>
            <div class="seg cf-seg"><label><input type="radio" name="classification" value="standard" checked><span>Standard</span></label><label><input type="radio" name="classification" value="jv"><span>JV</span></label></div>
            <p class="cf-class-src small muted"></p><p class="fe" data-fe="classification" id="cf-e-classification"></p></div>
          ${field('leadSource', 'Lead source', 'Choose how the deal originally came to RG, such as direct mail or referral.', `<select id="cf-leadSource" name="leadSource" aria-describedby="cf-h-leadSource"><option value="">Choose…</option>${leadOpts.map((l) => `<option>${esc(l)}</option>`).join('')}<option>${esc(h.leadUnknown)}</option></select>`)}
        </div>
        <div class="cf-row">
          ${field('contractDate', 'Contract date', 'Enter the date the purchase contract became effective.', '<input id="cf-contractDate" name="contractDate" type="date" aria-describedby="cf-h-contractDate">')}
          ${field('closeDate', 'Closing date', 'Enter the date the deal actually closed.', '<input id="cf-closeDate" name="closeDate" type="date" aria-describedby="cf-h-closeDate">')}
        </div>
        <p class="cf-dtc" aria-live="polite"></p>
        <div class="cf-row cf-row3">
          ${field('contractPrice', 'RG contract price', 'Enter the purchase price in RG’s signed contract with the seller.', money('contractPrice'))}
          ${field('dispoPrice', 'Final dispo price', 'Enter the final price the end buyer agreed to pay at closing.', money('dispoPrice'))}
          ${field('assignmentFee', 'Assignment fee (total)', 'Enter the total assignment fee shown in the closing paperwork, before any JV partner’s share. Enter $0 if there was none.', money('assignmentFee'))}
        </div>
        <p class="cf-feecheck small" aria-live="polite"></p>
      </section>

      <section class="cf-step" data-step="jv" aria-labelledby="cf-st-jv" hidden>
        <h3 id="cf-st-jv" class="cf-step-h">JV Partner & Split</h3>
        <fieldset class="cf-group"><legend>Partner Contact</legend>
          <div class="cf-field" data-f="jvPartner">
            <label for="cf-partnerQ" class="cf-lab">JV partner ${req}</label>
            <p class="cf-help" id="cf-h-jvPartner">Select the person or company RG partnered with on this deal.</p>
            <div class="cf-partner-pick"><input id="cf-partnerQ" name="partnerQ" placeholder="Search CRM contacts by name, email or phone" autocomplete="off" aria-describedby="cf-h-jvPartner"><ul class="cf-partner-list" role="listbox" aria-label="CRM contacts"></ul>
              <button type="button" class="linkish" data-cf-newpartner>No match? Create the partner in the CRM</button></div>
            <div class="cf-partner-new" hidden><p class="small">The contact is created in the CRM with the “${esc(opts.jvTag)}” tag when the closing is saved. An existing contact with the same email or phone is reused, so retrying never makes a duplicate.</p>
              <div class="cf-row cf-row3"><label class="cf-mini-f">Name<input name="pName" maxlength="120"></label><label class="cf-mini-f">Email<input name="pEmail" type="email" maxlength="160"></label><label class="cf-mini-f">Phone<input name="pPhone" maxlength="40"></label></div>
              <button type="button" class="linkish" data-cf-pickpartner>Search existing contacts instead</button></div>
            <div class="cf-partner-chosen" aria-live="polite"></div><p class="fe" data-fe="jvPartner" id="cf-e-jvPartner"></p></div>
        </fieldset>
        <fieldset class="cf-group"><legend>Financial Split</legend>
          <div class="cf-row">
            ${field('jvPartnerFee', 'Partner share', 'Enter the dollar amount the JV partner received on this deal. Use the closing statement or approved JV breakdown.', money('jvPartnerFee'))}
            <div class="cf-split" aria-live="polite"></div>
          </div>
        </fieldset>
      </section>

      <section class="cf-step" data-step="photos" aria-labelledby="cf-st-photos" hidden>
        <h3 id="cf-st-photos" class="cf-step-h">Photos & Lessons</h3>
        <div class="cf-field" data-f="photos">
          <span class="cf-lab">Deal photos ${req}</span>
          <p class="cf-help">Keep the photos already on file or add at least one property photo.</p>
          <div class="cf-photos-onfile"></div>
          <label class="btn ghost upload-btn">Add Photos<input type="file" accept="image/jpeg,image/png,image/webp" multiple data-cf-upload hidden></label>
          <ul class="upload-list cf-staged" aria-live="polite"></ul>
          <p class="muted small">JPEG, PNG or WebP, up to 10 MB each. Which photos the public sees is chosen later in the Seller Deal Map card editor.</p>
          <p class="fe" data-fe="photos" id="cf-e-photos"></p></div>
        <div class="cf-row">
          <div>${lessonField('worked', 'What worked', 'Choose one thing that helped this deal close.', opts.worked)}</div>
          <div>${lessonField('differently', 'What we’d do differently', 'Choose one thing the team should change next time.', opts.differently)}</div>
        </div>
        <p class="cf-legacy small" hidden></p>
        ${field('evidence', 'Closing evidence', 'Name the document or confirmation used to verify the closing, such as a settlement statement or title company email.', '<textarea id="cf-evidence" name="evidence" rows="2" maxlength="500" aria-describedby="cf-h-evidence"></textarea>')}
      </section>

      <section class="cf-step" data-step="review" aria-labelledby="cf-st-review" hidden>
        <h3 id="cf-st-review" class="cf-step-h">Review & Save</h3>
        <div class="cf-issues" aria-live="polite"></div>
        <div class="cf-review"></div>
        ${h.canConfirm ? `<div class="cf-field cf-ack" data-f="confirmAck"><label class="chk"><input type="checkbox" name="confirmAck"> I reviewed the closing evidence named above and confirm this closing.</label>
          <p class="cf-help">Needed only for Confirm Closing. Save for Review leaves the closing pending for an admin or dispositions manager.</p><p class="fe" data-fe="confirmAck" id="cf-e-confirmAck"></p></div>`
          : '<p class="muted small">Save for Review sends this closing to an admin or dispositions manager, who confirms it after checking the evidence.</p>'}
      </section>
    </div>
    <footer class="cf-foot">
      <p class="fd-err err" role="alert"></p>
      <div class="cf-foot-btns">
        <button type="button" class="btn ghost" data-cf-back>Back</button>
        <span class="cf-foot-step small muted" aria-hidden="true"></span>
        <button type="button" class="btn primary" data-cf-next>Continue</button>
        <button type="button" class="btn secondary" data-cf-save hidden>Save for Review</button>
        ${h.canConfirm ? '<button type="button" class="btn primary" data-cf-confirm hidden>Confirm Closing</button>' : ''}
      </div>
    </footer>
  </form></div>`;
  const form = host.querySelector('form') as HTMLFormElement;
  const el = <T extends HTMLElement = HTMLInputElement>(n: string) => form.elements.namedItem(n) as unknown as T;
  const q = <T extends HTMLElement = HTMLElement>(s: string) => form.querySelector<T>(s)!;
  const set = (n: string, val: unknown, from?: string) => {
    if (val == null || val === '') return;
    const i = el<HTMLInputElement | HTMLSelectElement>(n); if (!i) return;
    if (i instanceof HTMLSelectElement && ![...i.options].some((o) => o.value === String(val) || o.text === String(val))) i.append(new Option(String(val), String(val)));
    i.value = String(val); if (from) { i.classList.add('prefilled'); i.title = `Filled in from ${from}: review it`; }
  };
  const close = () => { mini?.remove(); host.innerHTML = ''; prev?.focus?.(); };
  form.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', close));
  host.querySelector('.modal')!.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape' && !(e.target as HTMLElement).matches('[name=address][aria-expanded="true"]')) { e.stopPropagation(); close(); } });

  // ---------------------------------------------------------------- steps
  const isJv = () => (form.querySelector('[name=classification]:checked') as HTMLInputElement).value === 'jv';
  const steps = (): Step[] => ['property', 'closing', ...(isJv() ? ['jv' as const] : []), 'photos', 'review'];
  const drawSteps = () => {
    const list = steps(); const i = list.indexOf(step);
    q('.cf-steps').innerHTML = list.map((s, k) => `<li class="${k < i ? 'done' : ''}${s === step ? ' on' : ''}"><button type="button" data-cf-goto="${s}"${s === step ? ' aria-current="step"' : ''}${visited.has(s) || k <= i ? '' : ' disabled'}><span class="n" aria-hidden="true">${k + 1}</span><span class="t">${STEP_TITLE[s]}</span></button></li>`).join('');
    q('.cf-foot-step').textContent = `Step ${i + 1} of ${list.length}`;
    q<HTMLButtonElement>('[data-cf-back]').hidden = i === 0;
    q<HTMLButtonElement>('[data-cf-next]').hidden = step === 'review';
    q<HTMLButtonElement>('[data-cf-save]').hidden = step !== 'review';
    const c = form.querySelector<HTMLButtonElement>('[data-cf-confirm]'); if (c) c.hidden = step !== 'review';
    q('[data-cf-save]').className = `btn ${h.canConfirm ? 'secondary' : 'primary'}`;
  };
  const go = (s: Step, focus: string | null = null) => {
    if (!steps().includes(s)) s = 'review';
    step = s; visited.add(s);
    form.querySelectorAll<HTMLElement>('.cf-step').forEach((x) => { x.hidden = x.dataset.step !== s; });
    if (s === 'review') renderReview();
    if (s === 'jv') drawSplit();
    drawSteps();
    q('.cf-body').scrollTop = 0;
    const target = focus ? (form.querySelector<HTMLElement>(`[data-f="${focus}"] :is(input:not([type=hidden]):not([type=file]),select,textarea)`) ?? form.querySelector<HTMLElement>(`[data-f="${focus}"] button`) ?? form.querySelector<HTMLElement>(`[data-f="${focus}"]`)) : q(`#cf-st-${s}`);
    if (target) { if (!target.matches('input,select,textarea,button')) target.setAttribute('tabindex', '-1'); target.scrollIntoView({ block: 'center' }); target.focus({ preventScroll: true }); }
    if (s === 'property' && mini) mini.resize();
  };

  /** An existing record opens at Review & Save; every step stays reachable from the indicator and the Edit actions. */
  const openAtReview = () => { for (const s of ['property', 'closing', 'jv', 'photos', 'review'] as Step[]) visited.add(s); go('review'); };

  // ---------------------------------------------------------------- location: resolved address + compact pin status (Adjust Pin opens the map)
  const adjustBtn = q<HTMLButtonElement>('[data-cf-adjust]'); const miniBox = q('.cf-mini');
  const status = (html: string) => { q('.cf-loc').hidden = false; q('.cf-loc-text').innerHTML = html; adjustBtn.hidden = !loc; if (pin && loc) pin.setLngLat([loc.lon, loc.lat]); };
  const openMap = async () => {
    if (!loc) return;
    miniBox.hidden = false; adjustBtn.setAttribute('aria-expanded', 'true'); adjustBtn.textContent = 'Hide map';
    if (!mini) {
      mini = new maplibregl.Map({ container: miniBox, style: await charcoalStyle(), center: [loc.lon, loc.lat], zoom: 16, attributionControl: { compact: true }, dragRotate: false });
      pin = new maplibregl.Marker({ draggable: true, color: '#f472b6' }).setLngLat([loc.lon, loc.lat]).addTo(mini);
      pin.on('dragend', () => { const p = pin!.getLngLat(); loc = { ...loc!, lon: +p.lng.toFixed(6), lat: +p.lat.toFixed(6), how: 'pin' }; locState = 'ok'; status(`<p class="ok small"><span class="cf-pin-dot" aria-hidden="true"></span> Pin placed by you at ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}. This is the closing’s map location.</p>`); clearErr('address'); });
    } else { pin!.setLngLat([loc.lon, loc.lat]); mini.resize(); mini.jumpTo({ center: [loc.lon, loc.lat], zoom: 16 }); }
  };
  const hideMap = () => { miniBox.hidden = true; adjustBtn.setAttribute('aria-expanded', 'false'); adjustBtn.textContent = 'Adjust Pin'; };
  adjustBtn.addEventListener('click', () => { if (miniBox.hidden) void openMap(); else hideMap(); });
  const pinned = (label: string, from: string) => { locState = 'ok'; status(`<p class="ok small"><span class="cf-pin-dot" aria-hidden="true"></span> <strong>${esc(label)}</strong> · pin set from ${esc(from)}.</p>`); clearErr('address'); };
  const resolve = async (label: string) => {
    loc = null; locState = 'looking'; hideMap(); status('<p class="muted small">Looking up the address…</p>');
    let hits: Awaited<ReturnType<typeof geocodeLookup>> = [];
    try { hits = (await geocodeLookup(label)).filter((x) => x.lon != null && x.lat != null); } catch { /* lookup unavailable */ }
    const exact = hits.filter((x) => x.precision === 'address' || x.provider === 'saved' || x.provider === 'record');
    if (exact.length === 1 || (exact.length > 1 && exact.every((x) => Math.abs(x.lon! - exact[0].lon!) < 0.0005 && Math.abs(x.lat! - exact[0].lat!) < 0.0005))) {
      const x = exact[0]; loc = { lon: x.lon!, lat: x.lat!, label: x.label, how: 'geocoder' };
      zip = x.zip ?? zip; city = x.label.split(',')[1]?.trim() ?? city;
      pinned(x.label, 'the address lookup'); return;
    }
    if (exact.length > 1) {
      locState = 'choose';
      status(`<div class="notice warn small"><p><strong>More than one match.</strong> Choose the exact address:</p>${exact.slice(0, 5).map((x, i) => `<label class="chk"><input type="radio" name="locPick" value="${i}"> ${esc(x.label)}</label>`).join('')}</div>`);
      form.querySelectorAll<HTMLInputElement>('[name=locPick]').forEach((r) => r.addEventListener('change', () => { const x = exact[Number(r.value)]; loc = { lon: x.lon!, lat: x.lat!, label: x.label, how: 'geocoder' }; zip = x.zip ?? zip; city = x.label.split(',')[1]?.trim() ?? city; pinned(x.label, 'your choice'); }));
      return;
    }
    locState = 'failed';
    const near = hits[0];
    status(`<div class="notice warn small"><p><strong>${near ? 'Only an approximate match was found' : 'The address could not be found'}.</strong> Check the street and city, or place the pin on the property yourself.</p><button type="button" class="btn ghost sm" data-cf-place>Place the pin on the map</button></div>`);
    form.querySelector('[data-cf-place]')?.addEventListener('click', async () => { const c: [number, number] = near ? [near.lon!, near.lat!] : [-90.1848, 32.2988]; loc = { lon: c[0], lat: c[1], label: el('address').value, how: 'pin' }; status('<p class="warn small">Drag the pin onto the property. The map location is saved where you leave it.</p>'); await openMap(); });
  };
  let zip: string | null = start.address?.zip ?? null; let city: string | null = start.address?.label.split(',')[1]?.trim() ?? null;

  // ---------------------------------------------------------------- prefill from an existing record
  const photosOnFile = () => {
    const all = h.photos();
    const tx = source.kind === 'tx' ? source.id : null;
    const dealPh = tx ? all.filter((p) => p.for === `deal:${tx}` || ((p as PhotoRecord & { alsoFor?: string[] }).alsoFor ?? []).includes(`deal:${tx}`)) : [];
    const propPh = propertyId ? all.filter((p) => p.for === `property:${propertyId}` && !dealPh.includes(p)) : [];
    q('.cf-photos-onfile').innerHTML = dealPh.length || propPh.length ? `<div class="cf-thumbs">${dealPh.map((p) => `<figure><img src="/api/photos/${encodeURIComponent(p.id)}" alt="${esc(p.filename ?? 'Deal photo')}" loading="lazy"><figcaption class="small">On this deal</figcaption></figure>`).join('')}${propPh.map((p) => `<figure><img src="/api/photos/${encodeURIComponent(p.id)}" alt="${esc(p.filename ?? 'Property photo')}" loading="lazy"><figcaption><label class="chk small"><input type="checkbox" name="propPhoto" value="${esc(p.id)}" checked> Keep (property photo)</label></figcaption></figure>`).join('')}</div>` : '<p class="muted small">No photos on file for this property yet.</p>';
    return dealPh.length;
  };
  let dealPhotoCount = 0;
  const setLesson = (name: 'worked' | 'differently', choice: string | null | undefined, other: string | null | undefined, legacy: string | null | undefined, from: string) => {
    const list = name === 'worked' ? opts.worked : opts.differently;
    const s = el<HTMLSelectElement>(name);
    if (choice) { s.value = list.includes(choice) || choice === OTHER ? choice : OTHER; if (choice === OTHER || !list.includes(choice)) el<HTMLTextAreaElement>(`${name}Other`).value = other ?? (list.includes(choice) ? '' : choice); }
    else if (legacy) { s.value = list.includes(legacy) ? legacy : OTHER; if (!list.includes(legacy)) el<HTMLTextAreaElement>(`${name}Other`).value = legacy; const n = q('.cf-legacy'); n.hidden = false; n.textContent = 'Earlier free-text notes were kept under “Other” so nothing is lost; earlier versions stay in Deal Replay’s record history.'; }
    else return;
    s.classList.add('prefilled'); s.title = `Filled in from ${from}: review it`; syncOther();
  };
  const setClass = (jv: boolean, from: string | null) => {
    (form.querySelector(`[name=classification][value=${jv ? 'jv' : 'standard'}]`) as HTMLInputElement).checked = true;
    q('.cf-class-src').textContent = from ? `Read from ${from}.` : '';
  };
  const applyDeal = async (d: Deal) => {
    const tx = d.txId ? h.tx(d.txId) : null;
    source = d.txId ? { kind: 'tx', id: d.txId } : { kind: 'sheet', id: d.id };
    const from = tx?.source === 'crm' || tx?.crmOpportunityId ? 'the CRM deal' : d.txId ? 'the RG Maps record' : 'the RG deal sheet';
    fromRecord = from;
    el('address').value = d.address; city = d.city || city; zip = d.zip || zip;
    loc = { lon: d.lon, lat: d.lat, label: `${d.address}, ${d.city}`, how: tx ? 'saved' : 'sheet' };
    set('propertyType', d.propertyType || null, from); set('beds', d.beds, from); set('baths', d.baths, from); set('sqft', d.sqft, from); set('tier', d.tier, from); set('condition', d.condition ?? d.rehabLevel, from);
    set('contractDate', d.contractDate, from); set('closeDate', d.closeDate, from); set('contractPrice', d.contractPrice, from); set('dispoPrice', d.askingPrice, from); set('assignmentFee', d.assignmentFee, from);
    if (d.leadSource) set('leadSource', d.leadSource, from);
    if (tx?.classification) setClass(tx.classification === 'jv', from);
    if (tx?.jvPartner) choosePartner({ id: tx.jvPartner.contactId, name: tx.jvPartner.name, email: tx.jvPartner.email ?? null, phone: tx.jvPartner.phone ?? null, tags: tx.jvPartner.tagged ? [opts.jvTag] : [] });
    set('jvPartnerFee', tx?.jvPartnerFee, from);
    setLesson('worked', tx?.lessons?.worked?.choice, tx?.lessons?.worked?.other, d.whyItWorked, from); setLesson('differently', tx?.lessons?.differently?.choice, tx?.lessons?.differently?.other, d.doDifferently, from);
    propertyId = tx?.propertyId ?? h.properties().find((p) => p.address.split(',')[0].toLowerCase() === d.address.split(',')[0].toLowerCase())?.id ?? null;
    dtc(); feeCheck(); dealPhotoCount = photosOnFile();
    q('.cf-source').innerHTML = `<p class="notice small">Reviewing <strong>${esc(d.address)}</strong> (${esc(d.txId ?? d.id)}) from ${esc(from)}. Saved to the same deal${propertyId ? ' and property' : ''} record.${d.verified ? ' <strong>This closing is already confirmed; changing confirmed facts sends it back for confirmation.</strong>' : ''}${!d.txId && d.drive?.length ? ' Deal-sheet photos are in its Drive folder; add the ones you need on the Photos step.' : ''}</p>`;
    pinned(`${d.address}, ${d.city}`, from);
    q('#cf-title').textContent = 'Review a closed RG deal';
  };
  const applyCrm = async (c: CrmDeal) => {
    if (c.txId) { const d = h.rgDeals().find((x) => x.txId === c.txId); if (d) { await applyDeal(d); return; } }
    source = { kind: 'crm', id: c.id };
    const from = 'the CRM deal'; fromRecord = from;
    el('address').value = c.address; city = c.city ?? city; zip = c.zip ?? zip;
    set('propertyType', c.propertyType, from); set('beds', c.beds, from); set('baths', c.baths, from); set('sqft', c.sqft, from); set('tier', c.tier, from);
    set('contractDate', c.contractDate, from); set('closeDate', c.closeDate, from); set('contractPrice', c.contractPrice, from); set('dispoPrice', c.dispoPrice, from); set('assignmentFee', c.assignmentFee, from); set('leadSource', c.leadSource, from);
    setClass(c.classification === 'jv', 'the CRM deal');
    const p = c.partners?.[0]; if (p) choosePartner({ id: p.contactId, name: p.name, email: null, phone: null, tags: [opts.jvTag] });
    set('jvPartnerFee', c.jvPartnerFee, from);
    const prop = h.properties().find((x) => (c.crmPropertyId && x.crm?.crmPropertyId === c.crmPropertyId) || x.address.split(',')[0].toLowerCase() === c.address.toLowerCase());
    propertyId = prop?.id ?? null;
    dtc(); feeCheck(); dealPhotoCount = photosOnFile();
    q('.cf-source').innerHTML = `<p class="notice small">Reviewing CRM deal <strong>${esc(c.id)}</strong>. Saved to a new RG closing linked to this CRM deal${propertyId ? ' and to the saved property' : ''}.</p>`;
    if (c.lon != null && c.lat != null) { loc = { lon: c.lon, lat: c.lat, label: `${c.address}, ${c.city ?? ''}`, how: 'crm' }; pinned(`${c.address}, ${c.city ?? ''}`, 'the CRM deal'); }
    else await resolve([c.address, c.city, c.zip].filter(Boolean).join(', '));
    q('#cf-title').textContent = 'Review a closed RG deal';
  };
  const applyProperty = async (p: PropertyRecord) => {
    source = { kind: 'new' }; propertyId = p.id; fromRecord = 'the saved property';
    el('address').value = p.address.split(',')[0]; city = p.address.split(',')[1]?.trim() ?? city; zip = p.zip ?? zip;
    const d = p.details ?? {};
    set('propertyType', d.propertyType, 'the saved property'); set('beds', d.beds, 'the saved property'); set('baths', d.baths, 'the saved property'); set('sqft', d.sqft, 'the saved property');
    loc = { lon: p.lon, lat: p.lat, label: p.address, how: 'saved' };
    dealPhotoCount = photosOnFile();
    q('.cf-source').innerHTML = `<p class="notice small">New closing for the saved property <strong>${esc(p.address)}</strong>. Its facts are filled in; the closing is linked to this property.</p>`;
    pinned(p.address, 'the saved property');
  };

  // ---------------------------------------------------------------- address autocomplete (RG deals, CRM deals, saved properties, addresses)
  type Sugg = { kind: 'deal' | 'crm' | 'property' | 'address'; label: string; sub: string; ref: unknown };
  let sugg: Sugg[] = []; let active = -1; let t = 0; let ctrl: AbortController | null = null;
  const ac = q<HTMLUListElement>('#cf-ac'); const addr = el('address');
  const KIND = { deal: 'RG deal', crm: 'CRM deal', property: 'Saved property', address: 'Address' };
  const drawAc = () => {
    ac.innerHTML = sugg.map((s, i) => `<li role="option" id="cf-ac-${i}" aria-selected="${i === active}" data-i="${i}"><span class="ac-kind ${s.kind}">${KIND[s.kind]}</span> ${esc(s.label)}<span class="muted small"> ${esc(s.sub)}</span></li>`).join('');
    ac.hidden = !sugg.length; addr.setAttribute('aria-expanded', String(!!sugg.length)); if (active >= 0) addr.setAttribute('aria-activedescendant', `cf-ac-${active}`); else addr.removeAttribute('aria-activedescendant');
  };
  const closeAc = () => { sugg = []; active = -1; drawAc(); };
  const pickAc = async (i: number) => {
    const s = sugg[i]; if (!s) return; closeAc();
    clearAll(); source = { kind: 'new' }; propertyId = null; loc = null; q('.cf-source').innerHTML = '';
    if (s.kind === 'deal') { await applyDeal(s.ref as Deal); openAtReview(); }
    else if (s.kind === 'crm') { await applyCrm(s.ref as CrmDeal); openAtReview(); }
    else if (s.kind === 'property') await applyProperty(s.ref as PropertyRecord);
    else { const a = s.ref as { label: string; zip: string | null }; addr.value = a.label.split(',')[0]; zip = a.zip ?? null; city = a.label.split(',')[1]?.trim() ?? null; dealPhotoCount = photosOnFile(); await resolve(a.label); }
  };
  addr.addEventListener('input', () => {
    clearTimeout(t); const qq = addr.value.trim(); const ql = qq.toLowerCase();
    loc = null; locState = 'none'; q('.cf-loc').hidden = true; hideMap(); source = { kind: 'new' }; q('.cf-source').innerHTML = '';
    if (qq.length < 3) { closeAc(); return; }
    t = window.setTimeout(async () => {
      const local: Sugg[] = [
        ...h.rgDeals().filter((d) => d.address.toLowerCase().includes(ql)).slice(0, 4).map((d) => ({ kind: 'deal' as const, label: `${d.address}, ${d.city}`, sub: `${d.txId ?? d.id} · ${d.status.replace('_', ' ')}${d.verified ? ' · confirmed' : ''}`, ref: d })),
        ...h.properties().filter((p) => p.address.toLowerCase().includes(ql)).slice(0, 3).map((p) => ({ kind: 'property' as const, label: p.address, sub: p.id, ref: p })),
      ];
      sugg = local; active = -1; if (document.activeElement === addr) drawAc();
      ctrl?.abort(); ctrl = new AbortController(); const sig = ctrl.signal;
      const [crm, adr] = await Promise.all([
        opts.crmDeals.available ? apiGet<{ deals: CrmDeal[] }>(`/api/crm/deals?q=${encodeURIComponent(qq)}`).then((r) => r.deals, () => []) : Promise.resolve([] as CrmDeal[]),
        /^\d+[A-Za-z]?\s+\S{2,}/.test(qq) ? addressSuggest(qq, sig).catch(() => []) : Promise.resolve([]),
      ]);
      if (sig.aborted) return;
      const known = new Set(local.map((s) => s.label.split(',')[0].toLowerCase()));
      sugg = [...local, ...crm.filter((c) => !h.rgDeals().some((d) => d.txId && d.txId === c.txId)).map((c) => ({ kind: 'crm' as const, label: `${c.address}, ${c.city ?? ''}`, sub: `${c.id}${c.classification === 'jv' ? ' · JV' : ''}`, ref: c })),
        ...adr.filter((a) => !known.has(a.label.split(',')[0].toLowerCase())).slice(0, 4).map((a) => ({ kind: 'address' as const, label: a.label, sub: 'new closing', ref: a }))];
      if (document.activeElement === addr) drawAc();
    }, 220);
  });
  addr.addEventListener('keydown', (e) => {
    if (ac.hidden) { if (e.key === 'Enter') { e.preventDefault(); if (addr.value.trim().length > 5) void resolve(addr.value.trim()); } return; }
    if (e.key === 'ArrowDown') { active = (active + 1) % sugg.length; drawAc(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = (active - 1 + sugg.length) % sugg.length; drawAc(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); void pickAc(active >= 0 ? active : 0); }
    else if (e.key === 'Escape') { closeAc(); e.stopPropagation(); }
  });
  addr.addEventListener('blur', () => setTimeout(() => { closeAc(); if (!loc && locState !== 'looking' && addr.value.trim().length > 5 && form.isConnected) void resolve([addr.value.trim(), city, zip].filter(Boolean).join(', ')); }, 180));
  ac.addEventListener('mousedown', (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>('[data-i]'); if (li) { e.preventDefault(); void pickAc(Number(li.dataset.i)); } });

  // ---------------------------------------------------------------- JV partner and split
  const choosePartner = (p: Partner | null) => {
    partner = p; creatingPartner = false;
    q('.cf-partner-new').hidden = true; q('.cf-partner-pick').hidden = !!p;
    q('.cf-partner-chosen').innerHTML = p ? `<div class="cf-partner-card"><p><strong>${esc(p.name)}</strong>${p.tags.includes(opts.jvTag) ? ` <span class="tag approved">${esc(opts.jvTag)}</span>` : ''}</p>
      <p class="muted small">CRM contact ${esc(p.id)}. Contact details stay on the CRM contact record.</p>
      ${p.email || p.phone ? `<details class="small"><summary>Contact record</summary><p>${esc([p.email, p.phone].filter(Boolean).join(' · '))}</p></details>` : ''}
      <button type="button" class="btn ghost sm" data-cf-clearpartner>Change Partner</button></div>` : '';
    if (p) clearErr('jvPartner');
  };
  let pt = 0;
  el('partnerQ').addEventListener('input', () => {
    clearTimeout(pt); const qq = el('partnerQ').value.trim(); const ul = q('.cf-partner-list');
    if (qq.length < 2) { ul.innerHTML = ''; return; }
    pt = window.setTimeout(async () => {
      try {
        const r = await apiGet<{ contacts: Partner[]; configured?: boolean; needs?: string; error?: string; fixture?: boolean }>(`/api/partners?q=${encodeURIComponent(qq)}`);
        ul.innerHTML = r.configured === false ? `<li class="muted small">CRM not connected (${esc(r.needs ?? '')}). Partners cannot be searched or created yet.</li>` : r.error ? `<li class="err small">${esc(r.error)}</li>`
          : r.contacts.map((c, i) => `<li><button type="button" class="cf-pc" data-pi="${i}"><strong>${esc(c.name)}</strong>${c.tags.includes(opts.jvTag) ? ` <span class="tag approved">${esc(opts.jvTag)}</span>` : ''}</button></li>`).join('') || '<li class="muted small">No CRM contact matches. Create the partner instead.</li>';
        ul.querySelectorAll<HTMLElement>('[data-pi]').forEach((b) => b.addEventListener('click', () => choosePartner(r.contacts[Number(b.dataset.pi)])));
        if (r.fixture) ul.insertAdjacentHTML('beforeend', '<li class="muted small">Fixture CRM contacts (testing).</li>');
      } catch (e) { ul.innerHTML = `<li class="err small">${esc((e as Error).message)}</li>`; }
    }, 250);
  });
  const num = (n: string) => { const s = el(n)?.value.trim(); return s === '' || s == null ? null : Number(s); };
  const drawSplit = () => {
    const fee = num('assignmentFee'), share = num('jvPartnerFee');
    q('.cf-split').innerHTML = `<p class="cf-lab">Split summary</p><dl class="cf-split-dl">
      <dt>Amount being split</dt><dd>${usd(fee)} <span class="muted small">total assignment fee</span></dd>
      <dt>Partner share</dt><dd>${usd(share)}</dd>
      <dt>RG share</dt><dd>${fee != null && share != null ? usd(fee - share) : '—'}</dd></dl>
      <p class="muted small">Split basis: the total assignment fee from Closing Details. The partner payout is recorded separately and does not change the assignment fee.${fee == null ? ' Enter the assignment fee on Closing Details to see RG’s share.' : ''}</p>`;
  };

  // ---------------------------------------------------------------- photos staged before the closing exists
  const stage = async (files: File[]) => {
    const ul = q('.cf-staged');
    for (const file of files) {
      const id = uid(); const li = document.createElement('li'); li.textContent = `${file.name} · uploading…`; ul.append(li);
      try {
        const r = await fetch(`/api/photos?for=intake:${intakeId}`, { method: 'POST', body: file, credentials: 'same-origin', headers: { 'Content-Type': file.type, 'X-RG-Request': '1', 'X-Upload-Id': id, 'X-Filename': encodeURIComponent(file.name) } });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((j as { error?: string }).error ?? `Upload failed (${r.status})`);
        staged.push({ id: (j as { id: string }).id, name: file.name });
        li.innerHTML = `<img src="/api/photos/${encodeURIComponent((j as { id: string }).id)}" alt="" width="56" height="42"> ${esc(file.name)} · added`; clearErr('photos');
      } catch (e) { li.innerHTML = `<span class="err">${esc(file.name)}: ${esc((e as Error).message)}</span>`; }
    }
  };
  q<HTMLInputElement>('[data-cf-upload]').addEventListener('change', (e) => { const i = e.target as HTMLInputElement; const files = [...(i.files ?? [])]; i.value = ''; void stage(files); });

  // ---------------------------------------------------------------- Days to Close, fee check, Other explanations
  const dtc = () => {
    const c = el('contractDate').value, x = el('closeDate').value; const p = q('.cf-dtc');
    if (!c || !x) { p.textContent = 'Days to Close appears once both dates are entered.'; p.className = 'cf-dtc muted small'; return; }
    const n = daysToClose(c, x);
    p.textContent = n == null ? 'Days to Close: the closing date is earlier than the contract date.' : `Days to Close: ${n} calendar day${n === 1 ? '' : 's'}${n === 0 ? ' (same-day close)' : ''}`;
    p.className = `cf-dtc ${n == null ? 'err' : 'ok'}`;
  };
  const feeCheck = () => {
    const c = num('contractPrice'), d = num('dispoPrice'), f = num('assignmentFee'); const p = q('.cf-feecheck');
    p.textContent = c != null && d != null && f != null && Math.abs(d - c - f) > 1 ? `Check: the final dispo price minus the RG contract price is ${usd(d - c)}, but the assignment fee is ${usd(f)}. Use the amount in the closing paperwork.` : '';
    p.className = `cf-feecheck small${p.textContent ? ' warn' : ''}`;
  };
  const syncOther = () => { for (const n of ['worked', 'differently']) { const on = el<HTMLSelectElement>(n).value === OTHER; q(`[data-other="${n}"]`).hidden = !on; if (!on) clearErr(`${n}Other`); } };
  form.addEventListener('change', (e) => {
    const t2 = e.target as HTMLInputElement;
    if (t2.name === 'classification') { q('.cf-class-src').textContent = ''; drawSteps(); if (!isJv()) { clearErr('jvPartner'); clearErr('jvPartnerFee'); } }
    if (t2.name === 'worked' || t2.name === 'differently') syncOther();
    if (t2.name === 'contractDate' || t2.name === 'closeDate') dtc();
    if (['contractPrice', 'dispoPrice', 'assignmentFee'].includes(t2.name)) feeCheck();
    if (t2.name && t2.value) { clearErr(t2.name); t2.classList.remove('gap'); }
  });
  form.addEventListener('input', (e) => {
    const n = (e.target as HTMLInputElement).name;
    if (n === 'jvPartnerFee' || n === 'assignmentFee') drawSplit();
    if (n && n !== 'address' && n !== 'partnerQ') clearErr(n === 'pName' || n === 'pEmail' || n === 'pPhone' ? 'jvPartner' : n);
  });
  form.addEventListener('click', (e) => {
    const t2 = e.target as HTMLElement;
    if (t2.closest('[data-cf-newpartner]')) { creatingPartner = true; partner = null; q('.cf-partner-new').hidden = false; q('.cf-partner-pick').hidden = true; q('.cf-partner-chosen').innerHTML = ''; el('pName').focus(); }
    if (t2.closest('[data-cf-pickpartner]') || t2.closest('[data-cf-clearpartner]')) { choosePartner(null); el('partnerQ').focus(); }
    const g = t2.closest<HTMLElement>('[data-cf-goto]'); if (g) { clearAll(); go(g.dataset.cfGoto as Step); return; }
    const fx = t2.closest<HTMLElement>('[data-cf-fix]'); if (fx) { const f = fx.dataset.cfFix!; const p = problems(); if (p[f]) showErrors({ [f]: p[f] }, ''); else go((STEP_OF[f] ?? 'property') as Step, f); return; }
    const ed = t2.closest<HTMLElement>('[data-cf-edit]'); if (ed) { clearAll(); go(ed.dataset.cfEdit as Step); return; }
  });

  // ---------------------------------------------------------------- the record, its problems, errors beside each field
  const lesson = (n: 'worked' | 'differently') => ({ choice: el<HTMLSelectElement>(n).value || null, other: el<HTMLSelectElement>(n).value === OTHER ? el<HTMLTextAreaElement>(`${n}Other`).value.trim() || null : null });
  const record = () => {
    const jv = isJv();
    const partnerIn = !jv ? null : partner ? { contactId: partner.id, name: partner.name, email: partner.email, phone: partner.phone, tagged: partner.tags.includes(opts.jvTag) } : creatingPartner ? { create: { name: el('pName').value.trim(), email: el('pEmail').value.trim(), phone: el('pPhone').value.trim() } } : null;
    return {
      address: el('address').value.trim().split(',')[0] || null, city, zip, lon: loc?.lon ?? null, lat: loc?.lat ?? null, locationSource: loc?.how ?? null, propertyId,
      propertyType: el<HTMLSelectElement>('propertyType').value || null, beds: num('beds'), baths: num('baths'), sqft: num('sqft'), tier: el<HTMLSelectElement>('tier').value || null, condition: el('condition').value.trim() || null,
      contractDate: el('contractDate').value || null, closeDate: el('closeDate').value || null, contractPrice: num('contractPrice'), dispoPrice: num('dispoPrice'), assignmentFee: num('assignmentFee'),
      leadSource: el<HTMLSelectElement>('leadSource').value || null, classification: jv ? 'jv' : 'standard', jvPartner: partnerIn, jvPartnerFee: jv ? num('jvPartnerFee') : null,
      worked: lesson('worked'), differently: lesson('differently'),
    };
  };
  const propPhotoIds = () => [...form.querySelectorAll<HTMLInputElement>('[name=propPhoto]:checked')].map((x) => x.value);
  const problems = (): Record<string, string> => {
    const p = closingProblems({ ...record(), evidence: el<HTMLTextAreaElement>('evidence').value.trim(), photoCount: dealPhotoCount + staged.length + propPhotoIds().length }, { options: opts });
    if (el('address').value.trim() && !loc && !p.address) p.address = locState === 'choose' ? 'Choose the matching address from the list so the closing has a map location.' : 'The address is not placed on the map yet: choose the matching address or place the pin.';
    return p;
  };
  function clearErr(f: string) { const slot = form.querySelector(`[data-fe="${f}"]`); if (slot) slot.textContent = ''; const box = form.querySelector(`[data-f="${f}"]`); box?.classList.remove('has-err'); box?.querySelectorAll('input,select,textarea').forEach((i) => { i.classList.remove('invalid'); i.removeAttribute('aria-invalid'); }); }
  function clearAll() { for (const s of form.querySelectorAll('[data-fe]')) clearErr((s as HTMLElement).dataset.fe!); q('.fd-err').textContent = ''; }
  /** Mark each field with its reason; open the step of the first problem (in step order) and focus that field. */
  const showErrors = (fields: Record<string, string>, summary: string) => {
    clearAll();
    const order = [...FIELD_ORDER, 'confirmAck', ...Object.keys(fields).filter((k) => !FIELD_ORDER.includes(k) && k !== 'confirmAck')];
    const list = steps();
    let first: string | null = null; let firstAt = Infinity;
    for (const f of order) {
      const m = fields[f]; if (!m) continue;
      const slot = form.querySelector<HTMLElement>(`[data-fe="${f}"]`); const box = form.querySelector<HTMLElement>(`[data-f="${f}"]`);
      if (slot) slot.textContent = m;
      box?.classList.add('has-err');
      for (const i of box ? box.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([type=file]),select,textarea') : []) { i.classList.add('invalid'); i.setAttribute('aria-invalid', 'true'); i.setAttribute('aria-describedby', `cf-h-${f} cf-e-${f}`); }
      const at = list.indexOf((STEP_OF[f] ?? 'property') as Step);
      if (at >= 0 && at < firstAt) { firstAt = at; first = f; }
    }
    q('.fd-err').textContent = summary;
    if (first) go((STEP_OF[first] ?? 'property') as Step, first);
  };
  const stepProblems = (s: Step) => Object.fromEntries(Object.entries(problems()).filter(([f]) => (STEP_OF[f] ?? 'property') === s));
  const plural = (n: number) => (n === 1 ? 'one field needs' : `${n} fields need`);

  // ---------------------------------------------------------------- review
  const renderReview = () => {
    const r = record(); const p = problems(); const n = daysToClose(r.contractDate, r.closeDate);
    const conflicts: { field: string; text: string }[] = [];
    if (r.contractPrice != null && r.dispoPrice != null && r.assignmentFee != null && Math.abs(r.dispoPrice - r.contractPrice - r.assignmentFee) > 1) conflicts.push({ field: 'assignmentFee', text: `the assignment fee ${usd(r.assignmentFee)} differs from the dispo price minus the contract price (${usd(r.dispoPrice - r.contractPrice)}). Check the closing paperwork.` });
    const issues = FIELD_ORDER.filter((f) => p[f] && steps().includes((STEP_OF[f] ?? 'property') as Step)).map((f) => ({ field: f, text: p[f] }));
    q('.cf-issues').innerHTML = issues.length || conflicts.length ? `<div class="notice warn"><p><strong>${issues.length ? `${issues.length} item${issues.length === 1 ? '' : 's'} to fix before saving` : 'Check before saving'}</strong>${fromRecord ? ` · everything else is filled in from ${esc(fromRecord)}` : ''}. Click an item to edit it.</p><ul class="cf-issue-list">${issues.map((i) => `<li><button type="button" class="linkish" data-cf-fix="${i.field}">${esc(LABEL[i.field] ?? i.field)}</button>: ${esc(i.text)}</li>`).join('')}${conflicts.map((i) => `<li class="conflict"><button type="button" class="linkish" data-cf-fix="${i.field}">${esc(LABEL[i.field])}</button>: ${esc(i.text)}</li>`).join('')}</ul></div>`
      : `<p class="notice ok small">Everything required is filled in${fromRecord ? `, using values from ${esc(fromRecord)}` : ''}. Check the summary, then save.</p>`;
    const row = (k: string, v: string, f?: string) => `<div class="cf-rv-row${f && p[f] ? ' missing' : ''}"><dt>${k}</dt><dd>${v}</dd></div>`;
    const miss = '<em class="cf-miss">Missing</em>';
    const val = (x: unknown, fmt: (y: never) => string = (y) => esc(String(y))) => (x == null || x === '' ? miss : fmt(x as never));
    const typeLabel = TYPES.find(([v]) => v === r.propertyType)?.[1] ?? r.propertyType;
    const sec = (s: Step, body: string) => `<section class="cf-rv" data-rv="${s}"><header><h4>${STEP_TITLE[s]}</h4><button type="button" class="btn ghost sm" data-cf-edit="${s}" aria-label="Edit ${STEP_TITLE[s]}">Edit</button></header><dl>${body}</dl></section>`;
    const photoN = dealPhotoCount + staged.length + propPhotoIds().length;
    const lessonV = (l: { choice: string | null; other: string | null }) => (!l.choice ? miss : l.choice === OTHER ? `Other: ${l.other ? esc(l.other) : miss}` : esc(l.choice));
    const thumbs = [...form.querySelectorAll<HTMLImageElement>('.cf-photos-onfile img, .cf-staged img')].slice(0, 4).map((i) => `<img src="${esc(i.src)}" alt="" width="56" height="42">`).join('');
    q('.cf-review').innerHTML = [
      sec('property', row('Address', r.address ? `${esc(r.address)}${city ? `, ${esc(city)}` : ''}${zip ? ` ${esc(zip)}` : ''} ${loc ? '<span class="tag approved">Pin set</span>' : '<span class="tag">No pin</span>'}` : miss, 'address')
        + row('Property type', val(typeLabel), 'propertyType') + row('Bedrooms / bathrooms', `${val(r.beds)} bd · ${val(r.baths)} ba`, p.beds ? 'beds' : 'baths') + row('Finished square footage', val(r.sqft, (y: number) => `${y.toLocaleString('en-US')} sq ft`), 'sqft')
        + row('Rehab level', val(r.tier ? TIER_LABEL[r.tier as 'light'] ?? r.tier : null), 'tier')),
      sec('closing', row('Deal type', r.classification === 'jv' ? '<span class="tag jv">JV</span> Joint venture' : 'Standard (RG only)') + row('Lead source', val(r.leadSource), 'leadSource')
        + row('Contract date', val(r.contractDate, longDate), 'contractDate') + row('Closing date', val(r.closeDate, longDate), 'closeDate')
        + row('Days to Close', n == null ? (r.contractDate && r.closeDate ? '<em class="cf-miss">Closing date is before the contract date</em>' : miss) : `<strong class="cf-rv-dtc">${n}</strong> calendar day${n === 1 ? '' : 's'}`, 'closeDate')
        + row('RG contract price', val(r.contractPrice, usd), 'contractPrice') + row('Final dispo price', val(r.dispoPrice, usd), 'dispoPrice') + row('Assignment fee (total)', val(r.assignmentFee, usd), 'assignmentFee')),
      ...(r.classification === 'jv' ? [sec('jv', row('JV partner', partner ? `${esc(partner.name)} <span class="muted small">CRM contact ${esc(partner.id)}</span>` : creatingPartner && el('pName').value.trim() ? `${esc(el('pName').value.trim())} <span class="muted small">new CRM contact, tagged ${esc(opts.jvTag)}</span>` : miss, 'jvPartner')
        + row('Amount being split', val(r.assignmentFee, usd)) + row('Partner share', val(r.jvPartnerFee, usd), 'jvPartnerFee') + row('RG share', r.assignmentFee != null && r.jvPartnerFee != null ? usd(r.assignmentFee - r.jvPartnerFee) : '—'))] : []),
      sec('photos', row('Deal photos', photoN ? `${photoN} photo${photoN === 1 ? '' : 's'} <span class="cf-rv-thumbs">${thumbs}</span>` : miss, 'photos') + row('What worked', lessonV(r.worked), p.workedOther ? 'workedOther' : 'worked') + row('What we’d do differently', lessonV(r.differently), p.differentlyOther ? 'differentlyOther' : 'differently')
        + row('Closing evidence', val(el<HTMLTextAreaElement>('evidence').value.trim() || null), 'evidence')),
    ].join('');
  };

  // ---------------------------------------------------------------- navigation and submit
  q('[data-cf-back]').addEventListener('click', () => { const l = steps(); const i = l.indexOf(step); if (i > 0) { clearAll(); go(l[i - 1]); } });
  q('[data-cf-next]').addEventListener('click', () => {
    const bad = stepProblems(step); const n = Object.keys(bad).length;
    if (n) { showErrors(bad, `Can’t continue yet: ${plural(n)} attention on this step.`); return; }
    clearAll(); const l = steps(); go(l[l.indexOf(step) + 1]);
  });
  const submit = async (confirmNow: boolean) => {
    const bad = problems();
    if (confirmNow && !(el<HTMLInputElement>('confirmAck')?.checked)) bad.confirmAck = 'Tick the box to confirm you reviewed the closing evidence.';
    const n = Object.keys(bad).length;
    if (n) { showErrors(bad, `Not saved: ${plural(n)} attention.`); return; }
    const btns = form.querySelectorAll<HTMLButtonElement>('[data-cf-save],[data-cf-confirm]'); btns.forEach((b) => { b.disabled = true; }); q(confirmNow ? '[data-cf-confirm]' : '[data-cf-save]').setAttribute('aria-busy', 'true');
    try {
      const r = await apiPost<{ deal: TxExtra; partner: { status: string; detail: string } | null; crmSync: { status: string; detail: string } }>('/api/closings', { requestId, intakeId, source, record: record(), evidence: el<HTMLTextAreaElement>('evidence').value.trim(), confirm: confirmNow, evidenceReviewed: confirmNow, propertyPhotoIds: propPhotoIds(), where: 'deal-map/closing-form' });
      close();
      await h.after(r.deal.id, !!r.deal.verified);
      h.toast(`Closing ${r.deal.verified ? 'confirmed' : 'saved for review'}: ${r.deal.address}. Days to Close: ${r.deal.daysToClose ?? '—'}.${r.partner ? ` ${r.partner.detail}` : ''}`);
    } catch (er) {
      const fields = (er as Error & { fields?: Record<string, string> }).fields;
      if (fields) showErrors(fields, (er as Error).message); else q('.fd-err').textContent = (er as Error).message;
      btns.forEach((b) => { b.disabled = false; b.removeAttribute('aria-busy'); });
    }
  };
  q('[data-cf-save]').addEventListener('click', () => void submit(false));
  form.querySelector('[data-cf-confirm]')?.addEventListener('click', () => void submit(true));
  form.addEventListener('submit', (e) => { e.preventDefault(); if (step === 'review') void submit(false); else q<HTMLButtonElement>('[data-cf-next]').click(); });

  // ---------------------------------------------------------------- start: a new closing at Property, an existing record at Review & Save
  syncOther(); dtc(); photosOnFile(); drawSplit();
  if (start.deal) { await applyDeal(start.deal); openAtReview(); return; }
  if (start.address) { loc = { lon: start.address.lon, lat: start.address.lat, label: start.address.label, how: 'geocoder' }; el('address').value = start.address.label.split(',')[0]; pinned(start.address.label, 'your Deal Map search'); }
  go('property', 'address');
}
