// Seller Proof Map cards: one public card per verified RG closing, built by authorized staff and published to a shared
// feed that the separate public map project reads (GET /api/public/proof-feed). Plain ESM, no dependencies.
//
// A card has two separate field sets:
//   draft      what staff are editing: how the address shows (Area Only, Masked Address, or Full Address with explicit
//              approval), which facts show (type, beds and baths, square footage, rehab level), the closing date (month,
//              or the full date with approval), approved photos, an approved seller review, and an approved price with
//              its basis (RG purchase price or Sold price). Saving a draft never changes what the public sees.
//   published  the public card, built from the draft by publish() with only the allow-listed public fields. It
//              changes only on Publish and disappears on Unpublish. The card id (CARD-<transaction id>) never changes,
//              so a republished edit replaces the same feed entry.
// The internal deal (address, exact location, recorded contract/dispo/assignment figures, notes) is never copied into a
// card. The public label is built here: the house number reaches the feed only with an approved Full Address. Off or
// empty fields are left out of the card entirely.
// The public pin is an approximation computed by the server from the deal location; staff cannot place it exactly.

export const FEED_NAME = 'rg-seller-proof';
export const FEED_VERSION = 2;
/** Every field a published card can contain. Nothing else reaches the feed. */
export const PUBLIC_FIELDS = ['id', 'label', 'labelKind', 'lon', 'lat', 'approximate', 'closed', 'closedLabel', 'facts', 'photos', 'review', 'price', 'updatedAt'];

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
const s = (v, max) => (v == null ? '' : String(v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max));
const money = (v) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) && n > 0 && n < 1e8 ? Math.round(n) : null; };
const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const STREET = '(st|street|ave|avenue|dr|drive|rd|road|ln|lane|blvd|boulevard|ct|court|cir|circle|pl|place|way|pkwy|parkway|cv|cove|ter|terrace|trl|trail|hwy|highway|loop|row|sq)';
const CONTACT = /https?:\/\/|www\.|[\w.+-]+@[\w-]+\.[\w.-]+|\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/i;

export const cardIdFor = (txId) => `CARD-${txId}`;
const hash01 = (text) => { let x = 2166136261; for (const ch of text) { x ^= ch.charCodeAt(0); x = Math.imul(x, 16777619); } return (x >>> 0) / 4294967296; };
const metres = (a, b) => { const R = 6371000, r = Math.PI / 180; const dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r; const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };

/** A stable approximate pin: inside a ~600 m grid cell around the home, never within ~150 m of it. Same card → same pin. */
export function approxPin(lon, lat, cardId) {
  const cell = 0.006;
  let aLon = Math.floor(lon / cell) * cell + cell * (0.15 + 0.7 * hash01(`${cardId}|lon`));
  let aLat = Math.floor(lat / cell) * cell + cell * (0.15 + 0.7 * hash01(`${cardId}|lat`));
  if (metres([lon, lat], [aLon, aLat]) < 150) aLat += (aLat >= lat ? 1 : -1) * 0.002;
  return { lon: Math.round(aLon * 1e4) / 1e4, lat: Math.round(aLat * 1e4) / 1e4 };
}

/** The suggested public label: street name and city, no house number ("Slayton Ave area, Jackson"). */
export function suggestLabel(address, city) {
  const first = String(address ?? '').split(',')[0].trim();
  const street = first.replace(/^\d+[a-z]?\s+/i, '').trim();
  return [street ? `${street} area` : null, city || null].filter(Boolean).join(', ');
}
/** An area label or partial address is public only if it cannot be read as the home's exact address. */
export function checkLabel(label, address) {
  if (!label) return 'Enter the area label or partial address shown on the card.';
  if (CONTACT.test(label)) return 'The label cannot contain links, emails or phone numbers.';
  const house = String(address ?? '').split(',')[0].trim().match(/^(\d+)/)?.[1];
  const m = label.match(new RegExp(`\\b(\\d+)\\s+(?:(block)\\s+of\\s+)?[a-z]`, 'i'));
  if (m && !(m[2] && /00$/.test(m[1]))) return 'Use an area or a block (for example “1200 block of Plantation Blvd”), not a house number.';
  if (house && new RegExp(`\\b${house}\\b`).test(label) && !/block of/i.test(label)) return 'The label contains this home’s house number.';
  if (new RegExp(`\\b\\d+\\s+\\w+\\s+${STREET}\\b`, 'i').test(label) && !/block of/i.test(label)) return 'The label looks like a full street address.';
  return null;
}

