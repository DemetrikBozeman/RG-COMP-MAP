// Production-recovery checks with test data, against a local stand-in for Google (OAuth, STS + service-account
// impersonation, Sheets v4, Drive v3), never Google itself. Throwaway data directories and accounts (random password).
//   1. Keyless workload identity and OAuth offline access both sign in (no service-account key anywhere).
//   2. A Sheets write interrupted by killing the app (before and after the row lands) reaches the sheet exactly once
//      after a restart.
//   3. Scheduled + on-demand versioned exports to a private Drive folder; failures show as needing attention.
//   4. Restore into a fresh isolated app: saved list, offer, closing, report versions, photos, published card,
//      placements, zones and properties reopen. A non-empty directory (the source app's) is refused untouched.
//   5. The one-time OAuth authorization script stores the refresh token in a file and never prints it.
//
//   node tests/recovery.mjs     (ports 8193, 8194 and 8293; no network needed)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { hashPassword } = await imp('server/auth.mjs');
const { TABS } = await imp('server/backup.mjs');
const { openDestination, restoreExport, buildExport } = await imp('server/exports.mjs');
const { createStore } = await imp('server/store.mjs');
const PORT = Number(process.env.TEST_PORT ?? 8193), PORT2 = PORT + 1, GP = PORT + 100;
const B = `http://127.0.0.1:${PORT}`, B2 = `http://127.0.0.1:${PORT2}`, G = `http://127.0.0.1:${GP}`;
const PASS = crypto.randomBytes(18).toString('base64url');
const ADMIN = 'admin-test@rgbuyshomes.test', STAFF = 'staff-test@rgbuyshomes.test';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rgmaps-recovery-'));
const DATA = path.join(work, 'app-disk'), RESTORED = path.join(work, 'restored-disk');
const MAIN = 'TEST-RECOVERY-WORKBOOK', FOLDER = 'TEST-EXPORT-FOLDER', SA = 'rg-maps-backup@test-project.iam.gserviceaccount.com';
const CLIENT = { id: 'test-client.apps.googleusercontent.com', secret: crypto.randomBytes(12).toString('hex') };
const REFRESH = `1//test-${crypto.randomBytes(16).toString('hex')}`;
const SUBJECT = `render-oidc-test.${crypto.randomBytes(16).toString('hex')}`; // the "Render" OIDC token
const SECRETS = [CLIENT.secret, REFRESH, SUBJECT, PASS];

