// Offers log: every offer RG logs (manually, from a report email, or from the offer webhook), its status
// history, and links to the property and the deal. The original amount is never overwritten. Estimates
// are a separate record type and never appear here.
import type { Map as MLMap, GeoJSONSource } from 'maplibre-gl';
import { esc, k, money, shortDate, type Deal } from './data';
import type { EstimateRecord, OfferRecord } from './api';
import { OFFER_STATUS_LABEL } from './history';
import { FONT_BOLD } from './basemap';

export const OFFER_STATUSES = ['recorded', 'sent', 'countered', 'accepted', 'declined', 'withdrawn', 'closed'] as const;
export const OFFER_COLOR: Record<string, string> = { recorded: '#9aa0aa', sent: '#a78bfa', countered: '#fbbf24', accepted: '#4ade80', declined: '#f87171', withdrawn: '#6b7280', closed: '#f472b6' };
export interface OfferFilter { q: string; status: string; zip: string; source: string; by: string; from: string; to: string }
export const EMPTY_OFFER_FILTER: OfferFilter = { q: '', status: '', zip: '', source: '', by: '', from: '', to: '' };

const day = (o: OfferRecord) => (o.sentAt ?? o.createdAt).slice(0, 10);
export function filterOffers(list: OfferRecord[], f: OfferFilter) {
  const q = f.q.toLowerCase();
  return list.filter((o) => (!q || `${o.address ?? ''} ${o.zip ?? ''} ${o.id} ${o.dealId ?? ''}`.toLowerCase().includes(q)) && (!f.status || o.status === f.status) && (!f.zip || o.zip === f.zip)
    && (!f.source || o.source === f.source) && (!f.by || o.createdBy.toLowerCase().includes(f.by.toLowerCase())) && (!f.from || day(o) >= f.from) && (!f.to || day(o) <= f.to))
    .sort((a, b) => day(b).localeCompare(day(a)) || b.createdAt.localeCompare(a.createdAt));
}

