// Scheduled, versioned recovery exports of everything RG Maps stores, to private storage kept apart from the app's disk.
// The Sheets activity log (server/backup.mjs) is the readable copy; these exports are what a restore is made from.
//
// Each run writes one new, never-overwritten bundle:
//   rg-maps-export-<UTC time>.json.gz   every record of every collection, the audit log and a manifest with counts
//                                        and SHA-256 checksums
//   rg-maps-file-<sha256>               each stored file (staff photos), uploaded once and shared by later bundles
// Destinations: a Google Drive folder (RG_MAPS_EXPORT_DRIVE_FOLDER_ID; a Shared Drive folder when signed in as a
// service account) or a directory on separate storage (RG_MAPS_EXPORT_DIR, e.g. a second mounted disk or the tests).
// Schedule: every RG_MAPS_EXPORT_INTERVAL_HOURS (default 6), on start-up when one is due, and Export now (admins).
// Keeps the newest RG_MAPS_EXPORT_KEEP bundles (default 120: 30 days at 6 hours). File objects are never deleted.
// Restore: scripts/restore-export.mjs into an empty directory (never over a store with records).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { COLLECTIONS } from './store.mjs';
import { googleAuth, googleAuthMode, AUTH_NEEDS } from './google-auth.mjs';

const e0 = (env, k) => String(env[k] ?? '').trim();
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
export const EXPORT_PREFIX = 'rg-maps-export-', FILE_PREFIX = 'rg-maps-file-';
const local = (u) => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u);

/** What each collection is, for the inventory shown to admins and written into every bundle. */
export const INVENTORY = {
  lists: 'Saved lists', listentries: 'Saved list entries', listtemplates: 'List templates', offers: 'Offer Log', estimates: 'Generated estimates',
  deals: 'Closings and deals (incl. corrections, confirmations, financials, JV details)', properties: 'Properties and assessments', neighborhoods: 'Offer zones and neighborhoods',
  ranges: 'Offer ranges (draft/approved bands)', overrides: 'Pin corrections', locations: 'Saved locations', reports: 'Comp report versions (snapshot and stored HTML)',
  reportevents: 'Report activity', sends: 'Report emails sent (metadata)', proofcards: 'Seller Deal Map cards (drafts and published)', proofmaps: 'Seller proof maps',
  placements: 'Seller Deal Map placements', placementstats: 'Placement activity counts', placementtemplates: 'Placement templates', photos: 'Photo records (files exported separately)',
  attachments: 'Attachments', opplinks: 'Opportunity links', activity: 'Activity notes', buybox: 'Buy Box rules', offerproofs: 'Seller offer proofs', settings: 'App settings (closing-form answers, backup state)',
  gridviews: 'Saved spreadsheet views', backupevents: 'Sheets backup queue',
};
export const NOT_IN_EXPORT = [
  'Staff accounts and password hashes (RG_MAPS_USERS / users file): re-enter from the host settings or password manager.',
  'Server settings and secrets (environment variables, Google sign-in, RG_MAPS_SECRET): re-enter on the host; staff simply sign in again.',
  'Deal sheet and market data in data/live (deals, comps, zones, sources): part of the code in Git and rebuilt by the data scripts, not staff work.',
  'Report PDFs: RG Maps never stores PDF files. Each saved version keeps its snapshot and HTML, so it reopens and reprints, but a PDF someone saved on their computer is not in the export.',
  'Email as delivered: the export keeps who/when/which version (sends), not the provider’s copy of the message or its attachment.',
  'Fixture outboxes (outbox/, *-outbox.jsonl, backup-outbox/, crm-contacts-created.json): test files, not used in production.',
  'Work saved after the newest export: up to one export interval (see the schedule).',
];

