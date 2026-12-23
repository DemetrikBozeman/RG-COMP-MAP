// Server-level regression checks for the 2026-12 audit fixes. Starts its own server on a throwaway data
// directory with throwaway accounts (random password, never printed). Nothing touches ./var or real accounts.
//
//   node tests/server-regress.mjs            (after npm run build; uses port 8190)
//
// Covers: Buyer Comp Report pricing (final dispo price as "Sold price", never the purchase price, in the table,
// comp details, download, reopened history version and the email outbox payload), offer counts (Offers Made
// counts only communicated offers, once each), and durable storage (a list, list entry, offer, report and
// report version, and the audit log survive a restart; an unwritable data directory stops startup).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { hashPassword } = await import(pathToFileURL(path.join(repo, 'server/auth.mjs')).href);
const { offerCounts } = await import(pathToFileURL(path.join(repo, 'src/offer-rules.ts')).href); // the app's own rule
const PORT = Number(process.env.TEST_PORT ?? 8190);
const B = `http://127.0.0.1:${PORT}`;
const PASS = crypto.randomBytes(18).toString('base64url');
const STAFF = 'staff-test@rgbuyshomes.test', DISPO = 'dispo-test@rgbuyshomes.test';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rgmaps-regress-'));
const DATA = path.join(work, 'disk'); // stands in for the mounted disk
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RG_MAPS_USERS: [STAFF, DISPO].map((e) => `${e}:${hashPassword(PASS)}`).join(','), RG_MAPS_DISPO_MANAGERS: DISPO,
  RG_MAPS_DATA_DIR: DATA, RG_MAPS_STORE_DURABLE: '1', RG_MAPS_SECRET: crypto.randomBytes(32).toString('hex'), RG_MAPS_EMAIL_PROVIDER: 'outbox', RG_MAPS_SHEET_PROVIDER: 'outbox', RG_MAPS_USERS_FILE: path.join(work, 'none.json') };

