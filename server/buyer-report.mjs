// Buyer Comp Report: the only report copy that leaves RG Maps. Built on the server from the saved snapshot
// using an explicit set of public fields, so preview, print, download, email attachments and every export
// route show exactly the same content, and a reopened older report is rebuilt with today's rules.
// Nothing from the comp object is copied wholesale.
//
// Included: each selected comp's address, city, ZIP, distance, type, beds, baths, sq ft, year built, rehab
// level, price with its basis, date, and condition and repair notes; third-party comps are labelled
// "Third-party comp". Photos: RG photos uploaded to a confirmed RG deal in RG Maps, and the public listing
// photos of third-party comps. Every photo is embedded in the file (never linked), so it stands alone.
//
// Never included: third-party company names (Atlas, USA Property Hunters), listing sections, listing links,
// links of any kind (photos are embedded, not linked), photo counts, Drive links or access notes, lockbox or
// gate codes, phone numbers and emails, staff notes, review flags, offer bands or formulas, and RG
// contract/dispo/assignment figures or margins. Company logos that a listing used in place of a property photo are
// dropped (photo-rules.mjs); a comp without a property photo shows "No property photo available".
//
// The property's own condition note appears only when staff wrote a buyer-facing note and marked it reviewed for
// sharing (assessment.repairs.buyerNote). Internal condition notes and repair pricing never appear.
import fs from 'node:fs';
import { NO_PHOTO_TEXT } from './photo-rules.mjs';

/** The black RG logo as a data URL, so the buyer file shows it without linking anywhere. */
const LOGO = (() => {
  for (const rel of ['../public/brand/rg-logo-black.png', '../dist/brand/rg-logo-black.png']) {
    try { const b = fs.readFileSync(new URL(rel, import.meta.url)); if (b.length && b.length < 64 * 1024) return `data:image/png;base64,${b.toString('base64')}`; } catch { /* try the next */ }
  }
  return null;
})();
const brandMark = () => (LOGO ? `<img class="report-logo" src="${LOGO}" width="48" height="34" alt="RG Investment Group">` : '<span class="logo">RG</span>');
/** The buyer-facing condition note for the property, only when staff reviewed it for sharing. */
export const subjectBuyerNote = (subj) => (subj?.buyerNote?.reviewed && subj.buyerNote.text ? conditionText(subj.buyerNote.text) : null);

export const BUYER_DISCLAIMER = 'This report is provided for general market context. Third-party listing information, property details, and asking prices may be incomplete, inaccurate, or out of date. A listing marked sold or closed may not have a confirmed final sale price. Past RG sale prices reflect individual transactions and do not establish what any other property is worth. Please do your own research and independently verify any information you plan to rely on. RG Investment Group does not guarantee the accuracy or completeness of third-party information and is not responsible for decisions made in reliance on this report. This report is not an appraisal or an offer to purchase.';
export const BUYER_TITLE = 'Buyer Comp Report';
export const SOLD = 'Sold price';
export const SOLD_UNAVAILABLE = 'Sold price unavailable';
/** Price cell text for a buyer row: the amount, or what is missing. */
const priceCell = (r) => (r.price != null ? usd(r.price) : r.basis === SOLD_UNAVAILABLE ? SOLD_UNAVAILABLE : 'Not listed');
/** Confirmed RG closings in a snapshot whose buyer copy would say "Sold price unavailable" (for staff review). */
export const missingSoldPrice = (snapshot) => buyerRows(snapshot).filter((r) => r.review === 'dispoPrice').map((r) => ({ n: r.n, address: r.address }));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const usd = (v) => (Number.isFinite(v) ? `$${Math.round(v).toLocaleString('en-US')}` : '—');
const n = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v, max = 60) => (v == null || v === '' ? null : String(v).replace(/https?:\/\/\S+|www\.\S+/gi, '').trim().slice(0, max) || null);
const dash = '—';
const fmtDate = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null);
const TIER = { light: 'Light', medium: 'Medium', heavy: 'Heavy' };