// ---------------------------------------------------------------- local Google stand-in
const issued = new Set(); const fed = new Set(); const codes = new Map(); const seen = [];
const sheets = { [MAIN]: {} }; const drive = new Map(); const sessions = new Map(); // id -> { name, parents, data, folder }
let sheetFail = null, driveFail = null, appendArrived = null;
const tok = (set) => { const t = `ya29.test-${crypto.randomBytes(12).toString('hex')}`; set.add(t); return t; };
const fake = http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks); const body = raw.toString('utf8');
  const url = new URL(req.url, G); seen.push({ method: req.method, url: req.url, body: raw.length < 20000 ? body : '' });
  const json = (code, o, h = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...h }); res.end(JSON.stringify(o)); };
  const form = () => new URLSearchParams(body);
  // OAuth (consent redirect + token endpoint)
  if (url.pathname === '/oauth/auth') { const code = crypto.randomBytes(8).toString('hex'); codes.set(code, url.searchParams.get('code_challenge')); res.writeHead(302, { Location: `${url.searchParams.get('redirect_uri')}?code=${code}&state=${url.searchParams.get('state')}` }); return res.end(); }
  if (url.pathname === '/oauth/token') {
    const f = form(); if (f.get('client_id') !== CLIENT.id || f.get('client_secret') !== CLIENT.secret) return json(401, { error: 'invalid_client' });
    if (f.get('grant_type') === 'refresh_token') return f.get('refresh_token') === REFRESH ? json(200, { access_token: tok(issued), expires_in: 3599 }) : json(400, { error: 'invalid_grant' });
    if (f.get('grant_type') === 'authorization_code') {
      const ch = codes.get(f.get('code')); codes.delete(f.get('code'));
      if (!ch || crypto.createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== ch) return json(400, { error: 'invalid_grant' });
      const idt = `x.${Buffer.from(JSON.stringify({ email: 'rg-maps-backup@rgbuyshomes.test' })).toString('base64url')}.y`;
      return json(200, { access_token: tok(issued), refresh_token: REFRESH, expires_in: 3599, id_token: idt });
    }
    return json(400, { error: 'unsupported_grant_type' });
  }
  // Workload identity: STS exchange of the platform's OIDC token, then service-account impersonation
  if (url.pathname === '/sts/v1/token') { const f = form(); return f.get('subject_token') === SUBJECT && f.get('audience')?.includes('workloadIdentityPools') ? json(200, { access_token: tok(fed), token_type: 'Bearer', expires_in: 3600 }) : json(400, { error: 'invalid_grant' }); }
  if (url.pathname === `/iam/v1/projects/-/serviceAccounts/${SA}:generateAccessToken`) {
    if (!fed.has((req.headers.authorization ?? '').replace('Bearer ', ''))) return json(403, { error: { message: 'Permission iam.serviceAccounts.getAccessToken denied' } });
    return json(200, { accessToken: tok(issued), expireTime: new Date(Date.now() + 3600e3).toISOString() });
  }
  if (!issued.has((req.headers.authorization ?? '').replace('Bearer ', '')) && !url.pathname.startsWith('/upload/session/')) return json(401, { error: { message: 'unauthenticated' } });
  // Sheets v4
  const sm = /^\/sheets\/([^/:]+)(?::batchUpdate)?(?:\/values\/(.+))?$/.exec(url.pathname);
  if (sm) {
    const book = sheets[sm[1]]; if (!book) return json(404, { error: { message: 'not found' } });
    const op = url.pathname.endsWith(':batchUpdate') ? 'add' : !sm[2] ? 'meta' : /:append$/.test(sm[2]) ? 'append' : /:clear$/.test(sm[2]) ? 'clear' : req.method === 'PUT' ? 'put' : 'get';
    const tab = sm[2] ? decodeURIComponent(sm[2].replace(/:(append|clear)$/, '')).replace(/!.*$/, '').replace(/^'(.*)'$/, '$1').replace(/''/g, "'") : null;
    if (op === 'meta') return json(200, { sheets: Object.keys(book).map((title) => ({ properties: { title } })) });
    if (op === 'add') { for (const r of JSON.parse(body).requests) book[r.addSheet.properties.title] = []; return json(200, {}); }
    if (op === 'get') return json(200, { values: (book[tab] ?? []).map((r) => [r[0]]) });
    if (op === 'append') {
      if (url.searchParams.get('valueInputOption') !== 'RAW') return json(400, { error: { message: 'expected RAW' } });
      const mode = sheetFail; const rows = JSON.parse(body).values;
      if (mode === 'apply-then-hang' || !mode) (book[tab] ??= []).push(...rows);
      if (mode) { sheetFail = null; appendArrived?.(); return; } // never answer: the app is killed while waiting
      return json(200, {});
    }
    if (op === 'clear') { book[tab] = []; return json(200, {}); }
    if (op === 'put') { book[tab] = JSON.parse(body).values; return json(200, {}); }
  }
  // Drive v3 (list, folder create, resumable upload, download, delete)
  if (driveFail && url.pathname.startsWith('/drive/')) return json(503, { error: { message: 'Drive is unavailable (test)' } });
  if (url.pathname === '/drive/v3/files' && req.method === 'GET') {
    const q = url.searchParams.get('q'); const parent = /'([^']+)' in parents/.exec(q)?.[1]; const [, how, name] = /name (=|contains) '([^']*)'/.exec(q) ?? [];
    const files = [...drive.entries()].filter(([, f]) => f.parents?.includes(parent) && (how === '=' ? f.name === name : f.name.includes(name))).map(([id, f]) => ({ id, name: f.name, size: String(f.data?.length ?? 0), md5Checksum: f.data ? crypto.createHash('md5').update(f.data).digest('hex') : undefined }));
    return json(200, { files });
  }
  if (url.pathname === '/drive/v3/files' && req.method === 'POST') { const m = JSON.parse(body); const id = `F${crypto.randomBytes(6).toString('hex')}`; drive.set(id, { name: m.name, parents: m.parents ?? ['root'], folder: true }); return json(200, { id, name: m.name }); }
  if (url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable') {
    if (driveFail) return json(503, { error: { message: 'Drive is unavailable (test)' } });
    const s = crypto.randomBytes(8).toString('hex'); sessions.set(s, JSON.parse(body)); return json(200, {}, { Location: `${G}/upload/session/${s}` });
  }
  if (url.pathname.startsWith('/upload/session/') && req.method === 'PUT') {
    const m = sessions.get(url.pathname.split('/').pop()); if (!m) return json(404, {}); sessions.delete(url.pathname.split('/').pop());
    const id = `F${crypto.randomBytes(6).toString('hex')}`; drive.set(id, { name: m.name, parents: m.parents, data: raw });
    return json(200, { id, md5Checksum: crypto.createHash('md5').update(raw).digest('hex'), size: String(raw.length) });
  }
  const dm = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
  if (dm && req.method === 'GET' && url.searchParams.get('alt') === 'media') { const f = drive.get(dm[1]); if (!f) return json(404, {}); res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(f.data); }
  if (dm && req.method === 'DELETE') { drive.delete(dm[1]); res.writeHead(204); return res.end(); }
  json(404, { error: { message: `no route ${req.method} ${url.pathname}` } });
});
await new Promise((r) => fake.listen(GP, '127.0.0.1', r));
drive.set(FOLDER, { name: 'RG Maps recovery exports (test)', parents: ['root'], folder: true });

