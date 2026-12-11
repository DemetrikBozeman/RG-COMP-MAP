// Geocodes every address in data/records/*.csv with the US Census geocoder (public, no key)
// and caches the result in data/records/geocode-cache.json so builds stay offline.
import fs from 'node:fs';
import { readRecords } from './records.mjs';

const root = new URL('..', import.meta.url).pathname;
const cachePath = root + 'data/records/geocode-cache.json';
const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};
const key = (r) => `${r.address}, ${r.city}, MS ${r.zip}`;

for (const r of readRecords(root)) {
  const q = key(r); if (cache[q]) continue;
  // Census matches the first house number of a range ("220-22 Eastview St" → 220).
  const one = q.replace(/^(\d+)-\d+/, '$1');
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(one)}`;
  const res = await fetch(url).then((x) => x.json());
  const m = res.result?.addressMatches?.[0];
  if (!m) { console.warn(`no match: ${q}`); cache[q] = null; continue; }
  cache[q] = { lon: +m.coordinates.x.toFixed(6), lat: +m.coordinates.y.toFixed(6), matched: m.matchedAddress, zip: m.addressComponents.zip, precision: 'address-range' };
  console.log(`${q} → ${m.matchedAddress}`);
}
fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2) + '\n');
