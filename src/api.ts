// Client for the staff API (server/api.mjs). Writes send X-RG-Request so cross-site posts are refused.
export interface IntegrationState { configured: boolean; provider: string | null; fixture?: boolean; needs?: string; note?: string; from?: string }
export interface ApiConfig {
  user: string; approver: boolean; store: { durable: boolean }; email: IntegrationState; crm: IntegrationState; sheet: IntegrationState;
  hooks: { configured: boolean }; funnelUrl: string | null;
}
export interface HistoryEntry { at: string; by: string; action: string; data?: Record<string, unknown>; note?: string }
export interface RangeRecord {
  id: string; scope: 'zip' | 'neighborhood'; key: string; tier: string; low: number; high: number; status: 'draft' | 'approved' | 'rejected';
  rationale: string; evidence: string[]; proposedBy: string; proposedAt: string; approvedBy: string | null; approvedAt: string | null; approvalRationale?: string; history: HistoryEntry[];
}
export interface LocationRecord { id: string; original: { lon: number | null; lat: number | null }; proposed: { lon: number; lat: number } | null; applied?: { lon: number; lat: number } | null; status: 'flagged' | 'proposed' | 'approved' | 'rejected'; reason: string; flaggedBy: string; approvedBy?: string; approvedAt?: string; history: HistoryEntry[] }
export interface OverrideRecord { id: string; fields: Record<string, string | number | null>; updatedAt: string; history: HistoryEntry[] }
export interface PropertyRecord { id: string; address: string; zip: string | null; lon: number; lat: number; details: Record<string, unknown>; createdBy: string; createdAt: string }
export interface DealRecord {
  id: string; source: string; status: string; address: string; city?: string; zip?: string; lon?: number; lat?: number; originalOffer?: number; counterOffers?: number[];
  contractPrice?: number; dispoPrice?: number; assignmentFee?: number; closeDate?: string; contractDate?: string; tier?: string; condition?: string; propertyType?: string;
  beds?: number; baths?: number; sqft?: number; leadSource?: string; transactionSource?: string; whyItWorked?: string; doDifferently?: string; verified?: boolean; verifiedBy?: string | null; verifiedAt?: string | null; verifyNote?: string | null; dealId?: string; propertyId?: string; history: HistoryEntry[]; createdBy: string; createdAt: string; updatedAt: string;
}
export interface OfferRecord {
  id: string; source: string; status: string; amount: number | null; originalAmount: number | null; address: string | null; city: string | null; zip: string | null; lon: number | null; lat: number | null;
  zone: string | null; propertyType: string | null; beds: number | null; baths: number | null; sqft: number | null; tier: string | null; dealId: string | null; propertyId?: string | null; emailStatus?: string | null; sendId?: string | null; reportId: string | null; estimateId: string | null; leadRef: string | null;
  sentAt: string | null; createdAt: string; updatedAt: string; createdBy: string; history: HistoryEntry[]; sync?: { status: string; detail: string; at: string };
}
export interface EstimateRecord {
  id: string; source: string; status: string; createdAt: string; createdBy: string; subject: Record<string, unknown> | null; inputs: Record<string, unknown> | null; missing: string[];
  rules: Record<string, unknown> | null; result: { low: number | null; high: number | null; basis?: string } | null; confidence: { score: number | null; version: string } | null; reviewReasons: string[];
  funnel: string | null; page: string | null; leadRef: string | null; sync?: { status: string; detail: string; at: string };
}
export interface NeighborhoodRecord { id: string; name: string; zip: string | null; polygon: [number, number][]; status: 'candidate' | 'active'; createdBy: string; updatedAt: string; history: HistoryEntry[] }
export interface ProofMapRecord { id: string; draft?: { title: string; items: Record<string, unknown>[]; cta: { label: string; url: string | null } }; published: unknown; publishedAt?: string; publishedBy?: string; history: HistoryEntry[] }
export interface ReportSummary { id: string; family: string; version: number; parentId: string | null; createdAt: string; createdBy: string; title: string | null; address: string | null; zip: string | null; compCount: number; gaps: number; email: { status: string; to: string; at: string; count: number } | null }
export interface SendRecord { id: string; offerId?: string; reportId: string; to: string; toSource: string; contactName: string | null; subject: string; provider: string | null; status: string; providerId: string | null; detail: string; attemptedAt: string; by: string }

async function handle<T>(r: Response): Promise<T> {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((j as { error?: string }).error ?? `Request failed (${r.status})`), { status: r.status, body: j });
  return j as T;
}
export const apiGet = <T>(path: string) => fetch(path, { credentials: 'same-origin' }).then((r) => handle<T>(r));
export const apiPost = <T>(path: string, body: unknown) => fetch(path, {
  method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-RG-Request': '1' }, body: JSON.stringify(body),
}).then((r) => handle<T>(r));

export interface StoreState {
  config: ApiConfig | null; ranges: RangeRecord[]; locations: LocationRecord[]; overrides: OverrideRecord[]; properties: PropertyRecord[];
  deals: DealRecord[]; offers: OfferRecord[]; estimates: EstimateRecord[]; neighborhoods: NeighborhoodRecord[]; proofmaps: ProofMapRecord[];
  /** Set when the staff API could not be reached (e.g. the Vite dev server without the Node server). */
  offline: string | null;
}
export const COLS = ['ranges', 'locations', 'overrides', 'properties', 'deals', 'offers', 'estimates', 'neighborhoods', 'proofmaps'] as const;
export async function loadStore(): Promise<StoreState> {
  const empty: StoreState = { config: null, ranges: [], locations: [], overrides: [], properties: [], deals: [], offers: [], estimates: [], neighborhoods: [], proofmaps: [], offline: null };
  try {
    const config = await apiGet<ApiConfig>('/api/config');
    const lists = await Promise.all(COLS.map((c) => apiGet<unknown[]>(`/api/store/${c}`)));
    return { ...empty, config, ...Object.fromEntries(COLS.map((c, i) => [c, lists[i]])) } as StoreState;
  } catch (e) {
    return { ...empty, offline: `Saved work is unavailable: ${(e as Error).message}. Reports, reviews and offers cannot be saved in this session.` };
  }
}
export async function reloadCol<K extends (typeof COLS)[number]>(s: StoreState, col: K) { (s as unknown as Record<string, unknown>)[col] = await apiGet(`/api/store/${col}`); }
