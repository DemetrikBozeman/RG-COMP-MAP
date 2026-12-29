// Server checks for Seller Deal Map placement templates and Duplicate placement.
// A template is a named size + embed mode + CTA setup with no page, embed URL or activity; registering from one makes an
// ordinary placement with its own id. A duplicate copies another placement's settings to a new placement that must go on a
// different page (same page = same URL after ignoring case, www., trailing slash, #fragment and utm_/click-id parameters).
// Own server on a throwaway data directory and throwaway accounts (random password, never printed); example.com pages only.
//
//   node tests/placement-templates.mjs     (uses port 8195; no network needed)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { hashPassword } = await imp('server/auth.mjs');
const { normalizePageUrl, cleanTemplate, cleanPlacement } = await imp('server/placements.mjs');
const PORT = Number(process.env.TEST_PORT ?? 8195);
const B = `http://127.0.0.1:${PORT}`;
const PASS = crypto.randomBytes(18).toString('base64url');
const PUB = 'publisher-test@rgbuyshomes.test', STAFF = 'staff-test@rgbuyshomes.test';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rgmaps-pltpl-'));
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RG_MAPS_USERS: [PUB, STAFF].map((e) => `${e}:${hashPassword(PASS)}`).join(','), RG_MAPS_PROOF_PUBLISHERS: PUB, RG_MAPS_ADMINS: '', RG_MAPS_APPROVERS: '',
  RG_MAPS_DATA_DIR: path.join(work, 'disk'), RG_MAPS_STORE_DURABLE: '1', RG_MAPS_SECRET: crypto.randomBytes(32).toString('hex'), RG_MAPS_EMAIL_PROVIDER: 'outbox', RG_MAPS_SHEET_PROVIDER: 'outbox', RG_MAPS_CRM_PROVIDER: 'fixture', RG_MAPS_USERS_FILE: path.join(work, 'none.json') };

let server;
async function start() {
  server = spawn(process.execPath, [path.join(repo, 'server/index.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (let i = 0; i < 80; i++) { if (server.exitCode != null) return false; try { if ((await fetch(`${B}/healthz`)).ok) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); }
  return false;
}
const stop = () => new Promise((r) => { if (!server || server.exitCode != null) return r(); server.once('exit', r); server.kill(); });
const results = []; const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${String(detail).slice(0, 260)}` : ''}`); };
async function login(email) {
  const r = await fetch(`${B}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: B }, body: new URLSearchParams({ email, password: PASS, next: '/map' }) });
  return (r.headers.get('set-cookie') ?? '').split(';')[0];
}
const call = async (cookie, method, p, body) => {
  const r = await fetch(`${B}${p}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), 'X-RG-Request': '1', Origin: B, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text };
};

