// Staff corrections layered over the imported records, without touching the import:
// fact corrections (overrides), approved pin moves (locations), and RG transactions added or
// corrected by staff or the Dispo closing hook (deals). Originals are kept on each record.
import { miles, STATUS, type Comp, type Dataset, type Deal, type Tier } from './data';
import type { StoreState } from './api';

export interface Correction { field: string; from: unknown; to: unknown; by: string; at: string }
declare module './data' {
  interface Comp { corrections?: Correction[]; locationOriginal?: { lon: number | null; lat: number | null } | null; locationStatus?: string | null; propertyKey?: string; txId?: string; closeVerified?: boolean; leadSource?: string | null; condition?: string | null }
  interface Deal { corrections?: Correction[]; txId?: string; leadSource?: string | null; transactionSource?: string | null; originalOffer?: number | null; counterOffers?: number[]; whyItWorked?: string | null; doDifferently?: string | null; condition?: string | null; dispoPrice?: number | null;
    /** Closing verified by an approver (name, date and note kept on the transaction). */
    verified?: boolean; verifiedBy?: string | null; verifiedAt?: string | null; verifyNote?: string | null; txSource?: string | null;
    /** JV classification and partner (staff only; never on a public card). */
    classification?: string | null; jvPartner?: { contactId: string; name: string | null; email?: string | null; phone?: string | null; tagged?: boolean } | null; jvPartnerFee?: number | null;
    lessons?: Record<string, { choice: string; other: string | null } | null> | null; addedBy?: string | null; addedAt?: string | null }
}

