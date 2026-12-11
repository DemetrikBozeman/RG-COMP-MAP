// Address normalization shared by the comp importer (record matching keys) and the Drive
// folder matcher. "1910 Deborah Street" and "1910 deborah st." normalize to the same key.

const SUFFIX = {
  street: 'st', str: 'st', drive: 'dr', drv: 'dr', avenue: 'ave', av: 'ave', road: 'rd', circle: 'cir', circ: 'cir',
  cove: 'cv', court: 'ct', lane: 'ln', place: 'pl', boulevard: 'blvd', point: 'pt', trail: 'trl', terrace: 'ter',
  parkway: 'pkwy', highway: 'hwy', square: 'sq', crossing: 'xing', extension: 'ext', heights: 'hts', loop: 'lp',
};
const DIR = { north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw' };
const SUFFIX_SET = new Set(Object.values(SUFFIX).concat(['way', 'run', 'row', 'pass', 'path', 'walk', 'bend']));

export function tokens(street) {
  return String(street).toLowerCase().replace(/&/g, ' and ').replace(/[.,#'’]/g, ' ').replace(/\s+/g, ' ').trim()
    .split(' ').filter(Boolean);
}
/** Abbreviate by position only: pre-direction right after the number, street type and
 *  post-direction at the end. "440 West Lane Drive" → 440 w lane dr; "1021 College South Cove" keeps "south". */
function positional(t) {
  t = [...t];
  if (/^\d/.test(t[0] ?? '') && t.length > 2 && DIR[t[1]]) t[1] = DIR[t[1]];
  let end = t.length - 1;
  if (end > 2 && DIR[t[end]] && (SUFFIX[t[end - 1]] || SUFFIX_SET.has(t[end - 1]))) { t[end] = DIR[t[end]]; end--; }
  if (end > 1 && SUFFIX[t[end]]) t[end] = SUFFIX[t[end]];
  return t;
}

/** Street line → { number, unit, street, suffix, key } */
export function parseStreet(street) {
  const t = tokens(street);
  const number = /^\d+(-\d+)?[a-z]?$/.test(t[0] ?? '') ? t.shift() : '';
  // Explicit unit designators only: "... A and B" (duplex sides), "... unit 2", "... apt b".
  let unit = '';
  const n = t.length;
  if (n >= 4 && t[n - 2] === 'and' && /^[a-z0-9]$/.test(t[n - 1]) && /^[a-z0-9]$/.test(t[n - 3])) {
    unit = `${t[n - 3]}+${t[n - 1]}`; t.splice(n - 3, 3);
  } else if (n >= 3 && ['unit', 'apt', 'ste'].includes(t[n - 2])) {
    unit = t[n - 1]; t.splice(n - 2, 2);
  }
  const p = positional([number, ...t].filter(Boolean)); if (number) p.shift(); t.splice(0, t.length, ...p);
  const suffix = SUFFIX_SET.has(t.at(-1)) ? t.at(-1) : '';
  const name = (suffix ? t.slice(0, -1) : t).join(' ');
  return { number, unit, name, suffix, key: [number, name, suffix, unit && `#${unit}`].filter(Boolean).join(' ') };
}

export const normCity = (c) => String(c ?? '').toLowerCase().replace(/[^a-z]/g, '');
export const normZip = (z) => { const m = String(z ?? '').match(/\b(\d{5})\b/); return m ? m[1] : ''; };

/** Stable matching key for a property: normalized street + city. Documented in data/records/README.md. */
export const propertyKey = (street, city) => `${parseStreet(street).key}|${normCity(city)}`;

/** Readable, stable record id: "atlas:1910-deborah-st-pearl". */
export const slug = (street, city) => `${parseStreet(street).key} ${normCity(city)}`.replace(/[#+]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * How well a folder name matches a record's street. Returns 'exact' (same number, name, suffix and unit),
 * 'loose' (same number and name, suffix missing on one side), or null.
 */
export function streetMatch(a, b) {
  const x = parseStreet(a), y = parseStreet(b);
  if (!x.number || x.number !== y.number || x.name !== y.name) return null;
  if (x.unit !== y.unit) return null;
  if (x.suffix === y.suffix) return 'exact';
  return !x.suffix || !y.suffix ? 'loose' : null;
}
