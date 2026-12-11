// Builds public/data/* from:
//   data/raw/zcta.geojson  – 2020 Census ZCTA boundaries (TIGERweb), real geometry
//   data/raw/streets.json  – real street locations sampled via Photon reverse geocoding (OSM)
//   data/pricing.json      – RG-approved ARV ranges, rehab tiers and map anchors
//   data/records/          – real property records: RG closings, comp packets (Atlas, USA Property
//                            Hunters, RG observations), geocode cache, verified Drive links
//
// Two datasets come out:
//   public/data/   DEMO: seeded sample comps and deals on real streets. Shipped as static files.
//   data/live/     LIVE: the real records plus formula-based Draft offer bands. Served only to
//                  signed-in users by server/index.mjs. Never copied into dist/.
import fs from 'node:fs';
import { readRecords, readPackets, rgQuery, packetQuery, SOURCES } from './records.mjs';
import { propertyKey, parseStreet, normZip } from './normalize.mjs';

const root = new URL('..', import.meta.url).pathname;
const read = (p) => JSON.parse(fs.readFileSync(root + p, 'utf8'));
const zcta = read('data/raw/zcta.geojson');
const streets = read('data/raw/streets.json');
const pricing = read('data/pricing.json');

let seed = 20261211;
const rand = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rint = (a, b) => Math.floor(a + rand() * (b - a + 1));
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const round = (v, step = 500) => Math.round(v / step) * step;
const TIERS = ['light', 'medium', 'heavy'];

