import type { RepairAssessment } from './repair-estimate';
// Client for the staff API (server/api.mjs). Writes send X-RG-Request so cross-site posts are refused.
export interface IntegrationState { configured: boolean; provider: string | null; fixture?: boolean; needs?: string; note?: string; from?: string }
export interface ApiConfig {
  user: string; approver: boolean; roles?: Roles; store: { durable: boolean }; email: IntegrationState; crm: IntegrationState; sheet: IntegrationState;
  hooks: { configured: boolean }; funnelUrl: string | null;
  offerProofs?: OfferProofDelivery;
  estimator?: IntegrationState; buyers?: { available: boolean; provider: string | null; fixture?: boolean; reason?: string }; nextSteps?: string[];
}
export interface Roles { approver: boolean; admin: boolean; dispoManager: boolean; dealEditor: boolean; proofPublisher?: boolean; buyboxManager?: boolean; /** May see financial actuals (assignment fee, JV partner share). */ financials?: boolean }
export interface OfferProofDelivery { templatesApproved: boolean; templateVersion: string; email: IntegrationState; sms: { configured: boolean; needs: string }; testAddress: string }
export interface HistoryEntry { at: string; by: string; action: string; data?: Record<string, unknown>; note?: string; where?: string }
export interface ListDefaults { nextStep: string | null; assignee: string | null; dueDays: number | null }
export interface ListRecord { id: string; name: string; kind: 'personal' | 'team'; owner: string; template: string | null; columns?: string[]; defaults?: ListDefaults; createdAt: string; history: HistoryEntry[] }
export interface ListTemplate { id: string; name: string; kind: 'personal' | 'team'; owner?: string; builtIn?: boolean; hint?: string | null; columns: string[]; defaults: Partial<ListDefaults> }
export interface SourceRef { kind: 'deal' | 'comp' | 'search' | 'saved'; id: string | null; label?: string | null }
export interface Condition { overall: string; rehab: 'light' | 'medium' | 'heavy' | 'unknown'; repairs: string[]; notes: string; /** Repair-estimate level, including Light Updating (rehab is the zone pricing tier). */ level?: 'updating' | 'light' | 'medium' | 'heavy' | 'unknown' }
export interface Assessment { facts: Record<string, string | number | null>; condition: Condition; step: number; status: 'draft' | 'saved'; updatedAt: string; updatedBy: string; savedAt: string | null; repairs?: RepairAssessment }
export interface ListEntryRecord { id: string; listId: string; propertyId: string; notes: string; assignee: string | null; nextStep: string | null; due: string | null; removed: boolean; addedBy: string; addedAt: string; updatedAt?: string; history: HistoryEntry[] }
export interface PhotoRecord { id: string; for: string; type: string; bytes: number; filename: string | null; by: string; at: string }
export interface RangeRecord {
  id: string; scope: 'zip' | 'neighborhood'; key: string; tier: string; low: number; high: number; status: 'draft' | 'approved' | 'rejected';
  rationale: string; evidence: string[]; proposedBy: string; proposedAt: string; approvedBy: string | null; approvedAt: string | null; approvalRationale?: string; history: HistoryEntry[];
}
export interface LocationRecord { id: string; original: { lon: number | null; lat: number | null }; proposed: { lon: number; lat: number } | null; applied?: { lon: number; lat: number } | null; status: 'flagged' | 'proposed' | 'approved' | 'rejected'; reason: string; flaggedBy: string; approvedBy?: string; approvedAt?: string; history: HistoryEntry[] }
export interface OverrideRecord { id: string; fields: Record<string, string | number | null>; updatedAt: string; history: HistoryEntry[] }
export interface PropertyRecord { id: string; address: string; zip: string | null; lon: number; lat: number; details: Record<string, unknown>; createdBy: string; createdAt: string; updatedAt?: string;
  work?: { picks: { id: string; note: string }[]; tier: string | null; updatedAt: string; updatedBy: string }; crm?: { contactId: string | null; contactName: string | null; crmPropertyId: string | null; crmOpportunityId: string | null }; coverPhotoId?: string | null; history?: HistoryEntry[];
  sources?: SourceRef[]; condition?: Condition; assessment?: Assessment; crmSync?: { status: string; detail: string; at: string } }