const pristine = new WeakMap<object, Record<string, unknown>>();
/** Re-apply every staff correction from scratch (safe to call after each save). */
export function applyOverlay(data: Dataset, s: StoreState) {
  // Restore originals first so a withdrawn correction disappears.
  for (const x of [...data.comps, ...data.deals]) { const o = pristine.get(x); if (o) Object.assign(x, o); }
  data.comps = data.comps.filter((c) => !c.txId || data.deals.some((d) => d.txId === c.txId && !d.id.startsWith('TX:')));
  data.deals = data.deals.filter((d) => !d.id.startsWith('TX:'));
  const remember = (x: object, keys: string[]) => { const o = pristine.get(x) ?? {}; for (const key of keys) if (!(key in o)) o[key] = (x as Record<string, unknown>)[key]; pristine.set(x, o); };

  for (const ov of s.overrides) {
    const c = data.comps.find((x) => x.id === ov.id); if (!c) continue;
    const last = ov.history[ov.history.length - 1];
    remember(c, [...Object.keys(ov.fields), 'corrections']);
    c.corrections = Object.entries(ov.fields).map(([field, to]) => ({ field, from: (pristine.get(c) as Record<string, unknown>)[field] ?? null, to, by: last?.by ?? '', at: last?.at ?? '' }));
    for (const [f, v] of Object.entries(ov.fields)) (c as unknown as Record<string, unknown>)[f] = v === '' ? null : v;
  }
  for (const loc of s.locations) {
    const c = data.comps.find((x) => x.id === loc.id); if (!c) continue;
    remember(c, ['lon', 'lat', 'locationOriginal', 'locationStatus']);
    c.locationStatus = loc.status;
    if (loc.status === 'approved' && loc.applied) { c.locationOriginal = { lon: (pristine.get(c) as { lon: number | null }).lon, lat: (pristine.get(c) as { lat: number | null }).lat }; c.lon = loc.applied.lon; c.lat = loc.applied.lat; }
  }
  // RG transactions: corrections to known deals, or new closed deals feeding history and comp evidence.
  for (const t of s.deals) {
    const known = data.deals.find((d) => d.id === t.dealId || d.txId === t.id);
    const tier = (['light', 'medium', 'heavy'] as Tier[]).includes(t.tier as Tier) ? (t.tier as Tier) : null;
    if (known) {
      remember(known, ['contractPrice', 'askingPrice', 'assignmentFee', 'closeDate', 'contractDate', 'leadSource', 'transactionSource', 'originalOffer', 'counterOffers', 'whyItWorked', 'doDifferently', 'condition', 'txId', 'status', 'corrections', 'verified', 'verifiedBy', 'verifiedAt', 'verifyNote', 'txSource', 'zip', 'zone', 'classification', 'jvPartner', 'jvPartnerFee', 'lessons', 'propertyType', 'beds', 'baths', 'sqft', 'tier']);
      const tx2 = t as typeof t & { classification?: string; jvPartner?: Deal['jvPartner']; jvPartnerFee?: number; lessons?: Deal['lessons'] };
      known.classification = tx2.classification ?? null; known.jvPartner = tx2.jvPartner ?? null; known.jvPartnerFee = tx2.jvPartnerFee ?? null; known.lessons = tx2.lessons ?? null;
      known.txId = t.id; known.txSource = t.source;
      known.verified = !!t.verified; known.verifiedBy = t.verifiedBy ?? null; known.verifiedAt = t.verifiedAt ?? null; known.verifyNote = t.verifyNote ?? null;
      const map: [keyof Deal, unknown][] = [['status', t.status && t.status in STATUS ? t.status : undefined], ['contractPrice', t.contractPrice], ['askingPrice', t.dispoPrice], ['assignmentFee', t.assignmentFee], ['closeDate', t.closeDate], ['contractDate', t.contractDate], ['leadSource', t.leadSource], ['transactionSource', t.transactionSource], ['originalOffer', t.originalOffer], ['counterOffers', t.counterOffers], ['whyItWorked', t.whyItWorked], ['doDifferently', t.doDifferently], ['condition', t.condition], ['propertyType', t.propertyType], ['beds', t.beds], ['baths', t.baths], ['sqft', t.sqft]];
      if (tier && tier !== known.tier) map.push(['tier', tier]);
      if (t.zip && t.zip !== known.zip && data.zones[t.zip]) map.push(['zip', t.zip], ['zone', data.zones[t.zip].name]);
      known.corrections = [];
      for (const [kk, v] of map) if (v != null && JSON.stringify(known[kk]) !== JSON.stringify(v)) { known.corrections.push({ field: String(kk), from: known[kk] ?? null, to: v, by: t.history[t.history.length - 1]?.by ?? '', at: t.updatedAt }); (known as unknown as Record<string, unknown>)[kk] = v; }
      const comp = data.comps.find((c) => c.dealId === known.id);
      if (comp) { remember(comp, ['soldPrice', 'dispoPrice', 'soldDate', 'closeVerified']); if (t.contractPrice != null) comp.soldPrice = t.contractPrice; if (t.dispoPrice != null) comp.dispoPrice = t.dispoPrice; if (t.closeDate) comp.soldDate = t.closeDate; comp.closeVerified = !!t.verified; }
      continue;
    }
    if (t.lon == null || t.lat == null) continue; // needs a location before it can be mapped
    const status = (t.status && t.status in STATUS ? t.status : 'under_contract') as Deal['status'];
    const d: Deal = {
      id: `TX:${t.id}`, txId: t.id, source: 'rg', zip: t.zip ?? '', zone: data.zones[t.zip ?? '']?.name ?? (t.zip ?? ''), address: t.address, street: t.address.replace(/^\S+\s+/, ''), city: t.city ?? '', lon: t.lon, lat: t.lat,
      status, tier: tier ?? 'medium', propertyType: t.propertyType ?? '', units: 1, contractPrice: t.contractPrice ?? null, askingPrice: t.dispoPrice ?? null, assignmentFee: t.assignmentFee ?? null, arv: null, repairEstimate: null,
      sqft: t.sqft ?? null, beds: t.beds ?? null, baths: t.baths ?? null, yearBuilt: null, contractDate: t.contractDate ?? null, closeDate: t.closeDate ?? null, daysToClose: null, rented: null,
      photoSeed: 1, photoCount: 0, public: false, notes: [], addedBy: t.source === 'dispo-hook' ? 'the Dispo closing record' : t.createdBy, addedAt: t.createdAt,
      leadSource: t.leadSource ?? null, transactionSource: t.transactionSource ?? null, originalOffer: t.originalOffer ?? null, counterOffers: t.counterOffers ?? [], whyItWorked: t.whyItWorked ?? null, doDifferently: t.doDifferently ?? null, condition: t.condition ?? null,
      verified: !!t.verified, verifiedBy: t.verifiedBy ?? null, verifiedAt: t.verifiedAt ?? null, verifyNote: t.verifyNote ?? null, txSource: t.source,
      classification: (t as { classification?: string }).classification ?? null, jvPartner: (t as { jvPartner?: Deal['jvPartner'] }).jvPartner ?? null, jvPartnerFee: (t as { jvPartnerFee?: number }).jvPartnerFee ?? null, lessons: (t as { lessons?: Deal['lessons'] }).lessons ?? null,
    };
    data.deals.push(d);
    if (status === 'closed') data.comps.push({
      id: `TX:${t.id}`, dealId: d.id, txId: t.id, zip: d.zip, address: d.address, street: d.street, city: d.city, lon: d.lon, lat: d.lat, tier, soldPrice: d.contractPrice, dispoPrice: t.dispoPrice ?? null, arv: null,
      soldDate: d.closeDate ?? null, sqft: d.sqft, beds: d.beds, baths: d.baths, yearBuilt: null, source: 'rg', sourceLabel: 'RG closing', status: 'Closed (RG)', propertyType: d.propertyType || null, closeVerified: !!t.verified, condition: t.condition ?? null,
    });
  }
}

