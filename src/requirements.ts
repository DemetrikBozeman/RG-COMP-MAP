// Comp requirements for the subject: which records count as candidates. Picks are never removed by
// a filter; the list says when selected comps are hidden by the current requirements.
import { esc, miles, COMP_SOURCES, COMP_SOURCE_LABEL, compSource, type Comp, type SourceId, type Tier } from './data';
import { exitPrice } from './guidance';

export type PriceType = 'advertised' | 'verified' | 'rg-contract' | 'rg-dispo';
export const PRICE_TYPE_LABEL: Record<PriceType, string> = { advertised: 'Asking price (advertised)', verified: 'Confirmed sale price', 'rg-contract': 'RG contract price', 'rg-dispo': 'RG dispo price' };
export type Condition = Tier | 'unknown';
export interface Requirements {
  radius: number; sameZone: boolean; types: string[]; bedsMin: number | null; bedsMax: number | null; bathsMin: number | null; sqftMin: number | null; sqftMax: number | null;
  conditions: Condition[]; priceTypes: PriceType[]; verifiedOnly: boolean; days: 30 | 90 | 180 | 365 | 0 | -1; from: string | null; to: string | null; includeUndated: boolean;
}
export const DEFAULT_REQ: Requirements = { radius: 2, sameZone: false, types: [], bedsMin: null, bedsMax: null, bathsMin: null, sqftMin: null, sqftMax: null, conditions: [], priceTypes: [], verifiedOnly: false, days: 0, from: null, to: null, includeUndated: true };

/** Which date a record is filtered on, said out loud: RG closings use the closing date, source
 *  listings use the date the listing was observed (not a sale date). */
export function compDate(c: Comp): { date: string | null; basis: string } {
  if (c.dealId) return { date: c.soldDate ?? null, basis: 'closing date' };
  if (c.closingVerified) return { date: c.prices?.newClosingDate ?? c.observedDate ?? null, basis: c.prices?.newClosingDate ? 'closing date' : 'observed listing date' };
  return { date: c.observedDate ?? null, basis: 'observed listing date' };
}
export function priceTypes(c: Comp): PriceType[] {
  const t: PriceType[] = [];
  if (c.dealId) { if (c.soldPrice != null) t.push('rg-contract'); if (c.dispoPrice != null) t.push('rg-dispo'); }
  else { if (c.price != null) t.push('advertised'); if (c.closingVerified) t.push('verified'); }
  return t;
}
export const conditionOf = (c: Comp): Condition => c.tier ?? 'unknown';

export function matches(c: Comp, r: Requirements, ctx: { at: [number, number] | null; zip: string | null; sources: Set<SourceId>; today: string }) {
  const why: string[] = [];
  if (!ctx.sources.has(compSource(c))) why.push('source filtered off');
  const mi = ctx.at && c.lon != null ? miles(ctx.at, [c.lon, c.lat!]) : null;
  if (mi == null) why.push('no pin'); else if (mi > r.radius) why.push(`${mi.toFixed(1)} mi away`);
  if (r.sameZone && c.zip !== ctx.zip) why.push('other ZIP');
  if (r.types.length && !r.types.includes(c.propertyType ?? 'Unknown')) why.push('type');
  if (r.bedsMin != null && (c.beds == null || c.beds < r.bedsMin)) why.push('beds');
  if (r.bedsMax != null && (c.beds == null || c.beds > r.bedsMax)) why.push('beds');
  if (r.bathsMin != null && (c.baths == null || c.baths < r.bathsMin)) why.push('baths');
  if (r.sqftMin != null && (c.sqft == null || c.sqft < r.sqftMin)) why.push('sq ft');
  if (r.sqftMax != null && (c.sqft == null || c.sqft > r.sqftMax)) why.push('sq ft');
  if (r.conditions.length && !r.conditions.includes(conditionOf(c))) why.push('condition');
  if (r.priceTypes.length && !priceTypes(c).some((t) => r.priceTypes.includes(t))) why.push('price type');
  if (r.verifiedOnly && !exitPrice(c)) why.push('not a verified sale');
  if (r.days !== 0) {
    const { date } = compDate(c);
    const from = r.days === -1 ? r.from : new Date(Date.parse(ctx.today) - r.days * 864e5).toISOString().slice(0, 10);
    const to = r.days === -1 ? r.to : ctx.today;
    if (!date) { if (!r.includeUndated) why.push('undated'); }
    else if ((from && date < from) || (to && date > to)) why.push('outside date window');
  }
  return { ok: !why.length, why, mi };
}
export const RADII = [0.5, 1, 2, 3, 5, 10, 25];
/** The next radius in RG's sequence (0.5, 1, 2, 3, 5, 10, 25 mi), or null at the widest. */
export const nextRadius = (r: number) => RADII.find((m) => m > r) ?? null;
/** Widen the search to the next radius. Every other Comp Filter is kept. */
export function widen(r: Requirements): Requirements {
  return { ...r, radius: nextRadius(r.radius) ?? r.radius };
}
export const reqActiveCount = (r: Requirements) => [r.sameZone, r.types.length, r.bedsMin != null || r.bedsMax != null, r.bathsMin != null, r.sqftMin != null || r.sqftMax != null, r.conditions.length, r.priceTypes.length, r.verifiedOnly, r.days !== 0].filter(Boolean).length;