export interface DealRecord {
  id: string; source: string; status: string; address: string; city?: string; zip?: string; lon?: number; lat?: number; originalOffer?: number; counterOffers?: number[];
  contractPrice?: number; dispoPrice?: number; assignmentFee?: number; closeDate?: string; contractDate?: string; tier?: string; condition?: string; propertyType?: string;
  beds?: number; baths?: number; sqft?: number; leadSource?: string; transactionSource?: string; whyItWorked?: string; doDifferently?: string; verified?: boolean; verifiedBy?: string | null; verifiedAt?: string | null; verifyNote?: string | null; dealId?: string; propertyId?: string; history: HistoryEntry[]; createdBy: string; createdAt: string; updatedAt: string;
  closingStatus?: 'pending' | 'confirmed' | null; coverPhotoId?: string | null; crmPropertyId?: string | null; crmOpportunityId?: string | null;
}
export interface OfferRecord {
  id: string; source: string; status: string; amount: number | null; originalAmount: number | null; address: string | null; city: string | null; zip: string | null; lon: number | null; lat: number | null;
  zone: string | null; propertyType: string | null; beds: number | null; baths: number | null; sqft: number | null; tier: string | null; dealId: string | null; propertyId?: string | null; emailStatus?: string | null; sendId?: string | null; channel?: string | null; reportId: string | null; estimateId: string | null; leadRef: string | null;
  sentAt: string | null; createdAt: string; updatedAt: string; createdBy: string; history: HistoryEntry[]; sync?: { status: string; detail: string; at: string };
}
export interface EstimateRecord {
  id: string; source: string; status: string; createdAt: string; createdBy: string; subject: Record<string, unknown> | null; inputs: Record<string, unknown> | null; missing: string[];
  rules: Record<string, unknown> | null; result: { low: number | null; high: number | null; basis?: string } | null; confidence: { score: number | null; version: string } | null; reviewReasons: string[];
  funnel: string | null; page: string | null; leadRef: string | null; sync?: { status: string; detail: string; at: string }; propertyId?: string | null; kind?: string;
}
export interface NeighborhoodRecord { id: string; name: string; zip: string | null; polygon: [number, number][]; status: 'candidate' | 'active'; createdBy: string; updatedAt: string; history: HistoryEntry[]; boundarySource?: string; boundaryVersion?: string; reviewedBy?: string | null; original?: OriginalZoneRef; trace?: { method: 'auto-traced' | 'hand-traced'; detail: string; touchesFrameEdge: boolean }; boundaryReview?: 'needs-review' | 'edited' | 'approved'; boundaryEditedBy?: string; boundaryEditedAt?: string }
/** Workbook figures for a zone restored from the original RG offer map (reference only, never an approved range). */
export interface OriginalZoneRef { workbookRow: number | null; label: string; capText: string | null; capLow: number | null; capHigh: number | null; upperUnknown: boolean; useMls: boolean; approximate: boolean; status: string; basis: string; notes: string | null }
export interface ProofMapRecord { id: string; draft?: { title: string; items: Record<string, unknown>[]; cta: { label: string; url: string | null } }; published: unknown; publishedAt?: string; publishedBy?: string; history: HistoryEntry[] }
export type HistoryTab = 'saved' | 'downloaded' | 'emailed';
export interface ReportSummary { tabs?: HistoryTab[]; downloads?: { count: number; last: { at: string; by: string } | null }; emails?: { id: string; to: string; status: string; at: string; by: string }[]; activity?: { prints: number; downloads: number; internalExports: number }; id: string; family: string; version: number; parentId: string | null; createdAt: string; createdBy: string; title: string | null; address: string | null; zip: string | null; compCount: number; gaps: number; email: { status: string; to: string; at: string; count: number } | null }
export interface SendRecord { id: string; offerId?: string; reportId: string; to: string; toSource: string; contactName: string | null; subject: string; provider: string | null; status: string; providerId: string | null; detail: string; attemptedAt: string; by: string }

