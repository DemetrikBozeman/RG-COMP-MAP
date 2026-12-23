// Repair estimating for Generate Offer Estimate → Condition & Repairs.
// Pure functions over a configurable price book (no DOM), so the server, the panel and tests share one calculation.
//
// The working repair range comes from one of three bases:
//   allowance        the selected rehab tier's allowance (scaled by finished square footage where the rule says so)
//   itemized         known repairs only (no tier selected)
//   allowance+items  the tier allowance plus known repairs the allowance does not already cover
// Work an allowance covers is listed as "Included in … allowance" and charged once.
//
// PRICE BOOK STATUS: the rates below are TEST RATES for layout and arithmetic checks. RG has not supplied approved
// pricing yet; every screen that shows a figure from this book labels it "Test rates". Replace PRICE_BOOK (or load an
// approved book with the same shape) and bump its version; saved assessments keep the prices they were saved with.
import type { Tier } from './data';

export type RepairTier = 'updating' | 'light' | 'medium' | 'heavy' | 'unknown';
export const REPAIR_TIERS: Exclude<RepairTier, 'unknown'>[] = ['updating', 'light', 'medium', 'heavy'];
export type Unit = 'sqft' | 'room' | 'each' | 'roofsq' | 'allowance';
export type Range = [number, number];

export interface TierRule {
  label: string; short: string; desc: string;
  /** Cost per finished square foot (low, high); the allowance scales with house size when scale is true. */
  perSqft: Range; min: Range; scale: boolean;
  /** Item keys the allowance already includes: "item", "item:scope" or "item:scope:area". */
  covers: string[];
  /** The zone pricing tier this level uses (zones are priced Light / Medium / Heavy). */
  zoneTier: Tier;
}
export interface ScopeDef {
  id: string; label: string; unit: Unit; price: Range | null;
  /** Default quantity: from finished sq ft (× areaPct), bathrooms, roof area, or a fixed count. null = staff must enter it. */
  qty: 'sqft' | 'baths' | 'roof' | number | null;
  /** Share of finished sq ft assumed affected, by area choice (sqft-based scopes on area items). */
  areaPct?: { whole: number; partial: number };
  /** A major system or structural scope: counted when suggesting a rehab tier. */
  major?: boolean;
  ref: string;
}
export interface ItemDef { id: string; label: string; area?: boolean; scopes: ScopeDef[]; ref: string }
export interface PriceBook { version: string; status: 'test' | 'approved'; label: string; roofFactor: number; tiers: Record<Exclude<RepairTier, 'unknown'>, TierRule>; items: ItemDef[] }

const sq = (id: string, label: string, unit: Unit, price: Range | null, qty: ScopeDef['qty'], extra: Partial<ScopeDef> = {}, item = ''): ScopeDef => ({ id, label, unit, price, qty, ref: `RG-REPAIR.${item}.${id}`.toUpperCase(), ...extra });
const item = (id: string, label: string, scopes: ((item: string) => ScopeDef)[], area = false): ItemDef => ({ id, label, area, ref: `RG-REPAIR.${id}`.toUpperCase(), scopes: scopes.map((f) => f(id)) });
const S = (id: string, label: string, unit: Unit, price: Range | null, qty: ScopeDef['qty'], extra: Partial<ScopeDef> = {}) => (it: string) => sq(id, label, unit, price, qty, extra, it);
const AREA = { whole: 1, partial: 0.4 };
const FLOOR_AREA = { whole: 0.85, partial: 0.4 };

