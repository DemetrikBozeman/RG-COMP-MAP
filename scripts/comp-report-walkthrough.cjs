// Release check for subject search, comp selection and the printable comp report. Drives the
// signed-in map through the server with real input. Usage:
//   npm run build && RG_MAPS_USERS_FILE=... node server/index.mjs &
//   RG_USER=acq@... RG_PASS=... node scripts/comp-report-walkthrough.cjs
// Writes screenshots, report PDFs and checks.json to OUT_DIR (default docs/preview/comp-report).
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = process.env.OUT_DIR || path.join(__dirname, '..', 'docs', 'preview', 'comp-report');
const USER = process.env.RG_USER, PASS = process.env.RG_PASS;
if (!USER || !PASS) { console.error('Set RG_USER and RG_PASS'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });

const ABSENT = process.env.SUBJECT_ABSENT || '1200 N State St, Jackson';
const AMBIGUOUS = process.env.SUBJECT_AMBIGUOUS || '200 E Main St';

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail: String(detail ?? '') }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` · ${detail}` : ''}`); };

  async function session(label, mobile = false) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${label}: ${m.text()}`); });
    let n = 0;
    const shot = (name, opts = {}) => page.screenshot({ path: path.join(OUT, `${label}-${String(++n).padStart(2, '0')}-${name}.jpg`), type: 'jpeg', quality: 80, ...opts });
    const idle = async (extra = 400) => {
      await page.waitForFunction(() => window.__map && !window.__map.isMoving() && window.__map.areTilesLoaded(), null, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(extra);
    };
    const workset = () => page.evaluate(() => { const k = Object.keys(sessionStorage).find((x) => x.startsWith('rgmaps.workset.')); return k ? JSON.parse(sessionStorage.getItem(k)) : { picks: [], subject: null }; });
    const picks = async () => (await workset()).picks.map((p) => p.id);
    await page.goto(`${BASE}/map?view=offers`);
    await page.waitForSelector('form[action="/login"]');
    await page.fill('#email', USER); await page.fill('#password', PASS);
    await Promise.all([page.waitForURL((u) => u.pathname === '/map'), page.click('button[type=submit]')]);
    await page.waitForFunction(() => document.body.classList.contains('ready'));
    await idle(1000);
    const subjectSearch = async (q) => {
      // One search box: an address not on file goes to the geocoder on Enter.
      await page.fill('#search', q);
      await page.press('#search', 'Enter');
    };
    return { ctx, page, shot, idle, workset, picks, subjectSearch, viewport };
  }

  // ================================================================ desktop
  {
    const s = await session('desktop');
    const { page, shot, idle, picks, workset } = s;
    const counts = await page.$$eval('.legend-item[data-comp-source]', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    check('legend source counts 8 / 33 / 36', /RG.*8$/.test(counts.find((t) => /RG/.test(t)) ?? '') && counts.some((t) => /Atlas.*33$/.test(t)) && counts.some((t) => /USA Property Hunters.*36$/.test(t)), counts.join(' | '));
    await shot('offer-map');

    // ---- 1. Address not on file.
    await s.subjectSearch(ABSENT);
    await page.waitForFunction(() => document.querySelector('.subject-pin') || document.querySelector('#suggest li[data-i]') || /No address|unavailable/.test(document.querySelector('#suggest')?.textContent ?? ''), null, { timeout: 20000 });
    if (!(await page.$('.subject-pin'))) {
      // More than one candidate: confirm the first geocoder (not on-file) result.
      const opts = await page.$$eval('#suggest li[data-i]', (li) => li.map((x) => x.textContent));
      check('absent address: candidates offered', opts.length > 0, opts.join(' / '));
      const i = opts.findIndex((t) => !t.startsWith('On file'));
      await page.click(`#suggest li[data-i="${i}"]`);
    }
    await page.waitForSelector('.subject-pin'); await idle(800);
    let w = await workset();
    check('absent address: subject set from geocoder, not a record', w.subject && w.subject.provider !== 'record', `${w.subject?.label} via ${w.subject?.provider}, ZIP ${w.subject?.zip}, zone ${w.subject?.zoneName ?? 'none'}`);
    const panel1 = await page.textContent('#panel-body');
    check('absent address: panel shows ZIP and zone status', /ZIP/.test(panel1) && (/Outside mapped zones|Offer zone/.test(panel1)), panel1.slice(0, 160).replace(/\s+/g, ' '));
    const nearby = await page.$$eval('#panel-body .list.evidence li.pickable', (li) => li.map((x) => x.textContent.replace(/\s+/g, ' ')));
    check('absent address: nearby comps with distance', nearby.length > 0 && nearby.every((t) => / mi\b/.test(t)), `${nearby.length} comps, first: ${nearby[0]}`);
    const compCount = await page.evaluate(async () => (await window.__map.getSource('comps').getData()).features.length);
    await shot('subject-absent-address');

    // ---- 2. Select two comps from the list.
    // Requirements default to 2 mi; widen when fewer than two candidates are nearby.
    while ((await page.$$('#panel-body .list.evidence li.pickable .pick')).length < 2) { await page.click('#ws-comps .notice [data-action="req-widen"]'); await page.waitForTimeout(250); }
    await page.click('#panel-body .list.evidence li.pickable:nth-child(1) .pick'); await page.waitForTimeout(200);
    await page.click('#panel-body .list.evidence li.pickable:nth-child(2) .pick');
    const fromList = await picks();
    check('list: two comps selected', fromList.length === 2, fromList.join(', '));
    check('list: buttons show selected state', (await page.$$eval('#panel-body .pick[aria-pressed="true"]', (b) => b.length)) >= 2);

    // ---- 3. Select one comp from the map popup.
    await page.evaluate(() => window.__map.jumpTo({ zoom: 12.3 }));
    await idle(800);
    const top = await page.evaluate(() => document.getElementById('map').getBoundingClientRect().top);
    const dots = await page.evaluate(([t, picked]) => window.__map.queryRenderedFeatures({ layers: ['comps-dots'] })
      .filter((f) => !picked.includes(f.properties.id))
      .map((f) => { const p = window.__map.project(f.geometry.coordinates); return { id: f.properties.id, x: p.x, y: p.y + t }; }), [top, fromList]);
    const target = dots.find((d) => d.x > 380 && d.x < 1440 - 460 && d.y > 140 && d.y < 860);
    await page.mouse.move(target.x, target.y, { steps: 8 }); await page.mouse.click(target.x, target.y);
    await page.waitForSelector('.pick-popup');
    await shot('map-popup');
    await page.click('.pick-popup [data-map-pick]');
    const afterMap = await picks();
    check('map: popup Select adds comp', afterMap.length === 3 && afterMap[2] === target.id, target.id);
    check('map: popup and drawer stay in sync', (await page.getAttribute('.pick-popup [data-map-pick]', 'aria-pressed')) === 'true'
      && (await page.getAttribute(`#panel-body .pick[data-comp="${target.id}"]`, 'aria-pressed')) === 'true');
    check('map: numbered ring layer shows all picks', (await page.evaluate(() => window.__map.queryRenderedFeatures({ layers: ['comps-picked'] }).length)) >= 1);
    // Unselect from the drawer and reselect from the map, to check the toggle both ways.
    await page.click(`#panel-body .pick[data-comp="${target.id}"]`);
    check('drawer: remove updates the popup', (await page.getAttribute('.pick-popup [data-map-pick]', 'aria-pressed')) === 'false');
    await page.click('.pick-popup [data-map-pick]');
    check('map: reselect', (await picks()).length === 3);
    await page.keyboard.press('Escape');

    // ---- 4. Filters, pan and zoom keep the picks.
    const before = await picks();
    const srcBtns = await page.$$('.legend-item[data-comp-source]');
    check('filters: source toggles found', srcBtns.length === 3);
    for (const src of ['rg', 'atlas', 'usaph']) await page.click(`.legend-item[data-comp-source="${src}"]`);
    await idle(300);
    await page.evaluate(() => { window.__map.jumpTo({ center: [-90.3, 32.2], zoom: 10 }); });
    await idle(600);
    check('filters off + pan/zoom: picks unchanged', JSON.stringify(await picks()) === JSON.stringify(before));
    const ringsWithSourcesOff = await page.evaluate(async () => (await window.__map.getSource('comps').getData()).features.filter((f) => f.properties.pick > 0).length);
    check('filters off: picked comps still drawn', ringsWithSourcesOff === 3, String(ringsWithSourcesOff));
    check('filters off: unpicked comps hidden', (await page.evaluate(async () => (await window.__map.getSource('comps').getData()).features.length)) === 3);
    await shot('filters-off-picks-kept');
    for (const src of ['rg', 'atlas', 'usaph']) await page.click(`.legend-item[data-comp-source="${src}"]`);
    await idle(300);

    // ---- 5. Ambiguous address, then keep the comp set, landing outside a mapped zone if possible.
    await s.subjectSearch(AMBIGUOUS);
    await page.waitForSelector('#suggest .sg-status', { timeout: 20000 });
    await page.waitForFunction(() => /possible matches|No address|unavailable/.test(document.querySelector('#suggest').textContent), null, { timeout: 20000 });
    const amb = await page.$$eval('#suggest li[data-i]', (li) => li.map((x) => x.textContent.replace(/\s+/g, ' ')));
    check('ambiguous: staff must confirm among matches', amb.length > 1 && /possible matches/.test(await page.textContent('#suggest')), amb.join(' / '));
    await shot('subject-ambiguous-list');
    // Braxton (ZIP 39044) is in the metro but outside the mapped offer zones.
    const bi = amb.findIndex((t) => /Braxton/.test(t));
    await page.click(`#suggest li[data-i="${bi >= 0 ? bi : amb.length - 1}"]`);
    await page.waitForSelector('.modal');
    check('subject change asks keep or clear', /Keep comps/.test(await page.textContent('.modal')));
    await shot('keep-or-clear');
    await page.click('.modal [data-k="keep"]');
    await idle(1000);
    w = await workset();
    check('keep: comp set unchanged after subject change', JSON.stringify(w.picks.map((p) => p.id)) === JSON.stringify(before));
    const panel2 = await page.textContent('#panel-body');
    check('outside zone: stated clearly', /Outside the mapped offer zones/.test(panel2), `${w.subject.label} · zone ${w.subject.zoneName ?? 'none'}`);
    check('outside zone: nearby comps listed, or Widen offered when none are in range', (await page.$$('#panel-body .list.evidence li.pickable')).length > 0 || !!(await page.$('#ws-comps .notice [data-action="req-widen"]')));
    await shot('subject-outside-zone');

    // ---- 6. Geocoder unavailable: error, subject and comps preserved.
    const keep = JSON.stringify(await workset());
    await page.route('**/api/geocode*', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"Geocoder unavailable","unavailable":true}' }));
    await s.subjectSearch('4500 Somewhere Ln, Jackson');
    await page.waitForSelector('#suggest [role="alert"]');
    check('geocoder down: clear error', /unavailable/.test(await page.textContent('#suggest [role="alert"]')));
    check('geocoder down: subject and comps preserved', JSON.stringify(await workset()) === keep);
    await shot('geocoder-unavailable');
    await page.unroute('**/api/geocode*');
    await page.keyboard.press('Escape');

    // ---- 7. Back to the in-zone subject (keep), add a note, open the report.
    await s.subjectSearch(ABSENT);
    await page.waitForFunction(() => document.querySelector('.modal') || document.querySelector('#suggest li[data-i]'), null, { timeout: 20000 });
    if (!(await page.$('.modal'))) { const opts = await page.$$eval('#suggest li[data-i]', (li) => li.map((x) => x.textContent)); await page.click(`#suggest li[data-i="${opts.findIndex((t) => !t.startsWith('On file'))}"]`); await page.waitForSelector('.modal'); }
    await page.click('.modal [data-k="keep"]'); await idle(800);
    await page.click('#tray .tray-toggle');
    const note = 'Similar lot, needs roof. Weight this one higher.';
    await page.fill('#tray textarea[data-tray-note]', note);
    check('tray: count and numbered items', (await page.textContent('#tray .tray-count')).trim() === '3' && (await page.$$('#tray .tray-list > li')).length === 3);
    await shot('tray-open');
    const selected = await picks();
    await page.click('#tray [data-tray-print]'); await page.waitForSelector('[data-g="go"], #report', { timeout: 15000 }); if (await page.$('[data-g="go"]')) await page.click('[data-g="go"]');
    await page.waitForSelector('#report .report-map, #report .report-map-host p.muted:not(:has-text("Rendering"))', { timeout: 30000 });
    const ids = await page.$$eval('#report [data-report-comp]', (s) => s.map((x) => x.dataset.reportComp));
    check('report: exactly the selected comps, in order', JSON.stringify(ids) === JSON.stringify(selected), ids.join(', '));
    check('report: numbered map pins', (await page.$$eval('#report .report-map .pin', (p) => p.map((x) => x.textContent))).join(',') === `S,${selected.map((_, i) => i + 1).join(',')}`);
    check('report: map image rendered', !!(await page.$('#report .report-map img')));
    check('report: staff note included', (await page.textContent('#report')).includes(note));
    const head = await page.textContent('#report .report-head');
    check('report: date, subject and zone in header', /Report date/.test(head) && /1200/.test(head) && /(ZIP)/.test(head), head.replace(/\s+/g, ' ').slice(0, 200));
    check('report: side-by-side table', (await page.$$('#report table.cmp')).length >= 1);
    check('report: Drive links with status', (await page.$$eval('#report .comp-detail', (s) => s.filter((x) => /drive\.google\.com/.test(x.innerHTML)).length)) >= 1);
    await shot('report-preview', { fullPage: false });

    // Selection changes after opening do not change the open report.
    await page.evaluate(() => document.querySelector('#tray [data-tray-remove]').click());
    check('report: snapshot unaffected by later selection changes', (await page.$$('#report [data-report-comp]')).length === 3 && (await picks()).length === 2);
    await page.emulateMedia({ media: 'print' });
    const appHidden = await page.evaluate(() => getComputedStyle(document.querySelector('.topbar')).display === 'none' && getComputedStyle(document.querySelector('.report-toolbar')).display === 'none');
    check('print: only the report prints', appHidden);
    await shot('print-media', { fullPage: true });
    await page.pdf({ path: path.join(OUT, 'comp-report-desktop.pdf'), format: 'Letter', printBackground: true });
    check('print: PDF written', fs.statSync(path.join(OUT, 'comp-report-desktop.pdf')).size > 50000, `${Math.round(fs.statSync(path.join(OUT, 'comp-report-desktop.pdf')).size / 1024)} KB`);
    await page.emulateMedia({ media: 'screen' });
    await page.click('#report [data-r="close"]');
    check('report closes', !(await page.$('#report')));

    // Photos that fail to load: the report keeps the private folder link and still prints.
    await page.route('**/static.wixstatic.com/**', (r) => r.abort());
    const withPhotos = await page.evaluate(() => 1);
    void withPhotos;
    // Pick a market comp with listing photos so the fallback has something to replace.
    const photoComp = await page.evaluate(async () => { const r = await fetch('/api/data/comps.json'); const j = await r.json(); return (j.comps ?? j).find((c) => c.photos?.gallery?.length && c.lon != null && c.drive)?.id; });
    if (photoComp) {
      await page.evaluate((id) => { const k = Object.keys(sessionStorage).find((x) => x.startsWith('rgmaps.workset.')); const j = JSON.parse(sessionStorage.getItem(k)); j.picks.push({ id, note: '', addedAt: Date.now() }); sessionStorage.setItem(k, JSON.stringify(j)); }, photoComp);
      await page.reload(); await page.waitForFunction(() => document.body.classList.contains('ready'));
      await page.click('#tray .tray-toggle');
      await page.click('#tray [data-tray-print]'); await page.waitForSelector('[data-g="go"], #report', { timeout: 15000 }); if (await page.$('[data-g="go"]')) await page.click('[data-g="go"]');
      await page.waitForSelector(`#report [data-report-comp="${photoComp}"] .photo-missing`, { timeout: 15000 }).catch(() => {});
      const sec = await page.$eval(`#report [data-report-comp="${photoComp}"]`, (x) => ({ missing: x.querySelectorAll('.photo-missing').length, drive: /drive\.google\.com/.test(x.innerHTML) }));
      check('photo failure: placeholder plus private folder link', sec.missing > 0 && sec.drive, `${photoComp}: ${sec.missing} placeholders`);
      await page.pdf({ path: path.join(OUT, 'comp-report-photos-failed.pdf'), format: 'Letter', printBackground: true });
      check('photo failure: still prints', fs.statSync(path.join(OUT, 'comp-report-photos-failed.pdf')).size > 20000);
      await page.click('#report [data-r="close"]');
    } else check('photo failure: comp with photos found', false);
    await page.unroute('**/static.wixstatic.com/**');

    // ---- 8. Change subject and clear the comp set.
    await s.subjectSearch(AMBIGUOUS);
    await page.waitForFunction(() => /possible matches/.test(document.querySelector('#suggest').textContent), null, { timeout: 20000 });
    await page.click('#suggest li[data-i="0"]');
    await page.waitForSelector('.modal');
    await page.click('.modal [data-k="clear"]'); await idle(500);
    check('clear: subject change can clear the comp set', (await picks()).length === 0 && (await workset()).subject.label);
    check('subject search never creates a comp', compCount == null || compCount === (await page.evaluate(async () => (await window.__map.getSource('comps').getData()).features.length)));
    await s.ctx.close();
  }

  // ================================================================ mobile
  {
    const s = await session('mobile', true);
    const { page, shot, idle, picks } = s;
    await s.subjectSearch(ABSENT);
    await page.waitForFunction(() => document.querySelector('.subject-pin') || document.querySelector('#suggest li[data-i]'), null, { timeout: 20000 });
    if (!(await page.$('.subject-pin'))) { const opts = await page.$$eval('#suggest li[data-i]', (li) => li.map((x) => x.textContent)); await page.click(`#suggest li[data-i="${opts.findIndex((t) => !t.startsWith('On file'))}"]`); }
    await page.waitForSelector('.subject-pin'); await idle(800);
    await shot('subject');
    await page.tap('.sheet-handle'); await page.waitForTimeout(400); // open the drawer fully
    while ((await page.$$('#panel-body .list.evidence li.pickable .pick')).length < 2) { await page.tap('#ws-comps .notice [data-action="req-widen"]'); await page.waitForTimeout(250); }
    for (const n of [1, 2]) { await page.$eval(`#panel-body .list.evidence li.pickable:nth-child(${n}) .pick`, (e) => e.scrollIntoView({ block: 'center' })); await page.tap(`#panel-body .list.evidence li.pickable:nth-child(${n}) .pick`); await page.waitForTimeout(200); }
    check('mobile: picks from list', (await picks()).length === 2);
    await page.tap('#tray .tray-toggle');
    await shot('tray');
    await page.tap('#tray [data-tray-print]'); await page.waitForSelector('[data-g="go"], #report', { timeout: 15000 }); if (await page.$('[data-g="go"]')) await page.click('[data-g="go"]');
    await page.waitForSelector('#report .report-map, #report .report-map-host p.muted:not(:has-text("Rendering"))', { timeout: 30000 });
    check('mobile: report has the 2 comps', (await page.$$('#report [data-report-comp]')).length === 2);
    await shot('report');
    await page.pdf({ path: path.join(OUT, 'comp-report-mobile.pdf'), format: 'Letter', printBackground: true }).catch(() => {});
    await s.ctx.close();
  }

  // ================================================================ signed out
  {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    for (const p of ['/api/geocode?q=1200+N+State+St', '/api/data/comps.json', '/api/data/deals.json', '/api/data/sources.json']) {
      const r = await page.request.get(BASE + p);
      const body = await r.text();
      check(`signed out: ${p} refused`, r.status() === 401 && !/drive\.google|folders\//.test(body), r.status());
    }
    for (const p of ['/map', '/login', '/embed.html']) {
      const body = await (await page.request.get(BASE + p)).text();
      check(`signed out: ${p} has no Drive links`, !/drive\.google|folders\//.test(body));
    }
    await ctx.close();
  }

  await browser.close();
  check('no page errors', errors.length === 0, errors.slice(0, 5).join(' | '));
  fs.writeFileSync(path.join(OUT, 'checks.json'), JSON.stringify({ checks, errors }, null, 1));
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