let server; let log = '';
async function start(extra = {}) {
  log = '';
  server = spawn(process.execPath, [path.join(repo, 'server/index.mjs')], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80; i++) { if (server.exitCode != null) return false; try { if ((await fetch(`${B}/healthz`)).ok) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); }
  return false;
}
const stop = () => new Promise((r) => { if (!server || server.exitCode != null) return r(); server.once('exit', r); server.kill(); });
const results = []; const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${String(detail).slice(0, 240)}` : ''}`); };
async function login(email) {
  const r = await fetch(`${B}/login`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: B }, body: new URLSearchParams({ email, password: PASS, next: '/map' }) });
  return (r.headers.get('set-cookie') ?? '').split(';')[0];
}
const call = async (cookie, method, p, body) => {
  const r = await fetch(`${B}${p}`, { method, headers: { Cookie: cookie, 'X-RG-Request': '1', Origin: B, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text, headers: r.headers };
};

try {
  check('server starts on a writable durable data directory', await start(), log.split('\n').find((l) => /store:/.test(l)) ?? log.slice(0, 200));
  let staff = await login(STAFF);
  check('the store reports itself durable', (await call(staff, 'GET', '/api/config')).json?.store?.durable === true);

  // ---------------------------------------------------------------- Buyer Comp Report pricing
  const base = { tier: 'medium', arv: null, yearBuilt: 1975, lon: -90.14, lat: 32.38, city: 'Jackson', zip: '39211', sqft: 1400, beds: 3, baths: 2, source: 'rg', sourceLabel: 'RG closing', closeVerified: true, soldDate: '2026-11-20' };
  const rg = { ...base, id: 'TX:REG-1', dealId: 'TX:REG-1', txId: 'REG-1', address: '1301 Plantation Blvd', soldPrice: 95000, dispoPrice: 118000, assignmentFee: 23000, conditionNotes: 'New roof in 2024. Lockbox code 1234.' };
  const legacy = { ...base, id: 'TX:REG-2', dealId: 'TX:REG-2', txId: 'REG-2', address: '1305 Plantation Blvd', soldPrice: 61000, dispoPrice: null, assignmentFee: 9000 };
  const outside = { id: 'atlas-r1', address: '410 Example Ave', city: 'Ridgeland', zip: '39157', sqft: 1200, beds: 3, baths: 2, source: 'atlas', sourceLabel: 'Atlas', price: 105000, observedDate: '2026-12-11', listingUrl: 'https://www.buywithatlas.com/listing/410', lon: -90.12, lat: 32.4 };
  const verifiedSale = { ...outside, id: 'usaph-r1', address: '77 Example Dr', source: 'usaph', sourceLabel: 'USA Property Hunters', price: 99000, closingVerified: true, prices: { verifiedClosing: 98500, newClosingDate: '2026-10-01' } };
  const snapshot = { createdAt: new Date().toISOString(), preparedBy: STAFF, live: true, subject: { label: '1264 Plantation Blvd, Jackson, MS 39211', zip: '39211', lon: -90.143, lat: 32.38, details: { beds: 3 }, tier: 'medium' },
    rows: [{ n: 1, comp: rg, note: 'STAFF NOTE: thin margin', distanceMi: 0.7 }, { n: 2, comp: legacy, distanceMi: 0.8 }, { n: 3, comp: outside, distanceMi: 1.5 }, { n: 4, comp: verifiedSale, distanceMi: 1.6 }] };
  const internalHtml = '<article data-report-mode="internal">internal view</article>';
  const plain = (h) => h.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<img[^>]*>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const priceChecks = (label, h) => {
    const t = plain(h);
    const table = t.split('Side-by-side comparison')[1]?.split('Comp details')[0] ?? '';
    const details = t.split('Comp details')[1] ?? '';
    check(`${label}: comparison table shows $118,000 labelled Sold price`, /\$118,000 Sold price/.test(table), table.slice(0, 200));
    check(`${label}: comp details show "Sold price: $118,000"`, /1\. 1301 Plantation Blvd Sold price: \$118,000/.test(details), details.slice(0, 160));
    check(`${label}: legacy closing without a dispo price says "Sold price unavailable" (table and details)`, /Sold price unavailable/.test(table) && /1305 Plantation Blvd Price: Sold price unavailable/.test(details));
    check(`${label}: never the purchase price, assignment fee or the word purchase`, !/\$95,000|\$61,000|\$23,000|\$9,000|purchase price|assignment/i.test(t));
    check(`${label}: outside asking price and verified sale stay labelled`, /\$105,000 Asking price/.test(table) && /\$98,500 Confirmed sale price/.test(table));
    check(`${label}: no links, source names, staff notes or access codes`, !/https?:\/\/|href=|Atlas|USA Property Hunters|STAFF NOTE|Lockbox|1234/.test(h.replace(/src="data:[^"]*"/g, '')));
  };
  const prev = await call(staff, 'POST', '/api/reports/buyer-preview', { snapshot });
  check('buyer preview renders', prev.status === 200, prev.json?.error);
  priceChecks('preview', prev.json?.html ?? '');
  check('preview flags the confirmed closing with no dispo price for staff review', JSON.stringify(prev.json?.review ?? []).includes('1305 Plantation Blvd'), JSON.stringify(prev.json?.review));
  const save = await call(staff, 'POST', '/api/reports', { snapshot, internalHtml, title: 'regress' });
  check('report saved', save.status === 201, save.json?.error);
  const rid = save.json?.id;
  const dl = await call(staff, 'GET', `/api/reports/${rid}/download`);
  check('download is the buyer copy file', dl.status === 200 && /attachment; filename="buyer-comp-report-/.test(dl.headers.get('content-disposition') ?? ''), dl.headers.get('content-disposition'));
  priceChecks('downloaded file', dl.text);
  const v2 = await call(staff, 'POST', '/api/reports', { snapshot, internalHtml, title: 'regress v2', parentId: rid });
  check('report version 2 saved in the same family', v2.status === 201 && v2.json?.version === 2, JSON.stringify(v2.json).slice(0, 120));
  const reopened = await call(staff, 'GET', `/api/reports/${rid}`);
  check('reopened v1 lists both versions', reopened.json?.versions?.length === 2);
  priceChecks('reopened history version', reopened.json?.external?.html ?? '');
  check('internal view kept for staff in the app (snapshot keeps purchase price, fee and notes)', reopened.json?.snapshot?.rows?.[0]?.comp?.soldPrice === 95000 && reopened.json?.internalHtml === internalHtml);
  const em = await call(staff, 'POST', `/api/reports/${rid}/send`, { to: 'buyer@example.test', subject: 'Comps (test)' });
  check('email written to the test outbox', em.status === 200 && em.json?.status === 'written-to-outbox', JSON.stringify(em.json).slice(0, 160));
  const outbox = path.join(DATA, 'outbox'); const msgs = fs.existsSync(outbox) ? fs.readdirSync(outbox).map((f) => fs.readFileSync(path.join(outbox, f), 'utf8')) : [];
  const payload = msgs.join('\n');
  check('email payload: body and attachment carry $118,000 Sold price and no purchase price', payload.includes('$118,000') && payload.includes('Sold price') && !payload.includes('$95,000') && !/purchase price/i.test(payload), `${msgs.length} message(s)`);

  // ---------------------------------------------------------------- Offer counts
  const mk = (status, amount, address) => call(staff, 'POST', '/api/offers', { status, amount, address, zip: '39211', lon: -90.14, lat: 32.38 });
  const o = {};
  for (const [st, a, addr] of [['draft', 50000, '1 Draft St'], ['recorded', 51000, '2 Recorded St'], ['sent', 52000, '3 Sent St'], ['declined', 40000, '4 Declined St']]) o[st] = (await mk(st, a, addr)).json;
  let offers = (await call(staff, 'GET', '/api/store/offers')).json ?? [];
  let c = offerCounts(offers);
  check('audit fixture: 1 draft, 1 recorded-not-sent, 1 sent, 1 declined (never sent) → Offers Made 1, all 4 in the log', c.made === 1 && c.total === 4 && c.drafts === 1 && c.notSent === 3, JSON.stringify(c));
  const verbal = await call(staff, 'POST', '/api/offers', { status: 'sent', channel: 'verbal', amount: 47000, address: '5 Verbal St', zip: '39211', note: 'verbal offer at the walkthrough' });
  check('a logged verbal offer is stamped as communicated', verbal.status === 201 || verbal.status === 200 ? !!verbal.json?.sentAt && verbal.json?.channel === 'verbal' : false, JSON.stringify(verbal.json).slice(0, 160));
  const relink = await call(staff, 'POST', `/api/offers/${o.draft.id}`, { leadRef: 'LEAD-1' });
  check('adding a link to a draft keeps it a draft (no status reset, not counted)', relink.json?.status === 'draft' && !relink.json?.sentAt, JSON.stringify(relink.json?.status));
  const countered = await call(staff, 'POST', `/api/offers/${o.sent.id}`, { status: 'countered', amount: 54000 });
  const declinedLater = await call(staff, 'POST', `/api/offers/${o.sent.id}`, { status: 'declined' });
  await call(staff, 'POST', `/api/offers/${o.sent.id}`, { status: 'declined' }); // a repeat changes nothing
  offers = (await call(staff, 'GET', '/api/store/offers')).json ?? []; c = offerCounts(offers);
  const sentRec = offers.find((x) => x.id === o.sent.id);
  check('a sent offer keeps its send history through countered → declined and is counted once', countered.status === 200 && declinedLater.status === 200 && !!sentRec?.sentAt && c.made === 2, JSON.stringify({ made: c.made, sentAt: sentRec?.sentAt, status: sentRec?.status }));
  const promote = await call(staff, 'POST', `/api/offers/${o.recorded.id}`, { status: 'sent' });
  offers = (await call(staff, 'GET', '/api/store/offers')).json ?? []; c = offerCounts(offers);
  check('marking a recorded offer as sent adds it to Offers Made', promote.status === 200 && c.made === 3, JSON.stringify(c));

  // ---------------------------------------------------------------- persistence across restart
  const L = (await call(staff, 'POST', '/api/lists', { name: 'Persistence (test)', kind: 'team' })).json;
  const E = (await call(staff, 'POST', '/api/listentries', { listId: L.id, property: { address: '1264 Plantation Blvd, Jackson, MS 39211', zip: '39211', lon: -90.1433, lat: 32.3796, details: {} }, notes: 'restart test' })).json;
  // Repair assessment (Generate Offer Estimate → Condition & Repairs): saved against the shared property id, sanitized.
  const pid = E.entry?.propertyId;
  const repairs = { book: 'rg-test-2026-12-22', bookStatus: 'test', tier: 'light', suggested: 'heavy', kept: { tier: 'light', suggested: 'heavy' }, sqft: 1200, sqftEstimated: true, baths: 1, notes: 'Ask about roof age (test)', overall: 'Fair',
    items: [{ id: 'roof', scope: 'replace', qty: null, status: 'known', price: [450, 650], unit: 'roofsq', ref: 'RG-REPAIR.ROOF.REPLACE' }, { id: 'exterior', scope: 'siding', qty: 900, status: 'known', price: null, unit: 'sqft' }, { id: 'bad', scope: 'x', qty: -5, status: 'weird', price: ['a', 1], unit: 'parsec' }],
    range: { low: 19200, high: 27200 }, itemized: { low: 7200, high: 10400 }, basis: 'allowance+items', rule: { perSqft: [10, 14], min: [12000, 16000], scale: true, covers: ['paint:interior'] }, opportunityId: 'OPP-TEST-1' };
  const ar = await call(staff, 'POST', `/api/properties/${encodeURIComponent(pid)}/assessment`, { facts: { sqft: 1200, baths: 1 }, condition: { overall: 'Fair', rehab: 'light', level: 'light', repairs: ['Roof', 'Exterior'], notes: 'Ask about roof age (test)' }, repairs, step: 2, final: false });
  const ra = ar.json?.assessment?.repairs;
  check('repair assessment draft saved on the shared property (tier, suggestion, kept, items with prices, notes, range, book)', ar.status === 200 && ra?.tier === 'light' && ra.suggested === 'heavy' && ra.kept?.tier === 'light' && ra.items[0].price?.[1] === 650 && ra.items[1].price === null && ra.items[1].qty === 900 && ra.range?.high === 27200 && ra.book === 'rg-test-2026-12-22' && ra.opportunityId === 'OPP-TEST-1' && ar.json.assessment.condition.level === 'light', JSON.stringify(ra).slice(0, 200));
  check('bad repair values are cleaned (negative quantity, bad price, unknown unit and status)', ra?.items[2]?.qty === null && ra.items[2].price === null && !('unit' in ra.items[2]) && ra.items[2].status === 'known');
  const finBody = { facts: { sqft: 1200, baths: 1 }, condition: { overall: 'Fair', rehab: 'light', level: 'updating', repairs: [], notes: '' }, repairs: { ...repairs, tier: 'updating' }, step: 3, final: true };
  const blocked = await call(staff, 'POST', `/api/properties/${encodeURIComponent(pid)}/assessment`, finBody);
  check('a final save is refused while the known work points to a different rehab level and nothing was decided', blocked.status === 409, String(blocked.status));
  const fin = await call(staff, 'POST', `/api/properties/${encodeURIComponent(pid)}/assessment`, { ...finBody, repairs: { ...finBody.repairs, decision: { choice: 'kept', selected: 'updating', recommended: 'heavy', reason: 'Roof replaced last year per seller (test)' } } });
  check('saving the assessment keeps the repair level (Light Updating) and stamps savedAt; zone tier stays Light', fin.status === 200 && fin.json.condition.level === 'updating' && fin.json.condition.rehab === 'light' && fin.json.work?.tier === 'light' && !!fin.json.assessment.repairs.savedAt, JSON.stringify(fin.json?.condition));
  const before = { pid, list: L.id, entry: E.entry?.id, offers: offers.length, report: rid, v2: v2.json?.id, audit: fs.readFileSync(path.join(DATA, 'audit.jsonl'), 'utf8').trim().split('\n').length };
  await stop();
  check('restart on the same disk', await start());
  staff = await login(STAFF);
  const lists = (await call(staff, 'GET', '/api/store/lists')).json ?? []; const entries = (await call(staff, 'GET', '/api/store/listentries')).json ?? [];
  const offers2 = (await call(staff, 'GET', '/api/store/offers')).json ?? []; const r1 = await call(staff, 'GET', `/api/reports/${rid}`);
  check('after restart: saved list and its entry', lists.some((x) => x.id === before.list) && entries.some((x) => x.id === before.entry));
  check('after restart: every offer, with its history', offers2.length === before.offers && offers2.find((x) => x.id === o.sent.id)?.sentAt === sentRec.sentAt);
  const props2 = (await call(staff, 'GET', '/api/store/properties')).json ?? [];
  check('after restart: repair assessment with its saved pricing', props2.find((p) => p.id === before.pid)?.assessment?.repairs?.items?.[0]?.price?.[0] === 450);
  check('after restart: report and report version 2', r1.status === 200 && r1.json?.versions?.length === 2 && r1.json.versions.some((x) => x.id === before.v2));
  const auditAfter = fs.readFileSync(path.join(DATA, 'audit.jsonl'), 'utf8').trim().split('\n');
  check('after restart: audit history kept (append-only log)', auditAfter.length >= before.audit && auditAfter.some((l) => l.includes(before.list)), `${before.audit} → ${auditAfter.length} entries`);
  await stop();

  // ---------------------------------------------------------------- misconfigured disk stops startup
  const notDir = path.join(work, 'not-a-dir'); fs.writeFileSync(notDir, 'x');
  const okBad = await start({ RG_MAPS_DATA_DIR: path.join(notDir, 'sub') });
  check('an unwritable data directory stops startup with a plain message', !okBad && /not writable/i.test(log), log.trim().split('\n').pop());
  await stop();
  const okInside = await start({ NODE_ENV: 'production', RG_MAPS_DATA_DIR: path.join(repo, 'var-regress-should-not-exist') });
  check('production refuses a "durable" store inside the app directory', !okInside && /inside the app directory/.test(log), log.trim().split('\n').pop());
  await stop();
} catch (e) { check('no unexpected error', false, e.stack); } finally {
  await stop(); fs.rmSync(work, { recursive: true, force: true });
  const pass = results.filter(Boolean).length; console.log(`\n${pass}/${results.length} passed`); process.exit(pass === results.length ? 0 : 1);
}