export function offersLogHtml(all: OfferRecord[], f: OfferFilter, opts: { offline: string | null; layerOn: boolean; sheet: string }) {
  const rows = filterOffers(all, f);
  const zips = [...new Set(all.map((o) => o.zip).filter(Boolean))].sort() as string[];
  const sources = [...new Set(all.map((o) => o.source))].sort();
  const off = opts.offline ? ' disabled title="Saved work is unavailable in this session"' : '';
  const sel = (name: keyof OfferFilter, label: string, vals: [string, string][]) => `<label>${label}<select data-ofilter="${name}"><option value="">Any</option>${vals.map(([v, l]) => `<option value="${esc(v)}"${f[name] === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  return `<div class="panel-head"><button type="button" class="back" data-action="panel-close" aria-label="Back to offer zones">←</button><div><h2>Offers log</h2><p class="muted">${rows.length} of ${all.length} offer${all.length === 1 ? '' : 's'} · original amounts kept · estimates are not offers</p></div></div>
    ${opts.offline ? `<p class="notice warn">${esc(opts.offline)}</p>` : ''}
    <p class="muted small">${esc(opts.sheet)}</p>
    <div class="offer-filters">
      <label class="wide">Search <input type="search" data-ofilter="q" value="${esc(f.q)}" placeholder="Address, ZIP, offer or deal ID"></label>
      ${sel('status', 'Status', OFFER_STATUSES.map((s) => [s, OFFER_STATUS_LABEL[s]]))}${sel('zip', 'ZIP', zips.map((z) => [z, z]))}${sel('source', 'Source', sources.map((s) => [s, s]))}
      <label>From <input type="date" data-ofilter="from" value="${esc(f.from)}"></label><label>To <input type="date" data-ofilter="to" value="${esc(f.to)}"></label>
      <label>By <input type="text" data-ofilter="by" value="${esc(f.by)}" placeholder="staff email"></label>
    </div>
    <div class="record-tools"><button type="button" class="btn" data-action="offer-new"${off}>Log an offer</button><button type="button" class="btn ghost" data-action="offers-export"${rows.length ? '' : ' disabled'}>Export CSV (${rows.length})</button>
      <button type="button" class="btn ghost" data-action="offers-layer" aria-pressed="${opts.layerOn}">${opts.layerOn ? 'Hide' : 'Show'} Offers Made on map</button></div>
    ${rows.length ? `<div class="sheet-wrap"><table class="offer-sheet"><thead><tr><th>Date</th><th>Property</th><th>Amount</th><th>Status</th><th>Deal</th></tr></thead><tbody>
      ${rows.map((o) => `<tr data-offer-row="${esc(o.id)}"><td>${esc(day(o))}</td><td><button type="button" class="linkish" data-action="offer-open" data-offer="${esc(o.id)}">${esc(o.address ?? '—')}</button><small>${esc([o.zip, o.source, o.createdBy.split('@')[0]].filter(Boolean).join(' · '))}</small></td>
        <td>${o.amount != null ? k(o.amount) : '—'}${o.originalAmount != null && o.originalAmount !== o.amount ? `<small>first ${k(o.originalAmount)}</small>` : ''}</td><td><span class="ostat" style="--c:${OFFER_COLOR[o.status] ?? '#999'}">${esc(OFFER_STATUS_LABEL[o.status] ?? o.status)}</span></td>
        <td>${o.dealId ? `<button type="button" class="linkish" data-action="deal-replay" data-deal="${esc(o.dealId)}">${esc(o.dealId.replace(/^TX:/, ''))}</button>` : '—'}</td></tr>`).join('')}
    </tbody></table></div>` : `<div class="empty"><p>${all.length ? 'No offers match these filters.' : 'No offers logged yet. Offers are logged when a report email states an offer, from the offer webhook, or with “Log an offer”.'}</p></div>`}`;
}

export const offerCsvRows = (list: OfferRecord[]) => list.map((o) => ({
  offer_id: o.id, date: day(o), status: o.status, original_amount: o.originalAmount, current_amount: o.amount, address: o.address, city: o.city, zip: o.zip, zone: o.zone, tier: o.tier,
  property_type: o.propertyType, beds: o.beds, baths: o.baths, sqft: o.sqft, source: o.source, deal_id: o.dealId ?? '', property_id: o.propertyId ?? '', report_id: o.reportId ?? '', email_status: o.emailStatus ?? '', created_by: o.createdBy, updated_at: o.updatedAt,
}));

export function offerDetailBody(o: OfferRecord, deals: Deal[]) {
  const hist = o.history.slice().reverse().map((h) => `<li><span class="muted">${esc(h.at.slice(0, 16).replace('T', ' '))}</span> · ${esc(h.by)} · <strong>${esc(h.action)}</strong>${h.data ? ` · ${esc(Object.entries(h.data).map(([kk, v]) => `${kk}: ${typeof v === 'number' ? money(v) : v}`).join(', '))}` : ''}${h.note ? `<br><em>${esc(h.note)}</em>` : ''}</li>`).join('');
  return `<p><span class="ostat" style="--c:${OFFER_COLOR[o.status] ?? '#999'}">${esc(OFFER_STATUS_LABEL[o.status] ?? o.status)}</span> <strong>${o.amount != null ? money(o.amount) : 'Amount not recorded'}</strong>${o.originalAmount != null && o.originalAmount !== o.amount ? ` <span class="muted">(original ${money(o.originalAmount)}, kept)</span>` : ''}</p>
    <p class="muted small">${esc(o.address ?? '')}${o.zip ? ` · ${esc(o.zip)}` : ''} · ${esc(o.id)} · source ${esc(o.source)}${o.reportId ? ` · report ${esc(o.reportId)}` : ''}${o.emailStatus ? ` · email ${esc(o.emailStatus)}` : ''}${o.sync ? ` · sheet: ${esc(o.sync.status)}` : ''}</p>
    <div class="fd-grid"><label>New status<select name="status">${OFFER_STATUSES.map((s) => `<option value="${s}"${s === o.status ? ' selected' : ''}>${OFFER_STATUS_LABEL[s]}</option>`).join('')}</select></label>
      <label>Amount (counter or revised)<input name="amount" type="number" min="0" step="500" value="${o.amount ?? ''}"></label>
      <label class="wide">Linked RG deal<select name="dealId"><option value="">None</option>${deals.map((d) => `<option value="${esc(d.id)}"${o.dealId === d.id ? ' selected' : ''}>${esc(d.id)} · ${esc(d.address)}</option>`).join('')}</select></label>
      <label class="wide">Note<input name="note" placeholder="e.g. seller countered by phone"></label></div>
    <details class="tx-history" open><summary>Status history (${o.history.length})</summary><ul>${hist}</ul></details>`;
}
export function newOfferBody(subjectLabel: string | null) {
  return `<p class="muted">Logs an offer for ${subjectLabel ? `<strong>${esc(subjectLabel)}</strong>` : 'a property'}. Choose <strong>Sent</strong> only if the offer actually went to the seller; otherwise it stays <strong>Recorded</strong>. Offers sent by report email are logged automatically.</p>
    ${subjectLabel ? '' : '<label>Address<input name="address" required></label><label>ZIP<input name="zip" maxlength="5"></label>'}
    <div class="fd-grid"><label>Amount<input name="amount" type="number" min="0" step="500" required></label><label>Status<select name="status"><option value="recorded">Recorded (not sent)</option><option value="sent">Sent</option></select></label>
    <label class="wide">Note<input name="note" placeholder="e.g. verbal offer on the walkthrough"></label></div>`;
}
export function estimateBody(e: EstimateRecord) {
  const s = (e.subject ?? {}) as Record<string, unknown>;
  return `<p class="notice">Estimate only: this is not an offer and not a sale.</p>
    <p><strong>${e.result?.low != null && e.result?.high != null ? `${k(e.result.low)}–${k(e.result.high)}` : 'No range'}</strong> · ${esc(String(s.address ?? s.label ?? ''))}</p>
    <p class="muted small">${esc(e.id)} · ${e.source === 'website' ? 'website' : 'staff'} · ${esc(e.status)} · ${esc(shortDate(e.createdAt.slice(0, 10)))}${e.funnel ? ` · ${esc(e.funnel)}` : ''}${e.confidence?.score != null ? ` · confidence ${e.confidence.score}` : ''}</p>
    ${e.missing.length ? `<p class="muted small">Missing inputs: ${esc(e.missing.join(', '))}</p>` : ''}${e.reviewReasons.length ? `<p class="warn small">Review: ${esc(e.reviewReasons.join('; '))}</p>` : ''}`;
}

// ---------------------------------------------------------------- Offers Made map layer
export function addOffersLayer(map: MLMap) {
  map.addSource('offers-made', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'offers-made', type: 'circle', source: 'offers-made', layout: { visibility: 'none' }, paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 15, 9], 'circle-color': ['get', 'color'], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.5, 'circle-opacity': 0.9,
  } });
  map.addLayer({ id: 'offers-made-label', type: 'symbol', source: 'offers-made', minzoom: 13, layout: { visibility: 'none', 'text-field': ['get', 'label'], 'text-font': FONT_BOLD, 'text-size': 11, 'text-offset': [0, 1.3], 'text-anchor': 'top' },
    paint: { 'text-color': '#f1f3f6', 'text-halo-color': '#15171a', 'text-halo-width': 1.5 } });
}
export function setOffersLayer(map: MLMap, offers: OfferRecord[], visible: boolean) {
  const src = map.getSource('offers-made') as GeoJSONSource | undefined; if (!src) return;
  src.setData({ type: 'FeatureCollection', features: offers.filter((o) => o.lon != null && o.lat != null).map((o) => ({ type: 'Feature', properties: { id: o.id, color: OFFER_COLOR[o.status] ?? '#999', label: `${o.amount != null ? k(o.amount) : '—'} · ${OFFER_STATUS_LABEL[o.status] ?? o.status}` }, geometry: { type: 'Point', coordinates: [o.lon!, o.lat!] } })) });
  for (const id of ['offers-made', 'offers-made-label']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
}
