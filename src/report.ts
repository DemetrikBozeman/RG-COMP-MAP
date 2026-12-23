// Comp report: built in the signed-in page from a snapshot taken when the preview opens (the subject
// and exactly the comps selected at that moment). This file renders the internal report, which is
// viewed in RG Maps only (source names, listing and Drive links, photo notes, staff notes, RG deal figures).
// Everything that leaves the app (print, PDF, download, email) is the Buyer Comp Report, which the server
// builds from the snapshot's public fields (server/buyer-report.mjs). Saving stores the complete snapshot.
import maplibregl, { type StyleSpecification } from 'maplibre-gl';
import { esc, money, shortDate, TIER_LABEL, COMP_COLOR, COMP_SOURCE_LABEL, compSource, noPhotoHtml, type Comp, type DriveLink } from './data';
import type { Subject } from './compset';
import type { Gap } from './guidance';
import { compDate } from './requirements';

export interface ReportRow { n: number; comp: Comp; note: string; distanceMi: number | null }
export interface ReportGuidance { scope: string; tier: string; status: string; formula: string; compBased: string; approved: string | null; review: string[] }
export interface ReportSnapshot {
  createdAt: string; preparedBy: string | null; live: boolean; dataAsOf: string | null;
  subject: Subject | null; zone: { name: string; zip: string; band: string; status: string } | null; rows: ReportRow[];
  guidance?: ReportGuidance | null; gaps?: Gap[]; parentId?: string | null;
}
export type Mode = 'internal' | 'external';

/** Deep copy: later edits to the comp set or the data never change an open or saved report. */
export function snapshotReport<T>(input: T): T { return JSON.parse(JSON.stringify(input)); }

const dash = '—';
const val = (v: unknown) => (v == null || v === '' ? dash : esc(String(v)));
const usd = (v: number | null | undefined) => (v == null ? dash : money(v));
const wix = (u: string) => (/^https:\/\/static\.wixstatic\.com\/media\/[^/]+$/.test(u) ? `${u}/v1/fit/w_640,h_480,q_75/photo.jpg` : u);

function priceText(c: Comp, m: Mode) {
  if (c.dealId) return m === 'external' ? ((c.dispoPrice ?? 0) > 0 ? `${usd(c.dispoPrice)} <small>Sold price</small>` : 'Sold price unavailable') : `${usd(c.dispoPrice)} <small>RG dispo price</small>`;
  const p = c.price ?? null;
  return p == null ? 'Not listed' : `${usd(p)} <small>${c.closingVerified ? 'Confirmed sale price' : c.soldBySource ? 'Sold listing · price not confirmed' : 'Asking price (advertised)'}</small>`;
}
function rentText(c: Comp) {
  const r = c.rent; if (!r) return dash;
  const parts = [];
  if (r.inPlace != null) parts.push(`${usd(r.inPlace)}/mo in place`);
  if (r.projected != null) parts.push(`${usd(r.projected)}/mo projected`);
  if (r.unspecifiedBasis != null) parts.push(`${usd(r.unspecifiedBasis)}/mo (basis not stated)`);
  return parts.length ? parts.join('<br>') : r.stated ? esc(r.stated) : 'Not stated';
}
function dateText(c: Comp) { const d = compDate(c); return d.date ? `${shortDate(d.date)} <small>${d.basis}</small>` : `Not recorded <small>${d.basis}</small>`; }
const statusText = (c: Comp) => (c.dealId ? 'Closed (RG)' : `${val(c.statusSite ?? c.status)}${c.statusPacket && c.statusPacket !== c.statusSite ? ` <small>packet: ${esc(c.statusPacket)}</small>` : ''}`);
const tierText = (c: Comp) => (c.tier ? `${TIER_LABEL[c.tier]}${c.rehab ? ` <small>${esc(c.rehab)}</small>` : ''}` : `Unknown${c.rehab ? ` <small>${esc(c.rehab)}</small>` : ''}`);
const bedsBaths = (c: Comp) => (c.bedsBathsText ? esc(c.bedsBathsText) : `${c.beds ?? dash} / ${c.baths ?? dash}`);
const ppsf = (c: Comp, _m: Mode) => { const p = c.dealId ? ((c.dispoPrice ?? 0) > 0 ? c.dispoPrice : null) : c.price; return p && c.sqft ? `$${Math.round(p / c.sqft)}` : dash; };
function driveText(links: DriveLink[] | undefined) {
  if (!links?.length) return '<p class="muted">No pictures folder on file.</p>';
  return links.map((l) => !l.url ? `<p class="muted">${esc(l.label)} pictures folder: not on file.</p>`
    : `<p><strong>${esc(l.label)} pictures (private Drive)</strong> · ${l.status === 'verified' ? 'Drive access verified' : 'Linked from workbook (access not verified)'}${l.empty ? ' · <strong>No photos uploaded</strong>' : l.photosSaved != null ? ` · ${l.photosSaved} photos saved per workbook` : ''}<br><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">${esc(l.url)}</a></p>`).join('');
}
const sd = (s: Subject | null, key: string) => { const v = s?.details?.[key]; return v == null || v === '' ? dash : esc(String(v)); };

