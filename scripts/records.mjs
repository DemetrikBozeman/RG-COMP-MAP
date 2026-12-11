// Reads the property-record inputs in data/records/. Property-level columns only.
//   workbook/*.csv       tabs exported from the RG Comp and Offer Map workbook (current values)
//
//   rg-closings.csv      RG's own closed deals (Deal sheet), simple schema
//   packets/*.csv        comp-packet index exports (Atlas, USA Property Hunters, RG observations)
//
// Comp-packet rows are keyed by source + propertyKey(street, city) (see normalize.mjs), so
// re-importing the same CSV, or a newer one, updates a record instead of duplicating it. Each
// distinct (observed date, packet page, file) is kept as a separate observation of the property.
import fs from 'node:fs';
import { propertyKey, slug, normZip } from './normalize.mjs';

export const SOURCES = [
  { id: 'rg', label: 'RG closings', short: 'RG' },
  { id: 'atlas', label: 'Atlas', short: 'AT' },
  { id: 'usaph', label: 'USA Property Hunters', short: 'UP' },
];
const PACKET_SOURCE = { 'atlas': 'atlas', 'usa property hunters': 'usaph', 'rg': 'rg' };

export function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((v) => v.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((v) => v.trim())) rows.push(row);
  const [head, ...body] = rows; const h = head.map((x) => x.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(h.map((k, i) => [k, (r[i] ?? '').trim()])));
}

/** RG closings (simple schema). */
export function readRecords(root) {
  const p = `${root}data/records/rg-closings.csv`;
  if (!fs.existsSync(p)) return [];
  return parseCsv(fs.readFileSync(p, 'utf8')).filter((r) => r.address).map((r) => ({ ...r, source: 'rg' }));
}

/** Geocoder cache keys. */
export const rgQuery = (r) => `${r.address}, ${r.city}, MS ${r.zip}`;
/** Query for a packet record: its map address, with duplex-side suffixes removed. */
export const packetQuery = (rec) => (rec.mapAddress ?? `${rec.street}, ${rec.city}, MS ${rec.zip ?? ''}`).replace(/\s+[A-Za-z0-9]\s+and\s+[A-Za-z0-9](?=,)/, '').replace(/\s+/g, ' ').trim();

