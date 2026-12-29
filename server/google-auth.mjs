// Unattended Google sign-in for the backup (Sheets activity log and recovery exports). Node built-ins only.
//
// Modes, in the order they are picked:
//   1. workload-identity (keyless, preferred). On Render (Pro workspace or higher) setting GCP_WORKLOAD_IDENTITY_PROVIDER
//      makes Render write an external-account credential file for the service's short-lived OIDC token and point
//      GOOGLE_APPLICATION_CREDENTIALS at it. That token is exchanged at Google STS, then used to impersonate the
//      service account in GCP_SERVICE_ACCOUNT_EMAIL (or the impersonation URL in the file). No key ever exists, so
//      iam.disableServiceAccountKeyCreation stays on. Sheets and Drive files are shared with that service account.
//   2. oauth (offline access). GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and GOOGLE_OAUTH_REFRESH_TOKEN for an
//      RG-managed Google account, from scripts/google-authorize.mjs. Works on any host, any plan.
//   3. service-account-key (legacy). GOOGLE_SERVICE_ACCOUNT_JSON. Blocked at RG by iam.disableServiceAccountKeyCreation;
//      kept only so an existing setup keeps working.
//
// Credentials stay in this module: errors name the mode and HTTP status, never a token, secret or key.
// Endpoints are Google's; tests may point them at 127.0.0.1/localhost only (RG_MAPS_GOOGLE_OAUTH_TOKEN_URL, and the
// token_url / impersonation URL inside a test credential file).
import fs from 'node:fs';
import crypto from 'node:crypto';

const e0 = (env, k) => String(env[k] ?? '').trim();
const local = (u) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u);
const googleish = (u) => /^https:\/\/([a-z0-9-]+\.)*googleapis\.com\//i.test(u);
const allowed = (u, fallback) => (u && (googleish(u) || local(u)) ? u : fallback);
const CLOUD = 'https://www.googleapis.com/auth/cloud-platform';

function readCredFile(env) {
  const p = e0(env, 'GOOGLE_APPLICATION_CREDENTIALS'); if (!p) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { unreadable: true }; }
}
/** Which sign-in is configured (no network). `scopes` tells the caller what each mode will ask for. */
export function googleAuthMode(env = process.env) {
  const cred = readCredFile(env);
  if (cred?.type === 'external_account' || (e0(env, 'GCP_WORKLOAD_IDENTITY_PROVIDER') && cred)) return { mode: 'workload-identity', keyless: true, account: e0(env, 'GCP_SERVICE_ACCOUNT_EMAIL') || saFromUrl(cred?.service_account_impersonation_url) || null };
  if (e0(env, 'GOOGLE_OAUTH_CLIENT_ID') && e0(env, 'GOOGLE_OAUTH_CLIENT_SECRET') && e0(env, 'GOOGLE_OAUTH_REFRESH_TOKEN')) return { mode: 'oauth', keyless: true, account: e0(env, 'GOOGLE_OAUTH_ACCOUNT') || null };
  if (e0(env, 'GOOGLE_SERVICE_ACCOUNT_JSON') || cred?.type === 'service_account') return { mode: 'service-account-key', keyless: false, account: null };
  if (e0(env, 'GCP_WORKLOAD_IDENTITY_PROVIDER')) return { mode: null, problem: 'GCP_WORKLOAD_IDENTITY_PROVIDER is set but no credential file was found (GOOGLE_APPLICATION_CREDENTIALS). On Render this needs a Pro workspace and a redeploy.' };
  return { mode: null };
}
const saFromUrl = (u) => (u ? decodeURIComponent((/serviceAccounts\/([^/:]+)/.exec(u) ?? [])[1] ?? '') || null : null);
export const AUTH_NEEDS = 'Google sign-in: GCP_WORKLOAD_IDENTITY_PROVIDER + GCP_SERVICE_ACCOUNT_EMAIL (keyless, Render Pro), or GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET + GOOGLE_OAUTH_REFRESH_TOKEN';

async function post(url, body, headers = {}, what) {
  let r; try { r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(20000) }); } catch (er) { throw new Error(`${what}: could not reach Google (${er.cause?.code ?? er.message})`); }
  let j = {}; try { j = await r.json(); } catch { /* */ }
  if (!r.ok) throw new Error(`${what} was refused (${r.status}${j.error ? `: ${typeof j.error === 'string' ? j.error : j.error.status ?? j.error.message ?? ''}` : ''})`.slice(0, 200));
  return j;
}

