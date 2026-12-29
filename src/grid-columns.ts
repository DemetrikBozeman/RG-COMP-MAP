// Spreadsheet columns for the Deal Map and the Offer Map, each mapped to the field it reads in RG Maps.
// Seller asking price, offer amount, contract price and dispo price are separate columns from separate fields;
// property owner (the seller contact) and assigned rep are separate too. A missing value shows a dash; a recorded
// zero shows $0. Fields RG Maps does not hold are listed as unavailable with the system that owns them.
import { esc, STATUS, COMP_SOURCE_LABEL, compSource, TIER_LABEL, type Comp, type Deal, type Dataset, type Tier } from './data';
import type { StoreState, OfferRecord, PropertyRecord, DealRecord } from './api';
import { fmt, type Col } from './grid';
import { leadOf, OFFER_STATUS_LABEL } from './history';
import { daysToClose } from '../server/closings.mjs';
import { addressKey } from './overlay';

export const RESTRICTED = 'Financial actual. Shown to admins, dispositions managers, approvers and finance viewers.';
const GHL_OPP = 'Not in RG Maps. It is on the GoHighLevel opportunity and needs the CRM deal field mapping.';
export const UNMAPPED = {
  rep: 'Not in RG Maps. The assigned rep is the opportunity owner in GoHighLevel; it needs the CRM deal field mapping.',
  dealName: `Deal name: ${GHL_OPP}`,
  contractStatus: 'Not tracked separately in RG Maps (Deal status shows Under Contract). The contract’s own status is in GoHighLevel.',
  asking: 'Not in RG Maps. The seller’s asking price is on the GoHighLevel opportunity (Acquisitions); it needs the CRM field mapping.',
  rentDeal: 'Not on RG deal records. Rent is recorded on Atlas and USA Property Hunters listings (Offer Map).',
  profitOffer: 'Expected profit is tracked on deals (Deal Map), not on Offer Map properties.',
};

export interface Ctx {
  data: Dataset; store: StoreState; financials: boolean;
  card: (txId: string | undefined | null) => { status: string } | null; cardLabel: (status: string) => string;
  photos: (target: string) => { id: string }[];
  ceiling: (zip: string | null, tier: Tier | null) => { high: number | null; status: 'approved' | 'draft' | 'none'; basis: string } | null;
}

// ------------------------------------------------------------------ offers shared by both maps
const street = (a: string | null | undefined) => (a ?? '').split(',')[0].trim().toLowerCase().replace(/\s+/g, ' ');
const offerTime = (o: OfferRecord) => o.sentAt ?? o.createdAt;
export function offersIndex(offers: OfferRecord[]) {
  const byDeal = new Map<string, OfferRecord[]>(); const byProp = new Map<string, OfferRecord[]>(); const byStreet = new Map<string, OfferRecord[]>();
  const push = (m: Map<string, OfferRecord[]>, k: string | null | undefined, o: OfferRecord) => { if (!k) return; const l = m.get(k) ?? []; l.push(o); m.set(k, l); };
  for (const o of offers) { push(byDeal, o.dealId, o); push(byProp, o.propertyId ?? null, o); push(byStreet, street(o.address) ? `${street(o.address)}|${o.zip ?? ''}` : null, o); }
  return { byDeal, byProp, byStreet };
}
const newestFirst = (l: OfferRecord[]) => [...new Map(l.map((o) => [o.id, o])).values()].sort((a, b) => offerTime(b).localeCompare(offerTime(a)));
function offerCell(list: OfferRecord[]) {
  const o = list[0]; if (!o) return fmt.dash;
  const amt = o.amount == null ? 'No amount' : fmt.money(o.amount);
  return `<button type="button" class="gv-link" data-gv-offer="${esc(o.id)}" title="Open this Offer Log entry">${amt}</button><span class="gv-sub">${esc(OFFER_STATUS_LABEL[o.status] ?? o.status)}</span>${list.length > 1 ? ` <button type="button" class="gv-link gv-sub" data-gv-offers="${esc(o.address ?? '')}" title="Show every offer for this address in the Offer Log">${list.length} offers</button>` : ''}`;
}
const tag = (text: string, cls = '') => `<span class="gv-tag${cls ? ` ${cls}` : ''}">${esc(text)}</span>`;
const restricted = (fin: boolean) => (fin ? null : RESTRICTED);