async function handle<T>(r: Response): Promise<T> {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error((j as { error?: string }).error ?? `Request failed (${r.status})`), { status: r.status, body: j, fields: (j as { fields?: Record<string, string> }).fields });
  return j as T;
}
export const apiGet = <T>(path: string) => fetch(path, { credentials: 'same-origin' }).then((r) => handle<T>(r));
export const apiPost = <T>(path: string, body: unknown) => fetch(path, {
  method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-RG-Request': '1' }, body: JSON.stringify(body),
}).then((r) => handle<T>(r));

export interface StoreState {
  config: ApiConfig | null; ranges: RangeRecord[]; locations: LocationRecord[]; overrides: OverrideRecord[]; properties: PropertyRecord[];
  deals: DealRecord[]; offers: OfferRecord[]; estimates: EstimateRecord[]; neighborhoods: NeighborhoodRecord[]; proofmaps: ProofMapRecord[];
  lists: ListRecord[]; listentries: ListEntryRecord[]; photos: PhotoRecord[]; opplinks: { id: string; propertyId: string | null; address: string | null; source: string }[]; attachments: import('./acq').Attachment[];
  /** Set when the staff API could not be reached (e.g. the Vite dev server without the Node server). */
  offline: string | null;
  /** Collections the server could not provide (e.g. an older server build). Saving to them is blocked with this reason. */
  unavailable: Partial<Record<(typeof COLS)[number], string>>;
}
export const COLS = ['ranges', 'locations', 'overrides', 'properties', 'deals', 'offers', 'estimates', 'neighborhoods', 'proofmaps', 'lists', 'listentries', 'photos', 'opplinks', 'attachments'] as const;
export async function loadStore(): Promise<StoreState> {
  const empty: StoreState = { config: null, ranges: [], locations: [], overrides: [], properties: [], deals: [], offers: [], estimates: [], neighborhoods: [], proofmaps: [], lists: [], listentries: [], photos: [], opplinks: [], attachments: [], offline: null, unavailable: {} };
  try {
    const config = await apiGet<ApiConfig>('/api/config');
    // One collection the server cannot serve must not take every saved feature offline.
    const got = await Promise.allSettled(COLS.map((c) => apiGet<unknown[]>(`/api/store/${c}`)));
    const out = { ...empty, config, unavailable: {} } as StoreState;
    got.forEach((r, i) => {
      if (r.status === 'fulfilled') (out as unknown as Record<string, unknown>)[COLS[i]] = r.value;
      else out.unavailable[COLS[i]] = (r.reason as Error).message;
    });
    if (Object.keys(out.unavailable).length) console.warn('RG Maps: collections unavailable from the server', out.unavailable);
    return out;
  } catch (e) {
    return { ...empty, offline: `Saved work is unavailable: ${(e as Error).message}. Reports, reviews and offers cannot be saved in this session.` };
  }
}
export async function reloadCol<K extends (typeof COLS)[number]>(s: StoreState, col: K) { (s as unknown as Record<string, unknown>)[col] = await apiGet(`/api/store/${col}`); }

/** Upload one photo with progress; the upload id makes a retry of the same file idempotent on the server. */
export function uploadPhoto(target: string, file: File, uploadId: string, onProgress: (pct: number) => void): Promise<PhotoRecord> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/photos?for=${encodeURIComponent(target)}`);
    x.setRequestHeader('Content-Type', file.type); x.setRequestHeader('X-RG-Request', '1'); x.setRequestHeader('X-Upload-Id', uploadId); x.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => { let j: { error?: string } = {}; try { j = JSON.parse(x.responseText); } catch { /* */ } if (x.status >= 200 && x.status < 300) resolve(j as PhotoRecord); else reject(new Error(j.error ?? `Upload failed (${x.status})`)); };
    x.onerror = () => reject(new Error('Network error during upload'));
    x.send(file);
  });
}