/** TEST RATES: not RG-approved. */
export const PRICE_BOOK: PriceBook = {
  version: 'rg-test-2026-12-22', status: 'test', label: 'Test rates (RG pricing not supplied yet)',
  roofFactor: 1.3,
  tiers: {
    updating: { label: 'Light Updating', short: 'Updating', desc: 'Cosmetic refresh only: paint, minor flooring, fixtures. Move-in ready after clean-up.', perSqft: [3, 5], min: [4000, 7000], scale: true, covers: ['paint:interior', 'flooring:repair:partial'], zoneTier: 'light' },
    light: { label: 'Light Rehab', short: 'Light', desc: 'Livable, with cosmetic work and small repairs: paint, flooring, minor kitchen and bath updates.', perSqft: [10, 14], min: [12000, 16000], scale: true,
      covers: ['paint:interior', 'flooring:repair', 'flooring:replace:partial', 'kitchen:repair', 'bathrooms:repair', 'plumbing:repair', 'electrical:repair', 'water-heater'], zoneTier: 'light' },
    medium: { label: 'Medium Rehab', short: 'Medium', desc: 'Several rooms or one major system need work, such as kitchen and baths or HVAC, but no gut.', perSqft: [18, 24], min: [20000, 26000], scale: true,
      covers: ['paint', 'flooring', 'kitchen:repair', 'bathrooms:repair', 'plumbing:repair', 'electrical:repair', 'hvac:repair', 'roof:repair', 'exterior:repair', 'water-heater'], zoneTier: 'medium' },
    heavy: { label: 'Heavy Rehab', short: 'Heavy', desc: 'Gut rehab or several major systems: roof, electrical, plumbing, HVAC. Foundation work is always priced separately.', perSqft: [28, 40], min: [30000, 40000], scale: true,
      covers: ['paint', 'flooring', 'kitchen', 'bathrooms', 'plumbing', 'electrical', 'hvac', 'roof', 'exterior:repair', 'water-heater', 'windows'], zoneTier: 'heavy' },
  },
  items: [
    item('paint', 'Paint', [S('interior', 'Interior', 'sqft', [1.75, 3], 'sqft', { areaPct: AREA }), S('exterior', 'Exterior', 'sqft', [1.5, 2.75], 'sqft', { areaPct: AREA })], true),
    item('flooring', 'Flooring', [S('repair', 'Repair / refinish', 'sqft', [2, 3.5], 'sqft', { areaPct: FLOOR_AREA }), S('replace', 'Replace', 'sqft', [3.5, 6], 'sqft', { areaPct: FLOOR_AREA })], true),
    item('kitchen', 'Kitchen', [S('repair', 'Refresh', 'allowance', [4000, 8000], 1), S('replace', 'Full remodel', 'allowance', [14000, 22000], 1)]),
    item('bathrooms', 'Bathrooms', [S('repair', 'Refresh', 'room', [2500, 4500], 'baths'), S('replace', 'Full remodel', 'room', [7000, 12000], 'baths')]),
    item('roof', 'Roof', [S('repair', 'Repair', 'allowance', [750, 2500], 1), S('replace', 'Replace', 'roofsq', [450, 650], 'roof', { major: true })]),
    item('foundation', 'Foundation', [S('minor', 'Minor (cracks, sealing)', 'allowance', [1500, 4000], 1), S('repair', 'Repair (piers, leveling)', 'allowance', [6000, 12000], 1, { major: true })]),
    item('electrical', 'Electrical', [S('repair', 'Repair', 'allowance', [500, 1800], 1), S('major', 'Major (panel, rewire)', 'sqft', [4, 7], 'sqft', { major: true })]),
    item('plumbing', 'Plumbing', [S('repair', 'Repair', 'allowance', [500, 1800], 1), S('repipe', 'Repipe', 'sqft', [3, 5], 'sqft', { major: true })]),
    item('hvac', 'HVAC', [S('repair', 'Repair', 'allowance', [400, 1500], 1), S('replace', 'Replace system', 'each', [6500, 9500], 1, { major: true })]),
    item('water-heater', 'Water heater', [S('replace', 'Replace', 'each', [1200, 1900], 1)]),
    item('windows', 'Windows', [S('replace', 'Replace', 'each', [450, 750], null)]),
    item('exterior', 'Exterior', [S('repair', 'Repair (trim, soffit, doors)', 'allowance', [1500, 4000], 1), S('siding', 'Siding replace', 'sqft', null, 'sqft', { areaPct: AREA })], true),
    item('pest', 'Termite / pest', [S('treat', 'Treatment', 'allowance', null, 1)]),
    item('mold', 'Mold', [S('remediate', 'Remediation', 'allowance', null, 1)]),
    item('damage', 'Fire or water damage', [S('repair', 'Repair', 'allowance', null, 1, { major: true })]),
  ],
};

