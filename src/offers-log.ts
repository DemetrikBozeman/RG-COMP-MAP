// Offers Log: every offer RG logs (manually, from a report email, or from the offer webhook), its status history,
// and links to the property and the deal. The original amount is never overwritten. Estimates are a separate record
// type and never appear here. Every entry point (toolbar, legend, Layers, property workspace, ?panel=offers-log)
// opens this one log in the bottom panel: same rows, counts, filters and export.
import type { Map as MLMap, GeoJSONSource } from 'maplibre-gl';
import { esc, k, money, shortDate, type Deal } from './data';
import type { EstimateRecord, OfferRecord } from './api';
import { OFFER_STATUS_LABEL } from './history';
import { FONT_BOLD } from './basemap';
import { isOfferMade, offerCounts, plural } from './offer-rules';

export const OFFER_STATUSES = ['draft', 'recorded', 'sent', 'countered', 'accepted', 'declined', 'withdrawn', 'closed'] as const;
export const OFFER_COLOR: Record<string, string> = { draft: '#78716c', recorded: '#9aa0aa', sent: '#a78bfa', countered: '#fbbf24', accepted: '#4ade80', declined: '#f87171', withdrawn: '#6b7280', closed: '#f472b6' };
const SYNC_LABEL: Record<string, string> = { synced: 'Synced', 'written-to-outbox': 'Test outbox', 'not-configured': 'Not set up', failed: 'Failed', error: 'Failed', pending: 'Pending' };
const EMAIL_LABEL: Record<string, string> = { accepted: 'accepted for delivery', delivered: 'delivered', 'written-to-outbox': 'test outbox only (not sent)', failed: 'failed', 'not-configured': 'not sent (email not configured)' };
const CHANNEL_LABEL: Record<string, string> = { email: 'email', verbal: 'verbal', text: 'text', mail: 'mail', 'in-person': 'in person' };
/** made: '' any · 'made' communicated to the seller (Offers Made) · 'not' drafts and recorded-but-unsent. */
export interface OfferFilter { q: string; status: string; made: '' | 'made' | 'not'; zip: string; source: string; by: string; from: string; to: string }
export const EMPTY_OFFER_FILTER: OfferFilter = { q: '', status: '', made: '', zip: '', source: '', by: '', from: '', to: '' };
export const offerFiltered = (f: OfferFilter) => Object.values(f).some((v) => v !== '');

const day = (o: OfferRecord) => (o.sentAt ?? o.createdAt).slice(0, 10);
export function filterOffers(list: OfferRecord[], f: OfferFilter) {
  const q = f.q.toLowerCase();
  return list.filter((o) => (!q || `${o.address ?? ''} ${o.zip ?? ''} ${o.id} ${o.dealId ?? ''}`.toLowerCase().includes(q)) && (!f.status || o.status === f.status) && (!f.zip || o.zip === f.zip)
    && (!f.made || (f.made === 'made') === isOfferMade(o))
    && (!f.source || o.source === f.source) && (!f.by || o.createdBy.toLowerCase().includes(f.by.toLowerCase())) && (!f.from || day(o) >= f.from) && (!f.to || day(o) <= f.to))
    .sort((a, b) => day(b).localeCompare(day(a)) || b.createdAt.localeCompare(a.createdAt));
}
/** Rows chosen in the log (kept while the log is open, expanded, restored or reopened). */
export const offerSel = new Set<string>();
/** What Show on Map uses: the selected rows that pass the filters, else every filtered row. */
export function offerScope(all: OfferRecord[], f: OfferFilter) {
  const rows = filterOffers(all, f); const chosen = rows.filter((o) => offerSel.has(o.id));
  const use = chosen.length ? chosen : rows;
  return { rows: use, label: chosen.length ? `${plural(chosen.length, 'selected row')}` : offerFiltered(f) ? `${plural(rows.length, 'filtered row')} of ${all.length}` : `all ${plural(rows.length, 'row')}` };
}
const sentText = (o: OfferRecord) => (isOfferMade(o) ? `Sent ${esc(o.sentAt!.slice(0, 10))}${o.channel ? ` · ${esc(CHANNEL_LABEL[o.channel] ?? o.channel)}` : ''}` : 'Not sent to the seller');

