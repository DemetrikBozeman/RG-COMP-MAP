// Server checks for closed-deal intake (complete record, inline field errors, nothing saved on failure, Days to Close,
// date corrections), JV closings (existing and newly created CRM partners, no duplicates on retry, partner details kept
// to authorized staff and out of the public feed) and Seller Deal Map placements (stable embed, live CTA, deactivation,
// per-placement activity). Own server on a throwaway data directory and throwaway accounts (random password, never printed).
// Test records use public places (Jackson City Hall, Mississippi Museum of Art, Eudora Welty House); fixture CRM only.
//
//   node tests/closings.mjs            (uses port 8193; no network needed)
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(repo, p)).href);
const { hashPassword } = await imp('server/auth.mjs');
const { daysToClose, closingProblems, kpiExclusion } = await imp('server/closings.mjs');
const PORT = Number(process.env.TEST_PORT ?? 8193);
const B = `http://127.0.0.1:${PORT}`;
const PASS = crypto.randomBytes(18).toString('base64url');
const STAFF = 'staff-test@rgbuyshomes.test', DISPO = 'dispo-test@rgbuyshomes.test', PUB = 'publisher-test@rgbuyshomes.test';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rgmaps-closings-'));
const DATA = path.join(work, 'disk');
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RG_MAPS_USERS: [STAFF, DISPO, PUB].map((e) => `${e}:${hashPassword(PASS)}`).join(','), RG_MAPS_DISPO_MANAGERS: DISPO, RG_MAPS_PROOF_PUBLISHERS: PUB,
  RG_MAPS_DATA_DIR: DATA, RG_MAPS_STORE_DURABLE: '1', RG_MAPS_SECRET: crypto.randomBytes(32).toString('hex'), RG_MAPS_EMAIL_PROVIDER: 'outbox', RG_MAPS_SHEET_PROVIDER: 'outbox', RG_MAPS_CRM_PROVIDER: 'fixture', RG_MAPS_USERS_FILE: path.join(work, 'none.json') };

let server; let log = '';
async function start(extra = {}) {
  log = '';
  server = spawn(process.execPath, [path.join(repo, 'server/index.mjs')], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80; i++) { if (server.exitCode != null) return false; try { if ((await fetch(`${B}/healthz`)).ok) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 150)); }
  return false;
}
const stop = () => new Promise((r) => { if (!server || server.exitCode != null) return r(); server.once('exit', r); server.kill(); });
const results = []; const check = (name, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${String(detail).slice(0, 260)}` : ''}`); };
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
// A tiny valid PNG (1x1).
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
const uid = () => crypto.randomUUID();
const base = (over = {}) => ({
  address: '219 S President St', city: 'Jackson', zip: '39201', lon: -90.182094, lat: 32.298147, locationSource: 'geocoder',
  propertyType: 'SFH', beds: 3, baths: 2, sqft: 1400, tier: 'medium', contractDate: '2026-11-01', closeDate: '2026-11-18',
  contractPrice: 41000, dispoPrice: 56000, assignmentFee: 15000, leadSource: 'Direct mail', classification: 'standard',
  worked: { choice: 'Fast, reliable close' }, differently: { choice: 'Other', other: 'Order title the day the contract is signed (test).' }, ...over,
});
const stage = async (cookie, intake) => call(cookie, 'POST', `/api/photos?for=intake:${intake}`, PNG, { 'Content-Type': 'image/png', 'X-Upload-Id': uid(), 'X-Filename': 'front.png' });

