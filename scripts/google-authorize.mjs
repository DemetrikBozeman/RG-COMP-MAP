// One-time, run by the RG-managed Google account on a computer with a browser: authorizes RG Maps for offline access
// (OAuth refresh token) when keyless workload identity is not available. Node built-ins only.
//
//   GOOGLE_OAUTH_CLIENT_ID=… GOOGLE_OAUTH_CLIENT_SECRET=… node scripts/google-authorize.mjs --out <file outside the repo> [--create-folder]
//
// Needs an OAuth client of type "Desktop app" in RG's Google Cloud project, consent screen user type "Internal".
// Scopes: Google Sheets (the backup workbooks) and drive.file (only files and folders RG Maps creates: the export folder).
// The refresh token is written to --out (mode 600) and never printed. Copy it into the host's GOOGLE_OAUTH_REFRESH_TOKEN,
// then delete the file. --create-folder also creates the private "RG Maps recovery exports" folder and prints its id.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2); const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const id = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim(), secret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
const out = opt('--out') ? path.resolve(opt('--out')) : null;
if (!id || !secret) { console.error('Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET (Desktop app client) first.'); process.exit(2); }
if (!out) { console.error('Give --out <file> outside the repository for the refresh token.'); process.exit(2); }
if (!path.relative(repo, out).startsWith('..')) { console.error('Refusing to write the token inside the repository. Choose a path outside it.'); process.exit(2); }
const local = (u) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u ?? '');
const AUTH = local(process.env.RG_MAPS_GOOGLE_AUTH_URL) ? process.env.RG_MAPS_GOOGLE_AUTH_URL : 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = local(process.env.RG_MAPS_GOOGLE_OAUTH_TOKEN_URL) ? process.env.RG_MAPS_GOOGLE_OAUTH_TOKEN_URL : 'https://oauth2.googleapis.com/token';
const DRIVE = local(process.env.RG_MAPS_EXPORT_DRIVE_API) ? process.env.RG_MAPS_EXPORT_DRIVE_API.replace(/\/+$/, '') : 'https://www.googleapis.com';
const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive.file'];

const verifier = crypto.randomBytes(32).toString('base64url'), state = crypto.randomBytes(16).toString('hex');
const server = http.createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const redirect = `http://127.0.0.1:${server.address().port}/callback`;
const url = `${AUTH}?${new URLSearchParams({ client_id: id, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state,
  code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...(opt('--hd') ? { hd: opt('--hd') } : {}) })}`;
console.log(`Sign in as the RG-managed account and approve access. Open this URL:\n${url}\n`);
const code = await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('Timed out after 5 minutes waiting for approval')), 300000); t.unref();
  server.on('request', (req, res) => {
    const u = new URL(req.url, redirect); if (u.pathname !== '/callback') { res.writeHead(404); return res.end(); }
    const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(ok ? 'RG Maps is authorized. You can close this tab.' : `Not authorized: ${u.searchParams.get('error') ?? 'state mismatch'}`);
    clearTimeout(t); ok ? resolve(u.searchParams.get('code')) : reject(new Error(`Not authorized: ${u.searchParams.get('error') ?? 'state mismatch'}`));
  });
}).finally(() => server.close());
const r = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: id, client_secret: secret, redirect_uri: redirect, code_verifier: verifier }) });
const j = await r.json().catch(() => ({}));
if (!r.ok || !j.refresh_token) { console.error(`Google did not return a refresh token (${r.status}${j.error ? `: ${j.error}` : ''}). Remove RG Maps from the account's third-party access and run this again.`); process.exit(1); }
let email = null; try { email = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString('utf8')).email ?? null; } catch { /* no id token */ }
fs.writeFileSync(out, `${j.refresh_token}\n`, { mode: 0o600 });
console.log(`Authorized${email ? ` as ${email}` : ''}. Refresh token written to ${out} (not shown here).`);
console.log('Set on the host: GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN (the file’s contents)' + (email ? `, GOOGLE_OAUTH_ACCOUNT=${email}` : '') + '. Then delete the file.');
if (args.includes('--create-folder')) {
  const f = await fetch(`${DRIVE}/drive/v3/files?fields=id,name&supportsAllDrives=true`, { method: 'POST', headers: { Authorization: `Bearer ${j.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'RG Maps recovery exports', mimeType: 'application/vnd.google-apps.folder' }) });
  const fj = await f.json().catch(() => ({}));
  if (!f.ok) { console.error(`Could not create the export folder (${f.status}). Create it later by running this script again with --create-folder.`); process.exit(1); }
  console.log(`Created the private Drive folder “${fj.name}”. Set RG_MAPS_EXPORT_DRIVE_FOLDER_ID=${fj.id}`);
}
