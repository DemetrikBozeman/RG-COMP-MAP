// Offer guidance for a subject: the RG formula as a cross-check, a comp-based range from verified
// as-is buyer exits where they exist, and plain-language review items that say what is wrong,
// why it matters and what staff can do about it. Nothing here approves anything.
import { k, money, miles, TIER_LABEL, type Comp, type Dataset, type Tier, type Zone } from './data';
import type { RangeRecord } from './api';

/** Mirrors data/pricing.json → formula (RG cheat sheet). */
export const FORMULA = { cushion: 10000, closing: 8000, assignment: 10000 };
export const REPAIR: Record<Tier, [number, number]> = { light: [15000, 20000], medium: [25000, 30000], heavy: [35000, 40000] };

export interface ReviewAction { label: string; action: string; data?: Record<string, string>; approverOnly?: boolean }
export interface ReviewItem { id: string; title: string; what: string; why: string; actions: ReviewAction[]; tone?: 'review' | 'info' }
export interface ExitEvidence { id: string; address: string; price: number; mi: number | null; basis: string; tier: Tier | null; date: string | null }
export interface Guidance {
  zone: Zone | null; tier: Tier; scopeLabel: string;
  formula: { low: number | null; high: number | null; buyPct: number | null; arv: [number | null, number | null]; available: boolean };
  exits: ExitEvidence[]; exitRange: [number, number] | null; compOffer: [number, number] | null;
  range: RangeRecord | null; status: 'approved' | 'draft' | 'none'; disagreement: number | null; review: ReviewItem[];
  /** Which level the range comes from: a neighborhood band, or the ZIP (also when the subject's neighborhood has no band yet). */
  level: 'neighborhood' | 'zip';
}

const quart = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const q = (p: number) => { const i = (s.length - 1) * p; const lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); }; return s.length < 4 ? [s[0], s[s.length - 1]] as [number, number] : [q(0.25), q(0.75)] as [number, number]; };

/** Verified as-is buyer exits: RG dispo prices from the deal sheet / Dispo closing records, and source
 *  closings with a verified price. Advertised prices and Sold badges never count. */
export function exitPrice(c: Comp): { price: number; basis: string } | null {
  if (c.dealId && c.dispoPrice != null) return { price: c.dispoPrice, basis: 'RG dispo price (RG closing record)' };
  if (c.closingVerified && c.prices?.verifiedClosing != null) return { price: c.prices.verifiedClosing, basis: 'Verified closing price' };
  return null;
}

