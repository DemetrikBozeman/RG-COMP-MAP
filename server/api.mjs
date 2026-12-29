// Staff API for RG Maps work records. Every route here requires a signed-in user except
// /api/hooks/* (shared secret), /api/public/proof-feed and /api/public/proof-photos/* (Seller Proof Map cards: published,
// approved fields only) and /api/public/proof/* (earlier whole-map format).
// Writes must be JSON with the X-RG-Request header (blocks cross-site form posts).
import { attention } from './exports.mjs';
import crypto from 'node:crypto';
import { emailStatus, sendEmail, emailDeliveryStatus, crmStatus, searchContacts, sheetStatus, syncSheetRow, estimatorStatus, runEstimator, crmSyncProperty, buyersStatus, loadBuyers, searchPartners, createPartner, crmDealsStatus, searchCrmDeals, getCrmDeal, crmSyncDeal, jvTag } from './integrations.mjs';
import { cleanPlacement, cleanTemplate, normalizePageUrl, placementStats, KINDS as PLACEMENT_KINDS } from './placements.mjs';
import { closingProblems, daysToClose, validDate, lessonText, DEFAULT_OPTIONS, OTHER, CLASSIFICATIONS, kpiExclusion } from './closings.mjs';
import { renderBuyerReport, buyerText, buyerDocument, assertBuyerSafe, missingSoldPrice, BUYER_TITLE } from './buyer-report.mjs';
import { isPropertyPhoto } from './photo-rules.mjs';
import { cleanProof, renderProof, TEMPLATE_VERSION, TIME_ZONES, COSTS, PRELIM_NOTICE, AGREEMENT_NOTICE } from './offer-proofs.mjs';
import { redactDeal, permittedView } from './fields.mjs';
import { eligibleDeals, cleanDraft, project, buildFeed, publicPhotoIds, cardStatus, cardIdFor, suggestLabel, PUBLIC_FIELDS } from './proof-cards.mjs';

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
const now = () => new Date().toISOString();
const err = (status, message) => Object.assign(new Error(message), { status });
const str = (v, max = 2000) => (v == null ? null : String(v).slice(0, max));
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

export const OFFER_STATUSES = ['draft', 'recorded', 'sent', 'countered', 'accepted', 'declined', 'withdrawn', 'closed'];
// A status that proves the seller received the offer. Declined or withdrawn alone does not: an offer recorded and then
// withdrawn was never communicated. sentAt, once stamped, is never cleared, so Offers Made counts each sent offer once.
const COMMUNICATED = ['sent', 'countered', 'accepted', 'closed'];
const CHANNELS = ['email', 'verbal', 'text', 'mail', 'in-person'];
const TIERS = ['light', 'medium', 'heavy'];
const REPAIR_TIERS = ['updating', 'light', 'medium', 'heavy', 'unknown'];
const REPAIR_UNITS = ['sqft', 'room', 'each', 'roofsq', 'allowance'];
/** Sanitize a repair assessment from the estimate form. Prices are kept as saved (a reopened assessment shows the original
 * pricing); null price means "Price needed". Shape-checked and size-capped; nothing here is trusted for money decisions. */
function cleanRepairs(r, final) {
  if (!r || typeof r !== 'object') return null;
  const fin = (x, max = 1e7) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < max ? x : null);
  const rng = (x) => (Array.isArray(x) && x.length === 2 && fin(x[0]) != null && fin(x[1]) != null ? [x[0], x[1]] : null);
  const spanOf = (x) => (x && typeof x === 'object' && fin(x.low) != null && fin(x.high) != null ? { low: Math.round(x.low), high: Math.round(x.high) } : null);
  const items = Array.isArray(r.items) ? r.items.slice(0, 40).map((it) => ({
    id: str(it?.id, 40), scope: str(it?.scope, 40), ...(['whole', 'partial'].includes(it?.area) ? { area: it.area } : {}),
    qty: fin(it?.qty, 1e6), status: it?.status === 'inspect' ? 'inspect' : 'known', price: rng(it?.price),
    ...(REPAIR_UNITS.includes(it?.unit) ? { unit: it.unit } : {}), ...(it?.ref ? { ref: str(it.ref, 80) } : {}),
  })).filter((x) => x.id && x.scope) : [];
  const rule = r.rule && typeof r.rule === 'object' && rng(r.rule.perSqft) && rng(r.rule.min) ? { perSqft: rng(r.rule.perSqft), min: rng(r.rule.min), scale: !!r.rule.scale, covers: Array.isArray(r.rule.covers) ? r.rule.covers.slice(0, 40).map((x) => str(x, 60)).filter(Boolean) : [] } : null;
  const tierOk = (t) => REPAIR_TIERS.includes(t);
  // Rehab level decision when the known work points to a different level: change to it, or keep the selected level
  // with a reason. Who and when are stamped by the route, never taken from the request.
  const d = r.decision;
  const decision = d && typeof d === 'object' && tierOk(d.selected) && tierOk(d.recommended) && ['changed', 'kept'].includes(d.choice)
    ? { selected: d.selected, recommended: d.recommended, choice: d.choice, reason: str(d.reason, 1000)?.trim() || null, evidence: Array.isArray(d.evidence) ? d.evidence.slice(0, 12).map((x) => str(x, 300)).filter(Boolean) : [], sig: str(d.sig, 300) || '' } : null;
  if (decision?.choice === 'kept' && !decision.reason) throw err(400, `Explain why the rehab level stays ${decision.selected} when the known work points to ${decision.recommended}.`);
  const dm = r.dismissed;
  const dismissed = dm && typeof dm === 'object' && tierOk(dm.recommended) && str(dm.sig, 300) ? { recommended: dm.recommended, sig: str(dm.sig, 300) } : null;
  const bn = r.buyerNote;
  const buyerNote = bn && typeof bn === 'object' && (str(bn.text, 1200) ?? '').trim() ? { text: str(bn.text, 1200).trim(), reviewed: !!bn.reviewed } : null;
  return {
    book: str(r.book, 60) || 'unknown', bookStatus: r.bookStatus === 'approved' ? 'approved' : 'test',
    tier: tierOk(r.tier) ? r.tier : 'unknown', suggested: tierOk(r.suggested) ? r.suggested : null,
    kept: r.kept && tierOk(r.kept.tier) && tierOk(r.kept.suggested) ? { tier: r.kept.tier, suggested: r.kept.suggested } : null,
    sqft: fin(r.sqft, 30001), sqftEstimated: !!r.sqftEstimated, baths: fin(r.baths, 41), items,
    notes: str(r.notes, 2000) ?? '', overall: str(r.overall, 40) || 'Not assessed',
    range: spanOf(r.range), itemized: spanOf(r.itemized) ?? { low: 0, high: 0 }, basis: ['allowance', 'itemized', 'allowance+items'].includes(r.basis) ? r.basis : null,
    rule, opportunityId: str(r.opportunityId, 80) || null, savedAt: final ? now() : str(r.savedAt, 40) || null,
    decision, dismissed, buyerNote,
  };
}
/** Facts a verification vouches for; changing one sends the closing back for re-verification. */
const VERIFY_FIELDS = ['status', 'contractPrice', 'dispoPrice', 'assignmentFee', 'closeDate', 'address', 'lon', 'lat'];
const OVERRIDE_FIELDS = ['beds', 'baths', 'sqft', 'propertyType', 'yearBuilt', 'condition', 'conditionNotes', 'rehab', 'zip', 'notes'];

