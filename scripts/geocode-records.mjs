// Geocodes RG closings and comp-packet records with the US Census geocoder (public, no key) and
// caches results in data/records/geocode-cache.json so builds stay offline. Existing entries are
// kept; only new addresses are looked up. Each entry records a status:
//   matched     one Census match (or several within 150 m of each other)
//   ambiguous   several matches far apart: no pin is placed until someone resolves it
//   unresolved  no match: record stays searchable, flagged for review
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

const queries = [...readRecords(root).map(rgQuery), ...[...readPackets(root).records.values()].map(packetQuery)];
for (const q of queries) {
  if (cache[q] && cache[q].status !== undefined) continue;
  if (cache[q] && cache[q].lon) { cache[q] = { status: 'matched', ...cache[q] }; continue; } // pre-status cache entries
  cache[q] = await lookup(q);
  const c = cache[q];
  console.log(`${c.status.padEnd(10)} ${q}${c.matched ? ` → ${c.matched}` : c.candidates ? ` → ${c.candidates.map((x) => x.matched).join(' | ')}` : ''}`);
}
fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2) + '\n');
console.log(Object.values(cache).reduce((a, c) => ({ ...a, [c.status]: (a[c.status] ?? 0) + 1 }), {}));