// ------------------------------------------------------------------ Deal Map
export interface DealRow { d: Deal; tx: DealRecord | null; prop: PropertyRecord | null; offers: OfferRecord[] }
export function dealRows(deals: Deal[], c: Ctx): DealRow[] {
  const ix = offersIndex(c.store.offers);
  const txById = new Map(c.store.deals.map((t) => [t.id, t]));
  const propById = new Map(c.store.properties.map((p) => [p.id, p]));
  return deals.map((d) => {
    const tx = d.txId ? txById.get(d.txId) ?? null : null;
    const prop = tx?.propertyId ? propById.get(tx.propertyId) ?? null : null;
    const offers = newestFirst([...(ix.byDeal.get(d.id) ?? []), ...(d.txId ? ix.byDeal.get(d.txId) ?? [] : []), ...(ix.byDeal.get(`TX:${d.txId}`) ?? []), ...(ix.byStreet.get(`${street(d.address)}|${d.zip}`) ?? [])]);
    return { d, tx, prop, offers };
  });
}
export const DEAL_DEFAULTS = ['address', 'city', 'zip', 'status', 'source', 'rep', 'latestOffer', 'contractPrice', 'dispoPrice', 'closeDate'];
export function dealColumns(c: Ctx): Col<DealRow>[] {
  const fin = c.financials;
  const closed = (r: DealRow) => r.d.status === 'closed';
  return [
    { id: 'address', label: 'Address', width: 260, get: (r) => r.d.address, html: (r) => `<button type="button" class="gv-addr" data-gv-open="${esc(r.d.id)}" title="Open the deal record">${esc(r.d.address)}</button>`, source: 'Deal record address' },
    { id: 'city', label: 'City', width: 110, get: (r) => r.d.city || null, source: 'Deal record city' },
    { id: 'zip', label: 'ZIP', width: 80, get: (r) => r.d.zip || null, source: 'Deal record ZIP' },
    { id: 'status', label: 'Deal status', width: 140, get: (r) => STATUS[r.d.status].label, html: (r) => `<span class="gv-pill"><span class="dot" style="--c:${STATUS[r.d.status].color}"></span>${STATUS[r.d.status].label}</span>`, source: 'Deal status on the deal record' },
    { id: 'source', label: 'Deal source', width: 140, get: (r) => leadOf(r.d), source: 'Lead source on the deal record (“Not recorded” when the deal sheet has none)' },
    { id: 'rep', label: 'Assigned rep', get: () => null, unmapped: UNMAPPED.rep },
    { id: 'latestOffer', label: 'Latest offer', kind: 'money', width: 170, get: (r) => r.offers[0]?.amount ?? null, html: (r) => offerCell(r.offers), source: 'Newest Offer Log entry for this deal or address (amount and status)' },
    { id: 'contractPrice', label: 'Contract price', kind: 'money', get: (r) => r.d.contractPrice, html: (r) => fmt.money(r.d.contractPrice), source: 'RG contract price on the deal record' },
    { id: 'dispoPrice', label: 'Dispo price', kind: 'money', get: (r) => r.d.askingPrice, html: (r) => fmt.money(r.d.askingPrice), source: 'Dispo (buyer) price on the deal record' },
    { id: 'closeDate', label: 'Closing date', kind: 'date', get: (r) => r.d.closeDate ?? null, html: (r) => fmt.date(r.d.closeDate), source: 'Closing date on the deal record' },
    // additional fields
    { id: 'dealName', label: 'Deal name', get: () => null, unmapped: UNMAPPED.dealName },
    { id: 'owner', label: 'Property owner / seller', width: 170, get: (r) => r.prop?.crm?.contactName ?? null, noExport: true, source: 'Seller contact on the linked RG property record (from the CRM). Not included in CSV exports.' },
    { id: 'contractStatus', label: 'Contract status', get: () => null, unmapped: UNMAPPED.contractStatus },
    { id: 'contractDate', label: 'Contract date', kind: 'date', get: (r) => r.d.contractDate, html: (r) => fmt.date(r.d.contractDate), source: 'Contract date on the deal record' },
    { id: 'daysToClose', label: 'Days to Close', kind: 'number', width: 110, get: (r) => (closed(r) ? daysToClose(r.d.contractDate, r.d.closeDate ?? null) : null), html: (r) => { const n = closed(r) ? daysToClose(r.d.contractDate, r.d.closeDate ?? null) : null; return n == null ? fmt.dash : String(n); }, source: 'Calendar days from contract date to closing date (closed deals)' },
    { id: 'closingRecord', label: 'Closing record', width: 140, get: (r) => (r.d.status !== 'closed' ? null : r.d.verified ? 'Confirmed' : r.tx ? 'Pending review' : 'Deal sheet'), html: (r) => (r.d.status !== 'closed' ? fmt.dash : r.d.verified ? tag('Confirmed', 'ok') : r.tx ? tag('Pending review', 'warn') : tag('Deal sheet')), source: 'Closing confirmation on the RG transaction (changes go through Confirm closing)' },
    { id: 'pictures', label: 'Pictures', kind: 'number', width: 110, get: (r) => (r.d.txId ? c.photos(`deal:${r.d.txId}`).length : 0) + (r.d.photoCount ?? 0), html: (r) => { const st = r.d.txId ? c.photos(`deal:${r.d.txId}`) : []; const n = st.length + (r.d.photoCount ?? 0); return `${st[0] ? `<span class="gv-thumb" style="background-image:url('/api/photos/${encodeURIComponent(st[0].id)}')"></span>` : ''}${n}`; }, source: 'Photos uploaded in RG Maps plus photos in the deal’s Drive folder' },
    { id: 'beds', label: 'Bedrooms', kind: 'number', width: 90, get: (r) => r.d.beds, html: (r) => fmt.num(r.d.beds), source: 'Deal record' },
    { id: 'baths', label: 'Bathrooms', kind: 'number', width: 95, get: (r) => r.d.baths, html: (r) => fmt.num(r.d.baths), source: 'Deal record' },
    { id: 'sqft', label: 'Square feet', kind: 'number', width: 100, get: (r) => r.d.sqft, html: (r) => fmt.num(r.d.sqft), source: 'Deal record' },
    { id: 'propertyType', label: 'Property type', width: 120, get: (r) => r.d.propertyType || null, source: 'Property details on the deal record' },
    { id: 'yearBuilt', label: 'Year built', kind: 'number', width: 95, get: (r) => r.d.yearBuilt, html: (r) => (r.d.yearBuilt == null ? fmt.dash : String(r.d.yearBuilt)), source: 'Property details on the deal record' },
    { id: 'tier', label: 'Rehab level', width: 110, get: (r) => TIER_LABEL[r.d.tier] ?? null, source: 'Rehab tier on the deal record' },
    { id: 'zone', label: 'Zone', width: 160, get: (r) => r.d.zone || null, source: 'Offer Zone for the deal’s ZIP' },
    { id: 'occupancy', label: 'Occupancy', width: 110, get: (r) => (r.d.rented == null ? null : r.d.rented ? 'Rented' : 'Not rented'), source: 'Rented flag on the deal record' },
    { id: 'rent', label: 'Rent amount', get: () => null, unmapped: UNMAPPED.rentDeal },
    { id: 'classification', label: 'Standard or JV', width: 110, get: (r) => (r.d.classification === 'jv' ? 'JV' : r.d.classification === 'standard' ? 'Standard' : null), source: 'Closing classification on the RG transaction' },
    { id: 'expectedProfit', label: 'Expected profit', kind: 'money', width: 130, restricted: restricted(fin), get: (r) => (r.d.askingPrice != null && r.d.contractPrice != null ? r.d.askingPrice - r.d.contractPrice : null), html: (r) => fmt.money(r.d.askingPrice != null && r.d.contractPrice != null ? r.d.askingPrice - r.d.contractPrice : null), source: 'Dispo price minus contract price on the deal record' },
    { id: 'assignmentFee', label: 'Actual assignment fee', kind: 'money', width: 150, restricted: restricted(fin), get: (r) => (closed(r) ? r.d.assignmentFee : null), html: (r) => fmt.money(closed(r) ? r.d.assignmentFee : null), source: 'Total assignment fee on closed deals (changes go through the closing record)' },
    { id: 'publishing', label: 'Website publishing', width: 170, get: (r) => { const k = c.card(r.d.txId); return k ? c.cardLabel(k.status) : null; }, html: (r) => { const k = c.card(r.d.txId); return k ? tag(c.cardLabel(k.status), k.status === 'published' ? 'ok' : k.status === 'published-edits' ? 'warn' : '') : fmt.dash; }, source: 'Seller Deal Map card status (publish and unpublish in Seller Deal Map)' },
    { id: 'created', label: 'Created', kind: 'date', get: (r) => r.tx?.createdAt ?? r.d.addedAt ?? null, html: (r) => fmt.date(r.tx?.createdAt ?? r.d.addedAt ?? null), source: 'When the RG transaction was entered in RG Maps (deal-sheet rows have no date)' },
    { id: 'updated', label: 'Updated', kind: 'date', get: (r) => r.tx?.updatedAt ?? null, html: (r) => fmt.date(r.tx?.updatedAt ?? null), source: 'Last change to the RG transaction in RG Maps' },
    { id: 'dealId', label: 'Record ID', width: 170, get: (r) => r.d.id, source: 'Stable RG Maps deal ID' },
  ];
}

