import { propertyPhotos, NO_PHOTO_TEXT } from '../server/photo-rules.mjs';
export type Tier = 'light' | 'medium' | 'heavy';
export const TIERS: Tier[] = ['light', 'medium', 'heavy'];
export const TIER_LABEL: Record<Tier, string> = { light: 'Light', medium: 'Medium', heavy: 'Heavy' };

export type DealStatus = 'offer_made' | 'under_contract' | 'marketing' | 'assigned' | 'closed' | 'fell_through';
export const STATUS: Record<DealStatus, { label: string; color: string }> = {
  offer_made: { label: 'Offer Made', color: '#a78bfa' },
  under_contract: { label: 'Under Contract', color: '#fbbf24' },
  marketing: { label: 'Marketing', color: '#2dd4bf' },
  assigned: { label: 'Assigned', color: '#4ade80' },
  closed: { label: 'Closed', color: '#f472b6' },
  fell_through: { label: 'Fell Through', color: '#8a909b' },
};
export const STATUS_ORDER: DealStatus[] = ['offer_made', 'under_contract', 'marketing', 'assigned', 'closed', 'fell_through'];
/** Deal Map views: Closed, Active (anything still in progress) and Fell Through are separate views. */
export const DEAL_VIEWS: { id: 'all' | 'closed' | 'active' | 'fell_through'; label: string; statuses: DealStatus[] }[] = [
  { id: 'all', label: 'All', statuses: STATUS_ORDER },
  { id: 'closed', label: 'Closed', statuses: ['closed'] },
  { id: 'active', label: 'Active', statuses: ['offer_made', 'under_contract', 'marketing', 'assigned'] },
  { id: 'fell_through', label: 'Fell Through', statuses: ['fell_through'] },
];

export type SourceId = 'rg' | 'atlas' | 'usaph' | 'sample';
export const SOURCE_LABEL: Record<SourceId, string> = { rg: 'RG closing', atlas: 'Atlas', usaph: 'USA Property Hunters', sample: 'Sample' };

/** Real records leave fields they don't have as null; the UI shows "—" / "Not recorded". */
export interface Deal {
  id: string; source: SourceId; zip: string; zone: string; address: string; street: string; city: string; lon: number; lat: number;
  status: DealStatus; tier: Tier; rehabLevel?: string; propertyType: string; units: number;
  contractPrice: number | null; askingPrice: number | null; assignmentFee: number | null; arv: number | null;
  repairEstimate: number | null; sqft: number | null; beds: number | null; baths: number | null; yearBuilt: number | null;
  contractDate: string | null; closeDate?: string | null; daysToClose: number | null; rented: boolean | null;
  photoSeed: number; photoCount: number; public: boolean; notes: string[]; drive?: DriveLink[]; observations?: number; conflicts?: Conflict[];
}
/** Pictures folder for one source. url is present only for a verified match; links are private (signed-in only). */
/** Pictures folder for one source record: the workbook's exact folder URL. status "verified" = opened with
 *  Drive access during import; "linked" = linked from the workbook, access not verified in that session. */
