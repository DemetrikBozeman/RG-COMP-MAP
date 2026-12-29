// Google Sheets backup checks (legacy service-account-key sign-in; keyless and OAuth sign-in are in tests/recovery.mjs), against a local stand-in for the Google Sheets v4 API and Google sign-in, never Google.
// The server runs its real Google code path (service-account JWT, values.append with RAW input, Event ID dedupe), pointed
// at 127.0.0.1 by RG_MAPS_BACKUP_SHEETS_API and the test key's token_uri. The service account key is generated for this run.
// Own server on a throwaway data directory and throwaway accounts (random password, never printed).
//
//   node tests/sheets-backup.mjs     (uses ports 8197 and 8297; no network needed)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { hashPassword } = await imp('server/auth.mjs');
const { eventsFor, TABS } = await imp('server/backup.mjs');
const PORT = Number(process.env.TEST_PORT ?? 8197), SHEETS_PORT = PORT + 100;
const B = `http://127.0.0.1:${PORT}`, G = `http://127.0.0.1:${SHEETS_PORT}`;
const PASS = crypto.randomBytes(18).toString('base64url');
const ADMIN = 'admin-test@rgbuyshomes.test', STAFF = 'staff-test@rgbuyshomes.test', PUB = 'publisher-test@rgbuyshomes.test';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rgmaps-backup-'));
const MAIN = 'TEST-MAIN-WORKBOOK', FIN = 'TEST-FINANCE-WORKBOOK';

// ---------------------------------------------------------------- local Google stand-in
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const SA = { type: 'service_account', client_email: 'rg-maps-backup@test-project.iam.gserviceaccount.com', private_key: PEM, token_uri: `${G}/token` };
const TOKEN = crypto.randomBytes(24).toString('hex');
const books = { [MAIN]: {}, [FIN]: {} }; const seen = []; let fail = null; // { mode: 'error' | 'drop-append', count }
const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
const fake = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks).toString('utf8');
  const url = new URL(req.url, G); seen.push({ method: req.method, url: req.url, body, auth: req.headers.authorization ?? '' });
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (url.pathname === '/token') {
    const jwt = new URLSearchParams(body).get('assertion') ?? ''; const [h, p, sig] = jwt.split('.');
    const ok = h && crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig ?? '', 'base64url'));
    const claims = ok ? b64json(p) : {};
    if (!ok || claims.iss !== SA.client_email || !/spreadsheets/.test(claims.scope)) return json(401, { error: 'invalid_grant' });
    return json(200, { access_token: TOKEN, expires_in: 3600 });
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: { message: 'unauthenticated' } });
  const m = /^\/([^/:]+)(?::batchUpdate)?(?:\/values\/(.+))?$/.exec(url.pathname); const book = m && books[m[1]];
  if (!book) return json(404, { error: { message: 'Requested entity was not found.' } });
  const op = url.pathname.endsWith(':batchUpdate') ? 'addSheet' : !m[2] ? 'meta' : /:append$/.test(m[2]) ? 'append' : /:clear$/.test(m[2]) ? 'clear' : req.method === 'PUT' ? 'put' : 'get';
  if (fail?.mode === 'error' && fail.count-- > 0) return json(503, { error: { message: 'The service is currently unavailable.' } });
  const dropAfter = fail?.mode === 'drop-append' && op === 'append'; if (dropAfter) fail = null; // once
  const tab = m[2] ? decodeURIComponent(m[2].replace(/:(append|clear)$/, '')).replace(/!.*$/, '').replace(/^'(.*)'$/, '$1').replace(/''/g, "'") : null;
  if (op === 'meta') return json(200, { sheets: Object.keys(book).map((title) => ({ properties: { title } })) });
  if (op === 'addSheet') { for (const r of JSON.parse(body).requests) { const t = r.addSheet.properties.title; if (book[t]) return json(400, { error: { message: `A sheet with the name "${t}" already exists.` } }); book[t] = []; } return json(200, {}); }
  if (!(tab in book)) return json(400, { error: { message: `Unable to parse range: ${tab}` } });
  if (op === 'get') return json(200, { values: book[tab].map((r) => [r[0] ?? '']) });
  if (op === 'append') {
    if (url.searchParams.get('valueInputOption') !== 'RAW') return json(400, { error: { message: 'expected RAW' } });
    book[tab].push(...JSON.parse(body).values);
    if (dropAfter) { req.socket.destroy(); return; } // the rows are written, but the response never arrives
    return json(200, { updates: {} });
  }
  if (op === 'clear') { book[tab] = []; return json(200, {}); }
  if (op === 'put') { book[tab] = JSON.parse(body).values; return json(200, {}); }
});
await new Promise((r) => fake.listen(SHEETS_PORT, '127.0.0.1', r));