// ------------------------------------------------------------------ Offer Map
export interface OfferRow { id: string; kind: 'comp' | 'property' | 'offer'; comp: Comp | null; prop: PropertyRecord | null; offers: OfferRecord[]; address: string; zip: string | null; lon: number | null; lat: number | null }
export interface OfferRowFilter { comp: (c: Comp) => boolean; prop: (p: PropertyRecord) => boolean; offer: (o: OfferRecord) => boolean; saved: boolean; offerOnly: boolean; groupOf: (c: Comp) => { key: string; ids: string[] } | null; selected: string | null }
/** One row per property, like the map's one pin per property: the dots the Offer Map draws (plus matching records it
 *  cannot pin), saved properties, and addresses that are only in the Offer Log. */
export function offerRows(c: Ctx, f: OfferRowFilter): OfferRow[] {
  const ix = offersIndex(c.store.offers);
  const rows: OfferRow[] = []; const seenGroup = new Set<string>(); const byStreet = new Map<string, OfferRow>(); const byComp = new Map<string, OfferRow>();
  for (const comp of c.data.comps) {
    if (!f.comp(comp)) continue;
    const g = f.groupOf(comp);
    if (g && g.ids.length > 1) { if (seenGroup.has(g.key)) { const r = byStreet.get(`${street(comp.address)}|${comp.zip ?? ''}`); if (r) byComp.set(comp.id, r); continue; } seenGroup.add(g.key); }
    const r: OfferRow = { id: comp.id, kind: 'comp', comp, prop: null, offers: [], address: comp.address, zip: comp.zip, lon: comp.lon, lat: comp.lat };
    rows.push(r); byComp.set(comp.id, r); byStreet.set(`${street(comp.address)}|${comp.zip ?? ''}`, r);
  }
  for (const p of c.store.properties) {
    const linked = (p.sources ?? []).find((s) => s.kind === 'comp' && s.id && byComp.has(String(s.id)));
    const r = linked ? byComp.get(String(linked.id))! : byStreet.get(`${street(p.address)}|${p.zip ?? ''}`);
    if (r) { r.prop = p; continue; }
    if (!f.saved || !f.prop(p)) continue;
    const nr: OfferRow = { id: `PROP:${p.id}`, kind: 'property', comp: null, prop: p, offers: [], address: p.address.split(',')[0], zip: p.zip, lon: p.lon, lat: p.lat };
    rows.push(nr); byStreet.set(`${street(p.address)}|${p.zip ?? ''}`, nr);
  }
  for (const r of rows) r.offers = newestFirst([...(r.prop ? ix.byProp.get(r.prop.id) ?? [] : []), ...(ix.byStreet.get(`${street(r.address)}|${r.zip ?? ''}`) ?? [])]);
  if (f.offerOnly) {
    const used = new Set(rows.flatMap((r) => r.offers.map((o) => o.id)));
    const groups = new Map<string, OfferRecord[]>();
    for (const o of c.store.offers) { if (used.has(o.id) || !o.address || !f.offer(o)) continue; const k = `${street(o.address)}|${o.zip ?? ''}`; groups.set(k, [...(groups.get(k) ?? []), o]); }
    for (const list of groups.values()) { const o = newestFirst(list)[0]; rows.push({ id: `OFR:${o.id}`, kind: 'offer', comp: null, prop: null, offers: newestFirst(list), address: o.address!.split(',')[0], zip: o.zip, lon: o.lon, lat: o.lat }); }
  }
  return rows;
}
const recordType = (r: OfferRow) => (r.comp ? (r.comp.dealId ? 'RG closing' : `${COMP_SOURCE_LABEL[compSource(r.comp)]} listing`) : r.kind === 'property' ? 'Saved property' : 'Offer Log only');
const rowTier = (r: OfferRow): Tier | null => {
  const t = (r.prop?.work?.tier ?? r.prop?.assessment?.condition?.rehab ?? r.comp?.tier ?? r.offers[0]?.tier ?? null) as string | null;
  return t === 'light' || t === 'medium' || t === 'heavy' ? t : null;
};
const repairs = (r: OfferRow) => r.prop?.assessment?.repairs?.range ?? null;
const detail = (r: OfferRow, k: 'beds' | 'baths' | 'sqft' | 'yearBuilt'): number | null => {
  const v = r.prop?.details?.[k] ?? r.comp?.[k] ?? r.offers[0]?.[k as 'beds' | 'baths' | 'sqft'] ?? null; const n = v == null || v === '' ? null : Number(v); return Number.isFinite(n as number) ? n : null;
};
export const OFFER_DEFAULTS = ['address', 'zip', 'zone', 'tier', 'asking', 'arv', 'repairs', 'ceiling', 'latestOffer'];
export function offerColumns(c: Ctx): Col<OfferRow>[] {
  const fin = c.financials;
  const deal = (r: OfferRow) => (r.comp?.dealId ? c.data.deals.find((d) => d.id === r.comp!.dealId) ?? null : null);
  const ceil = (r: OfferRow) => c.ceiling(r.zip, rowTier(r));
  const occ = (r: OfferRow) => (r.prop?.details?.occupancy as string | undefined) || r.comp?.occupancy || null;
  const rent = (r: OfferRow) => r.comp?.rent?.inPlace ?? r.comp?.rent?.projected ?? r.comp?.rent?.unspecifiedBasis ?? null;
  const pics = (r: OfferRow) => (r.prop ? c.photos(`property:${r.prop.id}`).length : 0) + (r.comp?.photos?.gallery?.length ?? 0);
  return [
    { id: 'address', label: 'Address', width: 260, get: (r) => r.address, html: (r) => `<button type="button" class="gv-addr" data-gv-open="${esc(r.id)}" title="Open the property details">${esc(r.address)}</button>`, source: 'Property record address' },
    { id: 'zip', label: 'ZIP', width: 80, get: (r) => r.zip, source: 'Property record ZIP' },
    { id: 'zone', label: 'Offer Zone', width: 170, get: (r) => (r.zip ? c.data.zones[r.zip]?.name ?? null : null), source: 'Offer Zone for the ZIP' },
    { id: 'tier', label: 'Rehab tier', width: 110, get: (r) => { const t = rowTier(r); return t ? TIER_LABEL[t] : null; }, source: 'Saved rehab level on the property, else the record’s tier' },
    { id: 'asking', label: 'Seller asking price', kind: 'money', get: () => null, unmapped: UNMAPPED.asking },
    { id: 'arv', label: 'ARV', kind: 'money', get: (r) => r.comp?.arv ?? null, html: (r) => fmt.money(r.comp?.arv ?? null), source: 'ARV on the source record (listings that state one)' },
    { id: 'repairs', label: 'Estimated repairs', kind: 'money', width: 150, get: (r) => repairs(r)?.low ?? null, html: (r) => { const g = repairs(r); return g ? `${fmt.money(g.low)}–${fmt.money(g.high)}` : fmt.dash; }, source: 'Saved repair estimate on the property record (low–high)' },
    { id: 'ceiling', label: 'Offer ceiling', kind: 'money', width: 150, get: (r) => ceil(r)?.high ?? null, html: (r) => { const x = ceil(r); if (!x || x.high == null) return rowTier(r) || !r.zip ? fmt.dash : '<span class="gv-dash" title="Set the rehab level to see the ceiling">—</span>'; return `${x.high <= 0 ? '<span class="gv-dash" title="The zone’s band has no spread at this rehab level">No offer</span>' : fmt.money(x.high)} ${tag(x.status === 'approved' ? 'Approved' : 'Draft', x.status === 'approved' ? 'ok' : 'warn')}`; }, source: 'Top of the zone’s offer range for the rehab tier (approved range, else the Draft formula band). Zone guidance, not a property-specific offer.' },
    { id: 'latestOffer', label: 'Latest logged offer', kind: 'money', width: 180, get: (r) => r.offers[0]?.amount ?? null, html: (r) => offerCell(r.offers), source: 'Newest Offer Log entry for this property or address (amount and status)' },
    // additional fields
    { id: 'recordType', label: 'Record', width: 160, get: recordType, source: 'Where the row comes from: a map record, a saved property, or the Offer Log' },
    { id: 'listedPrice', label: 'Listed price', kind: 'money', width: 120, get: (r) => (r.comp && !r.comp.dealId ? r.comp.price ?? null : null), html: (r) => fmt.money(r.comp && !r.comp.dealId ? r.comp.price ?? null : null), source: 'Posted price on the Atlas or USA Property Hunters listing (not the seller’s asking price)' },
    { id: 'dealName', label: 'Deal name', get: () => null, unmapped: UNMAPPED.dealName },
    { id: 'owner', label: 'Property owner / seller', width: 170, get: (r) => r.prop?.crm?.contactName ?? null, noExport: true, source: 'Seller contact on the saved property record (from the CRM). Not included in CSV exports.' },
    { id: 'contractStatus', label: 'Contract status', get: () => null, unmapped: UNMAPPED.contractStatus },
    { id: 'pictures', label: 'Pictures', kind: 'number', width: 100, get: pics, html: (r) => { const g = r.comp?.photos?.gallery?.[0]; const st = r.prop ? c.photos(`property:${r.prop.id}`)[0] : null; const src = st ? `/api/photos/${encodeURIComponent(st.id)}` : g ?? null; return `${src ? `<span class="gv-thumb" style="background-image:url('${esc(src)}')"></span>` : ''}${pics(r)}`; }, source: 'Photos on the listing plus photos uploaded to the saved property' },
    { id: 'beds', label: 'Bedrooms', kind: 'number', width: 90, get: (r) => detail(r, 'beds'), html: (r) => fmt.num(detail(r, 'beds')), source: 'Saved property details, else the source record' },
    { id: 'baths', label: 'Bathrooms', kind: 'number', width: 95, get: (r) => detail(r, 'baths'), html: (r) => fmt.num(detail(r, 'baths')), source: 'Saved property details, else the source record' },
    { id: 'sqft', label: 'Square feet', kind: 'number', width: 100, get: (r) => detail(r, 'sqft'), html: (r) => fmt.num(detail(r, 'sqft')), source: 'Saved property details, else the source record' },
    { id: 'propertyType', label: 'Property type', width: 130, get: (r) => (r.prop?.details?.propertyType as string | undefined) || r.comp?.propertyType || r.offers[0]?.propertyType || null, source: 'Saved property details, else the source record' },
    { id: 'yearBuilt', label: 'Year built', kind: 'number', width: 95, get: (r) => detail(r, 'yearBuilt'), html: (r) => { const v = detail(r, 'yearBuilt'); return v == null ? fmt.dash : String(v); }, source: 'Saved property details, else the source record' },
    { id: 'occupancy', label: 'Occupancy', width: 110, get: occ, source: 'Saved property details, else the listing' },
    { id: 'rent', label: 'Rent amount', kind: 'money', width: 110, get: rent, html: (r) => fmt.money(rent(r)), source: 'Rent on the listing (in place, else projected)' },
    { id: 'expectedProfit', label: 'Expected profit', kind: 'money', get: () => null, unmapped: UNMAPPED.profitOffer },
    { id: 'assignmentFee', label: 'Actual assignment fee', kind: 'money', width: 150, restricted: restricted(fin), get: (r) => deal(r)?.assignmentFee ?? null, html: (r) => fmt.money(deal(r)?.assignmentFee ?? null), source: 'Total assignment fee on the RG closing (RG closing rows only)' },
    { id: 'publishing', label: 'Website publishing', width: 170, get: (r) => { const d = deal(r); const k = d ? c.card(d.txId) : null; return k ? c.cardLabel(k.status) : null; }, html: (r) => { const d = deal(r); const k = d ? c.card(d.txId) : null; return k ? tag(c.cardLabel(k.status), k.status === 'published' ? 'ok' : '') : fmt.dash; }, source: 'Seller Deal Map card status (RG closing rows only)' },
    { id: 'created', label: 'Created', kind: 'date', get: (r) => r.prop?.createdAt ?? r.offers[r.offers.length - 1]?.createdAt ?? r.comp?.observedDate ?? null, html: (r) => fmt.date(r.prop?.createdAt ?? r.offers[r.offers.length - 1]?.createdAt ?? r.comp?.observedDate ?? null), source: 'Saved property created, else first offer logged, else the listing’s observed date' },
    { id: 'updated', label: 'Updated', kind: 'date', get: (r) => r.prop?.updatedAt ?? r.offers[0]?.updatedAt ?? null, html: (r) => fmt.date(r.prop?.updatedAt ?? r.offers[0]?.updatedAt ?? null), source: 'Last change to the saved property or its newest offer' },
    { id: 'recordId', label: 'Record ID', width: 200, get: (r) => r.prop?.id ?? r.comp?.id ?? r.offers[0]?.id ?? r.id, source: 'Stable RG Maps ID (saved property, source record or offer)' },
  ];
}
export const keyOf = (address: string, city: string | null | undefined) => addressKey(address, city);
/** Values the Offer Map filters compare (the same values the columns show). */
export const offerRowValues = {
  tier: rowTier, repairs, detail,
  propertyType: (r: OfferRow) => (r.prop?.details?.propertyType as string | undefined) || r.comp?.propertyType || r.offers[0]?.propertyType || null,
  listedPrice: (r: OfferRow) => (r.comp && !r.comp.dealId ? r.comp.price ?? null : null),
  latestAt: (r: OfferRow) => (r.offers[0] ? offerTime(r.offers[0]) : null),
};
