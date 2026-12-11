// Drives the first-milestone interactions in a real browser with real mouse input and
// records a video + step screenshots. Usage: npm run build && npx vite preview --port 4173 & npm run demo
// Uses the globally installed Playwright (require('playwright')).
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const BASE = process.env.BASE_URL || 'http://localhost:4173/';
const OUT = process.env.OUT_DIR || path.join(__dirname, '..', 'docs', 'demo');
const VIEW = process.env.MOBILE ? { width: 390, height: 844 } : { width: 1440, height: 900 };
fs.mkdirSync(OUT, { recursive: true });

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1, recordVideo: { dir: OUT, size: VIEW }, hasTouch: !!process.env.MOBILE });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const prefix = process.env.MOBILE ? 'm-' : '';
  let n = 0;
  const shot = (name) => page.screenshot({ path: path.join(OUT, `${prefix}${String(++n).padStart(2, '0')}-${name}.png`) });
  const idle = async (extra = 400) => {
    await page.waitForFunction(() => !window.__map.isMoving() && window.__map.areTilesLoaded(), null, { timeout: 30000 });
    await page.waitForTimeout(extra);
  };
  const rendered = (layer) => page.evaluate((layer) => window.__map.queryRenderedFeatures({ layers: [layer] }).map((f) => {
    const p = window.__map.project(f.geometry.type === 'Point' ? f.geometry.coordinates : [0, 0]);
    return { props: f.properties, x: p.x, y: p.y + 60 /* topbar offset */ };
  }), layer);

  await page.goto(BASE + '#deals');
  await page.waitForFunction(() => document.body.classList.contains('ready'));
  await idle(1200);
  await shot('metro-clusters');

  // 1. Zoom from the whole metro into the largest cluster, expanding until individual pins show.
  for (let i = 0; i < 5; i++) {
    const zoom = await page.evaluate(() => window.__map.getZoom());
    const clusters = (await rendered('deals-clusters')).filter((c) => c.x < VIEW.width - 440).sort((a, b) => b.props.point_count - a.props.point_count);
    if (!clusters.length || zoom >= 13) break;
    const c = clusters[0];
    await page.mouse.move(c.x, c.y, { steps: 12 });
    await page.mouse.click(c.x, c.y);
    await idle(500);
    await shot(`cluster-expand-${i + 1}`);
  }

  // 2. Hover a pin for the photo card, then click for the deal drawer.
  const cx = (VIEW.width - 420) / 2, cy = VIEW.height / 2;
  let pins = (await rendered('deals-pins')).filter((p) => p.x > 80 && p.x < VIEW.width - 460 && p.y > 140 && p.y < VIEW.height - 80);
  if (!pins.length) pins = await rendered('deals-pins');
  pins.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
  const pin = pins[0];
  await page.mouse.move(pin.x, pin.y, { steps: 15 });
  await page.waitForSelector('.deal-popup');
  await page.waitForTimeout(500);
  await shot('deal-hover-card');
  await page.mouse.click(pin.x, pin.y);
  await page.waitForSelector('.gallery');
  await idle(600);
  await shot('deal-drawer');
  await page.click('.gal-nav.next');
  await page.waitForTimeout(400);
  await page.click('.thumbs button:nth-child(3)');
  await page.waitForTimeout(500);
  await shot('deal-gallery-kitchen');

  // 3. Switch to Offer Map.
  await page.click('#tab-offers');
  await idle(1200);
  await shot('offer-map-metro');

  // 4. Hover a real zone (West Jackson, ZIP 39209), then click to lock it.
  const zoneXY = await page.evaluate(() => { const z = window.__map; const p = z.project([-90.2665, 32.3105]); return { x: p.x, y: p.y + 60 }; });
  await page.mouse.move(zoneXY.x, zoneXY.y, { steps: 20 });
  await page.waitForSelector('#zone-tip:not([hidden])');
  await page.waitForTimeout(300);
  await shot('zone-hover');
  await page.mouse.click(zoneXY.x, zoneXY.y);
  await page.waitForSelector('.guidance');
  await idle(900);
  await shot('zone-selected-medium');

  // 5. Change rehab tier and watch guidance + evidence update.
  for (const t of ['light', 'heavy']) {
    await page.click(`.top-tier [data-tier="${t}"]`);
    await page.waitForTimeout(900);
    await shot(`zone-tier-${t}`);
  }

  // 6. List <-> map: hover an evidence row (highlights the map), then click a comp on the map.
  await page.hover('.evidence li:nth-child(2) .row');
  await page.waitForTimeout(400);
  await shot('evidence-row-highlights-map');
  const comps = await rendered('comps-dots');
  const comp = comps.find((c) => c.x < VIEW.width - 460) || comps[0];
  await page.mouse.move(comp.x, comp.y, { steps: 10 });
  await page.mouse.click(comp.x, comp.y);
  await page.waitForTimeout(600);
  await shot('map-comp-highlights-row');

  // 7. Search a street: fly to it and list matching records.
  await page.click('#search');
  await page.keyboard.type('Riverside', { delay: 40 });
  await page.waitForSelector('#suggest:not([hidden])');
  await shot('search-suggest');
  await page.keyboard.press('Enter');
  await idle(900);
  await shot('search-results');

  console.log(JSON.stringify({ screenshots: n, errors }, null, 1));
  await ctx.close();
  await browser.close();
})();
