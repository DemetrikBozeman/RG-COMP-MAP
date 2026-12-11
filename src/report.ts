// Printable comp report. Built entirely in the signed-in page from a snapshot taken when the preview
// opens: the subject and exactly the comps selected at that moment. Nothing is uploaded; "Save as
// PDF" uses the browser's print dialog. Nearby or visible comps are never added implicitly.
import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import { esc, money, shortDate, miles, TIER_LABEL, COMP_COLOR, COMP_SOURCE_LABEL, compSource, type Comp, type DriveLink } from './data';
import type { Subject } from './compset';

export interface ReportRow { n: number; comp: Comp; note: string; distanceMi: number | null }
export interface ReportSnapshot {
  createdAt: string; preparedBy: string | null; live: boolean; dataAsOf: string | null;
  subject: Subject | null; zone: { name: string; zip: string; band: string; status: string } | null; rows: ReportRow[];
}

/** Deep copy: later edits to the comp set or data never change an open report. */
export function snapshotReport(input: Omit<ReportSnapshot, 'rows'> & { rows: ReportRow[] }): ReportSnapshot {
  return JSON.parse(JSON.stringify(input));
}

const dash = '—';
const val = (v: unknown) => (v == null || v === '' ? dash : esc(String(v)));
const usd = (v: number | null | undefined) => (v == null ? dash : money(v));
const wix = (u: string) => (/^https:\/\/static\.wixstatic\.com\/media\/[^/]+$/.test(u) ? `${u}/v1/fit/w_640,h_480,q_75/photo.jpg` : u);

function priceText(c: Comp) {
  if (c.dealId) return `${usd(c.dispoPrice)} <small>RG dispo (deal sheet)</small>`;
  const p = c.price ?? null;
  return p == null ? dash : `${usd(p)} <small>${esc(c.priceLabel ?? 'advertised')}</small>`;
}
function rentText(c: Comp) {
  const r = c.rent; if (!r) return dash;
  const parts = [];
  if (r.inPlace != null) parts.push(`${usd(r.inPlace)}/mo in place`);
  if (r.projected != null) parts.push(`${usd(r.projected)}/mo projected`);
  if (r.unspecifiedBasis != null) parts.push(`${usd(r.unspecifiedBasis)}/mo (basis not stated)`);
  return parts.length ? parts.join('<br>') : r.stated ? esc(r.stated) : dash;
}
function dateText(c: Comp) {
  if (c.dealId) return c.soldDate ? `Closed ${shortDate(c.soldDate)}` : 'Close date not recorded';
  return c.observedDate ? `Observed ${shortDate(c.observedDate)}` : dash;
}
const statusText = (c: Comp) => (c.dealId ? 'Closed (RG)' : `${val(c.statusSite ?? c.status)}${c.statusPacket && c.statusPacket !== c.statusSite ? ` <small>packet: ${esc(c.statusPacket)}</small>` : ''}`);
const tierText = (c: Comp) => (c.tier ? `${TIER_LABEL[c.tier]}${c.rehab ? ` <small>${esc(c.rehab)}</small>` : ''}` : `Unknown${c.rehab ? ` <small>${esc(c.rehab)}</small>` : ''}`);
const bedsBaths = (c: Comp) => (c.bedsBathsText ? esc(c.bedsBathsText) : `${c.beds ?? dash} / ${c.baths ?? dash}`);
const ppsf = (c: Comp) => { const p = c.dealId ? c.dispoPrice : c.price; return p && c.sqft ? `$${Math.round(p / c.sqft)}` : dash; };
function driveText(links: DriveLink[] | undefined) {
  if (!links?.length) return '<p class="muted">No pictures folder on file.</p>';
  return links.map((l) => !l.url ? `<p class="muted">${esc(l.label)} pictures folder: not on file.</p>`
    : `<p><strong>${esc(l.label)} pictures (private Drive)</strong> · ${l.status === 'verified' ? 'Drive access verified' : 'Folder linked from workbook (access not verified)'}${l.empty ? ' · <strong>No photos uploaded</strong>' : l.photosSaved != null ? ` · ${l.photosSaved} photos saved per workbook` : ''}<br><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.url)}</a></p>`).join('');
}

