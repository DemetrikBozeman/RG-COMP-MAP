// External connections, each with an explicit "not configured" state so the UI can say what is
// missing instead of failing silently. Node built-ins only (global fetch, crypto).
//
//   Email (report sends)   RG_MAPS_EMAIL_PROVIDER=resend + RESEND_API_KEY + RG_MAPS_EMAIL_FROM
//                          RG_MAPS_EMAIL_PROVIDER=outbox  → FIXTURE: writes the message to <data>/outbox, sends nothing
//   CRM contacts           GHL_API_TOKEN + GHL_LOCATION_ID (HighLevel / LeadConnector private integration)
//                          RG_MAPS_CRM_PROVIDER=fixture → FIXTURE: data/fixtures/crm-contacts.json
//   Offer-tracking sheet   GOOGLE_SERVICE_ACCOUNT_JSON (JSON or base64) + RG_MAPS_OFFER_SHEET_ID [+ RG_MAPS_OFFER_SHEET_TAB]
//                          RG_MAPS_SHEET_PROVIDER=outbox → FIXTURE: writes rows to <data>/sheet-outbox.jsonl
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const env = (k) => (process.env[k] ?? '').trim();

// ---------------------------------------------------------------- email
export function emailStatus() {
  const p = env('RG_MAPS_EMAIL_PROVIDER').toLowerCase();
  if (p === 'outbox') return { configured: true, provider: 'outbox', fixture: true, from: env('RG_MAPS_EMAIL_FROM') || 'reports@example.test', note: 'Fixture outbox: messages are written to the server, not delivered.' };
  if (p === 'resend' && env('RESEND_API_KEY') && env('RG_MAPS_EMAIL_FROM')) return { configured: true, provider: 'resend', fixture: false, from: env('RG_MAPS_EMAIL_FROM') };
  return { configured: false, provider: p || null, fixture: false, needs: 'RG_MAPS_EMAIL_PROVIDER=resend, RESEND_API_KEY and RG_MAPS_EMAIL_FROM (a sender on a domain verified in Resend)' };
}
/** Returns { status, providerId, detail }. status: accepted | written-to-outbox | failed | not-configured. */
export async function sendEmail(dataDir, { to, subject, html, text, attachments = [] }) {
  const s = emailStatus();
  if (!s.configured) return { status: 'not-configured', providerId: null, detail: `Email is not configured. Needs ${s.needs}.` };
  if (s.provider === 'outbox') {
    const dir = path.join(dataDir, 'outbox'); fs.mkdirSync(dir, { recursive: true });
    const id = `outbox-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ from: s.from, to, subject, html, text, attachments: attachments.map((a) => ({ filename: a.filename, bytes: a.content.length })) }, null, 1), { mode: 0o600 });
    return { status: 'written-to-outbox', providerId: id, detail: 'Fixture outbox: written on the server, not delivered to anyone.' };
  }
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: s.from, to: [to], subject, html, text, attachments: attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString('base64') })) }),
      signal: AbortSignal.timeout(20000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { status: 'failed', providerId: null, detail: `Resend refused the message (${r.status}): ${j.message ?? j.name ?? 'no detail'}` };
    return { status: 'accepted', providerId: j.id ?? null, detail: 'Accepted by Resend. Delivery is confirmed only by a later status check.' };
  } catch (e) { return { status: 'failed', providerId: null, detail: `Could not reach Resend: ${e.message}` }; }
}
/** Latest provider event for a sent message (Resend: last_event, e.g. delivered, bounced). */
export async function emailDeliveryStatus(providerId) {
  const s = emailStatus();
  if (!s.configured || s.provider !== 'resend' || !providerId) return null;
  try {
    const r = await fetch(`https://api.resend.com/emails/${encodeURIComponent(providerId)}`, { headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}` }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return { event: null, detail: `Resend status lookup failed (${r.status})` };
    const j = await r.json(); return { event: j.last_event ?? null, detail: j.last_event ? `Resend reports: ${j.last_event}` : 'Resend has no event yet' };
  } catch (e) { return { event: null, detail: `Could not reach Resend: ${e.message}` }; }
}

