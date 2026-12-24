// Server checks for the staff workflows added 2026-12-22: property photos (no company logos), Comp Report History tabs,
// the rehab-level decision and buyer condition note, seller offer proofs, and Seller Proof Map publishing.
// Starts its own server on a throwaway data directory with throwaway accounts (random password, never printed).
//
//   node tests/staff-workflows.mjs            (uses port 8191; no network needed)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { hashPassword } = await imp('server/auth.mjs');
const { isPropertyPhoto, propertyPhotos, NO_PHOTO_TEXT } = await imp('server/photo-rules.mjs');
const { approxPin, checkLabel, PUBLIC_FIELDS } = await imp('server/proof-cards.mjs');
const PORT = Number(process.env.TEST_PORT ?? 8191);
const B = `http://127.0.0.1:${PORT}`;
const PASS = crypto.randomBytes(18).toString('base64url');
const STAFF = 'staff-test@rgbuyshomes.test', DISPO = 'dispo-test@rgbuyshomes.test', PUB = 'publisher-test@rgbuyshomes.test';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rgmaps-workflows-'));
const DATA = path.join(work, 'disk');
const HOOK = crypto.randomBytes(24).toString('hex');
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RG_MAPS_USERS: [STAFF, DISPO, PUB].map((e) => `${e}:${hashPassword(PASS)}`).join(','), RG_MAPS_DISPO_MANAGERS: DISPO, RG_MAPS_PROOF_PUBLISHERS: PUB,
  RG_MAPS_DATA_DIR: DATA, RG_MAPS_STORE_DURABLE: '1', RG_MAPS_SECRET: crypto.randomBytes(32).toString('hex'), RG_MAPS_EMAIL_PROVIDER: 'outbox', RG_MAPS_SHEET_PROVIDER: 'outbox', RG_MAPS_HOOK_SECRET: HOOK, RG_MAPS_USERS_FILE: path.join(work, 'none.json') };
delete env.RG_MAPS_OFFER_TEMPLATES_APPROVED;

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
const call = async (cookie, method, p, body, headers = {}) => {
  const raw = body instanceof Uint8Array;
  const r = await fetch(`${B}${p}`, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), 'X-RG-Request': '1', Origin: B, ...(body !== undefined && !raw ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, json, text, headers: r.headers };
};
const LOGO = 'https://static.wixstatic.com/media/80806b_cc86ab4a49574476b861f3b184f78b68~mv2.png';
const REAL = 'https://static.wixstatic.com/media/80806b_a19be734d7894389a0d52f7c3599befe~mv2.png';