// ---------- geometry helpers ----------
const polysOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
const inRing = ([x, y], ring) => { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; } return ins; };
const inPoly = (pt, poly) => inRing(pt, poly[0]) && !poly.slice(1).some((h) => inRing(pt, h));
const segDist = ([px, py], [ax, ay], [bx, by]) => { const dx = bx - ax, dy = by - ay; const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(px - (ax + t * dx), py - (ay + t * dy)); };
const ringArea = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2); };
function labelPoint(geom) {
  const poly = polysOf(geom).sort((a, b) => ringArea(b[0]) - ringArea(a[0]))[0];
  const xs = poly[0].map((c) => c[0]), ys = poly[0].map((c) => c[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let best = null, bestD = -1;
  for (let i = 1; i < 40; i++) for (let j = 1; j < 40; j++) {
    const p = [x0 + ((x1 - x0) * i) / 40, y0 + ((y1 - y0) * j) / 40];
    if (!inPoly(p, poly)) continue;
    let d = Infinity; for (const r of poly) for (let k = 0; k < r.length - 1; k++) d = Math.min(d, segDist(p, r[k], r[k + 1]));
    if (d > bestD) { bestD = d; best = p; }
  }
  return best.map((v) => +v.toFixed(5));
}
function bbox(geom) { const cs = polysOf(geom).flatMap((p) => p[0]); return [Math.min(...cs.map((c) => c[0])), Math.min(...cs.map((c) => c[1])), Math.max(...cs.map((c) => c[0])), Math.max(...cs.map((c) => c[1]))].map((v) => +v.toFixed(5)); }

// ---------- zones ----------
const zoneMeta = {};
for (const f of zcta.features) {
  const zip = f.properties.ZCTA5;
  const ap = pricing.approved[zip], rv = pricing.review[zip];
  zoneMeta[zip] = { zip, approved: !!ap, ...(ap || rv), geom: f.geometry };
}
// Hidden ARV ranges for review zones: only used to make plausible sample records; never shown as guidance.
const reviewArv = { '39201': [40000, 90000], '39216': [140000, 260000], '39217': [35000, 70000], '39210': [60000, 140000], '39272': [90000, 160000], '39208': [120000, 210000], '39232': [180000, 320000], '39157': [170000, 320000], '39110': [220000, 420000], '39056': [110000, 190000], '39047': [160000, 300000], '39042': [130000, 230000], '39218': [90000, 160000], '39170': [110000, 200000], '39154': [100000, 190000], '39073': [110000, 190000] };
const arvRange = (z) => (z.approved ? [z.arvMin, z.arvMax] : reviewArv[z.zip] || [80000, 160000]);

const byZip = {};
for (const s of streets) (byZip[s.zip] ||= []).push(s);

const usedAddr = new Set();
function placeOn(zip) {
  const pool = byZip[zip]; if (!pool?.length) return null;
  const z = zoneMeta[zip]; const polys = polysOf(z.geom);
  for (let tries = 0; tries < 30; tries++) {
    const s = pick(pool);
    const ang = rand() * Math.PI * 2, dist = 0.0001 + rand() * 0.0004; // ~10–50 m along/near the sampled street point
    const p = [s.lon + Math.cos(ang) * dist, s.lat + Math.sin(ang) * dist * 0.85];
    if (!polys.some((poly) => inPoly(p, poly))) continue;
    const num = rint(1, 58) * 100 + rint(0, 49) * 2 + (rand() < 0.5 ? 1 : 0);
    const address = `${num} ${s.street}`;
    if (usedAddr.has(address)) continue;
    usedAddr.add(address);
    return { address, street: s.street, city: s.city || 'Jackson', lon: +p[0].toFixed(6), lat: +p[1].toFixed(6) };
  }
  return null;
}
const tierPct = { light: [0.6, 0.7], medium: [0.47, 0.57], heavy: [0.3, 0.41] };
const homeShape = (arv) => { const sqft = round(arv > 150000 ? rint(1500, 2600) : rint(900, 1650), 10); const beds = sqft > 1900 ? rint(3, 4) : sqft < 1050 ? 2 : 3; const baths = beds >= 4 ? 2.5 : sqft > 1300 ? 2 : rand() < 0.6 ? 1 : 1.5; return { sqft, beds, baths, yearBuilt: arv > 150000 ? rint(1928, 2004) : rint(1942, 1985) }; };
const isoDate = (daysAgo) => new Date(Date.UTC(2026, 11, 1) - daysAgo * 864e5).toISOString().slice(0, 10);

// ---------- comps ----------
const comps = [];
let cid = 1;
for (const z of Object.values(zoneMeta)) {
  const [a, b] = arvRange(z);
  const plan = z.approved ? TIERS.flatMap((t) => Array(rint(6, 9)).fill(t)) : Array(rint(2, 4)).fill(0).map(() => pick(TIERS));
  const seen = {};
  for (const tier of plan) {
    const loc = placeOn(z.zip); if (!loc) continue;
    // Stratified ARV draw so each tier's evidence spans the zone's ARV range comparably.
    const n = plan.filter((t) => t === tier).length, i = (seen[tier] = (seen[tier] ?? -1) + 1);
    const arv = round(a + (b - a) * Math.min(1, Math.max(0, (i + 0.2 + rand() * 0.6) / n)), 1000);
    const [p0, p1] = tierPct[tier];
    const price = Math.max(8000, round(arv * (p0 + rand() * (p1 - p0)), 500));
    comps.push({ id: `C${String(cid++).padStart(4, '0')}`, zip: z.zip, ...loc, tier, soldPrice: price, arv, soldDate: isoDate(rint(5, 360)), ...homeShape(arv), source: 'Sample comp' });
  }
}

// ---------- zone guidance (from tier comps) ----------
// Offer range = middle 50% of as-is investor sales at the tier, less RG's assignment target
// (knowledge base: ~$5–8K small deals, ~$10K typical, ~$15K higher-value).
const assignmentTarget = (arv) => (arv >= 150000 ? 15000 : arv < 60000 ? 6500 : 10000);
const pctl = (arr, p) => { const s = [...arr].sort((x, y) => x - y); const i = (s.length - 1) * p; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const F = pricing.formula;
const zonesOut = { type: 'FeatureCollection', features: [] };
const labelsOut = { type: 'FeatureCollection', features: [] };
const zoneIndex = {};
for (const f of zcta.features) {
  const z = zoneMeta[f.properties.ZCTA5];
  const guidance = {};
  for (const t of TIERS) {
    const ev = comps.filter((c) => c.zip === z.zip && c.tier === t);
    if (!z.approved) { guidance[t] = { evidence: ev.length }; continue; }
    const tier = pricing.tiers[t];
    const pct = F.conservativeZips.includes(z.zip) ? F.conservativePct : F.arvPct;
    const mao = (arv, rep) => arv * pct - (rep + F.cushion) - F.closing - F.assignment;
    const fee = assignmentTarget((z.arvMin + z.arvMax) / 2);
    guidance[t] = {
      low: Math.max(5000, round(pctl(ev.map((c) => c.soldPrice), 0.25) - fee, 500)),
      high: Math.max(5000, round(pctl(ev.map((c) => c.soldPrice), 0.75) - fee, 500)),
      asIsLow: round(pctl(ev.map((c) => c.soldPrice), 0.25), 500),
      asIsHigh: round(pctl(ev.map((c) => c.soldPrice), 0.75), 500),
      fee,
      evidence: ev.length,
      maoLow: round(mao(z.arvMin, tier.repairMax), 500),
      maoHigh: round(mao(z.arvMax, tier.repairMin), 500),
      buyPct: pct,
    };
  }
  const props = { zip: z.zip, name: z.name, approved: z.approved, bandStatus: z.bandStatus ?? 'draft', bandBasis: 'comps', arvMin: z.arvMin ?? null, arvMax: z.arvMax ?? null, wholesale: z.wholesale ?? null, hold: z.hold ?? null, anchor: z.anchor ?? null, draftOfferMin: z.draftOfferMin ?? null, draftOfferMax: z.draftOfferMax ?? null, bbox: bbox(f.geometry), label: labelPoint(f.geometry), guidance };
  zoneIndex[z.zip] = props;
  zonesOut.features.push({ type: 'Feature', id: +z.zip, properties: { zip: z.zip, name: z.name, approved: z.approved }, geometry: f.geometry });
  labelsOut.features.push({ type: 'Feature', id: +z.zip, properties: { zip: z.zip, name: z.name, approved: z.approved }, geometry: { type: 'Point', coordinates: props.label } });
}

// ---------- deals ----------
const STATUSES = [['offer_made', 0.18], ['under_contract', 0.2], ['marketing', 0.16], ['assigned', 0.14], ['closed', 0.32]];
const pickStatus = () => { let r = rand(); for (const [s, w] of STATUSES) { if ((r -= w) <= 0) return s; } return 'closed'; };
const zipWeights = Object.values(zoneMeta).map((z) => [z.zip, ['39209', '39212', '39204', '39213', '39206', '39203'].includes(z.zip) ? 6 : z.approved ? 3 : 1]);
const totalW = zipWeights.reduce((s, [, w]) => s + w, 0);
const pickZip = () => { let r = rand() * totalW; for (const [z, w] of zipWeights) { if ((r -= w) <= 0) return z; } return '39209'; };
const deals = [];
for (let i = 1; deals.length < 84 && i < 400; i++) {
  const zip = pickZip(); const z = zoneMeta[zip]; const loc = placeOn(zip); if (!loc) continue;
  const [a, b] = arvRange(z); const arv = round(a + rand() * (b - a), 1000);
  const tier = pick(TIERS); const [p0, p1] = tierPct[tier];
  const contract = Math.max(9000, round(arv * (p0 + rand() * (p1 - p0)), 500));
  const assignment = arv > 150000 ? rint(12, 18) * 1000 : arv < 60000 ? rint(5, 8) * 1000 : rint(8, 12) * 1000;
  const repairs = round(pricing.tiers[tier].repairMin + rand() * (pricing.tiers[tier].repairMax - pricing.tiers[tier].repairMin), 500);
  const status = pickStatus();
  const shape = homeShape(arv);
  deals.push({
    id: `RG-${2600 + deals.length + 1}`, zip, zone: z.name, ...loc, status, tier,
    contractPrice: contract, askingPrice: contract + assignment, assignmentFee: assignment, arv, repairEstimate: repairs,
    ...shape,
    contractDate: isoDate(rint(3, 220)), daysToClose: status === 'closed' ? rint(9, 34) : null,
    photoSeed: rint(1, 1e6), photoCount: rint(4, 6),
    public: status === 'closed' || status === 'assigned',
    source: 'sample', propertyType: 'SFH', units: 1, rented: null, notes: [],
  });
}

fs.mkdirSync(root + 'public/data', { recursive: true });
const w = (p, d) => fs.writeFileSync(root + 'public/data/' + p, JSON.stringify(d));
w('zones.geojson', zonesOut); w('zone-labels.geojson', labelsOut); w('zones.json', zoneIndex); w('comps.json', comps); w('deals.json', deals);
console.log(`demo: zones ${zonesOut.features.length} (priced ${Object.values(zoneIndex).filter((z) => z.approved).length}), comps ${comps.length}, deals ${deals.length}`);


// ================================================================ LIVE dataset
// Real records only. Served to signed-in users from data/live/; never copied into dist/.
const geocode = JSON.parse(fs.readFileSync(root + 'data/records/geocode-cache.json', 'utf8'));
const driveLinks = fs.existsSync(root + 'data/records/drive-links.json') ? JSON.parse(fs.readFileSync(root + 'data/records/drive-links.json', 'utf8')) : { indexAvailable: false, links: {}, extras: {} };
const LABEL = { rg: 'RG', atlas: 'Atlas', usaph: 'USA Property Hunters' };
const TIER_OF = (s) => { if (!s) return null; s = s.toLowerCase(); return /heavy/.test(s) ? 'heavy' : /moderate|medium/.test(s) ? 'medium' : /light|turnkey|cosmetic/.test(s) ? 'light' : null; };
const STATUS_OK = new Set(['offer_made', 'under_contract', 'marketing', 'assigned', 'closed']);
const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/[$,]/g, '')));
const hash = (s) => [...s].reduce((a, c) => (a * 33 + c.charCodeAt(0)) >>> 0, 5381);
const usd = (v) => `$${Number(v).toLocaleString('en-US')}`;
const zipAt = (p) => zcta.features.find((f) => polysOf(f.geometry).some((poly) => inPoly(p, poly)))?.properties.ZCTA5 ?? null;