/** Third-party companies whose names never appear in a buyer copy. Property addresses are never scrubbed, so "12 Atlas St" survives. */
export const THIRD_PARTY_NAMES = ['USA Property Hunters', 'USAPropertyHunters', 'Property Hunters', 'USAPH', 'Atlas'];
const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const scrubRe = (extra) => new RegExp(`\\b(?:${[...new Set([...THIRD_PARTY_NAMES, ...extra].filter((x) => typeof x === 'string' && x.trim().length > 2))].sort((a, b) => b.length - a.length).map(reEsc).join('|')})\\b`, 'gi');
/** Remove third-party company names from free text (type, city, captions) and tidy what is left. */
export function scrubSources(v, extra = []) {
  if (v == null) return v;
  const out = String(v).replace(scrubRe(extra), ' ').replace(/\(\s*\)/g, '').replace(/\s*([·,:;/-])\s*(?=[·,:;/-]|$)/g, '').replace(/^[\s·,:;/-]+/, '').replace(/\s{2,}/g, ' ').trim();
  return out || null;
}

/** Condition and repair notes for a buyer: source names, links, contact details and access codes removed. */
export function conditionText(v, extra = []) {
  if (v == null || v === '') return null;
  // A sentence with access details, contact details or a link is dropped whole, so no fragment is left behind.
  const sentences = String(v).split(/(?<=[.!?])\s+/)
    .filter((s) => !/lock\s*box|gate code|access code|door code|combo\b|combination/i.test(s))
    .filter((s) => !/https?:\/\/|www\.|[\w.+-]+@[\w-]+\.[\w.-]+|\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/i.test(s));
  const out = scrubSources(sentences.join(' '), extra);
  if (!out) return null;
  const tidy = out.replace(/^(reports?|says|states|notes)\s+/i, '').replace(/\s+([.,;])/g, '$1').trim().slice(0, 600);
  return tidy ? tidy[0].toUpperCase() + tidy.slice(1) : null;
}

/** Whether a selected comp appears in the buyer copy. RG closings must be confirmed; third-party comps are kept. */
export const buyerVisible = (c) => !c?.dealId || !!(c.closeVerified || c.verified);

/** The public fields of one selected comp, and how its price is described. `photosFor` returns the comp's embeddable
 *  photos as data URLs (RG photos for an RG closing, the public listing photos for a third-party comp). */
export function buyerRow(row, { photosFor } = {}) {
  const c = row?.comp ?? {};
  const isRg = !!c.dealId;
  if (!buyerVisible(c)) return { excluded: 'RG closing not confirmed yet' };
  const srcNames = [c.sourceLabel, c.source, c.sourceName].filter((x) => typeof x === 'string' && !/^rg\b/i.test(x));
  const clean = (v, max) => scrubSources(text(v, 2000), srcNames)?.slice(0, max).trim() || null; // names removed before trimming, so no partial name survives
  let price, basis;
  // RG closing: the final confirmed dispo price (what the end buyer paid RG), labelled Sold price. Never the purchase
  // (contract) price, assignment fee or an asking price: when the dispo price is missing the slot says so instead.
  if (isRg) { const dp = n(c.dispoPrice); price = dp != null && dp > 0 ? dp : null; basis = price != null ? SOLD : SOLD_UNAVAILABLE; }
  else if (c.closingVerified && n(c.prices?.verifiedClosing) != null) { price = n(c.prices.verifiedClosing); basis = 'Confirmed sale price'; }
  else if (c.soldBySource || /sold|closed/i.test(String(c.statusSite ?? c.status ?? ''))) { price = n(c.price); basis = 'Sold listing · sale price not confirmed'; }
  else { price = n(c.price); basis = 'Asking price'; }
  const date = isRg ? { d: c.soldDate, basis: 'closing date' } : c.closingVerified && c.prices?.newClosingDate ? { d: c.prices.newClosingDate, basis: 'closing date' } : { d: c.observedDate, basis: 'listing observed' };
  const photos = typeof photosFor === 'function' ? (photosFor(c) ?? []).filter((u) => /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(u)).slice(0, 3) : [];
  return {
    n: n(row.n), address: text(c.address, 120), city: clean(c.city, 60), zip: /^\d{5}$/.test(String(c.zip ?? '')) ? String(c.zip) : null,
    kind: isRg ? 'RG closing' : 'Third-party comp', distanceMi: n(row.distanceMi),
    propertyType: clean(c.propertyType, 30), beds: n(c.beds), baths: n(c.baths), sqft: n(c.sqft), yearBuilt: n(c.yearBuilt),
    rehab: TIER[c.tier] ?? 'Unknown', price, basis, date: fmtDate(date.d), dateBasis: date.basis, photos,
    condition: conditionText(c.conditionNotes, srcNames),
    review: isRg && price == null ? 'dispoPrice' : null,
  };
}