try {
  // ---------------------------------------------------------------- rules
  const same = (a, b) => normalizePageUrl(a) === normalizePageUrl(b);
  check('same page: case, www., trailing slash, fragment, utm_ and click ids ignored', same('https://www.Example.com/sold-homes/', 'https://example.com/sold-homes?utm_source=fb&gclid=1#map'));
  check('same page: query order ignored', same('https://example.com/p?a=1&b=2', 'https://example.com/p?b=2&a=1'));
  check('different page: another path or a meaningful query', !same('https://example.com/sold-homes', 'https://example.com/sell-fast') && !same('https://example.com/p?step=1', 'https://example.com/p?step=2'));
  const t = cleanTemplate({ name: 'Compact Funnel · CTA Above', width: '100%', height: 480, mode: 'fixed', cta: { enabled: true, label: 'See My Offer', url: 'https://funnel.example.com/offer', position: 'above' }, pageUrl: 'https://x.example.com' });
  check('template keeps size, mode and CTA, never a page', !Object.keys(t.fields).length && t.value.mode === 'fixed' && t.value.height === 480 && t.value.cta.position === 'above' && !('pageUrl' in t.value));
  check('template validates like a placement', Object.keys(cleanTemplate({ name: '', width: '5000px', height: 100, cta: { enabled: true } }).fields).sort().join() === 'ctaLabel,ctaUrl,height,name,width');
  check('placement embed mode defaults to responsive and keeps a saved one', cleanPlacement({ name: 'a', kind: 'website', pageUrl: 'https://example.com', height: 640 }).value.mode === 'responsive' && cleanPlacement({ name: 'a', kind: 'website', pageUrl: 'https://example.com', height: 640 }, { mode: 'fixed', cta: {} }).value.mode === 'fixed');

  check('server starts', await start());
  const pub = await login(PUB), staff = await login(STAFF);
  check('test accounts sign in', pub && staff);
  // ---------------------------------------------------------------- templates
  const T = { name: 'Website · Get My Offer', width: '100%', height: 700, mode: 'responsive', cta: { enabled: true, label: 'Get My Offer', url: 'https://www.example.com/get-offer', position: 'above' } };
  check('only publishers save templates', (await call(staff, 'POST', '/api/placementtemplates', T)).status === 403);
  const t1 = await call(pub, 'POST', '/api/placementtemplates', T);
  check('publisher saves a template', t1.status === 201 && /^PLT-/.test(t1.json.id) && t1.json.height === 700 && t1.json.history.length === 1);
  const t2 = await call(pub, 'POST', '/api/placementtemplates', { ...T, name: 'website · get my offer' });
  check('duplicate template name refused with a field message', t2.status === 409 && /already exists/.test(t2.json?.fields?.name ?? ''));
  const bad = await call(pub, 'POST', '/api/placementtemplates', { name: 'Bad', width: '100%', height: 10 });
  check('invalid template refused with field messages', bad.status === 422 && !!bad.json?.fields?.height);
  const list = await call(staff, 'GET', '/api/placements');
  check('staff see templates in the placements list', list.json.templates.length === 1 && list.json.placements.length === 0);
  // register from the template (the person confirms size and CTA in the preview, then enters the page)
  const p1 = await call(pub, 'POST', '/api/placements', { ...T, name: 'Website homepage', kind: 'website', pageUrl: 'https://www.example.com/sold-homes', height: 720, fromTemplate: t1.json.id });
  check('placement registered from a template gets its own id and the confirmed size', p1.status === 201 && /^PLC-/.test(p1.json.id) && p1.json.fromTemplate === t1.json.id && p1.json.height === 720 && p1.json.mode === 'responsive');
  check('…the template is unchanged and has no activity', (await call(pub, 'GET', '/api/placementtemplates')).json[0].height === 700 && !('stats' in t1.json));
  // ---------------------------------------------------------------- duplicate
  const d0 = await call(pub, 'POST', '/api/placements', { ...p1.json, name: 'Copy', pageUrl: 'https://EXAMPLE.com/sold-homes/#top', duplicateOf: p1.json.id });
  check('duplicate on the same page refused', d0.status === 422 && /same page as “Website homepage”/.test(d0.json?.fields?.pageUrl ?? ''));
  check('duplicate of an unknown placement refused', (await call(pub, 'POST', '/api/placements', { ...T, name: 'x', kind: 'website', pageUrl: 'https://example.com/a', duplicateOf: 'PLC-NOPE0000' })).status === 404);
  const d1 = await call(pub, 'POST', '/api/placements', { name: 'Website · Sell fast page', kind: p1.json.kind, pageUrl: 'https://www.example.com/sell-fast', width: p1.json.width, height: p1.json.height, mode: p1.json.mode, cta: p1.json.cta, duplicateOf: p1.json.id });
  check('duplicate on another page registered with its own id', d1.status === 201 && d1.json.id !== p1.json.id && d1.json.duplicateOf === p1.json.id && d1.json.active === true && d1.json.stats.all.load === 0);
  check('…same size, mode and CTA', d1.json.height === 720 && d1.json.mode === 'responsive' && JSON.stringify(d1.json.cta) === JSON.stringify(p1.json.cta));
  const cfg = async (id) => (await call(null, 'GET', `/api/public/proof-config?placement=${id}`)).json.placement;
  check('both embeds work', (await cfg(p1.json.id)).active && (await cfg(d1.json.id)).active && (await cfg(d1.json.id)).height === 720);
  await call(pub, 'POST', `/api/placements/${d1.json.id}`, { ...d1.json, cta: { ...d1.json.cta, label: 'Sell Fast' } });
  await call(pub, 'POST', `/api/placements/${d1.json.id}/active`, { active: false });
  check('editing and deactivating the copy leaves the original', (await cfg(p1.json.id)).active === true && (await cfg(p1.json.id)).cta.label === 'Get My Offer' && (await cfg(d1.json.id)).active === false);
  const orig = (await call(pub, 'GET', '/api/placements')).json.placements.find((x) => x.id === p1.json.id);
  check('original history untouched', orig.history.map((h) => h.action).join() === 'create' && orig.updatedAt === p1.json.updatedAt);
  check('changing the embed mode is a recorded edit', (await call(pub, 'POST', `/api/placements/${p1.json.id}`, { ...orig, mode: 'fixed' })).json.history.at(-1).data.mode?.to === 'fixed');
  // ---------------------------------------------------------------- template edit, delete, restart
  const te = await call(pub, 'POST', `/api/placementtemplates/${t1.json.id}`, { ...T, height: 640 });
  check('publisher edits a template', te.status === 200 && te.json.height === 640);
  await stop(); check('server restarts', await start());
  const pubB = await login(PUB);
  check('templates survive a restart', (await call(pubB, 'GET', '/api/placementtemplates')).json[0]?.height === 640);
  const del = await call(pubB, 'POST', `/api/placementtemplates/${t1.json.id}/delete`, {});
  check('publisher deletes a template; placements made from it stay', del.status === 200 && (await call(pubB, 'GET', '/api/placements')).json.templates.length === 0 && (await cfg(p1.json.id)).active === true);
  check('a deleted template cannot be edited', (await call(pubB, 'POST', `/api/placementtemplates/${t1.json.id}`, T)).status === 404);
} catch (e) {
  check('run completed', false, e.stack);
} finally {
  await stop();
  fs.rmSync(work, { recursive: true, force: true });
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