async function readJson(req, limit) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw err(413, 'Request too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw err(400, 'Body must be JSON'); }
}
function withHistory(rec, by, action, data = {}, note = null, where = null) {
  return { ...rec, history: [...(rec.history ?? []), { at: now(), by, action, ...(Object.keys(data).length ? { data } : {}), ...(note ? { note } : {}), ...(where ? { where } : {}) }] };
}
/** Lead source is required on new staff submissions; this is the explicit answer for unknown/legacy records. */
export const LEAD_UNKNOWN = 'Unknown — needs review';
/** Columns a list can show and export. Seller contact details and private photo or listing links are never exported. */
export const LIST_COLUMNS = [
  ['address', 'Address'], ['zip', 'ZIP'], ['record_type', 'Record type'], ['property_type', 'Property type'], ['beds', 'Beds'], ['baths', 'Baths'], ['sqft', 'Sq ft'], ['year_built', 'Year built'],
  ['occupancy', 'Occupancy'], ['condition', 'Overall condition'], ['rehab_level', 'Rehab level'], ['comps_selected', 'Comps selected'], ['assessment', 'Assessment'], ['latest_estimate', 'Latest generated estimate'],
  ['offer_status', 'Latest offer status'], ['offer_amount', 'Latest offer amount'], ['draft_offer', 'Draft offer'], ['assigned_to', 'Assigned to'], ['next_step', 'Next step'], ['due', 'Due'], ['notes', 'List notes'],
  ['other_lists', 'Also on lists'], ['added_by', 'Added by'], ['added_at', 'Added'],
];
const NOT_EXPORTABLE = ['Seller contact details', 'Private Drive photo links', 'Listing links'];
const COL_IDS = LIST_COLUMNS.map((c) => c[0]);
const BASE_COLS = ['address', 'zip', 'record_type', 'property_type', 'beds', 'baths', 'sqft', 'assigned_to', 'next_step', 'due', 'notes'];
export const NEXT_STEPS = ['Needs Comps', 'Ready for Review', 'Needs Walkthrough', 'Call Seller', 'Offer Follow-up', 'Research'];
const LIST_TEMPLATES = [
  { id: 'needs-comps', name: 'Needs Comps', kind: 'team', builtIn: true, hint: 'Properties waiting for comps', columns: ['address', 'zip', 'property_type', 'beds', 'baths', 'sqft', 'rehab_level', 'comps_selected', 'assigned_to', 'next_step', 'due'], defaults: { nextStep: 'Needs Comps' } },
  { id: 'offer-follow-up', name: 'Offer Follow-up', kind: 'team', builtIn: true, hint: 'Offers made that need a follow-up', columns: ['address', 'zip', 'offer_status', 'offer_amount', 'latest_estimate', 'assigned_to', 'next_step', 'due', 'notes'], defaults: { nextStep: 'Offer Follow-up' } },
  { id: 'neighborhood-research', name: 'Neighborhood Research', kind: 'personal', builtIn: true, hint: 'Properties to study in an area', columns: ['address', 'zip', 'record_type', 'property_type', 'beds', 'sqft', 'condition', 'notes'], defaults: { nextStep: 'Research' } },
  { id: 'follow-up', name: 'Follow up', kind: 'personal', builtIn: true, columns: BASE_COLS, defaults: {} }, { id: 'hot-leads', name: 'Hot leads', kind: 'team', builtIn: true, columns: BASE_COLS, defaults: {} },
  { id: 'offers-out', name: 'Offers out', kind: 'team', builtIn: true, columns: ['address', 'zip', 'offer_status', 'offer_amount', 'assigned_to', 'next_step', 'due'], defaults: { nextStep: 'Offer Follow-up' } }, { id: 'comp-research', name: 'Comp research', kind: 'personal', builtIn: true, columns: BASE_COLS, defaults: {} },
];
const cleanCols = (v) => (Array.isArray(v) ? [...new Set(v.map(String).filter((c) => COL_IDS.includes(c)))] : null);
const cleanDefaults = (d) => ({ nextStep: str(d?.nextStep, 300) || null, assignee: str(d?.assignee, 120) || null, dueDays: Number.isInteger(Number(d?.dueDays)) && Number(d?.dueDays) > 0 && Number(d?.dueDays) <= 365 ? Number(d.dueDays) : null });
const csvCell = (v) => { const t = v == null ? '' : String(v); return /[",\n\r]/.test(t) || /^[=+\-@]/.test(t) ? `"${(/^[=+\-@]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"` : t; };
const SOURCE_KINDS = ['deal', 'comp', 'search', 'saved'];
const cleanSources = (v) => (Array.isArray(v) ? v.slice(0, 12).map((x) => ({ kind: SOURCE_KINDS.includes(x?.kind) ? x.kind : 'search', id: str(x?.id, 160), label: str(x?.label, 120) })).filter((x) => x.id || x.kind === 'search') : []);
const mergeSources = (a = [], b = []) => { const out = [...a]; for (const x of b) if (!out.some((y) => y.kind === x.kind && y.id === x.id)) out.push(x); return out; };
const addrKey = (a) => String(a ?? '').toLowerCase().split(',')[0].replace(/[.#]/g, ' ').replace(/\b(street)\b/g, 'st').replace(/\b(avenue)\b/g, 'ave').replace(/\b(drive)\b/g, 'dr').replace(/\b(road)\b/g, 'rd').replace(/\b(boulevard)\b/g, 'blvd').replace(/\b(circle)\b/g, 'cir').replace(/\b(lane)\b/g, 'ln').replace(/\b(court)\b/g, 'ct').replace(/\s+/g, ' ').trim();
const summary = (r, sends, events = []) => {
  const mine = sends.filter((s) => s.reportId === r.id).sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
  const ev = events.filter((e) => e.reportId === r.id);
  // Comp Report History tabs. Every entry is one exact saved version; a version can be in several tabs.
  const dls = ev.filter((e) => e.kind === 'download').sort((a, b) => b.at.localeCompare(a.at));
  const tabs = ['saved', ...(dls.length ? ['downloaded'] : []), ...(mine.length ? ['emailed'] : [])];
  return {
    tabs, downloads: { count: dls.length, last: dls[0] ? { at: dls[0].at, by: dls[0].by } : null },
    emails: mine.slice(0, 10).map((s) => ({ id: s.id, to: s.to, status: s.status, at: s.attemptedAt, by: s.by })),
    activity: { prints: ev.filter((e) => e.kind === 'print').length, downloads: ev.filter((e) => e.kind === 'download').length, internalExports: ev.filter((e) => e.mode === 'internal' && e.kind !== 'save').length },
    id: r.id, family: r.family, version: r.version, parentId: r.parentId ?? null, createdAt: r.createdAt, createdBy: r.createdBy,
    title: r.title, address: r.subject?.label ?? null, zip: r.subject?.zip ?? null, compCount: r.snapshot?.rows?.length ?? 0, gaps: r.gaps?.length ?? 0,
    email: mine[0] ? { status: mine[0].status, to: mine[0].to, at: mine[0].attemptedAt, count: mine.length } : null,
  };
};

// ---- listing photos for the Buyer Comp Report: fetched once by the server and embedded, never linked.
// Only the listing-photo host the comp data uses is fetched (the snapshot can come from the browser).
const GALLERY_HOST = /^https:\/\/static\.wixstatic\.com\/media\/[A-Za-z0-9_~.-]+$/;
const galleryCache = new Map(); // url -> { data: dataURL | null, at }
const galleryUrls = (c) => (Array.isArray(c?.photos?.gallery) ? c.photos.gallery : []).filter((u) => typeof u === 'string' && GALLERY_HOST.test(u) && isPropertyPhoto(u)).slice(0, 3);
async function fetchGalleryPhoto(u) {
  const hit = galleryCache.get(u);
  if (hit && (hit.data || Date.now() - hit.at < 10 * 60e3)) return hit.data; // failures are retried after 10 minutes
  let data = null;
  try {
    const r = await fetch(`${u}/v1/fit/w_640,h_480,q_75/photo.jpg`, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    const type = (r.headers.get('content-type') ?? '').split(';')[0].trim();
    if (r.ok && ['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length && buf.length <= 1.5 * 1024 * 1024) data = `data:${type};base64,${buf.toString('base64')}`;
    }
  } catch { /* unavailable: the comp simply has no photo in the buyer copy */ }
  if (galleryCache.size > 400) galleryCache.delete(galleryCache.keys().next().value);
  galleryCache.set(u, { data, at: Date.now() });
  return data;
}
/** Fetch the listing photos of the snapshot's third-party comps before the buyer copy is built. */
async function prepPhotos(snapshot) {
  const urls = [...new Set((snapshot?.rows ?? []).filter((r) => !r?.comp?.dealId).flatMap((r) => galleryUrls(r.comp)))].slice(0, 45);
  await Promise.all(urls.map(fetchGalleryPhoto));
}

export function createApi({ store, isApprover, roles = (e) => ({ approver: isApprover(e), dealEditor: isApprover(e), proofPublisher: isApprover(e), financials: isApprover(e) }), liveDeals = () => [], hookSecret, funnelUrl, offerTemplatesApproved = false, backup = null, exportsJob = null }) {
  const send = (res, status, body) => { res.writeHead(status, { ...JSON_HEADERS, 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' }); res.end(JSON.stringify(body)); };
  const needApprover = (user) => { if (!isApprover(user.email)) throw err(403, 'Only an approver can do this. Approvers are listed in RG_MAPS_APPROVERS on the server.'); };
  const needDealEditor = (user) => { if (!roles(user.email).dealEditor) throw err(403, 'Only an admin or a dispositions manager can change deal information or confirm a closing.'); };
  /** Embeddable photos for a buyer copy, as data URLs so the file stands alone and never links anywhere.
   *  RG closing: photos uploaded to that deal in RG Maps, cover first. Third-party comp: its public listing
   *  photos, fetched by the server beforehand (prepPhotos) from the one listing-photo host the data uses. */
  const photosFor = (c) => {
    if (!c?.dealId) return galleryUrls(c).map((u) => galleryCache.get(u)?.data).filter(Boolean);
    const tx = store.list('deals').find((t) => (c.txId && t.id === c.txId) || `TX:${t.id}` === c.dealId || (t.dealId && t.dealId === c.dealId));
    if (!tx) return [];
    return store.list('photos').filter((p) => (p.for === `deal:${tx.id}` || (p.alsoFor ?? []).includes(`deal:${tx.id}`)) && ['image/jpeg', 'image/png', 'image/webp'].includes(p.type))
      .sort((a, b) => (b.id === tx.coverPhotoId) - (a.id === tx.coverPhotoId) || String(a.at).localeCompare(String(b.at))).slice(0, 3)
      .map((p) => { const buf = store.readFile(p.id); return buf && buf.length <= 3 * 1024 * 1024 ? `data:${p.type};base64,${buf.toString('base64')}` : null; }).filter(Boolean);
  };
  /** The Buyer Comp Report, always rebuilt from the saved snapshot with today's public-field rules (older saved reports included). */
  /** The property's reviewed buyer-facing condition note, set by the server (a client cannot add an unreviewed one). */
  const withBuyerNote = (snapshot) => {
    if (!snapshot?.subject) return snapshot;
    const pid = snapshot.subject.propertyId; const bn = pid ? store.get('properties', String(pid))?.assessment?.repairs?.buyerNote : null;
    return { ...snapshot, subject: { ...snapshot.subject, buyerNote: bn?.reviewed && bn.text ? { text: bn.text, reviewed: true, reviewedBy: bn.reviewedBy ?? null, reviewedAt: bn.reviewedAt ?? null } : null } };
  };
  const buyerOf = async (snapshot, mapImage) => { await prepPhotos(snapshot); const o = { mapImage, photosFor }; return { html: assertBuyerSafe(renderBuyerReport(snapshot, o)), text: buyerText(snapshot, o) }; };
  const buyerOfReport = async (r) => (r.snapshot ? buyerOf(r.snapshot, r.mapImage) : { html: '<p>This saved report has no snapshot, so no Buyer Comp Report can be built.</p>', text: '' });
  const listVisible = (l, by) => !!l && (l.kind === 'team' || l.owner === by);
  /** The shared property for an address, created once; a new source record (deal, listing) is linked to it. */
  const propertyFor = (pIn, by) => {
    if (!str(pIn?.address) || num(pIn.lon) == null || num(pIn.lat) == null) throw err(400, 'Give propertyId, or a property with address, lon and lat');
    const srcs = cleanSources(pIn.sources);
    const found = store.list('properties').find((x) => addrKey(x.address) === addrKey(pIn.address) && Math.abs(x.lon - num(pIn.lon)) < 0.002 && Math.abs(x.lat - num(pIn.lat)) < 0.002);
    if (found) {
      const merged = mergeSources(found.sources, srcs);
      // Facts from the source record fill only what the shared record does not know yet.
      const add = Object.fromEntries(Object.entries(pIn.details && typeof pIn.details === 'object' ? pIn.details : {}).filter(([k2, v]) => v != null && v !== '' && (found.details?.[k2] == null || found.details[k2] === '')));
      if (merged.length === (found.sources ?? []).length && !Object.keys(add).length) return found;
      return store.put('properties', withHistory({ ...found, sources: merged, details: { ...(found.details ?? {}), ...add }, updatedAt: now() }, by, 'link-source', { sources: srcs.map((x) => `${x.kind}:${x.id}`), ...(Object.keys(add).length ? { filled: Object.keys(add) } : {}) }), by);
    }
    return store.insert('properties', withHistory({ id: store.newId('PROP'), address: str(pIn.address, 200), zip: str(pIn.zip, 10), lon: num(pIn.lon), lat: num(pIn.lat), details: pIn.details && typeof pIn.details === 'object' ? pIn.details : {}, sources: srcs, createdAt: now(), createdBy: by, updatedAt: now() }, by, 'create'), by);
  };
  const dueIn = (days) => (days ? new Date(Date.now() + days * 864e5).toISOString().slice(0, 10) : null);
  /** Add one property to a list; an existing (not removed) membership is returned, never duplicated. */
  const addEntry = (l, prop, b, by) => {
    const dup = store.list('listentries').find((e) => e.listId === l.id && e.propertyId === prop.id && !e.removed);
    if (dup) return { entry: dup, property: prop, existed: true };
    const d = l.defaults ?? {};
    const entry = store.insert('listentries', withHistory({ id: store.newId('ENT'), listId: l.id, propertyId: prop.id, notes: str(b.notes, 4000) ?? '', assignee: str(b.assignee, 120) ?? d.assignee ?? null, nextStep: str(b.nextStep, 300) ?? d.nextStep ?? null, due: /^\d{4}-\d{2}-\d{2}$/.test(b.due ?? '') ? b.due : dueIn(d.dueDays), removed: false, addedBy: by, addedAt: now() }, by, 'add', b.where ? { where: str(b.where, 60) } : {}), by);
    return { entry, property: prop, existed: false };
  };
  const templatesFor = (by) => [...LIST_TEMPLATES, ...store.list('listtemplates').filter((t) => t.kind === 'team' || t.owner === by)];
  /** One CSV row per list entry, only with exportable columns. */
  const exportRow = (e, by) => {
    const p = store.get('properties', e.propertyId) ?? { details: {} }; const d = p.details ?? {};
    const offers = store.list('offers').filter((o) => o.propertyId === p.id || (p.address && addrKey(o.address) === addrKey(p.address))).sort((x, y) => String(x.updatedAt).localeCompare(String(y.updatedAt)));
    const made = offers.filter((o) => o.status !== 'draft'); const last = made[made.length - 1];
    const est = store.list('estimates').filter((x) => x.propertyId === p.id && x.result).sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt))).pop();
    const kinds = { deal: 'RG deal', comp: 'Outside listing', search: 'Searched address', saved: 'Saved property' };
    return {
      address: p.address, zip: p.zip, record_type: [...new Set((p.sources ?? []).map((x) => kinds[x.kind] ?? x.kind))].join(' + ') || 'Saved property', property_type: d.propertyType, beds: d.beds, baths: d.baths, sqft: d.sqft, year_built: d.yearBuilt,
      occupancy: d.occupancy, condition: p.condition?.overall ?? '', rehab_level: p.condition?.rehab ?? p.work?.tier ?? '', comps_selected: p.work?.picks?.length ?? 0, assessment: p.assessment?.status ?? '',
      latest_estimate: est ? `${est.result.low ?? ''}-${est.result.high ?? ''}` : '', offer_status: last?.status ?? '', offer_amount: last?.amount ?? '', draft_offer: offers.some((o) => o.status === 'draft') ? 'yes' : '',
      assigned_to: e.assignee, next_step: e.nextStep, due: e.due, notes: e.notes, added_by: e.addedBy, added_at: String(e.addedAt ?? '').slice(0, 10),
      other_lists: store.list('listentries').filter((x) => x.propertyId === e.propertyId && x.listId !== e.listId && !x.removed).map((x) => store.get('lists', x.listId)).filter((l) => listVisible(l, by)).map((l) => l.name).join('; '),
    };
  };
  /** Cash-buyer matches for a property (read only: viewing never contacts a buyer). */
  const buyerMatches = (p, ctx) => {
    const d = p.details ?? {}; const rehab = p.condition?.rehab && p.condition.rehab !== 'unknown' ? p.condition.rehab : p.work?.tier ?? null;
    const est = store.list('estimates').filter((x) => x.propertyId === p.id && x.result).sort((x, y) => String(x.createdAt).localeCompare(String(y.createdAt))).pop();
    const price = est ? (est.result.high ?? est.result.low) : null; const key = addrKey(p.address);
    const out = [];
    for (const b of loadBuyers()) {
      const c = b.criteria ?? {}; const matched = [], unknown = [], missed = [];
      const areas = [...(c.zips ?? []), ...(c.areas ?? [])];
      if (areas.length) { const hit = (c.zips ?? []).includes(p.zip) || (c.areas ?? []).some((a) => [ctx.zoneName, ctx.neighborhood].filter(Boolean).some((n) => n.toLowerCase() === String(a).toLowerCase())); (hit ? matched : missed).push(hit ? `Target area: ${[p.zip, ctx.zoneName, ctx.neighborhood].filter(Boolean).find((x) => (c.zips ?? []).includes(x) || (c.areas ?? []).map((a) => String(a).toLowerCase()).includes(String(x).toLowerCase()))}` : 'Outside the target areas'); }
      else unknown.push('Buyer has no target areas on file');
      if (c.propertyTypes?.length) { if (!d.propertyType) unknown.push('Property type unknown'); else (c.propertyTypes.includes(d.propertyType) ? matched : missed).push(c.propertyTypes.includes(d.propertyType) ? `Property type: ${d.propertyType}` : `Buys ${c.propertyTypes.join(', ')}, not ${d.propertyType}`); }
      else unknown.push('Buyer has no property-type preference on file');
      if (c.budgetMin != null || c.budgetMax != null) { if (price == null) unknown.push('No generated estimate to compare with the budget'); else { const ok = (c.budgetMin == null || price >= c.budgetMin) && (c.budgetMax == null || price <= c.budgetMax); (ok ? matched : missed).push(ok ? `Budget fits the estimate ($${price.toLocaleString('en-US')})` : 'Estimate is outside the budget'); } }
      else unknown.push('Buyer has no budget on file');
      if (c.rehab?.length) { if (!rehab) unknown.push('Rehab level not assessed'); else (c.rehab.includes(rehab) ? matched : missed).push(c.rehab.includes(rehab) ? `Rehab preference: ${rehab}` : `Prefers ${c.rehab.join(', ')} rehab`); }
      else unknown.push('Buyer has no rehab preference on file');
      const interest = (b.interest ?? []).find((i) => addrKey(i.address) === key && i.status === 'confirmed');
      if (!interest && (missed.length || !matched.length)) continue;
      out.push({ id: b.id, name: b.name, url: b.url ?? null, label: interest ? 'Confirmed interest' : 'Potential match', interest: interest ? { at: interest.at ?? null, note: interest.note ?? null } : null, matched, unknown, missed: interest ? missed : [] });
    }
    return out.sort((x, y) => (y.label === 'Confirmed interest') - (x.label === 'Confirmed interest') || y.matched.length - x.matched.length);
  };
  const photoTarget = (key) => {
    const m = /^(deal|property|intake):(.+)$/.exec(String(key ?? '')); if (!m) throw err(400, 'for must be deal:<id>, property:<id> or intake:<id>');
    if (m[1] === 'intake') { if (!/^[A-Za-z0-9-]{8,40}$/.test(m[2])) throw err(400, 'Bad intake id'); return { col: 'intake', rec: { id: m[2] } }; }
    const col = m[1] === 'deal' ? 'deals' : 'properties'; const rec = store.get(col, m[2]); if (!rec) throw err(404, 'Record not found');
    return { col, rec };
  };
  const canPhoto = (t, user) => {
    if (t.col === 'properties' || t.col === 'intake') return; // shared property record, or photos staged in the closing form: any signed-in staff
    const d = t.rec;
    if (!(d.source === 'manual' || d.crmOpportunityId || d.crmPropertyId)) throw err(400, 'Photos can be uploaded to manually added or CRM-linked deals.');
    if (!roles(user.email).dealEditor && d.createdBy !== user.email) throw err(403, 'Only the person who added this deal, an admin or a dispositions manager can change its photos.');
  };
  const reportEvent = (reportId, kind, mode, by, extra = {}) => { const ev = { id: store.newId('EVT'), reportId, kind, mode, by, at: now(), ...extra }; store.insert('reportevents', ev, by); return ev; };

  async function syncRow(col, rec) {
    const row = col === 'offers'
      ? { ID: rec.id, Kind: 'Offer sent', Source: rec.source, Status: rec.status, Amount: rec.amount, Address: rec.address, ZIP: rec.zip, 'Lead / CRM ref': rec.leadRef ?? '', Created: rec.createdAt, Updated: rec.updatedAt, By: rec.createdBy }
      : { ID: rec.id, Kind: 'Estimate', Source: rec.source, Status: rec.status, Low: rec.result?.low ?? '', High: rec.result?.high ?? '', Address: rec.subject?.address ?? '', ZIP: rec.subject?.zip ?? '', 'Funnel / page': [rec.funnel, rec.page].filter(Boolean).join(' / '), 'Lead / CRM ref': rec.leadRef ?? '', Created: rec.createdAt, Updated: rec.updatedAt ?? rec.createdAt, By: rec.createdBy };
    const r = await syncSheetRow(store.dir, row);
    return store.put(col, { ...rec, sync: { ...r, at: now() } }, 'sheet-sync', 'sync');
  }

  // ---------------------------------------------------------------- shared upserts (UI + webhooks)
  function upsertOffer(input, by, source) {
    const id = str(input.offerId ?? input.id, 120) || store.newId('OFR');
    if (!store.validId(id)) throw err(400, 'offerId may use letters, digits, . _ : -');
    const prev = store.get('offers', id);
    // An update that names no status keeps the current one (adding a link or a channel never resets it to recorded).
    const status = String(input.status ?? prev?.status ?? 'recorded').toLowerCase();
    if (!OFFER_STATUSES.includes(status)) throw err(400, `status must be one of ${OFFER_STATUSES.join(', ')}`);
    const amount = num(input.amount);
    const channel = input.channel == null || input.channel === '' ? null : CHANNELS.includes(String(input.channel)) ? String(input.channel) : (() => { throw err(400, `channel must be one of ${CHANNELS.join(', ')}`); })();
    if (prev) {
      // Links (deal, property, lead) can be added without a status change; the original amount is never overwritten.
      const links = Object.fromEntries(['dealId', 'propertyId', 'leadRef', 'reportId'].map((f) => [f, str(input[f], 120)]).filter(([f, v]) => v != null && v !== prev[f]));
      if (channel && channel !== prev.channel) links.channel = channel;
      const statusChange = prev.status !== status || (amount != null && prev.amount !== amount);
      // Idempotent: a repeat of the current status, amount and links changes nothing.
      if (!statusChange && !Object.keys(links).length) return { rec: prev, changed: false };
      let rec = { ...prev, ...links, updatedAt: now() };
      if (statusChange) rec = withHistory({ ...rec, status, amount: amount ?? prev.amount, sentAt: prev.sentAt ?? (COMMUNICATED.includes(status) ? now() : null) }, by, 'status', { from: prev.status, to: status, amount: amount ?? prev.amount, previousAmount: prev.amount }, str(input.note, 500));
      if (Object.keys(links).length) rec = withHistory(rec, by, 'link', links, statusChange ? null : str(input.note, 500));
      return { rec: store.put('offers', rec, by, statusChange ? 'status' : 'link'), changed: true };
    }
    const lon = num(input.lon), lat = num(input.lat);
    const rec = withHistory({
      id, source, status, amount, originalAmount: amount, address: str(input.address, 200), city: str(input.city, 80), zip: str(input.zip, 10),
      lon, lat, zone: str(input.zone, 80), propertyType: str(input.propertyType, 40), beds: num(input.beds), baths: num(input.baths), sqft: num(input.sqft), tier: TIERS.includes(input.tier) ? input.tier : null,
      dealId: str(input.dealId, 80), propertyId: str(input.propertyId, 80), reportId: str(input.reportId, 80), estimateId: str(input.estimateId, 80), leadRef: str(input.leadRef, 120),
      emailStatus: str(input.emailStatus, 40), sendId: str(input.sendId, 80), channel: channel ?? (input.sendId ? 'email' : null),
      sentAt: str(input.sentAt, 40) ?? (COMMUNICATED.includes(status) ? now() : null), createdAt: now(), updatedAt: now(), createdBy: by,
    }, by, 'create', { status, amount }, str(input.note, 500));
    return { rec: store.insert('offers', rec, by), changed: true };
  }
  function upsertDeal(input, by, source) {
    const id = str(input.transactionId ?? input.id, 120);
    if (!id || !store.validId(id)) throw err(400, 'transactionId is required (letters, digits, . _ : -)');
    const fields = {
      address: str(input.address, 200), city: str(input.city, 80), zip: str(input.zip, 10), lon: num(input.lon), lat: num(input.lat),
      status: ['closed', 'active', 'fell_through', 'under_contract', 'marketing', 'assigned', 'offer_made'].includes(input.status) ? input.status : undefined,
      originalOffer: num(input.originalOffer), counterOffers: Array.isArray(input.counterOffers) ? input.counterOffers.map(num).filter((x) => x != null) : undefined,
      contractPrice: num(input.contractPrice), dispoPrice: num(input.dispoPrice), assignmentFee: num(input.assignmentFee), closeDate: str(input.closeDate, 20), contractDate: str(input.contractDate, 20),
      tier: TIERS.includes(input.tier) ? input.tier : undefined, condition: str(input.condition, 200), propertyType: str(input.propertyType, 40), beds: num(input.beds), baths: num(input.baths), sqft: num(input.sqft),
      leadSource: str(input.leadSource, 80), transactionSource: str(input.transactionSource, 80), whyItWorked: str(input.whyItWorked, 2000), doDifferently: str(input.doDifferently, 2000),
      dealId: str(input.dealId, 40), propertyId: str(input.propertyId, 80),
      crmPropertyId: str(input.crmPropertyId, 80), crmOpportunityId: str(input.crmOpportunityId, 80),
      classification: Object.keys(CLASSIFICATIONS).includes(input.classification) ? input.classification : undefined,
      jvPartner: input.jvPartner && typeof input.jvPartner === 'object' && str(input.jvPartner.contactId, 80) ? { contactId: str(input.jvPartner.contactId, 80), name: str(input.jvPartner.name, 120), email: str(input.jvPartner.email, 160), phone: str(input.jvPartner.phone, 40), tagged: !!input.jvPartner.tagged, source: str(input.jvPartner.source, 20) } : undefined,
      jvPartnerFee: num(input.jvPartnerFee),
      lessons: input.lessons && typeof input.lessons === 'object' ? Object.fromEntries(['worked', 'differently'].map((k2) => [k2, input.lessons[k2]?.choice ? { choice: str(input.lessons[k2].choice, 120), other: input.lessons[k2].choice === OTHER ? str(input.lessons[k2].other, 1000) : null } : null])) : undefined,
      locationSource: ['geocoder', 'crm', 'sheet', 'pin', 'saved'].includes(input.locationSource) ? input.locationSource : undefined,
    };
    const where = str(input.where, 60);
    // "verified" is never taken from the request: only an approver verifies a closing (POST /api/deals/:id/verify).
    for (const [k, v] of Object.entries(fields)) if (v === undefined || (v === null && k !== 'jvPartner' && k !== 'daysToClose')) delete fields[k];
    if (fields.jvPartner === null && !store.get('deals', id)?.jvPartner) delete fields.jvPartner;
    if (fields.daysToClose === null && store.get('deals', id)?.daysToClose == null) delete fields.daysToClose;
    if (fields.closeDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.closeDate)) throw err(400, 'closeDate must be YYYY-MM-DD');
    if (fields.contractDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.contractDate)) throw err(400, 'contractDate must be YYYY-MM-DD');
    if (fields.classification === 'standard') fields.jvPartner = null; // a standard closing has no JV partner
    const prev = store.get('deals', id);
    // Close date never before contract date (checked on the record as it would be saved; the deal sheet's dates count too).
    const sheetPrev = !prev && input.previous && typeof input.previous === 'object' ? input.previous : {};
    const cDate = fields.contractDate ?? prev?.contractDate ?? sheetPrev.contractDate ?? null, xDate = fields.closeDate ?? prev?.closeDate ?? sheetPrev.closeDate ?? null;
    if (validDate(cDate) && validDate(xDate) && daysToClose(cDate, xDate) == null) throw Object.assign(err(422, 'The closing date cannot be earlier than the contract date.'), { fields: { closeDate: 'The closing date cannot be earlier than the contract date.' } });
    // Days to Close is recalculated from the two calendar dates whenever either changes (the old value stays in the history).
    if ('contractDate' in fields || 'closeDate' in fields) { const dtc = daysToClose(cDate, xDate); if (dtc != null || prev?.daysToClose != null) fields.daysToClose = dtc; }
    if (prev) {
      const changes = Object.fromEntries(Object.entries(fields).filter(([k, v]) => JSON.stringify(prev[k]) !== JSON.stringify(v)));
      if (!Object.keys(changes).length) return { rec: prev, changed: false };
      // Keep what each field was, so a correction never loses the original value.
      const before = input.previous && typeof input.previous === 'object' ? input.previous : {};
      const fromTo = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { from: prev[k] ?? before[k] ?? null, to: v }]));
      let rec = withHistory({ ...prev, ...changes, updatedAt: now() }, by, 'update', fromTo, str(input.note, 500), where);
      if (prev.verified && Object.keys(changes).some((k) => VERIFY_FIELDS.includes(k))) rec = withHistory({ ...rec, verified: false, verifiedBy: null, verifiedAt: null, closingStatus: rec.status === 'closed' ? 'pending' : null }, by, 'unverify', {}, 'Closing facts changed after confirmation; needs confirming again.', where);
      else if (changes.status === 'closed' && !rec.verified) rec = { ...rec, closingStatus: 'pending' };
      return { rec: store.put('deals', rec, by, 'update'), changed: true };
    }
    if (!fields.address && !fields.dealId) throw err(400, 'A new transaction needs an address, or the RG deal ID (dealId) it updates');
    if (fields.address && !fields.dealId && (fields.lon == null || fields.lat == null)) throw err(400, 'A new transaction needs a map location (lon and lat): place it on the map or look up the address');
    // A first correction to a deal-sheet deal records what the deal sheet said (sent by the client) as "from".
    const prevVals = input.previous && typeof input.previous === 'object' ? input.previous : null;
    const created = prevVals ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, k in prevVals ? { from: prevVals[k] ?? null, to: v } : v])) : fields;
    const status = fields.status ?? 'closed';
    // A newly submitted closing is pending until an authorized user confirms it (POST /api/deals/:id/confirm).
    const closingStatus = !fields.dealId && status === 'closed' ? 'pending' : null;
    return { rec: store.insert('deals', withHistory({ id, source, status, ...fields, verified: false, closingStatus, createdAt: now(), updatedAt: now(), createdBy: by }, by, fields.dealId && !fields.address ? 'correct' : 'create', created, str(input.note, 500), where), by), changed: true };
  }
  function insertEstimate(input, by, source) {
    const id = str(input.estimateId ?? input.id, 120) || store.newId('EST');
    if (!store.validId(id)) throw err(400, 'invalid estimateId');
    const prev = store.get('estimates', id);
    if (prev) return { rec: prev, changed: false };
    const rec = {
      id, source, status: input.status === 'needs-review' ? 'needs-review' : 'logged', createdAt: str(input.createdAt, 40) ?? now(), createdBy: by,
      subject: input.subject && typeof input.subject === 'object' ? JSON.parse(JSON.stringify(input.subject).slice(0, 20000)) : null,
      inputs: input.inputs ?? null, missing: Array.isArray(input.missing) ? input.missing.slice(0, 40).map((x) => str(x, 200)) : [], rules: input.rules ?? null,
      result: input.result ?? null, confidence: input.confidence ?? null, reviewReasons: Array.isArray(input.reviewReasons) ? input.reviewReasons.map((x) => str(x, 300)) : [],
      funnel: str(input.funnel, 120), page: str(input.page, 300), leadRef: str(input.leadRef, 120),
    };
    return { rec: store.insert('estimates', rec, by), changed: true };
  }

  // ---------------------------------------------------------------- Seller Proof Map cards (staff UI and CRM hook share this)
  /** The closing form's answer lists (admin-editable), each ending with Other. */
  const closingOptions = () => { const v = store.get('settings', 'closing-options')?.value; return { worked: v?.worked?.length ? v.worked : DEFAULT_OPTIONS.worked, differently: v?.differently?.length ? v.differently : DEFAULT_OPTIONS.differently, other: OTHER, classifications: CLASSIFICATIONS, jvTag: jvTag(), crmDeals: crmDealsStatus() }; };
  const needPublisher = (email) => { if (!roles(email).proofPublisher) throw err(403, 'Only Seller Proof publishers can change the Seller Proof Map. Publishers are listed in RG_MAPS_PROOF_PUBLISHERS (approvers can too).'); };
  const dealFor = (cardOrTx) => { const tx = String(cardOrTx ?? '').replace(/^CARD-/, ''); return eligibleDeals(store, liveDeals()).find((d) => d.txId === tx) ?? null; };
  /** One workflow for every caller: save (draft only), publish (draft → public card), unpublish (remove from feed). */
  function proofCardAction(action, input, actor, via) {
    needPublisher(actor);
    const txId = String(input.cardId ?? input.id ?? '').replace(/^CARD-/, '') || str(input.transactionId ?? input.dealId, 120);
    const deal = dealFor(txId); const id = cardIdFor(txId);
    const prev = store.get('proofcards', id);
    if (!deal && action !== 'unpublish') throw err(404, 'No verified RG closing with that transaction id. Only confirmed closings can appear on the Seller Proof Map.');
    const by = via ? `${actor} (${via})` : actor;
    if (action === 'save') {
      const draft = cleanDraft(input.draft ?? {}, deal);
      const base = prev ?? { id, dealId: deal.txId, createdAt: now(), createdBy: by, published: null, history: [] };
      const rec = withHistory({ ...base, draft, draftUpdatedAt: now(), draftUpdatedBy: by }, by, prev ? 'edit-draft' : 'create-draft', { photos: draft.photoIds.length, review: !!draft.review?.approved, price: draft.price.approved ? draft.price.mode : 'hidden' }, null, via ?? 'seller-proof');
      return store.put('proofcards', rec, by, 'draft');
    }
    if (!prev) throw err(404, 'Save the card as a draft before publishing it.');
    if (action === 'publish') {
      const at = now(); const { card, problems } = project(prev, deal, at);
      if (!card) throw err(400, `Not published: ${problems.join(' ')}`);
      const version = (prev.publishedVersion ?? 0) + 1;
      return store.put('proofcards', withHistory({ ...prev, published: card, publishedVersion: version, publishedAt: at, publishedBy: by, everPublished: true, feedChangedAt: at }, by, prev.published ? 'publish-update' : 'publish', { version, photos: card.photos?.length ?? 0, review: !!card.review, price: card.price?.kind ?? 'hidden' }, null, via ?? 'seller-proof'), by, 'publish');
    }
    if (action === 'unpublish') {
      if (!prev.published) return prev;
      const at = now();
      return store.put('proofcards', withHistory({ ...prev, published: null, unpublishedAt: at, unpublishedBy: by, feedChangedAt: at }, by, 'unpublish', { version: prev.publishedVersion }, str(input.reason, 300), via ?? 'seller-proof'), by, 'unpublish');
    }
    throw err(400, 'action must be save, publish or unpublish');
  }
  const proofPreview = (cardId, draftIn) => {
    const deal = dealFor(cardId); if (!deal) throw err(404, 'No verified RG closing for this card.');
    const prev = store.get('proofcards', cardIdFor(deal.txId)) ?? { id: cardIdFor(deal.txId), published: null };
    const draft = draftIn ? cleanDraft(draftIn, deal) : prev.draft ?? { label: '', photoIds: [], review: null, price: { mode: 'hidden' } };
    const { card, problems, omitted } = project({ ...prev, draft }, deal, now());
    const others = store.list('proofcards').filter((c) => c.id !== prev.id);
    return { card, problems, omitted, feed: buildFeed(card ? [...others, { id: prev.id, published: card }] : others), live: prev.published ?? null };
  };

  // ---------------------------------------------------------------- seller offer proofs
  const offerProofView = (rec) => ({ ...rec, rendered: renderProof(rec) });
  const proofDelivery = (email) => ({ templatesApproved: offerTemplatesApproved, templateVersion: TEMPLATE_VERSION, email: emailStatus(), sms: { configured: false, needs: 'an SMS provider (not connected yet)' }, testAddress: email });

  // ---------------------------------------------------------------- routes
  return async function handle(req, res, url, user) {
    const p = url.pathname;
    if (!p.startsWith('/api/') || p.startsWith('/api/data/') || p === '/api/session' || p === '/api/geocode') return false;
    try {
      // Webhooks: Dispo closing records, offers sent, website estimates. Shared secret, idempotent by id.
      if (p.startsWith('/api/hooks/')) {
        if (req.method !== 'POST') throw err(405, 'POST only');
        const got = String(req.headers['x-rg-hook-secret'] ?? '');
        if (!hookSecret || got.length !== hookSecret.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(hookSecret))) throw err(401, 'Bad or missing X-RG-Hook-Secret');
        const body = await readJson(req, 64 * 1024);
        const kind = p.slice('/api/hooks/'.length);
        const by = `hook:${kind}`;
        let out;
        if (kind === 'dispo-closing') out = upsertDeal({ ...body, status: body.status ?? 'closed' }, by, 'dispo-hook');
        else if (kind === 'offer') out = upsertOffer(body, by, str(body.source, 40) ?? 'offer-hook');
        else if (kind === 'estimate') out = insertEstimate(body, by, 'website');
        else if (kind === 'proof-card') {
          // The CRM runs the same Seller Proof workflow as staff, on behalf of a named publisher (actor).
          const actor = String(body.actor ?? '').trim().toLowerCase(); if (!actor) throw err(400, 'actor (the publisher’s email) is required');
          if (body.action === 'preview') return send(res, 200, proofPreview(body.cardId ?? body.transactionId, body.draft)), true;
          const rec = proofCardAction(String(body.action ?? ''), body, actor, 'crm');
          return send(res, 200, { id: rec.id, status: cardStatus(rec), published: rec.published }), true;
        }
        else throw err(404, 'Unknown hook');
        if (out.changed && (kind === 'offer' || kind === 'estimate')) out.rec = await syncRow(kind === 'offer' ? 'offers' : 'estimates', out.rec);
        return send(res, out.changed ? 200 : 208, { id: out.rec.id, changed: out.changed }), true;
      }
      // Seller Proof Map feed: published cards with approved public fields only (read by the separate public map).
      if (p === '/api/public/proof-feed' && req.method === 'GET') {
        const feed = buildFeed(store.list('proofcards'));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' });
        res.end(JSON.stringify(feed)); return true;
      }
      if (p.startsWith('/api/public/proof-photos/') && req.method === 'GET') {
        const pid = decodeURIComponent(p.slice('/api/public/proof-photos/'.length));
        // Served only while a published card lists it as an approved public photo.
        if (!publicPhotoIds(store.list('proofcards')).has(pid)) throw err(404, 'Not found');
        const ph = store.get('photos', pid); const buf = ph ? store.readFile(ph.id) : null; if (!buf) throw err(404, 'Not found');
        res.writeHead(200, { 'Content-Type': ph.type, 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff', 'Content-Length': buf.length }); res.end(buf); return true;
      }
      // Published seller-proof maps (earlier whole-map format): public, allow-listed fields only.
      if (p.startsWith('/api/public/proof/')) {
        const m = store.get('proofmaps', decodeURIComponent(p.slice('/api/public/proof/'.length)));
        if (!m || !m.published) throw err(404, 'Not found');
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' });
        res.end(JSON.stringify(m.published)); return true;
      }

      if (!user) throw err(401, 'sign-in required');
      if (req.method !== 'GET') {
        if (req.headers['x-rg-request'] !== '1') throw err(403, 'Missing X-RG-Request header');
        const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) throw err(403, 'Bad origin');
      }
      const by = user.email;
      const parts = p.split('/').filter(Boolean).slice(1).map(decodeURIComponent); // after "api"
      const [a, id, action] = parts;

      if (a === 'config' && req.method === 'GET') {
        return send(res, 200, { user: user.email, approver: isApprover(user.email), roles: roles(user.email), offerProofs: proofDelivery(user.email), store: { durable: store.durable }, email: emailStatus(), crm: crmStatus(), sheet: sheetStatus(), estimator: estimatorStatus(), buyers: buyersStatus(), hooks: { configured: !!hookSecret }, funnelUrl: funnelUrl || null, nextSteps: NEXT_STEPS }), true;
      }
      // ---- Google Sheets backup (admins): status, Retry and Backup Now. The app never waits on the sheet.
      if (a === 'backup') {
        if (!roles(by).admin) throw err(403, 'Only an admin can see or run the Sheets backup.');
        const sheets = () => (backup ? backup.status() : { configured: false, needs: ['RG_MAPS_BACKUP_SHEET_ID'], pending: 0, failed: 0, synced: 0, durable: !!store.durable });
        const st = () => { const s = sheets(); const x = exportsJob ? exportsJob.status() : { configured: false, needs: ['RG_MAPS_EXPORT_DRIVE_FOLDER_ID or RG_MAPS_EXPORT_DIR'], intervalHours: 6 }; return { ...s, exports: x, attention: attention({ durable: !!store.durable, sheets: s, exports: x }) }; };
        if (!id && req.method === 'GET') return send(res, 200, st()), true;
        if (id === 'retry' && req.method === 'POST') { if (!backup || !backup.status().configured) throw err(409, 'Backup not connected.'); await backup.retry(); return send(res, 200, st()), true; }
        if (id === 'export' && req.method === 'POST') { if (!exportsJob) throw err(409, 'Recovery exports not configured.'); const last = await exportsJob.runNow(by); return send(res, 200, { last, status: st() }), true; }
        if (id === 'snapshot' && req.method === 'POST') { if (!backup) throw err(409, 'Backup not connected.'); const out = await backup.snapshot(by); return send(res, 200, { ...out, status: st() }), true; }
        throw err(404, 'Not found');
      }
      if (a === 'store' && req.method === 'GET') { // read-only listing for the client
        const allowed = ['ranges', 'locations', 'overrides', 'properties', 'deals', 'offers', 'estimates', 'neighborhoods', 'proofmaps', 'lists', 'listentries', 'photos', 'opplinks', 'attachments', 'listtemplates', 'offerproofs', 'gridviews'];
        // Saved spreadsheet views are personal: each person sees only their own.
        if (id === 'gridviews') { const fin = !!roles(by).financials; return send(res, 200, store.list('gridviews').filter((v) => v.owner === by && !v.deleted).map((v) => (fin ? v : permittedView(v)))), true; }
        if (id === 'listtemplates') return send(res, 200, templatesFor(by)), true;
        if (!allowed.includes(id)) throw err(404, 'Not found');
        // Personal lists (and their entries) are visible only to their owner.
        if (id === 'lists') return send(res, 200, store.list('lists').filter((l) => listVisible(l, by))), true;
        if (id === 'listentries') { const vis = new Set(store.list('lists').filter((l) => listVisible(l, by)).map((l) => l.id)); return send(res, 200, store.list('listentries').filter((e) => vis.has(e.listId))), true; }
        if (id === 'deals' && !roles(by).dealEditor) {
          // JV partner contact details are for deal editors; financial actuals only for staff allowed to see them
          // (server/fields.mjs), except on a closing the person entered themselves, so completing it never blanks a value.
          const fin = !!roles(by).financials;
          return send(res, 200, store.list('deals').map((d0) => { const d = d0.jvPartner ? { ...d0, jvPartner: { contactId: d0.jvPartner.contactId, name: d0.jvPartner.name, tagged: d0.jvPartner.tagged } } : d0; return fin || d.createdBy === by ? d : redactDeal(d); })), true;
        }
        return send(res, 200, store.list(id)), true;
      }

      // ---- reports: immutable versions
      if (a === 'reports') {
        if (req.method === 'GET' && !id) {
          const q = (url.searchParams.get('q') ?? '').toLowerCase(), byQ = (url.searchParams.get('by') ?? '').toLowerCase();
          const from = url.searchParams.get('from'), to = url.searchParams.get('to'), em = url.searchParams.get('email');
          const sends = store.list('sends');
          const events = store.list('reportevents');
          let list = store.list('reports').map((r) => summary(r, sends, events));
          if (q) list = list.filter((r) => `${r.address} ${r.zip} ${r.title}`.toLowerCase().includes(q));
          if (byQ) list = list.filter((r) => r.createdBy.toLowerCase().includes(byQ));
          if (from) list = list.filter((r) => r.createdAt.slice(0, 10) >= from);
          if (to) list = list.filter((r) => r.createdAt.slice(0, 10) <= to);
          if (em === 'none') list = list.filter((r) => !r.email); else if (em) list = list.filter((r) => r.email?.status === em);
          const tab = url.searchParams.get('tab'); if (tab) list = list.filter((r) => r.tabs.includes(tab));
          return send(res, 200, list.sort((x, y) => y.createdAt.localeCompare(x.createdAt))), true;
        }
        if (req.method === 'GET' && id && !action) {
          const r = store.get('reports', id); if (!r) throw err(404, 'Report not found');
          const fam = store.list('reports').filter((x) => x.family === r.family).map((x) => ({ id: x.id, version: x.version, createdAt: x.createdAt, createdBy: x.createdBy }));
          return send(res, 200, { ...r, external: await buyerOfReport(r), versions: fam.sort((x, y) => x.version - y.version), sends: store.list('sends').filter((s) => s.reportId === id).sort((x, y) => y.attemptedAt.localeCompare(x.attemptedAt)), events: store.list('reportevents').filter((e) => e.reportId === id).sort((x, y) => y.at.localeCompare(x.at)) }), true;
        }
        if (req.method === 'POST' && id === 'buyer-preview') {
          const b = await readJson(req, 8 * 1024 * 1024);
          // review: confirmed RG closings whose final dispo price is missing; the buyer copy says "Sold price unavailable".
          const snap = withBuyerNote(b.snapshot);
          return send(res, 200, { html: (await buyerOf(snap, b.mapImage)).html, review: missingSoldPrice(snap), buyerNote: snap?.subject?.buyerNote ? { reviewedBy: snap.subject.buyerNote.reviewedBy, reviewedAt: snap.subject.buyerNote.reviewedAt } : null }), true;
        }
        if (req.method === 'POST' && id && action === 'events') {
          const r = store.get('reports', id); if (!r) throw err(404, 'Report not found');
          const b = await readJson(req, 4096);
          const kind = ['print', 'preview'].includes(b.kind) ? b.kind : null; if (!kind) throw err(400, 'kind must be print or preview');
          // Printing always prints the Buyer Comp Report; there is no internal print.
          return send(res, 200, reportEvent(id, kind, 'buyer', by)), true;
        }
        if (req.method === 'GET' && id && action === 'download') {
          const r = store.get('reports', id); if (!r) throw err(404, 'Report not found');
          // Downloads are always the Buyer Comp Report. The internal copy is viewed in RG Maps only, for every role.
          const asked = url.searchParams.get('mode'); if (asked && !['buyer', 'seller'].includes(asked)) throw err(403, `The internal report can only be viewed in RG Maps. Download the ${BUYER_TITLE} instead.`);
          const html = buyerDocument((await buyerOfReport(r)).html, r.subject?.label);
          reportEvent(id, 'download', 'buyer', by);
          const name = `buyer-comp-report-${r.id}-v${r.version}.html`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end(html); return true;
        }
        if (req.method === 'POST' && !id) {
          const b = await readJson(req, 8 * 1024 * 1024);
          if (!b.snapshot || !Array.isArray(b.snapshot.rows) || !b.snapshot.rows.length) throw err(400, 'A report needs at least one selected comp');
          // The complete snapshot is kept for staff (Comp Report History). The buyer copy is never stored as
          // trusted HTML: it is rebuilt from the snapshot's public fields whenever it is shown or sent.
          b.snapshot = withBuyerNote(b.snapshot); // the reviewed buyer note at save time is part of this exact version
          await buyerOf(b.snapshot, b.mapImage);
          const parent = b.parentId ? store.get('reports', String(b.parentId)) : null;
          if (b.parentId && !parent) throw err(400, 'Parent report not found');
          const family = parent?.family ?? null;
          const version = family ? Math.max(...store.list('reports').filter((x) => x.family === family).map((x) => x.version)) + 1 : 1;
          const rid = store.newId('RPT');
          const rec = {
            id: rid, family: family ?? rid, version, parentId: parent?.id ?? null, createdAt: now(), createdBy: by, title: str(b.title, 200),
            subject: b.snapshot.subject ?? null, snapshot: b.snapshot, gaps: Array.isArray(b.gaps) ? b.gaps : [], guidance: b.guidance ?? null,
            mapImage: typeof b.mapImage === 'string' && b.mapImage.startsWith('data:image/') ? b.mapImage : null,
            internalHtml: typeof b.internalHtml === 'string' ? b.internalHtml : null,
          };
          const saved = store.insert('reports', rec, by);
          reportEvent(rid, 'save', 'both', by);
          return send(res, 201, summary(saved, [])), true;
        }
        if (req.method === 'POST' && id && action === 'send') {
          const r = store.get('reports', id); if (!r) throw err(404, 'Report not found');
          const b = await readJson(req, 32 * 1024);
          const to = String(b.to ?? '').trim();
          if (!/^[^@\s<>"']+@[^@\s<>"']+\.[^@\s<>"']+$/.test(to)) throw err(400, 'Enter a valid email address');
          const subject = str(b.subject, 200) || `Comparable properties: ${r.subject?.label ?? 'report'}`;
          const buyer = await buyerOfReport(r);
          const intro = str(b.message, 4000) ?? '';
          const escHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
          const html = `${intro ? `<p>${escHtml(intro).replace(/\n/g, '<br>')}</p>` : ''}${buyer.html}`;
          const result = await sendEmail(store.dir, { to, subject, html, text: `${intro}\n\n${buyer.text}`, attachments: [{ filename: `buyer-comp-report-${r.id}-v${r.version}.html`, content: buyerDocument(buyer.html, r.subject?.label) }] });
          const sid = store.newId('SND');
          const rec = { id: sid, reportId: r.id, family: r.family, version: r.version, to, toSource: b.contactId ? 'crm' : 'manual', contactId: str(b.contactId, 80), contactName: str(b.contactName, 120), subject, message: intro, provider: emailStatus().provider, status: result.status, providerId: result.providerId, detail: result.detail, attemptedAt: now(), by, history: [{ at: now(), status: result.status, detail: result.detail }] };
          // Offer stated in this email: logged automatically as "sent" (or "recorded" if the email did not go out).
          const offerAmt = num(b.offer?.amount);
          if (offerAmt != null) {
            const went = result.status === 'accepted' || result.status === 'delivered'; // a fixture outbox write is not an offer sent
            const sj = r.subject ?? {};
            let o = upsertOffer({ status: went ? 'sent' : 'recorded', amount: offerAmt, address: sj.label?.split(',')[0] ?? null, city: sj.city ?? null, zip: sj.zip ?? null, lon: sj.lon, lat: sj.lat, zone: sj.zoneName ?? null,
              tier: sj.tier, propertyType: sj.details?.propertyType, beds: sj.details?.beds, baths: sj.details?.baths, sqft: sj.details?.sqft, reportId: r.id, propertyId: sj.propertyId ?? null, leadRef: b.contactId ?? null,
              emailStatus: result.status, sendId: sid, note: `Logged from the report email to ${to}${went ? '' : ` (email ${result.status}; offer not marked sent)`}.` }, by, 'report-email').rec;
            o = await syncRow('offers', o);
            rec.offerId = o.id;
          }
          store.insert('sends', rec, by);
          reportEvent(r.id, 'email', 'buyer', by, { status: result.status, sendId: sid });
          return send(res, result.status === 'failed' ? 502 : 200, rec), true;
        }
      }
      if (a === 'sends' && id && action === 'refresh' && req.method === 'POST') {
        const s = store.get('sends', id); if (!s) throw err(404, 'Not found');
        const d = await emailDeliveryStatus(s.providerId);
        if (!d) return send(res, 200, { ...s, note: 'No status lookup is available for this send (provider not Resend, or not configured).' }), true;
        const rec = d.event && d.event !== s.status ? { ...s, status: d.event, history: [...s.history, { at: now(), status: d.event, detail: d.detail }] } : s;
        return send(res, 200, store.put('sends', rec, by, 'refresh')), true;
      }
      if (a === 'contacts' && req.method === 'GET') return send(res, 200, await searchContacts(url.searchParams.get('q'))), true;

      // ---- offer bands: proposals by any staff member; approval by an approver
      if (a === 'ranges' && req.method === 'POST') {
        const b = await readJson(req, 32 * 1024);
        if (!id) {
          const scope = b.scope === 'neighborhood' ? 'neighborhood' : 'zip';
          const key = str(b.key, 80); const tier = TIERS.includes(b.tier) ? b.tier : null;
          const low = num(b.low), high = num(b.high);
          if (!key || !tier || low == null || high == null || low > high || low < 0) throw err(400, 'Give a zone, a rehab tier and a low–high range (low ≤ high)');
          if (!str(b.rationale)) throw err(400, 'Add a rationale: what evidence supports this range?');
          const rid = `${scope}:${key}:${tier}`;
          const prev = store.get('ranges', rid) ?? { id: rid, scope, key, tier, createdAt: now() };
          const rec = withHistory({ ...prev, low, high, status: 'draft', rationale: str(b.rationale), evidence: Array.isArray(b.evidence) ? b.evidence.slice(0, 50).map((x) => str(x, 120)) : [], proposedBy: by, proposedAt: now(), approvedBy: null, approvedAt: null }, by, 'propose', { low, high }, str(b.rationale));
          return send(res, 200, store.put('ranges', rec, by, 'propose')), true;
        }
        const r = store.get('ranges', id); if (!r) throw err(404, 'Range not found');
        needApprover(user);
        if (!str(b.rationale)) throw err(400, 'Add the reviewer rationale');
        if (action === 'approve') {
          if (r.status === 'approved') return send(res, 200, r), true;
          return send(res, 200, store.put('ranges', withHistory({ ...r, status: 'approved', approvedBy: by, approvedAt: now(), approvalRationale: str(b.rationale) }, by, 'approve', { low: r.low, high: r.high }, str(b.rationale)), by, 'approve')), true;
        }
        if (action === 'reject' || action === 'revoke') return send(res, 200, store.put('ranges', withHistory({ ...r, status: action === 'reject' ? 'rejected' : 'draft', approvedBy: null, approvedAt: null }, by, action, {}, str(b.rationale)), by, action)), true;
      }

      // ---- location flags and pin corrections: original kept, approver applies
      if (a === 'locations' && req.method === 'POST') {
        const b = await readJson(req, 16 * 1024);
        if (!id) {
          const compId = str(b.compId, 160); if (!compId || !store.validId(compId)) throw err(400, 'compId required');
          const prev = store.get('locations', compId) ?? { id: compId, original: { lon: num(b.original?.lon), lat: num(b.original?.lat) }, createdAt: now() };
          const proposed = num(b.lon) != null && num(b.lat) != null ? { lon: num(b.lon), lat: num(b.lat) } : null;
          if (!str(b.reason)) throw err(400, 'Say what is wrong with the location');
          return send(res, 200, store.put('locations', withHistory({ ...prev, status: proposed ? 'proposed' : 'flagged', proposed, reason: str(b.reason), flaggedBy: by }, by, proposed ? 'propose' : 'flag', proposed ?? {}, str(b.reason)), by)), true;
        }
        const r = store.get('locations', id); if (!r) throw err(404, 'Not found');
        needApprover(user);
        if (action === 'approve') { if (!r.proposed) throw err(400, 'No proposed pin to approve'); return send(res, 200, store.put('locations', withHistory({ ...r, status: 'approved', applied: r.proposed, approvedBy: by, approvedAt: now() }, by, 'approve', r.proposed, str(b.note)), by)), true; }
        if (action === 'reject') return send(res, 200, store.put('locations', withHistory({ ...r, status: 'rejected', applied: null }, by, 'reject', {}, str(b.note)), by)), true;
      }

      // ---- comp fact corrections (applied on top of the import; saved reports keep their snapshot)
      if (a === 'overrides' && req.method === 'POST' && id) {
        if (!store.validId(id)) throw err(400, 'bad id');
        const b = await readJson(req, 16 * 1024);
        const fields = Object.fromEntries(Object.entries(b.fields ?? {}).filter(([k2]) => OVERRIDE_FIELDS.includes(k2)).map(([k2, v]) => [k2, typeof v === 'number' ? v : str(v, 1000)]));
        if (!Object.keys(fields).length) throw err(400, `Nothing to change. Editable: ${OVERRIDE_FIELDS.join(', ')}`);
        const prev = store.get('overrides', id) ?? { id, fields: {}, createdAt: now() };
        return send(res, 200, store.put('overrides', withHistory({ ...prev, fields: { ...prev.fields, ...fields }, updatedAt: now() }, by, 'edit', fields, str(b.note, 500)), by)), true;
      }
      // ---- saved subject properties (search results are temporary until saved)
      if (a === 'properties' && req.method === 'POST' && id && action === 'work') {
        // Work in progress on a property (selected comps, comp notes, subject rehab): shared by every list it is on.
        const p0 = store.get('properties', id); if (!p0) throw err(404, 'Property not found');
        const b = await readJson(req, 64 * 1024);
        const picks = Array.isArray(b.picks) ? b.picks.slice(0, 40).map((x) => ({ id: str(x?.id, 160), note: str(x?.note, 1000) ?? '' })).filter((x) => x.id) : p0.work?.picks ?? [];
        const work = { picks, tier: TIERS.includes(b.tier) ? b.tier : p0.work?.tier ?? null, updatedAt: now(), updatedBy: by };
        return send(res, 200, store.put('properties', { ...p0, work }, by, 'work')), true;
      }
      if (a === 'properties' && req.method === 'POST' && id && action === 'assessment') {
        // Draft: the guided form's progress (any step). Final: confirmed facts and condition go to the shared property profile.
        const p0 = store.get('properties', id); if (!p0) throw err(404, 'Property not found');
        const b = await readJson(req, 32 * 1024);
        const F = ['propertyType', 'beds', 'baths', 'sqft', 'yearBuilt', 'occupancy'];
        const facts = Object.fromEntries(F.map((k2) => [k2, ['beds', 'baths', 'sqft', 'yearBuilt'].includes(k2) ? num(b.facts?.[k2]) : str(b.facts?.[k2], 80) || null]));
        if (facts.beds != null && (facts.beds < 0 || facts.beds > 40)) throw err(400, 'Beds must be between 0 and 40');
        if (facts.baths != null && (facts.baths < 0 || facts.baths > 40)) throw err(400, 'Baths must be between 0 and 40');
        if (facts.sqft != null && (facts.sqft < 100 || facts.sqft > 30000)) throw err(400, 'Square footage must be between 100 and 30,000');
        if (facts.yearBuilt != null && (facts.yearBuilt < 1800 || facts.yearBuilt > 2100)) throw err(400, 'Year built must be between 1800 and 2100');
        const OVERALL = ['Excellent', 'Good', 'Fair', 'Poor', 'Not assessed'];
        const c = b.condition ?? {};
        const condition = { overall: OVERALL.includes(c.overall) ? c.overall : 'Not assessed', rehab: [...TIERS, 'unknown'].includes(c.rehab) ? c.rehab : 'unknown', repairs: Array.isArray(c.repairs) ? c.repairs.slice(0, 20).map((x) => str(x, 80)).filter(Boolean) : [], notes: str(c.notes, 2000) ?? '', ...(REPAIR_TIERS.includes(c.level) ? { level: c.level } : {}) };
        const step = [1, 2, 3].includes(Number(b.step)) ? Number(b.step) : 1;
        const final = !!b.final;
        // Repair estimate (Condition & Repairs): tier, items with their saved prices, notes, working range, price-book version.
        const repairs = cleanRepairs(b.repairs, final);
        if (repairs) {
          const prevR = p0.assessment?.repairs ?? null;
          const pd = prevR?.decision;
          if (repairs.decision) {
            const same = pd && pd.sig === repairs.decision.sig && pd.choice === repairs.decision.choice && pd.selected === repairs.decision.selected && (pd.reason ?? null) === repairs.decision.reason;
            repairs.decision = same ? { ...repairs.decision, by: pd.by, at: pd.at } : { ...repairs.decision, by, at: now() };
            repairs.decisions = same ? prevR?.decisions ?? [repairs.decision] : [...(prevR?.decisions ?? []), repairs.decision].slice(-20);
          } else repairs.decisions = prevR?.decisions ?? [];
          if (repairs.dismissed) { const pdm = prevR?.dismissed; repairs.dismissed = pdm && pdm.sig === repairs.dismissed.sig && pdm.recommended === repairs.dismissed.recommended ? pdm : { ...repairs.dismissed, by, at: now() }; }
          if (repairs.buyerNote) {
            const pb = prevR?.buyerNote;
            repairs.buyerNote = pb && pb.text === repairs.buyerNote.text && pb.reviewed === repairs.buyerNote.reviewed ? pb
              : { ...repairs.buyerNote, updatedBy: by, updatedAt: now(), ...(repairs.buyerNote.reviewed ? { reviewedBy: by, reviewedAt: now() } : {}) };
          }
          // A saved assessment (which estimates are generated from) needs the level recommendation resolved first.
          if (final && repairs.suggested && repairs.suggested !== repairs.tier) {
            const dec = repairs.decision; const dis = repairs.dismissed;
            const resolved = (dec && dec.choice === 'kept' && dec.selected === repairs.tier && dec.recommended === repairs.suggested) || (dis && dis.recommended === repairs.suggested && dec?.choice === 'kept');
            if (!resolved) throw err(409, `The known work points to ${repairs.suggested}. Change the rehab level, or keep ${repairs.tier} with a reason, before saving.`);
          }
        }
        const assessment = { facts, condition, step, status: final ? 'saved' : 'draft', updatedAt: now(), updatedBy: by, savedAt: final ? now() : p0.assessment?.savedAt ?? null, ...(repairs ? { repairs } : p0.assessment?.repairs ? { repairs: p0.assessment.repairs } : {}) };
        if (!final) return send(res, 200, store.put('properties', { ...p0, assessment }, by, 'assessment-draft')), true;
        const details = { ...(p0.details ?? {}), ...facts, condition: condition.notes || p0.details?.condition || null };
        const diff = Object.fromEntries(Object.keys(details).filter((k2) => JSON.stringify(p0.details?.[k2] ?? null) !== JSON.stringify(details[k2] ?? null)).map((k2) => [k2, { from: p0.details?.[k2] ?? null, to: details[k2] ?? null }]));
        if (JSON.stringify(p0.condition ?? null) !== JSON.stringify(condition)) diff.condition = { from: p0.condition ?? null, to: condition };
        const work = condition.rehab !== 'unknown' ? { ...(p0.work ?? { picks: [] }), tier: condition.rehab, updatedAt: now(), updatedBy: by } : p0.work;
        let rec = withHistory({ ...p0, details, condition, assessment, work, updatedAt: now() }, by, 'assessment', diff, str(b.note, 500), 'workspace/offer-estimate');
        rec = { ...rec, crmSync: { ...(await crmSyncProperty(store.dir, rec)), at: now() } };
        return send(res, 200, store.put('properties', rec, by, 'assessment')), true;
      }
      if (a === 'properties' && req.method === 'POST' && id && action === 'estimate') {
        const p0 = store.get('properties', id); if (!p0) throw err(404, 'Property not found');
        if (p0.assessment?.status !== 'saved') throw err(409, 'Save the property and condition assessment before generating an estimate.');
        const b = await readJson(req, 32 * 1024);
        const inputs = { address: p0.address, zip: p0.zip, facts: p0.assessment.facts, condition: p0.assessment.condition, repairs: p0.assessment.repairs ? { tier: p0.assessment.repairs.tier, range: p0.assessment.repairs.range, basis: p0.assessment.repairs.basis, book: p0.assessment.repairs.book, bookStatus: p0.assessment.repairs.bookStatus } : null, zone: b.zone && typeof b.zone === 'object' ? JSON.parse(JSON.stringify(b.zone).slice(0, 4000)) : null, comps: (p0.work?.picks ?? []).map((x) => x.id) };
        const result = await runEstimator(inputs);
        const rec = { id: store.newId('EST'), source: 'maps-estimator', kind: 'generated', status: 'generated', propertyId: p0.id, createdAt: now(), createdBy: by, subject: { address: p0.address, zip: p0.zip }, inputs, missing: Object.entries(inputs.facts).filter(([, v]) => v == null).map(([k2]) => k2), rules: null, result: { low: result.low, high: result.high, basis: result.basis }, confidence: result.version ? { score: null, version: result.version } : null, reviewReasons: [], funnel: null, page: null, leadRef: null };
        store.insert('estimates', rec, by);
        store.put('properties', withHistory({ ...p0, updatedAt: now() }, by, 'estimate', { estimateId: rec.id, low: result.low, high: result.high }, null, 'workspace/offer-estimate'), by);
        return send(res, 201, rec), true;
      }
      if (a === 'buyers' && id === 'match' && req.method === 'GET') {
        const st = buyersStatus();
        if (!st.available) return send(res, 200, { ...st, matches: [] }), true;
        const p0 = store.get('properties', url.searchParams.get('propertyId') ?? ''); if (!p0) throw err(404, 'Property not found');
        return send(res, 200, { ...st, matches: buyerMatches(p0, { zoneName: str(url.searchParams.get('zone'), 80), neighborhood: str(url.searchParams.get('nbh'), 80) }) }), true;
      }
      if (a === 'properties' && req.method === 'POST' && id && action === 'link') {
        const p0 = store.get('properties', id); if (!p0) throw err(404, 'Property not found');
        const b = await readJson(req, 8 * 1024);
        const crm = { contactId: str(b.contactId, 80) ?? p0.crm?.contactId ?? null, contactName: str(b.contactName, 120) ?? p0.crm?.contactName ?? null, crmPropertyId: str(b.crmPropertyId, 80) ?? p0.crm?.crmPropertyId ?? null, crmOpportunityId: str(b.crmOpportunityId, 80) ?? p0.crm?.crmOpportunityId ?? null };
        return send(res, 200, store.put('properties', withHistory({ ...p0, crm }, by, 'link', { contactId: crm.contactId, crmPropertyId: crm.crmPropertyId, crmOpportunityId: crm.crmOpportunityId }), by, 'link')), true;
      }
      if (a === 'properties' && req.method === 'POST') {
        const b = await readJson(req, 32 * 1024);
        if (!str(b.address) || num(b.lon) == null || num(b.lat) == null) throw err(400, 'address, lon and lat are required');
        // One shared record per address: saving the same address again returns the existing property.
        const same = !id ? store.list('properties').find((x) => addrKey(x.address) === addrKey(b.address) && Math.abs(x.lon - num(b.lon)) < 0.002 && Math.abs(x.lat - num(b.lat)) < 0.002) : null;
        const pid = id ?? same?.id ?? store.newId('PROP');
        const prev = store.get('properties', pid);
        const details = { ...(prev?.details ?? {}), ...(b.details && typeof b.details === 'object' ? b.details : {}) };
        const diff = prev ? Object.fromEntries(Object.keys(details).filter((k2) => JSON.stringify(prev.details?.[k2] ?? null) !== JSON.stringify(details[k2] ?? null)).map((k2) => [k2, { from: prev.details?.[k2] ?? null, to: details[k2] ?? null }])) : {};
        const sources = mergeSources(prev?.sources, cleanSources(b.sources));
        if (prev && !Object.keys(diff).length) return send(res, 200, sources.length !== (prev.sources ?? []).length ? store.put('properties', withHistory({ ...prev, sources }, by, 'link-source', { sources: sources.map((x) => `${x.kind}:${x.id}`) }), by) : prev), true;
        const rec = { ...(prev ?? { id: pid, createdAt: now(), createdBy: by }), address: str(b.address, 200), zip: str(b.zip, 10), lon: num(b.lon), lat: num(b.lat), details, sources, updatedAt: now() };
        return send(res, 200, store.put('properties', withHistory(rec, by, prev ? 'edit' : 'create', diff, str(b.note, 500), str(b.where, 60)), by)), true;
      }

      // ---- saved lists: personal or team; entries link a shared property record to a list
      // ---- saved spreadsheet views (personal): columns, order, widths, filters and sort for one map
      if (a === 'gridviews' && req.method === 'POST') {
        const b = await readJson(req, 32 * 1024);
        const clean = (x) => {
          const cols = Array.isArray(x.columns) ? [...new Set(x.columns.slice(0, 80).map((c) => str(c, 60)).filter(Boolean))] : [];
          const widths = {}; if (x.widths && typeof x.widths === 'object') for (const [k, w] of Object.entries(x.widths).slice(0, 80)) { const n = Number(w); if (Number.isFinite(n) && n >= 40 && n <= 900) widths[str(k, 60)] = Math.round(n); }
          const sort = x.sort && typeof x.sort === 'object' && str(x.sort.col, 60) ? { col: str(x.sort.col, 60), dir: x.sort.dir === 'desc' ? 'desc' : 'asc' } : null;
          let filters = null; try { const t = JSON.stringify(x.filters ?? null); if (t.length <= 16 * 1024) filters = JSON.parse(t); } catch { filters = null; }
          const out = { columns: cols, widths, sort, filters };
          return roles(by).financials ? out : permittedView(out); // financial columns and filters need access
        };
        if (id) {
          const v = store.get('gridviews', id); if (!v || v.owner !== by || v.deleted) throw err(404, 'View not found');
          if (action === 'delete') return send(res, 200, store.put('gridviews', withHistory({ ...v, deleted: true }, by, 'delete'), by)), true;
          const name = str(b.name, 80)?.trim() || v.name;
          return send(res, 200, store.put('gridviews', withHistory({ ...v, name, ...clean(b), updatedAt: now() }, by, 'update'), by)), true;
        }
        const map = b.map === 'offers' ? 'offers' : b.map === 'deals' ? 'deals' : null; if (!map) throw err(400, 'Say which map the view is for.');
        const name = str(b.name, 80)?.trim(); if (!name) throw err(400, 'Name the view.');
        if (store.list('gridviews').some((v) => v.owner === by && !v.deleted && v.map === map && v.name.toLowerCase() === name.toLowerCase())) throw Object.assign(err(409, 'You already have a view with this name on this map. Choose it and save changes, or pick another name.'), { fields: { name: 'Name already used on this map.' } });
        const rec = withHistory({ id: store.newId('GV'), owner: by, map, name, ...clean(b), createdAt: now(), updatedAt: now() }, by, 'create');
        return send(res, 201, store.insert('gridviews', rec, by)), true;
      }
      if (a === 'lists' && req.method === 'GET' && !id) {
        const entries = store.list('listentries').filter((e) => !e.removed);
        return send(res, 200, { templates: templatesFor(by), columns: LIST_COLUMNS, notExportable: NOT_EXPORTABLE, nextSteps: NEXT_STEPS, lists: store.list('lists').filter((l) => listVisible(l, by)).map((l) => ({ ...l, count: entries.filter((e) => e.listId === l.id).length })) }), true;
      }
      if (a === 'lists' && req.method === 'POST') {
        const b = await readJson(req, 8 * 1024);
        if (id) {
          const l = store.get('lists', id); if (!listVisible(l, by)) throw err(404, 'List not found');
          if (l.kind === 'personal' && l.owner !== by) throw err(403, 'Not your list');
          if (action === 'export') {
            // Rows from a list the user can see, only the columns allowed for export (seller contact details and private links never are).
            const want = cleanCols(b.columns) ?? l.columns ?? BASE_COLS; if (!want.length) throw err(400, 'Choose at least one column');
            const asked = Array.isArray(b.columns) ? b.columns.map(String).filter((c) => !COL_IDS.includes(c)) : [];
            let entries = store.list('listentries').filter((e) => e.listId === l.id && !e.removed);
            if (Array.isArray(b.entryIds)) { const ids = new Set(b.entryIds.map(String)); entries = entries.filter((e) => ids.has(e.id)); }
            const head = want.map((c) => LIST_COLUMNS.find((x) => x[0] === c)[1]);
            const csv = [head.map(csvCell).join(','), ...entries.map((e) => { const r = exportRow(e, by); return want.map((c) => csvCell(r[c])).join(','); })].join('\r\n');
            store.insert('activity', { id: store.newId('ACT'), kind: 'list-export', listId: l.id, rows: entries.length, columns: want, by, at: now() }, by);
            return send(res, 200, { csv, rows: entries.length, columns: want, omitted: asked, notExportable: NOT_EXPORTABLE, filename: `rg-list-${l.name.replace(/[^\w-]+/g, '-').toLowerCase()}-${now().slice(0, 10)}.csv` }), true;
          }
          if (l.kind === 'personal' && l.owner !== by) throw err(403, 'Not your list');
          if (l.kind === 'team' && l.owner !== by && b.kind) throw err(403, 'Only the person who made a team list can change who sees it');
          const patch = { name: str(b.name, 80) || l.name, ...(cleanCols(b.columns) ? { columns: cleanCols(b.columns) } : {}), ...(b.defaults ? { defaults: cleanDefaults(b.defaults) } : {}) };
          return send(res, 200, store.put('lists', withHistory({ ...l, ...patch }, by, patch.name !== l.name ? 'rename' : 'edit', patch.name !== l.name ? { from: l.name, to: patch.name } : {}), by)), true;
        }
        const tpl = templatesFor(by).find((t) => t.id === b.template);
        const name = str(b.name, 80) || tpl?.name; if (!name) throw err(400, 'Name the list');
        const kind = (b.kind ?? tpl?.kind) === 'team' ? 'team' : 'personal';
        const rec = withHistory({ id: store.newId('LST'), name, kind, owner: by, template: tpl?.id ?? null, columns: cleanCols(b.columns) ?? tpl?.columns ?? BASE_COLS, defaults: cleanDefaults(b.defaults ?? tpl?.defaults), createdAt: now() }, by, 'create');
        return send(res, 201, store.insert('lists', rec, by)), true;
      }
      if (a === 'listtemplates' && req.method === 'POST' && !id) {
        const b = await readJson(req, 8 * 1024);
        const name = str(b.name, 80); if (!name) throw err(400, 'Name the template');
        const from = b.fromList ? store.get('lists', str(b.fromList, 80)) : null; if (b.fromList && !listVisible(from, by)) throw err(404, 'List not found');
        const rec = withHistory({ id: store.newId('TPL'), name, kind: b.kind === 'team' ? 'team' : 'personal', owner: by, hint: str(b.hint, 160), columns: cleanCols(b.columns) ?? from?.columns ?? BASE_COLS, defaults: cleanDefaults(b.defaults ?? from?.defaults), createdAt: now() }, by, 'create', from ? { fromList: from.id } : {});
        return send(res, 201, store.insert('listtemplates', rec, by)), true;
      }
      if (a === 'listentries' && req.method === 'POST' && id === 'bulk') {
        // Save a group (a map selection) to one list. Each property is reused or created once; existing memberships are reported, not duplicated.
        const b = await readJson(req, 512 * 1024);
        const l = store.get('lists', str(b.listId, 80)); if (!listVisible(l, by)) throw err(404, 'List not found');
        const items = Array.isArray(b.items) ? b.items.slice(0, 500) : []; if (!items.length) throw err(400, 'Nothing to save');
        const added = [], existed = [], failed = [];
        for (const it of items) {
          try {
            const prop = it.propertyId ? store.get('properties', str(it.propertyId, 80)) : propertyFor(it.property, by);
            if (!prop) throw err(404, 'Property not found');
            const r = addEntry(l, prop, { ...b, where: 'map-selection' }, by); (r.existed ? existed : added).push({ entryId: r.entry.id, propertyId: prop.id, address: prop.address });
          } catch (e) { failed.push({ address: str(it.property?.address ?? it.propertyId, 200), error: e.message }); }
        }
        return send(res, 200, { listId: l.id, added, existed, failed }), true;
      }
      if (a === 'listentries' && req.method === 'POST' && id === 'bulk-update') {
        // Assign and follow up on several entries at once; every entry keeps its own history.
        const b = await readJson(req, 64 * 1024);
        const ids = Array.isArray(b.ids) ? b.ids.slice(0, 500).map(String) : [];
        const fields = { assignee: b.assignee === undefined ? undefined : str(b.assignee, 120) || null, nextStep: b.nextStep === undefined ? undefined : str(b.nextStep, 300) || null, due: b.due === undefined ? undefined : b.due === '' || b.due == null ? null : /^\d{4}-\d{2}-\d{2}$/.test(b.due) ? b.due : (() => { throw err(400, 'due must be YYYY-MM-DD'); })() };
        const out = [];
        for (const eid of ids) {
          const e = store.get('listentries', eid); if (!e || e.removed || !listVisible(store.get('lists', e.listId), by)) throw err(404, `Entry ${eid} not found`);
          const changes = Object.fromEntries(Object.entries(fields).filter(([k2, v]) => v !== undefined && v !== (e[k2] ?? null)));
          out.push(Object.keys(changes).length ? store.put('listentries', withHistory({ ...e, ...changes, updatedAt: now() }, by, 'edit', Object.fromEntries(Object.entries(changes).map(([k2, v]) => [k2, { from: e[k2] ?? null, to: v }])), null, 'list/bulk'), by) : e);
        }
        return send(res, 200, { entries: out }), true;
      }
      if (a === 'listentries' && req.method === 'POST') {
        const b = await readJson(req, 32 * 1024);
        if (!id) {
          const l = store.get('lists', str(b.listId, 80)); if (!listVisible(l, by)) throw err(404, 'List not found');
          let prop = b.propertyId ? store.get('properties', str(b.propertyId, 80)) : null;
          if (b.propertyId && !prop) throw err(404, 'Property not found');
          if (!prop) prop = propertyFor(b.property, by);
          else if (b.property?.sources) prop = propertyFor({ ...b.property, address: prop.address, lon: prop.lon, lat: prop.lat }, by);
          const r = addEntry(l, prop, b, by);
          return send(res, r.existed ? 200 : 201, r), true;
        }
        const e = store.get('listentries', id); if (!e || !listVisible(store.get('lists', e.listId), by)) throw err(404, 'Entry not found');
        if (action === 'restore' && e.removed && store.list('listentries').some((x) => x.id !== e.id && x.listId === e.listId && x.propertyId === e.propertyId && !x.removed)) throw err(409, 'This property is already on the list again, so the old entry was not restored.');
        if (action === 'remove' || action === 'restore') return send(res, 200, store.put('listentries', withHistory({ ...e, removed: action === 'remove' }, by, action), by, action)), true;
        if (action === 'move') {
          const to = store.get('lists', str(b.listId, 80)); if (!listVisible(to, by)) throw err(404, 'Target list not found');
          const dup = store.list('listentries').find((x) => x.listId === to.id && x.propertyId === e.propertyId && !x.removed);
          if (b.copy) {
            if (dup) return send(res, 200, { entry: dup, existed: true }), true;
            return send(res, 201, { entry: store.insert('listentries', withHistory({ ...e, id: store.newId('ENT'), listId: to.id, history: [], addedBy: by, addedAt: now() }, by, 'copy', { from: e.listId }), by) }), true;
          }
          if (dup) { store.put('listentries', withHistory({ ...e, removed: true }, by, 'move-merged', { to: to.id }), by); return send(res, 200, { entry: dup, merged: true }), true; }
          return send(res, 200, { entry: store.put('listentries', withHistory({ ...e, listId: to.id }, by, 'move', { from: e.listId, to: to.id }), by) }), true;
        }
        const fields = { notes: str(b.notes, 4000), assignee: str(b.assignee, 120), nextStep: str(b.nextStep, 300), due: b.due === '' ? null : /^\d{4}-\d{2}-\d{2}$/.test(b.due ?? '') ? b.due : undefined };
        const changes = Object.fromEntries(Object.entries(fields).filter(([k2, v]) => v !== undefined && b[k2] !== undefined && v !== e[k2]));
        if (!Object.keys(changes).length) return send(res, 200, e), true;
        return send(res, 200, store.put('listentries', withHistory({ ...e, ...changes, updatedAt: now() }, by, 'edit', Object.fromEntries(Object.entries(changes).map(([k2, v]) => [k2, { from: e[k2] ?? null, to: v }]))), by)), true;
      }

      // ---- photos for manually added / CRM-linked deals and saved properties (stored on this server)
      if (a === 'photos' && req.method === 'GET' && id) {
        const ph = store.get('photos', id); const buf = ph ? store.readFile(ph.id) : null; if (!buf) throw err(404, 'Photo not found');
        res.writeHead(200, { 'Content-Type': ph.type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Length': buf.length }); res.end(buf); return true;
      }
      if (a === 'photos' && req.method === 'POST' && !id) {
        const t = photoTarget(url.searchParams.get('for')); canPhoto(t, user);
        const type = String(req.headers['content-type'] ?? '').split(';')[0].trim();
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw err(415, 'Upload a JPEG, PNG or WebP image');
        // Client-chosen upload id makes a retry of the same file idempotent.
        const uid = String(req.headers['x-upload-id'] ?? ''); const pid = /^[A-Za-z0-9-]{8,40}$/.test(uid) ? `PH-${uid}` : store.newId('PH');
        const prevPh = store.get('photos', pid); if (prevPh) return send(res, 200, prevPh), true;
        const chunks = []; let size = 0; for await (const c of req) { size += c.length; if (size > 10 * 1024 * 1024) throw err(413, 'Photos must be 10 MB or smaller'); chunks.push(c); }
        const buf = Buffer.concat(chunks); if (!buf.length) throw err(400, 'Empty upload');
        const magic = buf.subarray(0, 12).toString('hex');
        if (!(magic.startsWith('ffd8ff') || magic.startsWith('89504e47') || (magic.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP'))) throw err(415, 'The file is not a JPEG, PNG or WebP image');
        store.putFile(pid, buf);
        const ph = store.insert('photos', { id: pid, for: url.searchParams.get('for'), type, bytes: buf.length, filename: str(decodeURIComponent(String(req.headers['x-filename'] ?? 'photo')), 120), by, at: now() }, by);
        if (t.col !== 'intake' && !t.rec.coverPhotoId) store.put(t.col, withHistory({ ...t.rec, coverPhotoId: pid }, by, 'cover', { photoId: pid }), by, 'cover');
        return send(res, 201, ph), true;
      }
      if (a === 'photos' && req.method === 'POST' && id && action === 'cover') {
        const ph = store.get('photos', id); if (!ph) throw err(404, 'Photo not found');
        const t = photoTarget(ph.for); canPhoto(t, user);
        return send(res, 200, store.put(t.col, withHistory({ ...t.rec, coverPhotoId: id }, by, 'cover', { photoId: id }), by, 'cover')), true;
      }
      // ---- closed-deal intake: options, CRM deals and partners, and the complete closing submission
      if (a === 'closing-options' && req.method === 'GET') return send(res, 200, closingOptions()), true;
      if (a === 'closing-options' && req.method === 'POST') {
        if (!roles(by).admin) throw err(403, 'Only an admin can change the closing-form answers.');
        const b = await readJson(req, 16 * 1024);
        const clean = (l) => [...new Set((Array.isArray(l) ? l : []).map((x) => str(x, 120)?.trim()).filter((x) => x && x !== OTHER))].slice(0, 30);
        const value = { worked: clean(b.worked), differently: clean(b.differently) };
        if (!value.worked.length || !value.differently.length) throw err(400, 'Each list needs at least one answer (Other is always added).');
        const prev = store.get('settings', 'closing-options');
        store.put('settings', withHistory({ ...(prev ?? { id: 'closing-options', createdAt: now() }), value, updatedAt: now(), updatedBy: by }, by, 'edit', { worked: value.worked.length, differently: value.differently.length }), by, 'edit');
        return send(res, 200, closingOptions()), true;
      }
      if (a === 'crm' && id === 'deals' && req.method === 'GET') {
        const out = searchCrmDeals(url.searchParams.get('q'));
        // Which CRM deals are already in RG Maps (so the form updates that record instead of adding another).
        return send(res, 200, { ...out, deals: out.deals.map((d) => ({ ...d, txId: store.list('deals').find((t) => t.crmOpportunityId === d.id)?.id ?? null })) }), true;
      }
      if (a === 'partners' && req.method === 'GET') return send(res, 200, await searchPartners(store.dir, url.searchParams.get('q'))), true;
      if (a === 'closings' && req.method === 'POST' && !id) {
        const b = await readJson(req, 128 * 1024);
        const requestId = /^[A-Za-z0-9-]{8,40}$/.test(String(b.requestId ?? '')) ? String(b.requestId) : null;
        // A retry of a submission that already saved returns that closing (no duplicate deal, contact or confirmation).
        const done = requestId ? store.list('deals').find((d) => d.requestId === requestId) : null;
        if (done) return send(res, 200, { deal: done, repeat: true }), true;
        const r = b.record && typeof b.record === 'object' ? b.record : {};
        const src = b.source && typeof b.source === 'object' ? b.source : { kind: 'new' };
        let prev = null, sheet = null, crmDeal = null, txId;
        if (src.kind === 'tx') { prev = store.get('deals', str(src.id, 120)); if (!prev) throw err(404, 'That RG transaction is not on file.'); txId = prev.id; }
        else if (src.kind === 'sheet') { sheet = liveDeals().find((d) => d.id === src.id); if (!sheet) throw err(404, 'That deal-sheet deal is not on file.'); prev = store.list('deals').find((t) => t.dealId === sheet.id) ?? null; txId = prev?.id ?? `CORR-${sheet.id}`; }
        else if (src.kind === 'crm') { crmDeal = getCrmDeal(String(src.id ?? '')); if (!crmDeal) throw err(404, 'That CRM deal was not found.'); prev = store.list('deals').find((t) => t.crmOpportunityId === crmDeal.id) ?? null; txId = prev?.id ?? null; }
        // A new transaction id never carries a CRM id: the card id is built from it and is public. The CRM link is crmOpportunityId.
        txId ??= `MAN-${now().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex').slice(0, 6).toUpperCase()}`;
        // Changing a deal already on file, and confirming any closing, are admin / dispositions-manager actions.
        if (prev || sheet) needDealEditor(user);
        if (b.confirm) needDealEditor(user);
        const n = (v) => num(v);
        const rec = { address: str(r.address, 200)?.trim() || null, city: str(r.city, 80), zip: str(r.zip, 10), lon: n(r.lon), lat: n(r.lat), propertyType: str(r.propertyType, 40), beds: n(r.beds), baths: n(r.baths), sqft: n(r.sqft), tier: r.tier,
          contractDate: str(r.contractDate, 20), closeDate: str(r.closeDate, 20), contractPrice: n(r.contractPrice), dispoPrice: n(r.dispoPrice), assignmentFee: n(r.assignmentFee), leadSource: str(r.leadSource, 80),
          worked: r.worked, differently: r.differently, classification: r.classification, jvPartner: r.jvPartner, jvPartnerFee: n(r.jvPartnerFee), evidence: str(b.evidence, 500)?.trim() || null };
        // Photos: staged in the form, already on the deal, or chosen from the property's photos.
        const intakeId = /^[A-Za-z0-9-]{8,40}$/.test(String(b.intakeId ?? '')) ? String(b.intakeId) : null;
        const allPh = store.list('photos');
        const staged = intakeId ? allPh.filter((p) => p.for === `intake:${intakeId}`) : [];
        const onDeal = allPh.filter((p) => p.for === `deal:${txId}` || (p.alsoFor ?? []).includes(`deal:${txId}`));
        const propertyId = str(r.propertyId, 80) && store.get('properties', str(r.propertyId, 80)) ? str(r.propertyId, 80) : null;
        const chosen = propertyId && Array.isArray(b.propertyPhotoIds) ? allPh.filter((p) => p.for === `property:${propertyId}` && b.propertyPhotoIds.includes(p.id)) : [];
        // A Standard closing carries no JV fields, whatever the form still held.
        if (rec.classification !== 'jv') { rec.jvPartner = null; rec.jvPartnerFee = null; }
        const problems = closingProblems({ ...rec, photoCount: staged.length + onDeal.length + chosen.length }, { options: closingOptions() });
        // Confirming needs the reviewer's explicit acknowledgement that they reviewed the named evidence.
        if (b.confirm && b.evidenceReviewed !== true) problems.confirmAck = 'Tick the box to confirm you reviewed the closing evidence.';
        if (rec.address && !prev && !sheet && rec.lon != null) {
          const key = addrKey(rec.address);
          const dup = store.list('deals').find((t) => t.id !== txId && t.address && addrKey(t.address) === key && t.lon != null && Math.abs(t.lon - rec.lon) < 0.002 && Math.abs(t.lat - rec.lat) < 0.002)
            ?? liveDeals().find((d) => addrKey(d.address) === key && Math.abs(d.lon - rec.lon) < 0.002 && Math.abs(d.lat - rec.lat) < 0.002);
          if (dup) problems.address = `This address is already on file as an RG deal (${dup.id}). Choose it from the address suggestions to review that record instead.`;
        }
        if (Object.keys(problems).length) throw Object.assign(err(422, `Not saved: ${Object.keys(problems).length === 1 ? 'one field needs' : `${Object.keys(problems).length} fields need`} attention.`), { fields: problems });
        // JV partner: an existing CRM contact, or a new one created with the JV tag (idempotent on retry).
        let partner = null, partnerResult = null;
        if (rec.classification === 'jv') {
          const p = rec.jvPartner;
          if (p.contactId) partner = { contactId: str(p.contactId, 80), name: str(p.name, 120), email: str(p.email, 160), phone: str(p.phone, 40), tagged: !!p.tagged, source: 'crm' };
          else {
            partnerResult = await createPartner(store.dir, p.create, requestId ?? txId);
            if (!partnerResult.contact) throw Object.assign(err(422, 'Not saved: the JV partner could not be created.'), { fields: { jvPartner: partnerResult.detail } });
            const c = partnerResult.contact; partner = { contactId: c.id, name: c.name, email: c.email, phone: c.phone, tagged: (c.tags ?? []).includes(jvTag()), source: partnerResult.status };
          }
        }
        const prop = propertyId ? store.get('properties', propertyId) : propertyFor({ address: [rec.address, rec.city].filter(Boolean).join(', '), zip: rec.zip, lon: rec.lon, lat: rec.lat, details: { propertyType: rec.propertyType, beds: rec.beds, baths: rec.baths, sqft: rec.sqft }, sources: [{ kind: 'deal', id: `TX:${txId}`, label: 'RG closing' }] }, by);
        const lesson = (v) => ({ choice: v.choice, other: v.choice === OTHER ? v.other : null });
        const sheetPrev = sheet ? Object.fromEntries(['address', 'zip', 'propertyType', 'beds', 'baths', 'sqft', 'tier', 'contractDate', 'closeDate', 'contractPrice', 'assignmentFee', 'leadSource'].map((k2) => [k2, sheet[k2] ?? null]).concat([['dispoPrice', sheet.askingPrice ?? null]])) : undefined;
        const out = upsertDeal({
          transactionId: txId, address: rec.address, city: rec.city, zip: rec.zip, lon: rec.lon, lat: rec.lat, status: 'closed', propertyType: rec.propertyType, beds: rec.beds, baths: rec.baths, sqft: rec.sqft, tier: rec.tier,
          contractDate: rec.contractDate, closeDate: rec.closeDate, contractPrice: rec.contractPrice, dispoPrice: rec.dispoPrice, assignmentFee: rec.assignmentFee, leadSource: rec.leadSource,
          classification: rec.classification, jvPartner: partner, jvPartnerFee: rec.classification === 'jv' ? rec.jvPartnerFee : null,
          lessons: { worked: lesson(rec.worked), differently: lesson(rec.differently) }, whyItWorked: lessonText(rec.worked), doDifferently: lessonText(rec.differently),
          propertyId: prop?.id, dealId: sheet?.id, crmOpportunityId: crmDeal?.id ?? prev?.crmOpportunityId, crmPropertyId: crmDeal?.crmPropertyId ?? prev?.crmPropertyId,
          transactionSource: prev ? undefined : crmDeal ? 'crm' : sheet ? 'deal-sheet' : 'manual', locationSource: str(r.locationSource, 20),
          note: `Closing form · evidence: ${rec.evidence}`, where: str(b.where, 60) ?? 'deal-map/closing-form', previous: sheetPrev,
        }, by, prev?.source ?? (crmDeal ? 'crm' : 'manual'));
        let deal = out.rec;
        if (requestId || (rec.classification === 'standard' && deal.jvPartnerFee != null)) deal = store.put('deals', { ...deal, ...(requestId ? { requestId } : {}), ...(rec.classification === 'standard' ? { jvPartnerFee: null } : {}) }, by, 'request');
        for (const p of staged) store.put('photos', { ...p, for: `deal:${txId}`, stagedAs: p.for }, by, 'attach');
        for (const p of chosen) if (!(p.alsoFor ?? []).includes(`deal:${txId}`)) store.put('photos', { ...p, alsoFor: [...(p.alsoFor ?? []), `deal:${txId}`] }, by, 'attach');
        if (!deal.coverPhotoId) { const first = [...onDeal, ...staged, ...chosen][0]; if (first) deal = store.put('deals', { ...deal, coverPhotoId: first.id }, by, 'cover'); }
        if (b.confirm && !deal.verified) {
          const facts = { status: 'closed', closeDate: deal.closeDate, contractDate: deal.contractDate, daysToClose: deal.daysToClose ?? null, contractPrice: deal.contractPrice, dispoPrice: deal.dispoPrice, assignmentFee: deal.assignmentFee };
          deal = store.put('deals', withHistory({ ...deal, verified: true, closingStatus: 'confirmed', verifiedBy: by, verifiedAt: now(), verifyNote: rec.evidence, verifiedFacts: facts }, by, 'confirm-closing', facts, rec.evidence, 'deal-map/closing-form'), by, 'verify');
        }
        const crmSync = crmSyncDeal(store.dir, deal);
        deal = store.put('deals', { ...deal, crmSync: { ...crmSync, at: now() } }, by, 'crm-sync');
        return send(res, out.changed || staged.length ? 201 : 200, { deal, partner: partnerResult ? { status: partnerResult.status, detail: partnerResult.detail } : null, crmSync, propertyId: prop?.id ?? null }), true;
      }
      // ---- RG transactions (manual add / correct) and offers (manual log / status)
      if (a === 'deals' && req.method === 'POST' && id && (action === 'verify' || action === 'confirm' || action === 'unverify')) {
        let d = store.get('deals', id); if (!d) throw err(404, 'Transaction not found');
        needDealEditor(user);
        const b = await readJson(req, 16 * 1024);
        if (!str(b.note)) throw err(400, action !== 'unverify' ? 'Name the supporting evidence (e.g. settlement statement, title company email)' : 'Say why the confirmation is withdrawn');
        if (action !== 'unverify') {
          // The confirming user reviews or enters the close date and the financial fields; changes are recorded first.
          const edits = { closeDate: str(b.closeDate, 20) ?? undefined, contractPrice: num(b.contractPrice) ?? undefined, dispoPrice: num(b.dispoPrice) ?? undefined, assignmentFee: num(b.assignmentFee) ?? undefined };
          for (const k2 of Object.keys(edits)) if (edits[k2] === undefined || JSON.stringify(edits[k2]) === JSON.stringify(d[k2])) delete edits[k2];
          if (Object.keys(edits).length) d = upsertDeal({ ...edits, transactionId: id, note: `Entered while confirming the closing: ${str(b.note, 300)}`, where: str(b.where, 60) ?? 'confirm-closing', previous: b.previous }, by, d.source).rec;
          // A correction record for a deal-sheet deal holds only what staff changed; the client sends the facts
          // the approver is looking at, and they are recorded with the verification.
          const facts = { status: d.status ?? str(b.facts?.status, 20), closeDate: d.closeDate ?? str(b.facts?.closeDate, 20), contractPrice: d.contractPrice ?? num(b.facts?.contractPrice), dispoPrice: d.dispoPrice ?? num(b.facts?.dispoPrice) };
          if (facts.status !== 'closed') throw err(400, 'Only a closed transaction can be verified');
          if (!facts.closeDate || facts.contractPrice == null) throw err(400, 'Add the close date and the contract price before verifying');
          if (d.verified) return send(res, 200, d), true;
          Object.assign(facts, { assignmentFee: d.assignmentFee ?? num(b.facts?.assignmentFee) });
          return send(res, 200, store.put('deals', withHistory({ ...d, verified: true, closingStatus: 'confirmed', verifiedBy: by, verifiedAt: now(), verifyNote: str(b.note, 500), verifiedFacts: facts }, by, 'confirm-closing', facts, str(b.note, 500), str(b.where, 60)), by, 'verify')), true;
        }
        return send(res, 200, store.put('deals', withHistory({ ...d, verified: false, closingStatus: d.status === 'closed' ? 'pending' : null, verifiedBy: null, verifiedAt: null }, by, 'unverify', {}, str(b.note, 500), str(b.where, 60)), by, 'unverify')), true;
      }
      if (a === 'deals' && req.method === 'POST') {
        const b = await readJson(req, 64 * 1024);
        const txId = id ?? b.transactionId;
        const prev = txId ? store.get('deals', txId) : null;
        if (prev || b.dealId) {
          // Changing an existing deal (or the deal sheet's record of one) is an admin / dispositions-manager action.
          needDealEditor(user);
          if (!str(b.note)) throw err(400, 'Give the reason or source for this change');
        } else if (!str(b.leadSource)) throw err(400, `Answer the lead source (choose “${LEAD_UNKNOWN}” if it is not known)`);
        const out = upsertDeal({ ...b, transactionId: txId }, by, 'manual');
        return send(res, 200, out.rec), true;
      }
      if (a === 'offers' && req.method === 'POST' && id && action === 'sync') {
        const o = store.get('offers', id); if (!o) throw err(404, 'Offer not found');
        return send(res, 200, await syncRow('offers', o)), true; // the sheet row is matched by ID, so a retry never duplicates it
      }
      if (a === 'offers' && req.method === 'POST') { const b = await readJson(req, 64 * 1024); let out = upsertOffer({ ...b, offerId: id ?? b.offerId }, by, 'staff'); if (out.changed) out = { rec: await syncRow('offers', out.rec) }; return send(res, 200, out.rec), true; }
      if (a === 'estimates' && req.method === 'POST') { const b = await readJson(req, 128 * 1024); let out = insertEstimate(b, by, 'staff'); if (out.changed) out = { rec: await syncRow('estimates', out.rec) }; return send(res, 200, out.rec), true; }

      // ---- neighborhoods: staff confirm and draw; bands go through /api/ranges (scope neighborhood)
      if (a === 'neighborhoods' && req.method === 'POST') {
        const b = await readJson(req, 256 * 1024);
        const nid = id ?? store.newId('NBH');
        const ring = Array.isArray(b.polygon) ? b.polygon.map((pt) => [num(pt?.[0]), num(pt?.[1])]).filter((pt) => pt[0] != null && pt[1] != null) : null;
        if (!str(b.name)) throw err(400, 'Name the neighborhood');
        if (!ring || ring.length < 3) throw err(400, 'Draw a boundary with at least three points');
        const prev = store.get('neighborhoods', nid);
        // A boundary becomes active for pricing only after an approver reviews it; an edit to an active
        // boundary by anyone else sends it back to candidate.
        const wantActive = b.status === 'active';
        const unchangedActive = prev?.status === 'active' && JSON.stringify(prev.polygon) === JSON.stringify(ring);
        if (wantActive && !isApprover(by) && !unchangedActive) throw err(403, 'An approver must review a neighborhood boundary before it becomes active for pricing. Save it as a candidate.');
        const status = wantActive ? 'active' : 'candidate';
        const rec = withHistory({ ...(prev ?? { id: nid, createdAt: now(), createdBy: by }), name: str(b.name, 80), zip: str(b.zip, 10), polygon: ring, status, boundarySource: str(b.boundarySource, 200) ?? prev?.boundarySource ?? 'Drawn by staff', boundaryVersion: str(b.boundaryVersion, 60) ?? prev?.boundaryVersion ?? now().slice(0, 10), reviewedBy: status === 'active' ? (unchangedActive && !isApprover(by) ? prev.reviewedBy ?? null : by) : null, ...(prev?.original ? { boundaryReview: status === 'active' ? 'approved' : prev.polygon && JSON.stringify(prev.polygon) !== JSON.stringify(ring) ? 'edited' : prev.boundaryReview ?? 'needs-review', ...(prev.polygon && JSON.stringify(prev.polygon) !== JSON.stringify(ring) ? { boundaryEditedBy: by, boundaryEditedAt: now() } : {}) } : {}), updatedAt: now() }, by, prev ? 'edit' : 'create', { status }, str(b.note, 500));
        return send(res, 200, store.put('neighborhoods', rec, by)), true;
      }
      // ---- seller offer proofs: draft, exact proof, then test or (once approved and connected) seller delivery
      if (a === 'offerproofs' && req.method === 'GET' && !id) {
        const pid = url.searchParams.get('propertyId');
        return send(res, 200, { delivery: proofDelivery(by), timeZones: TIME_ZONES, costs: COSTS, notices: { preliminary: PRELIM_NOTICE, agreement: AGREEMENT_NOTICE }, proofs: store.list('offerproofs').filter((x) => !pid || x.propertyId === pid).sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)).map(offerProofView) }), true;
      }
      if (a === 'offerproofs' && req.method === 'POST' && (!id || !action)) {
        const b = await readJson(req, 32 * 1024);
        const prop = store.get('properties', str(b.propertyId, 80) ?? ''); if (!prop) throw err(404, 'Save the property first: proofs belong to a saved property.');
        const prev = id ? store.get('offerproofs', id) : null; if (id && !prev) throw err(404, 'Proof not found');
        if (prev?.status === 'sent') throw err(409, 'This proof was sent to the seller and cannot change. Start a new proof.');
        const clean = cleanProof(b, prop);
        const rec = withHistory({ ...(prev ?? { id: store.newId('OPF'), createdAt: now(), createdBy: by, sends: [] }), ...clean, status: 'draft', updatedAt: now(), updatedBy: by }, by, prev ? 'edit' : 'create', { kind: clean.kind, channel: clean.channel, amount: clean.amount, low: clean.low, high: clean.high }, null, 'offer-proof');
        return send(res, prev ? 200 : 201, offerProofView(store.put('offerproofs', rec, by, 'draft'))), true;
      }
      if (a === 'offerproofs' && req.method === 'POST' && id && action === 'send') {
        const pr = store.get('offerproofs', id); if (!pr) throw err(404, 'Proof not found');
        const b = await readJson(req, 4096); const mode = b.mode === 'seller' ? 'seller' : 'test';
        const prop = store.get('properties', pr.propertyId); if (!prop) throw err(404, 'Property not found');
        const fresh = cleanProof(pr, prop); // re-checked at send time (a deadline can pass)
        const r = renderProof(fresh); const em = emailStatus();
        let result;
        if (mode === 'seller') {
          if (!offerTemplatesApproved) throw err(409, 'Offer templates are pending RG approval, so nothing can go to a seller yet. Send a test to yourself or keep the draft proof.');
          if (pr.channel === 'sms') throw err(409, 'SMS is not connected yet. Use email, or keep the SMS as a draft proof.');
          if (!em.configured || em.fixture) throw err(409, 'Email is not connected to a live provider, so nothing can go to a seller yet.');
          if (pr.status === 'sent') return send(res, 200, offerProofView(pr)), true;
          result = await sendEmail(store.dir, { to: pr.recipient.email, subject: r.email.subject, html: r.email.html, text: r.email.text });
        } else if (pr.channel === 'sms') {
          result = { status: 'not-configured', providerId: null, detail: 'SMS is not connected. The exact SMS is saved with this proof; nothing was sent.' };
        } else {
          const banner = `TEST PROOF for ${pr.recipient.name} <${pr.recipient.email}>. Not sent to the seller. Template ${TEMPLATE_VERSION}${offerTemplatesApproved ? '' : ' (pending RG approval)'}.`;
          result = await sendEmail(store.dir, { to: by, subject: `[TEST PROOF] ${r.email.subject}`, html: `<p style="background:#eef2ff;border:1px solid #c7d2fe;padding:8px 10px"><strong>${banner.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])}</strong></p>${r.email.html}`, text: `${banner}\n\n${r.email.text}` });
        }
        const went = result.status === 'accepted' || result.status === 'delivered';
        const sendRec = { at: now(), by, mode, channel: pr.channel, to: mode === 'seller' ? pr.recipient.email : pr.channel === 'sms' ? pr.recipient.phone : by, status: result.status, detail: result.detail ?? null, providerId: result.providerId ?? null, subject: r.email.subject, text: pr.channel === 'sms' ? r.sms.text : r.email.text };
        let rec = withHistory({ ...pr, ...fresh, sends: [...(pr.sends ?? []), sendRec], status: mode === 'seller' && went ? 'sent' : pr.status, ...(mode === 'seller' && went ? { sentAt: now(), sentBy: by } : {}), updatedAt: now() }, by, mode === 'seller' ? 'send-seller' : 'send-test', { status: result.status, channel: pr.channel }, null, 'offer-proof');
        if (mode === 'seller' && went && pr.kind === 'formal') {
          const o = upsertOffer({ status: 'sent', amount: pr.amount, address: prop.address?.split(',')[0] ?? null, zip: prop.zip, lon: prop.lon, lat: prop.lat, propertyId: prop.id, channel: 'email', note: `Formal Offer Letter ${pr.id} emailed to ${pr.recipient.name}; respond by ${pr.deadline?.text}.` }, by, 'offer-letter').rec;
          rec = { ...rec, offerId: o.id };
        }
        rec = store.put('offerproofs', rec, by, mode === 'seller' ? 'send' : 'test');
        store.put('properties', withHistory({ ...prop, updatedAt: now() }, by, 'offer-proof', { proofId: pr.id, kind: pr.kind, mode, status: result.status }, null, 'offer-proof'), by);
        return send(res, 200, { ...offerProofView(rec), result: sendRec }), true;
      }

      // ---- Seller Proof Map cards (per verified closing), the shared public feed and its preview
      if (a === 'proofcards' && req.method === 'GET' && !id) {
        const cards = store.list('proofcards');
        const deals = eligibleDeals(store, liveDeals()).map((d) => { const c = cards.find((x) => x.id === cardIdFor(d.txId)) ?? null; return { ...d, cardId: cardIdFor(d.txId), suggestedLabel: suggestLabel(d.address, d.city), status: cardStatus(c), card: c }; });
        const orphans = cards.filter((c) => c.published && !deals.some((d) => d.cardId === c.id));
        return send(res, 200, { canPublish: !!roles(by).proofPublisher, publicFields: PUBLIC_FIELDS, feedPath: '/api/public/proof-feed', deals, orphans, feed: buildFeed(cards) }), true;
      }
      if (a === 'proofcards' && req.method === 'POST' && id) {
        const b = await readJson(req, 64 * 1024);
        if (action === 'preview') return send(res, 200, proofPreview(id, b.draft ?? null)), true;
        const act = !action ? 'save' : action;
        if (!['save', 'publish', 'unpublish'].includes(act)) throw err(404, 'Not found');
        const rec = proofCardAction(act, { ...b, cardId: id }, by, null);
        return send(res, 200, { ...rec, status: cardStatus(rec) }), true;
      }

      // ---- Seller Deal Map placements (where the public map is embedded)
      if (a === 'placements' && req.method === 'GET' && !id) {
        const list = store.list('placements').map((pl) => ({ ...pl, mode: pl.mode ?? 'responsive', stats: placementStats(store, pl.id) })).sort((x, y) => Number(y.active) - Number(x.active) || x.name.localeCompare(y.name));
        const templates = store.list('placementtemplates').filter((t) => !t.deleted).sort((x, y) => x.name.localeCompare(y.name));
        return send(res, 200, { canEdit: !!roles(by).proofPublisher, kinds: PLACEMENT_KINDS, placements: list, templates }), true;
      }
      // Placement templates: named size + embed mode + CTA setups. A template has no page, embed URL or activity;
      // registering from one creates an ordinary placement (with its own id) that records which template it came from.
      if (a === 'placementtemplates' && req.method === 'GET' && !id) return send(res, 200, store.list('placementtemplates').filter((t) => !t.deleted).sort((x, y) => x.name.localeCompare(y.name))), true;
      if (a === 'placementtemplates' && req.method === 'POST') {
        needPublisher(by);
        const b = await readJson(req, 16 * 1024);
        const prev = id ? store.get('placementtemplates', id) : null; if (id && (!prev || prev.deleted)) throw err(404, 'Template not found');
        if (action === 'delete') return send(res, 200, store.put('placementtemplates', withHistory({ ...prev, deleted: true, updatedAt: now(), updatedBy: by }, by, 'delete'), by, 'delete')), true;
        if (action) throw err(404, 'Not found');
        const { value, fields } = cleanTemplate(b);
        const clash = store.list('placementtemplates').find((t) => !t.deleted && t.id !== prev?.id && t.name.toLowerCase() === value.name.toLowerCase());
        if (clash && !fields.name) fields.name = `A template named “${clash.name}” already exists. Choose another name, or update that template.`;
        if (Object.keys(fields).length) throw Object.assign(err(clash && Object.keys(fields).length === 1 ? 409 : 422, clash && Object.keys(fields).length === 1 ? fields.name : 'Not saved: fix the highlighted fields.'), { fields });
        const rec = prev
          ? store.put('placementtemplates', withHistory({ ...prev, ...value, updatedAt: now(), updatedBy: by }, by, 'edit'), by, 'edit')
          : store.insert('placementtemplates', withHistory({ id: `PLT-${crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8)}`, ...value, fromPlacement: /^PLC-/.test(String(b.fromPlacement ?? '')) ? String(b.fromPlacement) : null, createdAt: now(), createdBy: by, updatedAt: now(), updatedBy: by }, by, 'create', { name: value.name }), by);
        return send(res, prev ? 200 : 201, rec), true;
      }
      if (a === 'placements' && req.method === 'POST') {
        needPublisher(by);
        const b = await readJson(req, 16 * 1024);
        const prev = id ? store.get('placements', id) : null; if (id && !prev) throw err(404, 'Placement not found');
        if (action === 'active') {
          const active = !!b.active; if (prev.active === active) return send(res, 200, { ...prev, stats: placementStats(store, prev.id) }), true;
          const rec = store.put('placements', withHistory({ ...prev, active, updatedAt: now(), updatedBy: by }, by, active ? 'activate' : 'deactivate', {}, str(b.reason, 300)), by, active ? 'activate' : 'deactivate');
          return send(res, 200, { ...rec, stats: placementStats(store, rec.id) }), true;
        }
        if (action) throw err(404, 'Not found');
        const { value, fields, changed } = cleanPlacement(b, prev);
        // Duplicate: a new placement copied from another. It must go on a different page than the original.
        const source = !prev && b.duplicateOf ? store.get('placements', String(b.duplicateOf)) : null;
        if (!prev && b.duplicateOf && !source) throw err(404, 'The placement being duplicated was not found');
        if (source && !fields.pageUrl && normalizePageUrl(value.pageUrl) === normalizePageUrl(source.pageUrl)) fields.pageUrl = `This is the same page as “${source.name}”. A duplicate needs a different page URL; to change the original, edit it instead.`;
        const template = !prev && b.fromTemplate ? store.get('placementtemplates', String(b.fromTemplate)) : null;
        if (Object.keys(fields).length) throw Object.assign(err(422, 'Not saved: fix the highlighted fields.'), { fields });
        if (prev && !changed.length) return send(res, 200, { ...prev, stats: placementStats(store, prev.id) }), true;
        const rec = prev
          ? store.put('placements', withHistory({ ...prev, ...value, updatedAt: now(), updatedBy: by }, by, 'edit', Object.fromEntries(changed.map((k2) => [k2, { from: k2 === 'cta' ? JSON.stringify(prev.cta) : prev[k2], to: k2 === 'cta' ? JSON.stringify(value.cta) : value[k2] }]))), by, 'edit')
          : store.insert('placements', withHistory({ id: `PLC-${crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8)}`, ...value, active: true, duplicateOf: source?.id ?? null, fromTemplate: template && !template.deleted ? template.id : null, createdAt: now(), createdBy: by, updatedAt: now(), updatedBy: by, lastSeenAt: null }, by, 'create', { name: value.name, kind: value.kind, ...(source ? { duplicateOf: source.id } : {}), ...(template ? { fromTemplate: template.id, template: template.name } : {}) }), by);
        return send(res, prev ? 200 : 201, { ...rec, stats: placementStats(store, rec.id) }), true;
      }

      // ---- seller-proof maps (earlier whole-map format): staff build; publish is explicit and approver-only
      if (a === 'proofmaps' && req.method === 'POST') {
        const b = await readJson(req, 256 * 1024);
        const mid = id ?? store.newId('PRF');
        const prev = store.get('proofmaps', mid);
        if (action === 'publish' || action === 'unpublish') {
          if (!prev) throw err(404, 'Not found'); needApprover(user);
          if (action === 'unpublish') return send(res, 200, store.put('proofmaps', withHistory({ ...prev, published: null, publishedAt: null }, by, 'unpublish'), by)), true;
          if (!prev.draft?.items?.length) throw err(400, 'Nothing approved to publish');
          return send(res, 200, store.put('proofmaps', withHistory({ ...prev, published: prev.draft, publishedAt: now(), publishedBy: by }, by, 'publish', { items: prev.draft.items.length }), by)), true;
        }
        const items = Array.isArray(b.items) ? b.items : [];
        // The client sends only approved public fields; the server re-checks the allow-list.
        const PUBLIC = ['ref', 'lon', 'lat', 'area', 'zip', 'propertyType', 'beds', 'baths', 'closedMonth', 'headline', 'photos'];
        const clean = items.slice(0, 60).map((it) => Object.fromEntries(Object.entries(it).filter(([k2]) => PUBLIC.includes(k2))));
        if (clean.some((it) => /\d+\s+\w+\s+(st|ave|dr|rd|ln|blvd|ct|cir|pl|way)\b/i.test(JSON.stringify(it)))) throw err(400, 'Public fields look like they contain a street address');
        const draft = { title: str(b.title, 120) || 'Homes RG has bought', cta: { label: 'Get My Offer', url: funnelUrl || null }, items: clean, updatedAt: now() };
        return send(res, 200, store.put('proofmaps', withHistory({ ...(prev ?? { id: mid, createdAt: now(), createdBy: by, published: null }), draft }, by, prev ? 'edit' : 'create', { items: clean.length }), by)), true;
      }
      throw err(404, 'Not found');
    } catch (e) {
      if (e.status) { send(res, e.status, { error: e.message, ...(e.fields ? { fields: e.fields } : {}) }); return true; }
      console.error(e); send(res, 500, { error: 'Server error' }); return true;
    }
  };
}