try {
  // ---------------------------------------------------------------- 1. photos: company logo is never a property photo
  check('photo rule: the Atlas logo is not a property photo; real listing photos are', !isPropertyPhoto(LOGO) && !isPropertyPhoto(`${LOGO}/v1/fit/w_640,h_480,q_75/photo.jpg`) && isPropertyPhoto(REAL) && propertyPhotos([LOGO, REAL]).join() === REAL);
  const live = JSON.parse(fs.readFileSync(path.join(repo, 'data/live/comps.json'), 'utf8')); const comps = Array.isArray(live) ? live : live.comps;
  const logoComps = comps.filter((c) => (c.photos?.gallery ?? []).some((u) => !isPropertyPhoto(u)));
  check('live data: the listings that used the logo end up with no photo (placeholder), real galleries untouched', logoComps.length > 0 && logoComps.every((c) => propertyPhotos(c.photos.gallery).length === 0) && comps.filter((c) => c.photos?.gallery?.length && !logoComps.includes(c)).every((c) => propertyPhotos(c.photos.gallery).length === c.photos.gallery.length), `${logoComps.length} listings`);

  check('server starts', await start(), log.slice(0, 200));
  const staff = await login(STAFF), dispo = await login(DISPO), pub = await login(PUB);
  const cfg = (await call(staff, 'GET', '/api/config')).json;
  check('roles: staff is not a Seller Proof publisher; the publisher is', cfg.roles.proofPublisher === false && (await call(pub, 'GET', '/api/config')).json.roles.proofPublisher === true);
  check('offer proofs: templates pending approval, SMS not connected', cfg.offerProofs.templatesApproved === false && cfg.offerProofs.sms.configured === false && /draft/.test(cfg.offerProofs.templateVersion));

  // ---------------------------------------------------------------- branding
  const loginHtml = await (await fetch(`${B}/login`)).text();
  check('login page shows the RG logo (white on dark, black on light) and the favicon', /rg-logo-white\.png/.test(loginHtml) && /rg-logo-black\.png/.test(loginHtml) && /favicon/.test(loginHtml) && /prefers-color-scheme: light/.test(loginHtml));
  const fav = await fetch(`${B}/favicon.ico`); const fav32 = await fetch(`${B}/brand/favicon-32.png`);
  check('favicon files are served', fav.ok && fav32.ok && (fav32.headers.get('content-type') ?? '').includes('png'), `${fav.status} ${fav32.status}`);

  // ---------------------------------------------------------------- property + assessment decision + buyer note
  const prop = (await call(staff, 'POST', '/api/properties', { address: '1264 Plantation Blvd, Jackson, MS 39211', zip: '39211', lon: -90.143, lat: 32.38, details: { beds: 3, baths: 2, sqft: 1400 } })).json;
  const repairs = (extra) => ({ book: 'rg-test-2026-12-22', bookStatus: 'test', tier: 'light', suggested: 'heavy', sqft: 1400, baths: 2, items: [{ id: 'roof', scope: 'replace', qty: null, status: 'known' }, { id: 'foundation', scope: 'repair', qty: null, status: 'known' }], notes: 'Seller says the roof leaks. Lockbox 4421.', overall: 'Fair', ...extra });
  const facts = { propertyType: 'Single family', beds: 3, baths: 2, sqft: 1400, yearBuilt: 1965, occupancy: 'Vacant' };
  const cond = { overall: 'Fair', rehab: 'light', level: 'light', repairs: ['Roof', 'Foundation'], notes: '' };
  const blocked = await call(staff, 'POST', `/api/properties/${prop.id}/assessment`, { facts, condition: cond, repairs: repairs({}), step: 3, final: true });
  check('saving with an unresolved rehab recommendation is refused', blocked.status === 409 && /points to heavy/.test(blocked.json?.error ?? ''), blocked.json?.error);
  const noReason = await call(staff, 'POST', `/api/properties/${prop.id}/assessment`, { facts, condition: cond, repairs: repairs({ decision: { selected: 'light', recommended: 'heavy', choice: 'kept', reason: '  ', evidence: ['2 major systems'], sig: 'heavy|foundation:repair,roof:replace|2' } }), step: 2, final: false });
  check('keeping the selected level needs a reason', noReason.status === 400 && /Explain why/.test(noReason.json?.error ?? ''), noReason.json?.error);
  const kept = await call(staff, 'POST', `/api/properties/${prop.id}/assessment`, { facts, condition: cond, step: 3, final: true, repairs: repairs({
    decision: { selected: 'light', recommended: 'heavy', choice: 'kept', reason: 'Roof and foundation are covered by a pending insurance claim.', evidence: ['2 major systems: roof (replace) and foundation (repair).'], sig: 'heavy|foundation:repair,roof:replace|2', by: 'spoofed@x', at: '2000-01-01' },
    dismissed: { recommended: 'heavy', sig: 'heavy|foundation:repair,roof:replace|2' },
    buyerNote: { text: 'Roof needs replacement and the foundation needs repair. See https://example.com. Call 601-555-0100.', reviewed: false } }) });
  const d = kept.json?.assessment?.repairs?.decision;
  check('kept decision saved with reason, evidence, staff member and server timestamp (not the request’s)', kept.status === 200 && d?.choice === 'kept' && d.reason && d.evidence.length === 1 && d.by === STAFF && d.at > '2026' && kept.json.assessment.repairs.decisions.length === 1, JSON.stringify(d));
  check('“don’t show again” is scoped to this recommendation and evidence', kept.json?.assessment?.repairs?.dismissed?.sig === 'heavy|foundation:repair,roof:replace|2' && kept.json.assessment.repairs.dismissed.by === STAFF);
  // buyer note: unreviewed → not in the buyer copy
  const snap = { createdAt: new Date().toISOString(), live: true, subject: { label: prop.address, zip: '39211', lon: prop.lon, lat: prop.lat, propertyId: prop.id, details: { beds: 3 }, tier: 'light', buyerNote: { text: 'Injected by the browser', reviewed: true } },
    rows: [{ n: 1, distanceMi: 0.4, comp: { id: 'atlas:logo-only', address: '101 Lakeside Dr', city: 'Brandon', zip: '39042', source: 'atlas', sourceLabel: 'Atlas', price: 99000, observedDate: '2026-12-01', photos: { gallery: [LOGO] }, beds: 3, baths: 2, sqft: 1300 } }] };
  let prev = await call(staff, 'POST', '/api/reports/buyer-preview', { snapshot: snap });
  check('buyer copy: a listing whose only image was the logo shows “No property photo available”', prev.status === 200 && prev.json.html.includes(NO_PHOTO_TEXT) && !/wixstatic|Atlas/i.test(prev.json.html.replace(/src="data:[^"]*"/g, '')), prev.json?.error);
  check('buyer copy: an unreviewed buyer note (or one injected by the browser) is not shared', !/Injected by the browser|Roof needs replacement/.test(prev.json.html));
  check('buyer copy: RG logo embedded as data (no link)', /class="report-logo" src="data:image\/png;base64,/.test(prev.json.html));
  // review the note
  const reviewed = await call(staff, 'POST', `/api/properties/${prop.id}/assessment`, { facts, condition: cond, step: 3, final: true, repairs: repairs({ decision: d, dismissed: { recommended: 'heavy', sig: d.sig }, buyerNote: { text: 'Roof needs replacement and the foundation needs repair. See https://example.com. Call 601-555-0100.', reviewed: true } }) });
  const bn = reviewed.json?.assessment?.repairs?.buyerNote;
  check('buyer note reviewed: who and when recorded; the decision keeps its original stamp', bn?.reviewed && bn.reviewedBy === STAFF && bn.reviewedAt && reviewed.json.assessment.repairs.decision.at === d.at);
  prev = await call(staff, 'POST', '/api/reports/buyer-preview', { snapshot: snap });
  check('buyer copy: the reviewed buyer note appears, with links and phone numbers removed; internal notes and lockbox never', /Property condition/.test(prev.json.html) && /Roof needs replacement and the foundation needs repair/.test(prev.json.html) && !/example\.com|601-555|Lockbox|4421|leaks/.test(prev.json.html));
  check('assessment keeps the test price book version', reviewed.json.assessment.repairs.book === 'rg-test-2026-12-22' && reviewed.json.assessment.repairs.bookStatus === 'test');

  // ---------------------------------------------------------------- 3. Comp Report History tabs, tied to exact versions
  const r1 = (await call(staff, 'POST', '/api/reports', { snapshot: snap, title: prop.address })).json;
  const r2 = (await call(staff, 'POST', '/api/reports', { snapshot: snap, title: prop.address, parentId: r1.id })).json;
  const dl = await fetch(`${B}/api/reports/${r1.id}/download`, { headers: { Cookie: staff } }); const dlHtml = await dl.text();
  check('download is the Buyer Comp Report with the reviewed note frozen into the version', dl.ok && /Roof needs replacement/.test(dlHtml) && /report-logo/.test(dlHtml));
  const sent = await call(staff, 'POST', `/api/reports/${r2.id}/send`, { to: 'buyer@example.com', subject: 'Comps', message: 'Here you go' });
  const list = (await call(staff, 'GET', '/api/reports')).json;
  const v1 = list.find((x) => x.id === r1.id), v2 = list.find((x) => x.id === r2.id);
  check('history tabs: v1 is Saved + Downloaded, v2 is Saved + Emailed (each exact version)', v1.tabs.join() === 'saved,downloaded' && v2.tabs.join() === 'saved,emailed' && v1.version === 1 && v2.version === 2 && v1.downloads.count === 1 && v1.downloads.last.by === STAFF && v2.emails[0].to === 'buyer@example.com', `${v1.tabs} / ${v2.tabs} / ${sent.json?.status}`);
  const onlyDl = (await call(staff, 'GET', '/api/reports?tab=downloaded')).json; const onlyEm = (await call(staff, 'GET', '/api/reports?tab=emailed')).json;
  check('tab filter returns only that tab’s versions', onlyDl.length === 1 && onlyDl[0].id === r1.id && onlyEm.length === 1 && onlyEm[0].id === r2.id);
  const out = fs.readdirSync(path.join(DATA, 'outbox')).map((f) => JSON.parse(fs.readFileSync(path.join(DATA, 'outbox', f), 'utf8'))).find((m) => m.to === 'buyer@example.com');
  check('emailed buyer copy: no competitor names, listing or photo links, internal economics', out && !/Atlas|wixstatic|https?:\/\/|assignment|contract price/i.test(out.html.replace(/src="data:[^"]*"/g, '')));

  // ---------------------------------------------------------------- 3b. seller offer proofs
  const deadlineDate = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  const prelim = await call(staff, 'POST', '/api/offerproofs', { kind: 'preliminary', propertyId: prop.id, channel: 'email', recipient: { name: 'Pat Seller', email: 'pat.seller@example.com' }, low: 40000, high: 48000, terms: { closeDays: 21, costs: 'rg' } });
  check('preliminary proof: exact email shows the range and the may-change / may-not-be-made language', prelim.status === 201 && /\$40,000 to \$48,000/.test(prelim.json.rendered.email.text) && /may change, may fall below this range, or may not be made at all, based on market conditions at the time, the home’s condition, and verified property information/.test(prelim.json.rendered.email.text), prelim.json?.error);
  const noDeadline = await call(staff, 'POST', '/api/offerproofs', { kind: 'formal', propertyId: prop.id, channel: 'email', recipient: { name: 'Pat Seller', email: 'pat.seller@example.com' }, amount: 45000 });
  check('formal letter needs a response deadline (date, time, time zone)', noDeadline.status === 400 && /deadline/.test(noDeadline.json?.error ?? ''));
  const formal = await call(staff, 'POST', '/api/offerproofs', { kind: 'formal', propertyId: prop.id, channel: 'email', recipient: { name: 'Pat Seller', email: 'pat.seller@example.com' }, amount: 45000, terms: { closeDays: 21, costs: 'rg', notes: 'As-is; seller may leave contents.' }, deadline: { date: deadlineDate, time: '17:00', tz: 'America/Chicago' } });
  const ft = formal.json?.rendered?.email?.text ?? '';
  check('formal letter: deadline with date, time and time zone; purchase agreement governs, may differ (inspection periods, contingencies)', formal.status === 201 && /at 5:00 PM C[SD]T \(Central Time\)/.test(ft) && /separately signed purchase agreement will govern the transaction and may contain different terms, including inspection periods and contingencies/.test(ft), formal.json?.error);
  const sellerBlocked = await call(staff, 'POST', `/api/offerproofs/${formal.json.id}/send`, { mode: 'seller' });
  check('sending to the seller is refused while templates are pending approval', sellerBlocked.status === 409 && /pending RG approval/.test(sellerBlocked.json?.error ?? ''));
  const test = await call(staff, 'POST', `/api/offerproofs/${formal.json.id}/send`, { mode: 'test' });
  const testMail = fs.readdirSync(path.join(DATA, 'outbox')).map((f) => JSON.parse(fs.readFileSync(path.join(DATA, 'outbox', f), 'utf8'))).find((m) => /\[TEST PROOF\]/.test(m.subject));
  check('test send goes to the staff member only, marked TEST PROOF; the proof stays a draft and no offer is logged', test.status === 200 && test.json.status === 'draft' && testMail?.to === STAFF && /Not sent to the seller/.test(testMail.text) && !(await call(staff, 'GET', '/api/store/offers')).json.some((o) => o.propertyId === prop.id && o.amount === 45000));
  const sms = await call(staff, 'POST', '/api/offerproofs', { kind: 'preliminary', propertyId: prop.id, channel: 'sms', recipient: { name: 'Pat Seller', phone: '601-555-0199' }, low: 40000, high: 48000 });
  const smsTest = await call(staff, 'POST', `/api/offerproofs/${sms.json.id}/send`, { mode: 'test' });
  check('SMS proof: exact text shown; SMS not connected, so nothing is sent (logged as a draft proof)', sms.status === 201 && /Not a formal offer/.test(sms.json.rendered.sms.text) && smsTest.json.result.status === 'not-configured');

  // ---------------------------------------------------------------- 4. Seller Proof Map cards
  await call(staff, 'POST', '/api/deals/PROOF-1', { address: '3875 Slayton Ave', city: 'Jackson', zip: '39213', lon: -90.214858, lat: 32.347086, status: 'closed', contractPrice: 41000, dispoPrice: 56000, assignmentFee: 15000, closeDate: '2026-11-18', leadSource: 'Direct mail', note: 'test closing' });
  await call(staff, 'POST', '/api/deals/PROOF-2', { address: '210 Pending Rd', city: 'Jackson', zip: '39213', lon: -90.2, lat: 32.34, status: 'closed', contractPrice: 30000, closeDate: '2026-11-20', leadSource: 'Direct mail', note: 'not confirmed' });
  await call(dispo, 'POST', '/api/deals/PROOF-1/confirm', { note: 'Settlement statement reviewed' });
  const png = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex'));
  const ph1 = (await call(staff, 'POST', '/api/photos?for=deal:PROOF-1', png, { 'Content-Type': 'image/png', 'X-Upload-Id': 'proof-photo-0001', 'X-Filename': '3875-slayton-front.png' })).json;
  const ph2 = (await call(staff, 'POST', '/api/photos?for=deal:PROOF-1', png, { 'Content-Type': 'image/png', 'X-Upload-Id': 'proof-photo-0002', 'X-Filename': 'kitchen.png' })).json;
  const pc = (await call(pub, 'GET', '/api/proofcards')).json;
  check('only verified RG closings are eligible (the unconfirmed one is not)', pc.deals.length === 1 && pc.deals[0].txId === 'PROOF-1' && pc.deals[0].status === 'not-started' && pc.deals[0].suggestedLabel === 'Slayton Ave area, Jackson', JSON.stringify(pc.deals.map((x) => x.txId)));
  const cid = pc.deals[0].cardId;
  const staffSave = await call(staff, 'POST', `/api/proofcards/${cid}`, { draft: { label: 'Slayton Ave area, Jackson' } });
  check('staff who are not publishers cannot edit Seller Proof cards', staffSave.status === 403);
  const badLabel = await call(pub, 'POST', `/api/proofcards/${cid}`, { draft: { label: '3875 Slayton Ave' } });
  const badPub = await call(pub, 'POST', `/api/proofcards/${cid}/publish`, {});
  check('a full street address cannot be published as the label', badLabel.status === 200 && badPub.status === 400 && /house number/.test(badPub.json?.error ?? ''), badPub.json?.error);
  const draft1 = { label: 'Slayton Ave area, Jackson', photoIds: [ph1.id], review: { text: 'They closed fast and were fair.', attribution: 'Seller, Jackson', approved: true }, price: { mode: 'exact', amount: 41000, approved: false } };
  await call(pub, 'POST', `/api/proofcards/${cid}`, { draft: draft1 });
  const pv = (await call(pub, 'POST', `/api/proofcards/${cid}/preview`, {})).json;
  check('preview: approved fields only, approximate pin, price hidden until approved', pv.card && Object.keys(pv.card).every((k) => PUBLIC_FIELDS.includes(k)) && pv.card.approximate === true && !('price' in pv.card) && pv.omitted.some((o) => o.field === 'Price' && o.why === 'Not approved') && pv.card.closed === '2026-11' && pv.card.closedLabel === 'November 2026' && pv.feed.count === 1 && pv.live === null);
  let feed = (await (await fetch(`${B}/api/public/proof-feed`)).json());
  check('saving a draft publishes nothing', feed.count === 0);
  const p1 = await call(pub, 'POST', `/api/proofcards/${cid}/publish`, {});
  const fr = await fetch(`${B}/api/public/proof-feed`); feed = await fr.json(); const card = feed.cards[0];
  const raw = JSON.stringify(feed);
  check('publish: the public feed has the card with approved fields only', p1.status === 200 && feed.count === 1 && card.id === cid && card.label === 'Slayton Ave area, Jackson' && card.review?.text === 'They closed fast and were fair.' && !('price' in card) && card.labelKind === 'area' && fr.headers.get('access-control-allow-origin') === '*', JSON.stringify(card));
  const dist = Math.hypot((card.lon - -90.214858) * 94000, (card.lat - 32.347086) * 111000);
  check('public pin is approximate (≥150 m from the home, within ~1 km) and stable', dist >= 150 && dist < 1200 && JSON.stringify(approxPin(-90.214858, 32.347086, cid)) === JSON.stringify({ lon: card.lon, lat: card.lat }), `${Math.round(dist)} m`);
  check('feed never contains the address, exact location, internal figures, filenames or staff', !/3875|Slayton Ave,|-90\.214858|32\.347086|41000|56000|15000|assignment|dispo|contract|slayton-front|PROOF-1"|rgbuyshomes/i.test(raw.replace(cid, '')), raw.slice(0, 200));
  const photoRes = await fetch(`${B}${card.photos[0].url}`); const notApproved = await fetch(`${B}/api/public/proof-photos/${ph2.id}`);
  check('approved public photo is served from the feed reference; an unapproved photo of the same deal is not', photoRes.ok && (photoRes.headers.get('content-type') ?? '').includes('png') && notApproved.status === 404);
  // edit: draft save leaves the published card as it was
  await call(pub, 'POST', `/api/proofcards/${cid}`, { draft: { ...draft1, label: 'North Jackson', price: { mode: 'range', low: 35000, high: 45000, approved: true } } });
  feed = await (await fetch(`${B}/api/public/proof-feed`)).json();
  const st = (await call(pub, 'GET', '/api/proofcards')).json.deals[0];
  check('editing the draft leaves the published card unchanged; status shows unpublished edits', feed.cards[0].label === 'Slayton Ave area, Jackson' && !('price' in feed.cards[0]) && st.status === 'published-edits');
  await call(pub, 'POST', `/api/proofcards/${cid}/publish`, {});
  feed = await (await fetch(`${B}/api/public/proof-feed`)).json();
  check('publishing the edit updates the same feed entry (stable id); approved price range shown', feed.count === 1 && feed.cards[0].id === cid && feed.cards[0].label === 'North Jackson' && feed.cards[0].price?.text === '$35,000–$45,000' && feed.cards[0].price?.label === 'RG purchase price', JSON.stringify(feed.cards[0].price));
  // Per-card visibility: address display built by the server, facts, closing date, price basis, omitted fields
  const base2 = { photoIds: [ph1.id], review: draft1.review, show: { propertyType: true, bedsBaths: true, sqft: true, rehab: true, photos: true, review: true } };
  let vc = (await call(pub, 'POST', `/api/proofcards/${cid}/preview`, { draft: { ...base2, address: { mode: 'masked' }, price: { mode: 'exact', basis: 'sold', amount: 56000, approved: true } } })).json;
  check('Masked Address: the server builds “38•• Slayton Ave, Jackson”; the house number is not in the card', vc.card?.label === '38•• Slayton Ave, Jackson' && vc.card.labelKind === 'masked' && !JSON.stringify(vc.card).includes('3875'), vc.card?.label ?? JSON.stringify(vc.problems));
  check('approved final sale price is labelled “Sold price”; the recorded amount stays internal', vc.card?.price?.label === 'Sold price' && vc.card.price.text === '$56,000' && vc.card.price.basis === 'sold');
  check('facts that are not recorded are left out and listed as omitted', !vc.card?.facts && ['Property type', 'Beds and baths', 'Square footage', 'Rehab level'].every((x) => vc.omitted.some((o) => o.field === x && o.why === 'Not recorded')), JSON.stringify(vc.omitted));
  vc = (await call(pub, 'POST', `/api/proofcards/${cid}/preview`, { draft: { ...base2, address: { mode: 'full' } } })).json;
  check('Full Address without explicit approval cannot be published', !vc.card && /Full Address needs explicit approval/.test(vc.problems.join(' ')));
  vc = (await call(pub, 'POST', `/api/proofcards/${cid}/preview`, { draft: { ...base2, address: { mode: 'full', fullApproved: true }, closing: { mode: 'date' } } })).json;
  check('the full closing date needs its own approval', !vc.card && /full closing date needs explicit approval/.test(vc.problems.join(' ')));
  vc = (await call(pub, 'POST', `/api/proofcards/${cid}/preview`, { draft: { ...base2, address: { mode: 'full', fullApproved: true }, closing: { mode: 'date', dateApproved: true }, show: { ...base2.show, photos: false, review: false } } })).json;
  check('approved Full Address and full date show; photos and review turned off are left out', vc.card?.label === '3875 Slayton Ave, Jackson' && vc.card.closedLabel === 'November 18, 2026' && !('photos' in vc.card) && !('review' in vc.card) && vc.omitted.some((o) => o.field === 'Photos' && o.why === 'Turned off'), JSON.stringify(vc.card ?? vc.problems).slice(0, 200));
  vc = (await call(pub, 'POST', `/api/proofcards/${cid}/preview`, { draft: { ...base2, address: { mode: 'area', area: 'North Jackson' }, closing: { mode: 'off' } } })).json;
  check('closing date off: no closed fields in the card', vc.card && !('closed' in vc.card) && !('closedLabel' in vc.card));
  // CRM hook runs the same workflow, on behalf of a named publisher
  const hookNoActor = await fetch(`${B}/api/hooks/proof-card`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RG-Hook-Secret': HOOK }, body: JSON.stringify({ action: 'unpublish', cardId: cid }) });
  const hookStaff = await fetch(`${B}/api/hooks/proof-card`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RG-Hook-Secret': HOOK }, body: JSON.stringify({ action: 'unpublish', cardId: cid, actor: STAFF }) });
  check('CRM hook: needs an actor, and the actor must be a publisher', hookNoActor.status === 400 && hookStaff.status === 403);
  const hookOk = await fetch(`${B}/api/hooks/proof-card`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RG-Hook-Secret': HOOK }, body: JSON.stringify({ action: 'unpublish', cardId: cid, actor: PUB, reason: 'Seller asked to be removed' }) });
  feed = await (await fetch(`${B}/api/public/proof-feed`)).json();
  check('unpublish (via the CRM hook) removes the card from the feed and stops serving its photo', hookOk.status === 200 && feed.count === 0 && (await fetch(`${B}/api/public/proof-photos/${ph1.id}`)).status === 404);
  const hist = (await call(pub, 'GET', '/api/proofcards')).json.deals[0].card.history;
  check('every publishing action records who and when', ['create-draft', 'edit-draft', 'publish', 'publish-update', 'unpublish'].every((a) => hist.some((h) => h.action === a && h.at && h.by)) && hist.find((h) => h.action === 'unpublish').by === `${PUB} (crm)`, hist.map((h) => `${h.action}:${h.by}`).join(' '));
  check('label rules: block form allowed, house numbers refused', checkLabel('3800 block of Slayton Ave', '3875 Slayton Ave') === null && checkLabel('3875 Slayton Ave', '3875 Slayton Ave') !== null);

  // ---------------------------------------------------------------- durability of the new records
  await stop();
  check('server restarts on the same data directory', await start());
  const pub2 = await login(PUB); const staff2 = await login(STAFF);
  const after = (await call(pub2, 'GET', '/api/proofcards')).json.deals[0];
  const proofsAfter = (await call(staff2, 'GET', `/api/offerproofs?propertyId=${prop.id}`)).json.proofs;
  const histAfter = (await call(staff2, 'GET', '/api/reports')).json;
  check('after restart: proof card history, offer proofs, report tabs and the assessment decision are kept', after.card.history.length === hist.length && proofsAfter.length === 3 && histAfter.find((x) => x.id === r1.id)?.tabs.includes('downloaded') && (await call(staff2, 'GET', '/api/store/properties')).json.find((p) => p.id === prop.id)?.assessment?.repairs?.decision?.reason);
} catch (e) {
  check('run completed', false, e.stack);
} finally {
  await stop();
  fs.rmSync(work, { recursive: true, force: true });
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