// ---------------------------------------------------------------- destinations
function dirDest(dir) {
  const p = (n) => path.join(dir, n);
  return {
    kind: 'dir', label: dir,
    async list(prefix) { if (!fs.existsSync(dir)) return []; return fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && !n.endsWith('.tmp')).map((name) => ({ name, bytes: fs.statSync(p(name)).size })); },
    async put(name, buf) {
      fs.mkdirSync(dir, { recursive: true }); const tmp = `${p(name)}.${process.pid}.tmp`;
      const fd = fs.openSync(tmp, 'w', 0o600); try { fs.writeSync(fd, buf); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, p(name));
      if (sha(fs.readFileSync(p(name))) !== sha(buf)) throw new Error(`read-back check failed for ${name}`);
    },
    async get(name) { return fs.readFileSync(p(name)); },
    async remove(name) { fs.unlinkSync(p(name)); },
  };
}
function driveDest(env, folder) {
  const o = e0(env, 'RG_MAPS_EXPORT_DRIVE_API'); const base = o && local(o) ? o.replace(/\/+$/, '') : 'https://www.googleapis.com';
  // A service account sees only what is shared with it; an RG user's refresh token carries drive.file (files this app made).
  const auth = googleAuth(env, ['https://www.googleapis.com/auth/drive']);
  const hdr = async (extra = {}) => ({ Authorization: `Bearer ${await auth.token()}`, ...extra });
  const T = () => AbortSignal.timeout(120000);
  async function ok(r, what) {
    if (r.status === 401) auth.forget();
    if (r.ok) return r; let m = ''; try { m = (await r.json())?.error?.message ?? ''; } catch { /* */ }
    throw new Error(`Google Drive refused ${what} (${r.status}${m ? `: ${String(m).slice(0, 160)}` : ''})`);
  }
  const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  async function find(prefix, exact = false) {
    const out = []; let page = '';
    do {
      const u = new URL(`${base}/drive/v3/files`);
      u.searchParams.set('q', `'${q(folder)}' in parents and trashed = false and name ${exact ? '=' : 'contains'} '${q(prefix)}'`);
      u.searchParams.set('fields', 'nextPageToken,files(id,name,size,md5Checksum)'); u.searchParams.set('pageSize', '1000');
      u.searchParams.set('supportsAllDrives', 'true'); u.searchParams.set('includeItemsFromAllDrives', 'true'); if (page) u.searchParams.set('pageToken', page);
      const j = await (await ok(await fetch(u, { headers: await hdr(), signal: T() }), 'the folder listing')).json();
      out.push(...(j.files ?? []).filter((f) => (exact ? f.name === prefix : f.name.startsWith(prefix)))); page = j.nextPageToken ?? '';
    } while (page);
    return out;
  }
  return {
    kind: 'drive', label: `Google Drive folder ${folder}`,
    async list(prefix) { return (await find(prefix)).map((f) => ({ name: f.name, bytes: Number(f.size ?? 0), id: f.id })); },
    async put(name, buf) {
      // Resumable upload in one request: works for bundles and photos over Drive's 5 MB multipart limit.
      const start = await ok(await fetch(`${base}/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,md5Checksum,size`, {
        method: 'POST', headers: await hdr({ 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream', 'X-Upload-Content-Length': String(buf.length) }),
        body: JSON.stringify({ name, parents: [folder], mimeType: 'application/octet-stream' }), signal: T() }), 'starting the upload');
      const loc = start.headers.get('location'); if (!loc || !(loc.startsWith(base) || loc.startsWith('https://www.googleapis.com/'))) throw new Error('Google Drive did not return an upload address');
      const j = await (await ok(await fetch(loc, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: buf, signal: T() }), 'the upload')).json();
      if (j.md5Checksum && j.md5Checksum !== crypto.createHash('md5').update(buf).digest('hex')) throw new Error(`Google Drive stored a different copy of ${name} (checksum mismatch)`);
    },
    async get(name) {
      const f = (await find(name, true))[0]; if (!f) throw new Error(`${name} is not in the export folder`);
      return Buffer.from(await (await ok(await fetch(`${base}/drive/v3/files/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`, { headers: await hdr(), signal: T() }), `downloading ${name}`)).arrayBuffer());
    },
    async remove(name) { for (const f of await find(name, true)) await ok(await fetch(`${base}/drive/v3/files/${encodeURIComponent(f.id)}?supportsAllDrives=true`, { method: 'DELETE', headers: await hdr(), signal: T() }), `deleting ${name}`); },
  };
}
/** The configured export destination, or { configured: false, needs }. */
export function exportConfig(env = process.env, dataDir = null) {
  const dir = e0(env, 'RG_MAPS_EXPORT_DIR'), folder = e0(env, 'RG_MAPS_EXPORT_DRIVE_FOLDER_ID');
  const intervalHours = Math.max(0.001, Number(e0(env, 'RG_MAPS_EXPORT_INTERVAL_HOURS')) || 6), keep = Math.max(1, Math.floor(Number(e0(env, 'RG_MAPS_EXPORT_KEEP')) || 120));
  const base = { intervalHours, keep };
  if (folder) { const a = googleAuthMode(env); return a.mode ? { ...base, configured: true, kind: 'drive', auth: a.mode, keyless: a.keyless } : { ...base, configured: false, needs: [a.problem ?? AUTH_NEEDS] }; }
  if (dir) {
    const abs = path.resolve(dir);
    if (dataDir && !path.relative(path.resolve(dataDir), abs).startsWith('..')) return { ...base, configured: false, needs: ['RG_MAPS_EXPORT_DIR must be outside RG_MAPS_DATA_DIR (separate storage)'] };
    return { ...base, configured: true, kind: 'dir' };
  }
  return { ...base, configured: false, needs: ['RG_MAPS_EXPORT_DRIVE_FOLDER_ID (private Drive folder) or RG_MAPS_EXPORT_DIR (separate disk)'] };
}
export function openDestination(env = process.env, override = {}) {
  if (override.dir) return dirDest(path.resolve(override.dir));
  if (override.driveFolder) return driveDest(env, override.driveFolder);
  const folder = e0(env, 'RG_MAPS_EXPORT_DRIVE_FOLDER_ID'); if (folder) return driveDest(env, folder);
  const dir = e0(env, 'RG_MAPS_EXPORT_DIR'); if (dir) return dirDest(path.resolve(dir));
  throw new Error('No export destination configured');
}

// ---------------------------------------------------------------- build
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.(\d{3})Z$/, '$1Z');
/** Reads the whole store at one instant (the server is single-threaded, so nothing changes mid-read). */
export function buildExport(store, by = 'schedule') {
  const createdAt = new Date();
  const collections = Object.fromEntries(COLLECTIONS.map((c) => [c, store.list(c)]));
  const filesDir = path.join(store.dir, 'files');
  const files = fs.existsSync(filesDir) ? fs.readdirSync(filesDir).filter((n) => SAFE.test(n) && !n.endsWith('.tmp')).map((name) => {
    const buf = fs.readFileSync(path.join(filesDir, name)); const h = sha(buf); return { name, sha256: h, bytes: buf.length, object: `${FILE_PREFIX}${h}`, buf };
  }) : [];
  const have = new Set(files.map((f) => f.name));
  const missingFiles = collections.photos.filter((p) => !have.has(p.id)).map((p) => p.id);
  const audit = fs.existsSync(path.join(store.dir, 'audit.jsonl')) ? fs.readFileSync(path.join(store.dir, 'audit.jsonl'), 'utf8') : '';
  const counts = Object.fromEntries(Object.entries(collections).map(([c, l]) => [c, l.length]));
  const body = { collections, audit };
  const manifest = {
    format: 'rg-maps-export', formatVersion: 1, name: `${EXPORT_PREFIX}${stamp(createdAt)}.json.gz`, createdAt: createdAt.toISOString(), createdBy: by,
    counts, files: files.map(({ buf, ...f }) => f), missingFiles, contentSha256: sha(Buffer.from(JSON.stringify(body))), inventory: INVENTORY, notInExport: NOT_IN_EXPORT,
  };
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ manifest, ...body })), { level: 6 });
  return { manifest, gz, files };
}