export interface DriveLink {
  source: SourceId; label: string; status: 'verified' | 'linked' | 'missing' | 'unverified' | 'ambiguous' | 'unmatched' | 'no-pictures-folder';
  url?: string; origin?: string; verifiedAt?: string | null; empty?: boolean; fileCount?: number | null; photosSaved?: number | null;
}
export interface Conflict { field: string; dealSheet: string; source: string; sourceValue: string }
export interface CompPrices {
  packetPosted: number | null; livePosted: number | null; basis: string | null; verifiedClosing: number | null;
  sellerAgreement: number | null; buyerDispo: number | null; reportedContract: number | null; newClosingDate: string | null;
}
export interface CompRent { inPlace: number | null; projected: number | null; unspecifiedBasis: number | null; stated: string | null }
export interface CompObservation { observedDate: string | null; pdfPage: string | null; statusPacket: string | null; statusSite: string | null; packetPosted: number | null; livePosted: number | null; file: string; origins?: string[]; siteOnly?: boolean; drive?: { url: string; status: string } | null }
/** Demo comps use the base fields; live comps add the source record fields. lon/lat are null when the address is unresolved. */
export interface Comp {
  id: string; dealId?: string; zip: string | null; address: string; street: string; city: string; lon: number | null; lat: number | null; tier: Tier | null;
  soldPrice: number | null; dispoPrice?: number | null; arv: number | null; soldDate: string | null; sqft: number | null; beds: number | null;
  baths: number | null; yearBuilt: number | null; source: string;
  sourceLabel?: string; sourceKey?: string; sourceZip?: string | null; geocode?: { status: string; matched?: string };
  status?: string | null; statusPacket?: string | null; statusSite?: string | null; listingSection?: string | null;
  price?: number | null; priceLabel?: string; prices?: CompPrices; rent?: CompRent; soldBySource?: boolean; closingVerified?: boolean;
  rehab?: string | null; bedsBathsText?: string | null; floors?: number | null; occupancy?: string | null; propertyType?: string | null;
  summary?: string | null; conditionNotes?: string | null; listingUrl?: string | null; observedDate?: string | null; pdfPage?: string | null; notes?: string | null;
  photos?: { found: number | null; saved: number | null; coverage: string | null; gallery: string[] };
  observations?: CompObservation[]; drive?: DriveLink[]; flags?: string[]; alsoListedBy?: { id: string; source: SourceId }[];
  locationReview?: string[] | null; siteOnly?: boolean; sourceZipRaw?: string | null; conflicts?: Conflict[];
}
export const COMP_SOURCES: SourceId[] = ['atlas', 'usaph', 'rg'];
export const COMP_COLOR: Record<SourceId, string> = { atlas: '#38bdf8', usaph: '#f59e0b', rg: '#f472b6', sample: '#dbe6ff' };
export const COMP_SOURCE_LABEL: Record<SourceId, string> = { atlas: 'Atlas', usaph: 'USA Property Hunters', rg: 'RG closings', sample: 'Sample comps' };
export const compSource = (c: Comp): SourceId => (c.dealId ? 'rg' : (['atlas', 'usaph', 'rg'] as string[]).includes(c.source) ? (c.source as SourceId) : 'sample');
export interface SourceStatus { id: SourceId; label: string; loaded: boolean; count: number; mapped: number; driveVerified?: number; driveLinked?: number }
export interface OfferZoneReference { zone: string; cap: string | null; status: string | null; basis: string | null }
export interface TierGuidance { market?: number; low?: number; high?: number; asIsLow?: number; asIsHigh?: number; fee?: number; evidence: number; maoLow?: number; maoHigh?: number; buyPct?: number }
export interface Zone {
  /** approved = the ZIP has RG pricing inputs (cheat sheet). bandStatus = whether its offer band is signed off. */
  zip: string; name: string; approved: boolean; bandStatus: 'draft' | 'approved'; bandBasis: 'comps' | 'formula'; arvMin: number | null; arvMax: number | null; wholesale: string | null; hold: string | null;
  anchor: string | null; draftOfferMin: number | null; draftOfferMax: number | null; bbox: [number, number, number, number];
  label: [number, number]; guidance: Record<Tier, TierGuidance>;
}

export interface Dataset {
  live: boolean; zones: Record<string, Zone>; zonesGeo: GeoJSON.FeatureCollection; zoneLabels: GeoJSON.FeatureCollection; comps: Comp[]; deals: Deal[];
  sources: SourceStatus[]; offerZoneReferences?: OfferZoneReference[]; dataAsOf?: string | null;
}

const fetchJson = (url: string) => fetch(url, { credentials: 'same-origin' }).then((r) => {
  if (r.status === 401) throw Object.assign(new Error('Sign-in required'), { status: 401 });
  if (!r.ok) throw new Error(`Failed to load ${url}`); return r.json();
});

