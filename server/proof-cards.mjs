// Seller Proof Map cards: one public card per verified RG closing, built by authorized staff and published to a shared
// feed that the separate public map project reads (GET /api/public/proof-feed). Plain ESM, no dependencies.
//
// A card has two separate field sets:
//   draft      what staff are editing (area label, approved photos, optional approved seller review, optional approved
//              price). Saving a draft never changes what the public sees.
//   published  the public card, built from the draft by publish() with only the allow-listed public fields. It
//              changes only on Publish and disappears on Unpublish. The card id (CARD-<transaction id>) never changes,
//              so a republished edit replaces the same feed entry.
// The internal deal (address, exact location, contract/dispo/assignment figures, notes) is never copied into a card.
// The public pin is an approximation computed by the server from the deal location; staff cannot place it exactly.

export const FEED_NAME = 'rg-seller-proof';
export const FEED_VERSION = 1;
/** Every field a published card can contain. Nothing else reaches the feed. */
export const PUBLIC_FIELDS = ['id', 'label', 'lon', 'lat', 'approximate', 'closed', 'closedLabel', 'photos', 'review', 'price', 'updatedAt'];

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
    const pick = (k) => (t[k] ?? d[k] ?? null);
    return {
      txId: t.id, dealId: t.dealId ?? null, address: pick('address'), city: pick('city'), zip: pick('zip'), lon: pick('lon'), lat: pick('lat'),
      closeDate: t.closeDate ?? t.verifiedFacts?.closeDate ?? d.closeDate ?? null, propertyType: pick('propertyType'), contractPrice: pick('contractPrice'),
      verifiedAt: t.verifiedAt ?? null, verifiedBy: t.verifiedBy ?? null,
      photos: store.list('photos').filter((p) => p.for === `deal:${t.id}` && ['image/jpeg', 'image/png', 'image/webp'].includes(p.type)).map((p) => ({ id: p.id, at: p.at })),
    };
  });
}

const monthLabel = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Normalize a draft from staff. Only the deal's own photos can be approved. */
export function cleanDraft(b, deal) {
  const label = s(b?.label, 80);
  const own = new Set(deal.photos.map((p) => p.id));
  const photoIds = Array.isArray(b?.photoIds) ? [...new Set(b.photoIds.map(String))].filter((id) => own.has(id)).slice(0, 6) : [];
  const rv = b?.review ?? {};
  const review = s(rv.text, 600) ? { text: s(rv.text, 600), attribution: s(rv.attribution, 60), approved: !!rv.approved } : null;
  if (review && (CONTACT.test(review.text) || CONTACT.test(review.attribution))) throw bad('The seller review cannot contain links, emails or phone numbers.');
  const pr = b?.price ?? {};
  const mode = ['exact', 'range'].includes(pr.mode) ? pr.mode : 'hidden';
  const price = { mode, amount: mode === 'exact' ? money(pr.amount) : null, low: mode === 'range' ? money(pr.low) : null, high: mode === 'range' ? money(pr.high) : null, approved: mode !== 'hidden' && !!pr.approved };
  if (mode === 'exact' && price.amount == null) throw bad('Enter the public price, or keep the price hidden.');
  if (mode === 'range' && (price.low == null || price.high == null || price.low > price.high)) throw bad('Enter a public price range (low ≤ high), or keep the price hidden.');
  return { label, photoIds, review, price };
}

/** What a draft would publish: the public card, or the reasons it cannot be published yet. */
export function project(card, deal, at) {
  const problems = [];
  const d = card.draft ?? {};
  const labelProblem = checkLabel(d.label, deal?.address); if (labelProblem) problems.push(labelProblem);
  if (!deal) problems.push('The closing is no longer verified, so it cannot be on the public map.');
  if (deal && (deal.lon == null || deal.lat == null)) problems.push('The closing has no map location.');
  const closed = deal?.closeDate && /^\d{4}-\d{2}/.test(deal.closeDate) ? deal.closeDate.slice(0, 7) : null;
  if (deal && !closed) problems.push('The closing has no close date, so the closing month is unknown.');
  if (problems.length) return { card: null, problems };
  const pin = approxPin(deal.lon, deal.lat, card.id);
  const pub = {
    id: card.id, label: d.label, lon: pin.lon, lat: pin.lat, approximate: true, closed, closedLabel: monthLabel(closed),
    photos: (d.photoIds ?? []).map((pid) => ({ id: pid, url: `/api/public/proof-photos/${encodeURIComponent(pid)}`, alt: `Home RG bought, ${d.label}` })),
    review: d.review?.approved ? { text: d.review.text, attribution: d.review.attribution || null } : null,
    price: d.price?.approved && d.price.mode === 'exact' ? { kind: 'exact', text: `Purchased for ${usd(d.price.amount)}` }
      : d.price?.approved && d.price.mode === 'range' ? { kind: 'range', text: `Purchased for ${usd(d.price.low)}–${usd(d.price.high)}` } : null,
    updatedAt: at,
  };
  return { card: Object.fromEntries(PUBLIC_FIELDS.map((k) => [k, pub[k]])), problems: [] };
}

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
