// Server checks for Spreadsheet View: financial actuals (assignment fee, JV partner share) are withheld from staff without
// financial access in every deal response (/api/data/deals.json, /api/store/deals, change history), kept for admins,
// dispositions managers, approvers and RG_MAPS_FINANCE_VIEWERS, and kept on a closing the person entered themselves; saved
// spreadsheet views are personal (owner only), per map, validated, and survive a restart. Financial columns and filters
// (spread, assignment fee, JV share) are kept in a saved view only for staff with financial access, and are removed again
// when the view is listed after that access is taken away.
// Own server on a throwaway data directory and throwaway accounts (random password, never printed). Test records use public
// places (Jackson State University, Mississippi State Capitol).
//
//   node tests/spreadsheet.mjs            (uses port 8194; no network needed)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { hashPassword } = await imp('server/auth.mjs');
const { redactDeal, FINANCIAL_FIELDS } = await imp('server/fields.mjs');
const PORT = Number(process.env.TEST_PORT ?? 8194);
const B = `http://127.0.0.1:${PORT}`;
const PASS = crypto.randomBytes(18).toString('base64url');
const STAFF = 'staff-test@rgbuyshomes.test', STAFF2 = 'staff2-test@rgbuyshomes.test', DISPO = 'dispo-test@rgbuyshomes.test', FIN = 'finance-test@rgbuyshomes.test', APPR = 'approver-test@rgbuyshomes.test';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rgmaps-sheet-'));
const DATA = path.join(work, 'disk');
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RG_MAPS_USERS: [STAFF, STAFF2, DISPO, FIN, APPR].map((e) => `${e}:${hashPassword(PASS)}`).join(','), RG_MAPS_DISPO_MANAGERS: DISPO, RG_MAPS_ADMINS: '', RG_MAPS_APPROVERS: APPR, RG_MAPS_FINANCE_VIEWERS: FIN,
  RG_MAPS_DATA_DIR: DATA, RG_MAPS_STORE_DURABLE: '1', RG_MAPS_SECRET: crypto.randomBytes(32).toString('hex'), RG_MAPS_EMAIL_PROVIDER: 'outbox', RG_MAPS_SHEET_PROVIDER: 'outbox', RG_MAPS_CRM_PROVIDER: 'fixture', RG_MAPS_USERS_FILE: path.join(work, 'none.json') };

let server;
async function start() {
  server = spawn(process.execPath, [path.join(repo, 'server/index.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (let i = 0; i < 80; i++) { if (server.exitCode != null) return false; try { if ((await fetch(`${B}/healthz`)).ok) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); }
  return false;
}
const stop = () => new Promise((r) => { if (!server || server.exitCode != null) return r(); server.once('exit', r); server.kill(); });
const results = []; const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${String(detail).slice(0, 260)}` : ''}`); };
async function login(email) {
  const r = await fetch(`${B}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: B }, body: new URLSearchParams({ email, password: PASS, next: '/map' }) });
  return (r.headers.get('set-cookie') ?? '').split(';')[0];
}
const call = async (cookie, method, p, body) => {
  const r = await fetch(`${B}${p}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), 'X-RG-Request': '1', Origin: B, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text };
};