// ---------------------------------------------------------------- schedule + status
export function createExports({ store, env = process.env, log = console }) {
  const cfg = () => exportConfig(env, store.dir);
  const state = () => store.get('settings', 'export-state') ?? { id: 'export-state' };
  const setState = (p) => store.put('settings', { ...state(), ...p }, 'backup', 'export-state');
  let dest = null; const destination = () => (dest ??= openDestination(env));
  let running = null;
  function runNow(by = 'schedule') {
    if (running) return running;
    running = (async () => {
      const c = cfg(); if (!c.configured) throw Object.assign(new Error(`Recovery exports not configured. Needs ${c.needs.join('; ')}.`), { status: 409 });
      const at = new Date().toISOString(); setState({ lastAttemptAt: at });
      try {
        const d = destination(); const { manifest, gz, files } = buildExport(store, by);
        const present = new Set((await d.list(FILE_PREFIX)).map((f) => f.name));
        let uploaded = 0; for (const f of files) if (!present.has(f.object)) { await d.put(f.object, f.buf); present.add(f.object); uploaded++; }
        await d.put(manifest.name, gz); // the bundle last: it only exists once every file it names is stored
        const all = (await d.list(EXPORT_PREFIX)).map((f) => f.name).sort();
        const old = all.slice(0, Math.max(0, all.length - c.keep)); for (const n of old) await d.remove(n);
        const last = { name: manifest.name, at: manifest.createdAt, by, bytes: gz.length, sha256: sha(gz), records: Object.values(manifest.counts).reduce((a, b) => a + b, 0), files: files.length, filesUploaded: uploaded, missingFiles: manifest.missingFiles.length };
        setState({ lastSuccessAt: manifest.createdAt, lastError: null, failures: 0, last, versions: all.length - old.length });
        log.log?.(`recovery export: ${manifest.name} (${last.records} records, ${files.length} files) saved to ${d.kind}`);
        return last;
      } catch (er) {
        const failures = (state().failures ?? 0) + 1; setState({ lastError: er.message, lastErrorAt: new Date().toISOString(), failures });
        log.error(`recovery export failed (attempt ${failures}): ${er.message}`);
        throw Object.assign(new Error(`Recovery export failed: ${er.message}`), { status: 502 });
      }
    })().finally(() => { running = null; });
    return running;
  }
  const hours = (h) => h * 3600e3;
  function nextDue() {
    const c = cfg(); const s = state(); if (!c.configured) return null;
    // After a failure, try again in 15 minutes (or sooner on short test intervals) instead of waiting a whole interval.
    const failedLast = s.lastErrorAt && (!s.lastSuccessAt || s.lastErrorAt > s.lastSuccessAt);
    if (failedLast) return new Date(Date.parse(s.lastErrorAt) + Math.min(15 * 60e3, hours(c.intervalHours))).toISOString();
    return new Date(s.lastSuccessAt ? Date.parse(s.lastSuccessAt) + hours(c.intervalHours) : Date.now()).toISOString();
  }
  const tickMs = Math.min(5 * 60e3, Math.max(2000, hours(cfg().intervalHours) / 4));
  const timer = setInterval(() => { const n = nextDue(); if (n && Date.parse(n) <= Date.now() && !running) runNow('schedule').catch(() => {}); }, tickMs); timer.unref?.();
  function status() {
    const c = cfg(); const s = state();
    return { configured: c.configured, kind: c.kind ?? null, auth: c.auth ?? null, keyless: c.keyless ?? null, needs: c.needs ?? null, intervalHours: c.intervalHours, keep: c.keep,
      lastSuccessAt: s.lastSuccessAt ?? null, lastAttemptAt: s.lastAttemptAt ?? null, lastError: s.lastError ?? null, lastErrorAt: s.lastErrorAt ?? null, failures: s.failures ?? 0,
      last: s.last ?? null, versions: s.versions ?? 0, nextDueAt: nextDue(), running: !!running, inventory: INVENTORY, notInExport: NOT_IN_EXPORT };
  }
  /** Start-up: export now if one is due (also covers a restart that missed a scheduled run). */
  function startup() { const n = nextDue(); if (n && Date.parse(n) <= Date.now()) runNow('schedule').catch(() => {}); }
  return { runNow, status, startup, stop: () => clearInterval(timer) };
}

