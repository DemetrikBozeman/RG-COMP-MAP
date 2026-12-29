// RG Maps server: serves the built app at /map behind sign-in, and live records at /api/data.
// Node built-ins only. Run after `npm run build`:  node server/index.mjs
//
// Environment
//   RG_MAPS_SECRET           required: 32+ random chars used to sign session cookies
//   RG_MAPS_USERS_FILE       users JSON from server/add-user.mjs (default server/users.json)
//   RG_MAPS_USERS            optional inline "email:scrypt$...,email:scrypt$..."
//   RG_MAPS_TRUSTED_HEADER   optional SSO: header set by an auth proxy in front of this server
//                            (e.g. cf-access-authenticated-user-email, x-auth-request-email).
//                            Only set this when the proxy strips that header from client requests.
//   RG_MAPS_ALLOWED_DOMAINS  with TRUSTED_HEADER: comma list of email domains allowed in
//   RG_MAPS_SESSION_HOURS    default 12
//   RG_MAPS_APPROVERS        comma list of emails allowed to approve ranges, pin corrections, neighborhood boundaries and publishing
//   RG_MAPS_ADMINS           comma list: admins (edit deal information, confirm closings)
//   RG_MAPS_DISPO_MANAGERS   comma list: dispositions managers (edit deal information, confirm closings)
//   RG_MAPS_BUYBOX_MANAGERS  comma list: may edit and publish Buy Box rules (admins can too)
//   RG_MAPS_PROOF_PUBLISHERS comma list: may build, publish and unpublish Seller Proof Map cards (approvers can too)
//   RG_MAPS_FINANCE_VIEWERS  comma list: may see financial actuals (assignment fee, JV partner share). Admins, dispositions
//                            managers and approvers always can; everyone else gets deal records without those fields.
//   RG_MAPS_OFFER_TEMPLATES_APPROVED  set 1 once RG approves the offer proof wording; until then proofs are drafts or tests
//   RG_MAPS_PUBLIC_URL       this server's public origin, used in links sent to Acquisitions (e.g. https://maps.rgbuyshomes.com)
//   RG_MAPS_ACQ_OPP_URL      Acquisitions opportunity URL template with {id}, for "Back to Opportunity"
//   RG_MAPS_ACQ_WEBHOOK_URL  where attachments are pushed (POST, X-RG-Idempotency-Key); RG_MAPS_ACQ_WEBHOOK_SECRET is sent as X-RG-Hook-Secret
//   RG_MAPS_ACQ_PROVIDER=outbox  FIXTURE: write attachments to <data>/acq-outbox.jsonl instead
//                            If neither ADMINS nor DISPO_MANAGERS is set, approvers keep these rights (as before).
//   RG_MAPS_DATA_DIR         where saved reports, reviews, offers, estimates live (default ./var)
//   RG_MAPS_STORE_DURABLE    set 1 only when RG_MAPS_DATA_DIR is on a persistent disk
//   RG_MAPS_HOOK_SECRET      shared secret for /api/hooks/* (Dispo closings, offers, website estimates)
//   RG_MAPS_SELLER_FUNNEL_URL  "Get My Offer" target on published seller-proof maps
//   RG_MAPS_EMBED_ANCESTORS  space-separated origins allowed to iframe /proof (default: any https origin)
//   RG_MAPS_PROOF_CTA_URL / RG_MAPS_PROOF_CTA_LABEL  optional button on the standalone /proof page only (never inside an iframe)
//   RG_MAPS_PROOF_LOOKUPS_PER_DAY  public Seller Proof Map address searches per visitor per day: 1–5 (default 5; 3 to lower it)
//   Email / CRM / sheet:     see server/integrations.mjs
//   PORT / HOST              default 8080 / 0.0.0.0
import http from 'node:http';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSessions, createLimiter, loadUsers, verifyPassword } from './auth.mjs';
import { geocodeSubject, suggestAddresses } from './geocode.mjs';
import { createLookupGate, lookupLimit, visitorIds, resultKey, VISITOR_COOKIE } from './proof-lookup.mjs';
import { publicPlacement, recordEvent, validPlacementId, EMBED_JS } from './placements.mjs';
import { createStore } from './store.mjs';
import { importOriginalZones } from './original-zones.mjs';
import { createApi } from './api.mjs';
import { createBackup } from './backup.mjs';
import { createExports } from './exports.mjs';
import { redactDeal } from './fields.mjs';
import { createWorkApi } from './work.mjs';
import { emailStatus, crmStatus, sheetStatus } from './integrations.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = path.resolve(process.env.RG_MAPS_DIST ?? path.join(root, 'dist'));
const LIVE = path.resolve(process.env.RG_MAPS_LIVE ?? path.join(root, 'data/live'));
const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '0.0.0.0';