export const UNIT_TEXT: Record<Unit, { one: string; many: string; price: string; input: string }> = {
  sqft: { one: 'sq ft', many: 'sq ft', price: '/sq ft', input: 'Affected area (sq ft)' },
  room: { one: 'room', many: 'rooms', price: '/room', input: 'Rooms' },
  each: { one: 'unit', many: 'units', price: '/unit', input: 'Units' },
  roofsq: { one: 'roof square', many: 'roof squares', price: '/roof square (100 sq ft)', input: 'Roof squares (100 sq ft each)' },
  allowance: { one: 'allowance', many: 'allowance', price: ' allowance', input: 'Allowance' },
};

/** What staff entered for one repair area. Price and unit are snapshotted at save so a reopened assessment shows the original pricing. */
export interface RepairItem { id: string; scope: string; area?: 'whole' | 'partial'; qty: number | null; status: 'known' | 'inspect'; price?: Range | null; unit?: Unit; ref?: string }
export interface RepairAssessment {
  book: string; bookStatus: 'test' | 'approved';
  tier: RepairTier; suggested: RepairTier | null;
  /** Staff kept their tier after seeing this suggestion. */
  kept: { tier: RepairTier; suggested: RepairTier } | null;
  sqft: number | null; sqftEstimated: boolean; baths: number | null;
  items: RepairItem[]; notes: string; overall: string;
  range: { low: number; high: number } | null; itemized: { low: number; high: number }; basis: Basis | null;
  /** Tier rule as saved (prices at the time). */
  rule: { perSqft: Range; min: Range; scale: boolean; covers: string[] } | null;
  opportunityId?: string | null; savedAt?: string | null;
  /** The staff decision on a level recommendation: changed to it, or kept the selected level with a reason. */
  decision?: TierDecision | null; decisions?: TierDecision[];
  /** "Don't show this recommendation again" for this estimate: hides the warning only while the evidence is the same. */
  dismissed?: { recommended: RepairTier; sig: string; by?: string; at?: string } | null;
  /** Buyer-facing condition note: separate from internal notes, shared only once reviewed. */
  buyerNote?: { text: string; reviewed: boolean; reviewedBy?: string; reviewedAt?: string; updatedBy?: string; updatedAt?: string } | null;
}
export interface TierDecision { selected: RepairTier; recommended: RepairTier; choice: 'changed' | 'kept'; reason: string | null; evidence: string[]; sig: string; by?: string; at?: string }
export type Basis = 'allowance' | 'itemized' | 'allowance+items';
export const BASIS_TEXT: Record<Basis, string> = { allowance: 'Tier allowance', itemized: 'Itemized known repairs', 'allowance+items': 'Tier allowance plus additional items' };

export function emptyRepairs(book = PRICE_BOOK): RepairAssessment {
  return { book: book.version, bookStatus: book.status, tier: 'unknown', suggested: null, kept: null, sqft: null, sqftEstimated: false, baths: null, items: [], notes: '', overall: 'Not assessed', range: null, itemized: { low: 0, high: 0 }, basis: null, rule: null };
}
export const tierLabel = (t: RepairTier, book = PRICE_BOOK) => (t === 'unknown' ? 'Not Assessed' : book.tiers[t].label);
export const RANK: Record<RepairTier, number> = { unknown: -1, updating: 0, light: 1, medium: 2, heavy: 3 };

export const findItem = (id: string, book = PRICE_BOOK) => book.items.find((i) => i.id === id) ?? null;
export const findScope = (it: RepairItem, book = PRICE_BOOK) => { const d = findItem(it.id, book); return d ? d.scopes.find((s) => s.id === it.scope) ?? d.scopes[0] : null; };

