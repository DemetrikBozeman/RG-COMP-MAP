// Google Sheets backup: a read-only copy of important RG Maps activity for staff. RG Maps stays the source of truth.
//
// How it works
//   - Every save goes to the RG Maps store first. After it is written, the change is turned into backup rows with stable
//     event IDs (collection, record ID and the record's change number), queued in the store (collection backupevents,
//     on the same disk as the records) and written to the sheet in the background. A failed write stays queued and is
//     retried; the app save never waits for Google and never fails because of it.
//   - Duplicate protection: before appending, the tab's Event ID column is read and any event already there is marked
//     synced without writing again (covers a write that succeeded but whose response was lost).
//   - Activity tabs only grow: updates and corrections are new rows, so earlier history stays readable. Backup Now
//     (admins) replaces only the clearly labelled "Snapshot · …" tabs with the current state of the records.
//   - Rows are written with valueInputOption=RAW, so text such as "=…" is stored as text, never run as a formula.
//
// Settings (server environment only; never in Git, logs or sheet rows)
//   RG_MAPS_BACKUP_SHEET_ID            main backup workbook (tabs: Offers & Estimates, Confirmed Closings,
//                                      Comp Report History, Seller Deal Map, plus Snapshot · tabs)
//   RG_MAPS_BACKUP_FINANCE_SHEET_ID    optional restricted workbook for closing financial amounts and JV shares
//                                      (tabs: Closing Financials, Snapshot · Closing Financials). Without it, those
//                                      amounts are not backed up; the main workbook never contains them.
//   GOOGLE_SERVICE_ACCOUNT_JSON        service account key (JSON or base64), shared as Editor on the workbook(s)
//   RG_MAPS_BACKUP_PROVIDER=outbox     FIXTURE: writes the workbooks to <data>/backup-outbox/*.json instead of Google
//   RG_MAPS_BACKUP_SHEETS_API          tests only: a local Sheets API emulator (http://127.0.0.1:… or localhost only)
//   RG_MAPS_BACKUP_INTERVAL_SECONDS    retry interval (default 60)
//
// Not backed up: raw homeowner address searches, seller contact details (names, emails, phones), JV partner contact
// details, credentials, photos, and report PDFs (a report row names its private Drive copy only if one exists).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const COMMUNICATED = ['sent', 'countered', 'accepted', 'closed'];
const FINANCIAL = ['contractPrice', 'dispoPrice', 'assignmentFee', 'jvPartnerFee', 'originalOffer', 'counterOffers'];
const SHOWN = ['status', 'contractDate', 'closeDate', 'daysToClose', 'address', 'city', 'zip', 'tier', 'propertyType', 'beds', 'baths', 'sqft', 'classification', 'leadSource'];
const LABEL = { contractPrice: 'RG contract price', dispoPrice: 'Final dispo price', assignmentFee: 'Assignment fee', jvPartnerFee: 'JV partner share', originalOffer: 'Original offer', counterOffers: 'Counter offers', jvPartner: 'JV partner' };

