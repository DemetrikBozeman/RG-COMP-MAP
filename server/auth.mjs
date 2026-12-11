// Session + credential helpers for RG Maps. Node built-ins only.
import crypto from 'node:crypto';
import fs from 'node:fs';

const b64u = (b) => Buffer.from(b).toString('base64url');

/** Stored as scrypt$<N>$<salt>$<hash>. */
export function hashPassword(password, salt = crypto.randomBytes(16).toString('base64url')) {
  const N = 16384;
  const key = crypto.scryptSync(password.normalize('NFKC'), salt, 32, { N, r: 8, p: 1 });
  return ['scrypt', N, salt, key.toString('base64url')].join('$');
}

export function verifyPassword(password, stored) {
  const [alg, n, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = crypto.scryptSync(password.normalize('NFKC'), salt, want.length, { N: Number(n), r: 8, p: 1 });
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/** Users from a JSON file ([{ email, hash }]) and/or an inline "email:hash,email:hash" list. */
export function loadUsers({ file, inline }) {
  const users = new Map();
  if (file && fs.existsSync(file)) {
    for (const u of JSON.parse(fs.readFileSync(file, 'utf8'))) users.set(u.email.toLowerCase(), u.hash);
  }
  for (const pair of (inline ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const i = pair.indexOf(':');
    if (i > 0) users.set(pair.slice(0, i).toLowerCase(), pair.slice(i + 1));
  }
  return users;
}

/** HMAC-signed, expiring session tokens (stateless). */
export function createSessions(secret, hours) {
  const sign = (body) => crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return {
    issue(email, via) {
      const body = b64u(JSON.stringify({ e: email, v: via, x: Date.now() + hours * 36e5 }));
      return `${body}.${sign(body)}`;
    },
    read(token) {
      if (!token || !token.includes('.')) return null;
      const [body, mac] = token.split('.');
      const want = Buffer.from(sign(body));
      const got = Buffer.from(mac ?? '');
      if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
      try {
        const s = JSON.parse(Buffer.from(body, 'base64url').toString());
        return s.x > Date.now() ? { email: s.e, via: s.v } : null;
      } catch { return null; }
    },
  };
}

/** Fixed-window failed-attempt limiter, keyed by IP and by account. */
export function createLimiter(max = 8, windowMs = 15 * 60e3) {
  const hits = new Map();
  return {
    blocked(key) { const h = hits.get(key); return !!h && h.until > Date.now() && h.n >= max; },
    fail(key) {
      const h = hits.get(key);
      if (!h || h.until < Date.now()) hits.set(key, { n: 1, until: Date.now() + windowMs });
      else h.n++;
    },
    clear(key) { hits.delete(key); },
  };
}