export function requirementsForm(r: Requirements, sources: Set<SourceId>, types: string[], open: boolean) {
  const chk = (name: string, value: string, on: boolean, label: string) => `<label class="chk"><input type="checkbox" data-req="${name}" value="${esc(value)}"${on ? ' checked' : ''}>${esc(label)}</label>`;
  const numIn = (name: string, v: number | null, ph: string) => `<input type="number" inputmode="numeric" data-req="${name}" value="${v ?? ''}" placeholder="${ph}" aria-label="${ph}">`;
  const n = reqActiveCount(r);
  const next = nextRadius(r.radius);
  return `<details class="req"${open ? ' open' : ''}><summary>Comp Filters <span class="muted">· ${r.radius} mi${n ? ` · ${n} more` : ''}${r.days ? ` · ${r.days === -1 ? 'custom dates' : `last ${r.days} days`}` : ''}</span></summary>
    <div class="req-grid">
      <details class="req-help"><summary>How Comp Filters work</summary>
        <p><strong>RG comp standards:</strong> the best comps are confirmed as-is sales (an RG closing confirmed by dispositions, or a sale with a confirmed price) of the same property type, close by, recent, and in similar condition. Asking prices and Sold listings show the market but are not confirmed sale prices.</p>
        <ul><li><strong>Radius</strong>: distance from the property. Start close; widen one step at a time.</li><li><strong>Same ZIP zone</strong>: only comps in this Offer Zone.</li><li><strong>Source</strong>: RG closings and outside listings.</li><li><strong>Property type, beds, baths, sq ft</strong>: comps missing a value are excluded when you set that filter.</li><li><strong>Comp rehab level</strong>: the comp’s condition; separate from this property’s rehab level. Unknown means not recorded.</li><li><strong>Price type</strong>: asking price, confirmed sale price, RG contract or dispo price.</li><li><strong>Date</strong>: closing date for RG closings, observed listing date for listings.</li></ul>
        <p>Each comp says why it matches your filters and what still needs verification. Comps already in the report are never removed by a filter.</p></details>
      <label>Radius <select data-req="radius">${RADII.map((m) => `<option value="${m}"${m === r.radius ? ' selected' : ''}>${m} mi</option>`).join('')}</select></label>
      ${chk('sameZone', '1', r.sameZone, 'Same ZIP zone only')}
      <fieldset><legend>Source</legend>${COMP_SOURCES.map((s) => chk('source', s, sources.has(s), COMP_SOURCE_LABEL[s])).join('')}</fieldset>
      <fieldset><legend>Property type</legend>${types.map((t) => chk('types', t, r.types.includes(t), t)).join('')}</fieldset>
      <fieldset class="range"><legend>Beds</legend>${numIn('bedsMin', r.bedsMin, 'min')}–${numIn('bedsMax', r.bedsMax, 'max')}<span>Baths ≥</span>${numIn('bathsMin', r.bathsMin, 'min')}</fieldset>
      <fieldset class="range"><legend>Sq ft</legend>${numIn('sqftMin', r.sqftMin, 'min')}–${numIn('sqftMax', r.sqftMax, 'max')}</fieldset>
      <fieldset><legend>Comp rehab level <span class="muted small">(Comp Filter)</span></legend>${(['light', 'medium', 'heavy', 'unknown'] as Condition[]).map((c) => chk('conditions', c, r.conditions.includes(c), c === 'unknown' ? 'Unknown' : c[0].toUpperCase() + c.slice(1))).join('')}</fieldset>
      <fieldset><legend>Price type</legend>${(Object.keys(PRICE_TYPE_LABEL) as PriceType[]).map((t) => chk('priceTypes', t, r.priceTypes.includes(t), PRICE_TYPE_LABEL[t])).join('')}${chk('verifiedOnly', '1', r.verifiedOnly, 'Confirmed sales only')}</fieldset>
      <fieldset class="dates"><legend>Date</legend>
        <div class="seg" role="radiogroup" aria-label="Date window">${([[0, 'Any'], [30, '30 d'], [90, '90 d'], [180, '180 d'], [365, '365 d'], [-1, 'Custom']] as [number, string][]).map(([d, l]) => `<button type="button" role="radio" data-req-days="${d}" aria-checked="${r.days === d}">${l}</button>`).join('')}</div>
        ${r.days === -1 ? `<span class="custom"><input type="date" data-req="from" value="${r.from ?? ''}" aria-label="From">–<input type="date" data-req="to" value="${r.to ?? ''}" aria-label="To"></span>` : ''}
        ${chk('includeUndated', '1', r.includeUndated, 'Include records with no date')}
        <p class="muted small">Date basis: <strong>closing date</strong> for RG closings (not recorded on the current deal sheet) and <strong>observed listing date</strong> for outside listings (when the listing was captured, not a sale date).</p>
      </fieldset>
    </div>
    <div class="req-actions"><button type="button" class="btn ghost" data-action="req-reset">Reset filters</button>${next ? `<button type="button" class="btn ghost" data-action="req-widen">Widen to ${next} mi</button>` : ''}</div>
  </details>`;
}
