// External connections, each with an explicit "not configured" state so the UI can say what is
// missing instead of failing silently. Node built-ins only (global fetch, crypto).
//
//   Email (report sends)   RG_MAPS_EMAIL_PROVIDER=resend + RESEND_API_KEY + RG_MAPS_EMAIL_FROM
//                          RG_MAPS_EMAIL_PROVIDER=outbox  → FIXTURE: writes the message to <data>/outbox, sends nothing
//   CRM contacts           GHL_API_TOKEN + GHL_LOCATION_ID (HighLevel / LeadConnector private integration)
//                          RG_MAPS_CRM_PROVIDER=fixture → FIXTURE: data/fixtures/crm-contacts.json
//   Offer-tracking sheet   GOOGLE_SERVICE_ACCOUNT_JSON (JSON or base64) + RG_MAPS_OFFER_SHEET_ID [+ RG_MAPS_OFFER_SHEET_TAB]
//                          RG_MAPS_SHEET_PROVIDER=outbox → FIXTURE: writes rows to <data>/sheet-outbox.jsonl
//   Offer estimator        RG_MAPS_ESTIMATOR_URL [+ RG_MAPS_ESTIMATOR_TOKEN]: POST { inputs } → { low, high, basis?, version? }
//   CRM property profile   RG_MAPS_CRM_PROVIDER=fixture → FIXTURE: writes the saved facts to <data>/crm-outbox.jsonl
//                          HighLevel: not written until RG maps its property fields (status stays "pending")
//   CRM cash buyers        RG_MAPS_CRM_PROVIDER=fixture → FIXTURE: data/fixtures/crm-buyers.json
//                          HighLevel: unavailable until RG maps its buyer-criteria fields
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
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

// ---------------------------------------------------------------- offer estimator
export function estimatorStatus() {
  const u = env('RG_MAPS_ESTIMATOR_URL');
  if (!u) return { configured: false, provider: null, needs: 'RG_MAPS_ESTIMATOR_URL (the offer estimator endpoint)' };
  return { configured: true, provider: 'http', fixture: false };
}
/** Ask the connected estimator for an offer estimate. Throws with a plain message when it cannot. */
export async function runEstimator(inputs) {
  const s = estimatorStatus(); if (!s.configured) throw Object.assign(new Error('Estimator not connected'), { status: 503 });
  let r;
  try {
    r = await fetch(env('RG_MAPS_ESTIMATOR_URL'), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(env('RG_MAPS_ESTIMATOR_TOKEN') ? { Authorization: `Bearer ${env('RG_MAPS_ESTIMATOR_TOKEN')}` } : {}) }, body: JSON.stringify({ inputs }), signal: AbortSignal.timeout(20000) });
  } catch (e) { throw Object.assign(new Error(`Could not reach the estimator: ${e.message}`), { status: 502 }); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw Object.assign(new Error(`The estimator refused the request (${r.status})`), { status: 502 });
  const n = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const low = n(j.low ?? j.result?.low), high = n(j.high ?? j.result?.high);
  if (low == null && high == null) throw Object.assign(new Error('The estimator returned no estimate'), { status: 502 });
  return { low, high, basis: j.basis ? String(j.basis).slice(0, 300) : null, version: j.version ? String(j.version).slice(0, 40) : null };
}

// ---------------------------------------------------------------- CRM: property profile and cash buyers
/** Send a property's saved facts and condition to the CRM's property profile. Returns a sync status; never throws. */
export async function crmSyncProperty(dataDir, prop) {
  const s = crmStatus();
  if (!s.configured) return { status: 'not-connected', detail: 'CRM not connected. The facts are saved in RG Maps and will sync once the CRM is connected.' };
  const facts = { propertyId: prop.id, address: prop.address, crmPropertyId: prop.crm?.crmPropertyId ?? null, details: prop.details ?? {}, condition: prop.condition ?? null };
  if (s.provider === 'fixture') {
    fs.appendFileSync(path.join(dataDir, 'crm-outbox.jsonl'), JSON.stringify({ at: new Date().toISOString(), facts }) + '\n');
    return { status: 'written-to-outbox', detail: 'Fixture CRM: facts written to the server outbox, not to HighLevel.' };
  }
  return { status: 'pending', detail: 'Connected to HighLevel, but RG has not mapped its property fields yet, so the CRM record is not updated.' };
}
/** Cash buyers with their buy criteria, when the CRM provides them. */
export function buyersStatus() {
  const s = crmStatus();
  if (s.provider === 'fixture') return { available: true, provider: 'fixture', fixture: true };
  if (s.configured) return { available: false, provider: s.provider, reason: 'Connected to HighLevel, but RG has not mapped the buyer-criteria fields (target areas, property types, budget, rehab), so buyer matching is unavailable.' };
  return { available: false, provider: null, reason: `CRM not connected (needs ${s.needs}).` };
}
export function loadBuyers() {
  const b = buyersStatus(); if (!b.available) return [];
  return JSON.parse(fs.readFileSync(path.join(root, 'data/fixtures/crm-buyers.json'), 'utf8'));
}

