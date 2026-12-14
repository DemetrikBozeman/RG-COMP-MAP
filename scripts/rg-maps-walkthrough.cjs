// Drives RG Maps through the server (sign-in included) with real mouse input, recording video and
// step screenshots. Usage:
//   npm run build && RG_MAPS_USERS_FILE=... node server/index.mjs &
//   RG_USER=acq@... RG_PASS=... node scripts/rg-maps-walkthrough.cjs
// Uses the globally installed Playwright (require('playwright')).
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const BASE = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const OUT = process.env.OUT_DIR || path.join(__dirname, '..', 'docs', 'preview');
const USER = process.env.RG_USER, PASS = process.env.RG_PASS;
if (!USER || !PASS) { console.error('Set RG_USER and RG_PASS'); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const DESKTOP = { width: 1440, height: 900 };

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const errors = [];
  const checks = [];
  const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); };

  async function session(label, { mobile = false, video = false } = {}) {
    const viewport = mobile ? { width: 390, height: 844 } : DESKTOP;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile, ...(video ? { recordVideo: { dir: OUT, size: viewport } } : {}) });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${label}: ${m.text()}`); });
    let n = 0;
    const shot = (name) => page.screenshot({ path: path.join(OUT, `${label}-${String(++n).padStart(2, '0')}-${name}.jpg`), type: 'jpeg', quality: 82 });
    const idle = async (extra = 400) => {
      await page.waitForFunction(() => window.__map && !window.__map.isMoving() && window.__map.areTilesLoaded(), null, { timeout: 30000 });
      await page.waitForTimeout(extra);
    };
    const top = () => page.evaluate(() => document.getElementById('map').getBoundingClientRect().top);
    const rendered = async (layer) => { const t = await top(); return page.evaluate(([layer, t]) => window.__map.queryRenderedFeatures({ layers: [layer] }).map((f) => {
      const p = window.__map.project(f.geometry.coordinates); return { props: f.properties, x: p.x, y: p.y + t };
    }), [layer, t]); };
    const signIn = async (deepLink) => {
      await page.goto(BASE + deepLink);
      await page.waitForSelector('form[action="/login"]');
      check(`${label}: ${deepLink} redirects to sign-in`, page.url().includes('/login?next='), page.url());
      await shot('sign-in');
      await page.fill('#email', USER); await page.fill('#password', PASS);
      await Promise.all([page.waitForURL((u) => u.pathname === '/map'), page.click('button[type=submit]')]);
      await page.waitForFunction(() => document.body.classList.contains('ready'));
      await idle(1200);
      check(`${label}: lands back on ${deepLink}`, new URL(page.url()).search.includes(deepLink.split('?')[1].split('&')[0]), page.url());
    };
    return { ctx, page, shot, idle, rendered, signIn, viewport, top };
  }

  // ---------------------------------------------------------------- Dispo: /map?view=deals&status=closed
  {
    const s = await session('dispo', { video: true });
    const { page, shot, idle, rendered } = s;
    await s.signIn('/map?view=deals&status=closed');
    check('dispo: Deal Map tab active', await page.getAttribute('#tab-deals', 'aria-selected') === 'true');
    check('dispo: only Closed filter on', await page.evaluate(() => [...document.querySelectorAll('.legend-item[data-status]')].map((b) => `${b.dataset.status}:${b.getAttribute('aria-pressed')}`).join(',')) === 'offer_made:false,under_contract:false,marketing:false,assigned:false,closed:true,fell_through:false');
    check('dispo: live data chip', await page.textContent('#data-mode'), await page.textContent('#data-mode'));
    await shot('metro-closed');
    for (let i = 0; i < 5; i++) {
      const zoom = await page.evaluate(() => window.__map.getZoom());
      const clusters = (await rendered('deals-clusters')).filter((c) => c.x < s.viewport.width - 440).sort((a, b) => b.props.point_count - a.props.point_count);
      if (!clusters.length || zoom >= 14) break;
      const c = clusters[0];
      await page.mouse.move(c.x, c.y, { steps: 12 }); await page.mouse.click(c.x, c.y);
      await idle(500); await shot(`cluster-zoom-${i + 1}`);
      check(`dispo: cluster click ${i + 1} zooms in`, (await page.evaluate(() => window.__map.getZoom())) > zoom);
    }
    const pins = (await rendered('deals-pins')).filter((p) => p.x > 60 && p.x < s.viewport.width - 460 && p.y > 120);
    const pin = pins.find((p) => p.props.id === 'RG-001') || pins[0];
    await page.mouse.move(pin.x, pin.y, { steps: 15 });
    await page.waitForSelector('.deal-popup'); await page.waitForTimeout(400);
    await shot('hover-card');
    await page.mouse.click(pin.x, pin.y);
    await page.waitForSelector('.gallery'); await idle(600);
    await shot('property-drawer');
    check('dispo: drawer deep link in URL', new URL(page.url()).searchParams.get('deal') === pin.props.id, page.url());
    // A flagged record (1731 Maria Dr: ZIP + contract mismatch) through search.
    await page.click('#search'); await page.keyboard.type('1731 Maria', { delay: 40 });
    await page.waitForSelector('#suggest:not([hidden])'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.waitForSelector('.flags'); await idle(700);
    await shot('flagged-record');
    check('dispo: Maria Dr flag shown', (await page.textContent('.flags')).includes('39204'));
    await page.click('[data-action="open-zone"]'); await idle(900);
    await shot('open-in-offer-map');
    check('dispo: crosslink switches to offers', new URL(page.url()).searchParams.get('view') === 'offers' && new URL(page.url()).searchParams.get('zip') === '39204', page.url());
    await s.ctx.close();
  }

  // ---------------------------------------------------------------- Acq: /map?view=offers
  {
    const s = await session('acq', { video: true });
    const { page, shot, idle, rendered } = s;
    await s.signIn('/map?view=offers');
    check('acq: Offer Map tab active', await page.getAttribute('#tab-offers', 'aria-selected') === 'true');
    await shot('offer-map');
    const zones = await page.evaluate(() => fetch('/api/data/zones.json').then((r) => r.json()));
    const t = await s.top();
    // A point inside the zone that is not on a comp pin (pins sit on top and open their own drawer).
    const xy = await page.evaluate(([lbl, t]) => {
      const m = window.__map; const p = m.project(lbl);
      for (const [dx, dy] of [[0, 18], [0, 30], [24, 18], [-24, 18], [0, -24], [30, 30], [-30, 30]]) {
        const q = [p.x + dx, p.y + dy];
        const box = [[q[0] - 12, q[1] - 12], [q[0] + 12, q[1] + 12]];
        if (!m.queryRenderedFeatures(box, { layers: ['comps-dots'] }).length && m.queryRenderedFeatures(q, { layers: ['zones-fill'] }).some((f) => f.properties.zip === '39213')) return { x: q[0], y: q[1] + t };
      }
      return { x: p.x, y: p.y + t + 18 };
    }, [zones['39213'].label, t]);
    await page.mouse.move(xy.x, xy.y, { steps: 20 });
    await page.waitForSelector('#zone-tip:not([hidden])'); await page.waitForTimeout(300);
    await shot('zone-hover');
    const tipText = await page.textContent('#zone-tip');
    check('acq: hover shows Draft band + evidence', tipText.includes('Draft') && /record/.test(tipText), tipText);
    await page.mouse.click(xy.x, xy.y);
    await page.waitForSelector('.guidance'); await idle(900);
    await shot('zone-locked-medium');
    const ev = {};
    for (const tier of ['light', 'heavy', 'medium']) {
      await page.click(`.top-tier [data-tier="${tier}"]`); await page.waitForTimeout(900);
      ev[tier] = { band: (await page.textContent('.guidance .big')).trim(), evidence: await page.$$eval('.evidence .comp-row', (r) => r.length), url: new URL(page.url()).searchParams.get('tier') };
      await shot(`tier-${tier}`);
    }
    check('acq: tier switch changes band', ev.light.band !== ev.heavy.band, JSON.stringify(ev));
    check('acq: tier switch changes evidence', ev.light.evidence !== ev.medium.evidence, JSON.stringify(ev));
    check('acq: tier + zip in URL', ev.medium.url === 'medium' && new URL(page.url()).searchParams.get('zip') === '39213', page.url());
    check('acq: Draft label on locked zone', (await page.textContent('.panel-head .badge')).trim() === 'Draft');
    await page.hover('.evidence li:nth-child(1) .row'); await page.waitForTimeout(400);
    await shot('evidence-row-highlights-map');
    // Deep link with zip + tier straight in.
    await page.goto(BASE + '/map?view=offers&zip=39209&tier=light');
    await page.waitForFunction(() => document.body.classList.contains('ready')); await idle(1200);
    await shot('deeplink-zip-tier');
    check('acq: zip+tier deep link opens zone', (await page.textContent('.panel-head h2')).includes('West Jackson') && (await page.getAttribute('.top-tier [data-tier="light"]', 'aria-checked')) === 'true');
    // ---- Comp layer: Atlas, USA Property Hunters, RG closings with source filters.
    await page.goto(BASE + '/map?view=offers');
    await page.waitForFunction(() => document.body.classList.contains('ready')); await idle(1200);
    const legendCounts = await page.$$eval('.legend-item[data-comp-source]', (b) => Object.fromEntries(b.map((x) => [x.dataset.compSource, Number(x.querySelector('.count').textContent)])));
    check('acq: legend counts Atlas 33 / USAPH 36 / RG 8', legendCounts.atlas === 33 && legendCounts.usaph === 36 && legendCounts.rg === 8, JSON.stringify(legendCounts));
    const onMap = () => page.evaluate(() => window.__map.getSource('comps').serialize().data.features.reduce((m, f) => (m[f.properties.source] = (m[f.properties.source] || 0) + 1, m), {}));
    const all = await onMap();
    check('acq: comp pins Atlas 33 / USAPH 35 (+1 location needs review) / RG 8', all.atlas === 33 && all.usaph === 35 && all.rg === 8, JSON.stringify(all));
    await shot('comps-all-sources');
    await page.click('.legend-item[data-comp-source="atlas"]'); await page.waitForTimeout(500);
    const noAtlas = await onMap();
    check('acq: Atlas filter hides Atlas pins only', !noAtlas.atlas && noAtlas.usaph === 35 && noAtlas.rg === 8 && new URL(page.url()).searchParams.get('sources') === 'usaph,rg', JSON.stringify(noAtlas) + ' ' + page.url());
    await shot('comps-atlas-hidden');
    await page.click('.legend-item[data-comp-source="usaph"]'); await page.waitForTimeout(400);
    const rgOnly = await onMap();
    check('acq: USAPH filter hides USAPH pins', !rgOnly.atlas && !rgOnly.usaph && rgOnly.rg === 8, JSON.stringify(rgOnly));
    await page.reload(); await page.waitForFunction(() => document.body.classList.contains('ready')); await idle(800);
    check('acq: source filter survives reload (URL)', JSON.stringify(await onMap()) === JSON.stringify(rgOnly));
    await page.click('.legend-item[data-comp-source="atlas"]'); await page.click('.legend-item[data-comp-source="usaph"]'); await page.waitForTimeout(400);
    check('acq: filters back on', JSON.stringify(await onMap()) === JSON.stringify(all));
    // Drive links: each drawer opens the exact workbook "Private Drive pictures folder" URL from the live data.
    const live = [...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'live', 'comps.json'), 'utf8')), ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'live', 'deals.json'), 'utf8'))];
    const sourceFolders = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'records', 'drive-sources.json'), 'utf8'));
    const rootIds = JSON.stringify(sourceFolders).match(/[A-Za-z0-9_-]{25,}/g) ?? [];
    await page.context().route('https://drive.google.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>drive stub</title>' }));
    const openDrive = async (src, recId) => {
      const rec = live.find((x) => x.id === recId);
      const want = rec?.drive?.find((d) => d.source === src);
      const btn = await page.$(`a[data-drive-source="${src}"]`);
      if (!want?.url) { check(`acq: ${src} ${recId} has no workbook link → no button`, !btn); return; }
      const status = await btn.getAttribute('data-drive-status');
      const label = await page.textContent('.drive');
      check(`acq: ${src} link labelled ${status === 'verified' ? 'Drive access verified' : 'Folder linked from workbook'}`, status === want.status && label.includes(status === 'verified' ? 'Drive access verified' : 'Folder linked from workbook'), status);
      const [popup] = await Promise.all([page.context().waitForEvent('page'), btn.click()]);
      await popup.waitForLoadState().catch(() => {});
      check(`acq: ${src} button opens the workbook pictures folder`, popup.url() === want.url && !rootIds.some((id) => popup.url().endsWith(id)), `${recId} → ${popup.url()}`);
      await popup.close();
    };
    // Atlas: click a pin on the map.
    await page.evaluate(() => window.__map.jumpTo({ center: [-90.138312, 32.254973], zoom: 15 })); await idle(600);
    const pin = (await rendered('comps-dots')).find((f) => f.props.id === 'atlas:1910-deborah-st-pearl');
    await page.mouse.move(pin.x, pin.y, { steps: 10 }); await page.mouse.click(pin.x, pin.y);
    await page.waitForSelector('.drive'); await idle(500);
    await shot('atlas-comp-drawer');
    const atlasText = await page.textContent('#panel');
    check('acq: Atlas drawer shows advertised price, unverified closing, condition notes, listing link', atlasText.includes('Atlas website display price') && atlasText.includes('Not verified') && atlasText.includes('HVAC') && !!(await page.$('a[href*="buywithatlas.com"]')), '');
    check('acq: comp deep link in URL', new URL(page.url()).searchParams.get('comp') === 'atlas:1910-deborah-st-pearl', page.url());
    await openDrive('atlas', 'atlas:1910-deborah-st-pearl');
    // USA Property Hunters: through search, including the record with no pin.
    await page.click('#search'); await page.keyboard.type('1933 Alta Vista', { delay: 30 });
    await page.waitForSelector('#suggest:not([hidden])');
    check('acq: unmapped record is searchable', (await page.textContent('#suggest')).includes('not on map'), await page.textContent('#suggest'));
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    await page.waitForSelector('.drive'); await idle(400);
    await shot('usaph-unmapped-drawer');
    check('acq: unmapped drawer explains no pin', /Location needs review/.test(await page.textContent('#panel')));
    await openDrive('usaph', 'usaph:1933-alta-vista-blvd-jackson');
    // RG closing: deal drawer with an empty pictures folder.
    await page.goto(BASE + '/map?view=deals&deal=RG-001');
    await page.waitForFunction(() => document.body.classList.contains('ready')); await idle(1000);
    await shot('rg-deal-drawer-pictures');
    check('acq: empty RG folder says No photos uploaded', (await page.textContent('.drive')).includes('No photos uploaded'));
    await openDrive('rg', 'RG-001');
    // Demo mode keeps the sample data.
    await page.goto(BASE + '/map?view=deals&demo=1');
    await page.waitForFunction(() => document.body.classList.contains('ready')); await idle(1200);
    await shot('demo-mode');
    check('acq: demo mode chip', (await page.textContent('#data-mode')).includes('Demo'));
    await s.ctx.close();
  }

  // ---------------------------------------------------------------- Mobile
  {
    const s = await session('mobile', { mobile: true });
    const { page, shot, idle } = s;
    await s.signIn('/map?view=offers&zip=39213&tier=light');
    await idle(900);
    await shot('offers-zone-sheet');
    check('mobile: sheet opened on zone', ['half', 'full'].includes(await page.getAttribute('#panel', 'data-sheet')));
    await page.click('.panel-tier [data-tier="heavy"]'); await page.waitForTimeout(800);
    await shot('offers-tier-heavy');
    await page.goto(BASE + '/map?view=deals&status=closed');
    await page.waitForFunction(() => document.body.classList.contains('ready')); await idle(1200);
    await shot('deals-closed');
    await page.click('.sheet-handle'); await page.waitForTimeout(600); // peek → half, as a user would
    await shot('deals-list-half');
    await page.click('.row[data-deal]'); await page.waitForSelector('.gallery'); await idle(800);
    await shot('deals-drawer');
    await s.ctx.close();
  }

  await browser.close();
  console.log(JSON.stringify({ errors, failed: checks.filter((c) => !c.ok), passed: checks.filter((c) => c.ok).length, checks }, null, 1));
})();
