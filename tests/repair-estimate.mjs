// Repair estimating (Generate Offer Estimate → Condition & Repairs): tier allowances, area scaling, overlap with the
// allowance, missing price / quantity states, the tier suggestion, and saved pricing on reopen.
// Pure calculation, no server. Usage: node tests/repair-estimate.mjs   (Node 22.6+ strips the TypeScript types)
import { calculate, snapshot, emptyRepairs, allowance, PRICE_BOOK } from '../src/repair-estimate.ts';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail ? ` · ${detail}` : ''}`); };
const A = (over) => ({ ...emptyRepairs(), sqft: 1200, baths: 1, ...over });
const item = (id, scope, extra = {}) => ({ id, scope, qty: null, status: 'known', ...extra });
const line = (c, id) => c.lines.find((l) => l.item.id === id);
const J = (x) => JSON.stringify(x);

// Tier-only estimate
let c = calculate(A({ tier: 'light' }));
check('tier only: Light Rehab at 1,200 sq ft = allowance $12,000–$16,800', c.range?.low === 12000 && c.range?.high === 16800 && c.basis === 'allowance', J(c.range));
c = calculate(A({ tier: 'updating' }));
check('Light Updating has its own rule', c.range?.low === 4000 && c.range?.high === 7000 && c.explain.startsWith('Light Updating allowance'), J(c.range));
c = calculate(A({ tier: 'light', sqft: null }));
check('no square footage: allowance uses the minimum and says so', c.range?.low === 12000 && c.range?.high === 16000 && !c.allowance.sized && /minimum/.test(c.explain));
check('allowance scales with house size', allowance('medium', 1800).low === 32400 && allowance('medium', 1200).low === 21600);

// Area-based items scale; per-unit items do not; entered measurement overrides
const sel = [item('flooring', 'replace'), item('water-heater', 'replace')];
const c12 = calculate(A({ tier: 'unknown', items: sel })), c18 = calculate(A({ tier: 'unknown', sqft: 1800, items: sel }));
check('flooring (whole house) at 1,200 sq ft: 1,020 sq ft × $3.50–$6 = $3,570–$6,120', line(c12, 'flooring').qty === 1020 && line(c12, 'flooring').low === 3570 && line(c12, 'flooring').high === 6120);
check('flooring at 1,800 sq ft: 1,530 sq ft = $5,355–$9,180 (area-based cost changes)', line(c18, 'flooring').qty === 1530 && line(c18, 'flooring').low === 5355);
check('one water heater costs the same at 1,200 and 1,800 sq ft', line(c12, 'water-heater').low === line(c18, 'water-heater').low && line(c12, 'water-heater').high === 1900);
const cEntered = calculate(A({ tier: 'unknown', sqft: 1800, items: [item('flooring', 'replace', { qty: 500 })] }));
check('an entered affected area (500 sq ft) overrides the default', line(cEntered, 'flooring').qty === 500 && line(cEntered, 'flooring').low === 1750 && line(cEntered, 'flooring').qtySource === 'entered');
const cPartial = calculate(A({ tier: 'unknown', items: [item('flooring', 'replace', { area: 'partial' })] }));
check('partial area assumes 40% of finished sq ft', line(cPartial, 'flooring').qty === 480);
const cBath = calculate(A({ tier: 'unknown', baths: 2, items: [item('bathrooms', 'replace')] }));
check('bathrooms are priced per room from the bath count', line(cBath, 'bathrooms').qty === 2 && line(cBath, 'bathrooms').low === 14000);
const cRoof = calculate(A({ tier: 'unknown', items: [item('roof', 'replace')] }));
check('roof replacement by roof area (1.3 × sq ft, in roof squares)', line(cRoof, 'roof').qty === 16 && line(cRoof, 'roof').unit === 'roofsq');
check('itemized only (no tier): range = itemized total', c12.basis === 'itemized' && c12.range.low === 3570 + 1200);

// Example: Light Rehab + roof replacement + foundation repair + major electrical → review Heavy Rehab
const big = A({ tier: 'light', items: [item('roof', 'replace'), item('foundation', 'repair'), item('electrical', 'major')] });
c = calculate(big);
check('example: suggests Heavy Rehab', c.suggestion?.tier === 'heavy', J(c.suggestion));
check('example: names the major systems that triggered it', /3 major systems/.test(c.suggestion.reasons[0]) && /roof/.test(c.suggestion.reasons[0]) && /foundation/.test(c.suggestion.reasons[0]) && /electrical/.test(c.suggestion.reasons[0]), c.suggestion.reasons.join(' '));
check('example: and the cost threshold (itemized work above the Light Rehab range)', c.suggestion.reasons.some((r) => /above the Light Rehab range/.test(r)), c.suggestion.reasons.join(' '));
check('example: working range = Light allowance + 3 additional items ($30,000–$47,600)', c.range.low === 30000 && c.range.high === 47600 && c.basis === 'allowance+items', J(c.range));
// Overlap: under Heavy Rehab, roof and electrical are in the allowance (charged once); foundation is always extra
c = calculate({ ...big, tier: 'heavy' });
check('Heavy allowance covers roof and electrical; foundation is added once', line(c, 'roof').state === 'covered' && line(c, 'electrical').state === 'covered' && line(c, 'foundation').state === 'priced' && c.range.low === 33600 + 6000 && c.range.high === 48000 + 12000, J(c.range));
check('no suggestion once Heavy is selected', c.suggestion === null);
c = calculate(A({ tier: 'light', items: [item('water-heater', 'replace'), item('paint', 'interior')] }));
check('work the Light allowance includes is listed but not added again', line(c, 'water-heater').state === 'covered' && line(c, 'paint').state === 'covered' && c.range.low === 12000 && c.range.high === 16800 && /charged once|included/.test(c.explain));

// Small repairs are judged by their actual scope
c = calculate(A({ tier: 'light', items: [item('roof', 'repair'), item('water-heater', 'replace'), item('electrical', 'repair')] }));
check('roof repair, water heater and an electrical repair do not suggest a higher tier', c.suggestion === null, J(c.suggestion));
c = calculate(A({ tier: 'light', items: [item('hvac', 'replace')] }));
check('one major system suggests reviewing Medium Rehab', c.suggestion?.tier === 'medium');
c = calculate(A({ tier: 'heavy', items: [item('paint', 'interior')] }));
check('never suggests a lower tier', c.suggestion === null);

// Missing price, missing quantity, needs inspection
c = calculate(A({ tier: 'light', items: [item('windows', 'replace'), item('exterior', 'siding'), item('foundation', 'repair', { status: 'inspect' })] }));
check('windows with no count: Quantity needed (not in the range)', line(c, 'windows').state === 'qty' && c.missing.qty === 1);
check('siding with no RG rate: Price needed (not in the range)', line(c, 'exterior').state === 'price' && c.missing.price === 1);
check('needs inspection: listed, not priced, not counted as a major system', line(c, 'foundation').state === 'inspect' && c.missing.inspect === 1 && c.suggestion === null);
check('incomplete items leave the range at the allowance', c.range.low === 12000 && c.range.high === 16800);
c = calculate(A({ tier: 'unknown', sqft: null, items: [item('flooring', 'replace')] }));
check('area item with no square footage: Quantity needed', line(c, 'flooring').state === 'qty' && /square footage/i.test(line(c, 'flooring').assumption));

// Saved pricing: a snapshot keeps its prices and rule even if the price book changes later
const saved = snapshot(A({ tier: 'light', items: [item('water-heater', 'replace'), item('roof', 'replace')] }));
check('snapshot stores each item price, unit and gallery reference', saved.items.every((i) => Array.isArray(i.price) && i.unit && /^RG-REPAIR\./.test(i.ref)) && saved.book === PRICE_BOOK.version && saved.bookStatus === 'test');
check('snapshot stores the range, basis and tier rule', saved.range?.low === 12000 + 7200 && saved.basis === 'allowance+items' && J(saved.rule.perSqft) === J([10, 14]));
const changedBook = JSON.parse(J(PRICE_BOOK)); changedBook.items.find((i) => i.id === 'roof').scopes.find((s) => s.id === 'replace').price = [900, 1200]; changedBook.tiers.light.perSqft = [50, 60];
const reopened = calculate(saved, changedBook);
check('reopening with a changed price book shows the original saved pricing', reopened.range.low === saved.range.low && reopened.range.high === saved.range.high, J(reopened.range));
const roundTrip = calculate(JSON.parse(J(saved)));
check('a saved assessment survives JSON round trip unchanged', roundTrip.range.low === saved.range.low && roundTrip.range.high === saved.range.high);
check('every price-book item has a stable gallery reference', PRICE_BOOK.items.every((i) => /^RG-REPAIR\.[A-Z-]+$/.test(i.ref) && i.scopes.every((s) => s.ref.startsWith(`${i.ref}.`))));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