/** Demo (sample) dataset: static files under data/. Used by demo mode and the seller embed. */
export async function loadData(base = import.meta.env.BASE_URL): Promise<Dataset> {
  const get = (p: string) => fetchJson(`${base}data/${p}`);
  const [zones, zonesGeo, zoneLabels, comps, deals] = await Promise.all([get('zones.json'), get('zones.geojson'), get('zone-labels.geojson'), get('comps.json'), get('deals.json')]);
  return { live: false, zones, zonesGeo, zoneLabels, comps, deals, sources: [{ id: 'sample', label: 'Sample', loaded: true, count: deals.length, mapped: deals.length }] };
}

/** Live dataset: real records + Draft bands, served only to signed-in users by /api/data. */
export async function loadLiveData(base = import.meta.env.BASE_URL): Promise<Dataset> {
  const [zones, zonesGeo, zoneLabels, comps, deals, src] = await Promise.all([
    fetchJson('/api/data/zones.json'), fetchJson(`${base}data/zones.geojson`), fetchJson(`${base}data/zone-labels.geojson`),
    fetchJson('/api/data/comps.json'), fetchJson('/api/data/deals.json'), fetchJson('/api/data/sources.json'),
  ]);
  // Listing images that are not property photos (a company logo standing in for a missing photo) are dropped here,
  // once, so every surface shows the neutral placeholder instead.
  for (const c of comps as Comp[]) if (c.photos?.gallery) c.photos.gallery = propertyPhotos(c.photos.gallery);
  return { live: true, zones, zonesGeo, zoneLabels, comps, deals, sources: src.sources, offerZoneReferences: src.offerZoneReferences ?? [], dataAsOf: src.dataAsOf ?? null };
}

export const money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;
export function k(v: number) {
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  const t = v / 1000; return `${v < 0 ? '−' : ''}$${Math.abs(t) >= 100 || Number.isInteger(t) ? Math.round(Math.abs(t)) : Math.abs(t).toFixed(1)}K`;
}
export const range = (a?: number | null, b?: number | null) => (a == null || b == null ? '—' : a < 0 || b < 0 ? `${k(a)} to ${k(b)}` : `${k(a)}–${k(b)}`);
export const shortDate = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Offer band as shown on the map. Formula bands that go negative read as "no spread" / "up to". */
export function bandText(z: Zone, tier: Tier) {
  const g = z.guidance[tier];
  if (g.low == null || g.high == null) return '—';
  if (g.high <= 0) return 'No offer at this rehab level';
  if (g.low < 0) return `Up to ${k(g.high)}`;
  return range(g.low, g.high);
}
export function zoneRangeText(z: Zone, tier: Tier) {
  if (!z.approved) return 'No zone range yet';
  return bandText(z, tier);
}
export const bandLabel = (z: Zone) => (z.bandStatus === 'approved' ? 'Approved' : 'Draft');
/** Headline price: the dispo price once a deal is out to buyers or sold, otherwise RG's contract price. */
export const dealPrice = (d: Deal) => (d.status === 'offer_made' || d.status === 'under_contract' ? d.contractPrice : d.askingPrice ?? d.contractPrice);
export const opt = (v: number | null | undefined, f: (n: number) => string = String) => (v == null ? '—' : f(v));

/** Distance in miles between two lon/lat points. */
export function miles(a: [number, number], b: [number, number]) {
  const R = 3958.8, toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** The neutral placeholder shown wherever a property has no photo (never a company logo). */
export const noPhotoHtml = (note = '', cls = '') => `<div class="no-photo${cls ? ` ${cls}` : ''}" role="img" aria-label="${NO_PHOTO_TEXT}"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="M8 22 24 9l16 13"/><path d="M12 19v19h24V19"/><path d="M20 38V27h8v11"/></svg><span>${NO_PHOTO_TEXT}</span>${note ? `<small>${note}</small>` : ''}</div>`;