function compareTables(s: ReportSnapshot, m: Mode) {
  const chunks: ReportRow[][] = [];
  for (let i = 0; i < s.rows.length; i += 4) chunks.push(s.rows.slice(i, i + 4));
  const attrs: [string, (c: Comp, r: ReportRow) => string, string][] = [
    ['Source', (c) => esc(c.sourceLabel ?? COMP_SOURCE_LABEL[compSource(c)]), s.subject ? (s.subject.provider === 'record' ? 'On-file record' : 'Address lookup') : 'Not set'],
    ['Status', statusText, dash],
    ['Date', dateText, dash],
    ['Distance', (_c, r) => (r.distanceMi == null ? 'No pin' : `${r.distanceMi.toFixed(2)} mi`), s.subject ? 'Subject' : dash],
    ['Price (basis)', (c) => priceText(c, m), dash],
    ['Confirmed sale price', (c) => (c.dealId ? (m === 'external' ? ((c.dispoPrice ?? 0) > 0 ? `${usd(c.dispoPrice)} <small>Sold price</small>` : 'Sold price unavailable') : `${usd(c.soldPrice)} <small>RG contract price</small>`) : c.closingVerified ? usd(c.prices?.verifiedClosing) : 'Not confirmed'), dash],
    ['Beds / baths', bedsBaths, `${sd(s.subject, 'beds')} / ${sd(s.subject, 'baths')}`],
    ['Sq ft', (c) => (c.sqft ? c.sqft.toLocaleString() : dash), sd(s.subject, 'sqft')],
    ['$ / sq ft', (c) => ppsf(c, m), dash],
    ['Type', (c) => val(c.propertyType), sd(s.subject, 'propertyType')],
    ['Rehab / condition', tierText, s.subject?.tier ? `${TIER_LABEL[s.subject.tier]}${s.subject.details?.condition ? ` <small>${esc(String(s.subject.details.condition))}</small>` : ''}` : dash],
    ['Rent', rentText, dash],
    ['Year built', (c) => val(c.yearBuilt), sd(s.subject, 'yearBuilt')],
  ];
  return chunks.map((rows) => `<table class="cmp"><thead><tr><th></th><th class="subj">Subject</th>${rows.map((r) => `<th><span class="num" style="--c:${COMP_COLOR[compSource(r.comp)]}">${r.n}</span> ${esc(r.comp.address)}</th>`).join('')}</tr></thead>
    <tbody>${attrs.map(([label, f, subj]) => `<tr><th>${label}</th><td class="subj">${subj}</td>${rows.map((r) => `<td>${f(r.comp, r)}</td>`).join('')}</tr>`).join('')}</tbody></table>`).join('');
}