/** The log: tools and filters stay above the scrolling rows. */
export function offersLogHtml(all: OfferRecord[], f: OfferFilter, opts: { offline: string | null; sheet: string; unavailable?: string | null; mapped?: boolean }) {
  if (opts.unavailable) return `<p class="notice err" role="alert">The Offers Log could not be loaded: ${esc(opts.unavailable)}</p>`;
  const rows = filterOffers(all, f); const c = offerCounts(all);
  for (const id of [...offerSel]) if (!all.some((o) => o.id === id)) offerSel.delete(id);
  const chosen = rows.filter((o) => offerSel.has(o.id)).length;
  const zips = [...new Set(all.map((o) => o.zip).filter(Boolean))].sort() as string[];
  const sources = [...new Set(all.map((o) => o.source))].sort();
  const off = opts.offline ? ' disabled title="Saved work is unavailable in this session"' : '';
  const sel = (name: keyof OfferFilter, label: string, vals: [string, string][]) => `<select data-ofilter="${name}" aria-label="${label}" title="${label}"${f[name] ? ' class="on"' : ''}><option value="">${label}: any</option>${vals.map(([v, l]) => `<option value="${esc(v)}"${f[name] === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const scope = offerScope(all, f); const pinned = scope.rows.filter((o) => o.lon != null && o.lat != null).length;
  return `<div class="log-top">
    ${opts.offline ? `<p class="notice warn">${esc(opts.offline)}</p>` : ''}
    <div class="offer-filters" role="search">
      <input type="search" class="wide" data-ofilter="q" value="${esc(f.q)}" placeholder="Search address, ZIP, offer or deal ID" aria-label="Search the Offers Log">
      ${sel('made', 'Sent to seller', [['made', 'Offers Made (sent)'], ['not', 'Not sent (draft or recorded)']])}${sel('status', 'Status', OFFER_STATUSES.map((s) => [s, OFFER_STATUS_LABEL[s]]))}${sel('zip', 'ZIP', zips.map((z) => [z, z]))}${sel('source', 'Source', sources.map((s) => [s, s]))}
      <label class="inline">From <input type="date" data-ofilter="from" value="${esc(f.from)}"></label><label class="inline">To <input type="date" data-ofilter="to" value="${esc(f.to)}"></label>
      <input type="text" class="by" data-ofilter="by" value="${esc(f.by)}" placeholder="Logged by" aria-label="Logged by (staff email)">
      ${offerFiltered(f) ? '<button type="button" class="btn quiet sm" data-action="offers-filter-clear">Clear filters</button>' : ''}
    </div>
    <div class="record-tools log-tools"><span class="muted small" role="status" data-offer-count title="Offers Made counts only offers sent to the seller, including a logged verbal offer. Drafts and recorded offers stay in the log.">${rows.length} of ${plural(all.length, 'offer')} shown · <strong>${c.made}</strong> Offers Made${chosen ? ` · ${chosen} selected` : ''}</span><span class="spacer"></span>
      <button type="button" class="btn primary sm" data-action="offer-new"${off}>Log Offer</button>
      <button type="button" class="btn secondary sm" data-action="offers-show-map"${scope.rows.length ? '' : ' disabled'} aria-pressed="${!!opts.mapped}" title="${pinned} of ${scope.rows.length} have a location">${opts.mapped ? 'Exit focus' : `Show on Map · ${esc(scope.label)}`}</button>
      <button type="button" class="btn secondary sm" data-action="offers-export"${rows.length ? '' : ' disabled'}>Export CSV (${rows.length})</button></div>
    </div>
    ${rows.length ? `<div class="sheet-wrap"><table class="offer-sheet cmp-v offers"><thead><tr><th class="sel"><input type="checkbox" data-offer-all aria-label="Select all shown"${chosen && chosen === rows.length ? ' checked' : ''}></th><th scope="col">Date</th><th scope="col">Property</th><th scope="col">Amount</th><th scope="col">Status</th><th scope="col">Sent to seller</th><th scope="col">Deal</th><th scope="col">Sheet sync</th></tr></thead><tbody>
      ${rows.map((o) => `<tr data-offer-row="${esc(o.id)}"${offerSel.has(o.id) ? ' class="on"' : ''}><td class="sel"><input type="checkbox" data-offer-sel value="${esc(o.id)}"${offerSel.has(o.id) ? ' checked' : ''} aria-label="Select ${esc(o.address ?? o.id)}"></td><td>${esc(day(o))}</td>
        <th scope="row"><button type="button" class="linkish" data-action="offer-open" data-offer="${esc(o.id)}">${esc(o.address ?? '—')}</button><small>${esc([o.zip, o.source, o.createdBy.split('@')[0]].filter(Boolean).join(' · '))}${o.lon == null ? ' · no location' : ''}</small></th>
        <td>${o.amount != null ? k(o.amount) : '—'}${o.originalAmount != null && o.originalAmount !== o.amount ? `<small>first ${k(o.originalAmount)}</small>` : ''}</td><td><span class="ostat" style="--c:${OFFER_COLOR[o.status] ?? '#999'}">${esc(OFFER_STATUS_LABEL[o.status] ?? o.status)}</span></td>
        <td class="${isOfferMade(o) ? '' : 'muted'}">${sentText(o)}</td>
        <td>${o.dealId ? `<button type="button" class="linkish" data-action="deal-replay" data-deal="${esc(o.dealId)}">${esc(o.dealId.replace(/^TX:/, ''))}</button>` : '—'}</td>
        <td>${o.sync ? `<span class="sync ${esc(o.sync.status)}">${esc(SYNC_LABEL[o.sync.status] ?? o.sync.status)}</span>${o.sync.status === 'failed' || o.sync.status === 'error' ? ` <button type="button" class="linkish" data-action="offer-sync" data-offer="${esc(o.id)}">Retry</button>` : ''}` : '<span class="miss">—</span>'}</td></tr>`).join('')}
    </tbody></table></div><p class="muted small log-note">Offers Made counts only offers sent to the seller (including a logged verbal offer) · original amounts kept · estimates are not offers · ${esc(opts.sheet)}</p>` : `<div class="empty"><p>${all.length ? 'No offers match these filters.' : 'No offers logged yet. Offers are logged when a report email states an offer, from the offer webhook, or with Log Offer.'}</p></div>`}`;
}

export const offerCsvRows = (list: OfferRecord[]) => list.map((o) => ({
  offer_id: o.id, date: day(o), status: o.status, offer_made: isOfferMade(o) ? 'yes' : 'no', sent_at: o.sentAt ?? '', channel: o.channel ?? '', original_amount: o.originalAmount, current_amount: o.amount, address: o.address, city: o.city, zip: o.zip, zone: o.zone, tier: o.tier,
  property_type: o.propertyType, beds: o.beds, baths: o.baths, sqft: o.sqft, source: o.source, deal_id: o.dealId ?? '', property_id: o.propertyId ?? '', report_id: o.reportId ?? '', email_status: o.emailStatus ?? '', created_by: o.createdBy, updated_at: o.updatedAt,
}));

export function offerDetailBody(o: OfferRecord, deals: Deal[]) {
  const hist = o.history.slice().reverse().map((h) => `<li><span class="muted">${esc(h.at.slice(0, 16).replace('T', ' '))}</span> · ${esc(h.by)} · <strong>${esc(h.action)}</strong>${h.data ? ` · ${esc(Object.entries(h.data).map(([kk, v]) => `${kk}: ${typeof v === 'number' ? money(v) : v}`).join(', '))}` : ''}${h.note ? `<br><em>${esc(h.note)}</em>` : ''}</li>`).join('');
  return `<p><span class="ostat" style="--c:${OFFER_COLOR[o.status] ?? '#999'}">${esc(OFFER_STATUS_LABEL[o.status] ?? o.status)}</span> <strong>${o.amount != null ? money(o.amount) : 'Amount not recorded'}</strong>${o.originalAmount != null && o.originalAmount !== o.amount ? ` <span class="muted">(original ${money(o.originalAmount)}, kept)</span>` : ''}</p>
    <p class="muted small">${esc(o.address ?? '')}${o.zip ? ` · ${esc(o.zip)}` : ''} · ${esc(o.id)} · source ${esc(o.source)}${o.reportId ? ` · report ${esc(o.reportId)}` : ''}${o.emailStatus ? ` · email: ${esc(EMAIL_LABEL[o.emailStatus] ?? o.emailStatus)}` : ''}${o.sync ? ` · sheet: ${esc(o.sync.status)}` : ''}</p>
    <p class="small">${sentText(o)}${isOfferMade(o) ? ' · counted in Offers Made, also after later status changes' : ' · not counted in Offers Made until it is sent'}</p>
    <div class="fd-grid"><label>New status<select name="status">${OFFER_STATUSES.map((s) => `<option value="${s}"${s === o.status ? ' selected' : ''}>${OFFER_STATUS_LABEL[s]}</option>`).join('')}</select></label>
      <label>How it was sent<select name="channel"><option value="">${o.channel ? 'Keep: ' + esc(CHANNEL_LABEL[o.channel] ?? o.channel) : 'Not recorded'}</option>${Object.entries(CHANNEL_LABEL).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label>Amount (counter or revised)<input name="amount" type="number" min="0" step="500" value="${o.amount ?? ''}"></label>
      <label class="wide">Linked RG deal<select name="dealId"><option value="">None</option>${deals.map((d) => `<option value="${esc(d.id)}"${o.dealId === d.id ? ' selected' : ''}>${esc(d.id)} · ${esc(d.address)}</option>`).join('')}</select></label>
      <label class="wide">Note<input name="note" placeholder="e.g. seller countered by phone"></label></div>
    <details class="tx-history" open><summary>Status history (${o.history.length})</summary><ul>${hist}</ul></details>`;
}
export function newOfferBody(subjectLabel: string | null) {
  return `<p class="muted">Logs an offer for ${subjectLabel ? `<strong>${esc(subjectLabel)}</strong>` : 'a property'}. Choose <strong>Sent</strong> or <strong>Verbal offer</strong> only if the offer actually reached the seller; those count in Offers Made. A draft or a recorded offer stays in the log but is not counted. Offers sent by report email are logged automatically.</p>
    ${subjectLabel ? '' : '<label>Address<input name="address" required></label><label>ZIP<input name="zip" maxlength="5"></label>'}
    <div class="fd-grid"><label>Amount<input name="amount" type="number" min="0" step="500" required></label><label>Status<select name="status"><option value="draft">Draft (not sent)</option><option value="recorded" selected>Recorded (not sent)</option><option value="sent">Sent (email, text or mail)</option><option value="verbal">Verbal offer (told the seller)</option></select></label>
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
