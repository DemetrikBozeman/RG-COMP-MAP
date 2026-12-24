// Public Seller Proof Map: address lookups per visitor per day, enforced here (server-side).
// A lookup counts only when it completes (the address was found). Typing never reaches the server, failed lookups
// are free, and looking up the same address again the same day is free. Visitors keep browsing after the limit.
//
// Visitor = a signed, random cookie id (no personal data). When the browser blocks the cookie (e.g. third-party
// cookies in an iframe) the visitor falls back to the IP address. Every IP also has a ceiling of LIMIT × IP_FACTOR
// per day, so clearing cookies does not reset the allowance. Days roll over at midnight Central Time.
// Counts are held in memory: a server restart resets them (acceptable for a daily courtesy limit).
import crypto from 'node:crypto';

export const DEFAULT_LIMIT = 5;
export const IP_FACTOR = 4;
export const VISITOR_COOKIE = 'rg_pv';

/** RG_MAPS_PROOF_LOOKUPS_PER_DAY: 1–5 (default 5; set 3 to lower it). Anything else falls back to 5. */
export function lookupLimit(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= DEFAULT_LIMIT ? n : DEFAULT_LIMIT;
}

const centralDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
export const normQuery = (q) => String(q ?? '').toLowerCase().replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
/** A found address, rounded to ~10 m so the same home looked up twice is the same result. */
export const resultKey = (c) => `${(+c.lon).toFixed(4)},${(+c.lat).toFixed(4)}`;

export function createLookupGate({ limit = DEFAULT_LIMIT, ipFactor = IP_FACTOR, now = () => Date.now() } = {}) {
  let day = centralDay(now());
  const visitors = new Map(); // visitorKey → { results: Set, queries: Map<query, resultKey> }
  const ips = new Map(); // ip → Set<visitorKey|resultKey>
  const roll = () => { const d = centralDay(now()); if (d !== day) { day = d; visitors.clear(); ips.clear(); } };
  const v = (key) => { let x = visitors.get(key); if (!x) { x = { results: new Set(), queries: new Map() }; visitors.set(key, x); } return x; };
  const ipSet = (ip) => { let s = ips.get(ip); if (!s) { s = new Set(); ips.set(ip, s); } return s; };
  const status = (key) => { roll(); const used = visitors.get(key)?.results.size ?? 0; return { limit, used, remaining: Math.max(0, limit - used), day }; };
  return {
    limit, status,
    /** Before geocoding: is this query free (seen today), allowed (under the limit), or blocked? */
    precheck(key, ip, q) {
      roll(); const x = v(key); const nq = normQuery(q);
      if (x.queries.has(nq)) return { ok: true, repeat: true };
      if (x.results.size >= limit) return { ok: false, reason: 'limit' };
      if (ipSet(ip).size >= limit * ipFactor) return { ok: false, reason: 'limit' };
      return { ok: true, repeat: false };
    },
    /** After a completed lookup: count it unless this visitor already found this address today. */
    record(key, ip, q, rk) {
      roll(); const x = v(key); const nq = normQuery(q);
      const repeat = x.results.has(rk);
      if (!repeat) {
        if (x.results.size >= limit || ipSet(ip).size >= limit * ipFactor) return { ok: false, reason: 'limit', ...status(key) };
        x.results.add(rk); ipSet(ip).add(`${key}|${rk}`);
      }
      x.queries.set(nq, rk);
      return { ok: true, repeat, ...status(key) };
    },
  };
}

/** Signed visitor ids: "<random>.<hmac>". Returns the id, or null when missing or tampered with. */
export function visitorIds(secret) {
  const mac = (id) => crypto.createHmac('sha256', secret).update(`pv:${id}`).digest('base64url').slice(0, 22);
  return {
    issue() { const id = crypto.randomBytes(12).toString('base64url'); return { id, value: `${id}.${mac(id)}` }; },
    read(value) {
      const [id, m] = String(value ?? '').split('.');
      if (!id || !m || m.length !== 22) return null;
      const want = mac(id);
      return crypto.timingSafeEqual(Buffer.from(m), Buffer.from(want)) ? id : null;
    },
  };
}