export function computeGuidance(data: Dataset, opts: {
  subject: { lon: number; lat: number; zoneZip: string | null } | null; zip: string | null; tier: Tier; selected: Comp[]; ranges: RangeRecord[]; radiusMi?: number;
  neighborhood?: { id: string; name: string } | null; approver: boolean; locationPrecision?: string | null; factConflicts?: string[];
}): Guidance {
  const zone = opts.zip ? data.zones[opts.zip] ?? null : null;
  const tier = opts.tier;
  const g = zone?.guidance[tier];
  const formula = { low: g?.maoLow ?? null, high: g?.maoHigh ?? null, buyPct: g?.buyPct ?? null, arv: [zone?.arvMin ?? null, zone?.arvMax ?? null] as [number | null, number | null], available: !!zone?.approved && g?.maoLow != null };
  const at = opts.subject ? [opts.subject.lon, opts.subject.lat] as [number, number] : null;
  const dist = (c: Comp) => (at && c.lon != null ? miles(at, [c.lon, c.lat!]) : null);
  // Evidence: the selected comps' verified exits first; otherwise RG exits at this tier nearby / in this ZIP.
  const fromSel = opts.selected.map((c) => ({ c, e: exitPrice(c) })).filter((x) => x.e);
  const pool = fromSel.length ? fromSel : data.comps.map((c) => ({ c, e: exitPrice(c) }))
    .filter((x) => x.e && (x.c.tier == null || x.c.tier === tier) && ((at && dist(x.c) != null && dist(x.c)! <= (opts.radiusMi ?? 2)) || (!at && x.c.zip === opts.zip)));
  const exits: ExitEvidence[] = pool.map(({ c, e }) => ({ id: c.id, address: c.address, price: e!.price, mi: dist(c), basis: e!.basis, tier: c.tier, date: c.soldDate ?? null })).sort((a, b) => (a.mi ?? 99) - (b.mi ?? 99));
  const exitRange = exits.length ? quart(exits.map((x) => x.price)) : null;
  const compOffer = exitRange ? [exitRange[0] - FORMULA.assignment - FORMULA.closing, exitRange[1] - FORMULA.assignment - FORMULA.closing] as [number, number] : null;
  const find = (scope: string) => opts.ranges.find((r) => r.id === `${scope}:${tier}` && r.status !== 'rejected') ?? null;
  const nbRange = opts.neighborhood ? find(`neighborhood:${opts.neighborhood.id}`) : null;
  const range = nbRange ?? find(`zip:${opts.zip}`);
  const level: Guidance['level'] = nbRange ? 'neighborhood' : 'zip';
  const status: Guidance['status'] = range?.status === 'approved' ? 'approved' : range || formula.available ? 'draft' : 'none';
  const mid = (a: number | null, b: number | null) => (a == null || b == null ? null : (a + b) / 2);
  const fm = mid(formula.low, formula.high), cm = compOffer ? mid(compOffer[0], compOffer[1]) : null;
  const disagreement = fm != null && cm != null && Math.max(Math.abs(fm), Math.abs(cm)) > 0 ? Math.abs(fm - cm) / Math.max(Math.abs(fm), Math.abs(cm)) : null;
  const zipLabel = zone ? `${zone.name} · ZIP ${zone.zip}` : opts.zip ? `ZIP ${opts.zip}` : 'Outside the mapped offer zones';
  const scopeLabel = nbRange ? `${opts.neighborhood!.name} (neighborhood band)` : opts.neighborhood ? `${zipLabel} · ZIP-level guidance (${opts.neighborhood.name} has no band at this tier yet)` : zipLabel;

  const review: ReviewItem[] = [];
  const key = opts.neighborhood ? opts.neighborhood.id : opts.zip ?? '';
  const proposeAct: ReviewAction = { label: range ? 'Revise draft range' : 'Propose a draft range', action: 'range-propose', data: { scope: opts.neighborhood ? 'neighborhood' : 'zip', key, rtier: tier } };
  const approveAct: ReviewAction = { label: 'Approve range…', action: 'range-approve', data: { id: range?.id ?? '' }, approverOnly: true };
  if (!opts.zip) review.push({ id: 'no-zone', title: 'Outside the mapped offer zones', what: 'This address is not inside any ZIP zone RG has mapped, so no offer band or formula inputs apply.', why: 'Without an ARV range and repair band the RG formula cannot run; any number here would be a guess.', actions: [{ label: 'Widen comp search', action: 'req-widen' }, { label: 'Add a closed RG deal nearby', action: 'deal-add' }] });
  else if (!formula.available) review.push({ id: 'no-inputs', title: 'Missing pricing inputs', what: `${zone?.name ?? `ZIP ${opts.zip}`} has no approved ARV range in RG's cheat sheet, so the RG formula cannot produce a band.`, why: 'Quoting without an ARV range risks overpaying; the band stays "Review needed" until inputs or a reviewed range exist.', actions: [proposeAct, { label: 'Add evidence: select verified sales', action: 'req-verified' }, ...(range && range.status === 'draft' ? [approveAct] : [])] });
  if (exits.length < 3) review.push({ id: 'thin', title: (level === 'zip' && opts.zip ? 'ZIP-level guidance, thin evidence: ' : '') + (exits.length ? `only ${exits.length} verified closing${exits.length === 1 ? '' : 's'} near here` : 'no verified closings near here').replace(/^./, (c) => (level === 'zip' && opts.zip ? c : c.toUpperCase())), what: `${exits.length} verified as-is buyer exit${exits.length === 1 ? '' : 's'} at ${TIER_LABEL[tier]} rehab ${opts.selected.length ? 'in the selected comps' : `within ${opts.radiusMi ?? 2} mi`}. Asking prices and Sold badges are not counted.`, why: 'Fewer than three closings cannot show a reliable resale range, so the comp-based range is shown for reference only.', actions: [{ label: 'Widen comp search', action: 'req-widen' }, { label: 'Add a closed RG deal', action: 'deal-add' }] });
  if (status === 'draft') review.push({ id: 'draft', tone: 'info', title: range ? `Draft range proposed by ${range.proposedBy}` : 'Band is Draft', what: range ? `${k(range.low)}–${k(range.high)} at ${TIER_LABEL[tier]} rehab, proposed ${range.proposedAt.slice(0, 10)}: “${range.rationale}”` : 'The formula band has not been reviewed for this zone and tier.', why: 'Draft bands are research figures, not approved for quoting sellers.', actions: [proposeAct, ...(range ? [approveAct] : [])] });
  if (disagreement != null && disagreement > 0.3) review.push({ id: 'disagree', title: 'Formula and comps disagree', what: `The RG formula suggests ${formula.low != null ? `${k(formula.low)}–${k(formula.high!)}` : '—'}, verified exits suggest ${k(compOffer![0])}–${k(compOffer![1])} (${Math.round(disagreement * 100)}% apart at the midpoints).`, why: 'A gap this large means either the ARV inputs are stale or the comps are not comparable; a reviewer should decide which to trust.', actions: [proposeAct, ...(range ? [approveAct] : [])] });
  if (opts.locationPrecision === 'street') review.push({ id: 'geo', title: 'Uncertain location', what: 'The geocoder matched the street but not the house number, so the pin, distances and zone may be off.', why: 'Comp distances and the zone (and so the band) depend on the pin.', actions: [{ label: 'Search the address again with the city', action: 'subject-research' }, { label: 'Move the subject pin', action: 'subject-move' }] });
  for (const f of opts.factConflicts ?? []) review.push({ id: `fact-${f}`, title: 'Conflicting property facts', what: f, why: 'Beds, baths and square footage drive which comps are comparable.', actions: [{ label: 'Correct subject details', action: 'subject-edit' }] });
  return { zone, tier, scopeLabel, formula, exits, exitRange, compOffer, range, status, disagreement, review, level };
}