const money = (v) => { const s = String(v ?? '').replace(/[$,\s]/g, ''); return s === '' || isNaN(+s) ? null : +s; };
const num = (v) => { const s = String(v ?? '').replace(/,/g, '').trim(); return s === '' || isNaN(+s) ? null : +s; };
const text = (v) => (String(v ?? '').trim() || null);
const driveId = (url) => String(url ?? '').match(/folders\/([\w-]{10,})/)?.[1] ?? null;
const gallery = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter((u) => /^https:\/\//.test(u)) : []; } catch { return []; } };

/** One packet row → normalized observation. Unknown values stay null; nothing is inferred. */
function observation(r, file) {
  return {
    file, observedDate: text(r['observed date']), pdfPage: text(r['pdf page']),
    statusPacket: text(r['status in packet']), statusSite: text(r['status on site']), listingSection: text(r['listing section']),
    prices: {
      packetPosted: money(r['packet posted price']), livePosted: money(r['live posted price']), basis: text(r['price basis']),
      verifiedClosing: money(r['verified closing price']), sellerAgreement: money(r['seller agreement']), buyerDispo: money(r['buyer dispo']),
      reportedContract: money(r['reported contract amount pending reconciliation']), newClosingDate: text(r['new closing date']),
    },
    rent: {
      inPlace: money(r['in-place rent']), projected: money(r['projected rent']), unspecifiedBasis: money(r['rent amount with unspecified basis']),
      stated: text(r['rent / occupancy as stated']),
    },
    type: text(r.type), rehab: text(r.rehab), beds: num(r.beds), baths: num(r.baths), bedsBathsText: text(r['beds/baths']),
    sqft: num(r['sq ft']), floors: num(r.floors), yearBuilt: num(r['year built']), occupancy: text(r.occupancy),
    summary: text(r['listing summary']), conditionNotes: text(r['condition notes']), dataReview: text(r['data review']),
    listingUrl: text(r['listing url']), notes: text(r.notes),
    photos: { found: num(r['photos found']), saved: num(r['photos saved']), coverage: text(r['photo coverage']), gallery: gallery(r['public gallery image urls (json)']) },
    // Private: kept server-side only, never written to public output.
    driveCandidate: { addressFolderId: driveId(r['private drive address folder']), picturesFolderId: driveId(r['private drive pictures folder']), picturesUrl: text(r['private drive pictures folder']), addressUrl: text(r['private drive address folder']) },
  };
}

const TAB_SOURCE = { 'atlas.csv': 'atlas', 'usa-property-hunters.csv': 'usaph', 'rg.csv': 'rg' };
const zip5 = (v) => String(v ?? '').match(/\b(\d{5})\s*$/)?.[1] ?? null;

/**
 * Source rows → { records: Map(id → record), rgObservations, log, files }.
 *
 * Inputs, read in this order (later wins for the record's current values):
 *   packets/*.csv                  comp-packet index exports: historical observations
 *   workbook/{atlas,usa-property-hunters,rg}.csv
 *                                  tabs of the RG Comp and Offer Map workbook: current values
 * workbook/index.csv is used for lookup only (cross-check), never imported.
 *
 * Record ID = source + normalized street + city, so re-imports update, never duplicate.
 * Observation key = observed date | packet page | packet status | site status | packet price |
 * live price. An identical observation seen in two inputs is kept once, with both origins listed.
 */
export function readPackets(root) {
  const records = new Map(); const rgObservations = new Map(); const log = []; const files = [];
  const inputs = [];
  const pdir = `${root}data/records/packets/`;
  if (fs.existsSync(pdir)) for (const f of fs.readdirSync(pdir).filter((f) => f.endsWith('.csv')).sort()) inputs.push({ path: pdir + f, file: `packets/${f}`, kind: 'packet' });
  const wdir = `${root}data/records/workbook/`;
  for (const f of Object.keys(TAB_SOURCE)) if (fs.existsSync(wdir + f)) inputs.push({ path: wdir + f, file: `workbook/${f}`, kind: 'workbook', tabSource: TAB_SOURCE[f] });
  for (const { path, file, kind, tabSource } of inputs) {
    files.push(file);
    for (const r of parseCsv(fs.readFileSync(path, 'utf8'))) {
      const source = PACKET_SOURCE[String(r.source).toLowerCase()] ?? tabSource;
      const street = text(r.property); const city = text(r.city);
      if (!source || !street) { log.push({ type: 'skipped-row', file, property: street, detail: 'unknown source or blank property' }); continue; }
      if (tabSource && source !== tabSource) log.push({ type: 'source-mismatch', file, property: street, detail: `Source column says ${r.source}; tab is ${tabSource}` });
      const key = propertyKey(street, city);
      const obs = { ...observation(r, file), kind, origins: [file] };
      const siteOnly = !obs.statusPacket && !obs.pdfPage;
      obs.siteOnly = siteOnly;
      const obsKey = `${obs.observedDate}|${obs.pdfPage}|${obs.statusPacket}|${obs.statusSite}|${obs.prices.packetPosted}|${obs.prices.livePosted}`;
      // ZIP: keep the raw value; use the ZIP in the same row's map address when the ZIP cell is malformed.
      const zipRaw = r.zip ?? ''; let zip = normZip(zipRaw) || null;
      const mapAddress = text(r['map address']);
      if (zipRaw.trim() && !/^\d{5}$/.test(zipRaw.trim())) {
        const fromMap = zip5(mapAddress);
        if (fromMap) { zip = fromMap; log.push({ type: 'zip-corrected', id: `${source}:${slug(street, city)}`, file, property: street, raw: zipRaw, used: fromMap, detail: `ZIP cell "${zipRaw.replace(/\n/g, '\\n')}" is malformed; the same row's map address gives ${fromMap}.` }); }
        else { zip = null; log.push({ type: 'zip-invalid', file, property: street, raw: zipRaw, detail: 'Malformed ZIP and no ZIP in the map address.' }); }
      }
      if (source === 'rg') {
        const list = rgObservations.get(key) ?? new Map();
        const prev = list.get(obsKey); if (prev) obs.origins = [...new Set([...prev.origins, file])];
        list.set(obsKey, { ...obs, street, city, zip }); rgObservations.set(key, list); continue;
      }
      const id = `${source}:${slug(street, city)}`;
      const rec = records.get(id) ?? { id, source, key, street, city, observations: new Map() };
      const prev = rec.observations.get(obsKey); if (prev) obs.origins = [...new Set([...prev.origins, file])];
      rec.observations.delete(obsKey); rec.observations.set(obsKey, obs); // re-import → replaced (and moved last), never duplicated
      // Current values: the latest input wins (workbook after packet export).
      Object.assign(rec, { zipRaw: text(zipRaw), zip, mapAddress, current: obs, currentFile: file, siteOnly });
      records.set(id, rec);
    }
  }
  for (const rec of records.values()) if (rec.siteOnly) log.push({ type: 'site-only', id: rec.id, property: rec.street, detail: 'Listed on the source website only: no packet status or packet page. Imported with its site status and live price.' });
  const seen = new Set();
  const uniqLog = log.filter((x) => { const k = `${x.type}|${x.id ?? x.property}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { records, rgObservations, log: uniqLog, files, notImported: [] };
}

/** workbook/index.csv rows (lookup only) and workbook/offer-zones.csv (pricing reference only). */
export function readWorkbookExtras(root) {
  const dir = `${root}data/records/workbook/`;
  const read = (f) => (fs.existsSync(dir + f) ? parseCsv(fs.readFileSync(dir + f, 'utf8')) : []);
  const meta = fs.existsSync(dir + 'workbook.json') ? JSON.parse(fs.readFileSync(dir + 'workbook.json', 'utf8')) : null;
  return {
    meta,
    index: read('index.csv'),
    offerZones: read('offer-zones.csv').map((r) => ({ zone: text(r['approximate zone']), cap: text(r['existing screenshot cap']), status: text(r.status), basis: text(r.basis) })).filter((z) => z.zone),
  };
}
