// Durable record store for RG Maps staff work: saved reports, review decisions, offers, estimates,
// deal corrections, neighborhoods and seller-proof maps. Node built-ins only.
//
// Layout: <RG_MAPS_DATA_DIR>/<collection>/<id>.json, one file per record, written atomically
// (temp file + rename), plus <dir>/audit.jsonl, an append-only log of every write.
// Records are cached in memory after the first read; the server is a single process.
//
// Durability depends on the disk: on a host whose filesystem is wiped on deploy (Render's free
// plan), set nothing and the store reports durable: false so the UI can say so. Mount a persistent
// disk and set RG_MAPS_DATA_DIR to it plus RG_MAPS_STORE_DURABLE=1 to declare it durable.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
export const COLLECTIONS = ['reports', 'sends', 'ranges', 'locations', 'overrides', 'properties', 'deals', 'offers', 'estimates', 'neighborhoods', 'proofmaps', 'lists', 'listentries', 'photos', 'reportevents', 'buybox', 'opplinks', 'attachments', 'activity', 'listtemplates', 'offerproofs', 'proofcards', 'settings', 'placements', 'placementstats', 'gridviews', 'placementtemplates', 'backupevents'];

/** Create the directory if needed and prove it is writable (write, read back, delete a probe file).
 *  Throws with a plain explanation when it is not, so a misconfigured disk fails at startup, not on the first save. */
export function checkWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
    fs.writeFileSync(probe, 'ok', { mode: 0o600 });
    const back = fs.readFileSync(probe, 'utf8');
    fs.unlinkSync(probe);
    if (back !== 'ok') throw new Error('read-back mismatch');
  } catch (e) {
    throw Object.assign(new Error(`Storage directory ${dir} is not writable (${e.code ?? e.message}). Check RG_MAPS_DATA_DIR and the disk mount.`), { code: 'STORE_NOT_WRITABLE' });
  }
}

export function createStore(dir, { durable = false } = {}) {
  checkWritable(dir);
  const cache = new Map();
  const listeners = [];
  const fileFor = (col, id) => path.join(dir, col, `${encodeURIComponent(id)}.json`);
  function load(col) {
    if (!COLLECTIONS.includes(col)) throw Object.assign(new Error(`unknown collection ${col}`), { status: 404 });
    if (cache.has(col)) return cache.get(col);
    const m = new Map();
    const d = path.join(dir, col);
    fs.mkdirSync(d, { recursive: true });
    for (const f of fs.readdirSync(d)) {
      if (!f.endsWith('.json')) continue;
      try { const r = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); if (r && typeof r.id === 'string') m.set(r.id, r); } catch (e) { console.error(`store: skipped unreadable ${col}/${f}: ${e.message}`); }
    }
    cache.set(col, m);
    return m;
  }
  function write(col, rec, by, action) {
    const m = load(col);
    const prev = m.get(rec.id) ?? null;
    const file = fileFor(col, rec.id);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    // Flushed to the disk before the rename, so a crash or power cut leaves the old record or the new one, never a torn file.
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, JSON.stringify(rec)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    m.set(rec.id, rec);
    fs.appendFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), by, col, id: rec.id, action }) + '\n');
    // After the record is safely written: listeners (the Sheets backup queue) never affect the save.
    for (const fn of listeners) { try { fn(col, rec, prev, by, action); } catch (e) { console.error(`store: write listener failed for ${col}: ${e.message}`); } }
    return rec;
  }
  return {
    durable, dir,
    /** Run fn(col, rec, prev, by, action) after every successful write. */
    onWrite(fn) { listeners.push(fn); },
    newId: (prefix) => `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(5).toString('hex')}`,
    validId: (id) => typeof id === 'string' && SAFE_ID.test(id),
    get: (col, id) => load(col).get(id) ?? null,
    list: (col) => [...load(col).values()],
    /** Insert only: fails if the id exists (immutable records such as report versions). */
    insert(col, rec, by) {
      if (!SAFE_ID.test(rec.id)) throw Object.assign(new Error('invalid id'), { status: 400 });
      if (load(col).has(rec.id)) throw Object.assign(new Error('already exists'), { status: 409 });
      return write(col, rec, by, 'insert');
    },
    /** Insert or replace by id; callers keep history inside the record. */
    put(col, rec, by, action = 'put') {
      if (!SAFE_ID.test(rec.id)) throw Object.assign(new Error('invalid id'), { status: 400 });
      return write(col, rec, by, action);
    },
    /** Binary files (uploaded photos) under <dir>/files/<name>; names are server-generated ids. */
    putFile(name, buf) {
      if (!SAFE_ID.test(name)) throw Object.assign(new Error('invalid file name'), { status: 400 });
      const d = path.join(dir, 'files'); fs.mkdirSync(d, { recursive: true });
      const file = path.join(d, name); const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf, { mode: 0o600 }); fs.renameSync(tmp, file);
    },
    readFile(name) { if (!SAFE_ID.test(name)) return null; const file = path.join(dir, 'files', name); return fs.existsSync(file) ? fs.readFileSync(file) : null; },
    /** Append-only activity (report print/download/email requests). */
    event(rec) { fs.appendFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n'); },
  };
}