/** Only verified links reach the app; packet candidates and unverified IDs stay in data/records. */
function driveFor(linkId, source) {
  const l = driveLinks.links[linkId];
  if (!l) return { source, label: LABEL[source], status: 'missing' };
  if (l.status !== 'verified') return { source, label: LABEL[source], status: l.status };
  return { source, label: LABEL[source], status: 'verified', url: l.picturesUrl, empty: !!l.empty, fileCount: l.fileCount ?? null };
}
/** Geocode → pin + review flags. Ambiguous / unresolved addresses get no pin. */
function place(query, sourceStreet, sourceZip, zipRaw) {
  const g = geocode[query]; const flags = [];
  if (zipRaw && !normZip(zipRaw)) flags.push(`Source ZIP "${zipRaw.trim()}" is not a valid ZIP.`);
  if (!g || g.status === 'unresolved') { flags.push(`Address not found by the Census geocoder (${query}). No pin until it is resolved.`); return { lon: null, lat: null, zip: sourceZip, geo: { status: 'unresolved' }, flags }; }
  if (g.status === 'ambiguous') { flags.push(`Ambiguous address: Census returned ${g.candidates.map((c) => c.matched).join(' | ')}. No pin until it is resolved.`); return { lon: null, lat: null, zip: sourceZip, geo: { status: 'ambiguous' }, flags }; }
  const zip = zipAt([g.lon, g.lat]) ?? g.zip;
  const src = parseStreet(sourceStreet), hit = parseStreet(g.matched.split(',')[0]);
  if (src.name.replace(/\s/g, '') !== hit.name.replace(/\s/g, '') && src.name !== hit.name) flags.push(`Census matched a different spelling: "${g.matched.split(',')[0]}". Verify the address.`);
  else if (src.name !== hit.name) flags.push(`Census spells the street "${g.matched.split(',')[0]}".`);
  if (!src.suffix && hit.suffix) flags.push(`Source address has no street type; Census matched "${g.matched.split(',')[0]}". Verify.`);
  if (src.unit) flags.push(`Multi-unit address ("${sourceStreet}"): pin is on ${g.matched.split(',')[0]}.`);
  if (sourceZip && zip !== sourceZip) flags.push(`ZIP check: the source lists ${sourceZip}, but the Census geocoder places ${g.matched.split(',')[0]} in ZIP ${zip}. Mapped in ${zip}.`);
  if (!sourceZip && !zipRaw) flags.push(`Source has no ZIP; mapped by geocode to ${zip}.`);
  return { lon: g.lon, lat: g.lat, zip, geo: { status: 'matched', matched: g.matched }, flags };
}