try {
  // ---------------------------------------------------------------- rules (shared with the form)
  check('Days to Close: Nov 1 → Nov 18 is 17; same day is 0; close before contract is not a number', daysToClose('2026-11-01', '2026-11-18') === 17 && daysToClose('2026-11-18', '2026-11-18') === 0 && daysToClose('2026-11-18', '2026-11-01') === null && daysToClose('2026-02-30', '2026-03-01') === null);
  const pr = closingProblems({ ...base({ sqft: null }), evidence: 'x', photoCount: 1 });
  check('rules: a missing required field gets its own reason', pr.sqft === 'Enter the finished square footage.' && Object.keys(pr).length === 1, JSON.stringify(pr));
  check('rules: legacy record with no contract date is excluded from the KPI with the reason', kpiExclusion({ status: 'closed', contractDate: null, closeDate: '2026-11-18' }) === 'contract date not recorded' && kpiExclusion({ status: 'closed', contractDate: '2026-11-01', closeDate: '2026-11-18' }) === null);

  check('server starts', await start(), log.slice(0, 200));
  const staff = await login(STAFF), dispo = await login(DISPO), pub = await login(PUB);
  const deals = async () => (await call(dispo, 'GET', '/api/store/deals')).json;
  const opts = (await call(staff, 'GET', '/api/closing-options')).json;
  check('closing options: configurable lists, Other, JV tag and CRM deals status', opts.worked.length >= 3 && opts.differently.length >= 3 && opts.other === 'Other' && opts.jvTag === 'JV Partner' && opts.crmDeals.available === true);

  // ---------------------------------------------------------------- failed submissions save nothing
  const n0 = (await deals()).length;
  const intakeA = uid(); await stage(staff, intakeA);
  let r = await call(staff, 'POST', '/api/closings', { requestId: uid(), intakeId: intakeA, source: { kind: 'new' }, record: base({ sqft: null }), evidence: 'Settlement statement (test evidence only)' });
  check('missing required field: 422 with the field and its reason; no closing saved', r.status === 422 && r.json.fields?.sqft === 'Enter the finished square footage.' && /one field needs attention/.test(r.json.error) && (await deals()).length === n0, JSON.stringify(r.json));
  r = await call(staff, 'POST', '/api/closings', { requestId: uid(), intakeId: intakeA, source: { kind: 'new' }, record: base({ contractDate: '2026-11-18', closeDate: '2026-11-01' }), evidence: 'Settlement statement (test evidence only)' });
  check('close date before contract date: exact inline reason on the close date; no closing saved', r.status === 422 && r.json.fields?.closeDate === 'The closing date cannot be earlier than the contract date.' && (await deals()).length === n0, JSON.stringify(r.json));
  r = await call(staff, 'POST', '/api/closings', { requestId: uid(), intakeId: uid(), source: { kind: 'new' }, record: base({ worked: { choice: 'Other' } }), evidence: '' });
  check('no photo, no evidence, Other without explanation: each field has its own reason', r.status === 422 && r.json.fields.photos && r.json.fields.evidence && r.json.fields.workedOther === 'Explain “Other”.', JSON.stringify(r.json.fields));
  r = await call(staff, 'POST', '/api/closings', { requestId: uid(), intakeId: intakeA, source: { kind: 'new' }, record: base(), evidence: 'Settlement statement (test evidence only)', confirm: true, evidenceReviewed: true });
  check('confirming is restricted: a staff member without the role gets 403 and nothing is saved', r.status === 403 && (await deals()).length === n0);
  const stagedStill = (await call(staff, 'GET', '/api/store/photos')).json.filter((p) => p.for === `intake:${intakeA}`).length;
  check('failed submissions leave the staged photo staged (not attached to any deal)', stagedStill === 1);

  // ---------------------------------------------------------------- complete closing, confirmed; Days to Close 17
  r = await call(dispo, 'POST', '/api/closings', { requestId: uid(), intakeId: intakeA, source: { kind: 'new' }, record: base(), evidence: 'Settlement statement (test evidence only)', confirm: true });
  check('confirming without the evidence acknowledgement: 422 on confirmAck; nothing saved', r.status === 422 && /reviewed the closing evidence/.test(r.json.fields?.confirmAck ?? '') && (await deals()).length === n0, JSON.stringify(r.json));
  r = await call(dispo, 'POST', '/api/closings', { requestId: uid(), intakeId: intakeA, source: { kind: 'new' }, record: { ...base(), classification: 'jv', jvPartner: { contactId: 'fixture-4', name: 'Fixture JV Partner Four' }, jvPartnerFee: 99999 }, evidence: 'Settlement statement (test evidence only)' });
  check('a partner share above the total assignment fee is rejected on jvPartnerFee', r.status === 422 && /more than the total assignment fee/.test(r.json.fields?.jvPartnerFee ?? ''), JSON.stringify(r.json));
  const reqA = uid();
  r = await call(dispo, 'POST', '/api/closings', { requestId: reqA, intakeId: intakeA, source: { kind: 'new' }, record: base(), evidence: 'Settlement statement (test evidence only)', confirm: true, evidenceReviewed: true });
  const A = r.json?.deal;
  check('complete closing saved and confirmed by a dispositions manager: Days to Close 17, photo attached, property linked', r.status === 201 && A.verified && A.closingStatus === 'confirmed' && A.daysToClose === 17 && A.verifiedFacts.daysToClose === 17 && A.coverPhotoId && A.propertyId && A.whyItWorked === 'Fast, reliable close' && A.doDifferently === 'Order title the day the contract is signed (test).' && A.lessons.differently.choice === 'Other', JSON.stringify(A).slice(0, 300));
  const phA = (await call(staff, 'GET', '/api/store/photos')).json.filter((p) => p.for === `deal:${A.id}`);
  check('the staged photo now belongs to the closing', phA.length === 1 && phA[0].stagedAs === `intake:${intakeA}`);
  r = await call(dispo, 'POST', '/api/closings', { requestId: reqA, intakeId: intakeA, source: { kind: 'new' }, record: base(), evidence: 'Settlement statement (test evidence only)', confirm: true, evidenceReviewed: true });
  check('retry of the same submission returns the same closing (no duplicate)', r.status === 200 && r.json.repeat && r.json.deal.id === A.id && (await deals()).length === n0 + 1);
  const intakeDup = uid(); await stage(staff, intakeDup);
  r = await call(staff, 'POST', '/api/closings', { requestId: uid(), intakeId: intakeDup, source: { kind: 'new' }, record: base(), evidence: 'test' });
  check('a second new closing at the same address is refused on the address field', r.status === 422 && /already on file as an RG deal/.test(r.json.fields.address));

  // ---------------------------------------------------------------- authorized date correction recalculates; history keeps the old values
  r = await call(dispo, 'POST', `/api/deals/${A.id}`, { closeDate: '2026-11-20', note: 'Title company corrected the recording date (test)' });
  const hist = r.json.history.find((h) => h.action === 'update' && h.data?.closeDate);
  check('date correction: Days to Close recalculated to 19; previous date and days kept in history; closing back to pending', r.status === 200 && r.json.daysToClose === 19 && hist.data.daysToClose.from === 17 && hist.data.daysToClose.to === 19 && hist.data.closeDate.from === '2026-11-18' && !r.json.verified, JSON.stringify(hist));
  r = await call(dispo, 'POST', `/api/deals/${A.id}`, { closeDate: '2026-10-01', note: 'test' });
  check('a correction that puts the close date before the contract date is refused with the field reason', r.status === 422 && r.json.fields?.closeDate);
  r = await call(staff, 'POST', `/api/deals/${A.id}`, { closeDate: '2026-11-19', note: 'test' });
  check('only an admin or dispositions manager can correct dates', r.status === 403);
  r = await call(dispo, 'POST', `/api/deals/${A.id}/confirm`, { note: 'Re-checked settlement statement (test)' });
  check('re-confirmed after the correction', r.status === 200 && r.json.verified);

  // ---------------------------------------------------------------- JV from the CRM deal with an existing tagged partner
  const crmList = (await call(staff, 'GET', '/api/crm/deals?q=pinehurst')).json;
  const jvCrm = crmList.deals[0];
  check('CRM deal search finds the fixture JV deal with its partner', jvCrm?.id === 'CRM-OPP-1002' && jvCrm.classification === 'jv' && jvCrm.partners[0].contactId === 'fixture-4');
  const partners = (await call(staff, 'GET', '/api/partners?q=partner')).json;
  check('partner search returns tagged JV partners first', partners.contacts[0]?.id === 'fixture-4' && partners.contacts[0].tags.includes('JV Partner'));
  const intakeB = uid(); await stage(staff, intakeB);
  r = await call(dispo, 'POST', '/api/closings', { requestId: uid(), intakeId: intakeB, source: { kind: 'crm', id: 'CRM-OPP-1002' },
    record: base({ address: '1119 Pinehurst St', zip: '39202', lon: -90.19455, lat: 32.32796, locationSource: 'crm', beds: 4, sqft: 1900, tier: 'light', contractPrice: 61000, dispoPrice: 79000, assignmentFee: 18000, leadSource: 'Referral', classification: 'jv', jvPartner: { contactId: 'fixture-4', name: 'Fixture JV Partner Four', email: 'jv.four@example.test', phone: '601-555-0104', tagged: true }, jvPartnerFee: 6000 }),
    evidence: 'Settlement statement (test evidence only)', confirm: true, evidenceReviewed: true });
  const J1 = r.json?.deal;
  check('JV closing from the CRM deal: linked to CRM-OPP-1002, partner fixture-4 saved on the deal, Days to Close 17', r.status === 201 && /^MAN-\d{8}-[0-9A-F]{6}$/.test(J1.id) && J1.crmOpportunityId === 'CRM-OPP-1002' && J1.classification === 'jv' && J1.jvPartner.contactId === 'fixture-4' && J1.jvPartnerFee === 6000 && J1.daysToClose === 17 && J1.verified, JSON.stringify(J1).slice(0, 300));
  check('classification synced to the (fixture) CRM', r.json.crmSync.status === 'written-to-outbox' && fs.readFileSync(path.join(DATA, 'crm-outbox.jsonl'), 'utf8').includes('"classification":"jv"'));
  r = await call(dispo, 'POST', '/api/closings', { requestId: uid(), intakeId: uid(), source: { kind: 'new' }, record: base({ address: '380 S Lamar St', lon: -90.18581, lat: 32.29681, classification: 'jv' }), evidence: 'test' });
  check('JV without a partner or share is refused with both reasons', r.status === 422 && r.json.fields.jvPartner && r.json.fields.jvPartnerFee);

  // ---------------------------------------------------------------- JV with a newly created, tagged partner; retry never duplicates
  const intakeC = uid(); await stage(staff, intakeC);
  const reqC = uid();
  const newPartner = { create: { name: 'Test Partner Created', email: 'test.partner.created@example.test', phone: '601-555-0199' } };
  const jvNew = { requestId: reqC, intakeId: intakeC, source: { kind: 'crm', id: 'CRM-OPP-1001' }, record: base({ address: '380 S Lamar St', lon: -90.18581, lat: 32.29681, classification: 'jv', jvPartner: newPartner, jvPartnerFee: 4000 }), evidence: 'Settlement statement (test evidence only)' };
  r = await call(staff, 'POST', '/api/closings', jvNew);
  const J2 = r.json?.deal;
  const created = JSON.parse(fs.readFileSync(path.join(DATA, 'crm-contacts-created.json'), 'utf8'));
  check('JV with a new partner: CRM contact created with the JV Partner tag and saved on the deal (pending confirmation)', r.status === 201 && r.json.partner.status === 'created' && J2.jvPartner.tagged && created.length === 1 && created[0].tags.includes('JV Partner') && J2.jvPartner.contactId === created[0].id && !J2.verified, JSON.stringify(r.json.partner));
  r = await call(staff, 'POST', '/api/closings', jvNew);
  check('retrying the same JV submission: same deal, no second contact', r.json.repeat && r.json.deal.id === J2.id && JSON.parse(fs.readFileSync(path.join(DATA, 'crm-contacts-created.json'), 'utf8')).length === 1);
  r = await call(dispo, 'POST', '/api/closings', { ...jvNew, requestId: uid(), intakeId: uid(), source: { kind: 'tx', id: J2.id } });
  check('a later edit with the same partner details reuses the contact (no duplicate)', r.status === 200 || r.status === 201 ? JSON.parse(fs.readFileSync(path.join(DATA, 'crm-contacts-created.json'), 'utf8')).length === 1 && r.json.partner.status === 'existing' : false, JSON.stringify(r.json).slice(0, 200));

  // ---------------------------------------------------------------- partner details: authorized staff only; never public
  const staffView = (await call(staff, 'GET', '/api/store/deals')).json.find((d) => d.id === J1.id);
  const dispoView = (await call(dispo, 'GET', '/api/store/deals')).json.find((d) => d.id === J1.id);
  check('staff without the deal role see the partner name, not the contact details; deal editors see them', staffView.jvPartner.name && !staffView.jvPartner.email && !staffView.jvPartner.phone && dispoView.jvPartner.email === 'jv.four@example.test');
  await call(pub, 'POST', `/api/proofcards/CARD-${J1.id}`, { draft: { address: { mode: 'area', area: 'Belhaven area, Jackson' }, price: { mode: 'hidden' } } });
  const pubR = await call(pub, 'POST', `/api/proofcards/CARD-${J1.id}/publish`, {});
  const feedText = await (await fetch(`${B}/api/public/proof-feed`)).text();
  check('a JV closing published to the Seller Deal Map exposes no JV, partner, CRM or contact fields', pubR.status === 200 && JSON.parse(feedText).count === 1 && !/jv|partner|fixture-4|example\.test|CRM-|555-01|1119|79000|61000/i.test(feedText), feedText.slice(0, 200));

  // ---------------------------------------------------------------- placements
  r = await call(staff, 'POST', '/api/placements', { name: 'x' });
  check('only Seller Deal Map publishers can register placements', r.status === 403);
  r = await call(pub, 'POST', '/api/placements', { name: '', kind: 'website', pageUrl: 'http://example.com', width: '100%', height: 20, cta: { enabled: true, label: '', url: 'javascript:alert(1)' } });
  check('invalid placement: reasons per field (name, https page, height, CTA label and destination)', r.status === 422 && r.json.fields.name && r.json.fields.pageUrl && r.json.fields.height && r.json.fields.ctaLabel && r.json.fields.ctaUrl, JSON.stringify(r.json.fields));
  const web = (await call(pub, 'POST', '/api/placements', { name: 'Test website', kind: 'website', pageUrl: 'https://www.example.com/homes-we-bought', width: '100%', height: 820, cta: { enabled: true, label: 'See my offer', url: 'https://www.example.com/offer', position: 'below' } })).json;
  const fun = (await call(pub, 'POST', '/api/placements', { name: 'Test funnel', kind: 'funnel', pageUrl: 'https://funnel.example.com/step-2', width: '100%', height: 560, cta: { enabled: true, label: 'Get my cash offer', url: 'https://funnel.example.com/step-3', position: 'above' } })).json;
  check('two placements registered with stable ids and different CTAs and sizes', /^PLC-[A-Z0-9]{8}$/.test(web.id) && /^PLC-/.test(fun.id) && web.id !== fun.id && web.lastSeenAt === null);
  const cfg = async (id) => (await (await fetch(`${B}/api/public/proof-config?placement=${id}`)).json()).placement;
  const cw = await cfg(web.id), cf = await cfg(fun.id);
  check('public config per placement: own CTA, size; no page URL or names', cw.cta.label === 'See my offer' && cw.cta.position === 'below' && cw.height === 820 && cf.cta.label === 'Get my cash offer' && cf.cta.position === 'above' && cf.height === 560 && !JSON.stringify(cw).includes('example.com/homes') && !('name' in cw));
  const page = await fetch(`${B}/proof/p/${web.id}`); const js = await fetch(`${B}/proof/embed.js`);
  check('stable embed URL serves the public page (frameable) and the responsive loader is served', page.status === 200 && /frame-ancestors 'self'/.test(page.headers.get('content-security-policy') ?? '') && !page.headers.get('x-frame-options') && js.status === 200 && /rg-sdm:size/.test(await js.text()));
  const ev = (id, kind) => fetch(`${B}/api/public/proof-event`, { method: 'POST', body: JSON.stringify({ placement: id, kind }) }).then((x) => x.status);
  const s1 = [await ev(web.id, 'load'), await ev(web.id, 'load'), await ev(web.id, 'open'), await ev(web.id, 'cta'), await ev(fun.id, 'load'), await ev(fun.id, 'conversion'), await ev(fun.id, 'search'), await ev('PLC-NOPE0000', 'load')];
  check('activity beacons: counted for registered placements; a search beacon and an unknown placement are not counted', s1.join() === '204,204,204,204,204,204,404,404', s1.join());
  r = await call(pub, 'POST', `/api/placements/${fun.id}`, { name: 'Test funnel', kind: 'funnel', pageUrl: 'https://funnel.example.com/step-2', width: '100%', height: 600, cta: { enabled: true, label: 'Start my offer', url: 'https://funnel.example.com/step-3', position: 'below' } });
  const cf2 = await cfg(fun.id);
  check('editing the funnel CTA and height keeps the same embed id; the live config changes', r.status === 200 && r.json.id === fun.id && cf2.cta.label === 'Start my offer' && cf2.cta.position === 'below' && cf2.height === 600 && r.json.history.some((h) => h.action === 'edit'));
  r = await call(pub, 'POST', `/api/placements/${web.id}/active`, { active: false });
  const cw2 = await cfg(web.id), cf3 = await cfg(fun.id);
  check('deactivating the website placement: it reports unavailable; the funnel stays active', r.json.active === false && cw2.active === false && !cw2.cta && cf3.active === true);
  check('a deactivated placement stops counting; the active one still counts', (await ev(web.id, 'load')) === 404 && (await ev(fun.id, 'open')) === 204);
  const feedAfter = await (await fetch(`${B}/api/public/proof-feed`)).json();
  check('deactivating a placement does not unpublish cards (the shared feed is unchanged)', feedAfter.count === 1);
  const list = (await call(staff, 'GET', '/api/placements')).json;
  const sw = list.placements.find((p) => p.id === web.id).stats.all, sf = list.placements.find((p) => p.id === fun.id).stats.all;
  check('activity by placement is kept apart (website: 2 loads, 1 open, 1 CTA; funnel: 1 load, 1 open, 1 conversion)', sw.load === 2 && sw.open === 1 && sw.cta === 1 && sw.conversion === 0 && sf.load === 1 && sf.open === 1 && sf.conversion === 1 && sf.cta === 0, JSON.stringify({ sw, sf }));
  check('the website placement shows when it was last seen; staff can read but not edit', !!list.placements.find((p) => p.id === web.id).lastSeenAt && list.canEdit === false);
  const statsDir = path.join(DATA, 'placementstats'); const statsRaw = fs.readdirSync(statsDir).map((x) => fs.readFileSync(path.join(statsDir, x), 'utf8')).join('\n');
  check('placement analytics store counts only (no address text)', !/President|Lamar|Pinehurst|St\b/.test(statsRaw));

  // ---------------------------------------------------------------- after restart everything is kept
  await stop(); check('server restarts', await start());
  const dispo2 = await login(DISPO);
  const after = (await call(dispo2, 'GET', '/api/store/deals')).json;
  check('after restart: closings, Days to Close, JV partner and placements are kept', after.find((d) => d.id === J1.id)?.jvPartner?.contactId === 'fixture-4' && after.find((d) => d.id === A.id)?.daysToClose === 19 && (await cfg(fun.id)).cta.label === 'Start my offer');
} catch (e) {
  check('run completed', false, e.stack);
} finally {
  await stop();
  fs.rmSync(work, { recursive: true, force: true });
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
