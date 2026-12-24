// Unit checks for the public Seller Proof Map address-search limit (server/proof-lookup.mjs).
import { createLookupGate, lookupLimit, visitorIds, normQuery, resultKey } from '../server/proof-lookup.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${detail}` : ''}`); };

check('limit setting: default 5, can be lowered to 3, invalid values fall back to 5', lookupLimit(undefined) === 5 && lookupLimit('3') === 3 && lookupLimit('0') === 5 && lookupLimit('9') === 5 && lookupLimit('abc') === 5);

let t = Date.parse('2026-12-23T15:00:00Z');
const g = createLookupGate({ limit: 5, now: () => t });
const pt = (i) => resultKey({ lon: -90.18 + i * 0.01, lat: 32.3 });
check('a new visitor has 5 of 5', g.status('v:a').remaining === 5 && g.status('v:a').used === 0);
// failed lookups never call record(): the count stays put
g.precheck('v:a', 'ip1', 'no such place 1'); g.precheck('v:a', 'ip1', 'no such place 2');
check('failed lookups leave the count unchanged', g.status('v:a').used === 0);
let r = g.record('v:a', 'ip1', '219 S President St, Jackson', pt(0));
check('a completed lookup counts once', r.ok && !r.repeat && r.used === 1 && r.remaining === 4);
check('the same query again is free before geocoding (reopening the result)', g.precheck('v:a', 'ip1', '219 s. president st  jackson').repeat === true);
r = g.record('v:a', 'ip1', '219 South President Street', pt(0));
check('a differently typed query that finds the same address is free', r.ok && r.repeat && r.used === 1);
for (let i = 1; i <= 4; i++) r = g.record('v:a', 'ip1', `addr ${i}`, pt(i));
check('five different addresses use the allowance', r.ok && r.used === 5 && r.remaining === 0);
check('a sixth new address is refused (server-side)', g.precheck('v:a', 'ip1', 'addr 6').ok === false && g.record('v:a', 'ip1', 'addr 6', pt(6)).ok === false);
check('after the limit, an address already found today can still be reopened', g.precheck('v:a', 'ip1', 'addr 3').ok === true);
// IP ceiling: new cookies from one IP cannot go past 5 × 4 completed lookups a day
const g2 = createLookupGate({ limit: 5, now: () => t });
let n = 0; for (let v = 0; v < 6; v++) for (let i = 0; i < 5; i++) if (g2.precheck(`v:${v}`, 'ip9', `q${v}-${i}`).ok && g2.record(`v:${v}`, 'ip9', `q${v}-${i}`, pt(v * 10 + i)).ok) n++;
check('clearing cookies does not reset the allowance past the per-IP ceiling (20 a day)', n === 20, String(n));
// day rollover at midnight Central
t = Date.parse('2026-12-24T05:59:00Z');
check('still the same Central day at 11:59 PM', g.status('v:a').remaining === 0);
t = Date.parse('2026-12-24T06:01:00Z');
check('the allowance resets after midnight Central Time', g.status('v:a').remaining === 5);
const g3 = createLookupGate({ limit: 3, now: () => t });
for (let i = 0; i < 3; i++) g3.record('v:b', 'ip2', `a${i}`, pt(i));
check('with the setting at 3, the fourth new address is refused', g3.status('v:b').remaining === 0 && g3.precheck('v:b', 'ip2', 'a3').ok === false);
const ids = visitorIds('x'.repeat(40)); const v1 = ids.issue();
check('visitor ids are signed; a tampered or missing cookie is not accepted', ids.read(v1.value) === v1.id && ids.read(v1.value.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'))) === null && ids.read('') === null && ids.read('abc.def') === null);
check('query normalisation ignores case, punctuation and spacing', normQuery(' 219  S. President St, Jackson ') === normQuery('219 s president st jackson'));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