let SECRET = process.env.RG_MAPS_SECRET ?? '';
if (SECRET.length < 32) {
  if (process.env.NODE_ENV === 'production') { console.error('RG_MAPS_SECRET must be at least 32 characters.'); process.exit(1); }
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('RG_MAPS_SECRET not set: using a random secret (sessions end when the server restarts).');
}
const users = loadUsers({ file: process.env.RG_MAPS_USERS_FILE ?? path.join(root, 'server/users.json'), inline: process.env.RG_MAPS_USERS });
const TRUSTED = (process.env.RG_MAPS_TRUSTED_HEADER ?? '').toLowerCase();
const DOMAINS = (process.env.RG_MAPS_ALLOWED_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
if (!users.size && !TRUSTED) console.warn('No users configured: add one with `node server/add-user.mjs you@company.com`.');
const sessions = createSessions(SECRET, Number(process.env.RG_MAPS_SESSION_HOURS ?? 12));
const limiter = createLimiter();
const geoLimiter = createLimiter(60, 60e3); // subject lookups: 60 a minute per user
const suggestLimiter = createLimiter(120, 60e3); // address type-ahead: 120 a minute per user
// Public Seller Proof Map: completed address lookups per visitor per day (server-side), plus a short-term cap per IP
// so failed lookups (which do not count) cannot be used to hammer the geocoder.
const proofGate = createLookupGate({ limit: lookupLimit(process.env.RG_MAPS_PROOF_LOOKUPS_PER_DAY) });
const proofBurst = createLimiter(20, 60e3);
const proofEvents = createLimiter(120, 60e3); // public activity beacons per IP
let proofVisitors = null; // created once the secret is known
const COOKIE = 'rgm_session';
const DUMMY_HASH = 'scrypt$16384$c2FsdHNhbHRzYWx0$' + Buffer.alloc(32).toString('base64url');
const LIVE_FILES = new Set(['zones.json', 'deals.json', 'comps.json', 'sources.json', 'buyers.json']);
const APPROVERS = new Set((process.env.RG_MAPS_APPROVERS ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
const isApprover = (email) => APPROVERS.has(String(email).toLowerCase());
const emails = (k) => new Set((process.env[k] ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
const ADMINS = emails('RG_MAPS_ADMINS'), DISPO = emails('RG_MAPS_DISPO_MANAGERS'), BUYBOX = emails('RG_MAPS_BUYBOX_MANAGERS'), PROOF = emails('RG_MAPS_PROOF_PUBLISHERS'), FINANCE = emails('RG_MAPS_FINANCE_VIEWERS');
const LEGACY_ROLES = !ADMINS.size && !DISPO.size; // older setups: approvers were the only elevated role
const roles = (email) => {
  const e = String(email).toLowerCase();
  const admin = ADMINS.has(e) || (LEGACY_ROLES && APPROVERS.has(e));
  return { approver: APPROVERS.has(e), admin, dispoManager: DISPO.has(e), dealEditor: admin || DISPO.has(e), buyboxManager: BUYBOX.has(e) || admin, proofPublisher: PROOF.has(e) || APPROVERS.has(e), financials: admin || DISPO.has(e) || APPROVERS.has(e) || FINANCE.has(e) };
};
const DATA_DIR = path.resolve(process.env.RG_MAPS_DATA_DIR ?? path.join(root, 'var'));
const DURABLE = process.env.RG_MAPS_STORE_DURABLE === '1';
// A store declared durable must live outside the app directory: on hosts like Render the app directory is
// rebuilt on every deploy, so only a mounted disk (e.g. /var/data) survives.
if (DURABLE && !path.relative(root, DATA_DIR).startsWith('..') && process.env.NODE_ENV === 'production') {
  console.error(`RG_MAPS_STORE_DURABLE=1 but RG_MAPS_DATA_DIR (${DATA_DIR}) is inside the app directory, which is replaced on deploy. Point it at the mounted disk.`);
  process.exit(1);
}
let store;
try { store = createStore(DATA_DIR, { durable: DURABLE }); }
catch (e) { console.error(e.message); process.exit(1); }
{ const r = importOriginalZones(store); if (r.created || r.updated) console.log(`Original Offer Zones: ${r.created} created, ${r.updated} updated, ${r.unchanged} unchanged${r.keptStaffBoundary ? `, ${r.keptStaffBoundary} staff-edited boundaries kept` : ''}`); }
/** Deal-sheet deals (location and close date for verified closings), re-read when the file changes. */
let liveDealsCache = { mtime: 0, list: [] };
const liveDeals = () => {
  try { const f = path.join(LIVE, 'deals.json'); const m = fs.statSync(f).mtimeMs; if (m !== liveDealsCache.mtime) { const raw = JSON.parse(fs.readFileSync(f, 'utf8')); liveDealsCache = { mtime: m, list: Array.isArray(raw) ? raw : raw.deals ?? [] }; } }
  catch { /* no live data: verified closings use their own fields */ }
  return liveDealsCache.list;
};
// Google Sheets backup: queued after each save, written in the background (server/backup.mjs).
const backup = createBackup({ store });
store.onWrite(backup.onWrite);
{ const b = backup.status(); console.log(b.configured ? `Sheets backup: connected (${b.fixture ? 'local outbox fixture' : 'Google Sheets'}${b.finance ? ', restricted financial workbook' : ', no financial workbook'})${store.durable ? '' : '; queue is on temporary storage'}` : 'Sheets backup: not connected'); if (b.configured) void backup.flush({ force: true }); }
// Scheduled, versioned recovery exports to separate private storage (server/exports.mjs).
const exportsJob = createExports({ store });
{ const x = exportsJob.status(); console.log(x.configured ? `Recovery exports: ${x.kind === 'drive' ? 'Google Drive folder' : 'separate directory'}, every ${x.intervalHours} h, keeping ${x.keep}` : 'Recovery exports: not configured'); exportsJob.startup(); }
const api = createApi({ backup, exportsJob, store, isApprover, roles, liveDeals, hookSecret: process.env.RG_MAPS_HOOK_SECRET ?? '', funnelUrl: process.env.RG_MAPS_SELLER_FUNNEL_URL ?? '', offerTemplatesApproved: process.env.RG_MAPS_OFFER_TEMPLATES_APPROVED === '1' });
const work = createWorkApi({ store, roles, hookSecret: process.env.RG_MAPS_HOOK_SECRET ?? '', publicUrl: (process.env.RG_MAPS_PUBLIC_URL ?? '').replace(/\/$/, '') });
const EMBED_ANCESTORS = process.env.RG_MAPS_EMBED_ANCESTORS ?? 'https:';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.geojson': 'application/geo+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webm': 'video/webm', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tiles.openfreemap.org https://static.wixstatic.com", "font-src 'self'",
  "connect-src 'self' https://tiles.openfreemap.org https://photon.komoot.io", "worker-src blob:", "child-src blob:", "frame-src 'self'",
  "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');

const cookies = (req) => Object.fromEntries((req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length === 2));
const isHttps = (req) => req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' || process.env.RG_MAPS_SECURE_COOKIE === '1';
const visitorCookie = (value) => `${VISITOR_COOKIE}=${value}; Path=/; Max-Age=172800; HttpOnly; SameSite=None; Secure`;
/** The public visitor id from the signed cookie; issues a new one (to be set on the response) when missing. */
function publicVisitor(req) {
  proofVisitors ??= visitorIds(SECRET);
  const id = proofVisitors.read(cookies(req)[VISITOR_COOKIE]);
  if (id) return { key: `v:${id}`, setCookie: null };
  const fresh = proofVisitors.issue();
  return { key: `ip:${clientIp(req)}`, setCookie: visitorCookie(fresh.value) };
}
const clientIp = (req) => (process.env.RG_MAPS_TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() : '') || req.socket.remoteAddress || '?';

function who(req) {
  const s = sessions.read(cookies(req)[COOKIE]);
  if (s) return s;
  if (TRUSTED) {
    const email = String(req.headers[TRUSTED] ?? '').trim().toLowerCase();
    if (email && (!DOMAINS.length || DOMAINS.includes(email.split('@')[1]))) return { email, via: 'sso' };
  }
  return null;
}
function setSession(req, res, email, via) {
  res.setHeader('Set-Cookie', `${COOKIE}=${sessions.issue(email, via)}; Path=/; HttpOnly; SameSite=Lax${isHttps(req) ? '; Secure' : ''}; Max-Age=${Number(process.env.RG_MAPS_SESSION_HOURS ?? 12) * 3600}`);
}
/** Only same-site /map links are valid post-login targets. */
function safeNext(v) { return typeof v === 'string' && /^\/map(\?[^\s\\]*)?$/.test(v) ? v : '/map'; }

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Robots-Tag': 'noindex, nofollow', ...headers });
  res.end(body);
}
function redirect(res, to, status = 302) { send(res, status, '', { Location: to, 'Cache-Control': 'no-store' }); }
function serveFile(res, file, headers = {}) {
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    const immutable = file.includes(`${path.sep}assets${path.sep}`);
    send(res, 200, buf, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', ...headers });
  });
}
function inside(base, rel) {
  const p = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  return p.startsWith(base + path.sep) ? p : null;
}
async function body(req, limit = 4096) {
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > limit) throw new Error('body too large'); }
  return new URLSearchParams(s);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function loginPage(next, error = '') {
  // Staff sign-in. Follows the device theme (light or dark) and shows the RG logo in the matching color.
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in · RG Maps</title><meta name="robots" content="noindex"><meta name="theme-color" content="#16181c" media="(prefers-color-scheme: dark)"><meta name="theme-color" content="#f4f5f7" media="(prefers-color-scheme: light)">
<link rel="icon" href="/brand/favicon-32.png" sizes="32x32" type="image/png"><link rel="icon" href="/favicon.ico" sizes="any"><link rel="apple-touch-icon" href="/brand/apple-touch-icon.png">
<style>
:root{color-scheme:light dark;--bg:#16181c;--card:#1e2126;--line:#343a44;--text:#eef1f5;--muted:#9aa2ae;--label:#b4bbc6;--field:#16181c;--blue:#2563eb;--focus:#9cc0ff;font-family:Inter,ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:var(--bg);color:var(--text)}
@media (prefers-color-scheme: light){:root{--bg:#f4f5f7;--card:#fff;--line:#d5d9e0;--text:#16181c;--muted:#5d636e;--label:#3d434d;--field:#fff;--focus:#1d4ed8}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(1200px 600px at 70% -10%,rgba(37,99,235,.16),transparent),var(--bg)}
main{width:min(380px,calc(100vw - 32px));box-sizing:border-box;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:28px;box-shadow:0 12px 32px rgba(0,0,0,.25)}
.brand{display:flex;align-items:center;gap:14px;margin-bottom:20px}.brand img{display:block;width:72px;height:auto;aspect-ratio:240/168}
.brand .light{display:none}@media (prefers-color-scheme: light){.brand .dark{display:none}.brand .light{display:block}}
h1{font-size:19px;margin:0}p{color:var(--muted);font-size:13px;margin:4px 0 0}
label{display:block;font-size:12px;color:var(--label);margin:16px 0 6px}input{width:100%;box-sizing:border-box;height:44px;border-radius:10px;border:1px solid var(--line);background:var(--field);color:var(--text);padding:0 12px;font:inherit}
input:focus{outline:2px solid var(--focus);outline-offset:1px}button{margin-top:20px;width:100%;height:44px;border:0;border-radius:10px;background:var(--blue);color:#fff;font:inherit;font-weight:700;cursor:pointer}button:hover{background:#1d4ed8}button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.err{margin-top:14px;padding:9px 12px;border-radius:9px;background:rgba(220,38,38,.1);border:1px solid rgba(220,38,38,.45);color:#b91c1c;font-size:13px}@media (prefers-color-scheme: dark){.err{color:#ffb4b4}}
@media (max-width:420px){main{padding:22px 18px}.brand img{width:60px}}
</style></head><body><main>
<div class="brand"><img class="dark" src="/brand/rg-logo-white.png" width="72" height="50" alt="RG Investment Group"><img class="light" src="/brand/rg-logo-black.png" width="72" height="50" alt="RG Investment Group"><div><h1>RG Maps</h1><p>Jackson, MS · staff sign-in</p></div></div>
<form method="post" action="/login"><input type="hidden" name="next" value="${esc(next)}">
<label for="email">Work email</label><input id="email" name="email" type="email" autocomplete="username" required autofocus>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
${error ? `<div class="err" role="alert">${esc(error)}</div>` : ''}<button type="submit">Sign in</button></form>
</main></body></html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://local');
    const p = url.pathname;
    const user = who(req);

    if (p === '/' || p === '/index.html' || p === '/map.html' || p === '/map/') return redirect(res, `/map${url.search}`);

    if (p === '/map' && req.method === 'GET') {
      if (!user) return redirect(res, `/login?next=${encodeURIComponent(p + url.search)}`);
      return serveFile(res, path.join(DIST, 'map.html'), { 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP, 'X-Frame-Options': 'DENY' });
    }

    if (p === '/login' && req.method === 'GET') {
      const next = safeNext(url.searchParams.get('next'));
      if (user) return redirect(res, next);
      return send(res, 200, loginPage(next), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'", 'X-Frame-Options': 'DENY' });
    }

    if (p === '/login' && req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, 'Bad origin');
      const form = await body(req);
      const email = String(form.get('email') ?? '').trim().toLowerCase();
      const next = safeNext(form.get('next'));
      const ip = clientIp(req);
      const page = (msg, code) => send(res, code, loginPage(next, msg), { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      if (limiter.blocked(`ip:${ip}`) || limiter.blocked(`u:${email}`)) return page('Too many attempts. Try again in 15 minutes.', 429);
      const hash = users.get(email);
      const ok = verifyPassword(String(form.get('password') ?? ''), hash ?? DUMMY_HASH) && !!hash;
      if (!ok) { limiter.fail(`ip:${ip}`); limiter.fail(`u:${email}`); return page('Email or password is incorrect.', 401); }
      limiter.clear(`u:${email}`);
      setSession(req, res, email, 'password');
      return redirect(res, next, 303);
    }

    if (p === '/logout' && req.method === 'POST') {
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      return redirect(res, '/login', 303);
    }

    if (p === '/api/session') {
      if (!user) return send(res, 401, '{"error":"sign-in required"}', { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return send(res, 200, JSON.stringify({ ...user, approver: isApprover(user.email), roles: roles(user.email) }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    }

    if (p.startsWith('/api/data/')) {
      if (!user) return send(res, 401, '{"error":"sign-in required"}', { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      const name = p.slice('/api/data/'.length);
      if (!LIVE_FILES.has(name)) return send(res, 404, 'Not found');
      // Deal records: financial actuals only for staff allowed to see them (server/fields.mjs).
      if (name === 'deals.json' && !roles(user.email).financials) return send(res, 200, JSON.stringify(liveDeals().map(redactDeal)), { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
      return serveFile(res, path.join(LIVE, name), { 'Cache-Control': 'private, no-store' });
    }

    if (p === '/api/geocode') {
      const json = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
      if (!user) return send(res, 401, '{"error":"sign-in required"}', json);
      if (geoLimiter.blocked(`geo:${user.email}`)) return send(res, 429, '{"error":"Too many lookups. Wait a minute."}', json);
      geoLimiter.fail(`geo:${user.email}`);
      try { return send(res, 200, JSON.stringify(await geocodeSubject(url.searchParams.get('q'))), json); }
      catch (e) { return send(res, 502, JSON.stringify({ error: 'Geocoder unavailable', unavailable: true }), json); }
    }

    if (p === '/api/geocode/suggest') {
      const json = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
      if (!user) return send(res, 401, '{"error":"sign-in required"}', json);
      if (suggestLimiter.blocked(`sg:${user.email}`)) return send(res, 429, '{"suggestions":[],"error":"Too many lookups. Wait a minute."}', json);
      suggestLimiter.fail(`sg:${user.email}`);
      try { return send(res, 200, JSON.stringify(await suggestAddresses(url.searchParams.get('q'))), json); }
      catch { return send(res, 200, '{"suggestions":[],"unavailable":true}', json); }
    }

    // Public Seller Proof Map address search (signed-out visitors). Counts only completed lookups; see proof-lookup.mjs.
    // Public Seller Proof Map settings: the optional standalone CTA and the daily search allowance.
    if (p === '/api/public/proof-config' && req.method === 'GET') {
      const u = String(process.env.RG_MAPS_PROOF_CTA_URL ?? '').trim();
      const ctaOk = /^https:\/\/[^\s"<>]+$/i.test(u) || /^\/(?!\/)[^\s"<>]*$/.test(u);
      const cta = ctaOk ? { url: u, label: String(process.env.RG_MAPS_PROOF_CTA_LABEL ?? 'Get my cash offer').trim().slice(0, 40) || 'Get my cash offer' } : null;
      // A registered placement (/proof/p/<id>) gets its own CTA and size; the standalone CTA is for /proof only.
      const pid = url.searchParams.get('placement');
      const placement = pid ? (validPlacementId(pid) ? publicPlacement(store.get('placements', pid)) : null) ?? { id: pid, active: false, unknown: true } : null;
      return send(res, 200, JSON.stringify({ cta, lookupsPerDay: proofGate.limit, placement }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    }
    // Placement activity beacons (load, property card open, CTA click, host-reported conversion). Counts only; no addresses.
    if (p === '/api/public/proof-event') {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' };
      if (req.method === 'OPTIONS') return send(res, 204, '', cors);
      if (req.method !== 'POST') return send(res, 405, '', cors);
      const ip = clientIp(req);
      if (proofEvents.blocked(`pe:${ip}`)) return send(res, 429, '', cors);
      proofEvents.fail(`pe:${ip}`);
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1024) return send(res, 413, '', cors); }
      let b = {}; try { b = JSON.parse(raw || '{}'); } catch { return send(res, 400, '', cors); }
      const kind = ['load', 'open', 'cta', 'conversion'].includes(b.kind) ? b.kind : null; // completed searches are counted by the lookup itself
      const ok = kind ? recordEvent(store, String(b.placement ?? ''), kind) : false;
      return send(res, ok ? 204 : 404, '', cors);
    }
    if (p === '/api/public/proof-lookup' && req.method === 'GET') {
      const vis = publicVisitor(req); const ip = clientIp(req);
      const head = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(vis.setCookie ? { 'Set-Cookie': vis.setCookie } : {}) };
      const out = (status, body) => send(res, status, JSON.stringify(body), head);
      if (url.searchParams.has('status')) return out(200, { ok: true, ...proofGate.status(vis.key) });
      const q = String(url.searchParams.get('q') ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
      if (q.length < 5 || !/\d/.test(q) || !/[a-z]/i.test(q)) return out(400, { ok: false, reason: 'not-an-address', message: 'Enter a street address with a house number, for example 123 Main St, Jackson.', ...proofGate.status(vis.key) });
      if (proofBurst.blocked(`pb:${ip}`)) return out(429, { ok: false, reason: 'busy', message: 'Too many searches at once. Wait a minute and try again.', ...proofGate.status(vis.key) });
      proofBurst.fail(`pb:${ip}`);
      const pre = proofGate.precheck(vis.key, ip, q);
      if (!pre.ok) return out(429, { ok: false, reason: 'limit', message: 'You have used today’s address searches. You can still browse the map.', ...proofGate.status(vis.key) });
      let found;
      try { const g = await geocodeSubject(q); found = g.candidates.find((c) => c.precision === 'address' && c.inMetro) ?? g.candidates.find((c) => c.precision === 'address') ?? null; }
      catch { return out(503, { ok: false, reason: 'unavailable', message: 'Address search is unavailable right now. You can still browse the map.', ...proofGate.status(vis.key) }); }
      if (!found) return out(200, { ok: false, reason: 'not-found', message: 'We could not find that address. Check the street and city and try again. This search did not count.', ...proofGate.status(vis.key) });
      const rec = proofGate.record(vis.key, ip, q, resultKey(found));
      if (!rec.ok) return out(429, { ok: false, reason: 'limit', message: 'You have used today’s address searches. You can still browse the map.', ...proofGate.status(vis.key) });
      if (!rec.repeat && url.searchParams.get('placement')) recordEvent(store, url.searchParams.get('placement'), 'search');
      return out(200, { ok: true, repeat: rec.repeat, found: { label: found.label, lon: found.lon, lat: found.lat }, limit: rec.limit, used: rec.used, remaining: rec.remaining });
    }

    if (await work(req, res, url, user)) return;
    if (await api(req, res, url, user)) return;

    // Public Seller Proof Map (signed-out, frameable): approved RG closings from /api/public/proof-feed only.
    if (p === '/proof/embed.js' && req.method === 'GET') return send(res, 200, EMBED_JS, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' });
    if ((p === '/proof' || /^\/proof\/p\/PLC-[A-Z0-9]{6,12}$/.test(p)) && req.method === 'GET') {
      const vis = publicVisitor(req);
      // The build uses relative asset paths ("./assets/…"); a placement URL is one folder deeper, so make them root-relative.
      let html; try { html = (await fs.promises.readFile(path.join(DIST, 'proof.html'), 'utf8')).replace(/(src|href)="\.\//g, '$1="/'); } catch { return send(res, 404, 'Not found'); }
      return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache', ...(vis.setCookie ? { 'Set-Cookie': vis.setCookie } : {}), 'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tiles.openfreemap.org https://static.wixstatic.com; connect-src 'self' https://tiles.openfreemap.org; worker-src blob:; child-src blob:; frame-ancestors 'self' ${EMBED_ANCESTORS}; base-uri 'none'` });
    }

    if (p === '/healthz') return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });

    // Public static files: built assets, map geometry + demo sample data, and the seller embed (next release).
    if (req.method === 'GET' || req.method === 'HEAD') {
      const file = inside(DIST, decodeURIComponent(p));
      if (file && fs.existsSync(file) && fs.statSync(file).isFile()) return serveFile(res, file);
    }
    send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 400, 'Bad request', { 'Content-Type': 'text/plain' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`RG Maps on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/map  (users: ${users.size}, approvers: ${APPROVERS.size}${TRUSTED ? `, SSO header: ${TRUSTED}` : ''})`);
  const state = (s, what) => `${what}: ${s.configured ? `${s.provider}${s.fixture ? ' (FIXTURE)' : ''}` : 'not configured'}`;
  console.log(`  store: ${DATA_DIR} (${store.durable ? 'durable' : 'NOT durable: saved reports and reviews are lost when this disk is wiped'}) · ${state(emailStatus(), 'email')} · ${state(crmStatus(), 'CRM')} · ${state(sheetStatus(), 'offer sheet')} · hooks: ${process.env.RG_MAPS_HOOK_SECRET ? 'on' : 'off'}`);
});