/** The tier allowance at this size. Without square footage the rule's minimum is used (and flagged). */
export function allowance(t: Exclude<RepairTier, 'unknown'>, sqft: number | null, rule?: Pick<TierRule, 'perSqft' | 'min' | 'scale'>, book = PRICE_BOOK): { low: number; high: number; sized: boolean } {
  const r = rule ?? book.tiers[t];
  if (!r.scale) return { low: r.min[0], high: r.min[1], sized: true };
  if (!sqft) return { low: r.min[0], high: r.min[1], sized: false };
  return { low: Math.round(Math.max(r.min[0], r.perSqft[0] * sqft)), high: Math.round(Math.max(r.min[1], r.perSqft[1] * sqft)), sized: true };
}

export type LineState = 'priced' | 'covered' | 'price' | 'qty' | 'inspect';
export interface Line {
  item: RepairItem; def: ItemDef; scope: ScopeDef; unit: Unit; price: Range | null;
  qty: number | null; qtySource: 'entered' | 'assumed' | 'fixed' | 'none'; assumption: string;
  low: number; high: number; state: LineState; basis: string; major: boolean;
}
const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
const rate = (n: number) => (n % 1 ? `$${n.toFixed(2)}` : `$${n.toLocaleString('en-US')}`);

/** Default quantity for a scope, and how it was assumed. */
export function defaultQty(s: ScopeDef, it: RepairItem, facts: { sqft: number | null; baths: number | null }, book = PRICE_BOOK): { qty: number | null; assumption: string } {
  if (typeof s.qty === 'number') return { qty: s.qty, assumption: s.unit === 'allowance' ? 'Allowance' : `${s.qty} ${s.qty === 1 ? UNIT_TEXT[s.unit].one : UNIT_TEXT[s.unit].many}` };
  if (s.qty === 'sqft') {
    if (!facts.sqft) return { qty: null, assumption: 'Needs square footage' };
    const pct = s.areaPct ? s.areaPct[it.area ?? 'whole'] : 1;
    return { qty: Math.round(facts.sqft * pct), assumption: pct === 1 ? `Finished sq ft (${facts.sqft.toLocaleString()})` : `${Math.round(pct * 100)}% of finished sq ft (${facts.sqft.toLocaleString()})` };
  }
  if (s.qty === 'roof') { if (!facts.sqft) return { qty: null, assumption: 'Needs square footage' }; const q = Math.ceil((facts.sqft * book.roofFactor) / 100); return { qty: q, assumption: `Roof area ≈ ${book.roofFactor} × finished sq ft` }; }
  if (s.qty === 'baths') { if (facts.baths == null || facts.baths <= 0) return { qty: null, assumption: 'Needs bathroom count' }; return { qty: Math.ceil(facts.baths), assumption: `${Math.ceil(facts.baths)} bathroom${Math.ceil(facts.baths) === 1 ? '' : 's'} on file` }; }
  return { qty: null, assumption: 'Enter a quantity' };
}

/** Whether a tier's allowance already includes this item. */
export function covered(covers: string[], it: RepairItem): boolean {
  const keys = [it.id, `${it.id}:${it.scope}`, `${it.id}:${it.scope}:${it.area ?? 'whole'}`];
  return covers.some((c) => keys.includes(c));
}

export interface Calc {
  lines: Line[]; tier: RepairTier;
  allowance: { low: number; high: number; sized: boolean } | null;
  itemized: { low: number; high: number }; additional: { low: number; high: number };
  range: { low: number; high: number } | null; basis: Basis | null; explain: string;
  missing: { price: number; qty: number; inspect: number };
  suggestion: { tier: RepairTier; reasons: string[] } | null;
  sqftUsers: string[];
}