export const TABS = {
  offers: { title: 'Offers & Estimates', cols: ['Event ID', 'Event', 'Record type', 'Record ID', 'Property ID', 'Address', 'ZIP', 'Amount', 'Low', 'High', 'Status', 'Communicated to seller', 'Source', 'Staff', 'Timestamp'] },
  closings: { title: 'Confirmed Closings', cols: ['Event ID', 'Event', 'Deal ID', 'Address', 'ZIP', 'Deal status', 'Confirmation', 'Contract date', 'Close date', 'Days to Close', 'Correction', 'Note', 'Staff', 'Timestamp'] },
  reports: { title: 'Comp Report History', cols: ['Event ID', 'Activity', 'Report ID', 'Version', 'Report family', 'Property ID', 'Detail', 'PDF copy', 'Staff', 'Timestamp'] },
  sdm: { title: 'Seller Deal Map', cols: ['Event ID', 'Event', 'Record type', 'Record ID', 'Deal ID', 'Public label / name', 'Published version', 'Page URL', 'Changes', 'Staff', 'Timestamp'] },
  financials: { title: 'Closing Financials', finance: true, cols: ['Event ID', 'Event', 'Deal ID', 'RG contract price', 'Final dispo price', 'Assignment fee', 'JV partner share', 'Financial correction', 'Staff', 'Timestamp'] },
};
export const SNAPSHOTS = {
  offers: { title: 'Snapshot · Offers & Estimates', cols: ['Record type', 'Record ID', 'Property ID', 'Address', 'ZIP', 'Amount', 'Low', 'High', 'Status', 'Communicated to seller', 'Source', 'Created by', 'Created', 'Updated'] },
  closings: { title: 'Snapshot · Confirmed Closings', cols: ['Deal ID', 'Address', 'ZIP', 'Contract date', 'Close date', 'Days to Close', 'Confirmed by', 'Confirmed at', 'Corrections', 'Last change'] },
  reports: { title: 'Snapshot · Comp Report History', cols: ['Report ID', 'Report family', 'Version', 'Property ID', 'Title', 'Created by', 'Created', 'Saved', 'Downloaded', 'Emailed', 'Printed', 'Last activity', 'PDF copy'] },
  sdm: { title: 'Snapshot · Seller Deal Map', cols: ['Record type', 'Record ID', 'Deal ID', 'Public label / name', 'State', 'Published version', 'Page URL', 'Size', 'Embed mode', 'CTA', 'Updated', 'Updated by'] },
  financials: { title: 'Snapshot · Closing Financials', finance: true, cols: ['Deal ID', 'Address', 'RG contract price', 'Final dispo price', 'Assignment fee', 'JV partner share', 'Confirmed at'] },
};
export const COVERS = [
  'Offers & Estimates: every Offer Log entry (logged, status changes, links) and every generated estimate, kept apart by Record type and “Communicated to seller”.',
  'Confirmed Closings: closing submissions, confirmations, confirmation removals and corrections on closed deals (dates, Days to Close, what changed). No dollar amounts.',
  'Closing Financials (restricted workbook only): contract and dispo prices, assignment fee and JV partner share, and corrections to them.',
  'Comp Report History: report saved, downloaded, emailed and printed, with the exact version. Report PDFs are not copied; a row names a private Drive copy only if one exists.',
  'Seller Deal Map: card published, updated and unpublished; placements created, edited, activated and deactivated; placement templates saved, edited and deleted.',
];
export const NOT_COVERED = ['Raw homeowner address searches', 'Seller and JV partner contact details', 'Credentials', 'Photos and report PDF files', 'Saved lists, properties, zones and other records not listed above'];

const env0 = (env, k) => String(env[k] ?? '').trim();
/** What is connected. Credentials are only checked for presence; their values never leave this module. */
export function backupConfig(env = process.env) {
  const provider = env0(env, 'RG_MAPS_BACKUP_PROVIDER').toLowerCase();
  const main = env0(env, 'RG_MAPS_BACKUP_SHEET_ID'); const fin = env0(env, 'RG_MAPS_BACKUP_FINANCE_SHEET_ID');
  if (provider === 'outbox') return { configured: true, provider: 'outbox', fixture: true, finance: !!fin };
  const sa = env0(env, 'GOOGLE_SERVICE_ACCOUNT_JSON');
  if (main && sa) return { configured: true, provider: 'google', fixture: false, finance: !!fin };
  const needs = [!main && 'RG_MAPS_BACKUP_SHEET_ID', !sa && 'GOOGLE_SERVICE_ACCOUNT_JSON'].filter(Boolean);
  return { configured: false, provider: null, fixture: false, finance: false, needs };
}

