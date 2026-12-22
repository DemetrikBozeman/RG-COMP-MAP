// "Subject address" search: any address, on file or not. On-file records are offered first; then
// the configured geocoder (/api/geocode: US Census, then Photon). Staff confirm one candidate.
// Searching never creates a comp; a failed lookup leaves the current subject and comp set alone.
import type { Comp, Dataset, Deal } from './data';

export interface SubjectCandidate {
  kind: 'record' | 'geocode'; label: string; lon: number | null; lat: number | null; zip: string | null;
  provider: 'record' | 'census' | 'photon' | 'saved'; precision: string; inMetro?: boolean; recordId?: string; recordLabel?: string; note?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[.,#]/g, ' ')
  .replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\bdrive\b/g, 'dr').replace(/\broad\b/g, 'rd').replace(/\bcircle\b/g, 'cir')
  .replace(/\bcourt\b/g, 'ct').replace(/\bcove\b/g, 'cv').replace(/\bplace\b/g, 'pl').replace(/\blane\b/g, 'ln').replace(/\bboulevard\b/g, 'blvd')
  .replace(/\bnorth\b/g, 'n').replace(/\bsouth\b/g, 's').replace(/\beast\b/g, 'e').replace(/\bwest\b/g, 'w').replace(/\s+/g, ' ').trim();

/** "1200 N STATE ST, JACKSON, MS, 39202" → "1200 N State St, Jackson, MS 39202". */
export function tidyAddress(s: string) {
  if (s !== s.toUpperCase()) return s.replace(/,\s*,/g, ',');
  const t = s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(N|S|E|W|Ne|Nw|Se|Sw)\b/g, (m) => m.toUpperCase()).replace(/\bMs\b/, 'MS');
  return t.replace(/, MS, (\d{5})/, ', MS $1');
}

/** On-file records whose address matches every token of the query. */
export function recordMatches(data: Dataset, q: string): SubjectCandidate[] {
  const toks = norm(q).split(' ').filter(Boolean);
  if (!toks.length) return [];
  const out: SubjectCandidate[] = [];
  const seen = new Set<string>();
  const push = (id: string, address: string, city: string, zip: string | null, lon: number | null, lat: number | null, src: string) => {
    const text = norm(`${address} ${city} ${zip ?? ''}`);
    if (!toks.every((t) => text.includes(t))) return;
    const key = norm(address) + '|' + norm(city);
    if (seen.has(key)) return; seen.add(key);
    out.push({ kind: 'record', label: `${address}, ${city}${zip ? `, MS ${zip}` : ', MS'}`, lon, lat, zip, provider: 'record', precision: lon == null ? 'needs-review' : 'record', recordId: id, recordLabel: src });
  };
  for (const d of data.deals as Deal[]) push(d.id, d.address, d.city, d.zip, d.lon, d.lat, d.source === 'sample' ? 'RG deal (sample)' : 'RG closing');
  for (const c of data.comps as Comp[]) if (!c.dealId) push(c.id, c.address, c.city ?? '', c.zip, c.lon, c.lat, c.sourceLabel ?? 'Comp');
  return out.slice(0, 5);
}

/** Type-ahead address suggestions (OpenStreetMap street names + the typed house number). Never throws. */
export async function addressSuggest(q: string, signal?: AbortSignal): Promise<{ label: string; zip: string | null; lon?: number | null; lat?: number | null }[]> {
  try {
    const r = await fetch(`/api/geocode/suggest?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', signal });
    if (!r.ok) return [];
    return ((await r.json()).suggestions ?? []) as { label: string; zip: string | null; lon?: number | null; lat?: number | null }[];
  } catch { return []; }
}

export async function geocodeLookup(q: string): Promise<SubjectCandidate[]> {
  const r = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, { credentials: 'same-origin' });
  if (r.status === 401) throw Object.assign(new Error('Sign-in required'), { status: 401 });
  if (!r.ok) throw Object.assign(new Error('Geocoder unavailable'), { unavailable: true });
  const j = await r.json();
  return (j.candidates ?? []).map((c: { label: string; lon: number; lat: number; zip: string | null; provider: 'census' | 'photon'; precision: string; inMetro?: boolean }) => ({
    kind: 'geocode', label: tidyAddress(c.label), lon: c.lon, lat: c.lat, zip: c.zip, provider: c.provider, precision: c.precision, inMetro: c.inMetro,
  }));
}

// ---------------------------------------------------------------- exact-address checks
// A geocoder may "correct" an address to a similar street (1263 Plantation Ct → 1263 Plantation Blvd). A suggestion
// or a typed address is only taken without asking when the result matches it part by part: house number, street
// name, suffix, city and ZIP. Anything else is shown to staff to confirm or to choose another address.
const SUFFIXES = new Set(['st', 'ave', 'blvd', 'dr', 'rd', 'cir', 'ct', 'cv', 'pl', 'ln', 'pkwy', 'hwy', 'ter', 'trl', 'way', 'loop', 'sq', 'row', 'pt', 'xing', 'aly', 'run', 'pass', 'path', 'walk', 'plz', 'ext']);
const SUFFIX_LONG: Record<string, string> = { parkway: 'pkwy', highway: 'hwy', terrace: 'ter', trail: 'trl', alley: 'aly', square: 'sq', point: 'pt', crossing: 'xing', plaza: 'plz', extension: 'ext' };
export interface AddressParts { number: string | null; street: string; suffix: string | null; city: string | null; zip: string | null }
export function addressParts(label: string): AddressParts {
  const parts = label.split(',').map((s) => s.trim()).filter(Boolean);
  const zip = label.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] ?? null;
  const line = norm(parts[0] ?? '').split(' ').map((w) => SUFFIX_LONG[w] ?? w);
  const number = /^\d+[a-z]?$/.test(line[0] ?? '') ? line.shift()! : null;
  const suffix = line.length > 1 && SUFFIXES.has(line[line.length - 1]) ? line.pop()! : null;
  const cityPart = parts.slice(1).find((p) => !/^(ms|mississippi)?\s*(\d{5}(-\d{4})?)?$/i.test(p));
  return { number, street: line.join(' '), suffix, city: cityPart ? norm(cityPart) : null, zip };
}
const SUFFIX_TEXT = (s: string | null) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : 'no suffix');
/** Parts of `got` that differ from what staff chose or typed. Parts staff left out (no city typed) are not compared. */
export function addressMismatch(want: AddressParts, got: AddressParts): string[] {
  const out: string[] = [];
  if (want.number && got.number !== want.number) out.push(`house number ${got.number ?? 'missing'} (not ${want.number})`);
  if (want.street && got.street !== want.street) out.push(`street ${got.street || 'missing'} (not ${want.street})`);
  if (want.suffix ? got.suffix !== want.suffix : false) out.push(`${SUFFIX_TEXT(got.suffix)} (not ${SUFFIX_TEXT(want.suffix)})`);
  if (want.city && got.city && got.city !== want.city) out.push(`city ${got.city} (not ${want.city})`);
  if (want.zip && got.zip && got.zip !== want.zip) out.push(`ZIP ${got.zip} (not ${want.zip})`);
  return out;
}
/** Whether text names a specific address (a house number and a street) worth checking part by part. */
export const isSpecificAddress = (q: string) => { const p = addressParts(q); return !!p.number && !!p.street; };