/** The whole calculation: item lines, allowance, working range, and the tier suggestion. */
export function calculate(a: RepairAssessment, book = PRICE_BOOK): Calc {
  const facts = { sqft: a.sqft, baths: a.baths };
  const rule = a.tier === 'unknown' ? null : (a.rule ?? book.tiers[a.tier]);
  const lines: Line[] = [];
  for (const it of a.items) {
    const def = findItem(it.id, book); if (!def) continue;
    const scope = def.scopes.find((s) => s.id === it.scope) ?? def.scopes[0];
    const unit = it.unit ?? scope.unit; const price = it.price !== undefined ? it.price : scope.price;
    const d = defaultQty(scope, it, facts, book);
    const qty = it.qty != null ? it.qty : d.qty;
    const qtySource = it.qty != null ? 'entered' : typeof scope.qty === 'number' ? 'fixed' : d.qty != null ? 'assumed' : 'none';
    const isCovered = !!rule && covered(rule.covers, it);
    let state: LineState; let low = 0, high = 0;
    if (it.status === 'inspect') state = 'inspect';
    else if (!price) state = 'price';
    else if (qty == null || qty <= 0) state = 'qty';
    else { low = Math.round(qty * price[0]); high = Math.round(qty * price[1]); state = isCovered ? 'covered' : 'priced'; }
    const basis = !price ? 'Price needed' : unit === 'allowance' ? `${usd(price[0])}–${usd(price[1])} allowance` : qty == null ? `${rate(price[0])}–${rate(price[1])}${UNIT_TEXT[unit].price}` : `${qty.toLocaleString()} ${qty === 1 ? UNIT_TEXT[unit].one : UNIT_TEXT[unit].many} × ${rate(price[0])}–${rate(price[1])}${UNIT_TEXT[unit].price}`;
    lines.push({ item: it, def, scope, unit, price, qty, qtySource, assumption: it.qty != null ? 'Entered measurement' : d.assumption, low, high, state, basis, major: !!scope.major });
  }
  const sum = (ls: Line[]) => ls.reduce((s, l) => ({ low: s.low + l.low, high: s.high + l.high }), { low: 0, high: 0 });
  const itemized = sum(lines.filter((l) => l.state === 'priced' || l.state === 'covered'));
  const additional = sum(lines.filter((l) => l.state === 'priced'));
  const allow = a.tier === 'unknown' ? null : allowance(a.tier, a.sqft, rule!, book);
  let range: Calc['range'] = null; let basis: Basis | null = null; let explain = '';
  const tl = tierLabel(a.tier, book);
  const nCovered = lines.filter((l) => l.state === 'covered').length; const nAdd = lines.filter((l) => l.state === 'priced').length;
  if (allow) {
    if (nAdd) { basis = 'allowance+items'; range = { low: allow.low + additional.low, high: allow.high + additional.high }; explain = `${tl} allowance plus ${nAdd} additional item${nAdd === 1 ? '' : 's'} the allowance does not cover${nCovered ? `; ${nCovered} item${nCovered === 1 ? ' is' : 's are'} included in the allowance and charged once` : ''}.`; }
    else { basis = 'allowance'; range = { low: allow.low, high: allow.high }; explain = `${tl} allowance${nCovered ? `; the ${nCovered} known repair${nCovered === 1 ? ' is' : 's are'} included in it` : ''}.`; }
    if (!allow.sized) explain += ' Square footage is unknown, so the allowance uses the rule’s minimum.';
  } else if (itemized.high > 0) { basis = 'itemized'; range = { ...itemized }; explain = 'No rehab level selected: the range is the itemized known repairs only.'; }
  else explain = lines.length ? 'Known repairs need a price or quantity before they add to the range.' : 'Choose a rehab level, or add known repairs, to get a working range.';
  const missing = { price: lines.filter((l) => l.state === 'price').length, qty: lines.filter((l) => l.state === 'qty').length, inspect: lines.filter((l) => l.state === 'inspect').length };
  const sqftUsers = [...(a.tier !== 'unknown' && rule?.scale ? [`${tl} allowance`] : []), ...lines.filter((l) => l.item.qty == null && (l.scope.qty === 'sqft' || l.scope.qty === 'roof')).map((l) => `${l.def.label} (${l.scope.label.toLowerCase()})`)];
  return { lines, tier: a.tier, allowance: allow, itemized, additional, range, basis, explain, missing, suggestion: suggest(a, lines, itemized, book), sqftUsers };
}

