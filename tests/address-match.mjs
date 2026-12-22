// Address-match regression: similar street names with different suffixes must never be treated as the same address.
//   node tests/address-match.mjs
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { addressParts, addressMismatch, isSpecificAddress } = await import(pathToFileURL(path.join(repo, 'src/subject.ts')).href);

const results = []; const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${detail}` : ''}`); };
const diff = (want, got) => addressMismatch(addressParts(want), addressParts(got));

const chosen = '1263 Plantation Ct, Jackson, MS 39211';
check('Ct chosen, Census returns Blvd: flagged as a different suffix', diff(chosen, '1263 PLANTATION BLVD, JACKSON, MS, 39211').join() === 'Blvd (not Ct)', diff(chosen, '1263 PLANTATION BLVD, JACKSON, MS, 39211').join());
check('Ct chosen, Census returns the same Ct (any case, state and ZIP format): exact', diff(chosen, '1263 PLANTATION CT, JACKSON, MS, 39211').length === 0);
check('"Court" spelled out equals Ct', diff(chosen, '1263 Plantation Court, Jackson, MS 39211').length === 0);
for (const [other, why] of [['1263 Plantation Dr, Jackson, MS 39211', 'Dr'], ['1263 Plantation Cv, Jackson, MS 39211', 'Cv'], ['1263 Plantation Pl, Jackson, MS 39211', 'Pl'], ['1263 Plantation Cir, Jackson, MS 39211', 'Cir']])
  check(`Ct chosen vs ${why}: flagged`, diff(chosen, other).length === 1, diff(chosen, other).join());
check('wrong house number flagged', /house number 1265/.test(diff(chosen, '1265 Plantation Ct, Jackson, MS 39211').join()));
check('similar street name flagged (Plantation vs Plantation Oaks)', /street/.test(diff(chosen, '1263 Plantation Oaks Ct, Jackson, MS 39211').join()));
check('different city flagged', /city/.test(diff(chosen, '1263 Plantation Ct, Ridgeland, MS 39157').join()));
check('different ZIP flagged', /ZIP 39206/.test(diff(chosen, '1263 Plantation Ct, Jackson, MS 39206').join()));
check('a result with no suffix is not an exact match for Ct', diff(chosen, '1263 Plantation, Jackson, MS 39211').length === 1);
check('typed text without a city is not penalised for the city', diff('1263 Plantation Ct', '1263 PLANTATION CT, JACKSON, MS, 39211').length === 0);
check('direction prefixes stay part of the street (N State St vs State St)', diff('1200 N State St, Jackson, MS 39202', '1200 STATE ST, JACKSON, MS, 39202').length === 1);
check('"1263 Plantation Ct" names a specific address; "Plantation" does not', isSpecificAddress('1263 Plantation Ct') && !isSpecificAddress('Plantation Blvd'));
const pass = results.filter(Boolean).length; console.log(`\n${pass}/${results.length} passed`); process.exit(pass === results.length ? 0 : 1);