function detail(r: ReportRow, m: Mode) {
  const c = r.comp; const src = compSource(c);
  const photos = (c.photos?.gallery ?? []).slice(0, 4);
  const rgConflicts = m === 'internal' && c.conflicts?.length ? `<h4>Source values for review</h4><table class="kv">${c.conflicts.map((x) => `<tr><th>${esc(x.field)}</th><td>Deal sheet ${esc(x.dealSheet)} · ${esc(x.source)} ${esc(x.sourceValue)}</td></tr>`).join('')}</table>` : '';
  const corr = m === 'internal' && c.corrections?.length ? `<h4>Staff corrections</h4><ul>${c.corrections.map((x) => `<li>${esc(x.field)}: ${esc(String(x.from ?? '—'))} → ${esc(String(x.to ?? '—'))} (${esc(x.by)}, ${esc(x.at.slice(0, 10))})</li>`).join('')}</ul>` : '';
  return `<section class="comp-detail" data-report-comp="${esc(c.id)}">
    <h3><span class="num" style="--c:${COMP_COLOR[src]}">${r.n}</span> ${esc(c.address)}<small>${esc(c.city ?? '')}${c.zip ? `, MS ${c.zip}` : ''} · ${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[src])}</small></h3>
    <table class="kv">
      <tr><th>Status</th><td>${statusText(c)}</td><th>Date</th><td>${dateText(c)}</td></tr>
      <tr><th>Distance</th><td>${r.distanceMi == null ? 'No pin (location needs review)' : `${r.distanceMi.toFixed(2)} mi from subject`}</td><th>Price</th><td>${priceText(c, m)}</td></tr>
      <tr><th>Beds / baths</th><td>${bedsBaths(c)}</td><th>Sq ft</th><td>${c.sqft ? c.sqft.toLocaleString() : dash}</td></tr>
      <tr><th>Type</th><td>${val(c.propertyType)}</td><th>Rehab tier</th><td>${tierText(c)}</td></tr>
      <tr><th>Rent</th><td>${rentText(c)}</td><th>Confirmed sale price</th><td>${c.dealId ? (m === 'external' ? ((c.dispoPrice ?? 0) > 0 ? `${usd(c.dispoPrice)} Sold price` : 'Sold price unavailable') : `RG contract price ${usd(c.soldPrice)}`) : c.closingVerified ? usd(c.prices?.verifiedClosing) : 'Not confirmed (a Sold listing is not a confirmed sale price)'}</td></tr>
      ${c.prices && c.prices.packetPosted != null && c.prices.livePosted != null && c.prices.packetPosted !== c.prices.livePosted ? `<tr><th>Packet price</th><td>${usd(c.prices.packetPosted)}</td><th>Live site price</th><td>${usd(c.prices.livePosted)}</td></tr>` : ''}
      ${c.occupancy ? `<tr><th>Occupancy</th><td colspan="3">${esc(c.occupancy)}</td></tr>` : ''}
    </table>
    <h4>Condition &amp; repair notes</h4><p>${c.conditionNotes ? esc(c.conditionNotes) : '<span class="muted">Not stated</span>'}</p>
    ${c.summary ? `<h4>Listing summary</h4><p>${esc(c.summary)}</p>` : ''}
    ${m === 'internal' && c.flags?.length ? `<h4>Data review flags</h4><ul>${c.flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
    ${rgConflicts}${corr}
    ${r.note.trim() ? `<h4>${m === 'internal' ? 'Staff comparison note' : 'Comparison note'}</h4><p class="staff-note">${esc(r.note)}</p>` : m === 'internal' ? '<h4>Staff comparison note</h4><p class="muted">None</p>' : ''}
    ${c.listingUrl ? `<h4>Listing</h4><p><a href="${esc(c.listingUrl)}" target="_blank" rel="noopener noreferrer">${esc(c.listingUrl)}</a></p>` : ''}
    <h4>Photos</h4>
    ${photos.length ? `<div class="photos">${photos.map((u, i) => `<figure><img src="${esc(wix(u))}" alt="Listing photo ${i + 1}" referrerpolicy="no-referrer" data-fallback="1" /></figure>`).join('')}</div><p class="muted small">Public listing photos from the source website.</p>` : noPhotoHtml('', 'compact')}
    ${m === 'internal' ? driveText(c.drive) : ''}
  </section>`;
}

export function renderReport(s: ReportSnapshot, m: Mode, mapHtml: string) {
  const date = new Date(s.createdAt);
  const dateText2 = date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const subj = s.subject;
  const details = subj ? `<table class="kv subject-kv"><tr><th>Type</th><td>${sd(subj, 'propertyType')}</td><th>Beds / baths</th><td>${sd(subj, 'beds')} / ${sd(subj, 'baths')}</td></tr>
      <tr><th>Sq ft</th><td>${sd(subj, 'sqft')}</td><th>Year built</th><td>${sd(subj, 'yearBuilt')}</td></tr>
      <tr><th>Subject rehab</th><td>${subj.tier ? TIER_LABEL[subj.tier] : dash}</td><th>Condition</th><td>${sd(subj, 'condition')}</td></tr></table>` : '';
  const g = s.guidance;
  const guidance = m === 'internal' && g ? `<h2>Offer guidance (internal)</h2><table class="kv"><tr><th>Scope</th><td>${esc(g.scope)} · ${esc(g.tier)} rehab</td><th>Status</th><td>${esc(g.status)}</td></tr>
      <tr><th>RG formula (cross-check)</th><td colspan="3">${esc(g.formula)}</td></tr><tr><th>Comp-based</th><td colspan="3">${esc(g.compBased)}</td></tr>
      ${g.approved ? `<tr><th>Approved range</th><td colspan="3">${esc(g.approved)}</td></tr>` : ''}</table>
      ${g.review.length ? `<p class="muted small">Open review items: ${g.review.map(esc).join('; ')}</p>` : ''}` : '';
  const gaps = s.gaps?.length ? `<section class="report-gaps"><h2>Evidence gaps disclosed</h2><ul>${s.gaps.map((x) => `<li><strong>${esc(x.text)}</strong> ${esc(x.fix)}</li>`).join('')}</ul></section>` : '';
  return `<article class="report${m === 'external' ? ' external' : ''}" data-report-count="${s.rows.length}" data-report-mode="${m}">
      <header class="report-head">
        <div><div class="report-brand"><img class="report-logo" src="/brand/rg-logo-black.png" width="40" height="28" alt="RG Investment Group"> ${m === 'external' ? 'RG Investment Group · Comparable properties' : 'RG Comp Report'}</div><h1>${subj ? esc(subj.label) : 'No subject property set'}</h1>
          <p>${s.zone ? `${esc(s.zone.name)} · ZIP ${esc(s.zone.zip)}${m === 'internal' ? ` · offer band ${esc(s.zone.band)} <span class="tag">${esc(s.zone.status)}</span>` : ''}` : subj ? `ZIP ${esc(subj.zip ?? 'unknown')} · <strong>Outside the mapped offer zones</strong>` : ''}</p></div>
        <dl><dt>Report date</dt><dd>${dateText2}</dd>${m === 'internal' ? `<dt>Prepared by</dt><dd>${esc(s.preparedBy ?? 'Signed-in staff')}</dd>` : '<dt>Prepared by</dt><dd>RG Investment Group</dd>'}<dt>Data</dt><dd>${s.live ? `Records as of ${s.dataAsOf ? esc(shortDate(s.dataAsOf)) : 'today'}` : 'Demo sample data'}</dd></dl>
      </header>
      ${m === 'internal' ? '<p class="report-note">Internal use only. Advertised prices are not sale prices; offer bands are Draft unless marked approved. Contains private Drive links and staff notes.</p>' : '<p class="report-note ext">Prices marked advertised are asking prices published by the listing source, not sale prices. Unknown values are shown as —.</p>'}
      <div class="report-top"><div class="report-top-main"><h2>Side-by-side comparison</h2>
      ${s.rows.length ? compareTables(s, m) : '<p class="muted">No comps selected.</p>'}</div>${gaps}</div>
      <h2>Subject property</h2>${details}
      ${guidance}
      <h2>Map</h2><div class="report-map-host">${mapHtml}</div>
      <h2>Comp details</h2>
      ${s.rows.map((r) => detail(r, m)).join('')}
    </article>`;
}

/** Same rule as the server (buyer-report.mjs): RG closings appear for buyers only once confirmed. */
export const buyerVisible = (c: Comp) => !c.dealId || !!(c as Comp & { closeVerified?: boolean; verified?: boolean }).closeVerified || !!(c as Comp & { verified?: boolean }).verified;

/** Basemap snapshot (light palette) with numbered pins drawn as HTML on top. Returns HTML + the PNG. */
export async function mapFigure(s: ReportSnapshot, style: StyleSpecification): Promise<{ html: string; image: string | null }> {
  const pts = s.rows.filter((r) => r.comp.lon != null).map((r) => ({ n: String(r.n), lon: r.comp.lon!, lat: r.comp.lat!, c: COMP_COLOR[compSource(r.comp)], buyer: buyerVisible(r.comp) }));
  if (s.subject) pts.unshift({ n: 'S', lon: s.subject.lon, lat: s.subject.lat, c: '#111', buyer: true });
  if (!pts.length) return { html: '<p class="muted">No mapped locations to show.</p>', image: null };
  const W = 960, H = 540;
  const box = document.createElement('div');
  box.style.cssText = `position:fixed;left:-20000px;top:0;width:${W}px;height:${H}px;`;
  document.body.appendChild(box);
  const b = new maplibregl.LngLatBounds([pts[0].lon, pts[0].lat], [pts[0].lon, pts[0].lat]);
  for (const p of pts) b.extend([p.lon, p.lat]);
  let img = ''; let pos: { x: number; y: number }[] = [];
  try {
    const m = new maplibregl.Map({ container: box, style, bounds: b, fitBoundsOptions: { padding: 70, maxZoom: 15 }, interactive: false, attributionControl: false, fadeDuration: 0, canvasContextAttributes: { preserveDrawingBuffer: true } });
    await new Promise<void>((resolve, reject) => { const t = setTimeout(() => reject(new Error('map timeout')), 12000); m.once('idle', () => { clearTimeout(t); resolve(); }); m.once('error', () => { /* tile errors are non-fatal */ }); });
    pos = pts.map((p) => { const q = m.project([p.lon, p.lat]); return { x: (q.x / W) * 100, y: (q.y / H) * 100 }; });
    // Burn neutral numbered pins into the image (the Buyer Comp Report has no HTML pins and no source colours).
    // Only comps the buyer copy shows get a pin, so an unconfirmed RG closing is not located on the buyer map.
    const src = m.getCanvas(); const cv = document.createElement('canvas'); cv.width = src.width; cv.height = src.height;
    const g = cv.getContext('2d');
    if (g) {
      g.drawImage(src, 0, 0); const sc = src.width / W;
      pts.forEach((p, i) => { if (!p.buyer) return; const x = (pos[i].x / 100) * src.width, y = (pos[i].y / 100) * src.height, r = 12 * sc;
        g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = p.n === 'S' ? '#facc15' : '#1d2a44'; g.fill(); g.lineWidth = 2 * sc; g.strokeStyle = '#ffffff'; g.stroke();
        g.fillStyle = p.n === 'S' ? '#111' : '#fff'; g.font = `800 ${12 * sc}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(p.n, x, y + 0.5 * sc); });
      img = cv.toDataURL('image/png');
    } else img = src.toDataURL('image/png');
    m.remove();
  } catch {
    const xs = pts.map((p) => p.lon), ys = pts.map((p) => p.lat);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    pos = pts.map((p) => ({ x: 8 + ((p.lon - x0) / (x1 - x0 || 1)) * 84, y: 92 - ((p.lat - y0) / (y1 - y0 || 1)) * 84 }));
  } finally { box.remove(); }
  const html = `<div class="report-map">${img ? `<img src="${img}" alt="Map of the subject and selected comps" />` : '<div class="report-map-blank">Basemap unavailable: pins plotted by position only</div>'}
    ${pts.map((p, i) => `<span class="pin${p.n === 'S' ? ' subject' : ''}" style="left:${pos[i].x.toFixed(2)}%;top:${pos[i].y.toFixed(2)}%;--c:${p.c}">${p.n}</span>`).join('')}</div>
    <p class="muted small">S = subject. Numbers match the comparison and detail sections.${s.rows.some((r) => r.comp.lon == null) ? ' Comps without a pin are listed but not mapped.' : ''} Map © OpenFreeMap, OpenMapTiles, OpenStreetMap contributors.</p>`;
  return { html, image: img || null };
}