const packets = readPackets(root);

// ---------- RG closings (Deal Map), with comp-packet observations attached
const liveDeals = [], skipped = [];
let rgN = 0;
for (const r of readRecords(root)) {
  const pl = place(rgQuery(r), r.address, r.zip, r.zip);
  const z = zoneMeta[pl.zip];
  if (pl.lon == null || !z) { skipped.push(`rg: ${r.address} (${pl.lon == null ? 'not geocoded' : 'outside the mapped metro ZIPs'})`); continue; }
  const notes = pl.flags.filter((f) => f.startsWith('ZIP check'));
  if (r.note) notes.push(r.note);
  const agreement = num(r.agreement_price), dispo = num(r.dispo_price);
  // Observations of this property in comp packets: keep them and flag every disagreement.
  const obs = [...(packets.rgObservations.get(propertyKey(r.address, r.city))?.values() ?? [])];
  for (const o of obs) {
    const tag = `Comp packet${o.pdfPage ? ` p.${o.pdfPage}` : ''}`;
    if (o.prices.sellerAgreement != null && o.prices.sellerAgreement !== agreement) notes.push(`${tag} lists seller agreement ${usd(o.prices.sellerAgreement)}; deal sheet ${agreement == null ? 'blank' : usd(agreement)}.`);
    if (o.prices.buyerDispo != null && o.prices.buyerDispo !== dispo) notes.push(`${tag} lists buyer dispo ${usd(o.prices.buyerDispo)}; deal sheet ${dispo == null ? 'blank' : usd(dispo)}.`);
    if (o.prices.reportedContract != null) notes.push(`${tag}: reported contract amount ${usd(o.prices.reportedContract)} pending reconciliation.`);
    if (o.bedsBathsText && o.beds != null && num(r.beds) !== o.beds) notes.push(`${tag} lists ${o.bedsBathsText} bed/bath; deal sheet ${r.beds}/${r.baths}.`);
    if (o.sqft != null && num(r.sqft) !== o.sqft) notes.push(`${tag} lists ${o.sqft} sq ft; deal sheet ${r.sqft}.`);
    if (o.dataReview) notes.push(`${tag} review note: ${o.dataReview}`);
  }
  rgN++;
  liveDeals.push({
    id: `RG-${String(rgN).padStart(3, '0')}`, source: 'rg', sourceKey: propertyKey(r.address, r.city),
    zip: pl.zip, zone: z.name, address: r.address, street: r.address.replace(/^[\d-]+\s+/, ''), city: r.city, lon: pl.lon, lat: pl.lat,
    status: STATUS_OK.has(r.status) ? r.status : 'closed', tier: TIER_OF(r.rehab_level) ?? 'light', rehabLevel: r.rehab_level, propertyType: r.type || 'SFH', units: num(r.units) ?? 1,
    contractPrice: agreement, askingPrice: dispo, assignmentFee: agreement != null && dispo != null ? dispo - agreement : null,
    arv: null, repairEstimate: null, sqft: num(r.sqft), beds: num(r.beds), baths: num(r.baths), yearBuilt: null,
    contractDate: null, closeDate: r.close_date || null, daysToClose: null, rented: r.rented ? /^y/i.test(r.rented) : null,
    photoSeed: hash(r.address), photoCount: 4, public: false, notes, observations: obs.length,
    drive: [driveFor(`rg:${r.address}`, 'rg')],
  });
}