// ---------------------------------------------------------------- one pin per property
const SUFFIX: Record<string, string> = { street: 'st', avenue: 'ave', drive: 'dr', road: 'rd', lane: 'ln', boulevard: 'blvd', court: 'ct', circle: 'cir', place: 'pl', cove: 'cv', parkway: 'pkwy', terrace: 'ter', highway: 'hwy' };
export const addressKey = (address: string, city: string | null | undefined) => `${address.toLowerCase().replace(/[.,#]/g, ' ').split(/\s+/).filter(Boolean).map((w) => SUFFIX[w] ?? w).join(' ')}|${(city ?? '').toLowerCase().trim()}`;
export interface PropertyGroup { key: string; ids: string[]; primary: string; ambiguous: string | null }
/** Group source records that describe the same property: same normalized address and city, within
 *  0.15 mi. Same street address in a different city, or pins farther apart, is flagged ambiguous. */
export function groupProperties(comps: Comp[]): Map<string, PropertyGroup> {
  const byKey = new Map<string, Comp[]>();
  for (const c of comps) { const k2 = addressKey(c.address, c.city); c.propertyKey = k2; byKey.set(k2, [...(byKey.get(k2) ?? []), c]); }
  const groups = new Map<string, PropertyGroup>();
  const streetOnly = new Map<string, Set<string>>();
  for (const k2 of byKey.keys()) { const s = k2.split('|')[0]; streetOnly.set(s, new Set([...(streetOnly.get(s) ?? []), k2])); }
  const rank = (c: Comp) => (c.dealId ? 0 : c.closingVerified ? 1 : 2);
  for (const [k2, list] of byKey) {
    const sorted = [...list].sort((a, b) => rank(a) - rank(b));
    const pts = sorted.filter((c) => c.lon != null);
    const far = pts.some((a) => pts.some((b) => miles([a.lon!, a.lat!], [b.lon!, b.lat!]) > 0.15));
    const otherCities = (streetOnly.get(k2.split('|')[0])?.size ?? 1) > 1;
    groups.set(k2, { key: k2, ids: sorted.map((c) => c.id), primary: sorted[0].id, ambiguous: far ? 'Source records share this address but their pins are more than 0.15 mi apart.' : otherCities ? 'The same street address appears in another city; confirm which property each record describes.' : null });
  }
  return groups;
}