// ---------------------------------------------------------------- CRM: JV partners, deals, deal classification
//   JV partner contacts    search: same CRM connection as contacts (any contact, with its tags)
//                          create: fixture → <data>/crm-contacts-created.json; HighLevel → POST /contacts/ with the JV tag
//                          (needs a token with contacts.write). RG_MAPS_CRM_JV_TAG names the tag (default "JV Partner").
//   CRM deals              RG_MAPS_CRM_PROVIDER=fixture → FIXTURE: data/fixtures/crm-deals.json
//                          HighLevel: unavailable until RG maps its opportunity fields (address, dates, amounts, JV)
//   Deal classification    fixture → <data>/crm-outbox.jsonl; HighLevel → "pending" until the opportunity field is mapped
export const jvTag = () => env('RG_MAPS_CRM_JV_TAG') || 'JV Partner';
const createdFile = (dataDir) => path.join(dataDir, 'crm-contacts-created.json');
const readCreated = (dataDir) => { try { return JSON.parse(fs.readFileSync(createdFile(dataDir), 'utf8')); } catch { return []; } };
const normPhone = (p) => String(p ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const contactView = (c) => ({ id: c.id, name: c.name, email: c.email ?? null, phone: c.phone ?? null, tags: c.tags ?? [] });
/** Contacts for the JV partner picker: name, email, phone and tags (the JV tag first). */
export async function searchPartners(dataDir, q) {
  const s = crmStatus();
  if (!s.configured) return { ...s, contacts: [] };
  const query = String(q ?? '').trim().slice(0, 80); const t = query.toLowerCase(); const tp = normPhone(query);
  if (s.provider === 'fixture') {
    const all = [...JSON.parse(fs.readFileSync(path.join(root, 'data/fixtures/crm-contacts.json'), 'utf8')), ...readCreated(dataDir)];
    const hit = all.filter((c) => !t || `${c.name} ${c.email ?? ''}`.toLowerCase().includes(t) || (tp.length >= 4 && normPhone(c.phone).includes(tp)));
    const tag = jvTag();
    return { ...s, tag, contacts: hit.sort((a, b) => Number((b.tags ?? []).includes(tag)) - Number((a.tags ?? []).includes(tag))).slice(0, 10).map(contactView) };
  }
  try {
    const r = await fetch(`https://services.leadconnectorhq.com/contacts/?locationId=${encodeURIComponent(env('GHL_LOCATION_ID'))}&query=${encodeURIComponent(query)}&limit=10`, {
      headers: { Authorization: `Bearer ${env('GHL_API_TOKEN')}`, Version: '2021-07-28', Accept: 'application/json' }, signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return { ...s, tag: jvTag(), error: `HighLevel refused the lookup (${r.status})`, contacts: [] };
    const j = await r.json();
    return { ...s, tag: jvTag(), contacts: (j.contacts ?? []).map((c) => contactView({ id: c.id, name: [c.firstName, c.lastName].filter(Boolean).join(' ') || c.contactName || c.email || c.phone, email: c.email, phone: c.phone, tags: c.tags })) };
  } catch (e) { return { ...s, tag: jvTag(), error: `Could not reach HighLevel: ${e.message}`, contacts: [] }; }
}
/**
 * Create (or reuse) a JV partner contact with the JV tag. Idempotent: the same requestId, or an existing contact with the
 * same email or phone, returns that contact instead of creating another. Returns { status, contact, detail }.
 */
export async function createPartner(dataDir, input, requestId) {
  const s = crmStatus();
  const name = String(input?.name ?? '').trim().slice(0, 120); const email = String(input?.email ?? '').trim().toLowerCase().slice(0, 160) || null; const phone = String(input?.phone ?? '').trim().slice(0, 40) || null;
  if (!s.configured) return { status: 'not-connected', contact: null, detail: `CRM not connected (needs ${s.needs}), so the partner cannot be created there.` };
  const tag = jvTag();
  if (s.provider === 'fixture') {
    const created = readCreated(dataDir);
    const all = [...JSON.parse(fs.readFileSync(path.join(root, 'data/fixtures/crm-contacts.json'), 'utf8')), ...created];
    const same = all.find((c) => (requestId && c.requestId === requestId) || (email && c.email?.toLowerCase() === email) || (phone && normPhone(c.phone) && normPhone(c.phone) === normPhone(phone)));
    if (same) return { status: 'existing', contact: contactView(same), detail: 'Matched an existing CRM contact, so no duplicate was created.' };
    const c = { id: `fixture-jv-${crypto.randomBytes(4).toString('hex')}`, name, email, phone, tags: [tag], requestId: requestId ?? null, createdAt: new Date().toISOString(), fixture: true };
    fs.writeFileSync(createdFile(dataDir), JSON.stringify([...created, c], null, 1), { mode: 0o600 });
    return { status: 'created', contact: contactView(c), detail: `Fixture CRM: contact created with the “${tag}” tag (not in HighLevel).` };
  }
  try {
    const [firstName, ...rest] = name.split(/\s+/);
    const r = await fetch('https://services.leadconnectorhq.com/contacts/upsert', {
      method: 'POST', headers: { Authorization: `Bearer ${env('GHL_API_TOKEN')}`, Version: '2021-07-28', 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ locationId: env('GHL_LOCATION_ID'), firstName, lastName: rest.join(' ') || undefined, email: email ?? undefined, phone: phone ?? undefined, tags: [tag], source: 'RG Maps closing form' }), signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { status: 'failed', contact: null, detail: `HighLevel refused the new contact (${r.status}): ${j.message ?? 'no detail'}` };
    const c = j.contact ?? {};
    return { status: j.new === false ? 'existing' : 'created', contact: contactView({ id: c.id, name, email, phone, tags: c.tags ?? [tag] }), detail: j.new === false ? 'HighLevel matched an existing contact (upsert), so no duplicate was created.' : `Created in HighLevel with the “${tag}” tag.` };
  } catch (e) { return { status: 'failed', contact: null, detail: `Could not reach HighLevel: ${e.message}` }; }
}

export function crmDealsStatus() {
  const s = crmStatus();
  if (s.provider === 'fixture') return { available: true, provider: 'fixture', fixture: true, note: 'Fixture CRM deals for testing only.' };
  if (s.configured) return { available: false, provider: s.provider, reason: 'Connected to HighLevel, but RG has not mapped its opportunity fields (address, dates, amounts, JV classification), so CRM deals cannot be read yet.' };
  return { available: false, provider: null, reason: `CRM not connected (needs ${s.needs}).` };
}
const crmDeals = () => (crmDealsStatus().available ? JSON.parse(fs.readFileSync(path.join(root, 'data/fixtures/crm-deals.json'), 'utf8')) : []);
export function searchCrmDeals(q) {
  const st = crmDealsStatus(); if (!st.available) return { ...st, deals: [] };
  const t = String(q ?? '').trim().toLowerCase();
  return { ...st, deals: crmDeals().filter((d) => !t || `${d.address} ${d.city ?? ''} ${d.id}`.toLowerCase().includes(t)).slice(0, 8) };
}
export const getCrmDeal = (id) => crmDeals().find((d) => d.id === id) ?? null;
/** Send a closing's JV classification (and partner link) to the CRM deal. Never throws. */
export function crmSyncDeal(dataDir, deal) {
  const s = crmStatus();
  if (!s.configured) return { status: 'not-connected', detail: 'CRM not connected. The classification is saved in RG Maps and will sync once the CRM is connected.' };
  const facts = { transactionId: deal.id, crmOpportunityId: deal.crmOpportunityId ?? null, classification: deal.classification ?? 'standard', jvPartnerContactId: deal.jvPartner?.contactId ?? null };
  if (s.provider === 'fixture') {
    fs.appendFileSync(path.join(dataDir, 'crm-outbox.jsonl'), JSON.stringify({ at: new Date().toISOString(), deal: facts }) + '\n');
    return { status: 'written-to-outbox', detail: 'Fixture CRM: classification written to the server outbox, not to HighLevel.' };
  }
  return { status: 'pending', detail: 'Connected to HighLevel, but the opportunity’s JV field is not mapped yet, so the CRM deal is not updated.' };
}