// ---------------------------------------------------------------- app servers
const subjectFile = path.join(work, 'render-oidc.jwt'); fs.writeFileSync(subjectFile, SUBJECT);
const credFile = path.join(work, 'gcp-credentials.json');
fs.writeFileSync(credFile, JSON.stringify({ type: 'external_account', audience: '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/render/providers/render-oidc',
  subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', token_url: `${G}/sts/v1/token`, credential_source: { file: subjectFile } }));
const clean = { ...process.env };
for (const k of Object.keys(clean)) if (/^(RG_MAPS_|GOOGLE_|GCP_)/.test(k)) delete clean[k];
const base = { ...clean, HOST: '127.0.0.1', RG_MAPS_USERS: [ADMIN, STAFF].map((e) => `${e}:${hashPassword(PASS)}`).join(','), RG_MAPS_ADMINS: ADMIN, RG_MAPS_PROOF_PUBLISHERS: ADMIN, RG_MAPS_DISPO_MANAGERS: ADMIN,
  RG_MAPS_STORE_DURABLE: '1', RG_MAPS_SECRET: crypto.randomBytes(32).toString('hex'), RG_MAPS_EMAIL_PROVIDER: 'outbox', RG_MAPS_CRM_PROVIDER: 'fixture', RG_MAPS_USERS_FILE: path.join(work, 'none.json') };
const google = { RG_MAPS_BACKUP_SHEET_ID: MAIN, RG_MAPS_BACKUP_SHEETS_API: `${G}/sheets`, RG_MAPS_BACKUP_INTERVAL_SECONDS: '3600', RG_MAPS_BACKUP_TIMEOUT_SECONDS: '60',
  RG_MAPS_EXPORT_DRIVE_FOLDER_ID: FOLDER, RG_MAPS_EXPORT_DRIVE_API: G, RG_MAPS_EXPORT_INTERVAL_HOURS: '0.002' /* 7.2 s, to watch the schedule */ };
const OAUTH = { GOOGLE_OAUTH_CLIENT_ID: CLIENT.id, GOOGLE_OAUTH_CLIENT_SECRET: CLIENT.secret, GOOGLE_OAUTH_REFRESH_TOKEN: REFRESH, RG_MAPS_GOOGLE_OAUTH_TOKEN_URL: `${G}/oauth/token`, GOOGLE_OAUTH_ACCOUNT: 'rg-maps-backup@rgbuyshomes.test' };
const WIF = { GCP_WORKLOAD_IDENTITY_PROVIDER: 'projects/123456789/locations/global/workloadIdentityPools/render/providers/render-oidc', GOOGLE_APPLICATION_CREDENTIALS: credFile, GCP_SERVICE_ACCOUNT_EMAIL: SA };
// The stand-in serves impersonation at /iam/…; production uses iamcredentials.googleapis.com. Point the credential file at it.
const wifCred = JSON.parse(fs.readFileSync(credFile, 'utf8')); wifCred.service_account_impersonation_url = `${G}/iam/v1/projects/-/serviceAccounts/${SA}:generateAccessToken`; fs.writeFileSync(credFile, JSON.stringify(wifCred));

let logs = '';
function launch(port, extra) {
  const p = spawn(process.execPath, [path.join(repo, 'server/index.mjs')], { env: { ...base, PORT: String(port), ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => { logs += d; }); p.stderr.on('data', (d) => { logs += d; }); return p;
}
async function up(b, p) { for (let i = 0; i < 80; i++) { if (p.exitCode != null) return false; try { if ((await fetch(`${b}/healthz`)).ok) return true; } catch { /* */ } await sleep(150); } return false; }
const kill = (p, sig = 'SIGTERM') => new Promise((r) => { if (!p || p.exitCode != null || p.signalCode != null) return r(); p.once('exit', r); p.kill(sig); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${String(detail).slice(0, 300)}` : ''}`); };
async function login(b, email) { const r = await fetch(`${b}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: b }, body: new URLSearchParams({ email, password: PASS, next: '/map' }) }); return (r.headers.get('set-cookie') ?? '').split(';')[0]; }
const call = async (b, cookie, method, p, body, headers = {}) => {
  const raw = body instanceof Uint8Array;
  const r = await fetch(`${b}${p}`, { method, headers: { Cookie: cookie, 'X-RG-Request': '1', Origin: b, ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer()); let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch { /* */ }
  return { status: r.status, json, buf };
};
const offerRows = (id) => (sheets[MAIN][TABS.offers.title] ?? []).filter((r) => r[0] === `EV:offers:${id}:1`).length;
const listing = (d) => { const out = []; const walk = (p) => { for (const n of fs.readdirSync(p)) { const f = path.join(p, n); fs.statSync(f).isDirectory() ? walk(f) : out.push(`${path.relative(d, f)}:${fs.statSync(f).size}`); } }; walk(d); return out.sort().join('\n'); };

let app; let admin;
const st = async () => (await call(B, admin, 'GET', '/api/backup')).json;
async function settle(want = (s) => s.pending === 0 && s.failed === 0, ms = 8000) { let s; for (let t = Date.now(); Date.now() - t < ms;) { s = await st(); if (want(s)) return s; await sleep(150); } return s; }

try {
  // ================================================================ 1. OAuth offline access (RG-managed account)
  app = launch(PORT, { ...google, ...OAUTH, RG_MAPS_DATA_DIR: DATA });
  check('app starts with OAuth offline access (no service-account key)', await up(B, app));
  admin = await login(B, ADMIN); const staff = await login(B, STAFF);
  let s = await st();
  check('status: Sheets and exports signed in via OAuth, keyless; storage durable', s.configured && s.auth === 'oauth' && s.keyless && s.exports.configured && s.exports.kind === 'drive' && s.exports.auth === 'oauth' && s.durable, JSON.stringify({ a: s.auth, x: s.exports?.auth, needs: s.exports?.needs }));

  // ---- test records: zone, property, saved list, offer, confirmed closing (+correction), report versions, photo, card, placement
  const ring = [[-90.22, 32.34], [-90.20, 32.34], [-90.20, 32.36], [-90.22, 32.36]];
  const zone = await call(B, admin, 'POST', '/api/neighborhoods', { name: 'Recovery test zone', polygon: ring });
  const prop = await call(B, staff, 'POST', '/api/properties', { address: '1264 Plantation Blvd, Jackson, MS 39211', zip: '39211', lon: -90.143, lat: 32.38, details: { beds: 3, baths: 2, sqft: 1400 } });
  const list = await call(B, staff, 'POST', '/api/lists', { name: 'Recovery test list', kind: 'team' });
  const entry = await call(B, staff, 'POST', '/api/listentries', { listId: list.json?.id, property: { address: '1264 Plantation Blvd, Jackson, MS 39211', zip: '39211', lon: -90.1433, lat: 32.3796, details: {} }, notes: 'restore check' });
  const offer = await call(B, staff, 'POST', '/api/offers', { status: 'sent', channel: 'email', amount: 47500, address: '1264 Plantation Blvd', zip: '39211', propertyId: prop.json?.id });
  const D = 'RECOVERY-TEST-1';
  await call(B, admin, 'POST', `/api/deals/${D}`, { transactionId: D, status: 'closed', address: '3875 Slayton Ave', city: 'Jackson', zip: '39213', lon: -90.214858, lat: 32.347086, contractDate: '2026-10-20', closeDate: '2026-11-18', contractPrice: 41000, dispoPrice: 56000, assignmentFee: 15000, leadSource: 'Direct mail' });
  await call(B, admin, 'POST', `/api/deals/${D}`, { closeDate: '2026-11-20', note: 'Corrected per settlement statement (test)' });
  const conf = await call(B, admin, 'POST', `/api/deals/${D}/confirm`, { note: 'Settlement statement reviewed (test)' });
  const snap = { createdAt: new Date().toISOString(), live: true, subject: { label: '1264 Plantation Blvd', zip: '39211', lon: -90.143, lat: 32.38, propertyId: prop.json?.id }, rows: [{ n: 1, distanceMi: 0.4, comp: { id: 'test:comp-1', address: '101 Lakeside Dr', city: 'Brandon', zip: '39042', source: 'test', sourceLabel: 'Test', price: 99000, observedDate: '2026-12-01', beds: 3, baths: 2, sqft: 1300 } }] };
  const r1 = await call(B, staff, 'POST', '/api/reports', { snapshot: snap, title: 'Recovery test report' });
  const r2 = await call(B, staff, 'POST', '/api/reports', { snapshot: snap, title: 'Recovery test report', parentId: r1.json?.id });
  const png = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex'));
  const ph = await call(B, admin, 'POST', `/api/photos?for=deal:${D}`, png, { 'Content-Type': 'image/png', 'X-Upload-Id': 'recovery-photo-0001', 'X-Filename': 'front.png' });
  const cid = (await call(B, admin, 'GET', '/api/proofcards')).json?.deals?.find((x) => x.txId === D)?.cardId;
  await call(B, admin, 'POST', `/api/proofcards/${cid}`, { draft: { label: 'Slayton Ave area, Jackson', photoIds: [ph.json?.id], review: { text: 'Fast and fair (test).', attribution: 'Seller, Jackson', approved: true } } });
  const pub = await call(B, admin, 'POST', `/api/proofcards/${cid}/publish`, {});
  const pl = await call(B, admin, 'POST', '/api/placements', { name: 'Recovery test page', kind: 'website', pageUrl: 'https://www.example.com/sold-homes', width: '100%', height: 640 });
  const tpl = await call(B, admin, 'POST', '/api/placementtemplates', { name: 'Recovery test template', width: '100%', height: 700, mode: 'responsive', cta: { enabled: false } });
  check('test records saved (zone, property, list + entry, offer, confirmed closing, report v1/v2, photo, published card, placement, template)',
    [zone, prop, list, entry, offer, conf].every((x) => x.status === 200 || x.status === 201) && r2.json?.version === 2 && ph.status === 201 && pub.status === 200 && pl.status === 201 && tpl.status === 201,
    JSON.stringify([zone.status, prop.status, list.status, entry.status, offer.status, conf.status, r2.status, ph.status, pub.status, pl.status, tpl.status, pub.json?.error ?? '']));
  s = await settle();
  check('activity reached the Sheets log via OAuth', s.failed === 0 && offerRows(offer.json?.id) === 1, JSON.stringify({ f: s.failed, e: s.lastError }));

  // ================================================================ 2. interrupt a Sheets write: kill the app before the row lands
  sheetFail = 'hang-before'; let arrived = new Promise((r) => { appendArrived = r; });
  const o1 = await call(B, staff, 'POST', '/api/offers', { status: 'sent', channel: 'verbal', amount: 51000, address: '2 Interrupted Ln', zip: '39211' });
  await Promise.race([arrived, sleep(8000)]);
  check('interrupt (before the row lands): the offer is saved and its write is in flight', o1.status === 200 && offerRows(o1.json.id) === 0 && sheetFail === null);
  await kill(app, 'SIGKILL');
  check('…the queued event is on the disk while the app is down', fs.readdirSync(path.join(DATA, 'backupevents')).some((f) => decodeURIComponent(f).includes(o1.json.id) && JSON.parse(fs.readFileSync(path.join(DATA, 'backupevents', f), 'utf8')).status === 'pending'));
  app = launch(PORT, { ...google, ...OAUTH, RG_MAPS_DATA_DIR: DATA });
  check('app restarts', await up(B, app)); admin = await login(B, ADMIN);
  s = await settle();
  check('…after the restart the queued event reaches the sheet exactly once', s.pending === 0 && s.failed === 0 && offerRows(o1.json.id) === 1, JSON.stringify({ p: s.pending, f: s.failed, n: offerRows(o1.json.id) }));
  await kill(app);

  // ================================================================ 1b + 2b. keyless workload identity; kill the app after the row lands
  app = launch(PORT, { ...google, ...WIF, RG_MAPS_DATA_DIR: DATA });
  check('app starts with keyless workload identity (Render OIDC → STS → service account)', await up(B, app)); admin = await login(B, ADMIN);
  s = await st();
  check('status: signed in via workload identity as the service account', s.auth === 'workload-identity' && s.keyless && s.account === SA && s.exports.auth === 'workload-identity', JSON.stringify({ a: s.auth, acct: s.account }));
  sheetFail = 'apply-then-hang'; arrived = new Promise((r) => { appendArrived = r; });
  const staffW = await login(B, STAFF);
  const o2 = await call(B, staffW, 'POST', '/api/offers', { status: 'sent', channel: 'text', amount: 52000, address: '3 Lost Reply Rd', zip: '39211' });
  await Promise.race([arrived, sleep(8000)]);
  check('interrupt (after the row lands, before the app hears back)', o2.status === 200 && offerRows(o2.json.id) === 1);
  await kill(app, 'SIGKILL');
  app = launch(PORT, { ...google, ...WIF, RG_MAPS_DATA_DIR: DATA });
  check('app restarts', await up(B, app)); admin = await login(B, ADMIN);
  s = await settle();
  check('…the restart finds the Event ID in the sheet and does not write it again (exactly once)', s.pending === 0 && s.failed === 0 && offerRows(o2.json.id) === 1, JSON.stringify({ p: s.pending, f: s.failed, n: offerRows(o2.json.id) }));

  // ================================================================ 3. versioned exports to the private Drive folder
  const ex = await call(B, admin, 'POST', '/api/backup/export', {});
  const bundles = () => [...drive.values()].filter((f) => f.parents?.includes(FOLDER) && f.name.startsWith('rg-maps-export-')).map((f) => f.name).sort();
  const objects = () => [...drive.values()].filter((f) => f.parents?.includes(FOLDER) && f.name.startsWith('rg-maps-file-'));
  check('Export now writes a new versioned bundle and the photo file to the Drive folder', ex.status === 200 && ex.json.last.records > 20 && ex.json.last.files === 1 && bundles().includes(ex.json.last.name) && objects().length === 1, JSON.stringify(ex.json?.last ?? ex.json));
  const firstSuccess = ex.json.status.exports.lastSuccessAt;
  s = await settle((x) => x.exports.lastSuccessAt > firstSuccess, 20000);
  check('the schedule writes another version on its own; earlier versions are kept; the photo is not uploaded twice', s.exports.lastSuccessAt > firstSuccess && bundles().length >= 2 && objects().length === 1 && s.exports.last.by === 'schedule', JSON.stringify({ n: bundles().length, last: s.exports.last }));
  const latest = [...drive.values()].find((f) => f.name === bundles().at(-1));
  const bundleText = zlib.gunzipSync(latest.data).toString('utf8');
  check('a bundle holds every collection, the audit log and checksums, and no credential', /"format":"rg-maps-export"/.test(bundleText) && /"contentSha256"/.test(bundleText) && SECRETS.every((x) => !bundleText.includes(x)) && !bundleText.includes('PRIVATE KEY'));
  driveFail = true;
  const exFail = await call(B, admin, 'POST', '/api/backup/export', {});
  s = await st();
  check('a failed export is reported and listed as needing attention; the app keeps working', exFail.status === 502 && s.attention.some((a) => a.level === 'critical' && /last recovery export failed/i.test(a.text)) && (await call(B, staffW, 'GET', '/api/store/offers')).status === 200, JSON.stringify(s.attention));
  driveFail = null;
  const exOk = await call(B, admin, 'POST', '/api/backup/export', {});
  s = await st();
  check('after a good export nothing critical remains; status shows last success, next run and versions', exOk.status === 200 && !s.attention.some((a) => a.level === 'critical') && s.exports.nextDueAt && s.exports.versions >= 3 && s.exports.intervalHours === 0.002, JSON.stringify(s.attention));
  check('only admins see backup status or run an export', (await call(B, staffW, 'GET', '/api/backup')).status === 403 && (await call(B, staffW, 'POST', '/api/backup/export', {})).status === 403);
  await kill(app);
  check('no credential in the app log', SECRETS.every((x) => !logs.includes(x)) && ![...issued].some((t) => logs.includes(t)));

  // ================================================================ 4. restore into a fresh isolated app
  const before = listing(DATA);
  const runRestore = (args) => new Promise((resolve) => { const p = spawn(process.execPath, [path.join(repo, 'scripts/restore-export.mjs'), ...args], { env: { ...base, ...OAUTH, RG_MAPS_EXPORT_DRIVE_API: G }, cwd: work }); let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('exit', (code) => resolve({ code, out })); });
  const refuse = await runRestore(['--from-drive', FOLDER, '--into', DATA]);
  check('restore refuses a directory that holds records (the source app’s) and changes nothing', refuse.code === 1 && /not empty/.test(refuse.out) && listing(DATA) === before, refuse.out);
  const rs = await runRestore(['--from-drive', FOLDER, '--into', RESTORED]);
  check('restore from the Drive folder into an empty directory verifies checksums and writes the store', rs.code === 0 && /Restored rg-maps-export-/.test(rs.out) && fs.existsSync(path.join(RESTORED, 'files', ph.json?.id)), rs.out.slice(-300));
  check('…the source app’s directory is unchanged', listing(DATA) === before);
  const fresh = launch(PORT2, { RG_MAPS_DATA_DIR: RESTORED }); // a fresh app: no Google, no exports, its own port
  check('a fresh isolated app starts on the restored directory', await up(B2, fresh));
  const a2 = await login(B2, ADMIN), s2 = await login(B2, STAFF);
  const L = (await call(B2, s2, 'GET', '/api/store/lists')).json ?? [], E = (await call(B2, s2, 'GET', '/api/store/listentries')).json ?? [];
  check('restored: the saved list reopens with its entry', L.some((l) => l.id === list.json.id && l.name === 'Recovery test list') && E.some((e) => e.id === entry.json.entry?.id && e.listId === list.json.id && e.notes === 'restore check'), JSON.stringify({ L: L.map((l) => [l.id, l.name, l.owner, l.kind]), E: E.map((e) => [e.id, e.listId, e.notes]), want: [list.json?.id, entry.json?.entry?.id] }));
  const O = (await call(B2, s2, 'GET', '/api/store/offers')).json ?? [];
  check('restored: the offer reopens with its amount, status and history', O.some((o) => o.id === offer.json.id && o.amount === 47500 && o.status === 'sent' && o.history.length === offer.json.history.length));
  const Dl = ((await call(B2, a2, 'GET', '/api/store/deals')).json ?? []).find((d) => d.id === D);
  check('restored: the closing reopens confirmed, with the corrected date, Days to Close and its correction history', Dl?.verified && Dl.closeDate === '2026-11-20' && Dl.daysToClose === 31 && Dl.history.some((h) => h.action === 'update' && h.data?.closeDate?.from === '2026-11-18') && Dl.assignmentFee === 15000);
  const R = (await call(B2, s2, 'GET', '/api/reports')).json ?? [];
  const dl2 = await call(B2, s2, 'GET', `/api/reports/${r2.json.id}/download`);
  check('restored: both report versions reopen (v2 downloads, tied to v1’s family)', R.some((x) => x.id === r1.json.id && x.version === 1) && R.some((x) => x.id === r2.json.id && x.version === 2) && dl2.status === 200 && /101 Lakeside Dr/.test(dl2.buf.toString('utf8')));
  const pBytes = await call(B2, s2, 'GET', `/api/photos/${ph.json.id}`);
  check('restored: the photo file is byte-for-byte the uploaded one', pBytes.status === 200 && Buffer.compare(pBytes.buf, Buffer.from(png)) === 0);
  const feed = await (await fetch(`${B2}/api/public/proof-feed`)).json();
  check('restored: the published Seller Deal Map card is live in the public feed with its photo', feed.cards?.some((c) => c.id === cid && c.label === 'Slayton Ave area, Jackson') && (await fetch(`${B2}/api/public/proof-photos/${encodeURIComponent(ph.json.id)}`)).status === 200, JSON.stringify(feed).slice(0, 200));
  const P = (await call(B2, a2, 'GET', '/api/placements')).json;
  check('restored: placement and placement template', P?.placements?.some((p) => p.id === pl.json.id) && P?.templates?.some((t) => t.id === tpl.json.id));
  const N = (await call(B2, s2, 'GET', '/api/store/neighborhoods')).json ?? [], PR = (await call(B2, s2, 'GET', '/api/store/properties')).json ?? [];
  check('restored: zone and property', N.some((n) => n.id === zone.json.id) && PR.some((p) => p.id === prop.json.id));
  const b2 = (await call(B2, a2, 'GET', '/api/backup')).json;
  check('the restored app is isolated: no Sheets log or export destination connected', b2.configured === false && b2.exports.configured === false);
  await kill(fresh);
  // directory destination round trip (a second mounted disk); restore is repeatable from the restored copy
  const dirDest = path.join(work, 'export-dir'); const again = path.join(work, 'restored-again');
  const st2 = createStore(RESTORED); const bx = buildExport(st2, 'test'); const d = openDestination({}, { dir: dirDest });
  for (const f of bx.files) await d.put(f.object, f.buf); await d.put(bx.manifest.name, bx.gz);
  const rr = await restoreExport({ dest: d, into: again, log: { warn() {} } });
  check('directory destination: export and restore round-trip with the same record counts', JSON.stringify(rr.counts) === JSON.stringify(bx.manifest.counts) && rr.files === 1);
  fs.writeFileSync(path.join(dirDest, bx.files[0].object), 'tampered');
  const tamper = await restoreExport({ dest: d, into: path.join(work, 'restored-tampered') }).then(() => null, (e) => e.message);
  check('a tampered file is caught by its checksum and nothing is restored', /failed its checksum/.test(tamper ?? '') && !fs.existsSync(path.join(work, 'restored-tampered')));

  // ================================================================ 5. one-time OAuth authorization script
  const tokenFile = path.join(work, 'refresh-token.txt');
  const auth = spawn(process.execPath, [path.join(repo, 'scripts/google-authorize.mjs'), '--out', tokenFile, '--create-folder'], { env: { ...clean, GOOGLE_OAUTH_CLIENT_ID: CLIENT.id, GOOGLE_OAUTH_CLIENT_SECRET: CLIENT.secret, RG_MAPS_GOOGLE_AUTH_URL: `${G}/oauth/auth`, RG_MAPS_GOOGLE_OAUTH_TOKEN_URL: `${G}/oauth/token`, RG_MAPS_EXPORT_DRIVE_API: G } });
  let aout = ''; auth.stdout.on('data', (d) => { aout += d; }); auth.stderr.on('data', (d) => { aout += d; });
  for (let i = 0; i < 50 && !/^http\S+$/m.test(aout); i++) await sleep(100);
  const consent = (/^(http\S+)$/m.exec(aout) ?? [])[1];
  const redir = await fetch(consent, { redirect: 'manual' }); await fetch(redir.headers.get('location'));
  await new Promise((r) => auth.on('exit', r));
  check('authorization script: offline consent with PKCE, refresh token saved to the file only, export folder created', /access_type=offline/.test(consent) && /drive\.file/.test(decodeURIComponent(consent)) && fs.readFileSync(tokenFile, 'utf8').trim() === REFRESH && !aout.includes(REFRESH) && /RG_MAPS_EXPORT_DRIVE_FOLDER_ID=F/.test(aout), aout.replace(REFRESH, '[token]').slice(-300));
  const inRepo = await new Promise((resolve) => { const p = spawn(process.execPath, [path.join(repo, 'scripts/google-authorize.mjs'), '--out', path.join(repo, 'token.txt')], { env: { ...clean, GOOGLE_OAUTH_CLIENT_ID: 'x', GOOGLE_OAUTH_CLIENT_SECRET: 'y' } }); p.on('exit', resolve); });
  check('…refuses to write a token inside the repository', inRepo === 2 && !fs.existsSync(path.join(repo, 'token.txt')));
} catch (e) { check('unexpected error', false, e.stack); }
finally { await kill(app); fake.close(); }
const pass = results.filter(Boolean).length;
console.log(`\n${pass}/${results.length} checks passed`);
fs.rmSync(work, { recursive: true, force: true });
process.exit(pass === results.length ? 0 : 1);