export interface OverlayHandle { el: HTMLElement; close: () => void; setStatus: (html: string) => void; article: () => HTMLElement }
/** Report overlay with a toolbar. `buttons` are extra actions (Save, Email, …) rendered before Close. */
export function openOverlay(opts: { title: string; banner: string; body: string; buttons: { id: string; label: string; primary?: boolean; disabled?: boolean }[]; onAction: (id: string, h: OverlayHandle) => void; onClose: () => void; docTitle: string; onPrint: () => Promise<string | false> }): OverlayHandle {
  document.getElementById('report')?.remove();
  const el = document.createElement('div');
  el.id = 'report'; el.className = 'report-overlay'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', opts.title);
  el.innerHTML = `<div class="report-toolbar"><strong>${esc(opts.title)}</strong><span class="muted report-banner">${opts.banner}</span><span class="spacer"></span>
      <button type="button" class="btn" data-r="print">Print</button><button type="button" class="btn ghost" data-r="pdf" title="Opens the print dialog: choose “Save as PDF” as the destination">Save as PDF</button>
      ${opts.buttons.map((b) => `<button type="button" class="btn${b.primary ? '' : ' ghost'}" data-r="${b.id}"${b.disabled ? ' disabled' : ''}>${esc(b.label)}</button>`).join('')}
      <button type="button" class="btn ghost" data-r="close">Close</button></div>
    <div class="report-status" role="status" aria-live="polite"></div>
    <p class="report-hint" hidden>In the print dialog, set <strong>Destination</strong> to <strong>Save as PDF</strong>.</p>
    <div class="report-body">${opts.body}</div>
    <div class="report-print-copy" aria-hidden="true"></div>`;
  document.body.appendChild(el);
  document.body.classList.add('report-open');
  const prevTitle = document.title;
  const h: OverlayHandle = {
    el, close: () => { el.remove(); document.body.classList.remove('report-open'); document.title = prevTitle; opts.onClose(); },
    setStatus: (html) => { (el.querySelector('.report-status') as HTMLElement).innerHTML = html; },
    article: () => el.querySelector('.report-body article') as HTMLElement,
  };
  wirePhotoFallback(el);
  el.querySelector('.report-toolbar')!.addEventListener('click', (e) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>('[data-r]')?.dataset.r; if (!r) return;
    if (r === 'print' || r === 'pdf') {
      void (async () => {
        // Print and PDF always use the Buyer Comp Report from the server, whatever is on screen.
        const html = await opts.onPrint(); if (html === false) return;
        const copy = el.querySelector('.report-print-copy') as HTMLElement; copy.innerHTML = html;
        (el.querySelector('.report-hint') as HTMLElement).hidden = r !== 'pdf'; document.title = opts.docTitle; window.print(); document.title = prevTitle;
      })();
      return;
    }
    if (r === 'close') { h.close(); return; }
    opts.onAction(r, h);
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('.modal')) h.close(); });
  (el.querySelector('[data-r="print"]') as HTMLElement).focus();
  return h;
}
export function wirePhotoFallback(root: HTMLElement) {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-fallback]')) {
    img.addEventListener('error', () => { const fig = img.closest('figure'); if (fig) fig.outerHTML = '<figure class="photo-missing">Photo could not load.' + (root.querySelector('[data-report-mode="internal"]') ? ' See the pictures folder link below.' : '') + '</figure>'; }, { once: true });
  }
}
export function reportText(s: ReportSnapshot) {
  return [`Comparable properties for ${s.subject?.label ?? 'subject'}`, `Report date: ${s.createdAt.slice(0, 10)}`, '',
    ...s.rows.map((r) => `${r.n}. ${r.comp.address}, ${r.comp.city ?? ''} · ${r.comp.sourceLabel ?? ''} · ${r.distanceMi == null ? 'no pin' : `${r.distanceMi.toFixed(2)} mi`} · ${r.comp.dealId ? ((r.comp.dispoPrice ?? 0) > 0 ? `${money(r.comp.dispoPrice!)} sold price` : 'sold price unavailable') : r.comp.price != null ? `${money(r.comp.price)} ${r.comp.closingVerified ? 'verified sale' : 'advertised'}` : 'price not listed'} · ${r.comp.beds ?? '—'} bd / ${r.comp.baths ?? '—'} ba · ${r.comp.sqft ?? '—'} sqft${r.note.trim() ? `\n   Note: ${r.note.trim()}` : ''}`)].join('\n');
}