function compareTables(s: ReportSnapshot) {
  const chunks: ReportRow[][] = [];
  for (let i = 0; i < s.rows.length; i += 4) chunks.push(s.rows.slice(i, i + 4));
  const attrs: [string, (c: Comp, r: ReportRow) => string][] = [
    ['Source', (c) => esc(c.sourceLabel ?? COMP_SOURCE_LABEL[compSource(c)])],
    ['Status', statusText],
    ['Date', dateText],
    ['Distance', (_c, r) => (r.distanceMi == null ? 'No pin' : `${r.distanceMi.toFixed(2)} mi`)],
    ['Price (basis)', priceText],
    ['Verified closing', (c) => (c.dealId ? `${usd(c.soldPrice)} <small>RG buy (agreement)</small>` : c.closingVerified ? usd(c.prices?.verifiedClosing) : 'Not verified')],
    ['Beds / baths', bedsBaths],
    ['Sq ft', (c) => (c.sqft ? c.sqft.toLocaleString() : dash)],
    ['$ / sq ft', ppsf],
    ['Type', (c) => val(c.propertyType)],
    ['Rehab tier', tierText],
    ['Rent', rentText],
    ['Year built', (c) => val(c.yearBuilt)],
  ];
  return chunks.map((rows) => `<table class="cmp"><thead><tr><th></th><th class="subj">Subject</th>${rows.map((r) => `<th><span class="num" style="--c:${COMP_COLOR[compSource(r.comp)]}">${r.n}</span> ${esc(r.comp.address)}</th>`).join('')}</tr></thead>
    <tbody>${attrs.map(([label, f], i) => `<tr><th>${label}</th><td class="subj">${i === 0 ? (s.subject ? (s.subject.provider === 'record' ? 'On-file record' : 'Address lookup') : 'Not set') : i === 3 ? (s.subject ? '0 (subject)' : dash) : dash}</td>${rows.map((r) => `<td>${f(r.comp, r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`).join('');
}

function detail(r: ReportRow) {
  const c = r.comp; const src = compSource(c);
  const photos = (c.photos?.gallery ?? []).slice(0, 4);
  const rgConflicts = c.conflicts?.length ? `<h4>Source values for review</h4><table class="kv">${c.conflicts.map((x) => `<tr><th>${esc(x.field)}</th><td>Deal sheet ${esc(x.dealSheet)} · ${esc(x.source)} ${esc(x.sourceValue)}</td></tr>`).join('')}</table>` : '';
  return `<section class="comp-detail" data-report-comp="${esc(c.id)}">
    <h3><span class="num" style="--c:${COMP_COLOR[src]}">${r.n}</span> ${esc(c.address)}<small>${esc(c.city ?? '')}${c.zip ? `, MS ${c.zip}` : ''} · ${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[src])}</small></h3>
    <table class="kv">
      <tr><th>Status</th><td>${statusText(c)}</td><th>Date</th><td>${dateText(c)}</td></tr>
      <tr><th>Distance</th><td>${r.distanceMi == null ? 'No pin (location needs review)' : `${r.distanceMi.toFixed(2)} mi from subject`}</td><th>Price</th><td>${priceText(c)}</td></tr>
      <tr><th>Beds / baths</th><td>${bedsBaths(c)}</td><th>Sq ft</th><td>${c.sqft ? c.sqft.toLocaleString() : dash}</td></tr>
      <tr><th>Type</th><td>${val(c.propertyType)}</td><th>Rehab tier</th><td>${tierText(c)}</td></tr>
      <tr><th>Rent</th><td>${rentText(c)}</td><th>Verified closing</th><td>${c.dealId ? `RG agreement ${usd(c.soldPrice)}` : c.closingVerified ? usd(c.prices?.verifiedClosing) : 'Not verified (a Sold badge is not a closing price)'}</td></tr>
      ${c.prices && c.prices.packetPosted != null && c.prices.livePosted != null && c.prices.packetPosted !== c.prices.livePosted ? `<tr><th>Packet price</th><td>${usd(c.prices.packetPosted)}</td><th>Live site price</th><td>${usd(c.prices.livePosted)}</td></tr>` : ''}
      ${c.occupancy ? `<tr><th>Occupancy</th><td colspan="3">${esc(c.occupancy)}</td></tr>` : ''}
    </table>
    ${c.conditionNotes ? `<h4>Condition &amp; repair notes</h4><p>${esc(c.conditionNotes)}</p>` : ''}
    ${c.summary ? `<h4>Listing summary</h4><p>${esc(c.summary)}</p>` : ''}
    ${c.rent?.stated ? `<h4>Rent as stated</h4><p>${esc(c.rent.stated)}</p>` : ''}
    ${c.flags?.length ? `<h4>Data review flags</h4><ul>${c.flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
    ${rgConflicts}
    <h4>Staff notes</h4><p class="staff-note">${r.note.trim() ? esc(r.note) : '<span class="muted">None</span>'}</p>
    ${c.listingUrl ? `<h4>Listing</h4><p><a href="${esc(c.listingUrl)}" target="_blank" rel="noopener noreferrer">${esc(c.listingUrl)}</a></p>` : ''}
    <h4>Photos</h4>
    ${photos.length ? `<div class="photos">${photos.map((u, i) => `<figure><img src="${esc(wix(u))}" alt="Listing photo ${i + 1}" referrerpolicy="no-referrer" data-fallback="1" /></figure>`).join('')}</div><p class="muted small">Public listing photos from the source website.</p>` : ''}
    ${driveText(c.drive)}
  </section>`;
}

/** Basemap snapshot (inverted to a light print palette) with numbered pins drawn as HTML on top. */
async function mapFigure(host: HTMLElement, s: ReportSnapshot, style: StyleSpecification) {
  const pts = s.rows.filter((r) => r.comp.lon != null).map((r) => ({ n: String(r.n), lon: r.comp.lon!, lat: r.comp.lat!, c: COMP_COLOR[compSource(r.comp)] }));
  if (s.subject) pts.unshift({ n: 'S', lon: s.subject.lon, lat: s.subject.lat, c: '#111' });
  if (!pts.length) { host.innerHTML = '<p class="muted">No mapped locations to show.</p>'; return; }
  const W = 960, H = 540;
  const box = document.createElement('div');
  box.style.cssText = `position:fixed;left:-20000px;top:0;width:${W}px;height:${H}px;`;
  document.body.appendChild(box);
  const b = new maplibregl.LngLatBounds([pts[0].lon, pts[0].lat], [pts[0].lon, pts[0].lat]);
  for (const p of pts) b.extend([p.lon, p.lat]);
  let img = ''; let pos: { x: number; y: number }[] = [];
  try {
    const m = new maplibregl.Map({ container: box, style, bounds: b, fitBoundsOptions: { padding: 70, maxZoom: 15 }, interactive: false, attributionControl: false, fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true } });
    await new Promise<void>((resolve, reject) => { const t = setTimeout(() => reject(new Error('map timeout')), 12000); m.once('idle', () => { clearTimeout(t); resolve(); }); m.once('error', () => { /* tile errors are non-fatal */ }); });
    img = m.getCanvas().toDataURL('image/png');
    pos = pts.map((p) => { const q = m.project([p.lon, p.lat]); return { x: (q.x / W) * 100, y: (q.y / H) * 100 }; });
    m.remove();
  } catch {
    // No basemap (WebGL or tiles unavailable): plot the pins on a plain frame so the report still prints.
    const xs = pts.map((p) => p.lon), ys = pts.map((p) => p.lat);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    pos = pts.map((p) => ({ x: 8 + ((p.lon - x0) / (x1 - x0 || 1)) * 84, y: 92 - ((p.lat - y0) / (y1 - y0 || 1)) * 84 }));
  } finally { box.remove(); }
  host.innerHTML = `<div class="report-map">${img ? `<img src="${img}" alt="Map of the subject and selected comps" />` : '<div class="report-map-blank">Basemap unavailable: pins plotted by position only</div>'}
    ${pts.map((p, i) => `<span class="pin${p.n === 'S' ? ' subject' : ''}" style="left:${pos[i].x}%;top:${pos[i].y}%;--c:${p.c}">${p.n}</span>`).join('')}</div>
    <p class="muted small">S = subject. Numbers match the comparison and detail sections.${s.rows.some((r) => r.comp.lon == null) ? ' Comps without a pin are listed but not mapped.' : ''} Map © OpenFreeMap, OpenMapTiles, OpenStreetMap contributors.</p>`;
}

export function openReport(s: ReportSnapshot, style: StyleSpecification, onClose: () => void) {
  document.getElementById('report')?.remove();
  const el = document.createElement('div');
  el.id = 'report'; el.className = 'report-overlay'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Comp report preview');
  const date = new Date(s.createdAt);
  const dateText = date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const title = `RG Comp Report – ${s.subject?.label ?? 'No subject'} – ${date.toISOString().slice(0, 10)}`;
  el.innerHTML = `<div class="report-toolbar">
      <strong>Comp report preview</strong><span class="muted">${s.rows.length} selected comp${s.rows.length === 1 ? '' : 's'} · snapshot taken ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
      <span class="spacer"></span>
      <button type="button" class="btn" data-r="print">Print</button>
      <button type="button" class="btn ghost" data-r="pdf" title="Opens the print dialog: choose “Save as PDF” as the destination">Save as PDF</button>
      <button type="button" class="btn ghost" data-r="close">Close</button>
    </div>
    <p class="report-hint" hidden>In the print dialog, set <strong>Destination</strong> to <strong>Save as PDF</strong>.</p>
    <article class="report" data-report-count="${s.rows.length}">
      <header class="report-head">
        <div><div class="report-brand"><span class="logo">RG</span> RG Comp Report</div><h1>${s.subject ? esc(s.subject.label) : 'No subject property set'}</h1>
          <p>${s.zone ? `${esc(s.zone.name)} · ZIP ${esc(s.zone.zip)} · offer band ${esc(s.zone.band)} <span class="tag">${esc(s.zone.status)}</span>` : s.subject ? `ZIP ${esc(s.subject.zip ?? 'unknown')} · <strong>Outside the mapped offer zones</strong>` : ''}</p></div>
        <dl><dt>Report date</dt><dd>${dateText}</dd><dt>Prepared by</dt><dd>${esc(s.preparedBy ?? 'Signed-in staff')}</dd><dt>Data</dt><dd>${s.live ? `Live records${s.dataAsOf ? ` as of ${esc(shortDate(s.dataAsOf))}` : ''}` : 'Demo sample data'}</dd>
          ${s.subject ? `<dt>Subject located by</dt><dd>${s.subject.provider === 'record' ? `On-file record (${esc(s.subject.recordLabel ?? '')})` : s.subject.provider === 'census' ? 'US Census geocoder' : 'OpenStreetMap (Photon)'}${s.subject.precision === 'street' ? ', street level' : ''}</dd>` : ''}</dl>
      </header>
      <p class="report-note">Internal use only. Advertised prices are not closing prices; offer bands are Draft unless marked approved. Contains private Drive links.</p>
      <h2>Map</h2><div class="report-map-host"><p class="muted">Rendering map…</p></div>
      <h2>Side-by-side comparison</h2>
      ${s.rows.length ? compareTables(s) : '<p class="muted">No comps selected.</p>'}
      <h2>Comp details</h2>
      ${s.rows.map(detail).join('')}
    </article>`;
  document.body.appendChild(el);
  document.body.classList.add('report-open');
  for (const img of el.querySelectorAll<HTMLImageElement>('img[data-fallback]')) {
    img.addEventListener('error', () => {
      const fig = img.closest('figure'); if (!fig) return;
      fig.outerHTML = '<figure class="photo-missing">Photo could not load. See the pictures folder link below.</figure>';
    }, { once: true });
  }
  const mapReady = mapFigure(el.querySelector('.report-map-host')!, s, style);
  const prevTitle = document.title;
  const print = async (pdf: boolean) => {
    await mapReady;
    (el.querySelector('.report-hint') as HTMLElement).hidden = !pdf;
    document.title = title;
    window.print();
    document.title = prevTitle;
  };
  const close = () => { el.remove(); document.body.classList.remove('report-open'); document.title = prevTitle; onClose(); };
  el.querySelector('.report-toolbar')!.addEventListener('click', (e) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>('[data-r]')?.dataset.r;
    if (r === 'print') void print(false); else if (r === 'pdf') void print(true); else if (r === 'close') close();
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  (el.querySelector('[data-r="print"]') as HTMLElement).focus();
  return { el, mapReady, close };
}