try {
  // ---------------------------------------------------------------- the redaction rule itself
  const r = redactDeal({ id: 'X', contractPrice: 50000, dispoPrice: 65000, assignmentFee: 15000, jvPartnerFee: 6000, history: [{ action: 'update', data: { assignmentFee: { from: 1, to: 15000 }, contractPrice: { from: 1, to: 50000 } } }, { action: 'confirm', data: { facts: { assignmentFee: 15000, closeDate: '2026-11-18' } } }] });
  check('redactDeal blanks the financial actuals', FINANCIAL_FIELDS.every((f) => r[f] === null) && r.financialsRestricted === true);
  check('…keeps the prices', r.contractPrice === 50000 && r.dispoPrice === 65000);
  check('…removes them from the change history', !JSON.stringify(r.history).includes('assignmentFee') && JSON.stringify(r.history).includes('contractPrice') && r.history[1].data.facts.closeDate === '2026-11-18');

  check('server starts', await start());
  const staff = await login(STAFF), staff2 = await login(STAFF2), dispo = await login(DISPO), fin = await login(FIN), appr = await login(APPR);
  check('all test accounts sign in', [staff, staff2, dispo, fin, appr].every(Boolean));
  const roles = async (c) => (await call(c, 'GET', '/api/config')).json?.roles?.financials;
  check('financial access: staff no; dispo, finance viewer and approver yes', (await roles(staff)) === false && (await roles(dispo)) === true && (await roles(fin)) === true && (await roles(appr)) === true);

  // ---------------------------------------------------------------- deal records
  const deal = await call(dispo, 'POST', '/api/deals/TEST-SHEET-1', { transactionId: 'TEST-SHEET-1', status: 'under_contract', address: '1400 J R Lynch St', city: 'Jackson', zip: '39217', lon: -90.2087, lat: 32.2963, contractPrice: 50000, dispoPrice: 65000, assignmentFee: 15000, leadSource: 'Direct mail' });
  await call(dispo, 'POST', '/api/deals/TEST-SHEET-1', { assignmentFee: 16000, note: 'Test correction' });
  check('dispo saves a deal with a fee', deal.status === 200);
  const mine = await call(staff, 'POST', '/api/deals/TEST-SHEET-2', { transactionId: 'TEST-SHEET-2', status: 'under_contract', address: '400 High St', city: 'Jackson', zip: '39201', lon: -90.1823, lat: 32.3036, contractPrice: 0, assignmentFee: 9000, leadSource: 'Referral' });
  check('staff can add a deal of their own', mine.status === 200);
  const sd = (await call(staff, 'GET', '/api/store/deals')).json;
  const other = sd.find((d) => d.id === 'TEST-SHEET-1'), own = sd.find((d) => d.id === 'TEST-SHEET-2');
  check('staff: someone else’s deal has no fee (record and history)', other && other.assignmentFee == null && !JSON.stringify(other).includes('16000') && !JSON.stringify(other).includes('15000') && other.contractPrice === 50000, JSON.stringify(other).slice(0, 200));
  check('staff: their own entry keeps its fee (completing it never blanks the value)', own?.assignmentFee === 9000);
  check('staff: a recorded zero stays zero', own?.contractPrice === 0);
  for (const [who, c] of [['dispositions manager', dispo], ['finance viewer', fin], ['approver', appr]]) check(`${who}: fee present`, (await call(c, 'GET', '/api/store/deals')).json.find((d) => d.id === 'TEST-SHEET-1')?.assignmentFee === 16000);
  const live = (await call(staff, 'GET', '/api/data/deals.json')).json;
  check('staff: /api/data/deals.json has no fee', Array.isArray(live) && live.length > 0 && live.every((d) => d.assignmentFee == null && d.financialsRestricted === true));
  const liveFin = (await call(fin, 'GET', '/api/data/deals.json')).json;
  check('finance viewer: /api/data/deals.json keeps the fee', liveFin.some((d) => d.assignmentFee != null) && liveFin.length === live.length);
  check('signed out: /api/data/deals.json refused', (await call(null, 'GET', '/api/data/deals.json')).status === 401);

  // ---------------------------------------------------------------- saved views
  const v1 = await call(staff, 'POST', '/api/gridviews', { map: 'deals', name: 'Closed by price', columns: ['address', 'status', 'contractPrice', 'address'], widths: { address: 300, zip: 5, city: 99999 }, sort: { col: 'contractPrice', dir: 'desc' }, filters: { statuses: ['closed'], leads: null, zip: '39213' } });
  check('save a Deal Map view', v1.status === 201 && v1.json.map === 'deals' && v1.json.owner === STAFF);
  check('…columns de-duplicated, widths bounded', JSON.stringify(v1.json.columns) === JSON.stringify(['address', 'status', 'contractPrice']) && v1.json.widths.address === 300 && !('zip' in v1.json.widths) && !('city' in v1.json.widths));
  check('…filters and sort kept', v1.json.filters.zip === '39213' && v1.json.sort.dir === 'desc');
  const v2 = await call(staff, 'POST', '/api/gridviews', { map: 'offers', name: 'Closed by price', columns: ['address'] });
  check('same name allowed on the other map', v2.status === 201);
  const dup = await call(staff, 'POST', '/api/gridviews', { map: 'deals', name: 'closed BY price', columns: ['address'] });
  check('duplicate name on the same map refused with a field message', dup.status === 409 && !!dup.json?.fields?.name);
  check('a view needs a map and a name', (await call(staff, 'POST', '/api/gridviews', { name: 'x' })).status === 400 && (await call(staff, 'POST', '/api/gridviews', { map: 'deals' })).status === 400);
  check('views are personal', (await call(staff2, 'GET', '/api/store/gridviews')).json.length === 0 && (await call(staff, 'GET', '/api/store/gridviews')).json.length === 2);
  check('another person cannot change or delete it', (await call(staff2, 'POST', `/api/gridviews/${v1.json.id}`, { name: 'Mine now' })).status === 404 && (await call(staff2, 'POST', `/api/gridviews/${v1.json.id}/delete`, {})).status === 404);
  const up = await call(staff, 'POST', `/api/gridviews/${v1.json.id}`, { columns: ['address', 'zip'], widths: {}, sort: null, filters: { statuses: ['active'] } });
  check('owner updates it', up.status === 200 && up.json.columns.join() === 'address,zip' && up.json.name === 'Closed by price' && up.json.history.length === 2);
  check('writes need the request header', (await fetch(`${B}/api/gridviews`, { method: 'POST', headers: { Cookie: staff, 'Content-Type': 'application/json', Origin: B }, body: '{"map":"deals","name":"y"}' })).status === 403);
  // ---------------------------------------------------------------- financial filters and columns in saved views
  const finView = { map: 'deals', name: 'Fees', columns: ['address', 'assignmentFee', 'expectedProfit', 'zip'], widths: { assignmentFee: 160, zip: 90 }, sort: { col: 'assignmentFee', dir: 'desc' }, filters: { statuses: ['closed'], zips: ['39217'], leads: null, adv: { assignmentFee: { min: 10000, max: null }, spread: { min: 1, max: null }, jvShare: { min: 1, max: null }, config: ['3|2'] } } };
  const sv = await call(staff, 'POST', '/api/gridviews', finView);
  check('staff view: financial columns, widths, sort and filters dropped', sv.status === 201 && sv.json.columns.join() === 'address,zip' && !('assignmentFee' in sv.json.widths) && sv.json.sort === null && Object.keys(sv.json.filters.adv).join() === 'config' && sv.json.filters.zips.join() === '39217', JSON.stringify(sv.json.filters));
  const fv = await call(fin, 'POST', '/api/gridviews', finView);
  check('finance viewer keeps them', fv.status === 201 && fv.json.columns.includes('assignmentFee') && fv.json.sort?.col === 'assignmentFee' && ['assignmentFee', 'spread', 'jvShare', 'config'].every((k) => k in fv.json.filters.adv));
  check('…and lists them', (await call(fin, 'GET', '/api/store/gridviews')).json.find((v) => v.id === fv.json.id)?.filters.adv.assignmentFee?.min === 10000);
  const upd = await call(staff, 'POST', `/api/gridviews/${sv.json.id}`, finView);
  check('updating a staff view drops them too', upd.status === 200 && !('assignmentFee' in upd.json.filters.adv) && !upd.json.columns.includes('expectedProfit'));
  await call(staff, 'POST', `/api/gridviews/${sv.json.id}/delete`, {});
  // access taken away (not a finance viewer any more): the stored view is re-checked when it is listed
  env.RG_MAPS_FINANCE_VIEWERS = '';
  await stop(); check('server restarts', await start());
  const finB = await login(FIN);
  const re = (await call(finB, 'GET', '/api/store/gridviews')).json.find((v) => v.id === fv.json.id);
  check('after access is removed, the view lists without financial columns or filters', re && re.columns.join() === 'address,zip' && re.sort === null && Object.keys(re.filters.adv).join() === 'config', JSON.stringify(re?.filters));
  const staffB = await login(STAFF);
  const after = (await call(staffB, 'GET', '/api/store/gridviews')).json;
  check('views survive a restart', after.length === 2 && after.find((v) => v.id === v1.json.id)?.columns.join() === 'address,zip');
  const del = await call(staffB, 'POST', `/api/gridviews/${v2.json.id}/delete`, {});
  check('owner deletes it', del.status === 200 && (await call(staffB, 'GET', '/api/store/gridviews')).json.length === 1);
} catch (e) {
  check('run completed', false, e.stack);
} finally {
  await stop();
  fs.rmSync(work, { recursive: true, force: true });
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