/** One recommendation when the known scope or cost points to a higher tier. Small repairs count by their actual scope:
 * a roof repair or a water heater is not a major system. Never suggests a lower tier (staff judgment on condition stands). */
export function suggest(a: RepairAssessment, lines: Line[], itemized: { low: number; high: number }, book = PRICE_BOOK): { tier: RepairTier; reasons: string[] } | null {
  if (!lines.length) return null;
  const majors = lines.filter((l) => l.major && l.state !== 'inspect');
  const reasons: string[] = []; let need = -1;
  const names = (ls: Line[]) => ls.map((l) => `${l.def.label.toLowerCase()} (${l.scope.label.split(' (')[0].toLowerCase()})`);
  const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  if (majors.length >= 2) { need = RANK.heavy; reasons.push(`${majors.length} major systems: ${list(names(majors))}.`); }
  else if (majors.length === 1) { need = RANK.medium; reasons.push(`A major system: ${list(names(majors))}.`); }
  const mid = (itemized.low + itemized.high) / 2;
  if (mid > 0) {
    const fit = REPAIR_TIERS.find((t) => mid <= allowance(t, a.sqft, undefined, book).high) ?? 'heavy';
    const cur = a.tier === 'unknown' ? null : allowance(a.tier, a.sqft, a.rule ?? undefined, book);
    if (cur ? mid > cur.high : RANK[fit] > need) {
      need = Math.max(need, RANK[fit]);
      reasons.push(cur ? `Itemized known work (${usd(itemized.low)}–${usd(itemized.high)}) is above the ${tierLabel(a.tier, book)} range (${usd(cur.low)}–${usd(cur.high)}).` : `Itemized known work is ${usd(itemized.low)}–${usd(itemized.high)}.`);
    }
  }
  if (need < 0 || need <= RANK[a.tier]) return null;
  const tier = (Object.keys(RANK) as RepairTier[]).find((t) => RANK[t] === need)!;
  return { tier, reasons };
}

/** What the recommendation rests on. It changes when the recommended level, the set of major systems, or the cost band of
 * the itemized work changes, so a dismissed or kept recommendation comes back only when the evidence materially changes. */
export function evidenceSig(a: RepairAssessment, c: Calc, book = PRICE_BOOK): string {
  if (!c.suggestion) return '';
  const majors = c.lines.filter((l) => l.major && l.state !== 'inspect').map((l) => `${l.item.id}:${l.scope.id}`).sort().join(',');
  const mid = (c.itemized.low + c.itemized.high) / 2;
  const band = mid > 0 ? REPAIR_TIERS.findIndex((t) => mid <= allowance(t, a.sqft, undefined, book).high) : -1;
  return `${c.suggestion.tier}|${majors}|${band}`;
}
/** Snapshot prices and units onto each item and the tier rule, plus the calculated range, ready to save. */
export function snapshot(a: RepairAssessment, book = PRICE_BOOK): RepairAssessment {
  const items = a.items.map((it) => { const s = findScope(it, book); return { ...it, price: it.price !== undefined ? it.price : s?.price ?? null, unit: it.unit ?? s?.unit, ref: s?.ref ?? it.ref }; });
  const withSnap = { ...a, items, rule: a.tier === 'unknown' ? null : a.rule ?? { perSqft: book.tiers[a.tier].perSqft, min: book.tiers[a.tier].min, scale: book.tiers[a.tier].scale, covers: [...book.tiers[a.tier].covers] } };
  const c = calculate(withSnap, book);
  return { ...withSnap, range: c.range, itemized: c.itemized, basis: c.basis, suggested: c.suggestion?.tier ?? null };
}
/** Plain-text summary for history and CRM notes. */
export const money = usd;
