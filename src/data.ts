export type Tier = 'light' | 'medium' | 'heavy';
export const TIERS: Tier[] = ['light', 'medium', 'heavy'];
export const TIER_LABEL: Record<Tier, string> = { light: 'Light', medium: 'Medium', heavy: 'Heavy' };

export type DealStatus = 'offer_made' | 'under_contract' | 'marketing' | 'assigned' | 'closed';
export const STATUS: Record<DealStatus, { label: string; color: string }> = {
  offer_made: { label: 'Offer Made', color: '#a78bfa' },
  under_contract: { label: 'Under Contract', color: '#fbbf24' },
  marketing: { label: 'Marketing', color: '#2dd4bf' },
  assigned: { label: 'Assigned', color: '#4ade80' },
  closed: { label: 'Closed', color: '#f472b6' },
};
export const STATUS_ORDER: DealStatus[] = ['offer_made', 'under_contract', 'marketing', 'assigned', 'closed'];

export interface Deal {
  id: string; zip: string; zone: string; address: string; street: string; city: string; lon: number; lat: number;
  status: DealStatus; tier: Tier; contractPrice: number; askingPrice: number; assignmentFee: number; arv: number;
  repairEstimate: number; sqft: number; beds: number; baths: number; yearBuilt: number; contractDate: string;
  daysToClose: number | null; photoSeed: number; photoCount: number; public: boolean;
}
export interface Comp {
  id: string; zip: string; address: string; street: string; city: string; lon: number; lat: number; tier: Tier;
  soldPrice: number; arv: number; soldDate: string; sqft: number; beds: number; baths: number; yearBuilt: number; source: string;
}
export interface TierGuidance { low?: number; high?: number; asIsLow?: number; asIsHigh?: number; fee?: number; evidence: number; maoLow?: number; maoHigh?: number; buyPct?: number }
export interface Zone {
  zip: string; name: string; approved: boolean; arvMin: number | null; arvMax: number | null; wholesale: string | null; hold: string | null;
  anchor: string | null; draftOfferMin: number | null; draftOfferMax: number | null; bbox: [number, number, number, number];
  label: [number, number]; guidance: Record<Tier, TierGuidance>;
}

export interface Dataset {
  zones: Record<string, Zone>; zonesGeo: GeoJSON.FeatureCollection; zoneLabels: GeoJSON.FeatureCollection; comps: Comp[]; deals: Deal[];
}

export async function loadData(base = import.meta.env.BASE_URL): Promise<Dataset> {
  const get = (p: string) => fetch(`${base}data/${p}`).then((r) => { if (!r.ok) throw new Error(`Failed to load ${p}`); return r.json(); });
  const [zones, zonesGeo, zoneLabels, comps, deals] = await Promise.all([get('zones.json'), get('zones.geojson'), get('zone-labels.geojson'), get('comps.json'), get('deals.json')]);
  return { zones, zonesGeo, zoneLabels, comps, deals };
}

export const money = (v: number) => `$${Math.round(v).toLocaleString('en-US')}`;
export function k(v: number) {
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
  const t = v / 1000; return `${v < 0 ? '−' : ''}$${Math.abs(t) >= 100 || Number.isInteger(t) ? Math.round(Math.abs(t)) : Math.abs(t).toFixed(1)}K`;
}
export const range = (a?: number | null, b?: number | null) => (a == null || b == null ? '—' : a < 0 || b < 0 ? `${k(a)} to ${k(b)}` : `${k(a)}–${k(b)}`);
export const shortDate = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function zoneRangeText(z: Zone, tier: Tier) {
  if (!z.approved) return 'Review needed';
  const g = z.guidance[tier]; return range(g.low, g.high);
}

/** Distance in miles between two lon/lat points. */
export function miles(a: [number, number], b: [number, number]) {
  const R = 3958.8, toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