// ---------- Comp layer: RG closings + Atlas + USA Property Hunters
const liveComps = liveDeals.map((d) => ({
  id: d.id, dealId: d.id, source: 'rg', sourceKey: d.sourceKey, zip: d.zip, address: d.address, street: d.street, city: d.city, lon: d.lon, lat: d.lat, tier: d.tier,
  soldPrice: d.contractPrice, dispoPrice: d.askingPrice, arv: null, soldDate: d.closeDate, sqft: d.sqft, beds: d.beds, baths: d.baths, yearBuilt: null,
  sourceLabel: 'RG closing', status: 'Closed', price: d.askingPrice, priceLabel: 'Dispo price', drive: d.drive, flags: d.notes,
}));
for (const rec of packets.records.values()) {
  const all = [...rec.observations.values()].sort((a, b) => String(a.observedDate).localeCompare(String(b.observedDate)));
  const o = all.at(-1); // latest observation is primary; all are kept below
  const pl = place(packetQuery(rec), rec.street, rec.zip, rec.zipRaw);
  const flags = [...pl.flags];
  const p = o.prices;
  if (p.packetPosted != null && p.livePosted != null && p.packetPosted !== p.livePosted) flags.push(`Price disagreement: packet ${usd(p.packetPosted)} vs live listing ${usd(p.livePosted)}.`);
  if (o.statusPacket && o.statusSite && o.statusPacket.toLowerCase() !== o.statusSite.toLowerCase()) flags.push(`Status disagreement: packet "${o.statusPacket}" vs live site "${o.statusSite}".`);
  const sold = /sold|closed/i.test(`${o.statusPacket} ${o.statusSite}`);
  if (o.beds != null && o.baths != null && (!Number.isInteger(o.beds) || o.baths > o.beds + 1)) flags.push(`Beds/baths may be transposed in the source (beds ${o.beds}, baths ${o.baths}). Kept as given.`);
  if (o.dataReview) flags.push(o.dataReview);
  if (/conflict/i.test(o.rent.stated ?? '')) flags.push(`Rent: ${o.rent.stated}`);
  const price = p.livePosted ?? p.packetPosted;
  liveComps.push({
    id: rec.id, source: rec.source, sourceKey: rec.key, sourceLabel: LABEL[rec.source],
    address: rec.street, street: rec.street.replace(/^[\d-]+\s+/, ''), city: rec.city, zip: pl.zip, sourceZip: rec.zip, lon: pl.lon, lat: pl.lat, geocode: pl.geo,
    tier: TIER_OF(o.rehab), rehab: o.rehab,
    status: o.statusSite ?? o.statusPacket, statusPacket: o.statusPacket, statusSite: o.statusSite, listingSection: o.listingSection,
    price, priceLabel: p.basis ?? 'Posted price', prices: p, soldPrice: p.verifiedClosing, rent: o.rent,
    // A Sold/Closed badge is not a verified closing price: closingVerified stays false until one is recorded.
    soldBySource: sold, closingVerified: p.verifiedClosing != null,
    beds: o.beds, baths: o.baths, bedsBathsText: o.bedsBathsText, sqft: o.sqft, floors: o.floors, yearBuilt: o.yearBuilt, occupancy: o.occupancy, propertyType: o.type,
    summary: o.summary, conditionNotes: o.conditionNotes, listingUrl: o.listingUrl, soldDate: null, observedDate: o.observedDate, pdfPage: o.pdfPage, notes: o.notes,
    photos: o.photos, arv: null,
    observations: all.map((x) => ({ observedDate: x.observedDate, pdfPage: x.pdfPage, statusPacket: x.statusPacket, statusSite: x.statusSite, packetPosted: x.prices.packetPosted, livePosted: x.prices.livePosted, file: x.file })),
    drive: [driveFor(rec.id, rec.source)], flags,
  });
}
// Same property from more than one source: cross-link and show every source's pictures folder.
const byKey = new Map();
for (const c of liveComps) byKey.set(c.sourceKey, [...(byKey.get(c.sourceKey) ?? []), c]);
for (const group of byKey.values()) if (group.length > 1) for (const c of group) {
  c.alsoListedBy = group.filter((x) => x !== c).map((x) => ({ id: x.id, source: x.source }));
  c.drive = group.flatMap((x) => x.drive);
  const d = liveDeals.find((x) => x.id === c.dealId); if (d) d.drive = c.drive;
}

