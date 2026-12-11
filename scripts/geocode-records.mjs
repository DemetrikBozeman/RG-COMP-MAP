// Geocodes RG closings and comp-packet records with the US Census geocoder (public, no key) and
// caches results in data/records/geocode-cache.json so builds stay offline. Existing entries are
// kept; only new addresses are looked up. Each entry records a status:
//   matched     one Census match (or several within 150 m of each other)
//   ambiguous   several matches far apart: no pin is placed until someone resolves it
//   unresolved  no match: record stays searchable, flagged for review
//   needs-review no Census match; Photon (OSM) found the street but not the house: no pin
import fs from 'node:fs';
import { readRecords, readPackets, rgQuery, packetQuery } from './records.mjs';

const root = new URL('..', import.meta.url).pathname;
const cachePath = root + 'data/records/geocode-cache.json';
const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};


const metres = (a, b) => Math.hypot((a.lon - b.lon) * 94000, (a.lat - b.lat) * 111000);

async function lookup(q) {
  const one = q.replace(/^(\d+)-\d+/, '$1'); // Census matches the first number of a range ("220-22" → 220)
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(one)}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url).then((x) => x.json());
      const matches = (res.result?.addressMatches ?? []).map((m) => ({ lon: +m.coordinates.x.toFixed(6), lat: +m.coordinates.y.toFixed(6), matched: m.matchedAddress, zip: m.addressComponents.zip }));
      if (!matches.length) return { status: 'unresolved', query: one };
      const far = matches.some((m) => metres(m, matches[0]) > 150);
      return far ? { status: 'ambiguous', query: one, candidates: matches.slice(0, 5) } : { status: 'matched', query: one, ...matches[0], precision: 'address-range' };
    } catch (e) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
  }
  throw new Error(`Census geocoder unreachable for ${q}`);
}

/** Address variants for a retry: suffix spelled out / abbreviated, range first number, no ZIP. */
function variants(q) {
  const out = new Set();
  const ABBR = { Blvd: 'Boulevard', Dr: 'Drive', St: 'Street', Ave: 'Avenue', Rd: 'Road', Cir: 'Circle', Ct: 'Court', Pl: 'Place', Ln: 'Lane', Cv: 'Cove' };
  const [street, ...rest] = q.split(','); const tail = rest.join(',');
  for (const [a, b] of Object.entries(ABBR)) {
    if (new RegExp(`\\b${a}\\b`).test(street)) out.add(`${street.replace(new RegExp(`\\b${a}\\b`), b)},${tail}`);
    if (new RegExp(`\\b${b}\\b`).test(street)) out.add(`${street.replace(new RegExp(`\\b${b}\\b`), a)},${tail}`);
  }
  out.add(q.replace(/,?\s*MS\s+\d{5}\s*$/, ', MS'));
  out.delete(q);
  return [...out];
}

/** Photon (OpenStreetMap; the app's configured free-text geocoder). A house-number match is a pin;
 *  a street-only match is kept as a review candidate, never as a pin. */
async function photon(q) {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&lang=en&bbox=-90.75,31.95,-89.75,32.65`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url).then((x) => x.json());
      const num = q.match(/^\s*(\d+)/)?.[1];
      const feats = (r.features ?? []).map((f) => ({ lon: +f.geometry.coordinates[0].toFixed(6), lat: +f.geometry.coordinates[1].toFixed(6), house: f.properties.housenumber ?? null, street: f.properties.street ?? f.properties.name, city: f.properties.city, zip: f.properties.postcode ?? null, type: f.properties.type }));
      const exact = feats.filter((f) => f.house && f.house === num);
      if (exact.length) return { status: 'matched', provider: 'photon', ...exact[0], matched: `${exact[0].house} ${exact[0].street}, ${exact[0].city ?? ''} ${exact[0].zip ?? ''}`.trim(), precision: 'osm-address' };
      const streets = feats.filter((f) => f.type === 'street');
      return streets.length ? { status: 'needs-review', provider: 'photon', reason: 'Street found, house number not found', candidates: streets.slice(0, 3) } : null;
    } catch { await new Promise((res) => setTimeout(res, 1500 * (attempt + 1))); }
  }
  return null;
}

// --retry re-checks every address that is not matched yet (variants, then Photon).
const retry = process.argv.includes('--retry');
const queries = [...readRecords(root).map(rgQuery), ...[...readPackets(root).records.values()].map(packetQuery)];
for (const q of queries) {
  if (cache[q] && cache[q].lon && cache[q].status === undefined) { cache[q] = { status: 'matched', ...cache[q] }; continue; } // pre-status cache entries
  if (cache[q] && (cache[q].status === 'matched' || !retry)) continue;
  let c = await lookup(q);
  const tried = [q];
  if (c.status !== 'matched') {
    for (const v of variants(q)) { tried.push(v); const t = await lookup(v); if (t.status === 'matched') { c = { ...t, query: q, via: v }; break; } }
  }
  if (c.status !== 'matched') {
    const p = await photon(q.replace(/,/g, ' ')); tried.push(`photon: ${q}`);
    if (p?.status === 'matched') c = { ...p, query: q };
    else if (p) c = { ...c, ...p, status: c.status === 'ambiguous' ? 'ambiguous' : 'needs-review', query: q };
  }
  cache[q] = { ...c, tried, checkedAt: new Date().toISOString().slice(0, 10) };
  console.log(`${cache[q].status.padEnd(12)} ${q}${c.matched ? ` → ${c.matched}` : c.candidates ? ` → ${c.candidates.map((x) => x.matched ?? `${x.street}, ${x.city ?? ''} ${x.zip ?? ''}`).join(' | ')}` : ''}`);
}
fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2) + '\n');
console.log(Object.values(cache).reduce((a, c) => ({ ...a, [c.status]: (a[c.status] ?? 0) + 1 }), {}));