/** Verified RG closings that can have a public card, with the internal facts staff need to build it. */
export function eligibleDeals(store, liveDeals) {
  const sheet = new Map((liveDeals ?? []).map((d) => [d.id, d]));
  return store.list('deals').filter((t) => t.verified && (t.status ?? 'closed') === 'closed').map((t) => {
    const d = (t.dealId && sheet.get(t.dealId)) || {};
    const pick = (k) => (t[k] ?? t.verifiedFacts?.[k] ?? d[k] ?? null);
    return {
      txId: t.id, dealId: t.dealId ?? null, address: pick('address'), city: pick('city'), zip: pick('zip'), lon: pick('lon'), lat: pick('lat'),
      closeDate: t.closeDate ?? t.verifiedFacts?.closeDate ?? d.closeDate ?? null,
      propertyType: pick('propertyType'), beds: pick('beds'), baths: pick('baths'), sqft: pick('sqft'), tier: pick('tier'),
      // Recorded amounts (internal). Only an approved display value ever reaches a public card.
      contractPrice: pick('contractPrice'), dispoPrice: t.dispoPrice ?? t.verifiedFacts?.dispoPrice ?? null,
      verifiedAt: t.verifiedAt ?? null, verifiedBy: t.verifiedBy ?? null,
      photos: store.list('photos').filter((p) => (p.for === `deal:${t.id}` || (p.alsoFor ?? []).includes(`deal:${t.id}`)) && ['image/jpeg', 'image/png', 'image/webp'].includes(p.type)).map((p) => ({ id: p.id, at: p.at })),
    };
  });
}