// ---------------------------------------------------------------- RG Maps server
const base = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RG_MAPS_USERS: [ADMIN, STAFF, PUB].map((e) => `${e}:${hashPassword(PASS)}`).join(','), RG_MAPS_ADMINS: ADMIN, RG_MAPS_PROOF_PUBLISHERS: PUB, RG_MAPS_APPROVERS: '', RG_MAPS_DISPO_MANAGERS: '',
  RG_MAPS_DATA_DIR: path.join(work, 'disk'), RG_MAPS_STORE_DURABLE: '1', RG_MAPS_SECRET: crypto.randomBytes(32).toString('hex'), RG_MAPS_EMAIL_PROVIDER: 'outbox', RG_MAPS_SHEET_PROVIDER: 'outbox', RG_MAPS_CRM_PROVIDER: 'fixture', RG_MAPS_USERS_FILE: path.join(work, 'none.json') };
for (const k of ['RG_MAPS_BACKUP_SHEET_ID', 'RG_MAPS_BACKUP_FINANCE_SHEET_ID', 'RG_MAPS_BACKUP_PROVIDER', 'RG_MAPS_BACKUP_SHEETS_API', 'GOOGLE_SERVICE_ACCOUNT_JSON']) delete base[k];
const connected = { RG_MAPS_BACKUP_SHEET_ID: MAIN, RG_MAPS_BACKUP_FINANCE_SHEET_ID: FIN, GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA), RG_MAPS_BACKUP_SHEETS_API: G, RG_MAPS_BACKUP_INTERVAL_SECONDS: '3600' };
let server; let logs = '';
async function start(extra = {}) {
  server = spawn(process.execPath, [path.join(repo, 'server/index.mjs')], { env: { ...base, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { logs += d; }); server.stderr.on('data', (d) => { logs += d; });
  for (let i = 0; i < 80; i++) { if (server.exitCode != null) return false; try { if ((await fetch(`${B}/healthz`)).ok) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); }
  return false;
}
const stop = () => new Promise((r) => { if (!server || server.exitCode != null) return r(); server.once('exit', r); server.kill(); });
const results = []; const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${String(detail).slice(0, 300)}` : ''}`); };
async function login(email) {
  const r = await fetch(`${B}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: B }, body: new URLSearchParams({ email, password: PASS, next: '/map' }) });
  return (r.headers.get('set-cookie') ?? '').split(';')[0];
}
const call = async (cookie, method, p, body, headers = {}) => {
  const raw = body instanceof Uint8Array;
  const r = await fetch(`${B}${p}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), 'X-RG-Request': '1', Origin: B, ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let admin;
const status = async () => (await call(admin, 'GET', '/api/backup')).json;
async function settle(want = (s) => s.pending === 0 && s.failed === 0) { let s; for (let i = 0; i < 60; i++) { s = await status(); if (want(s)) return s; await sleep(100); } return s; }
const tabRows = (book, t) => (books[book][TABS[t].title] ?? []).slice(1); // after the header row
const col = (t, name) => TABS[t].cols.indexOf(name);
const rowsFor = (book, t, recId) => tabRows(book, t).filter((r) => r.includes(recId));
const countId = (book, t, evId) => tabRows(book, t).filter((r) => r[0] === evId).length;

try {
  // ---------------------------------------------------------------- the mapping itself
  const ctx = { finance: false, report: () => null };
  const e1 = eventsFor('deals', { id: 'X', status: 'closed', history: [{ at: 't', by: 'a', action: 'update', data: { assignmentFee: { from: 1, to: 2 }, closeDate: { from: '2026-01-01', to: '2026-01-02' } } }] }, { id: 'X', history: [] }, ctx);
  check('without a restricted workbook, a closing correction names the fee change but no amount, and nothing goes to a financial tab', e1.length === 1 && /Assignment fee changed \(amount not backed up\)/.test(e1[0].row.join('|')) && !e1[0].row.includes(1) && !e1[0].row.includes(2) && /closeDate: 2026-01-01 → 2026-01-02/.test(e1[0].row.join('|')));
  check('drafts, previews and record edits that are not activity produce no rows', !eventsFor('proofcards', { id: 'C', history: [{ action: 'edit-draft' }] }, null, ctx).length && !eventsFor('reportevents', { id: 'E', kind: 'preview' }, null, ctx).length && !eventsFor('offers', { id: 'O', history: [{ action: 'create' }], sync: {} }, { id: 'O', history: [{ action: 'create' }] }, ctx).length && !eventsFor('sends', { id: 'S' }, null, ctx).length);

  // ---------------------------------------------------------------- not connected: the app works normally
  check('server starts without backup settings', await start());
  admin = await login(ADMIN); const staff0 = await login(STAFF);
  let s = await status();
  check('admin sees “Backup not connected” and what to set', s.configured === false && s.needs[0] === 'RG_MAPS_BACKUP_SHEET_ID' && /GCP_WORKLOAD_IDENTITY_PROVIDER.*GOOGLE_OAUTH_REFRESH_TOKEN/.test(s.needs[1]), JSON.stringify(s));
  const o0 = await call(staff0, 'POST', '/api/offers', { status: 'recorded', amount: 30000, address: '1 Unconnected St', zip: '39211' });
  const qdir = path.join(base.RG_MAPS_DATA_DIR, 'backupevents');
  check('saving works while backup is not connected, and nothing is queued', o0.status === 200 && (await status()).pending === 0 && (!fs.existsSync(qdir) || fs.readdirSync(qdir).length === 0), o0.json?.error);
  check('Retry while not connected is refused plainly', (await call(admin, 'POST', '/api/backup/retry', {})).status === 409);
  check('only admins see the backup status', (await call(staff0, 'GET', '/api/backup')).status === 403 && (await call(staff0, 'POST', '/api/backup/snapshot', {})).status === 403 && (await call(staff0, 'POST', '/api/backup/retry', {})).status === 403);
  check('backup events are not readable through the store listing', (await call(admin, 'GET', '/api/store/backupevents')).status === 404);
  await stop();

  // ---------------------------------------------------------------- connected to the isolated test workbooks
  check('server starts connected to the local test Sheets API', await start(connected));
  check('startup log says connected, without any key or token', /Sheets backup: connected \(Google Sheets, restricted financial workbook\)/.test(logs) && !logs.includes('PRIVATE KEY') && !logs.includes(TOKEN));
  admin = await login(ADMIN); const staff = await login(STAFF), pub = await login(PUB);
  s = await status();
  check('admin status: connected, durable, finance workbook, coverage listed', s.configured && s.provider === 'google' && s.finance && s.durable && s.covers.length === 5 && s.tabs.includes('Closing Financials'));

  // 1. generated estimate
  const est = await call(staff, 'POST', '/api/estimates', { subject: { address: '100 Estimate Way', zip: '39211', propertyId: 'PROP-TEST-EST' }, result: { low: 40000, high: 52000 }, status: 'logged' });
  s = await settle();
  const er = rowsFor(MAIN, 'offers', est.json.id);
  check('estimate: one “Generated estimate” row in Offers & Estimates with low/high, not communicated', est.status === 200 && er.length === 1 && er[0][col('offers', 'Record type')] === 'Generated estimate' && er[0][col('offers', 'Low')] === 40000 && er[0][col('offers', 'High')] === 52000 && /^No/.test(er[0][col('offers', 'Communicated to seller')]) && er[0][col('offers', 'Property ID')] === 'PROP-TEST-EST' && er[0][col('offers', 'Staff')] === STAFF, JSON.stringify(er));
  check('…the tab was created with its header row', books[MAIN]['Offers & Estimates'][0].join('|') === TABS.offers.cols.join('|'));
  // 2. communicated offer
  const off = await call(staff, 'POST', '/api/offers', { status: 'sent', channel: 'email', amount: 47500, address: '=HYPERLINK("https://example.com")', zip: '39211', propertyId: 'PROP-TEST-OFF' });
  await settle();
  const or = rowsFor(MAIN, 'offers', off.json.id);
  check('offer: one “Offer” row, communicated to the seller (email), amount, status, staff, time', off.status === 200 && or.length === 1 && or[0][col('offers', 'Record type')] === 'Offer' && or[0][col('offers', 'Amount')] === 47500 && or[0][col('offers', 'Status')] === 'sent' && or[0][col('offers', 'Communicated to seller')] === 'Yes (email)' && or[0][col('offers', 'Event ID')] === `EV:offers:${off.json.id}:1` && or[0][col('offers', 'Timestamp')] > '2026', JSON.stringify(or));
  check('…text that looks like a formula is written as plain text (RAW)', seen.filter((x) => /:append/.test(x.url)).every((x) => /valueInputOption=RAW/.test(x.url)) && or[0][col('offers', 'Address')].startsWith('=HYPERLINK'));
  await call(staff, 'POST', `/api/offers/${off.json.id}`, { status: 'countered', amount: 49000, note: 'Seller countered' });
  await settle();
  check('an offer update is a new row; the first row is unchanged', rowsFor(MAIN, 'offers', off.json.id).length === 2 && rowsFor(MAIN, 'offers', off.json.id)[0][col('offers', 'Amount')] === 47500 && rowsFor(MAIN, 'offers', off.json.id)[1][col('offers', 'Status')] === 'countered');
  // 3. confirmed closing, then a correction
  const D = 'BK-TEST-1';
  const dl = await call(admin, 'POST', `/api/deals/${D}`, { transactionId: D, status: 'closed', address: '3875 Slayton Ave', city: 'Jackson', zip: '39213', lon: -90.214858, lat: 32.347086, contractDate: '2026-10-20', closeDate: '2026-11-18', contractPrice: 41000, dispoPrice: 56000, assignmentFee: 15000, leadSource: 'Direct mail' });
  const cf = await call(admin, 'POST', `/api/deals/${D}/confirm`, { note: 'Settlement statement reviewed (test)' });
  await settle();
  const cr = rowsFor(MAIN, 'closings', D);
  check('closing: submitted and confirmed rows with contract and close dates and Days to Close', dl.status === 200 && cf.status === 200 && cr.length === 2 && cr[1][col('closings', 'Event')] === 'Closing confirmed' && cr[1][col('closings', 'Confirmation')] === 'Confirmed' && cr[1][col('closings', 'Contract date')] === '2026-10-20' && cr[1][col('closings', 'Close date')] === '2026-11-18' && cr[1][col('closings', 'Days to Close')] === 29, JSON.stringify(cr));
  const corr = await call(admin, 'POST', `/api/deals/${D}`, { closeDate: '2026-11-20', assignmentFee: 15500, note: 'Corrected per final settlement statement (test)' });
  await settle();
  const cr2 = rowsFor(MAIN, 'closings', D);
  const fix = cr2.find((r) => r[col('closings', 'Event')] === 'Closing corrected');
  check('correction: new rows (corrected, then confirmation removed); earlier rows kept', corr.status === 200 && cr2.length === 4 && cr2[0][col('closings', 'Close date')] === '2026-11-18' && fix && cr2[3][col('closings', 'Event')] === 'Confirmation removed', JSON.stringify(cr2.map((r) => r[1])));
  check('…correction history: close date from → to, Days to Close recalculated, fee named without the amount', fix && /closeDate: 2026-11-18 → 2026-11-20/.test(fix[col('closings', 'Correction')]) && /daysToClose: 29 → 31/.test(fix[col('closings', 'Correction')]) && /Assignment fee changed \(amount in the restricted workbook\)/.test(fix[col('closings', 'Correction')]) && fix[col('closings', 'Note')] === 'Corrected per final settlement statement (test)', fix?.[col('closings', 'Correction')]);
  const mainText = JSON.stringify(books[MAIN]);
  check('main workbook holds no financial amounts and no JV partner details', ![41000, 56000, 15000, 15500].some((n) => mainText.includes(`,${n},`) || mainText.includes(`,${n}]`)) && !/jvPartner"|fixture-/.test(mainText));
  const fr = tabRows(FIN, 'financials').filter((r) => r[2] === D);
  check('restricted workbook: Closing Financials rows with prices, fee and the fee correction', fr.length === 4 && fr[0][col('financials', 'RG contract price')] === 41000 && fr[0][col('financials', 'Final dispo price')] === 56000 && fr.some((r) => /Assignment fee: 15000 → 15500/.test(r[col('financials', 'Financial correction')])), JSON.stringify(fr));
  await call(admin, 'POST', `/api/deals/${D}/confirm`, { note: 'Re-confirmed after correction (test)' });
  // 4. report activity
  const snap = { createdAt: new Date().toISOString(), live: true, subject: { label: '100 Estimate Way', zip: '39211', lon: -90.143, lat: 32.38, propertyId: 'PROP-TEST-EST' }, rows: [{ n: 1, distanceMi: 0.4, comp: { id: 'test:comp-1', address: '101 Lakeside Dr', city: 'Brandon', zip: '39042', source: 'test', sourceLabel: 'Test', price: 99000, observedDate: '2026-12-01', beds: 3, baths: 2, sqft: 1300 } }] };
  const rep = await call(staff, 'POST', '/api/reports', { snapshot: snap, title: 'Backup test report' });
  const rep2 = await call(staff, 'POST', '/api/reports', { snapshot: snap, title: 'Backup test report', parentId: rep.json?.id });
  const dlr = await fetch(`${B}/api/reports/${rep.json?.id}/download`, { headers: { Cookie: staff } }); await dlr.text();
  await settle();
  const rr = tabRows(MAIN, 'reports');
  const v1 = rr.filter((r) => r[col('reports', 'Report ID')] === rep.json?.id), v2 = rr.filter((r) => r[col('reports', 'Report ID')] === rep2.json?.id);
  check('report activity: saved and downloaded rows on v1, saved on v2, each with its exact version and the property', rep.status === 201 ? v1.map((r) => r[1]).join() === 'Saved,Downloaded' && v1.every((r) => r[col('reports', 'Version')] === 1) && v2.map((r) => r[1]).join() === 'Saved' && v2[0][col('reports', 'Version')] === 2 && v1[0][col('reports', 'Property ID')] === 'PROP-TEST-EST' : false, `${rep.json?.error ?? ''} ${JSON.stringify(rr.map((r) => r.slice(1, 6)))}`);
  check('…the row says the PDF itself is not backed up (no private Drive copy)', v1.every((r) => /Not backed up: no private Drive copy/.test(r[col('reports', 'PDF copy')])));
  // 5. Seller Deal Map publishing change
  const png = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex'));
  const ph = (await call(admin, 'POST', `/api/photos?for=deal:${D}`, png, { 'Content-Type': 'image/png', 'X-Upload-Id': 'backup-photo-0001', 'X-Filename': 'front.png' })).json;
  const cards = (await call(pub, 'GET', '/api/proofcards')).json; const cid = cards.deals?.find((x) => x.txId === D)?.cardId;
  await call(pub, 'POST', `/api/proofcards/${cid}`, { draft: { label: 'Slayton Ave area, Jackson', photoIds: [ph?.id].filter(Boolean), review: { text: 'Fast and fair (test).', attribution: 'Seller, Jackson', approved: true } } });
  await settle();
  check('a card draft is not a publishing change (no row)', rowsFor(MAIN, 'sdm', cid).length === 0);
  const pubd = await call(pub, 'POST', `/api/proofcards/${cid}/publish`, {});
  const unp = await call(pub, 'POST', `/api/proofcards/${cid}/unpublish`, {});
  await settle();
  const sr = rowsFor(MAIN, 'sdm', cid);
  check('publishing: “Card published” and “Card unpublished” rows with the public label and version', pubd.status === 200 && unp.status === 200 && sr.map((r) => r[1]).join() === 'Card published,Card unpublished' && sr[0][col('sdm', 'Public label / name')] === 'Slayton Ave area, Jackson' && sr[0][col('sdm', 'Deal ID')] === D && String(sr[0][col('sdm', 'Published version')]) === '1', `${pubd.json?.error ?? ''} ${JSON.stringify(sr)}`);
  const pl = await call(pub, 'POST', '/api/placements', { name: 'Backup test page', kind: 'website', pageUrl: 'https://www.example.com/sold-homes', width: '100%', height: 640 });
  await call(pub, 'POST', `/api/placements/${pl.json?.id}/active`, { active: false, reason: 'Backup test' });
  await settle();
  check('placement changes are rows too (registered, deactivated)', rowsFor(MAIN, 'sdm', pl.json?.id).map((r) => r[1]).join() === 'Placement registered,Placement deactivated', JSON.stringify(rowsFor(MAIN, 'sdm', pl.json?.id).map((r) => r[1])));
  check('no seller contact details or homeowner searches in any row', !/@example\.com|601-555|searches/i.test(JSON.stringify(books)));

  // ---------------------------------------------------------------- a failed write: save succeeds, event waits, retry writes one row
  fail = { mode: 'error', count: 1000 };
  const f1 = await call(staff, 'POST', '/api/offers', { status: 'sent', channel: 'verbal', amount: 51000, address: '2 Outage Ln', zip: '39211' });
  s = await settle((x) => x.failed > 0);
  check('Sheets down: the offer still saves immediately', f1.status === 200 && f1.json.id && (await call(staff, 'GET', '/api/store/offers')).json.some((o) => o.id === f1.json.id));
  check('…the event stays queued as failed, with the error, and is not in the sheet', s.failed === 1 && /503/.test(s.lastError ?? '') && rowsFor(MAIN, 'offers', f1.json.id).length === 0, JSON.stringify(s));
  const r1 = await call(admin, 'POST', '/api/backup/retry', {});
  check('Retry while still down keeps it queued', r1.status === 200 && r1.json.failed === 1);
  fail = null;
  const r2 = await call(admin, 'POST', '/api/backup/retry', {});
  check('Retry after recovery writes exactly one row; nothing left waiting', r2.json.failed === 0 && r2.json.pending === 0 && countId(MAIN, 'offers', `EV:offers:${f1.json.id}:1`) === 1 && r2.json.lastError === null, JSON.stringify(r2.json));
  await call(admin, 'POST', '/api/backup/retry', {});
  check('…a second Retry adds nothing', countId(MAIN, 'offers', `EV:offers:${f1.json.id}:1`) === 1);

  // ---------------------------------------------------------------- the write succeeds but the response is lost: no duplicate
  fail = { mode: 'drop-append' };
  const f2 = await call(staff, 'POST', '/api/offers', { status: 'sent', channel: 'text', amount: 52000, address: '3 Lost Reply Rd', zip: '39211' });
  s = await settle((x) => x.failed > 0);
  check('lost response: the row reached the sheet but RG Maps marked it failed', s.failed === 1 && countId(MAIN, 'offers', `EV:offers:${f2.json.id}:1`) === 1, JSON.stringify(s));
  const r3 = await call(admin, 'POST', '/api/backup/retry', {});
  check('…Retry finds the Event ID already in the sheet and does not write it again', r3.json.failed === 0 && countId(MAIN, 'offers', `EV:offers:${f2.json.id}:1`) === 1);

  // ---------------------------------------------------------------- queued writes survive a restart (durable storage)
  fail = { mode: 'error', count: 1000 };
  const f3 = await call(staff, 'POST', '/api/offers', { status: 'sent', channel: 'email', amount: 53000, address: '4 Restart Ave', zip: '39211' });
  await settle((x) => x.failed > 0);
  await stop(); fail = null;
  check('server restarts', await start(connected));
  admin = await login(ADMIN);
  s = await settle();
  check('after a restart the queued write is sent once, automatically', s.failed === 0 && s.pending === 0 && countId(MAIN, 'offers', `EV:offers:${f3.json.id}:1`) === 1, JSON.stringify(s));

  // ---------------------------------------------------------------- Backup Now
  const before = Object.fromEntries(Object.keys(books[MAIN]).map((t) => [t, books[MAIN][t].length]));
  check('Backup Now is admin-only', (await call(await login(STAFF), 'POST', '/api/backup/snapshot', {})).status === 403);
  const sn = await call(admin, 'POST', '/api/backup/snapshot', {});
  const so = books[MAIN]['Snapshot · Offers & Estimates'] ?? [];
  check('Backup Now writes labelled snapshot tabs: a note row, headers, one row per current record', sn.status === 200 && /^Snapshot of the current records, taken .* by admin-test@/.test(so[0]?.[0] ?? '') && so[1]?.[0] === 'Record type' && so.length - 2 === sn.json.counts['Snapshot · Offers & Estimates'] && so.length - 2 === (await call(admin, 'GET', '/api/store/offers')).json.length + (await call(admin, 'GET', '/api/store/estimates')).json.length, JSON.stringify(sn.json?.counts));
  const sc = books[MAIN]['Snapshot · Confirmed Closings'] ?? [];
  check('…confirmed closings snapshot: current dates and the correction count, no amounts', sc.length === 3 && sc[2][0] === D && sc[2][4] === '2026-11-20' && sc[2][5] === 31 && sc[2][8] === 1 && !JSON.stringify(sc).includes('15500'));
  check('…financial snapshot only in the restricted workbook', (books[FIN]['Snapshot · Closing Financials'] ?? [])[2]?.includes(15500) && !('Snapshot · Closing Financials' in books[MAIN]));
  check('…activity tabs keep every earlier row', Object.entries(before).filter(([t]) => !t.startsWith('Snapshot')).every(([t, n]) => books[MAIN][t].length === n));
  await call(staff, 'POST', '/api/offers', { status: 'recorded', amount: 54000, address: '5 After Snapshot St', zip: '39211' });
  await settle();
  const sn2 = await call(admin, 'POST', '/api/backup/snapshot', {});
  check('a second Backup Now replaces the snapshot (not appended) and activity still grows', sn2.status === 200 && books[MAIN]['Snapshot · Offers & Estimates'].length === so.length + 1 && books[MAIN]['Offers & Estimates'].length === before['Offers & Estimates'] + 1, `${sn2.status} ${books[MAIN]['Snapshot · Offers & Estimates'].length} vs ${so.length}; ${books[MAIN]['Offers & Estimates'].length} vs ${before['Offers & Estimates']}`);
  s = await status();
  check('status shows the last successful sync and the last Backup Now', s.lastSuccessAt > '2026' && s.lastSnapshot?.status === 'ok' && s.lastSnapshot.by === ADMIN);

  // ---------------------------------------------------------------- credentials
  const sheetBodies = seen.filter((x) => x.url !== '/token').map((x) => x.body + x.url).join('\n');
  check('no key, token or credential in any sheet request body or row', !sheetBodies.includes('PRIVATE KEY') && !sheetBodies.includes(TOKEN) && !JSON.stringify(books).includes('PRIVATE KEY') && !JSON.stringify(books).includes(PASS));
  check('no key, token or password in the server log', !logs.includes('PRIVATE KEY') && !logs.includes(TOKEN) && !logs.includes(PASS) && !logs.includes(SA.private_key.slice(40, 80)));
  const disk = fs.readdirSync(path.join(base.RG_MAPS_DATA_DIR, 'backupevents')).map((f) => fs.readFileSync(path.join(base.RG_MAPS_DATA_DIR, 'backupevents', f), 'utf8')).join('');
  check('the durable queue holds rows only, no credentials', disk.length > 0 && !disk.includes('PRIVATE KEY') && !disk.includes(TOKEN));
} catch (e) { check('unexpected error', false, e.stack); }
finally { await stop(); fake.close(); }
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
fs.rmSync(work, { recursive: true, force: true });
process.exit(pass === results.length ? 0 : 1);