// ---------- Draft offer bands (formula only; unchanged rules)
const liveZones = {};
for (const [zip, zs] of Object.entries(zoneIndex)) {
  const z = zoneMeta[zip]; const guidance = {};
  const market = liveComps.filter((c) => c.zip === zip && !c.tier).length;
  for (const t of TIERS) {
    const ev = liveComps.filter((c) => c.zip === zip && c.tier === t).length;
    if (!z.approved) { guidance[t] = { evidence: liveComps.filter((c) => c.zip === zip && c.tier).length, market }; continue; }
    const tier = pricing.tiers[t]; const pct = F.conservativeZips.includes(zip) ? F.conservativePct : F.arvPct;
    const mao = (arv, rep) => round(arv * pct - (rep + F.cushion) - F.closing - F.assignment, 500);
    guidance[t] = { low: mao(z.arvMin, tier.repairMax), high: mao(z.arvMax, tier.repairMin), maoLow: mao(z.arvMin, tier.repairMax), maoHigh: mao(z.arvMax, tier.repairMin), fee: F.assignment, evidence: ev, market, buyPct: pct };
  }
  liveZones[zip] = { ...zs, bandBasis: 'formula', guidance };
}

const count = (src) => liveComps.filter((c) => c.source === src);
const sources = SOURCES.map((s) => ({ id: s.id, label: s.label, loaded: true, count: count(s.id).length, mapped: count(s.id).filter((c) => c.lon != null).length,
  driveVerified: count(s.id).filter((c) => c.drive.some((d) => d.source === s.id && d.status === 'verified')).length }));