// ------------------------------------------------------------------ writers
const quote = (tab) => `'${tab.replace(/'/g, "''")}'`;
const localOnly = (u) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u);
function googleWriter(env, spreadsheetId) {
  const base = (() => { const o = env0(env, 'RG_MAPS_BACKUP_SHEETS_API'); return o && localOnly(o) ? o.replace(/\/+$/, '') : 'https://sheets.googleapis.com/v4/spreadsheets'; })();
  let tok = null;
  async function token() {
    if (tok && tok.exp > Date.now() + 60e3) return tok.value;
    let sa; try { const raw = env0(env, 'GOOGLE_SERVICE_ACCOUNT_JSON'); sa = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')); } catch { throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not a readable service account key'); }
    const aud = sa.token_uri && (sa.token_uri === 'https://oauth2.googleapis.com/token' || localOnly(sa.token_uri)) ? sa.token_uri : 'https://oauth2.googleapis.com/token';
    const now = Math.floor(Date.now() / 1000); const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud, iat: now, exp: now + 3600 })}`;
    let jwt; try { jwt = `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url')}`; } catch { throw new Error('The service account private key could not sign a request'); }
    const r = await fetch(aud, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
    if (!r.ok) throw new Error(`Google sign-in for the service account was refused (${r.status})`);
    const j = await r.json(); tok = { value: j.access_token, exp: Date.now() + (j.expires_in ?? 3600) * 1000 }; return tok.value;
  }
  async function call(method, p, body) {
    const r = await fetch(`${base}/${encodeURIComponent(spreadsheetId)}${p}`, { method, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) { let m = ''; try { m = (await r.json())?.error?.message ?? ''; } catch { /* */ } throw new Error(`Google Sheets refused the request (${r.status}${m ? `: ${String(m).slice(0, 160)}` : ''})`); }
    return r.json();
  }
  const range = (tab, a1) => `/values/${encodeURIComponent(`${quote(tab)}!${a1}`)}`;
  return {
    async titles() { const j = await call('GET', '?fields=sheets.properties.title'); return (j.sheets ?? []).map((s) => s.properties?.title); },
    async addTabs(titles) { if (titles.length) await call('POST', ':batchUpdate', { requests: titles.map((title) => ({ addSheet: { properties: { title } } })) }); },
    async readCol(tab) { const j = await call('GET', range(tab, 'A:A')); return (j.values ?? []).map((v) => String(v[0] ?? '')); },
    async append(tab, rows) { await call('POST', `${range(tab, 'A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { values: rows }); },
    async replace(tab, rows) { await call('POST', `${range(tab, 'A:ZZ')}:clear`, {}); await call('PUT', `${range(tab, 'A1')}?valueInputOption=RAW`, { values: rows }); },
  };
}
/** Fixture: the same operations on a JSON file per workbook (<data>/backup-outbox/main.json, finance.json). */
function outboxWriter(dir, name) {
  const file = path.join(dir, 'backup-outbox', `${name}.json`);
  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { tabs: {} }; } };
  const save = (w) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = `${file}.tmp`; fs.writeFileSync(tmp, JSON.stringify(w, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };
  return {
    async titles() { return Object.keys(load().tabs); },
    async addTabs(titles) { const w = load(); for (const t of titles) w.tabs[t] ??= []; save(w); },
    async readCol(tab) { return (load().tabs[tab] ?? []).map((r) => String(r[0] ?? '')); },
    async append(tab, rows) { const w = load(); (w.tabs[tab] ??= []).push(...rows); save(w); },
    async replace(tab, rows) { const w = load(); w.tabs[tab] = rows; save(w); },
  };
}

// ------------------------------------------------------------------ rows from record changes
const fmtVal = (v) => (v == null || v === '' ? '—' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v));
const ft = (v) => (v && typeof v === 'object' && !Array.isArray(v) && 'to' in v ? `${fmtVal(v.from)} → ${fmtVal(v.to)}` : fmtVal(v));
const cell = (v) => (v == null ? '' : typeof v === 'number' ? v : String(v));
const row = (tab, o) => TABS[tab].cols.map((c) => cell(o[c]));
const newEntries = (rec, prev) => { const h = rec.history ?? []; const from = (prev?.history ?? []).length; return h.slice(from).map((e, i) => ({ e, n: from + i + 1 })); };
const evId = (col, id, n) => `EV:${col}:${id}:${n}`.slice(0, 160);
const deadline = (rec) => rec?.updatedAt ?? rec?.createdAt ?? new Date().toISOString();

/** The backup events one saved change produces. Pure: used by the queue and by tests. */
export function eventsFor(col, rec, prev, ctx) {
  const out = []; const push = (tab, id, o, finance = false) => out.push({ id, tab, workbook: finance ? 'finance' : 'main', row: row(tab, { 'Event ID': id, ...o }) });
  if (col === 'offers') {
    for (const { e, n } of newEntries(rec, prev)) {
      const amount = e.action === 'status' ? e.data?.amount ?? rec.amount : rec.amount;
      const status = e.action === 'status' ? e.data?.to ?? rec.status : e.action === 'create' ? e.data?.status ?? rec.status : rec.status;
      push('offers', evId(col, rec.id, n), { Event: { create: 'Offer logged', status: 'Offer status changed', link: 'Offer linked' }[e.action] ?? e.action, 'Record type': 'Offer', 'Record ID': rec.id, 'Property ID': rec.propertyId ?? '', Address: rec.address ?? '', ZIP: rec.zip ?? '', Amount: amount, Status: status,
        'Communicated to seller': COMMUNICATED.includes(status) ? `Yes${rec.channel ? ` (${rec.channel})` : ''}` : 'No', Source: rec.source ?? '', Staff: e.by, Timestamp: e.at });
    }
  } else if (col === 'estimates') {
    if (!prev) push('offers', evId(col, rec.id, 1), { Event: 'Estimate generated', 'Record type': 'Generated estimate', 'Record ID': rec.id, 'Property ID': rec.subject?.propertyId ?? rec.propertyId ?? '', Address: rec.subject?.address ?? rec.subject?.label ?? '', ZIP: rec.subject?.zip ?? '',
      Low: rec.result?.low, High: rec.result?.high, Status: rec.status, 'Communicated to seller': 'No (generated estimate)', Source: rec.source ?? '', Staff: rec.createdBy, Timestamp: rec.createdAt });
  } else if (col === 'deals') {
    // A closing: closed in RG Maps, or ever confirmed (deal-sheet corrections hold only the changed fields, not the status).
    const closing = rec.status === 'closed' || rec.verified || (rec.history ?? []).some((h) => h.action === 'confirm-closing' || h.action === 'confirm');
    for (const { e, n } of newEntries(rec, prev)) {
      const confirmish = ['confirm-closing', 'confirm', 'unverify'].includes(e.action);
      if (!confirmish && !(['update', 'correct', 'create'].includes(e.action) && closing)) continue;
      const data = e.data && typeof e.data === 'object' ? e.data : {};
      const changed = ['update', 'correct'].includes(e.action) ? Object.entries(data) : [];
      const fin = changed.filter(([k]) => FINANCIAL.includes(k)); const plain = changed.filter(([k]) => !FINANCIAL.includes(k));
      const where = ctx.finance ? 'amount in the restricted workbook' : 'amount not backed up';
      const correction = [...plain.map(([k, v]) => (SHOWN.includes(k) ? `${k}: ${ft(v)}` : `${k === 'jvPartner' ? LABEL.jvPartner : k} changed`)), ...fin.map(([k]) => `${LABEL[k] ?? k} changed (${where})`)].join('; ');
      const event = { 'confirm-closing': 'Closing confirmed', confirm: 'Closing confirmed', unverify: 'Confirmation removed', update: 'Closing corrected', correct: 'Closing corrected', create: 'Closing submitted' }[e.action];
      push('closings', evId(col, rec.id, n), { Event: event, 'Deal ID': rec.id, Address: rec.address ?? '', ZIP: rec.zip ?? '', 'Deal status': rec.status, Confirmation: rec.verified ? 'Confirmed' : rec.closingStatus === 'pending' ? 'Pending confirmation' : 'Not confirmed',
        'Contract date': rec.contractDate ?? '', 'Close date': rec.closeDate ?? '', 'Days to Close': rec.daysToClose ?? '', Correction: correction, Note: e.note ?? '', Staff: e.by, Timestamp: e.at });
      if (ctx.finance) push('financials', `${evId(col, rec.id, n)}:fin`.slice(0, 160), { Event: event, 'Deal ID': rec.id, 'RG contract price': rec.contractPrice, 'Final dispo price': rec.dispoPrice, 'Assignment fee': rec.assignmentFee, 'JV partner share': rec.jvPartnerFee,
        'Financial correction': fin.map(([k, v]) => `${LABEL[k] ?? k}: ${ft(v)}`).join('; '), Staff: e.by, Timestamp: e.at }, true);
    }
  } else if (col === 'reportevents') {
    if (prev || rec.kind === 'preview') return out;
    const r = ctx.report(rec.reportId);
    push('reports', evId(col, rec.id, 1), { Activity: { save: 'Saved', download: 'Downloaded', email: 'Emailed', print: 'Printed' }[rec.kind] ?? rec.kind, 'Report ID': rec.reportId, Version: r?.version ?? '', 'Report family': r?.family ?? '', 'Property ID': r?.subject?.propertyId ?? '',
      Detail: rec.kind === 'email' ? `Email ${rec.status ?? ''}`.trim() : rec.mode ? `${rec.mode} copy` : '', 'PDF copy': pdfRef(r), Staff: rec.by, Timestamp: rec.at });
  } else if (col === 'proofcards') {
    for (const { e, n } of newEntries(rec, prev)) {
      if (!['publish', 'publish-update', 'unpublish'].includes(e.action)) continue;
      push('sdm', evId(col, rec.id, n), { Event: { publish: 'Card published', 'publish-update': 'Card update published', unpublish: 'Card unpublished' }[e.action], 'Record type': 'Seller Deal Map card', 'Record ID': rec.id, 'Deal ID': rec.dealId ?? '',
        'Public label / name': cardLabel(rec), 'Published version': e.data?.version ?? rec.publishedVersion ?? '', Changes: e.note ?? '', Staff: e.by, Timestamp: e.at });
    }
  } else if (col === 'placements' || col === 'placementtemplates') {
    const tpl = col === 'placementtemplates';
    for (const { e, n } of newEntries(rec, prev)) {
      const ev = tpl ? { create: 'Template saved', edit: 'Template edited', delete: 'Template deleted' }[e.action] : { create: 'Placement registered', edit: 'Placement edited', activate: 'Placement activated', deactivate: 'Placement deactivated' }[e.action];
      if (!ev) continue;
      const d = e.data && typeof e.data === 'object' ? e.data : {};
      const changes = e.action === 'edit' && !tpl ? Object.entries(d).map(([k, v]) => `${k}: ${ft(v)}`).join('; ') : [d.duplicateOf && `Duplicate of ${d.duplicateOf}`, d.template && `From template “${d.template}”`, e.note].filter(Boolean).join('; ');
      push('sdm', evId(col, rec.id, n), { Event: ev, 'Record type': tpl ? 'Placement template' : 'Placement', 'Record ID': rec.id, 'Public label / name': rec.name ?? '', 'Page URL': tpl ? '' : rec.pageUrl ?? '', Changes: changes, Staff: e.by, Timestamp: e.at });
    }
  }
  return out;
}
const cardLabel = (rec) => rec.published?.label ?? rec.published?.address?.label ?? rec.draft?.label ?? rec.draft?.address?.label ?? '';
const pdfRef = (r) => (r?.drivePdf?.fileId ? `Private Drive copy: ${r.drivePdf.fileId}` : 'Not backed up: no private Drive copy of this PDF');

// ------------------------------------------------------------------ snapshots (Backup Now)
export function snapshotRows(store, ctx) {
  const offers = [
    ...store.list('offers').map((o) => [ 'Offer', o.id, o.propertyId ?? '', o.address ?? '', o.zip ?? '', o.amount, '', '', o.status, COMMUNICATED.includes(o.status) ? 'Yes' : 'No', o.source ?? '', o.createdBy ?? '', o.createdAt ?? '', o.updatedAt ?? '' ]),
    ...store.list('estimates').map((e) => [ 'Generated estimate', e.id, e.subject?.propertyId ?? '', e.subject?.address ?? e.subject?.label ?? '', e.subject?.zip ?? '', '', e.result?.low, e.result?.high, e.status, 'No (generated estimate)', e.source ?? '', e.createdBy ?? '', e.createdAt ?? '', e.updatedAt ?? e.createdAt ?? '' ]),
  ];
  const confirmed = store.list('deals').filter((d) => d.status === 'closed' && d.verified);
  const corrections = (d) => (d.history ?? []).filter((h) => ['update', 'correct'].includes(h.action));
  const closings = confirmed.map((d) => [d.id, d.address ?? '', d.zip ?? '', d.contractDate ?? '', d.closeDate ?? '', d.daysToClose ?? '', d.verifiedBy ?? '', d.verifiedAt ?? '', corrections(d).length, (d.history ?? []).at(-1)?.at ?? '']);
  const evs = store.list('reportevents');
  const count = (id, k) => evs.filter((e) => e.reportId === id && e.kind === k).length;
  const reports = store.list('reports').map((r) => [r.id, r.family ?? '', r.version ?? '', r.subject?.propertyId ?? '', r.title ?? '', r.createdBy ?? '', r.createdAt ?? '', count(r.id, 'save'), count(r.id, 'download'), count(r.id, 'email'), count(r.id, 'print'),
    evs.filter((e) => e.reportId === r.id).map((e) => e.at).sort().at(-1) ?? '', pdfRef(r)]);
  const sdm = [
    ...store.list('proofcards').map((c) => ['Seller Deal Map card', c.id, c.dealId ?? '', cardLabel(c), c.published ? 'Published' : c.everPublished ? 'Unpublished' : 'Draft', c.publishedVersion ?? '', '', '', '', '', c.publishedAt ?? c.draftUpdatedAt ?? '', c.publishedBy ?? c.draftUpdatedBy ?? '']),
    ...store.list('placements').map((p) => ['Placement', p.id, '', p.name, p.active ? 'Active' : 'Inactive', '', p.pageUrl, `${p.width} × ${p.height}px`, p.mode ?? 'responsive', p.cta?.enabled ? `“${p.cta.label}” ${p.cta.position} the map` : 'None', p.updatedAt ?? '', p.updatedBy ?? '']),
    ...store.list('placementtemplates').filter((t) => !t.deleted).map((t) => ['Placement template', t.id, '', t.name, 'Saved', '', '', `${t.width} × ${t.height}px`, t.mode ?? 'responsive', t.cta?.enabled ? `“${t.cta.label}” ${t.cta.position} the map` : 'None', t.updatedAt ?? '', t.updatedBy ?? '']),
  ];
  const financials = confirmed.map((d) => [d.id, d.address ?? '', d.contractPrice, d.dispoPrice, d.assignmentFee, d.jvPartnerFee, d.verifiedAt ?? '']);
  const all = { offers, closings, reports, sdm, financials };
  return Object.fromEntries(Object.entries(all).filter(([k]) => ctx.finance || !SNAPSHOTS[k].finance).map(([k, rows]) => [k, rows.map((r) => r.map(cell))]));
}

// ------------------------------------------------------------------ the queue
export function createBackup({ store, env = process.env, log = console }) {
  const cfg = () => backupConfig(env);
  const writers = new Map();
  const writer = (wb) => {
    const c = cfg(); const key = `${c.provider}:${wb}`;
    if (!writers.has(key)) writers.set(key, c.provider === 'outbox' ? outboxWriter(store.dir, wb) : googleWriter(env, wb === 'finance' ? env0(env, 'RG_MAPS_BACKUP_FINANCE_SHEET_ID') : env0(env, 'RG_MAPS_BACKUP_SHEET_ID')));
    return writers.get(key);
  };
  const state = () => store.get('settings', 'backup-state') ?? { id: 'backup-state' };
  const setState = (patch) => store.put('settings', { ...state(), ...patch }, 'backup', 'backup-state');
  let seq = 0;
  const ctx = () => ({ finance: cfg().finance, report: (id) => store.get('reports', id) });

  /** Called after each store write. Never throws: the record is already saved. */
  function onWrite(col, rec, prev) {
    if (col === 'backupevents' || col === 'settings') return;
    if (!cfg().configured) return;
    try {
      const evs = eventsFor(col, rec, prev, ctx());
      for (const ev of evs) {
        if (!store.validId(ev.id) || store.get('backupevents', ev.id)) continue;
        store.insert('backupevents', { ...ev, status: 'pending', attempts: 0, seq: Date.now() * 1000 + (seq++ % 1000), createdAt: new Date().toISOString(), nextAttemptAt: null, lastError: null }, 'backup');
      }
      if (evs.length) schedule();
    } catch (e) { log.error(`backup: could not queue ${col} change: ${e.message}`); }
  }
  let timer = null;
  const schedule = (ms = 100) => { if (timer) return; timer = setTimeout(() => { timer = null; void flush(); }, ms); timer.unref?.(); };

  const header = new Map(Object.values(TABS).map((t) => [t.title, t.cols]));
  async function ensureTabs(w, titles) {
    const have = new Set(await w.titles());
    const missing = titles.filter((t) => !have.has(t));
    if (missing.length) { await w.addTabs(missing); for (const t of missing) if (header.has(t)) await w.append(t, [header.get(t)]); }
  }
  let running = null;
  /** Write every due event. force: also those waiting for their retry time. */
  function flush({ force = false } = {}) {
    if (running) return running;
    running = (async () => {
      const c = cfg(); if (!c.configured) return;
      const now = Date.now();
      const due = store.list('backupevents').filter((e) => (e.status === 'pending' || e.status === 'failed') && (force || !e.nextAttemptAt || Date.parse(e.nextAttemptAt) <= now)).sort((a, b) => a.seq - b.seq);
      if (!due.length) return;
      setState({ lastAttemptAt: new Date().toISOString() });
      const groups = new Map();
      for (const e of due) { if (e.workbook === 'finance' && !c.finance) continue; const k = `${e.workbook}|${e.tab}`; groups.set(k, [...(groups.get(k) ?? []), e]); }
      let failed = null;
      for (const [k, evs] of groups) {
        const [wb, tab] = k.split('|'); const title = TABS[tab].title;
        try {
          const w = writer(wb);
          await ensureTabs(w, [title]);
          const there = new Set(await w.readCol(title));
          const fresh = evs.filter((e) => !there.has(e.id));
          if (fresh.length) await w.append(title, fresh.map((e) => e.row));
          const at = new Date().toISOString();
          for (const e of evs) store.put('backupevents', { ...store.get('backupevents', e.id), status: 'synced', syncedAt: at, lastError: null, dedupe: there.has(e.id) || undefined }, 'backup', 'synced');
          setState({ lastSuccessAt: at, lastError: null });
        } catch (er) {
          failed = er.message;
          for (const e of evs) {
            const cur = store.get('backupevents', e.id); const attempts = (cur.attempts ?? 0) + 1;
            store.put('backupevents', { ...cur, status: 'failed', attempts, lastError: er.message, nextAttemptAt: new Date(Date.now() + Math.min(30 * 60e3, 30e3 * 2 ** Math.min(attempts - 1, 6))).toISOString() }, 'backup', 'failed');
          }
        }
      }
      if (failed) { setState({ lastError: failed }); log.error(`backup: write failed, will retry: ${failed}`); }
    })().finally(() => { running = null; });
    return running;
  }
  async function snapshot(by) {
    const c = cfg(); if (!c.configured) throw Object.assign(new Error('Backup not connected.'), { status: 409 });
    const at = new Date().toISOString(); const rows = snapshotRows(store, ctx()); const counts = {};
    try {
      for (const wb of ['main', ...(c.finance ? ['finance'] : [])]) {
        const keys = Object.keys(rows).filter((k) => (SNAPSHOTS[k].finance ? 'finance' : 'main') === wb);
        const w = writer(wb);
        await ensureTabs(w, [...keys.map((k) => SNAPSHOTS[k].title), ...Object.values(TABS).filter((t) => (t.finance ? 'finance' : 'main') === wb).map((t) => t.title)]);
        for (const k of keys) {
          await w.replace(SNAPSHOTS[k].title, [[`Snapshot of the current records, taken ${at} by ${by}. RG Maps is the source of truth; Backup Now replaces this tab. Activity history is in the “${TABS[k].title}” tab.`], SNAPSHOTS[k].cols, ...rows[k]]);
          counts[SNAPSHOTS[k].title] = rows[k].length;
        }
      }
      setState({ lastSnapshot: { at, by, status: 'ok', counts }, lastSuccessAt: at });
      return { at, counts };
    } catch (er) { setState({ lastSnapshot: { at, by, status: 'failed', error: er.message } }); throw Object.assign(new Error(`Backup Now failed: ${er.message}`), { status: 502 }); }
  }
  function status() {
    const c = cfg(); const all = store.list('backupevents'); const s = state();
    return {
      ...c, durable: !!store.durable,
      pending: all.filter((e) => e.status === 'pending').length, failed: all.filter((e) => e.status === 'failed').length, synced: all.filter((e) => e.status === 'synced').length,
      lastSuccessAt: s.lastSuccessAt ?? null, lastAttemptAt: s.lastAttemptAt ?? null, lastError: s.lastError ?? null, lastSnapshot: s.lastSnapshot ?? null,
      tabs: Object.values(TABS).filter((t) => !t.finance || c.finance).map((t) => t.title), covers: COVERS, notCovered: NOT_COVERED,
    };
  }
  async function retry() { await flush({ force: true }); return status(); }
  const interval = Math.max(15, Number(env0(env, 'RG_MAPS_BACKUP_INTERVAL_SECONDS')) || 60) * 1000;
  const tick = setInterval(() => { if (cfg().configured) void flush(); }, interval); tick.unref?.();
  return { onWrite, flush, snapshot, status, retry, stop: () => clearInterval(tick) };
}