export function buyerRows(snapshot, opts = {}) {
  return (snapshot?.rows ?? []).map((r, i) => ({ ...buyerRow(r, opts), n: n(r?.n) ?? i + 1 })).filter((r) => !r.excluded);
}

export function renderBuyerReport(snapshot, opts = {}) {
  const s = snapshot ?? {};
  const subj = s.subject ?? null;
  const sd = (k) => { const v = k === 'propertyType' ? scrubSources(text(subj?.details?.[k], 2000))?.slice(0, 40) : text(subj?.details?.[k], 40); return v == null ? dash : esc(v); };
  const shown = buyerRows(s, opts);
  // The report date is the day it was made in RG's time zone (Mississippi), not the UTC date.
  const made = new Date(s.createdAt ?? Date.now()); const date = Number.isNaN(made.getTime()) ? '' : made.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' });
  const map = typeof opts.mapImage === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(opts.mapImage) ? `<img class="seller-map" src="${opts.mapImage}" alt="Map of the property (S) and the numbered comparable properties" />` : '';
  const cell = (v) => (v == null ? dash : esc(v));
  const table = shown.length ? `<table class="cmp seller-cmp"><thead><tr><th></th><th class="subj">Subject</th>${shown.map((r) => `<th>${r.n}. ${esc(r.address ?? '')}</th>`).join('')}</tr></thead><tbody>
      <tr><th>Comp</th><td class="subj">${sd('propertyType')}</td>${shown.map((r) => `<td>${cell(r.kind)}${r.propertyType ? ` · ${esc(r.propertyType)}` : ''}</td>`).join('')}</tr>
      <tr><th>Location</th><td class="subj">—</td>${shown.map((r) => `<td>${[r.city, r.zip].filter(Boolean).map(esc).join(', ') || dash}</td>`).join('')}</tr>
      <tr><th>Distance</th><td class="subj">—</td>${shown.map((r) => `<td>${r.distanceMi == null ? dash : `${r.distanceMi.toFixed(2)} mi`}</td>`).join('')}</tr>
      <tr><th>Price</th><td class="subj">—</td>${shown.map((r) => `<td>${esc(priceCell(r))}${r.price != null ? `<br><small>${esc(r.basis)}</small>` : ''}</td>`).join('')}</tr>
      <tr><th>Date</th><td class="subj">—</td>${shown.map((r) => `<td>${r.date ? esc(r.date) : 'Not recorded'}<br><small>${esc(r.dateBasis)}</small></td>`).join('')}</tr>
      <tr><th>Beds / baths</th><td class="subj">${sd('beds')} / ${sd('baths')}</td>${shown.map((r) => `<td>${r.beds ?? dash} / ${r.baths ?? dash}</td>`).join('')}</tr>
      <tr><th>Sq ft</th><td class="subj">${sd('sqft')}</td>${shown.map((r) => `<td>${r.sqft ? r.sqft.toLocaleString('en-US') : dash}</td>`).join('')}</tr>
      <tr><th>Year built</th><td class="subj">${sd('yearBuilt')}</td>${shown.map((r) => `<td>${r.yearBuilt ?? dash}</td>`).join('')}</tr>
      <tr><th>Rehab level</th><td class="subj">${subj?.tier ? esc(TIER[subj.tier] ?? 'Unknown') : 'Unknown'}</td>${shown.map((r) => `<td>${esc(r.rehab)}</td>`).join('')}</tr>
    </tbody></table>` : '<p>No comparable properties are included in this report.</p>';
  // Condition notes and photos per comp; photos are embedded images, never links.
  // Comp details: every comp, with its price line (same figure and label as the table), condition notes and photos.
  const photos = shown.length ? `<h2>Comp details</h2>${shown.map((r) => `<section class="seller-comp"><h3>${r.n}. ${esc(r.address ?? '')}</h3><p class="price-line"><strong>${esc(r.price != null ? r.basis : 'Price')}:</strong> ${esc(priceCell(r))}</p>${r.condition ? `<p><strong>Condition &amp; repair notes:</strong> ${esc(r.condition)}</p>` : ''}${r.photos.length ? r.photos.map((u, i) => `<img src="${u}" alt="Photo ${i + 1} of ${esc(r.address ?? 'the property')}" />`).join('') : `<p class="no-photo-box">${NO_PHOTO_TEXT}</p>`}</section>`).join('')}` : '';
  const note = subjectBuyerNote(subj);
  return `<article class="report external buyer" data-report-mode="buyer" data-report-count="${shown.length}">
  <header class="report-head"><div><div class="report-brand">${brandMark()} RG Investment Group · ${BUYER_TITLE}</div>
    <h1>${subj ? esc(String(subj.label ?? '').slice(0, 160)) : 'Comparable properties'}</h1></div>
    <dl><dt>Report date</dt><dd>${esc(date)}</dd><dt>Prepared by</dt><dd>RG Investment Group</dd></dl></header>
  ${note ? `<h2>Property condition</h2><p class="buyer-note">${esc(note)}</p>` : ''}
  <h2>Side-by-side comparison</h2>${table}
  ${map ? `<h2>Map</h2>${map}<p class="small">S = the property. Numbers match the comparison table. Map © OpenFreeMap, OpenMapTiles, OpenStreetMap contributors.</p>` : ''}
  ${photos}
  <section class="disclaimer"><h2>Important</h2><p>${esc(BUYER_DISCLAIMER)}</p></section>
</article>`;
}