// ---------------------------------------------------------------- CRM contacts
export function crmStatus() {
  if (env('RG_MAPS_CRM_PROVIDER').toLowerCase() === 'fixture') return { configured: true, provider: 'fixture', fixture: true, note: 'Fixture contacts for testing only.' };
  if (env('GHL_API_TOKEN') && env('GHL_LOCATION_ID')) return { configured: true, provider: 'ghl', fixture: false };
  return { configured: false, provider: null, needs: 'GHL_API_TOKEN (a HighLevel private integration token with contacts.readonly) and GHL_LOCATION_ID' };
}
export async function searchContacts(q) {
  const s = crmStatus();
  if (!s.configured) return { ...s, contacts: [] };
  const query = String(q ?? '').trim().slice(0, 80);
  if (s.provider === 'fixture') {
    const all = JSON.parse(fs.readFileSync(path.join(root, 'data/fixtures/crm-contacts.json'), 'utf8'));
    const t = query.toLowerCase();
    return { ...s, contacts: all.filter((c) => !t || `${c.name} ${c.email}`.toLowerCase().includes(t)).slice(0, 10) };
  }
  try {
    const r = await fetch(`https://services.leadconnectorhq.com/contacts/?locationId=${encodeURIComponent(env('GHL_LOCATION_ID'))}&query=${encodeURIComponent(query)}&limit=10`, {
      headers: { Authorization: `Bearer ${env('GHL_API_TOKEN')}`, Version: '2021-07-28', Accept: 'application/json' }, signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return { ...s, error: `HighLevel refused the lookup (${r.status})`, contacts: [] };
    const j = await r.json();
    return { ...s, contacts: (j.contacts ?? []).filter((c) => c.email).map((c) => ({ id: c.id, name: [c.firstName, c.lastName].filter(Boolean).join(' ') || c.contactName || c.email, email: c.email })) };
  } catch (e) { return { ...s, error: `Could not reach HighLevel: ${e.message}`, contacts: [] }; }
}

// ---------------------------------------------------------------- offer-tracking sheet
export function sheetStatus() {
  if (env('RG_MAPS_SHEET_PROVIDER').toLowerCase() === 'outbox') return { configured: true, provider: 'outbox', fixture: true };
  if (env('GOOGLE_SERVICE_ACCOUNT_JSON') && env('RG_MAPS_OFFER_SHEET_ID')) return { configured: true, provider: 'google', fixture: false };
  return { configured: false, provider: null, needs: 'GOOGLE_SERVICE_ACCOUNT_JSON (a service account shared as Editor on the sheet) and RG_MAPS_OFFER_SHEET_ID' };
}
let token = null;
async function googleToken() {
  if (token && token.exp > Date.now() + 60e3) return token.value;
  const raw = env('GOOGLE_SERVICE_ACCOUNT_JSON');
  const sa = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const jwt = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url')}`;
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  if (!r.ok) throw new Error(`Google token refused (${r.status})`);
  const j = await r.json(); token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 }; return token.value;
}
export const SHEET_COLUMNS = ['ID', 'Kind', 'Source', 'Status', 'Amount', 'Low', 'High', 'Address', 'ZIP', 'Funnel / page', 'Lead / CRM ref', 'Created', 'Updated', 'By'];
/** Upsert one row keyed by its stable ID in column A. Returns { status: synced | written-to-outbox | not-configured | failed, detail }. */
export async function syncSheetRow(dataDir, row) {
  const s = sheetStatus();
  if (!s.configured) return { status: 'not-configured', detail: `Offer-tracking sheet not configured. Needs ${s.needs}.` };
  if (s.provider === 'outbox') {
    fs.appendFileSync(path.join(dataDir, 'sheet-outbox.jsonl'), JSON.stringify({ at: new Date().toISOString(), row }) + '\n');
    return { status: 'written-to-outbox', detail: 'Fixture outbox: row written on the server, not to Google Sheets.' };
  }
  try {
    const tab = env('RG_MAPS_OFFER_SHEET_TAB') || 'RG Maps';
    const base = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(env('RG_MAPS_OFFER_SHEET_ID'))}/values`;
    const auth = { Authorization: `Bearer ${await googleToken()}`, 'Content-Type': 'application/json' };
    const ids = await fetch(`${base}/${encodeURIComponent(`${tab}!A:A`)}`, { headers: auth }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`read failed (${r.status})`))));
    const values = [SHEET_COLUMNS.map((c) => row[c] ?? '')];
    const at = (ids.values ?? []).findIndex((v) => v[0] === row.ID);
    const r = at >= 0
      ? await fetch(`${base}/${encodeURIComponent(`${tab}!A${at + 1}`)}?valueInputOption=RAW`, { method: 'PUT', headers: auth, body: JSON.stringify({ values }) })
      : await fetch(`${base}/${encodeURIComponent(`${tab}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', headers: auth, body: JSON.stringify({ values }) });
    if (!r.ok) return { status: 'failed', detail: `Google Sheets refused the write (${r.status})` };
    return { status: 'synced', detail: at >= 0 ? `Updated row ${at + 1}` : 'Appended a row' };
  } catch (e) { return { status: 'failed', detail: e.message }; }
}
