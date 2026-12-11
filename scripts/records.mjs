// Reads the property-record inputs in data/records/. Property-level columns only.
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
    driveCandidate: { addressFolderId: driveId(r['private drive address folder']), picturesFolderId: driveId(r['private drive pictures folder']) },
  };
}

/**
 * All packet CSVs → { records: Map(id → record), rgObservations, notImported }.
 * A row is a comp-packet record when it has a packet status or page; rows seen only on a
 * source's live site (no packet entry) are reported in notImported, not mapped.
 */
export function readPackets(root) {
  const dir = `${root}data/records/packets/`;
  const records = new Map(); const rgObservations = new Map(); const notImported = [];
  if (!fs.existsSync(dir)) return { records, rgObservations, notImported, files: [] };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort();
  for (const file of files) {
    for (const r of parseCsv(fs.readFileSync(dir + file, 'utf8'))) {
      const source = PACKET_SOURCE[String(r.source).toLowerCase()];
      const street = text(r.property); const city = text(r.city);
      if (!source || !street) { notImported.push({ file, property: street, source: r.source, reason: 'unknown source or blank property' }); continue; }
      const key = propertyKey(street, city);
      const obs = observation(r, file);
      const obsKey = `${obs.observedDate}|${obs.pdfPage}|${obs.statusPacket}|${obs.prices.packetPosted}|${obs.prices.livePosted}`;
      if (source === 'rg') { const list = rgObservations.get(key) ?? new Map(); list.set(obsKey, { ...obs, street, city, zip: normZip(r.zip) || null }); rgObservations.set(key, list); continue; }
      if (!obs.statusPacket && !obs.pdfPage) {
        notImported.push({ file, source, property: street, city, zip: normZip(r.zip) || null, reason: 'Listed on the live site only, not in the comp packet', statusSite: obs.statusSite, livePosted: obs.prices.livePosted, driveCandidate: obs.driveCandidate });
        continue;
      }
      const id = `${source}:${slug(street, city)}`;
      const rec = records.get(id) ?? { id, source, key, street, city, zipRaw: text(r.zip), zip: normZip(r.zip) || null, mapAddress: text(r['map address']), observations: new Map() };
      rec.observations.set(obsKey, obs); // same CSV re-imported → same key → replaced, not duplicated
      records.set(id, rec);
    }
  }
  // The same site-only row in two exports is reported once.
  const seen = new Set();
  const uniq = notImported.filter((x) => { const key = `${x.source}|${propertyKey(x.property ?? '', x.city ?? '')}`; if (seen.has(key)) return false; seen.add(key); return true; });
  return { records, rgObservations, notImported: uniq, files };
}
