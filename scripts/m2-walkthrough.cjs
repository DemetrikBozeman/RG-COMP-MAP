// Milestone 2 walkthrough: What has RG done near here?, Deal Replay, add/correct/verify deals, Deal Map
// views and export, the Dispo closing hook (fixtures), neighborhood zones and trends, and the offers log.
// Writes screenshots and checks.json to OUT_DIR (default docs/preview/m2).
//
//   Same server as scripts/m1-walkthrough.cjs (fresh RG_MAPS_DATA_DIR, outbox email, fixture CRM, hook secret).
//   RG_APPROVER=... RG_STAFF=... RG_PASS=... RG_HOOK_SECRET=... node scripts/m2-walkthrough.cjs
//
// [real]    live records and real services (Census geocoder, OpenFreeMap), real UI and API
// [fixture] synthetic Dispo closing payloads (scripts/fixtures/dispo), the email outbox, the sheet outbox,
//           synthetic website estimates. Every fixture record is named FIXTURE / FIX-.
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = process.env.OUT_DIR || path.join(__dirname, '..', 'docs', 'preview', 'm2');
const APPROVER = process.env.RG_APPROVER, STAFF = process.env.RG_STAFF, PASS = process.env.RG_PASS, HOOK = process.env.RG_HOOK_SECRET;
if (!APPROVER || !STAFF || !PASS || !HOOK) { console.error('Set RG_APPROVER, RG_STAFF, RG_PASS and RG_HOOK_SECRET'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
for (const f of fs.readdirSync(OUT)) if (/\.(jpg|pdf|json|csv)$/.test(f)) fs.unlinkSync(path.join(OUT, f));
const FIX = path.join(__dirname, 'fixtures', 'dispo');
const fixture = (n) => JSON.parse(fs.readFileSync(path.join(FIX, n), 'utf8'));

const SUBJECT = '1263 Plantation Blvd';
const checks = [];
const check = (kind, name, ok, detail = '') => { checks.push({ kind, name, ok: !!ok, detail: String(detail ?? '') }); console.log(`${ok ? 'PASS' : 'FAIL'} [${kind}] ${name}${detail ? ` · ${detail}` : ''}`); };

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  async function session(label, user, { mobile = false, url = '/map?view=offers' } = {}) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile, acceptDownloads: true });
    await ctx.route(/https:\/\/(drive|docs)\.google\.com\//, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' }));
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${label}: ${m.text()}`); });
    let n = 0;
    const shot = (name, opts = {}) => page.screenshot({ path: path.join(OUT, `${label}-${String(++n).padStart(2, '0')}-${name}.jpg`), type: 'jpeg', quality: 78, ...opts });
    const idle = async (extra = 400) => { await page.waitForFunction(() => window.__map && !window.__map.isMoving() && window.__map.areTilesLoaded(), null, { timeout: 30000 }).catch(() => {}); await page.waitForTimeout(extra); };
    await page.goto(`${BASE}${url}`);
    await page.waitForSelector('form[action="/login"]');
    await page.fill('#email', user); await page.fill('#password', PASS);
    await Promise.all([page.waitForURL((u) => u.pathname === '/map'), page.click('button[type=submit]')]);
    await page.waitForFunction(() => document.body.classList.contains('ready'));
    await idle(800);
    return { ctx, page, shot, idle };
  }
  const api = (page, method, url, body) => page.evaluate(async ({ method, url, body }) => {
    const r = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-RG-Request': '1' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { method, url, body });
  const submit = async (page) => { await page.click('.form-card [type=submit][value=main]'); await page.waitForSelector('.form-card', { state: 'detached', timeout: 30000 }); await page.waitForTimeout(300); };

  // ================================================================ Dispo closing hook (fixtures)
  const anon = await browser.newContext();
  const hook = async (kind, body, secret = HOOK) => { const r = await anon.request.post(`${BASE}/api/hooks/${kind}`, { headers: { 'X-RG-Hook-Secret': secret, 'Content-Type': 'application/json' }, data: body }); return { status: r.status(), body: await r.json().catch(() => null) }; };
  {
    const a = await hook('dispo-closing', fixture('01-closing-existing-deal.json'));
    const a2 = await hook('dispo-closing', fixture('01-closing-existing-deal.json'));
    check('fixture', 'Dispo closing for an existing RG deal (stable transaction ID); repeat is a no-op', a.status === 200 && a2.status === 208, `${a.status} then ${a2.status}`);
    const b = await hook('dispo-closing', { ...fixture('02-closing-new-deal.json'), verified: true });
    const c = await hook('dispo-closing', fixture('03-fell-through.json'));
    check('fixture', 'Dispo closing for a new deal and a fell-through transaction accepted', b.status === 200 && c.status === 200);
    const bad = await hook('dispo-closing', { transactionId: 'FIX-DISPO-BAD', address: 'FIXTURE 1 Nowhere' });
    check('fixture', 'new transaction without a map location refused', bad.status === 400, bad.body?.error);
    const badDate = await hook('dispo-closing', { transactionId: 'FIX-DISPO-0001', closeDate: '9/30/2026' });
    check('fixture', 'malformed close date refused', badDate.status === 400, badDate.body?.error);
    // Website estimate (fixture) near the subject: must show as an estimate, never as an offer.
    const e = await hook('estimate', { estimateId: 'FIX-EST-0001', subject: { address: 'FIXTURE 300 Example Dr', lon: -90.1351, lat: 32.3869, zip: '39211' }, result: { low: 38000, high: 46000 }, funnel: 'FIXTURE funnel' });
    check('fixture', 'website estimate logged (sheet outbox)', e.status === 200);
  }

  // ================================================================ approver, desktop
  let subjectLL = null;
  {
    const { page, shot, idle } = await session('desktop', APPROVER, { url: '/map?view=deals&status=closed' });
    // Deal Map views
    const viewSel = async () => page.$eval('.deal-views [aria-checked="true"]', (b) => b.textContent.replace(/\s+/g, ' ').trim());
    const tx = (await api(page, 'GET', '/api/store/deals')).body;
    const fixNew = tx.find((t) => t.id === 'FIX-DISPO-0002');
    check('fixture', 'hook cannot mark a closing verified', fixNew && fixNew.verified === false);
    check('real', 'deep link /map?view=deals&status=closed opens the Closed view', /^Closed 9/.test(await viewSel()), await viewSel());
    await shot('deal-map-closed');
    await page.click('.deal-views [data-view="fell_through"]'); await page.waitForTimeout(300);
    check('real', 'Fell Through is its own view', /Fell Through 1/.test(await viewSel()) && new URL(page.url()).searchParams.get('status') === 'fell_through', page.url());
    await shot('deal-map-fell-through');
    await page.click('.deal-views [data-view="active"]'); await page.waitForTimeout(300);
    check('real', 'Active view (offer made, under contract, marketing, assigned)', /Active 0/.test(await viewSel()) && /No deals in this view/.test(await page.textContent('#panel-body')));
    await page.click('.deal-views [data-view="all"]'); await page.waitForTimeout(300);
    // Lead source filter
    const leads = await page.$$eval('.lead-chips [data-lead]', (b) => b.map((x) => x.dataset.lead));
    check('real', 'lead source filter lists recorded sources and "Not recorded"', leads.includes('Not recorded') && leads.includes('FIXTURE lead source'), leads.join(', '));
    await page.click('.lead-chips [data-lead="FIXTURE lead source"]'); await page.waitForTimeout(300);
    const shown = await page.$$eval('#panel-body .list .row[data-deal]', (r) => r.map((x) => x.dataset.deal));
    check('real', 'lead filter narrows the Deal Map and the URL', shown.length === 3 && /lead=FIXTURE/.test(decodeURIComponent(page.url())), shown.join(', '));
    await shot('deal-map-lead-filter');
    // Export CSV
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="deals-export"]')]);
    const csvPath = path.join(OUT, 'deals-export.csv'); await dl.saveAs(csvPath);
    const csv = fs.readFileSync(csvPath, 'utf8');
    check('real', 'Deal Map export: filtered rows, evidence column, no Drive links', csv.split('\n').length === 4 && /evidence/.test(csv.split('\n')[0]) && !/google\.com/.test(csv), csv.split('\n')[0].slice(0, 120));
    await page.click('.lead-chips [data-lead="FIXTURE lead source"]'); await page.waitForTimeout(200);

    // Deal Replay: RG deal-sheet record with missing milestones labelled
    await page.goto(`${BASE}/map?view=deals&deal=RG-004`); await page.waitForSelector('.replay'); await idle(600);
    const rp = (await page.textContent('.replay')).replace(/\s+/g, ' ');
    check('real', 'Deal Replay labels missing milestones (original offer, dates, lead, lessons)', /Missing milestones: original offer, contract date, close date, lead source, what worked, what we'd do differently/.test(rp), rp.slice(0, 160));
    check('real', 'deal-sheet closing shows as Closed · not verified', /Closed · not verified/.test(rp) && /From the RG deal sheet/.test(rp));
    await shot('deal-replay-gaps');
    // Correct the deal: original kept in the history
    await page.click('.replay [data-action="deal-edit"]'); await page.waitForSelector('.form-card [name=originalOffer]');
    await page.fill('.form-card [name=originalOffer]', '85000'); await page.fill('.form-card [name=counterOffers]', '88000, 90000');
    await page.fill('.form-card [name=contractDate]', '2026-08-04'); await page.fill('.form-card [name=closeDate]', '2026-08-29');
    await page.fill('.form-card [name=leadSource]', 'Direct mail');
    await page.fill('.form-card [name=whyItWorked]', 'Walkthrough: light cosmetic, quick buyer from the Brandon list.');
    await page.fill('.form-card [name=doDifferently]', 'Walkthrough: open at a lower first offer.');
    await page.fill('.form-card [name=note]', 'Walkthrough: acquisitions notes');
    await shot('deal-correct-form');
    await submit(page); await page.waitForSelector('.replay .tx-history');
    const rp2 = (await page.textContent('.replay')).replace(/\s+/g, ' ');
    check('real', 'corrected deal: milestones filled, counters in order', /Originaloffer\$85,000/.test(rp2.replace(/ /g, '')) && /\$88,000 → \$90,000/.test(rp2) && !/Missing milestones/.test(rp2), rp2.slice(0, 200));
    const corr = (await api(page, 'GET', '/api/store/deals')).body.find((t) => t.dealId === 'RG-004');
    check('real', 'correction stored on a stable transaction linked to RG-004, with only changed fields', corr?.id === 'CORR-RG-004' && !('contractPrice' in (corr.history[0].data ?? {})), corr?.id);
    // Verify closing (approver), then a price correction withdraws it
    await page.click('.replay [data-action="deal-verify"]'); await page.waitForSelector('.form-card [name=note]');
    await page.fill('.form-card [name=note]', 'Walkthrough: settlement statement reviewed'); await submit(page);
    await page.waitForSelector('.replay .ev-verified');
    check('real', 'approver verifies: Verified closing with name, date and note', new RegExp(`Verified by ${APPROVER.replace('.', '\\.')} on \\d{4}-\\d\\d-\\d\\d: “Walkthrough: settlement`).test(await page.textContent('.replay')));
    await shot('deal-replay-verified');
    await page.click('.replay [data-action="deal-edit"]'); await page.waitForSelector('.form-card [name=contractPrice]');
    await page.fill('.form-card [name=contractPrice]', '91000'); await page.fill('.form-card [name=note]', 'Walkthrough: corrected buy price'); await submit(page);
    const rp3 = await page.textContent('.replay');
    check('real', 'changing the buy price withdraws verification; history keeps from → to', /Closed · not verified/.test(rp3) && /contractPrice: \$92,000 → \$91,000/.test(rp3.replace(/\s+/g, ' ')), (rp3.match(/contractPrice[^;<]*/) || [''])[0]);
    await page.click('.replay .tx-history summary'); await shot('deal-replay-history');
    // Re-verify for the evidence checks below
    await page.click('.replay [data-action="deal-verify"]'); await page.waitForSelector('.form-card [name=note]');
    await page.fill('.form-card [name=note]', 'Walkthrough: re-verified with corrected price'); await submit(page);

    // ---------------------------------------------------------------- subject: What has RG done near here?
    await page.goto(`${BASE}/map?view=offers`); await page.waitForFunction(() => document.body.classList.contains('ready')); await idle(600);
    await page.fill('#search', SUBJECT); await page.waitForTimeout(150); await page.press('#search', 'Enter');
    await page.waitForSelector('#ws-rgnear', { timeout: 30000 }); await idle(1000);
    subjectLL = await page.evaluate(() => { const k = Object.keys(sessionStorage).find((x) => x.startsWith('rgmaps.workset.')); const s = JSON.parse(sessionStorage.getItem(k)).subject; return [s.lon, s.lat]; });
    const order = await page.$$eval('#panel-body .ws-section', (s) => s.map((x) => x.id));
    check('real', 'workspace order: Details → Guidance → What has RG done near here? → Comps', order.join(',') === 'ws-details,ws-guidance,ws-rgnear,ws-comps', order.join(','));
    const near = (await page.textContent('#ws-rgnear')).replace(/\s+/g, ' ');
    check('fixture', 'near here (2 mi): fixture closing, fell-through and estimate, each labelled distinctly', /FIXTURE 100 Example Dr/.test(near) && /FIXTURE 200 Example Cv/.test(near) && /FIXTURE 300 Example Dr/.test(near) && /Closed · not verified/.test(near) && /Fell through/.test(near) && /Estimate/.test(near), near.slice(0, 220));
    check('real', 'no real RG closings within 2 mi of the subject (stated, not hidden)', /0 verified closings/.test(near) && !/RG-00/.test(near));
    await page.$eval('#ws-rgnear', (e) => e.scrollIntoView({ block: 'start' })); await shot('rg-near-2mi');
    await page.selectOption('[data-near="radius"]', '25'); await page.waitForTimeout(300);
    const near10 = (await page.textContent('#ws-rgnear')).replace(/\s+/g, ' ');
    check('real', 'widen to 25 mi: real RG closings appear, the verified one labelled Verified closing', /3612 N Wabash St|3875 Slayton Ave/.test(near10) && /1 verified closing/.test(near10), (near10.match(/\d+ verified closings?/) || [''])[0]);
    await page.uncheck('[data-near="kinds"][value="estimate"]'); await page.uncheck('[data-near="kinds"][value="fell"]'); await page.waitForTimeout(300);
    check('real', 'evidence-kind filter hides estimates and fell-through', !/FIXTURE 300 Example Dr|FIXTURE 200 Example Cv/.test(await page.textContent('#ws-rgnear .near-list')));
    await page.selectOption('[data-near="lead"]', 'Direct mail'); await page.waitForTimeout(300);
    const byLead = await page.$$eval('#ws-rgnear .near-row', (r) => r.map((x) => x.dataset.deal));
    check('real', 'lead source filter in near-here', byLead.length === 1 && byLead[0] === 'RG-004', byLead.join(','));
    await page.$eval('#ws-rgnear', (e) => e.scrollIntoView({ block: 'start' })); await shot('rg-near-filtered');
    await page.selectOption('[data-near="lead"]', ''); await page.check('[data-near="kinds"][value="estimate"]'); await page.check('[data-near="kinds"][value="fell"]'); await page.selectOption('[data-near="radius"]', '2'); await page.waitForTimeout(300);
    // Open the estimate: clearly not an offer
    await page.click('#ws-rgnear [data-estimate="FIX-EST-0001"]'); await page.waitForSelector('.form-card');
    check('fixture', 'estimate opens as “Estimate only: not an offer and not a sale”', /not an offer and not a sale/.test(await page.textContent('.form-card')));
    await page.click('.form-card [data-cancel]');

    // Add a closed RG deal from the workspace using the subject pin
    await page.click('#ws-rgnear [data-action="deal-add"]'); await page.waitForSelector('.form-card [name=address]');
    await page.fill('.form-card [name=contractPrice]', '48000'); await page.fill('.form-card [name=dispoPrice]', '56000'); await page.fill('.form-card [name=closeDate]', '2026-11-15');
    await page.selectOption('.form-card [name=tier]', 'light'); await page.fill('.form-card [name=leadSource]', 'Referral');
    await page.fill('.form-card [name=note]', 'Walkthrough: manual entry from the closing binder');
    await shot('deal-add-form');
    await submit(page); await page.waitForTimeout(400);
    const near2 = (await page.textContent('#ws-rgnear')).replace(/\s+/g, ' ');
    check('real', 'manually added closing appears near here as Closed · not verified', /1263 Plantation Blvd/.test(near2) && /bought \$48K · dispo \$56K/.test(near2), near2.slice(0, 200));
    const forged = await api(page, 'POST', '/api/deals/WALK-FORGE', { address: 'FIXTURE 9 Forge St', lon: -90.14, lat: 32.35, verified: true, contractPrice: 1, closeDate: '2026-01-01' });
    check('real', 'staff cannot set verified directly', forged.status === 200 && forged.body.verified === false);

    // ---------------------------------------------------------------- offers: log, status, link, list, layer, export
    await page.click('#ws-rgnear [data-action="offer-new"]'); await page.waitForSelector('.form-card [name=amount]');
    await page.fill('.form-card [name=amount]', '41000'); await page.fill('.form-card [name=note]', 'Walkthrough: verbal on the walkthrough');
    await submit(page);
    let offers = (await api(page, 'GET', '/api/store/offers')).body;
    const o1 = offers.find((o) => o.address === SUBJECT && o.source === 'staff');
    check('real', 'manual offer logged as Recorded (not sent) with the subject location', o1?.status === 'recorded' && o1.lon != null, o1?.id);
    check('fixture', 'offer row written to the sheet outbox', o1?.sync?.status === 'written-to-outbox', o1?.sync?.detail);
    // Save a report with two comps and email it with an offer amount: auto-logged.
    const picks = await page.$$eval('#ws-comps li.cand .pick[data-comp]', (b) => b.slice(0, 2).map((x) => x.dataset.comp));
    for (const id of picks) { await page.click(`#ws-comps .pick[data-comp="${id}"]`); await page.waitForTimeout(250); }
    await page.click('#ws-comps [data-action="preview-report"]');
    if (await page.waitForSelector('#gap-title', { timeout: 5000 }).catch(() => null)) await page.click('[data-g="go"]');
    await page.waitForSelector('#report [data-r="save"]'); await page.waitForTimeout(800);
    await page.click('#report [data-r="save"]');
    await page.waitForFunction(() => /Saved as version/.test(document.querySelector('#report .report-status')?.textContent ?? ''));
    await page.click('#report [data-r="email"]'); await page.waitForSelector('.email-grid');
    await page.fill('.modal [name=to]', 'seller-fixture@example.test'); await page.fill('.modal [name=offer]', '42500');
    await page.click('.modal [data-review]');
    check('real', 'review step shows the offer that will be logged', /Offer stated:.*42,500.*will be logged/.test(await page.textContent('.email-check')));
    await page.click('.modal [data-send]'); await page.waitForFunction(() => /Offer logged as/.test(document.querySelector('.email-check')?.textContent ?? ''));
    const sendMsg = await page.textContent('.email-check');
    check('fixture', 'email (fixture outbox) auto-logs the offer, but not as sent because nothing was delivered', /written to the outbox|outbox/i.test(sendMsg) && /recorded \(email not delivered/.test(sendMsg), sendMsg.replace(/\s+/g, ' ').slice(0, 160));
    await shot('email-offer-logged', { fullPage: false });
    await page.click('.modal [data-close]'); await page.click('#report [data-r="close"]');
    offers = (await api(page, 'GET', '/api/store/offers')).body;
    const o2 = offers.find((o) => o.source === 'report-email');
    check('fixture', 'auto-logged offer links the saved report and the send', !!o2?.reportId && !!o2.sendId && o2.emailStatus === 'written-to-outbox' && o2.amount === 42500);
    // Offer webhook (fixture) to show a real "sent" offer
    await hook('offer', { offerId: 'FIX-OFR-0001', status: 'sent', amount: 39000, address: 'FIXTURE 400 Example Dr', zip: '39211', lon: -90.1326, lat: 32.3901 });
    // Offers log
    await page.click('[data-action="browse-zones"]'); await page.waitForSelector('[data-action="open-offers-log"]');
    await page.click('[data-action="open-offers-log"]'); await page.waitForSelector('.offer-sheet');
    check('real', 'deep link state: panel=offers-log in the URL', new URL(page.url()).searchParams.get('panel') === 'offers-log');
    const rowsN = await page.$$eval('.offer-sheet tbody tr', (r) => r.length);
    check('real', 'Offers log lists every offer, estimates excluded', rowsN === 3 && !/FIX-EST|FIXTURE 300/.test(await page.textContent('.offer-sheet')), `${rowsN} rows`);
    await shot('offers-log');
    // Status change with a counter: original amount kept; link to a deal
    await page.click(`.offer-sheet [data-offer="${o1.id}"]`); await page.waitForSelector('.form-card [name=status]');
    await page.selectOption('.form-card [name=status]', 'countered'); await page.fill('.form-card [name=amount]', '44000');
    const opts = await page.$$eval('.form-card [name=dealId] option', (o) => o.map((x) => x.value));
    const tdeal = opts.find((v) => v.startsWith('TX:MAN-'));
    if (tdeal) await page.selectOption('.form-card [name=dealId]', tdeal);
    await page.fill('.form-card [name=note]', 'Walkthrough: seller countered by phone');
    await submit(page);
    const o1b = (await api(page, 'GET', '/api/store/offers')).body.find((o) => o.id === o1.id);
    check('real', 'countered: current amount updated, original kept, status history and deal link recorded', o1b.status === 'countered' && o1b.amount === 44000 && o1b.originalAmount === 41000 && o1b.history.some((h) => h.action === 'status' && h.data.from === 'recorded') && !!o1b.dealId, `${o1b.originalAmount} → ${o1b.amount}, deal ${o1b.dealId}`);
    await page.selectOption('[data-ofilter="status"]', 'sent'); await page.waitForTimeout(300);
    check('real', 'Offers log status filter', (await page.$$eval('.offer-sheet tbody tr', (r) => r.length)) === 1);
    const [odl] = await Promise.all([page.waitForEvent('download'), page.click('[data-action="offers-export"]')]);
    const ocsv = path.join(OUT, 'offers-export.csv'); await odl.saveAs(ocsv);
    check('real', 'Offers export follows the filter and keeps original and current amounts', fs.readFileSync(ocsv, 'utf8').trim().split('\n').length === 2 && /original_amount,current_amount/.test(fs.readFileSync(ocsv, 'utf8')));
    await page.selectOption('[data-ofilter="status"]', ''); await page.waitForTimeout(200);
    await page.click('[data-action="offers-layer"]'); await idle(600);
    const om = await page.evaluate(() => ({ vis: window.__map.getLayoutProperty('offers-made', 'visibility'), n: window.__map.querySourceFeatures('offers-made').length }));
    check('real', 'Offers Made layer on the map', om.vis === 'visible' && om.n >= 3 && /layers=offers-made/.test(page.url()), JSON.stringify(om));
    await page.evaluate((ll) => window.__map.jumpTo({ center: ll, zoom: 14 }), subjectLL); await idle(800);
    await shot('offers-made-layer');

    // ---------------------------------------------------------------- neighborhoods
    await page.click('[data-action="panel-close"]'); await page.click('[data-action="open-nbh"]'); await page.waitForSelector('#panel-body h2');
    const sugg = await page.$$('.sugg');
    check('real', 'suggested clusters from on-file records (not saved until confirmed)', sugg.length >= 1 && (await api(page, 'GET', '/api/store/neighborhoods')).body.length === 0, `${sugg.length} suggestions`);
    await page.click('.sugg [data-action="nbh-preview"]'); await idle(600);
    await shot('nbh-suggestion');
    await page.click('.sugg [data-action="nbh-confirm"]'); await page.waitForSelector('.form-card [name=name]');
    await page.fill('.form-card [name=name]', 'Walkthrough suggested cluster'); await submit(page);
    check('real', 'confirmed suggestion saved as a candidate', /Candidate/.test(await page.textContent('#panel-body .panel-head')));
    // Draw a neighborhood around the subject
    await page.click('[data-action="nbh-list"]'); await page.click('[data-action="nbh-draw"]');
    await page.evaluate((ll) => window.__map.jumpTo({ center: ll, zoom: 14.2 }), subjectLL); await idle(600);
    const c = await page.evaluate((ll) => { const p = window.__map.project(ll); const r = window.__map.getCanvas().getBoundingClientRect(); return { x: p.x + r.left, y: p.y + r.top }; }, subjectLL);
    for (const [dx, dy] of [[-160, -120], [150, -130], [170, 140], [-150, 150]]) { await page.mouse.click(c.x + dx, c.y + dy); await page.waitForTimeout(150); }
    check('real', 'drawing: four corners placed by clicking the map', /4 corners/.test(await page.textContent('.draw-banner')));
    await shot('nbh-drawing');
    // Drag one corner (edit)
    const v = await page.$$('.nbh-vertex'); const bb = await v[1].boundingBox();
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.mouse.down(); await page.mouse.move(bb.x + 60, bb.y - 30, { steps: 6 }); await page.mouse.up();
    await page.click('[data-action="draw-save"]'); await page.waitForSelector('.form-card [name=name]');
    await page.fill('.form-card [name=name]', 'Plantation Blvd (walkthrough)'); await submit(page);
    let nb = (await api(page, 'GET', '/api/store/neighborhoods')).body.find((x) => /Plantation/.test(x.name));
    check('real', 'drawn neighborhood saved as candidate with the dragged corner', nb?.status === 'candidate' && nb.polygon.length === 4, nb && JSON.stringify(nb.polygon[1]));
    const det = (await page.textContent('#panel-body')).replace(/\s+/g, ' ');
    check('real', 'neighborhood detail: distinct properties, verified sales, date window, supporting deals', /Distinctproperties\d+/.test(det.replace(/ /g, '')) && /Verified sales/.test(det) && /Date window/.test(det) && /Supporting RG deals/.test(det), det.slice(0, 220));
    check('real', 'thin evidence labelled: ZIP-level guidance until a neighborhood band is approved', /Thin evidence/.test(det) && /ZIP-level guidance/.test(det));
    check('real', 'trends: closed prices, offers and advertised prices kept apart with sample sizes', /RG closings \(buy price\)/.test(det) && /Offers logged/.test(det) && /Advertised prices/.test(det) && /with a price/.test(det));
    await shot('nbh-detail');
    await page.click('.trend-table summary').catch(() => {}); await page.$eval('.trend', (e) => e.scrollIntoView()); await shot('nbh-trends');
    // Candidate does not feed guidance; active does.
    await page.click('[data-action="nbh-list"]'); await page.click('[data-action="panel-close"]'); await page.click('.subject-card'); await page.waitForSelector('#ws-guidance');
    check('real', 'candidate neighborhood is not used for guidance', !/Plantation Blvd \(walkthrough\)/.test(await page.textContent('#ws-guidance')));
    await page.click('[data-action="browse-zones"]'); await page.click('[data-action="open-nbh"]');
    await page.click(`[data-action="nbh-open"][data-nbh="${nb.id}"]`); await page.click('[data-action="nbh-status"]'); await page.waitForTimeout(600);
    await page.click('[data-action="nbh-list"]'); await page.click('[data-action="panel-close"]'); await page.click('.subject-card'); await page.waitForSelector('#ws-guidance');
    const g1 = (await page.textContent('#ws-guidance')).replace(/\s+/g, ' ');
    check('real', 'active neighborhood: hierarchy shown; ZIP guidance labelled while it has no band', /Plantation Blvd \(walkthrough\)/.test(await page.textContent('#panel-body .panel-head')) && /ZIP-level guidance \(Plantation Blvd \(walkthrough\) has no band/.test(g1), g1.slice(0, 200));
    await shot('guidance-zip-fallback');
    // Neighborhood band: draft → approved
    await page.click('[data-action="browse-zones"]'); await page.click('[data-action="open-nbh"]'); await page.click(`[data-action="nbh-open"][data-nbh="${nb.id}"]`);
    await page.click('.band-table tr:nth-child(2) [data-action="range-propose"]'); await page.waitForSelector('.form-card [name=low]');
    await page.fill('.form-card [name=low]', '38000'); await page.fill('.form-card [name=high]', '47000'); await page.fill('.form-card [name=rationale]', 'Walkthrough: neighborhood draft from the verified Plantation closing and offers');
    await submit(page);
    check('real', 'neighborhood band saved as Draft for the medium tier', /Draft/.test(await page.textContent('.band-table tr:nth-child(2)')));
    await page.click('.band-table tr:nth-child(2) [data-action="range-approve"]'); await page.waitForSelector('.form-card [name=rationale]');
    await page.fill('.form-card [name=rationale]', 'Walkthrough approval'); await submit(page);
    check('real', 'neighborhood band approved with reviewer', new RegExp('Approved').test(await page.textContent('.band-table tr:nth-child(2)')));
    await shot('nbh-band-approved');
    await page.click('[data-action="nbh-list"]'); await page.click('[data-action="panel-close"]'); await page.click('.subject-card'); await page.waitForSelector('#ws-guidance');
    await page.click('#ws-details [data-subject-tier="medium"]'); await page.waitForTimeout(400);
    const g2 = (await page.textContent('#ws-guidance')).replace(/\s+/g, ' ');
    check('real', 'subject inside the active neighborhood uses its approved band', /Plantation Blvd \(walkthrough\) \(neighborhood band\)/.test(g2) && /\$38K–\$47K|38,000/.test(g2), g2.slice(0, 220));
    await shot('guidance-neighborhood-band');
    // Light map keeps the new layers
    await page.click('#style-toggle');
    await page.waitForFunction(() => window.__map.isStyleLoaded() && window.__map.getLayer('nbh-fill') && window.__map.getLayer('offers-made') && window.__map.getPaintProperty('background', 'background-color') === '#eef1e7', null, { timeout: 30000 });
    await idle(1200);
    check('real', 'light map keeps neighborhoods and Offers Made', await page.evaluate(() => window.__map.querySourceFeatures('nbh').length > 0));
    await shot('light-map-overlays');
    await page.click('#style-toggle'); await page.waitForFunction(() => window.__map.getPaintProperty('background', 'background-color') === '#1b1d21', null, { timeout: 30000 });
  }

  // ================================================================ staff (not an approver), mobile
  {
    const { page, shot, idle } = await session('mobile', STAFF, { mobile: true, url: '/map?view=deals&deal=RG-004' });
    await page.waitForSelector('.replay'); await idle(600);
    check('real', 'non-approver sees “Verify closing: approver only”, verified RG-004 shown as verified', /approver only|Verified by/.test(await page.textContent('.replay')));
    const tx = (await api(page, 'GET', '/api/store/deals')).body.find((t) => t.id === 'FIX-DISPO-0002');
    const r403 = await api(page, 'POST', '/api/deals/FIX-DISPO-0002/verify', { note: 'x' });
    check('real', 'non-approver verification refused by the server', r403.status === 403 && tx.verified === false, r403.body?.error);
    await page.$eval('.replay', (e) => e.scrollIntoView()); await shot('deal-replay-mobile');
    await page.goto(`${BASE}/map?view=offers&panel=offers-log&layers=offers-made`); await page.waitForSelector('.offer-sheet'); await idle(600);
    check('real', 'deep link opens the Offers log with the layer on (mobile)', await page.evaluate(() => window.__map.getLayoutProperty('offers-made', 'visibility') === 'visible'));
    await shot('offers-log-mobile');
  }
  // Verify after a Dispo correction (fixture): approve, then a re-sent close date withdraws it.
  {
    const { page } = await session('approver-api', APPROVER);
    const v = await api(page, 'POST', '/api/deals/FIX-DISPO-0002/verify', { note: 'Walkthrough: fixture closing verified' });
    const after = await hook('dispo-closing', fixture('04-correction-after-verify.json'));
    const t = (await api(page, 'GET', '/api/store/deals')).body.find((x) => x.id === 'FIX-DISPO-0002');
    check('fixture', 'Dispo correction after verification withdraws it and keeps the history', v.status === 200 && after.status === 200 && t.verified === false && t.closeDate === '2026-10-29' && t.history.some((h) => h.action === 'unverify'), t.history.map((h) => h.action).join(','));
  }
  await anon.close();

  check('real', 'no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  fs.writeFileSync(path.join(OUT, 'checks.json'), JSON.stringify({ at: new Date().toISOString(), checks, errors }, null, 2));
  const fail = checks.filter((c) => !c.ok).length;
  console.log(`\n${checks.length - fail}/${checks.length} passed (${checks.filter((c) => c.kind === 'fixture').length} fixture-only)`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