/** Problems an admin should act on, most serious first. */
export function attention({ durable, sheets, exports }) {
  const out = []; const now = Date.now();
  if (!durable) out.push({ level: 'critical', text: 'Records and the Sheets write queue are on temporary storage: a restart or deploy loses them. Needs a persistent disk (RG_MAPS_STORE_DURABLE=1).' });
  if (!exports.configured) out.push({ level: 'critical', text: `No recovery exports: nothing to restore from if the disk is lost. Set ${exports.needs?.join('; ')}.` });
  else {
    if (exports.lastError && (!exports.lastSuccessAt || exports.lastErrorAt > exports.lastSuccessAt)) out.push({ level: 'critical', text: `The last recovery export failed (${exports.failures} in a row): ${exports.lastError}` });
    if (exports.lastSuccessAt && now - Date.parse(exports.lastSuccessAt) > 2 * exports.intervalHours * 3600e3) out.push({ level: 'warning', text: `No successful recovery export since ${exports.lastSuccessAt} (scheduled every ${exports.intervalHours} h).` });
    if (exports.last?.missingFiles) out.push({ level: 'warning', text: `${exports.last.missingFiles} photo record(s) have no file on the disk, so the export cannot include them.` });
  }
  if (!sheets.configured) out.push({ level: 'info', text: 'Sheets activity log not connected.' });
  else {
    if (sheets.failed) out.push({ level: 'warning', text: `${sheets.failed} Sheets write(s) failed and are waiting to retry: ${sheets.lastError ?? 'unknown error'}` });
    if (sheets.oldestPendingAt && now - Date.parse(sheets.oldestPendingAt) > 15 * 60e3) out.push({ level: 'warning', text: `Sheets writes have been waiting since ${sheets.oldestPendingAt}.` });
    if (sheets.auth === 'service-account-key') out.push({ level: 'info', text: 'The Sheets log signs in with a service-account key; RG policy blocks new keys. Move to workload identity or OAuth.' });
  }
  return out;
}

