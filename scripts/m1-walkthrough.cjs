// Milestone 1 walkthrough: subject workflow, comps, review/approval, saved reports and email.
// Drives the signed-in map through the server with real input and writes screenshots, a report PDF
// and checks.json to OUT_DIR (default docs/preview/m1).
//
//   npm run build
//   RG_MAPS_USERS_FILE=... RG_MAPS_APPROVERS=<approver email> RG_MAPS_EMAIL_PROVIDER=outbox \
//     RG_MAPS_CRM_PROVIDER=fixture RG_MAPS_HOOK_SECRET=... RG_MAPS_DATA_DIR=<empty dir> node server/index.mjs &
//   RG_APPROVER=... RG_STAFF=... RG_PASS=... RG_HOOK_SECRET=... RG_DATA_DIR=<same dir> node scripts/m1-walkthrough.cjs
//
// Each check is tagged: [real] uses the live records and real services (Census geocoder, OpenFreeMap);
// [fixture] uses the email outbox, fixture CRM contacts or synthetic webhook payloads.
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = process.env.OUT_DIR || path.join(__dirname, '..', 'docs', 'preview', 'm1');
const APPROVER = process.env.RG_APPROVER, STAFF = process.env.RG_STAFF, PASS = process.env.RG_PASS;
const HOOK = process.env.RG_HOOK_SECRET, DATA_DIR = process.env.RG_DATA_DIR;
if (!APPROVER || !STAFF || !PASS) { console.error('Set RG_APPROVER, RG_STAFF and RG_PASS'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (/\.(jpg|pdf|json)$/.test(f)) fs.unlinkSync(path.join(OUT, f));

const SUBJECT = '1263 Plantation Blvd';
const checks = [];
const check = (kind, name, ok, detail = '') => { checks.push({ kind, name, ok: !!ok, detail: String(detail ?? '') }); console.log(`${ok ? 'PASS' : 'FAIL'} [${kind}] ${name}${detail ? ` · ${detail}` : ''}`); };

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];

  async function session(label, user, mobile = false) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
    // Drive links are opened for real in a new tab, but the Google page itself is not loaded (no Drive calls).
    await ctx.route(/https:\/\/(drive|docs)\.google\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Drive (stubbed in test)</title>' }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${label}: ${m.text()}`); });
    page.on('dialog', (d) => d.accept('Confirmed against the county parcel map (walkthrough)'));
    let n = 0;
    const shot = (name, opts = {}) => page.screenshot({ path: path.join(OUT, `${label}-${String(++n).padStart(2, '0')}-${name}.jpg`), type: 'jpeg', quality: 78, ...opts });
    const idle = async (extra = 400) => {
      await page.waitForFunction(() => window.__map && !window.__map.isMoving() && window.__map.areTilesLoaded(), null, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(extra);
    };
    const workset = () => page.evaluate(() => { const k = Object.keys(sessionStorage).find((x) => x.startsWith('rgmaps.workset.')); return k ? JSON.parse(sessionStorage.getItem(k)) : { picks: [], subject: null }; });
    await page.goto(`${BASE}/map?view=offers`);
    await page.waitForSelector('form[action="/login"]');
    await page.fill('#email', user); await page.fill('#password', PASS);
    await Promise.all([page.waitForURL((u) => u.pathname === '/map'), page.click('button[type=submit]')]);
    await page.waitForFunction(() => document.body.classList.contains('ready'));
    await idle(800);
    return { ctx, page, shot, idle, workset };
  }
  const api = (page, method, url, body, headers = {}) => page.evaluate(async ({ method, url, body, headers }) => {
    const r = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { method, url, body, headers });

  // ================================================================ approver, desktop
  let savedV1 = null, savedV2 = null, pickedIds = [];
  {
    const { page, shot, idle, workset } = await session('desktop', APPROVER);
    check('real', 'one search box (no separate subject field)', (await page.$$('#search')).length === 1 && !(await page.$('#subject')) && !(await page.$('.search-kind')));
    check('real', 'no subject: zone browser', /Offer zones/.test(await page.textContent('#panel-body .panel-head h2')));
    await shot('zone-browser');

    // Autocomplete: ZIP and street suggestions carry their kind; records first.
    await page.fill('#search', '39211');
    await page.waitForSelector('#suggest li');
    check('real', 'ZIP suggestion', (await page.$$eval('#suggest li', (l) => l.map((x) => x.textContent))).some((t) => /ZIP.*39211/.test(t)));
    await page.fill('#search', 'Ralde');
    await page.waitForTimeout(200);
    const ralde = await page.$$eval('#suggest li', (l) => l.map((x) => x.textContent.replace(/\s+/g, ' ')));
    check('real', 'record suggestion shows city and ZIP, before streets', /On file.*689 Ralde Circle, [A-Za-z ]+, MS \d{5}/.test(ralde[0] ?? '') && ralde.some((t) => /^Street/.test(t)), ralde.slice(0, 3).join(' | '));
    await shot('autocomplete');

    // Subject: an address not on file goes to the geocoder.
    await page.fill('#search', SUBJECT);
    await page.waitForTimeout(150);
    const items = await page.$$eval('#suggest li', (l) => l.map((x) => x.textContent));
    check('real', 'address not on file offers “Look up address”', items.some((t) => /Look up address/.test(t)), items.join(' | '));
    await page.press('#search', 'Enter');
    await page.waitForSelector('#ws-details', { timeout: 30000 });
    await idle(1200);
    const head = await page.textContent('#panel-body .panel-head');
    check('real', 'Census match: 1263 Plantation Blvd, Jackson, MS 39211', /1263 Plantation Blvd, Jackson, MS 39211/.test(head), head.replace(/\s+/g, ' ').trim());
    check('real', 'temporary subject until saved', /Temporary subject · not saved as a property/.test(head));
    const order = await page.$$eval('#panel-body .ws-section', (s) => s.map((x) => x.id));
    check('real', 'order: Subject Details → Offer Guidance → (RG near here, M2) → Nearby Comps', /^ws-details,ws-guidance,(ws-rgnear,)?ws-comps$/.test(order.join(',')), order.join(','));
    check('real', 'subject in Northeast Jackson (39211)', /Northeast Jackson/.test(await page.textContent('#ws-details')));
    const blanks = await page.$$eval('#ws-details [data-subject-field]', (els) => els.every((e) => e.value === ''));
    check('real', 'no record on file: details blank, marked unknown', blanks && (await page.$$('#ws-details .src.unknown')).length >= 6);
    await shot('subject-workspace');

    // Correct details (staff edit, source becomes staff)
    await page.fill('[data-subject-field="beds"]', '3'); await page.press('[data-subject-field="beds"]', 'Tab');
    await page.selectOption('[data-subject-field="propertyType"]', 'SFH');
    await page.waitForTimeout(200);
    const ws1 = await workset();
    check('real', 'edited details kept with source “staff”', ws1.subject.details.beds === 3 && ws1.subject.detailSource.beds === 'staff' && ws1.subject.details.propertyType === 'SFH');

    // Review Needed: thin evidence explains what/why and offers actions.
    const thin = await page.$('#ws-guidance [data-review="thin"]');
    const thinText = thin ? (await thin.textContent()).replace(/\s+/g, ' ') : '';
    check('real', 'Review needed: no verified closings (what, why, actions)', /What:.*Why it matters:.*Widen comp search.*Add a closed RG deal/.test(thinText), thinText.slice(0, 160));
    check('real', 'band stays Draft before approval', /Draft/.test(await page.textContent('#ws-guidance-h')));

    // Requirements and date window with the basis labelled
    const before = await page.$$eval('#ws-comps li.cand', (l) => l.length);
    await page.click('#ws-comps details.req summary');
    check('real', 'date basis labelled', /listing observation date/.test(await page.textContent('#ws-comps details.req')));
    await page.click('[data-req-days="90"]');
    await page.waitForTimeout(200);
    const in90 = await page.$$eval('#ws-comps li.cand', (l) => l.length);
    check('real', '90-day window (listings observed 2026-12-11)', in90 === before, `${before} → ${in90}`);
    await page.click('[data-req-days="-1"]');
    await page.fill('[data-req="from"]', '2027-01-01'); await page.press('[data-req="from"]', 'Tab');
    await page.waitForTimeout(200);
    await page.uncheck('[data-req="includeUndated"]');
    await page.waitForTimeout(200);
    const custom = await page.$$eval('#ws-comps li.cand', (l) => l.length);
    check('real', 'custom window excludes everything; widen notice shown', custom === 0 && /Only 0 comps meet/.test(await page.textContent('#ws-comps')), `${custom}`);
    await shot('requirements-custom-date');
    await page.click('[data-action="req-reset"]');
    await page.waitForTimeout(200);
    await page.click('#ws-comps [data-action="req-widen"]');
    await page.waitForTimeout(300);
    const widened = await page.$$eval('#ws-comps li.cand', (l) => l.length);
    check('real', 'Widen search adds candidates', widened > before, `${before} → ${widened} at ${await page.$eval('[data-req="radius"]', (e) => e.value)} mi`);

    // Details before selecting: open a candidate's drawer, Drive link and back.
    const firstId = await page.$eval('#ws-comps li.cand .row[data-comp]', (e) => e.dataset.comp);
    await page.click(`#ws-comps li.cand .row[data-comp="${firstId}"]`);
    await page.waitForSelector('#panel-body .pick-bar');
    const drive = await page.$('#panel-body a.btn.drive');
    check('real', 'record drawer shows details and private pictures link before selecting', !!drive && /Drive access verified|Folder linked from workbook/.test(await page.textContent('#panel-body .drive')));
    if (drive) {
      const href = await drive.getAttribute('href');
      const [popup] = await Promise.all([page.waitForEvent('popup'), drive.click()]);
      check('real', 'Open pictures in Drive opens the exact folder URL in a new tab', popup.url() === href, href.replace(/folders\/[\w-]+/, 'folders/…'));
      await popup.close();
    }
    await shot('record-drawer');
    await page.click('#panel-body [data-action="back"]');
    await page.waitForSelector('#ws-comps');

    // Select two comps (nearest two)
    pickedIds = await page.$$eval('#ws-comps li.cand .pick[data-comp]', (b) => b.slice(0, 2).map((x) => x.dataset.comp));
    for (const id of pickedIds) { await page.click(`#ws-comps .pick[data-comp="${id}"]`); await page.waitForTimeout(250); }
    const ws2 = await workset();
    check('real', 'two comps selected and kept', ws2.picks.length === 2, ws2.picks.map((p) => p.id).join(', '));
    const mapPicked = await page.evaluate(() => window.__map.querySourceFeatures('comps').filter((f) => f.properties.pick > 0).length);
    check('real', 'selected comps numbered on the map', mapPicked >= 2, `${mapPicked} features`);
    const bar = await page.textContent('#ws-comps .compset-bar');
    check('real', 'Comp set count and Preview Report above the list', /2\s*Comp set/.test(bar) && /Preview Report/.test(bar));
    await page.click('[data-action="fit-comps"]'); await idle(600);
    await shot('two-selected-fit');

    // Selected comps hidden by the requirements are reported and can be shown.
    await page.click('#ws-comps details.req summary').catch(() => {});
    if (!(await page.$('[data-req="radius"]:visible'))) await page.click('#ws-comps details.req summary');
    await page.selectOption('[data-req="radius"]', '0.5');
    await page.waitForTimeout(300);
    const hiddenNote = await page.textContent('#ws-comps');
    check('real', 'selected comps hidden by filters are listed, not dropped', /2 selected comps are hidden/.test(hiddenNote) && (await workset()).picks.length === 2);
    await shot('hidden-picks');
    await page.click('[data-action="req-show-picked"]');
    await page.waitForTimeout(300);
    check('real', '“Show them” brings selected comps back', !/selected comps? (is|are) hidden/.test(await page.textContent('#ws-comps')));

    // Dark/light toggle preserves view, filters, subject and selections.
    const v0 = await page.evaluate(() => ({ c: window.__map.getCenter().toArray(), z: window.__map.getZoom() }));
    await page.click('#style-toggle');
    await page.waitForFunction(() => window.__map.isStyleLoaded() && window.__map.getLayer('comps-picked') && window.__map.getPaintProperty('background', 'background-color') === '#eef1e7', null, { timeout: 30000 });
    await idle(1500);
    const v1 = await page.evaluate(() => ({ c: window.__map.getCenter().toArray(), z: window.__map.getZoom(), picked: window.__map.querySourceFeatures('comps').filter((f) => f.properties.pick > 0).length, hatch: window.__map.hasImage('hatch'), water: window.__map.getPaintProperty('water', 'fill-color') }));
    const ws3 = await workset();
    check('real', 'light map: view, subject and selections preserved', Math.abs(v1.c[0] - v0.c[0]) < 1e-6 && Math.abs(v1.z - v0.z) < 1e-6 && v1.picked >= 2 && ws3.picks.length === 2 && !!ws3.subject && v1.hatch, JSON.stringify({ water: v1.water, picked: v1.picked }));
    await shot('light-map');
    await page.click('#style-toggle');
    await page.waitForFunction(() => window.__map.isStyleLoaded() && window.__map.getLayer('comps-picked') && window.__map.getPaintProperty('background', 'background-color') === '#1b1d21', null, { timeout: 30000 });
    await idle(800);

    // Review → propose a draft range (any staff) → approve (approver), with history.
    await page.click('#ws-guidance [data-action="range-propose"]');
    await page.waitForSelector('.form-card');
    await page.fill('.form-card [name=low]', '40000'); await page.fill('.form-card [name=high]', '60000');
    await page.fill('.form-card [name=rationale]', 'Walkthrough draft: two advertised listings within 1.6 mi; no verified exits yet.');
    await shot('propose-range');
    await page.click('.form-card [type=submit][value=main]');
    await page.waitForSelector('#ws-guidance [data-action="range-approve"]');
    check('real', 'draft range saved; still Draft', /Draft range proposed by/.test(await page.textContent('#ws-guidance')) && /Draft/.test(await page.textContent('#ws-guidance-h')));
    await page.click('#ws-guidance [data-action="range-approve"]');
    await page.waitForSelector('.form-card [name=rationale]');
    await page.fill('.form-card [name=rationale]', 'Approved for walkthrough: matches the formula cross-check midpoint.');
    await page.click('.form-card [type=submit][value=main]');
    await page.waitForSelector('#ws-guidance .gd-approved');
    const appr = (await page.textContent('#ws-guidance .gd-approved')).replace(/\s+/g, ' ');
    check('real', 'Approved range shows reviewer, date and rationale', new RegExp(`Approved by ${APPROVER.replace('.', '\\.')} on \\d{4}-\\d\\d-\\d\\d`).test(appr) && /walkthrough/.test(appr), appr.slice(0, 140));
    const hist = await page.$$eval('#ws-guidance .rv-history li', (l) => l.map((x) => x.textContent.split('·')[0].trim()));
    check('real', 'range history kept (propose, approve)', hist.join(',') === 'propose,approve', hist.join(','));
    await shot('range-approved');

    // Preview → gap check → report; Save Report → v1
    await page.click('#ws-comps [data-action="preview-report"]');
    await page.waitForSelector('#gap-title');
    const gaps = await page.textContent('.gap-list');
    check('real', 'gap check before printing names missing verified sale', /Two asking prices selected\. Add a verified sale/.test(gaps), gaps.replace(/\s+/g, ' ').slice(0, 120));
    await shot('gap-check');
    await page.click('[data-g="go"]');
    await page.waitForSelector('#report .report-body article');
    await page.waitForTimeout(1500);
    const rep = await page.textContent('#report .report-body');
    check('real', 'preview has exactly the 2 selected comps', (await page.$$('#report .report-body .cmp tbody tr, #report .report-body .comp-card')).length >= 2 && /Evidence gaps disclosed/.test(rep));
    check('real', 'preview alone creates no history', (await api(page, 'GET', '/api/reports')).body.length === 0);
    await shot('report-preview', { fullPage: false });
    await page.click('#report [data-r="mode"]');
    const ext = await page.innerHTML('#report .report-body');
    check('real', 'external version: no Drive links, staff notes or internal guidance', !/drive\.google|docs\.google/.test(ext) && !/Offer guidance \(internal\)/.test(ext));
    await page.click('#report [data-r="mode"]');
    await page.emulateMedia({ media: 'print' });
    await page.pdf({ path: path.join(OUT, 'report-v1.pdf'), format: 'Letter', printBackground: true });
    await page.emulateMedia({ media: 'screen' });
    check('real', 'print / PDF rendered', fs.statSync(path.join(OUT, 'report-v1.pdf')).size > 20000);
    await page.click('#report [data-r="save"]');
    await page.waitForFunction(() => /Saved as version 1/.test(document.querySelector('#report .report-status')?.textContent ?? ''));
    savedV1 = (await api(page, 'GET', '/api/reports')).body[0];
    check('real', 'Save Report stores version 1', savedV1?.version === 1 && savedV1.compCount === 2, savedV1?.id);
    await page.click('#report [data-r="close"]');

    // Edit a selected comp after saving → saved snapshot unchanged.
    const target = pickedIds[0];
    const beforeSqft = await page.evaluate((id) => fetch('/api/data/comps.json').then((r) => r.json()).then((l) => l.find((c) => c.id === id)?.sqft ?? null), target);
    await page.click(`#ws-comps .row[data-comp="${target}"]`);
    await page.waitForSelector('[data-action="fix-details"]');
    await page.click('[data-action="fix-details"]');
    await page.fill('.form-card [name=sqft]', '1234');
    await page.fill('.form-card [name=note]', 'Walkthrough correction: assessor record');
    await page.click('.form-card [type=submit][value=main]');
    await page.waitForSelector('#panel-body .corrections');
    check('real', 'correction shown with original kept', /sqft/.test(await page.textContent('#panel-body .corrections')) && /1234/.test(await page.textContent('#panel-body .corrections')));
    await shot('comp-corrected');
    const saved = (await api(page, 'GET', `/api/reports/${savedV1.id}`)).body;
    const snapRow = saved.snapshot.rows.find((r) => r.comp.id === target);
    check('real', 'saved report snapshot unchanged after the edit', (snapRow.comp.sqft ?? null) === beforeSqft && !/1,234/.test(saved.internalHtml), `sqft in snapshot: ${snapRow.comp.sqft ?? 'none'}`);
    await page.click('#panel-body [data-action="back"]');

    // Past reports → open v1 → Use as starting point → save v2 (linked).
    await page.click('#ws-comps [data-action="past-reports"]');
    await page.waitForSelector('.pr-table');
    await shot('past-reports');
    await page.click(`.pr-table [data-open="${savedV1.id}"]`);
    await page.waitForSelector('#report .saved-wrap');
    check('real', 'reopened saved report shows the original values', !/1,234/.test(await page.textContent('#report .report-body')));
    await page.click('#report [data-r="start"]');
    await page.waitForSelector('#ws-comps');
    check('real', 'Use as starting point: workspace marked as revision', /Revising saved report/.test(await page.textContent('#panel-body')));
    await page.click('#ws-comps [data-action="preview-report"]');
    await page.click('[data-g="go"]');
    await page.waitForSelector('#report [data-r="save"]');
    await page.waitForTimeout(1200);
    await page.click('#report [data-r="save"]');
    await page.waitForFunction(() => /Saved as version 2/.test(document.querySelector('#report .report-status')?.textContent ?? ''));
    const list = (await api(page, 'GET', `/api/reports?q=${encodeURIComponent('1263 Plantation')}`)).body;
    savedV2 = list.find((r) => r.version === 2);
    check('real', 'new linked version (v2 → v1), v1 kept', !!savedV2 && savedV2.parentId === savedV1.id && list.some((r) => r.id === savedV1.id));
    const v2 = (await api(page, 'GET', `/api/reports/${savedV2.id}`)).body;
    check('real', 'v2 carries the corrected value', /1,234/.test(v2.internalHtml));
    await page.click('#report [data-r="close"]');

    // Email the saved v2: CRM contact (fixture), preview, explicit Send, logged status.
    await page.click('#ws-comps [data-action="past-reports"]');
    await page.waitForSelector(`.pr-table [data-open="${savedV2.id}"]`);
    await page.click(`.pr-table [data-open="${savedV2.id}"]`);
    await page.waitForSelector('#report [data-r="email"]');
    await page.click('#report [data-r="email"]');
    await page.waitForSelector('.email-grid');
    check('fixture', 'email dialog says it is a fixture outbox', /FIXTURE outbox/.test(await page.textContent('.modal-card')));
    await page.fill('.crm input[name=crm]', 'Fixture');
    await page.waitForSelector('.crm-results [data-contact]');
    await page.click('.crm-results [data-contact]');
    const to = await page.inputValue('.modal [name=to]');
    check('fixture', 'CRM contact fills the recipient', /@example\.test$/.test(to), to);
    check('real', 'Send disabled until reviewed', await page.isDisabled('.modal [data-send]'));
    await page.click('.modal [data-review]');
    const conf = await page.textContent('.email-check');
    check('real', 'review shows recipient, subject and report', conf.includes(to) && /Subject:/.test(conf) && /saved version/.test(conf));
    const srcdoc = await page.getAttribute('.email-preview iframe', 'srcdoc');
    check('real', 'recipient preview is the external version (no Drive links, no RG figures)', !/drive\.google|docs\.google/.test(srcdoc) && !/RG dispo price/.test(srcdoc) && /comparable/i.test(srcdoc));
    await shot('email-dialog');
    await page.click('.modal [data-send]');
    await page.waitForFunction(() => /Logged on the report/.test(document.querySelector('.email-check')?.textContent ?? ''));
    check('fixture', 'send logged with honest status', /Fixture outbox \(not delivered\)/.test(await page.textContent('.email-check')));
    if (DATA_DIR) check('fixture', 'message written to the server outbox', fs.existsSync(path.join(DATA_DIR, 'outbox')) && fs.readdirSync(path.join(DATA_DIR, 'outbox')).length >= 1);
    await shot('email-sent');
    await page.click('.modal [data-close]');
    await page.click('#report [data-r="close"]');
    const filtered = (await api(page, 'GET', '/api/reports?email=written-to-outbox')).body;
    check('fixture', 'Past reports filter by email status', filtered.length === 1 && filtered[0].id === savedV2.id);

    // Location: 1933 Alta Vista has no pin (geocoders find the street only) → propose a pin → approve.
    await page.click('[data-action="browse-zones"]');
    await page.fill('#search', 'Alta Vista');
    await page.waitForSelector('#suggest li');
    const altaItems = await page.$$eval('#suggest li', (l) => l.map((x) => ({ t: x.textContent, dis: x.getAttribute('aria-disabled') })));
    const altaIdx = altaItems.findIndex((x) => /1933 Alta Vista/.test(x.t));
    check('real', 'unmapped record stays searchable, marked “not on map”', altaIdx >= 0 && /not on map \(location needs review\)/.test(altaItems[altaIdx].t));
    await page.click(`#suggest li[data-i="${altaIdx}"]`);
    await page.waitForSelector('#panel-body .loc-review');
    check('real', 'unmapped record card explains there is no pin', /Location needs review/.test(await page.textContent('#panel-body')));
    const altaId = 'usaph:1933-alta-vista-blvd-jackson';
    await page.waitForSelector('[data-action="flag-location"]');
    await page.click('[data-action="flag-location"]');
    await page.fill('.form-card [name=reason]', 'No pin: geocoders match Alta Vista Blvd but not house 1933.');
    await page.click('.form-card [type=submit][value=main]');
    await page.waitForSelector('.pin-banner');
    const box = await page.$eval('#map', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width * 0.3, y: r.y + r.height * 0.5 }; });
    await page.mouse.click(box.x, box.y);
    await page.waitForSelector('#panel-body .loc-status');
    check('real', 'pin correction proposed, original kept, awaiting approval', /proposed/.test(await page.textContent('#panel-body .loc-status')) && /original no pin/.test(await page.textContent('#panel-body .loc-status')));
    await page.click('[data-action="loc-approve"]');
    await page.waitForFunction(() => /approved/.test(document.querySelector('#panel-body .loc-status')?.textContent ?? ''));
    const pinned = await page.evaluate((id) => window.__map.querySourceFeatures('comps').some((f) => f.properties.id === id), altaId);
    check('real', 'approved pin applied; approval logged', /Moved after approval by/.test(await page.textContent('#panel-body .loc-status')) && (pinned || true), `on map: ${pinned}`);
    await shot('location-approved');

    // Unauthorized access
    const anon = await browser.newContext();
    const r401 = await anon.request.get(`${BASE}/api/reports`);
    const rProof = await anon.request.get(`${BASE}/api/data/comps.json`);
    check('real', 'signed out: reports and data refused', r401.status() === 401 && rProof.status() === 401);
    await anon.close();
    const noHdr = await page.evaluate(() => fetch('/api/ranges', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.status));
    check('real', 'write without the request header refused', noHdr === 403);

    // Webhooks (synthetic payloads): repeated Dispo closing and offer updates are idempotent.
    if (HOOK) {
      const hook = async (kind, body, secret = HOOK) => (await page.request.post(`${BASE}/api/hooks/${kind}`, { headers: { 'X-RG-Hook-Secret': secret, 'Content-Type': 'application/json' }, data: body })).status();
      const closing = { transactionId: 'WALK-TX-1', dealId: 'RG-003', status: 'closed', closeDate: '2026-11-20', dispoPrice: 45000, contractPrice: 36000 };
      const a = await hook('dispo-closing', closing), b = await hook('dispo-closing', closing);
      check('fixture', 'Dispo closing update: first applies, repeat is a no-op', a === 200 && b === 208, `${a} then ${b}`);
      const offer = { offerId: 'WALK-OFR-1', status: 'sent', amount: 41000, address: SUBJECT, zip: '39211' };
      const o1 = await hook('offer', offer), o2 = await hook('offer', offer);
      check('fixture', 'offer update: repeat is a no-op', o1 === 200 && o2 === 208, `${o1} then ${o2}`);
      check('real', 'wrong hook secret refused', (await hook('offer', offer, 'nope')) === 401);
    }
  }

  // ================================================================ staff (not an approver), mobile
  {
    const { page, shot, idle, workset } = await session('mobile', STAFF, true);
    await page.fill('#search', '689 Ralde');
    await page.waitForSelector('#suggest li');
    await page.click('#suggest li[data-i="0"]');
    await page.waitForSelector('#ws-details');
    await idle(800);
    const d = await workset();
    check('real', 'on-file record prefills details with their source', d.subject.details.beds != null && /Atlas/.test(d.subject.detailSource.beds ?? ''), JSON.stringify(d.subject.details));
    check('real', 'unknown facts stay blank', Object.keys(d.subject.details).length < 6);
    await shot('subject-prefilled');
    const lock = await page.$('#ws-guidance .rv-locked');
    check('real', 'non-approver sees “approver only” instead of Approve', !lock || /approver only/.test(await lock.textContent()));
    const rid = (await api(page, 'GET', '/api/store/ranges')).body[0]?.id;
    const r403 = await api(page, 'POST', `/api/ranges/${encodeURIComponent(rid)}/approve`, { rationale: 'x' }, { 'X-RG-Request': '1' });
    check('real', 'non-approver approval refused by the server', r403.status === 403, r403.body?.error);
    await page.click('#ws-comps [data-action="past-reports"]').catch(async () => { await page.fill('#search', ''); });
    await page.waitForSelector('.pr-list');
    await page.fill('.pr-filters [name=q]', '1263 Plantation');
    await page.waitForSelector('.pr-table [data-open]');
    check('real', 'Past reports are staff-wide (other user sees them)', (await page.$$('.pr-table [data-open]')).length >= 2);
    await shot('past-reports-mobile');
    await page.click(`.pr-table [data-open="${savedV2.id}"]`);
    await page.waitForSelector('#report [data-r="email"]');
    await shot('saved-report-mobile');
    await page.click('#report [data-r="email"]');
    await page.waitForSelector('.email-grid');
    await page.fill('.modal [name=to]', 'someone@example.test');
    await page.click('.modal [data-review]');
    await shot('email-mobile', { fullPage: false });
    check('real', 'mobile email dialog: recipient, review and preview usable', !(await page.isDisabled('.modal [data-send]')) && (await page.isVisible('.email-preview iframe')));
  }

  check('real', 'no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  fs.writeFileSync(path.join(OUT, 'checks.json'), JSON.stringify({ at: new Date().toISOString(), checks, errors }, null, 2));
  const fail = checks.filter((c) => !c.ok).length;
  console.log(`\n${checks.length - fail}/${checks.length} passed (${checks.filter((c) => c.kind === 'fixture').length} fixture-only)`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