/** Plain-text version for email bodies, from the same public rows. */
export function buyerText(snapshot, opts = {}) {
  const rows = buyerRows(snapshot, opts);
  const note = subjectBuyerNote(snapshot?.subject);
  return [`${BUYER_TITLE}: ${snapshot?.subject?.label ?? 'the property'}`, '', ...(note ? [`Property condition: ${note}`, ''] : []),
    ...rows.map((r) => `${r.n}. ${r.address ?? ''}${r.city ? `, ${r.city}` : ''} · ${r.kind} · ${r.distanceMi == null ? '' : `${r.distanceMi.toFixed(2)} mi · `}${r.price == null ? priceCell(r) : `${usd(r.price)} (${r.basis})`} · ${r.beds ?? '—'} bd / ${r.baths ?? '—'} ba · ${r.sqft ?? '—'} sqft${r.condition ? `\n   Condition: ${r.condition}` : ''}`),
    '', BUYER_DISCLAIMER].join('\n');
}

/** A complete standalone HTML file of the buyer copy (download and email attachment). */
export function buyerDocument(html, subjectLabel) {
  const clean = (x) => String(x ?? '').replace(/[<>&"]/g, '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${BUYER_TITLE} · ${clean(subjectLabel ?? 'Comparable properties')}</title><meta name="robots" content="noindex"><style>body{font:14px/1.45 system-ui,sans-serif;color:#1d2230;max-width:1000px;margin:24px auto;padding:0 16px}table{border-collapse:collapse;width:100%;margin:8px 0 16px}th,td{border:1px solid #d8dbe0;padding:6px 8px;text-align:left;vertical-align:top}small{color:#5d636e}img{max-width:100%}.seller-comp img{width:32%;aspect-ratio:4/3;object-fit:cover;margin:0 1% 8px 0;border-radius:4px;vertical-align:top}.logo{display:inline-grid;place-items:center;width:22px;height:22px;margin-right:4px;border-radius:5px;background:#1d2a44;color:#fff;font-size:11px}.report-logo{height:34px;width:auto;margin-right:8px;vertical-align:middle}.report-brand{display:flex;align-items:center;font-weight:700}.no-photo-box{display:inline-grid;place-items:center;width:32%;aspect-ratio:4/3;margin:0 1% 8px 0;border:1px dashed #b8bec8;border-radius:4px;background:#f4f5f7;color:#5d636e;font-size:12px;text-align:center}.report-head{display:flex;justify-content:space-between;gap:16px}.disclaimer{margin-top:24px;padding:12px;border:1px solid #d8dbe0;background:#f7f7f5;font-size:12px}</style></head><body>${html}</body></html>`;
}

/** Last check before anything leaves the server: no links of any kind and no Drive references. */
export function assertBuyerSafe(html) {
  const bare = String(html).replace(/src="data:[^"]*"/g, '');
  if (/https?:\/\/|www\.|(drive|docs)\.google\.com/i.test(bare)) throw Object.assign(new Error('The Buyer Comp Report contained a link, so it was not produced.'), { status: 500 });
  return html;
}