// ---------------------------------------------------------------- restore
/** Restore a bundle (and its files) from a destination into an empty directory. Verifies every checksum first. */
export async function restoreExport({ dest, name = 'latest', into, log = console }) {
  const target = path.resolve(into);
  if (fs.existsSync(target) && fs.readdirSync(target).filter((n) => n !== 'lost+found').length) throw new Error(`${target} is not empty. Restore only into an empty directory; nothing was changed.`);
  const all = (await dest.list(EXPORT_PREFIX)).map((f) => f.name).sort();
  const pick = name === 'latest' ? all.at(-1) : all.find((n) => n === name);
  if (!pick) throw new Error(name === 'latest' ? 'No export bundles found at the source' : `${name} not found at the source`);
  const raw = JSON.parse(zlib.gunzipSync(await dest.get(pick)).toString('utf8'));
  const { manifest, collections, audit } = raw;
  if (manifest?.format !== 'rg-maps-export') throw new Error(`${pick} is not an RG Maps export`);
  if (sha(Buffer.from(JSON.stringify({ collections, audit }))) !== manifest.contentSha256) throw new Error(`${pick} failed its checksum: not restored`);
  const fileBufs = [];
  for (const f of manifest.files) {
    if (!SAFE.test(f.name)) throw new Error(`Unsafe file name in the export: ${f.name}`);
    const buf = await dest.get(f.object); if (sha(buf) !== f.sha256) throw new Error(`File ${f.name} failed its checksum: not restored`);
    fileBufs.push([f.name, buf]);
  }
  // Everything verified: write the store layout.
  fs.mkdirSync(target, { recursive: true });
  const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data, { mode: 0o600 }); };
  const counts = {};
  for (const [col, list] of Object.entries(collections)) {
    if (!COLLECTIONS.includes(col)) { log.warn?.(`skipped unknown collection ${col}`); continue; }
    for (const rec of list) { if (!SAFE.test(String(rec?.id))) throw new Error(`Unsafe record id in ${col}`); write(path.join(target, col, `${encodeURIComponent(rec.id)}.json`), JSON.stringify(rec)); }
    counts[col] = list.length;
  }
  for (const [n, buf] of fileBufs) write(path.join(target, 'files', n), buf);
  write(path.join(target, 'audit.jsonl'), `${audit}${JSON.stringify({ at: new Date().toISOString(), by: 'restore', action: 'restore', from: pick })}\n`);
  return { restored: pick, createdAt: manifest.createdAt, counts, files: fileBufs.length, missingFiles: manifest.missingFiles, into: target };
}