const review = {
  driveIndexAvailable: driveLinks.indexAvailable, driveIndexGeneratedAt: driveLinks.indexGeneratedAt ?? null,
  notImported: packets.notImported.map(({ driveCandidate, ...x }) => x),
  extraDriveFolders: Object.fromEntries(Object.entries(driveLinks.extras ?? {}).map(([k, v]) => [k, v.map((f) => f.name)])),
  unmapped: liveComps.filter((c) => c.lon == null).map((c) => ({ id: c.id, address: c.address, status: c.geocode?.status })),
  driveAmbiguous: Object.entries(driveLinks.links).filter(([, l]) => l.status === 'ambiguous').map(([id, l]) => ({ id, candidates: l.candidates?.map((c) => c.name) })),
};
fs.mkdirSync(root + 'data/live', { recursive: true });
const wl = (p, d) => fs.writeFileSync(root + 'data/live/' + p, JSON.stringify(d, null, 1));
wl('zones.json', liveZones); wl('deals.json', liveDeals); wl('comps.json', liveComps); wl('sources.json', { sources, skipped, review, packets: packets.files, builtAt: new Date().toISOString().slice(0, 10) });
console.log(`live: deals ${liveDeals.length}; comps ${sources.map((s) => `${s.label} ${s.count} (${s.mapped} pinned, ${s.driveVerified} Drive-verified)`).join(', ')}; not imported ${packets.notImported.length}${skipped.length ? `; skipped: ${skipped.join('; ')}` : ''}`);
