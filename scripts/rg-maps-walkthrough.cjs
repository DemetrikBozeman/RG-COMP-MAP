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
    check('dispo: only Closed filter on', await page.evaluate(() => [...document.querySelectorAll('.legend-item[data-status]')].map((b) => `${b.dataset.status}:${b.getAttribute('aria-pressed')}`).join(',')) === 'offer_made:false,under_contract:false,marketing:false,assigned:false,closed:true');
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
    const { page, shot, idle } = s;
    await s.signIn('/map?view=offers');
    check('acq: Offer Map tab active', await page.getAttribute('#tab-offers', 'aria-selected') === 'true');
    await shot('offer-map');
    const zones = await page.evaluate(() => fetch('/api/data/zones.json').then((r) => r.json()));
    const t = await s.top();
    const xy = await page.evaluate(([lbl, t]) => { const p = window.__map.project(lbl); return { x: p.x, y: p.y + t + 18 }; }, [zones['39213'].label, t]);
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