// ---------------------------------------------------------------- report gap check
export interface Gap { id: string; text: string; fix: string }
export function gapCheck(rows: { comp: Comp; distanceMi: number | null }[], subject: { details?: Record<string, unknown> } | null): Gap[] {
  const gaps: Gap[] = [];
  const n = rows.length;
  const verified = rows.filter((r) => exitPrice(r.comp)).length;
  const asking = rows.filter((r) => !r.comp.dealId && !r.comp.closingVerified && (r.comp.price != null)).length;
  if (n && !verified) gaps.push({ id: 'no-verified', text: `${asking === n ? `${n === 1 ? 'One asking price' : `${['', '', 'Two', 'Three', 'Four', 'Five', 'Six'][n] ?? n} asking prices`} selected` : 'No verified sale selected'}. Add a verified sale to support a resale estimate.`, fix: 'Select an RG closing or a comp with a verified closing price.' });
  if (n && n < 3) gaps.push({ id: 'few', text: `Only ${n} comp${n === 1 ? '' : 's'} selected.`, fix: 'Most reviews expect at least three comparable properties.' });
  const far = rows.filter((r) => r.distanceMi != null && r.distanceMi > 2).length;
  if (far) gaps.push({ id: 'far', text: `${far} selected comp${far === 1 ? ' is' : 's are'} more than 2 miles from the subject.`, fix: 'Prefer closer comps or explain why the area is comparable.' });
  const unpinned = rows.filter((r) => r.comp.lon == null || r.comp.locationReview?.length).length;
  if (unpinned) gaps.push({ id: 'loc', text: `${unpinned} selected comp${unpinned === 1 ? ' has' : 's have'} a location that needs review.`, fix: 'Check the address or propose a pin correction before relying on distance.' });
  const undated = rows.filter((r) => !(r.comp.soldDate ?? r.comp.observedDate)).length;
  if (undated) gaps.push({ id: 'undated', text: `${undated} selected comp${undated === 1 ? ' has' : 's have'} no recorded date.`, fix: 'RG closings without a close date cannot show how recent the evidence is.' });
  const nosize = rows.filter((r) => r.comp.sqft == null).length;
  if (nosize) gaps.push({ id: 'sqft', text: `${nosize} selected comp${nosize === 1 ? ' is' : 's are'} missing square footage.`, fix: 'Price per square foot cannot be compared for those comps.' });
  // A confirmed RG closing shows its final dispo price as Sold price in the Buyer Comp Report; without one the buyer copy says so.
  const noDispo = rows.filter((r) => r.comp.dealId && r.comp.closeVerified && !((r.comp.dispoPrice ?? 0) > 0)).map((r) => r.comp.address);
  if (noDispo.length) gaps.push({ id: 'dispo', text: `${noDispo.length === 1 ? 'A confirmed RG closing has' : `${noDispo.length} confirmed RG closings have`} no final dispo price (${noDispo.join('; ')}), so the Buyer Comp Report will say “Sold price unavailable”.`, fix: 'Ask dispositions to record the final dispo price on the deal (Deal Map → Edit deal information). The purchase price is never shown instead.' });
  const d = subject?.details ?? {};
  const missing = ['propertyType', 'beds', 'baths', 'sqft', 'condition'].filter((f) => d[f] == null || d[f] === '');
  if (missing.length) gaps.push({ id: 'subject', text: `Subject details missing: ${missing.join(', ').replace('propertyType', 'property type')}.`, fix: 'Fill in the subject details so comparability can be judged.' });
  return gaps;
}
export const moneyOr = (v: number | null | undefined, none = 'Not recorded') => (v == null ? none : money(v));