const monthLabel = (ym) => new Date(`${ym.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dateLabel = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const TYPE_LABEL = { sfh: 'Single-family home', sfr: 'Single-family home', 'single family': 'Single-family home', 'single-family': 'Single-family home', duplex: 'Duplex', triplex: 'Triplex', fourplex: 'Fourplex', quadplex: 'Fourplex', mfh: 'Multifamily', multifamily: 'Multifamily', condo: 'Condo', townhouse: 'Townhouse', mobile: 'Mobile home', land: 'Land', lot: 'Land' };
export const typeLabel = (t) => { const k = String(t ?? '').trim().toLowerCase(); return k ? TYPE_LABEL[k] ?? k.replace(/\b\w/g, (c) => c.toUpperCase()) : null; };
const REHAB_LABEL = { light: 'Light rehab', medium: 'Medium rehab', heavy: 'Heavy rehab' };
/** What staff can choose to show, and the defaults for a new card. Price stays hidden and the address is area-only. */
export const SHOW_FIELDS = ['propertyType', 'bedsBaths', 'sqft', 'rehab', 'photos', 'review'];
const SHOW_DEFAULT = { propertyType: true, bedsBaths: true, sqft: true, rehab: false, photos: true, review: true };
export const PRICE_BASIS = { purchase: { label: 'RG purchase price', from: 'contractPrice', source: 'RG contract price on the confirmed closing' }, sold: { label: 'Sold price', from: 'dispoPrice', source: 'Final sale (dispo) price on the confirmed closing' } };

/** "1264 Plantation Blvd" → "12•• Plantation Blvd": keeps the leading half of the house number, hides the ending digits. */
export function maskAddress(address) {
  const first = String(address ?? '').split(',')[0].trim();
  const m = first.match(/^(\d+)([a-z]?)\s+(.+)$/i); if (!m) return null;
  const n = m[1]; const keep = Math.floor(n.length / 2);
  return `${n.slice(0, keep)}${'•'.repeat(n.length - keep)} ${m[3]}`;
}
const streetLine = (address) => String(address ?? '').split(',')[0].trim();

/** Normalize a draft from staff (older drafts with only a label are read as Area only). Only the deal's own photos can be approved. */
export function cleanDraft(b, deal) {
  const a = b?.address ?? {};
  const mode = ['area', 'masked', 'full'].includes(a.mode) ? a.mode : 'area';
  const address = { mode, area: s(a.area ?? b?.label, 80), fullApproved: mode === 'full' && !!a.fullApproved };
  const sh = b?.show ?? {};
  const show = Object.fromEntries(SHOW_FIELDS.map((k) => [k, typeof sh[k] === 'boolean' ? sh[k] : SHOW_DEFAULT[k]]));
  const cl = b?.closing ?? {};
  const closing = { mode: ['off', 'month', 'date'].includes(cl.mode) ? cl.mode : 'month', dateApproved: cl.mode === 'date' && !!cl.dateApproved };
  const own = new Set(deal.photos.map((p) => p.id));
  const photoIds = Array.isArray(b?.photoIds) ? [...new Set(b.photoIds.map(String))].filter((id) => own.has(id)).slice(0, 6) : [];
  const rv = b?.review ?? {};
  const review = s(rv.text, 600) ? { text: s(rv.text, 600), attribution: s(rv.attribution, 60), approved: !!rv.approved } : null;
  if (review && (CONTACT.test(review.text) || CONTACT.test(review.attribution))) throw bad('The seller review cannot contain links, emails or phone numbers.');
  const pr = b?.price ?? {};
  const pm = ['exact', 'range'].includes(pr.mode) ? pr.mode : 'hidden';
  const basis = PRICE_BASIS[pr.basis] ? pr.basis : 'purchase';
  const price = { mode: pm, basis, amount: pm === 'exact' ? money(pr.amount) : null, low: pm === 'range' ? money(pr.low) : null, high: pm === 'range' ? money(pr.high) : null, approved: pm !== 'hidden' && !!pr.approved };
  if (pm === 'exact' && price.amount == null) throw bad('Enter the public price, or keep the price hidden.');
  if (pm === 'range' && (price.low == null || price.high == null || price.low > price.high)) throw bad('Enter a public price range (low ≤ high), or keep the price hidden.');
  return { address, show, closing, photoIds, review, price, label: address.area };
}

/** The public label, built here so the street number is never in the feed unless Full Address was approved. */
function publicLabel(d, deal, problems) {
  const city = deal?.city ? `, ${deal.city}` : '';
  const a = d.address ?? { mode: 'area', area: d.label };
  if (a.mode === 'full') {
    if (!a.fullApproved) { problems.push('Full Address needs explicit approval. Tick the approval box or choose Area Only or Masked Address.'); return null; }
    const line = streetLine(deal?.address); if (!line) { problems.push('The closing has no street address.'); return null; }
    return { label: `${line}${city}`, kind: 'full' };
  }
  if (a.mode === 'masked') {
    const m = maskAddress(deal?.address); if (!m) { problems.push('This address has no house number to mask. Use Area Only.'); return null; }
    return { label: `${m}${city}`, kind: 'masked' };
  }
  const p = checkLabel(a.area, deal?.address); if (p) { problems.push(p); return null; }
  return { label: a.area, kind: 'area' };
}

/** What a draft would publish: the public card, what it leaves out (and why), or the reasons it cannot be published yet. */
export function project(card, deal, at) {
  const problems = [];
  const d = cleanStored(card.draft);
  if (!deal) problems.push('The closing is no longer verified, so it cannot be on the public map.');
  const lab = deal ? publicLabel(d, deal, problems) : null;
  if (deal && (deal.lon == null || deal.lat == null)) problems.push('The closing has no map location.');
  const cd = deal?.closeDate && /^\d{4}-\d{2}/.test(deal.closeDate) ? deal.closeDate.slice(0, 10) : null;
  if (deal && d.closing.mode !== 'off' && !cd) problems.push('The closing has no close date. Turn the closing date off or record it on the closing.');
  if (d.closing.mode === 'date' && !d.closing.dateApproved) problems.push('The full closing date needs explicit approval, or show the month and year.');
  if (d.closing.mode === 'date' && cd && cd.length < 10) problems.push('Only the closing month is recorded, so the full date cannot be shown.');
  const pb = PRICE_BASIS[d.price.basis] ?? PRICE_BASIS.purchase;
  if (problems.length) return { card: null, problems, omitted: [] };

  const omitted = []; const off = (field, why) => omitted.push({ field, why });
  const facts = {};
  const tl = typeLabel(deal.propertyType);
  if (!d.show.propertyType) off('Property type', 'Turned off'); else if (!tl) off('Property type', 'Not recorded'); else facts.propertyType = tl;
  if (!d.show.bedsBaths) off('Beds and baths', 'Turned off'); else if (deal.beds == null && deal.baths == null) off('Beds and baths', 'Not recorded'); else { if (deal.beds != null) facts.beds = +deal.beds; if (deal.baths != null) facts.baths = +deal.baths; }
  if (!d.show.sqft) off('Square footage', 'Turned off'); else if (!deal.sqft) off('Square footage', 'Not recorded'); else facts.sqft = Math.round(+deal.sqft);
  const rl = REHAB_LABEL[deal.tier];
  if (!d.show.rehab) off('Rehab level', 'Turned off'); else if (!rl) off('Rehab level', 'Not recorded'); else facts.rehab = rl;
  let closed, closedLabel;
  if (d.closing.mode === 'off') off('Closing date', 'Turned off');
  else if (d.closing.mode === 'date') { closed = cd; closedLabel = dateLabel(cd); }
  else { closed = cd.slice(0, 7); closedLabel = monthLabel(cd); }
  let photos;
  if (!d.show.photos) off('Photos', 'Turned off'); else if (!d.photoIds.length) off('Photos', 'None approved'); else photos = d.photoIds.map((pid) => ({ id: pid, url: `/api/public/proof-photos/${encodeURIComponent(pid)}`, alt: `Home RG bought, ${lab.label}` }));
  let review;
  if (!d.show.review) off('Seller review', 'Turned off'); else if (!d.review) off('Seller review', 'None entered'); else if (!d.review.approved) off('Seller review', 'Not approved by the seller'); else review = { text: d.review.text, attribution: d.review.attribution || null };
  let price;
  if (d.price.mode === 'hidden') off('Price', 'Hidden');
  else if (!d.price.approved) off('Price', 'Not approved');
  else price = { kind: d.price.mode, basis: d.price.basis, label: pb.label, text: d.price.mode === 'exact' ? usd(d.price.amount) : `${usd(d.price.low)}–${usd(d.price.high)}` };
  const pin = approxPin(deal.lon, deal.lat, card.id);
  const pub = { id: card.id, label: lab.label, labelKind: lab.kind, lon: pin.lon, lat: pin.lat, approximate: true, closed, closedLabel, facts: Object.keys(facts).length ? facts : undefined, photos, review, price, updatedAt: at };
  // Off or empty fields are left out of the card entirely (not sent as null).
  return { card: Object.fromEntries(PUBLIC_FIELDS.filter((k) => pub[k] !== undefined && pub[k] !== null).map((k) => [k, pub[k]])), problems: [], omitted };
}
/** Stored drafts from before address modes and visibility controls. */
const cleanStored = (dr) => {
  const d = dr ?? {};
  return {
    address: d.address ?? { mode: 'area', area: d.label ?? '', fullApproved: false },
    show: { ...SHOW_DEFAULT, ...(d.show ?? {}) }, closing: d.closing ?? { mode: 'month', dateApproved: false },
    photoIds: d.photoIds ?? [], review: d.review ?? null, price: { basis: 'purchase', mode: 'hidden', ...(d.price ?? {}) }, label: d.label,
  };
};

/** The shared public feed: published cards only, approved fields only. */
export function buildFeed(cards) {
  const pub = cards.filter((c) => c.published).map((c) => c.published).sort((a, b) => String(b.closed).localeCompare(String(a.closed)) || a.id.localeCompare(b.id));
  const updatedAt = cards.map((c) => c.feedChangedAt).filter(Boolean).sort().pop() ?? null;
  return { feed: FEED_NAME, version: FEED_VERSION, updatedAt, count: pub.length, cards: pub };
}
/** Photo ids referenced by a published card (only these are served publicly). */
export const publicPhotoIds = (cards) => new Set(cards.flatMap((c) => (c.published?.photos ?? []).map((p) => p.id)));
/** Card status for staff. */
export function cardStatus(card) {
  if (!card) return 'not-started';
  if (!card.published) return card.everPublished ? 'unpublished' : 'draft';
  return card.draftUpdatedAt && card.publishedAt && card.draftUpdatedAt > card.publishedAt ? 'published-edits' : 'published';
}