/** Returns { mode, token(): Promise<string> } for the given scopes. Tokens are cached until a minute before expiry. */
export function googleAuth(env = process.env, scopes = ['https://www.googleapis.com/auth/spreadsheets']) {
  const m = googleAuthMode(env); let cache = null;
  const remember = (value, seconds) => { cache = { value, exp: Date.now() + Math.max(60, Number(seconds) || 3600) * 1000 }; return value; };
  async function fetchToken() {
    if (m.mode === 'workload-identity') {
      const cred = readCredFile(env);
      if (!cred || cred.unreadable) throw new Error('Workload identity: the credential file in GOOGLE_APPLICATION_CREDENTIALS could not be read');
      const src = cred.credential_source ?? {};
      if (!src.file) throw new Error('Workload identity: only file-based credential sources are supported (Render writes one)');
      let subject = fs.readFileSync(src.file, 'utf8').trim();
      if (src.format?.type === 'json') subject = JSON.parse(subject)[src.format.subject_token_field_name];
      const sts = await post(allowed(cred.token_url, 'https://sts.googleapis.com/v1/token'), new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', audience: cred.audience, scope: CLOUD,
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', subject_token: subject, subject_token_type: cred.subject_token_type ?? 'urn:ietf:params:oauth:token-type:jwt',
      }), { 'Content-Type': 'application/x-www-form-urlencoded' }, 'Workload identity token exchange (STS)');
      const sa = e0(env, 'GCP_SERVICE_ACCOUNT_EMAIL');
      const imp = allowed(cred.service_account_impersonation_url, sa ? `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(sa)}:generateAccessToken` : null);
      // Sheets and Drive share files with an email address, so the federated identity acts as the service account.
      if (!imp) throw new Error('Workload identity: set GCP_SERVICE_ACCOUNT_EMAIL (the service account the sheets are shared with)');
      const j = await post(imp, JSON.stringify({ scope: scopes, lifetime: '3600s' }), { Authorization: `Bearer ${sts.access_token}`, 'Content-Type': 'application/json' }, 'Service account impersonation');
      return remember(j.accessToken, (Date.parse(j.expireTime) - Date.now()) / 1000);
    }
    if (m.mode === 'oauth') {
      const j = await post(allowed(local(e0(env, 'RG_MAPS_GOOGLE_OAUTH_TOKEN_URL')) ? e0(env, 'RG_MAPS_GOOGLE_OAUTH_TOKEN_URL') : '', 'https://oauth2.googleapis.com/token'), new URLSearchParams({
        grant_type: 'refresh_token', client_id: e0(env, 'GOOGLE_OAUTH_CLIENT_ID'), client_secret: e0(env, 'GOOGLE_OAUTH_CLIENT_SECRET'), refresh_token: e0(env, 'GOOGLE_OAUTH_REFRESH_TOKEN'),
      }), { 'Content-Type': 'application/x-www-form-urlencoded' }, 'Google OAuth refresh');
      return remember(j.access_token, j.expires_in);
    }
    if (m.mode === 'service-account-key') {
      let sa; try { const raw = e0(env, 'GOOGLE_SERVICE_ACCOUNT_JSON'); sa = raw ? JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) : readCredFile(env); } catch { throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not a readable service account key'); }
      const aud = allowed(sa.token_uri, 'https://oauth2.googleapis.com/token');
      const now = Math.floor(Date.now() / 1000); const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: scopes.join(' '), aud, iat: now, exp: now + 3600 })}`;
      let jwt; try { jwt = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url')}`; } catch { throw new Error('The service account private key could not sign a request'); }
      const j = await post(aud, new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }), { 'Content-Type': 'application/x-www-form-urlencoded' }, 'Google sign-in for the service account');
      return remember(j.access_token, j.expires_in);
    }
    throw new Error(`Google sign-in is not configured. Needs ${AUTH_NEEDS}.`);
  }
  return { mode: m.mode, async token() { return cache && cache.exp > Date.now() + 60e3 ? cache.value : fetchToken(); }, forget() { cache = null; } };
}
