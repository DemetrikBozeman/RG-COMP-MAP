// Subject-address geocoding for signed-in staff: the US Census geocoder first (the import's
// configured provider), then Photon (OpenStreetMap) for addresses Census cannot place. Returns
// every plausible candidate so staff can confirm one; nothing is stored.
const METRO_BBOX = [-90.75, 31.95, -89.75, 32.65];
const cache = new Map();

const metres = (a, b) => Math.hypot((a.lon - b.lon) * 94000, (a.lat - b.lat) * 111000);
const withState = (q) => (/\b(MS|Mississippi)\b/i.test(q) ? q : `${q}, MS`);

async function fetchJson(url, timeoutMs = 8000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'rg-maps/1.0' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

async function census(q) {
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(withState(q).replace(/^(\d+)-\d+/, '$1'))}`;
  const j = await fetchJson(url);
  return (j.result?.addressMatches ?? []).map((m) => ({
    label: m.matchedAddress, lon: +m.coordinates.x.toFixed(6), lat: +m.coordinates.y.toFixed(6),
    zip: m.addressComponents?.zip ?? null, provider: 'census', precision: 'address',
  }));
}

async function photon(q) {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q.replace(/,/g, ' '))}&limit=6&lang=en&bbox=${METRO_BBOX.join(',')}`;
  const j = await fetchJson(url);
  const num = q.match(/^\s*(\d+)/)?.[1] ?? null;
  return (j.features ?? []).map((f) => {
    const p = f.properties; const [lon, lat] = f.geometry.coordinates;
    const exact = !!(num && p.housenumber === num);
    const street = p.street ?? p.name;
    return {
      label: [p.housenumber, street].filter(Boolean).join(' ') + `, ${p.city ?? p.county ?? ''}${p.postcode ? `, MS ${p.postcode}` : ', MS'}`,
      lon: +lon.toFixed(6), lat: +lat.toFixed(6), zip: p.postcode ?? null, provider: 'photon',
      precision: exact ? 'address' : p.type === 'street' ? 'street' : p.type ?? 'place',
    };
  }).filter((c) => !num || c.precision === 'address' || c.precision === 'street');
}

/** → { candidates: [...], tried: [...] }. Throws { unavailable: true } when every provider fails. */
export async function geocodeSubject(qRaw) {
  const q = String(qRaw ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (q.length < 4) return { candidates: [], tried: [] };
  if (cache.has(q)) return cache.get(q);
  const tried = []; let failures = 0; let candidates = [];
  try { candidates = await census(q); tried.push('census'); } catch { failures++; tried.push('census (unavailable)'); }
  if (!candidates.length) {
    try { candidates = await photon(q); tried.push('photon'); } catch { failures++; tried.push('photon (unavailable)'); }
  }
  if (!candidates.length && failures === 2) { const e = new Error('Geocoder unavailable'); e.unavailable = true; throw e; }
  // Collapse duplicates within 60 m.
  const out = [];
  for (const c of candidates) if (!out.some((o) => metres(o, c) < 60)) out.push(c);
  // Jackson-metro candidates first, then by distance from downtown Jackson.
  const inMetro = (c) => c.lon >= METRO_BBOX[0] && c.lon <= METRO_BBOX[2] && c.lat >= METRO_BBOX[1] && c.lat <= METRO_BBOX[3];
  const centre = { lon: -90.18, lat: 32.3 };
  out.sort((a, b) => Number(inMetro(b)) - Number(inMetro(a)) || metres(a, centre) - metres(b, centre));
  for (const c of out) c.inMetro = inMetro(c);
  const result = { candidates: out.slice(0, 6), tried };
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  cache.set(q, result);
  return result;
}
