// Seller Deal Map: the staff workspace for the public map of homes RG has bought ("Homes RG has bought near you").
// Three views: Manage Deals (eligible confirmed closings, their public card status, and the card editor with its preview),
// Preview Public Map (the real public page, standalone or as a registered placement), and Placements (the websites,
// funnels and landing pages that embed it, with their CTA, size, embed code and activity).
// Only Publish changes the public feed (/api/public/proof-feed); the server enforces publishing permissions.
import { esc } from './data';
import { apiGet, apiPost } from './api';
import { pinPreviewHtml, detailHtml, type PublicCard } from './proof-card-view';
import './sdm.css';

type AddrMode = 'area' | 'masked' | 'full';
type ShowKey = 'propertyType' | 'bedsBaths' | 'sqft' | 'rehab' | 'photos' | 'review';
interface Draft {
  address: { mode: AddrMode; area: string; fullApproved: boolean };
  show: Record<ShowKey, boolean>;
  closing: { mode: 'off' | 'month' | 'date'; dateApproved: boolean };
  photoIds: string[];
  review: { text: string; attribution: string; approved: boolean } | null;
  price: { mode: 'hidden' | 'exact' | 'range'; basis: 'purchase' | 'sold'; amount: number | null; low: number | null; high: number | null; approved: boolean };
  label?: string;
}
interface Card { id: string; draft?: Partial<Draft> & { label?: string }; published: PublicCard | null; publishedVersion?: number; publishedAt?: string; publishedBy?: string; draftUpdatedAt?: string; draftUpdatedBy?: string; unpublishedAt?: string; history: { at: string; by: string; action: string; note?: string; data?: Record<string, unknown> }[] }
export interface SdmDeal {
  txId: string; cardId: string; address: string | null; city: string | null; zip: string | null; lon: number | null; lat: number | null; closeDate: string | null;
  propertyType: string | null; beds: number | null; baths: number | null; sqft: number | null; tier: string | null; contractPrice: number | null; dispoPrice: number | null;
  verifiedAt: string | null; verifiedBy: string | null; photos: { id: string }[]; suggestedLabel: string; status: string; card: Card | null;
}
interface ListResp { canPublish: boolean; publicFields: string[]; feedPath: string; deals: SdmDeal[]; feed: { count: number; updatedAt: string | null } }
interface Preview { card: PublicCard | null; problems: string[]; omitted: { field: string; why: string }[]; feed: { count: number }; live: PublicCard | null }
type Counts = Record<'load' | 'search' | 'open' | 'cta' | 'conversion', number>;
type EmbedMode = 'responsive' | 'fixed';
interface Placement {
  id: string; name: string; kind: 'website' | 'funnel' | 'landing'; pageUrl: string; active: boolean; width: string; height: number; mode: EmbedMode;
  duplicateOf?: string | null; fromTemplate?: string | null;
  cta: { enabled: boolean; label: string; url: string; position: 'above' | 'below' }; createdAt: string; createdBy: string; updatedAt: string; updatedBy: string; lastSeenAt: string | null;
  stats: { all: Counts; last30: Counts }; history: { at: string; by: string; action: string }[];
}
/** A named, reusable placement setup: size, embed mode and CTA. No page, embed URL or activity of its own. */
interface PlacementTemplate { id: string; name: string; width: string; height: number; mode: EmbedMode; kind: Placement['kind'] | null; cta: Placement['cta']; createdBy: string; updatedAt: string }
const MODE_LABEL: Record<EmbedMode, string> = { responsive: 'Responsive embed', fixed: 'Fixed iframe' };
const setupLine = (s: { width: string; height: number; mode: EmbedMode; cta: Placement['cta'] }) => `${s.width} × ${s.height}px · ${MODE_LABEL[s.mode ?? 'responsive']} · ${s.cta.enabled ? `CTA “${s.cta.label}” ${s.cta.position} the map` : 'No CTA'}`;
export interface SdmHooks {
  toast: (m: string, bad?: boolean) => void;
  /** Open Edit Deal Information for the closing behind a card, at one field. Resolves after the dialog closes. */
  editDeal: (txId: string, field?: string) => void;
  /** "Back to Deal": restore the deal, map view and filters the workspace was opened from. */
  back?: () => void;
  onClose?: () => void;
}
export interface SdmStart { tab?: 'manage' | 'preview' | 'placements'; cardId?: string; mode?: 'add' | 'continue' | 'view'; from?: string }

// Staff-facing status names (the server's card status → what staff act on next).
export const STATUS: Record<string, { label: string; cls: string; next: string }> = {
  'not-started': { label: 'Ready to Publish', cls: 'ready', next: 'Add to Seller Deal Map' },
  draft: { label: 'Draft', cls: 'draft', next: 'Continue Seller Card Draft' },
  published: { label: 'Published', cls: 'approved', next: 'View Seller Map Public Card' },
  'published-edits': { label: 'Published with Draft Changes', cls: 'review', next: 'Review and publish the update' },
  unpublished: { label: 'Unpublished', cls: '', next: 'Continue Seller Card Draft' },
};
const ACTION: Record<string, string> = { 'create-draft': 'Draft created', 'edit-draft': 'Draft saved', publish: 'Published', 'publish-update': 'Published update', unpublish: 'Unpublished' };
const SHOW_DEFAULT: Record<ShowKey, boolean> = { propertyType: true, bedsBaths: true, sqft: true, rehab: false, photos: true, review: true };
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const day = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const month = (d: string | null) => (d && /^\d{4}-\d{2}/.test(d) ? new Date(`${d.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : null);
const fullDate = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : null);
const usd = (n: number | null) => (n == null ? '' : `$${Math.round(n).toLocaleString('en-US')}`);
const TIER: Record<string, string> = { light: 'Light rehab', medium: 'Medium rehab', heavy: 'Heavy rehab' };
const TYPE: Record<string, string> = { sfh: 'Single-family home', sfr: 'Single-family home', duplex: 'Duplex', triplex: 'Triplex', fourplex: 'Fourplex', mfh: 'Multifamily', condo: 'Condo', townhouse: 'Townhouse' };
const typeLabel = (t: string | null) => (t ? TYPE[t.toLowerCase()] ?? t : null);
/** Same rule as the server (which builds the real label): the ending digits of the house number are hidden. */
const maskAddress = (a: string | null) => { const m = String(a ?? '').split(',')[0].trim().match(/^(\d+)[a-z]?\s+(.+)$/i); if (!m) return null; const keep = Math.floor(m[1].length / 2); return `${m[1].slice(0, keep)}${'•'.repeat(m[1].length - keep)} ${m[2]}`; };
const BASIS = { purchase: { label: 'RG Purchase Price', from: 'contractPrice' as const, source: 'RG contract price on the confirmed closing' }, sold: { label: 'Sold Price', from: 'dispoPrice' as const, source: 'final sale (dispo) price on the confirmed closing' } };
const EYE = '<svg class="sdm-eye" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/></svg>';
const EYE_OFF = '<svg class="sdm-eye off" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 3l18 18M10.6 5.1A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.6 6.6C3.9 8.3 2 12 2 12s3.6 7 10 7a10 10 0 0 0 5.4-1.6" fill="none" stroke="currentColor" stroke-width="2"/></svg>';

function normalize(d: SdmDeal): Draft {
  const x = d.card?.draft ?? {};
  return {
    address: x.address ?? { mode: 'area', area: x.label ?? d.suggestedLabel, fullApproved: false },
    show: { ...SHOW_DEFAULT, ...(x.show ?? {}) },
    closing: x.closing ?? { mode: 'month', dateApproved: false },
    photoIds: x.photoIds ?? [], review: x.review ?? null,
    price: { mode: 'hidden', basis: 'purchase', amount: null, low: null, high: null, approved: false, ...(x.price ?? {}) },
  };
}
/** Missing deal facts a public card could show, each with the deal field that fixes it. */
export function missingFacts(d: Pick<SdmDeal, 'propertyType' | 'beds' | 'baths' | 'sqft' | 'tier' | 'closeDate' | 'photos'>): [string, string][] {
  return ([[!d.propertyType, 'property type', 'propertyType'], [d.beds == null, 'beds', 'beds'], [d.baths == null, 'baths', 'baths'], [!d.sqft, 'square footage', 'sqft'], [!d.tier, 'rehab level', 'tier'], [!d.closeDate, 'close date', 'closeDate']] as [boolean, string, string][])
    .filter((x) => x[0]).map((x) => [x[1], x[2]]);
}

// ------------------------------------------------------------------ embed code
/** Plain iframe for the general map (no placement): width and height are fixed in the pasted code. */
export function embedSnippet(width: string, height: string, origin = location.origin) {
  const w = /^\d+(\.\d+)?(px|%)?$/.test(width.trim()) ? width.trim() : '100%';
  const h = /^\d+(px)?$/.test(height.trim()) ? height.trim().replace(/px$/, '') : '640';
  const wcss = /%$/.test(w) ? w : `${parseFloat(w)}px`;
  return `<iframe src="${origin}/proof" title="Homes RG has bought near you" loading="lazy"\n  style="display:block;width:${wcss};max-width:100%;height:${h}px;border:0;border-radius:12px"></iframe>`;
}
/** Responsive embed for a placement: the loader sizes the frame from the saved placement, so edits need no re-paste. */
export const responsiveSnippet = (p: Pick<Placement, 'id' | 'height'> & { width?: string }, origin = location.origin) => `<div data-rg-seller-deal-map="${p.id}" data-width="${p.width ?? '100%'}" data-height="${p.height}"></div>\n<script src="${origin}/proof/embed.js" async></script>`;
/** Fixed-height iframe for a placement: CTA and on/off still update live; a new size needs the code pasted again. */
export const fixedSnippet = (p: Pick<Placement, 'id' | 'width' | 'height'>, origin = location.origin) => `<iframe src="${origin}/proof/p/${p.id}" title="Homes RG has bought near you" loading="lazy"\n  style="display:block;width:${p.width};max-width:100%;height:${p.height}px;border:0;border-radius:12px"></iframe>`;

// ------------------------------------------------------------------ card status for Deal Map shortcuts
let index: Map<string, { status: string; cardId: string; canPublish: boolean }> | null = null;
/** Card status per transaction, for the Seller Deal Map action on a confirmed deal. */
export async function loadCardIndex() {
  const r = await apiGet<ListResp>('/api/proofcards');
  index = new Map(r.deals.map((d) => [d.txId, { status: d.status, cardId: d.cardId, canPublish: r.canPublish }]));
  return index;
}
export const cardFor = (txId: string | undefined | null) => (txId && index ? index.get(txId) ?? null : null);

// ------------------------------------------------------------------ the workspace
let openWs: HTMLElement | null = null;
export async function openSellerDealMap(h: SdmHooks, start: SdmStart = {}) {
  openWs?.remove(); current = null;
  const root = document.createElement('div'); root.className = 'sdm'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 'sdm-title');
  document.body.append(root); openWs = root; document.body.classList.add('sdm-active');
  const prevFocus = document.activeElement as HTMLElement | null;
  let tab: 'manage' | 'preview' | 'placements' = start.tab ?? 'manage';
  let data!: ListResp; let places: { canEdit: boolean; kinds: Record<string, string>; placements: Placement[]; templates: PlacementTemplate[] } | null = null;
  let sel: string | null = start.cardId ?? null; let draft: Draft | null = null; let preview: Preview | null = null; let msg = '';
  let editing = start.mode !== 'view'; let pane: 'draft' | 'live' = start.mode === 'view' ? 'live' : 'draft'; let phoneView: 'edit' | 'preview' = 'edit';
  let q = ''; let filter = 'all'; let previewTarget = ''; let previewWidth: 'desktop' | 'phone' = 'desktop';
  let pvTimer = 0; let pvSeq = 0;

  const close = (back = false) => {
    root.remove(); openWs = null; document.body.classList.remove('sdm-active');
    if (back && h.back) h.back(); else prevFocus?.focus?.();
    void loadCardIndex().then(() => h.onClose?.(), () => h.onClose?.());
  };
  const load = async () => { data = await apiGet<ListResp>('/api/proofcards'); index = new Map(data.deals.map((d) => [d.txId, { status: d.status, cardId: d.cardId, canPublish: data.canPublish }])); };
  const loadPlaces = async () => { const r = await apiGet<NonNullable<typeof places>>('/api/placements'); places = { ...r, templates: r.templates ?? [] }; };
  const deal = () => data.deals.find((d) => d.cardId === sel) ?? null;

  const readForm = (): Draft => {
    const f = root.querySelector<HTMLFormElement>('#sp-form'); if (!f || !draft) return draft!;
    const el = (n: string) => f.elements.namedItem(n) as HTMLInputElement | null;
    const radio = (n: string) => (f.querySelector(`input[name="${n}"]:checked`) as HTMLInputElement | null)?.value;
    const chk = (n: string) => !!el(n)?.checked;
    const num = (n: string) => { const x = Number(String(el(n)?.value ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(x) && x > 0 ? x : null; };
    const reviewText = (el('reviewText') as unknown as HTMLTextAreaElement | null)?.value.trim() ?? '';
    const mode = (radio('addrMode') ?? 'area') as AddrMode;
    const pm = (radio('priceMode') ?? 'hidden') as Draft['price']['mode'];
    const cm = (radio('closingMode') ?? 'month') as Draft['closing']['mode'];
    return {
      address: { mode, area: el('label')?.value.trim() ?? '', fullApproved: mode === 'full' && chk('fullOk') },
      show: { propertyType: chk('showType'), bedsBaths: chk('showBB'), sqft: chk('showSqft'), rehab: chk('showRehab'), photos: chk('showPhotos'), review: chk('showReview') },
      closing: { mode: cm, dateApproved: cm === 'date' && chk('dateOk') },
      photoIds: [...f.querySelectorAll<HTMLInputElement>('input[name="photo"]:checked')].map((x) => x.value),
      review: reviewText ? { text: reviewText, attribution: el('reviewBy')?.value.trim() ?? '', approved: chk('reviewOk') } : null,
      price: { mode: pm, basis: (radio('priceBasis') ?? 'purchase') as 'purchase' | 'sold', amount: pm === 'exact' ? num('priceAmount') : null, low: pm === 'range' ? num('priceLow') : null, high: pm === 'range' ? num('priceHigh') : null, approved: pm !== 'hidden' && chk('priceOk') },
    };
  };

  // ---------------------------------------------------------------- Manage Deals: list
  const listHtml = () => {
    const t = q.trim().toLowerCase();
    const rows = data.deals.filter((d) => (filter === 'all' || d.status === filter || (filter === 'published' && d.status === 'published-edits')) && (!t || `${d.address} ${d.city} ${d.card?.published?.label ?? ''} ${d.txId}`.toLowerCase().includes(t)));
    const counts = (s: string) => data.deals.filter((d) => d.status === s || (s === 'published' && d.status === 'published-edits')).length;
    return `<div class="sdm-list-tools"><label class="sdm-search"><span class="sr-only">Search confirmed closings</span><input type="search" data-sdm-q placeholder="Search address or area" value="${esc(q)}"></label>
      <div class="chips" role="group" aria-label="Filter by publishing status">${[['all', 'All', data.deals.length], ['not-started', 'Ready to Publish', counts('not-started')], ['draft', 'Draft', counts('draft')], ['published', 'Published', counts('published')]].map(([id, l, n]) => `<button type="button" class="chip" data-sdm-filter="${id}" aria-pressed="${filter === id}">${l} <span class="count">${n}</span></button>`).join('')}</div></div>
      <ul class="sdm-list" aria-label="Confirmed RG closings">${rows.map((d) => {
        const st = STATUS[d.status] ?? { label: d.status, cls: '', next: 'Open' };
        const area = d.card?.published?.label ?? (d.card?.draft ? (d.card.draft.address?.mode === 'masked' ? maskAddress(d.address) : d.card.draft.address?.mode === 'full' ? d.address : d.card.draft.address?.area ?? d.card.draft.label) : null);
        const miss = missingFacts(d);
        return `<li class="sdm-row${d.cardId === sel ? ' on' : ''}"><button type="button" class="sdm-open" data-sp-open="${esc(d.cardId)}" aria-current="${d.cardId === sel}">
          <span class="sdm-addr">${esc(d.address ?? d.txId)}</span>
          <span class="sdm-sub">${area ? `Public label: <strong>${esc(area)}</strong>` : '<em>No public label yet</em>'} · Closed ${esc(month(d.closeDate) ?? 'date not recorded')}</span>
          <span class="sdm-sub">${d.card?.publishedAt && d.card.published ? `Last published ${esc(day(d.card.publishedAt))}` : d.card?.unpublishedAt ? `Unpublished ${esc(day(d.card.unpublishedAt))}` : 'Never published'} · <span class="sdm-next">${esc(st.next)}</span></span>
          <span class="tag ${st.cls}">${esc(st.label)}</span></button>
          ${miss.length ? `<p class="sdm-miss">Missing: ${miss.map(([l, f]) => `<button type="button" class="linkish" data-edit-field="${esc(f)}" data-tx="${esc(d.txId)}">${esc(l)}</button>`).join(', ')}</p>` : ''}</li>`;
      }).join('') || `<li class="muted sdm-empty">${data.deals.length ? 'No closings match.' : 'No confirmed RG closings yet. A closing appears here after an admin or dispositions manager confirms it.'}</li>`}</ul>`;
  };

  // ---------------------------------------------------------------- Manage Deals: card editor (recorded value | show | public value)
  const pub = (k: string): string | null => {
    const c = preview?.card; if (!c) return null;
    const f = c.facts ?? {};
    switch (k) {
      case 'address': return c.label;
      case 'propertyType': return f.propertyType ?? null;
      case 'bedsBaths': return [f.beds != null ? `${f.beds} bd` : '', f.baths != null ? `${f.baths} ba` : ''].filter(Boolean).join(' · ') || null;
      case 'sqft': return f.sqft ? `${f.sqft.toLocaleString('en-US')} sq ft` : null;
      case 'rehab': return f.rehab ?? null;
      case 'closing': return c.closedLabel ?? null;
      case 'photos': return c.photos?.length ? `${c.photos.length} photo${c.photos.length === 1 ? '' : 's'}` : null;
      case 'review': return c.review ? `“${c.review.text.slice(0, 60)}${c.review.text.length > 60 ? '…' : ''}”` : null;
      case 'price': return c.price ? `${c.price.label} ${c.price.text}` : null;
    }
    return null;
  };
  const publicCell = (k: string) => { const v = pub(k); return `<span class="sdm-pub${v ? '' : ' off'}" data-pub="${k}">${v ? esc(v) : preview ? 'Not shown' : '…'}</span>`; };
  const fixLink = (d: SdmDeal, field: string) => `<button type="button" class="linkish" data-edit-field="${esc(field)}" data-tx="${esc(d.txId)}">Edit Deal Information</button>`;
  const factRow = (d: SdmDeal, name: string, key: ShowKey, title: string, recorded: string | null, field: string) => `<tr class="${recorded ? '' : 'none'}">
      <th scope="row">${esc(title)}</th>
      <td>${recorded ? esc(recorded) : `<em>Not recorded</em> · ${fixLink(d, field)}`}</td>
      <td><label class="sdm-show"><input type="checkbox" name="${name}"${draft!.show[key] ? ' checked' : ''}${recorded ? '' : ' disabled'}>${draft!.show[key] && recorded ? EYE : EYE_OFF}<span>Show on seller card</span></label></td>
      <td>${publicCell(key === 'bedsBaths' ? 'bedsBaths' : key)}</td></tr>`;

  const editorHtml = () => {
    const d = deal();
    if (!d || !draft) return `<div class="sdm-empty-editor"><p>Choose a confirmed closing to build or edit its seller card.</p><p class="muted small">Only confirmed RG closings can appear on the Seller Deal Map. The public feed carries only approved fields: ${esc(data.publicFields.join(', '))}.</p></div>`;
    const c = d.card; const live = c?.published ?? null; const p = draft.price; const a = draft.address; const can = data.canPublish;
    const st = STATUS[d.status] ?? { label: d.status, cls: '' };
    const bb = [d.beds != null ? `${d.beds} bd` : '', d.baths != null ? `${d.baths} ba` : ''].filter(Boolean).join(' · ') || null;
    const masked = maskAddress(d.address);
    const rec = (b: 'purchase' | 'sold') => d[BASIS[b].from];
    const dis = can ? '' : ' disabled';
    const head = `<div class="sdm-ed-head"><div><h3>${esc(d.address ?? d.txId)}</h3><p class="muted small">${esc([d.city, d.zip].filter(Boolean).join(' '))} · Transaction ${esc(d.txId)} · confirmed ${esc(day(d.verifiedAt))}</p></div><span class="tag ${st.cls}">${esc(st.label)}</span></div>`;
    if (!editing && live) {
      return `${head}<div class="sdm-liveonly"><p class="sdm-seen-h">Live card · version ${c?.publishedVersion ?? 1} · published ${esc(when(c?.publishedAt))} by ${esc(c?.publishedBy ?? '')}</p>
        ${d.status === 'published-edits' ? '<p class="notice warn small">There are saved draft changes that are not published yet.</p>' : ''}
        <div class="sp-seen"><div class="sp-seen-col"><p class="sp-seen-h">Pin preview</p><div class="sp-seen-pin">${pinPreviewHtml(live)}</div></div><div class="sp-seen-col"><p class="sp-seen-h">Details panel</p><div class="sp-seen-side">${detailHtml(live)}</div></div></div>
        <div class="modal-actions">${can ? '<button type="button" class="btn" data-sdm-edit>Edit Seller Card</button>' : '<span class="muted small">Only Seller Deal Map publishers can edit this card.</span>'}<a class="btn ghost" href="/proof" target="_blank" rel="noopener">Open Live Map</a></div></div>
        ${historyHtml(c)}`;
    }
    const form = `<form id="sp-form" class="sp-form sdm-form" novalidate>
      ${can ? '' : '<p class="notice warn small">You can view this card. Only Seller Deal Map publishers can change or publish it.</p>'}
      <fieldset${dis}><legend>Address on the card</legend>
        <div class="seg" role="radiogroup" aria-label="Address on the card">${(['area', 'masked', 'full'] as const).map((m) => `<label><input type="radio" name="addrMode" value="${m}"${a.mode === m ? ' checked' : ''}><span>${m === 'area' ? 'Area Only' : m === 'masked' ? 'Masked Address' : 'Full Address'}</span></label>`).join('')}</div>
        <div class="sdm-addr-grid"><span class="k">Recorded</span><span>${esc([d.address, d.city].filter(Boolean).join(', '))}</span><span class="k">Public value</span>${publicCell('address')}</div>
        <div class="sp-addr-area"${a.mode === 'area' ? '' : ' hidden'}><label>Area label <input name="label" value="${esc(a.area)}" maxlength="80" aria-describedby="sp-label-help"></label>
          <p class="muted small" id="sp-label-help">An area (“${esc(d.suggestedLabel)}”) or a block (“1200 block of Plantation Blvd”). Never a house number. <button type="button" class="linkish" data-sp-suggest>Use the suggestion</button></p></div>
        <p class="sp-addr-masked muted small"${a.mode === 'masked' ? '' : ' hidden'}>Visitors see <strong>${esc(masked ? `${masked}${d.city ? `, ${d.city}` : ''}` : 'no house number to mask; use Area Only')}</strong>: the ending digits of the house number are hidden.</p>
        <div class="sp-addr-full"${a.mode === 'full' ? '' : ' hidden'}><label class="chk"><input type="checkbox" name="fullOk"${a.fullApproved ? ' checked' : ''}> Approved to show the full street address publicly (the seller agreed)</label></div>
        <p class="muted small">The map pin is always approximate (about 150–850 m from the home, the same spot every time).</p></fieldset>
      <fieldset${dis}><legend>Property facts</legend>
        <table class="sdm-fields"><thead><tr><th scope="col">Field</th><th scope="col">Recorded deal value</th><th scope="col">Visibility</th><th scope="col">Public value</th></tr></thead><tbody>
          ${factRow(d, 'showType', 'propertyType', 'Property type', typeLabel(d.propertyType), 'propertyType')}
          ${factRow(d, 'showBB', 'bedsBaths', 'Beds and baths', bb, d.beds == null ? 'beds' : 'baths')}
          ${factRow(d, 'showSqft', 'sqft', 'Square footage', d.sqft ? `${Math.round(d.sqft).toLocaleString('en-US')} sq ft` : null, 'sqft')}
          ${factRow(d, 'showRehab', 'rehab', 'Rehab level', d.tier ? TIER[d.tier] ?? d.tier : null, 'tier')}
        </tbody></table>
        <p class="muted small">Fixing a recorded fact is done on the deal (Edit Deal Information). The checkboxes only control what the public card shows.</p></fieldset>
      <fieldset${dis}><legend>Closing date</legend>
        <div class="sdm-addr-grid"><span class="k">Recorded</span><span>${d.closeDate ? esc(fullDate(d.closeDate) ?? d.closeDate) : `<em>Not recorded</em> · ${fixLink(d, 'closeDate')}`}</span><span class="k">Public value</span>${publicCell('closing')}</div>
        <div class="seg" role="radiogroup" aria-label="Closing date on the card">${(['month', 'date', 'off'] as const).map((m) => `<label><input type="radio" name="closingMode" value="${m}"${draft!.closing.mode === m ? ' checked' : ''}><span>${m === 'month' ? 'Month and year' : m === 'date' ? 'Full date (approval)' : 'Hide'}</span></label>`).join('')}</div>
        <label class="chk sp-date-ok"${draft.closing.mode === 'date' ? '' : ' hidden'}><input type="checkbox" name="dateOk"${draft.closing.dateApproved ? ' checked' : ''}> Approved to show the full closing date</label></fieldset>
      <fieldset${dis}><legend>Photos</legend>
        <div class="sdm-addr-grid"><span class="k">Recorded</span><span>${d.photos.length ? `${d.photos.length} photo${d.photos.length === 1 ? '' : 's'} on the deal` : `<em>None on the deal</em> · ${fixLink(d, 'photos')}`}</span><span class="k">Public value</span>${publicCell('photos')}</div>
        <label class="sdm-show"><input type="checkbox" name="showPhotos"${draft.show.photos ? ' checked' : ''}>${draft.show.photos ? EYE : EYE_OFF}<span>Show on seller card</span></label>
        ${d.photos.length ? `<div class="sp-photos">${d.photos.map((ph) => `<label class="sp-photo"><input type="checkbox" name="photo" value="${esc(ph.id)}"${draft!.photoIds.includes(ph.id) ? ' checked' : ''}><img src="/api/photos/${encodeURIComponent(ph.id)}" alt="Deal photo" loading="lazy"><span>Approve for the public card</span></label>`).join('')}</div>` : ''}</fieldset>
      <fieldset${dis}><legend>Seller review</legend>
        <label class="sdm-show"><input type="checkbox" name="showReview"${draft.show.review ? ' checked' : ''}>${draft.show.review ? EYE : EYE_OFF}<span>Show on seller card</span></label>
        <label>Review text <textarea name="reviewText" rows="2" maxlength="600" placeholder="Only a review the seller agreed to share publicly">${esc(draft.review?.text ?? '')}</textarea></label>
        <label>Attribution <input name="reviewBy" maxlength="60" value="${esc(draft.review?.attribution ?? '')}" placeholder="e.g. Seller, Jackson"></label>
        <label class="chk"><input type="checkbox" name="reviewOk"${draft.review?.approved ? ' checked' : ''}> The seller approved this review for public use</label>
        <div class="sdm-addr-grid"><span class="k">Public value</span>${publicCell('review')}</div></fieldset>
      <fieldset${dis}><legend>Price</legend>
        <div class="sp-basis">${(['purchase', 'sold'] as const).map((b) => `<label class="sp-show${rec(b) == null ? ' none' : ''}"><input type="radio" name="priceBasis" value="${b}"${p.basis === b ? ' checked' : ''}${rec(b) == null ? ' disabled' : ''}><span class="k">${BASIS[b].label}</span><span class="v">Recorded ${rec(b) == null ? `amount: <em>Not recorded</em> · ${fixLink(d, b === 'purchase' ? 'contractPrice' : 'dispoPrice')}` : `<strong>${esc(usd(rec(b)))}</strong>`} · ${esc(BASIS[b].source)}</span></label>`).join('')}</div>
        <div class="seg" role="radiogroup" aria-label="Price on the card">${(['hidden', 'exact', 'range'] as const).map((m) => `<label><input type="radio" name="priceMode" value="${m}"${p.mode === m ? ' checked' : ''}><span>${m === 'hidden' ? 'Hidden' : m === 'exact' ? 'Exact amount' : 'Range'}</span></label>`).join('')}</div>
        <div class="sp-price"${p.mode === 'hidden' ? ' hidden' : ''}>
          <label class="pm-exact"${p.mode === 'exact' ? '' : ' hidden'}>Public amount <input name="priceAmount" inputmode="numeric" value="${p.amount ?? ''}" placeholder="${esc(String(rec(p.basis) ?? ''))}"></label>
          <span class="pm-range"${p.mode === 'range' ? '' : ' hidden'}><label>Low <input name="priceLow" inputmode="numeric" value="${p.low ?? ''}"></label><label>High <input name="priceHigh" inputmode="numeric" value="${p.high ?? ''}"></label></span>
          <label class="chk"><input type="checkbox" name="priceOk"${p.approved ? ' checked' : ''}> Approved to show this price on this card</label></div>
        <div class="sdm-addr-grid"><span class="k">Public value</span>${publicCell('price')}</div>
        <p class="muted small">Hidden by default. The recorded amount stays internal; visitors see only the approved display value, labelled as the basis you chose. Fees and margins are never public.</p></fieldset>
      <div class="sp-status" role="status" aria-live="polite">${msg}</div>
      <div class="modal-actions sp-acts">
        <button type="button" class="btn secondary" data-sp="save"${dis}>Save Draft</button>
        <button type="button" class="btn primary" data-sp="publish"${dis}>${live ? 'Publish Update' : 'Publish Seller Card'}</button>
        ${live ? `<button type="button" class="btn quiet danger" data-sp="unpublish"${dis}>Unpublish</button>` : ''}
      </div>
      <p class="muted small">Saving a draft never changes the public map. ${live ? `Live since ${esc(when(c?.publishedAt))} (version ${c?.publishedVersion}) by ${esc(c?.publishedBy ?? '')}.` : 'Not on the public map.'}</p>
    </form>`;
    const pv = `<section class="sp-preview sdm-preview" aria-labelledby="sp-seen-t"><div class="sdm-pv-head"><h4 id="sp-seen-t">As sellers see it</h4>
        <div class="seg sm" role="radiogroup" aria-label="Which card">${[['draft', 'Draft Preview'], ['live', 'Live Card']].map(([v, l]) => `<label><input type="radio" name="sdmPane" value="${v}"${pane === v ? ' checked' : ''}${v === 'live' && !live ? ' disabled' : ''}><span>${l}</span></label>`).join('')}</div></div>
      ${pane === 'live' && live ? `<p class="muted small">The card on the public map now (version ${c?.publishedVersion}).</p><div class="sp-seen"><div class="sp-seen-col"><p class="sp-seen-h">Pin preview</p><div class="sp-seen-pin">${pinPreviewHtml(live)}</div></div><div class="sp-seen-col"><p class="sp-seen-h">Details panel</p><div class="sp-seen-side">${detailHtml(live)}</div></div></div>` : seenHtml(d)}
    </section>`;
    return `${head}<div class="sdm-phone-tabs seg" role="radiogroup" aria-label="Editor view">${[['edit', 'Edit'], ['preview', 'Preview']].map(([v, l]) => `<label><input type="radio" name="sdmPhone" value="${v}"${phoneView === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <div class="sdm-ed-grid" data-phone="${phoneView}"><div class="sdm-ed-form">${form}</div><div class="sdm-ed-pv">${pv}</div></div>${historyHtml(c)}`;
  };
  const historyHtml = (c: Card | null | undefined) => (c?.history?.length ? `<details class="sp-hist"><summary>Publishing activity (${c.history.length})</summary><ol>${c.history.slice().reverse().map((x) => `<li>${esc(ACTION[x.action] ?? x.action)} · ${esc(x.by)} · ${esc(when(x.at))}${x.data?.version ? ` · version ${esc(String(x.data.version))}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}</li>`).join('')}</ol></details>` : '');
  const seenHtml = (d: SdmDeal) => {
    if (!preview) return '<p class="muted small">Loading the preview…</p>';
    if (!preview.card) return `<div class="notice warn"><strong>Not publishable yet.</strong><ul>${preview.problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
    const photoUrl = (p: { id: string }) => `/api/photos/${encodeURIComponent(p.id)}`; // drafts: staff copy of the approved photos
    return `<div class="sp-seen">
        <div class="sp-seen-col"><p class="sp-seen-h">Pin preview</p><div class="sp-seen-pin">${pinPreviewHtml(preview.card, 0, { photoUrl })}</div></div>
        <div class="sp-seen-col"><p class="sp-seen-h">Details panel</p><div class="sp-seen-side">${detailHtml(preview.card, 0, { photoUrl })}</div></div>
      </div>
      <div class="sp-omit"><p class="sp-seen-h">Not shown to visitors</p>${preview.omitted.length ? `<ul>${preview.omitted.map((o) => `<li><strong>${esc(o.field)}</strong> · ${esc(o.why)}</li>`).join('')}</ul>` : '<p class="muted small">Every field is shown.</p>'}</div>
      <p class="muted small">Hidden fields are left out of the public payload entirely. ${d.address && preview.card.labelKind !== 'full' && !JSON.stringify(preview.card).includes(String(d.address).split(',')[0]) ? 'The street address is not in the feed entry.' : ''}</p>
      <details><summary>Feed entry (exact public payload)</summary><pre>${esc(JSON.stringify(preview.card, null, 1))}</pre></details>`;
  };

  // ---------------------------------------------------------------- Preview Public Map
  const previewHtml = () => {
    const list = places?.placements ?? [];
    const p = list.find((x) => x.id === previewTarget) ?? null;
    const src = p ? `/proof/p/${p.id}?preview=1` : '/proof?preview=1';
    const h = p ? p.height : 700;
    return `<div class="sdm-pv-tools">
        <label>Show <select data-sdm-target><option value="">General map (standalone)</option>${list.map((x) => `<option value="${esc(x.id)}"${x.id === previewTarget ? ' selected' : ''}>${esc(x.name)} · ${esc(places!.kinds[x.kind] ?? x.kind)}${x.active ? '' : ' (inactive)'}</option>`).join('')}</select></label>
        <div class="seg sm" role="radiogroup" aria-label="Preview width">${[['desktop', 'Desktop'], ['phone', 'Phone']].map(([v, l]) => `<label><input type="radio" name="sdmWidth" value="${v}"${previewWidth === v ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
        <a class="btn secondary" href="${p ? `/proof/p/${esc(p.id)}` : '/proof'}" target="_blank" rel="noopener">Open Live Map</a></div>
      <p class="muted small">${p ? `The “${esc(p.name)}” placement: its own CTA (${p.cta.enabled ? `“${esc(p.cta.label)}”, ${p.cta.position} the map` : 'none'}), ${esc(p.width)} × ${p.height}px.${p.active ? '' : ' This placement is inactive, so its page shows the unavailable notice.'}` : 'The standalone public page. The general embed has no CTA; registered placements can have their own.'} Preview visits are not counted as placement activity. Address searches here use your browser’s daily search allowance.</p>
      <div class="sdm-frame-box ${previewWidth}"><iframe class="sdm-frame" src="${esc(src)}" title="Public Seller Deal Map preview" style="height:${previewWidth === 'phone' ? 720 : Math.max(h, 640)}px"></iframe></div>`;
  };

  // ---------------------------------------------------------------- Placements
  const statCell = (s: Counts) => `<span class="sdm-stats"><span><strong>${s.load}</strong> loads</span><span><strong>${s.search}</strong> searches</span><span><strong>${s.open}</strong> card opens</span><span><strong>${s.cta}</strong> CTA clicks</span><span>${s.conversion ? `<strong>${s.conversion}</strong> conversions` : '<span class="muted">Conversions not reported</span>'}</span></span>`;
  const placementsHtml = () => {
    if (!places) return '<p class="muted">Loading placements…</p>';
    const list = places.placements;
    return `<div class="sdm-pl-head"><p class="muted small">Websites, funnels and landing pages where the map appears. Each has a stable embed URL; CTA, size and on/off changes apply through the existing embed. Every placement shows the same published deals.</p>
      ${places.canEdit ? `<div class="sdm-pl-new"><button type="button" class="btn" data-pl-new>Register placement</button><button type="button" class="btn secondary" data-pl-from-tpl${places.templates.length ? '' : ' disabled aria-describedby="pl-no-tpl"'}>Start from Template</button>${places.templates.length ? '' : '<span class="muted small" id="pl-no-tpl">No templates yet. Use Save as Template on a placement or in the editor.</span>'}</div>` : ''}</div>
      ${list.length ? `<div class="sdm-pl-scroll"><table class="sdm-pl"><thead><tr><th scope="col">Placement</th><th scope="col">Page</th><th scope="col">State</th><th scope="col">CTA</th><th scope="col">Last edited</th><th scope="col">Last seen</th><th scope="col">Activity (30 days)</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${list.map((p) => `<tr data-pl="${esc(p.id)}"${p.active ? '' : ' class="inactive"'}>
        <th scope="row"><strong>${esc(p.name)}</strong><span class="muted small">${esc(places!.kinds[p.kind] ?? p.kind)} · ${esc(p.id)}</span></th>
        <td><a href="${esc(p.pageUrl)}" target="_blank" rel="noopener" class="sdm-url">${esc(p.pageUrl)}</a></td>
        <td><span class="tag ${p.active ? 'approved' : ''}">${p.active ? 'Active' : 'Inactive'}</span></td>
        <td>${p.cta.enabled ? `“${esc(p.cta.label)}”<span class="muted small">${esc(p.cta.position)} the map</span>` : '<span class="muted">None</span>'}</td>
        <td>${esc(day(p.updatedAt))}<span class="muted small">${esc(p.updatedBy.split('@')[0])}</span></td>
        <td>${p.lastSeenAt ? esc(when(p.lastSeenAt)) : '<span class="muted">Registered · no load observed yet</span>'}</td>
        <td>${statCell(p.stats.last30)}</td>
        <td class="sdm-pl-acts"><a class="btn ghost sm" href="${esc(p.pageUrl)}" target="_blank" rel="noopener">Open Page</a><button type="button" class="btn ghost sm" data-pl-preview="${esc(p.id)}">Preview</button>${places!.canEdit ? `<button type="button" class="btn ghost sm" data-pl-edit="${esc(p.id)}">Edit</button>` : ''}<button type="button" class="btn ghost sm" data-pl-copy="${esc(p.id)}">Copy Embed</button>${places!.canEdit ? `<button type="button" class="btn ghost sm" data-pl-dup="${esc(p.id)}">Duplicate</button><button type="button" class="btn ghost sm" data-pl-save-tpl="${esc(p.id)}">Save as Template</button><button type="button" class="btn ghost sm" data-pl-active="${esc(p.id)}" data-on="${p.active ? '0' : '1'}">${p.active ? 'Deactivate' : 'Activate'}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="sdm-empty">No placements registered yet. Register the website or funnel page where the map will appear to get its embed code.</p>'}
      ${templatesHtml()}
      <details class="sp-embed"><summary>General embed (no placement)</summary><p class="muted small">A plain iframe of the general map, with no CTA and no activity counts. Register a placement instead to get a CTA, live size changes and activity.</p><textarea class="sp-snippet" readonly rows="3" aria-label="General iframe snippet">${esc(embedSnippet('100%', '640'))}</textarea></details>`;
  };
  const templatesHtml = () => {
    const ts = places!.templates; if (!ts.length && !places!.canEdit) return '';
    return `<section class="sdm-tpls" aria-labelledby="pl-tpl-h"><h3 id="pl-tpl-h">Placement templates</h3>
      <p class="muted small">Saved setups (size, embed mode and CTA) to start a new placement from. A template is not on any page: it has no embed code or activity.</p>
      ${ts.length ? `<ul class="sdm-tpl-list">${ts.map((t) => `<li data-tpl="${esc(t.id)}"><div><strong>${esc(t.name)}</strong><span class="muted small">${esc(setupLine(t))}${t.cta.enabled ? ` → ${esc(t.cta.url)}` : ''}</span></div>${places!.canEdit ? `<span class="sdm-tpl-acts"><button type="button" class="btn ghost sm" data-pl-use-tpl="${esc(t.id)}">Start from This</button><button type="button" class="btn ghost sm" data-pl-del-tpl="${esc(t.id)}">Delete</button></span>` : ''}</li>`).join('')}</ul>` : '<p class="sdm-empty small">No templates saved yet.</p>'}</section>`;
  };
  /** Name a template from a setup (a placement, or the editor's unsaved draft) and save it. */
  const saveTemplateDialog = (setup: { width: string; height: number; mode: EmbedMode; kind?: string; cta: Placement['cta'] }, suggested: string, fromPlacement: string | null, back: HTMLElement | null) => {
    const box = document.createElement('div'); box.className = 'modal sdm-tpl-modal';
    box.innerHTML = `<form class="modal-card form-card" novalidate role="dialog" aria-modal="true" aria-labelledby="tpl-t">
      <h2 id="tpl-t">Save as Template</h2>
      <p class="muted small">Saves this size, embed mode and CTA under a name, to start new placements from. The page URL is not saved, and the template has no embed code or activity.</p>
      <p class="sdm-tpl-setup"><strong>${esc(setupLine(setup))}</strong>${setup.cta.enabled ? `<span class="muted small">CTA goes to ${esc(setup.cta.url)}</span>` : ''}</p>
      <label>Template name<input name="name" maxlength="80" value="${esc(suggested)}" placeholder="e.g. Compact Funnel · CTA Above" required><span class="fe" data-fe="name"></span></label>
      <p class="fd-err err" role="alert"></p>
      <div class="modal-actions"><button type="submit" class="btn primary">Save Template</button><button type="button" class="btn ghost" data-tpl-cancel>Cancel</button></div></form>`;
    root.append(box);
    const f = box.querySelector('form')!; const name = f.elements.namedItem('name') as HTMLInputElement;
    const done = () => { box.remove(); back?.focus(); };
    box.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); done(); } });
    box.querySelector('[data-tpl-cancel]')!.addEventListener('click', done);
    f.addEventListener('submit', async (e) => {
      e.preventDefault(); const fe = f.querySelector<HTMLElement>('[data-fe="name"]')!; fe.textContent = ''; name.classList.remove('invalid'); name.removeAttribute('aria-invalid');
      try {
        const t = await apiPost<PlacementTemplate>('/api/placementtemplates', { ...setup, name: name.value.trim(), fromPlacement });
        await loadPlaces(); done(); if (root.querySelector('.sdm-view[data-tab="placements"]') && !root.querySelector('.sdm-pl-modal')) render();
        h.toast(`Template “${t.name}” saved. Start a new placement from it with Start from Template.`);
      } catch (er) {
        const m = (er as Error & { fields?: Record<string, string> }).fields?.name ?? (er as Error).message;
        fe.textContent = m; name.classList.add('invalid'); name.setAttribute('aria-invalid', 'true'); name.focus();
      }
    });
    name.focus(); name.select();
  };
  /** Start from Template: pick a saved setup, then open the register editor prefilled with it. */
  const chooseTemplateDialog = (back: HTMLElement | null) => {
    const ts = places!.templates; if (!ts.length) return;
    const box = document.createElement('div'); box.className = 'modal sdm-tpl-modal';
    box.innerHTML = `<form class="modal-card form-card" novalidate role="dialog" aria-modal="true" aria-labelledby="tplc-t">
      <h2 id="tplc-t">Start from Template</h2>
      <p class="muted small">The new placement starts with the template’s size, embed mode and CTA. You confirm them in the preview, enter the page URL, then register it.</p>
      <fieldset class="sdm-tpl-pick"><legend class="sr-only">Template</legend>${ts.map((t, i) => `<label class="sdm-tpl-opt"><input type="radio" name="tpl" value="${esc(t.id)}"${i ? '' : ' checked'}><span><strong>${esc(t.name)}</strong><span class="muted small">${esc(setupLine(t))}</span></span></label>`).join('')}</fieldset>
      <div class="modal-actions"><button type="submit" class="btn primary">Continue to Preview</button><button type="button" class="btn ghost" data-tpl-cancel>Cancel</button></div></form>`;
    root.append(box);
    const f = box.querySelector('form')!;
    const done = (refocus = true) => { box.remove(); if (refocus) back?.focus(); };
    box.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); done(); } });
    box.querySelector('[data-tpl-cancel]')!.addEventListener('click', () => done());
    f.addEventListener('submit', (e) => { e.preventDefault(); const id = (f.querySelector('input[name=tpl]:checked') as HTMLInputElement | null)?.value; const t = ts.find((x) => x.id === id); done(false); if (t) placementDialog(null, { template: t, back }); });
    (f.querySelector('input[name=tpl]:checked') as HTMLElement | null)?.focus();
  };
  /** Register / Edit Placement: settings beside a live preview of the actual seller-facing map with the draft CTA.
   *  Desktop, Phone and Custom sizes; in Custom, drag the right edge (preview width) or the bottom edge (height).
   *  Nothing is saved or counted until Register Placement / Save Changes; Cancel leaves the live placement as it was. */
  const placementDialog = (p: Placement | null, opt: { template?: PlacementTemplate; duplicate?: Placement; back?: HTMLElement | null } = {}) => {
    const tpl = p ? undefined : opt.template; const dup = p ? undefined : opt.duplicate;
    const seed = dup ?? tpl;
    const v = p ?? { id: 'PLC-NEW', name: dup ? `${dup.name} (copy)` : tpl?.name ?? '', kind: dup?.kind ?? tpl?.kind ?? 'website', pageUrl: '', width: seed?.width ?? '100%', height: seed?.height ?? 640, mode: seed?.mode ?? 'responsive', cta: seed ? { ...seed.cta } : { enabled: false, label: 'Get my cash offer', url: '', position: 'below' } } as unknown as Placement;
    const vMode: EmbedMode = v.mode ?? 'responsive';
    const title = p ? `Edit Placement · ${esc(p.name)}` : dup ? `Duplicate Placement · ${esc(dup.name)}` : tpl ? `Register from Template · ${esc(tpl.name)}` : 'Register Placement';
    const PRESET = { desktop: 1024, phone: 390 } as const;
    const fixedPx = /^(\d{3,4})px$/.exec(v.width)?.[1];
    let mode: 'desktop' | 'phone' | 'custom' = fixedPx ? 'custom' : 'desktop';
    let pvW = fixedPx ? Number(fixedPx) : PRESET.desktop;
    const box = document.createElement('div'); box.className = 'modal sdm-pl-modal';
    box.innerHTML = `<form class="modal-card form-card sdm-pl-card" novalidate role="dialog" aria-modal="true" aria-labelledby="pl-t">
      <header class="sdm-pl-head"><h2 id="pl-t">${title}</h2><button type="button" class="x" data-pl-cancel aria-label="Close without saving">×</button></header>
      <div class="sdm-pl-grid">
        <div class="sdm-pl-settings">
          ${dup ? `<p class="sdm-pl-note">Copied size, embed mode and CTA from <strong>${esc(dup.name)}</strong>. The copy gets its own id, embed code, on/off state and activity counts; ${esc(dup.name)} keeps its settings and history.</p>` : tpl ? `<p class="sdm-pl-note">Started from template <strong>${esc(tpl.name)}</strong>. Confirm the size and CTA in the preview, enter the page URL and confirm the name.</p>` : ''}
          <label>Placement name<input name="name" value="${esc(v.name)}" maxlength="80" placeholder="e.g. Website homepage" required><span class="fe" data-fe="name"></span></label>
          <label>Type<select name="kind">${Object.entries(places!.kinds).map(([k2, l]) => `<option value="${k2}"${v.kind === k2 ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><span class="fe" data-fe="kind"></span></label>
          <label>Page URL<input name="pageUrl" value="${esc(v.pageUrl)}" placeholder="https://www.example.com/sold-homes" required${dup ? ' aria-describedby="pl-dup-h"' : ''}>${dup ? `<span class="hint" id="pl-dup-h">Must be a different page than the original (${esc(dup.pageUrl)}).</span>` : ''}<span class="fe" data-fe="pageUrl"></span></label>
          <fieldset class="sdm-pl-size"><legend>Embed size (saved)</legend>
            <label>Embed width<input name="width" value="${esc(v.width)}" placeholder="100%"><span class="hint">100% fills the website or funnel container. Or a fixed width, such as 900px.</span><span class="fe" data-fe="width"></span></label>
            <label>Height (px)<input name="height" inputmode="numeric" value="${esc(String(v.height))}" placeholder="640"><span class="hint">360 to 1600. Drag the preview’s bottom edge or type it.</span><span class="fe" data-fe="height"></span></label>
          </fieldset>
          <fieldset class="sdm-pl-mode"><legend>Embed mode</legend>
            <label class="chk"><input type="radio" name="mode" value="responsive"${vMode === 'responsive' ? ' checked' : ''}> Responsive embed (recommended)<span class="hint">Size changes saved here apply without re-pasting.</span></label>
            <label class="chk"><input type="radio" name="mode" value="fixed"${vMode === 'fixed' ? ' checked' : ''}> Fixed iframe<span class="hint">For pages that block scripts. A new size means pasting the code again.</span></label>
          </fieldset>
          <fieldset><legend>Call to action</legend>
            <label class="chk"><input type="checkbox" name="ctaOn"${v.cta.enabled ? ' checked' : ''}> Show a CTA button on this placement</label>
            <div class="sdm-cta-fields"${v.cta.enabled ? '' : ' hidden'}>
              <label>Button label<input name="ctaLabel" maxlength="40" value="${esc(v.cta.label)}"><span class="fe" data-fe="ctaLabel"></span></label>
              <label>Destination<input name="ctaUrl" value="${esc(v.cta.url)}" placeholder="https://www.example.com/get-offer"><span class="fe" data-fe="ctaUrl"></span></label>
              <label>Position<select name="ctaPos"><option value="above"${v.cta.position === 'above' ? ' selected' : ''}>Above the map</option><option value="below"${v.cta.position === 'below' ? ' selected' : ''}>Below the map</option></select></label>
            </div></fieldset>
        </div>
        <section class="sdm-pl-preview" aria-label="Live preview">
          <div class="sdm-pl-tools">
            <div class="seg sm" role="radiogroup" aria-label="Preview size">${(['desktop', 'phone', 'custom'] as const).map((m) => `<label><input type="radio" name="pvMode" value="${m}"${mode === m ? ' checked' : ''}><span>${m[0].toUpperCase()}${m.slice(1)}</span></label>`).join('')}</div>
            <label class="sdm-pl-num">Preview width<input name="pvW" inputmode="numeric" value="${pvW}" aria-describedby="pl-pvw-h"><span>px</span></label>
            <label class="sdm-pl-num">Height<input name="pvH" inputmode="numeric" value="${v.height}"><span>px</span></label>
            <span class="sdm-pl-dims" aria-live="polite"></span>
          </div>
          <p class="hint" id="pl-pvw-h">Preview width is only for testing here; the saved embed width is set on the left. The map switches between side-by-side and stacked at the width you preview.</p>
          <div class="sdm-pl-stage"><div class="sdm-pl-frame">
            <iframe class="sdm-pl-iframe" title="Live preview of this placement" src="/proof?preview=1&amp;draft=1"></iframe>
            <div class="sdm-pl-drag-e" data-drag="w" role="slider" tabindex="0" aria-label="Preview width" aria-valuemin="280" aria-valuemax="1600"></div>
            <div class="sdm-pl-drag-s" data-drag="h" role="slider" tabindex="0" aria-label="Height" aria-valuemin="360" aria-valuemax="1600"></div>
            <div class="sdm-pl-drag-se" data-drag="wh" aria-hidden="true"></div>
          </div></div>
          <p class="muted small">Staff previews are not counted as placement activity. ${p ? 'The live placement keeps its saved settings until you choose Save Changes.' : 'Nothing is registered until you choose Register Placement.'}</p>
        </section>
      </div>
      <section class="sdm-output"><h3>Embed code</h3><div class="sdm-mock" data-mock></div>
        <p class="muted small">Copy Embed on the Placements list copies the code for the embed mode chosen above.</p>
        <p class="small"><strong>Responsive embed (recommended).</strong> Paste once. The frame uses the width and height saved here, and later changes to size, CTA or on/off apply without re-pasting. The host page must allow scripts from this site.</p>
        <textarea class="sp-snippet" readonly rows="2" data-snip="responsive" aria-label="Responsive embed code"></textarea>
        <p class="small"><strong>Simple fixed-height iframe.</strong> Works where scripts are not allowed. CTA and on/off changes still apply, but the frame keeps the width and height in the pasted code; a new size means pasting the code again.</p>
        <textarea class="sp-snippet" readonly rows="3" data-snip="fixed" aria-label="Fixed-height iframe code"></textarea>
        <p class="muted small">${p ? `Stable embed URL: <code>${esc(location.origin)}/proof/p/${esc(p.id)}</code>` : 'The placement id (PLC-…) is assigned when you register it; copy the code after registering.'}</p></section>
      <p class="fd-err err" role="alert"></p>
      <div class="modal-actions sdm-pl-foot"><button type="submit" class="btn primary">${p ? 'Save Changes' : dup ? 'Register Duplicate' : 'Register Placement'}</button><button type="button" class="btn ghost" data-pl-cancel>Cancel</button><button type="button" class="btn ghost" data-pl-dlg-tpl>Save as Template</button></div></form>`;
    root.append(box);
    const f = box.querySelector('form')!;
    const inp = (n: string) => f.elements.namedItem(n) as HTMLInputElement;
    const val = (n: string) => (inp(n)?.value ?? '').trim();
    const modeNow = (): EmbedMode => ((f.querySelector('input[name=mode]:checked') as HTMLInputElement | null)?.value as EmbedMode) ?? 'responsive';
    const body = () => ({ name: val('name'), kind: val('kind'), pageUrl: val('pageUrl'), width: val('width') || '100%', height: Number(val('height')), mode: modeNow(), cta: { enabled: inp('ctaOn').checked, label: val('ctaLabel'), url: val('ctaUrl'), position: val('ctaPos') as 'above' | 'below' } });
    const frame = box.querySelector<HTMLElement>('.sdm-pl-frame')!; const ifr = box.querySelector<HTMLIFrameElement>('.sdm-pl-iframe')!;
    const clampW = (n: number) => Math.max(280, Math.min(1600, Math.round(n))); const clampH = (n: number) => Math.max(360, Math.min(1600, Math.round(n)));
    const sendCta = () => ifr.contentWindow?.postMessage({ type: 'rg-sdm:preview', cta: body().cta }, location.origin);
    const onMsg = (e: MessageEvent) => { if (e.source === ifr.contentWindow && e.data?.type === 'rg-sdm:preview-ready') sendCta(); };
    window.addEventListener('message', onMsg);
    /** Size the preview frame: width from the mode (or a fixed embed width), height from the height field. */
    const sizeFrame = () => {
      const hv = Number(val('height')); const hh = Number.isFinite(hv) && hv > 0 ? clampH(hv) : v.height;
      const w = mode === 'desktop' ? PRESET.desktop : mode === 'phone' ? PRESET.phone : pvW;
      frame.style.width = `${w}px`; frame.style.height = `${hh}px`;
      if (document.activeElement !== inp('pvW')) inp('pvW').value = String(w);
      if (document.activeElement !== inp('pvH')) inp('pvH').value = String(hh);
      inp('pvW').readOnly = mode !== 'custom'; frame.classList.toggle('custom', mode === 'custom');
      box.querySelector('.sdm-pl-dims')!.textContent = `${w} × ${hh} px`;
      for (const s of box.querySelectorAll('[data-drag]')) { s.setAttribute('aria-valuenow', String((s as HTMLElement).dataset.drag === 'h' ? hh : w)); }
    };
    const mock = () => {
      const b = body();
      box.querySelector('[data-mock]')!.innerHTML = `<p class="muted small">Saved size: <strong>${esc(b.width)}</strong> wide × <strong>${Number.isFinite(b.height) ? b.height : '?'}px</strong> tall · <strong>${MODE_LABEL[b.mode]}</strong>${b.cta.enabled ? ` · CTA “${esc(b.cta.label || 'Button label')}” ${esc(b.cta.position)} the map` : ' · no CTA'}</p>`;
      box.querySelectorAll<HTMLElement>('[data-snip]').forEach((s) => s.classList.toggle('chosen', s.dataset.snip === b.mode));
      const t = { ...v, id: p?.id ?? 'PLC-PENDING', width: b.width, height: Number.isFinite(b.height) ? b.height : v.height };
      (box.querySelector('[data-snip="fixed"]') as HTMLTextAreaElement).value = fixedSnippet(t); (box.querySelector('[data-snip="responsive"]') as HTMLTextAreaElement).value = responsiveSnippet(t);
      sendCta(); sizeFrame();
    };
    // A fixed embed width is what the page will show: preview it at that width.
    const followEmbedWidth = () => { const m = /^(\d{3,4})px$/.exec(val('width')); if (m) { mode = 'custom'; pvW = clampW(Number(m[1])); (f.querySelector('[name=pvMode][value=custom]') as HTMLInputElement).checked = true; } };
    mock();
    // Dragging: the right edge sets the preview width, the bottom edge sets the height (saved with the placement).
    box.querySelectorAll<HTMLElement>('[data-drag]').forEach((hd) => {
      hd.addEventListener('pointerdown', (e) => {
        if (mode !== 'custom' && hd.dataset.drag !== 'h') { mode = 'custom'; pvW = frame.getBoundingClientRect().width; (f.querySelector('[name=pvMode][value=custom]') as HTMLInputElement).checked = true; }
        e.preventDefault(); hd.setPointerCapture(e.pointerId); frame.classList.add('dragging');
        const r0 = frame.getBoundingClientRect(); const x0 = e.clientX, y0 = e.clientY;
        const move = (ev: PointerEvent) => {
          if (hd.dataset.drag!.includes('w')) pvW = clampW(r0.width + ev.clientX - x0);
          if (hd.dataset.drag!.includes('h')) inp('height').value = String(clampH(r0.height + ev.clientY - y0));
          mock();
        };
        const up = () => { hd.removeEventListener('pointermove', move); hd.removeEventListener('pointerup', up); hd.removeEventListener('pointercancel', up); frame.classList.remove('dragging'); };
        hd.addEventListener('pointermove', move); hd.addEventListener('pointerup', up); hd.addEventListener('pointercancel', up);
      });
      hd.addEventListener('keydown', (e) => {
        const k = (e as KeyboardEvent).key; const step = (e as KeyboardEvent).shiftKey ? 50 : 10;
        const d = k === 'ArrowRight' || k === 'ArrowDown' ? step : k === 'ArrowLeft' || k === 'ArrowUp' ? -step : 0; if (!d) return; e.preventDefault();
        if (hd.dataset.drag === 'w') { mode = 'custom'; (f.querySelector('[name=pvMode][value=custom]') as HTMLInputElement).checked = true; pvW = clampW(pvW + d); } else inp('height').value = String(clampH(Number(val('height')) + d));
        mock();
      });
    });
    // Closing redraws the list: a template saved from this editor shows there.
    const done = () => { window.removeEventListener('message', onMsg); box.remove(); render(); ((opt.back?.isConnected ? opt.back : null) ?? root.querySelector(p ? `[data-pl-edit="${p.id}"]` : dup ? `[data-pl-dup="${dup.id}"]` : tpl ? '[data-pl-from-tpl]' : '[data-pl-new]') as HTMLElement | null)?.focus(); };
    box.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape' && !root.querySelector('.sdm-tpl-modal')) { e.stopPropagation(); done(); } });
    box.querySelector('[data-pl-dlg-tpl]')!.addEventListener('click', (e) => { const b = body(); saveTemplateDialog({ width: b.width, height: Number.isFinite(b.height) ? b.height : v.height, mode: b.mode, kind: b.kind, cta: b.cta }, tpl?.name ?? '', p?.id ?? null, e.currentTarget as HTMLElement); });
    box.querySelectorAll('[data-pl-cancel]').forEach((b) => b.addEventListener('click', done));
    f.addEventListener('input', (e) => {
      const n = (e.target as HTMLInputElement).name;
      if (n === 'pvW') { const x = Number(val('pvW')); if (Number.isFinite(x) && x >= 280) { mode = 'custom'; pvW = clampW(x); (f.querySelector('[name=pvMode][value=custom]') as HTMLInputElement).checked = true; } }
      if (n === 'pvH') { const x = Number(val('pvH')); if (Number.isFinite(x) && x >= 360) inp('height').value = String(clampH(x)); }
      if (n === 'width') followEmbedWidth();
      mock();
    });
    f.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement;
      if (t.name === 'ctaOn') (box.querySelector('.sdm-cta-fields') as HTMLElement).hidden = !t.checked;
      if (t.name === 'pvMode') { mode = t.value as typeof mode; if (mode === 'custom') pvW = clampW(frame.getBoundingClientRect().width); }
      if (t.name === 'pvW' || t.name === 'pvH') { inp(t.name).value = t.name === 'pvW' ? String(pvW) : val('height'); }
      mock();
    });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      for (const x of f.querySelectorAll('.fe')) x.textContent = ''; for (const x of f.querySelectorAll('.invalid')) x.classList.remove('invalid');
      (f.querySelector('.fd-err') as HTMLElement).textContent = '';
      try {
        const saved = await apiPost<Placement>(`/api/placements${p ? `/${encodeURIComponent(p.id)}` : ''}`, { ...body(), ...(dup ? { duplicateOf: dup.id } : {}), ...(tpl ? { fromTemplate: tpl.id } : {}) });
        await loadPlaces(); done(); render();
        h.toast(p ? 'Changes saved. The existing embed shows them on its next load.' : dup ? `Duplicate registered (${saved.id}) with its own embed code. ${dup.name} is unchanged.` : `Placement registered (${saved.id}). Its embed code is ready to copy.`);
        if (!p) placementDialog(places!.placements.find((x) => x.id === saved.id) ?? null);
      } catch (er) {
        const fields = (er as Error & { fields?: Record<string, string> }).fields ?? {};
        let first: HTMLElement | null = null;
        for (const [k2, m] of Object.entries(fields)) { const slot = f.querySelector<HTMLElement>(`[data-fe="${k2}"]`); if (slot) { slot.textContent = m; const i2 = slot.closest('label')?.querySelector<HTMLElement>('input,select'); i2?.classList.add('invalid'); i2?.setAttribute('aria-invalid', 'true'); first ??= i2 ?? null; } }
        (f.querySelector('.fd-err') as HTMLElement).textContent = (er as Error).message;
        first?.focus();
      }
    });
    (f.querySelector('input[name=name]') as HTMLElement).focus();
  };

  // ---------------------------------------------------------------- frame
  const render = () => {
    const d = sel ? deal() : null;
    root.innerHTML = `<div class="sdm-bar"><div class="history-brand"><img src="/brand/rg-logo-white.png" width="46" height="32" alt="RG Investment Group"><div><h2 id="sdm-title">Seller Deal Map</h2><p class="muted small">Staff workspace for the public “Homes RG has bought near you” map · ${data.feed.count} card${data.feed.count === 1 ? '' : 's'} published</p></div></div>
        <div class="sdm-tabs" role="tablist" aria-label="Seller Deal Map views">${[['manage', 'Manage Deals'], ['preview', 'Preview Public Map'], ['placements', 'Placements']].map(([v, l]) => `<button type="button" role="tab" id="sdm-tab-${v}" aria-controls="sdm-view" aria-selected="${tab === v}" data-sdm-tab="${v}">${l}</button>`).join('')}</div>
        <div class="sdm-bar-acts">${start.from ? `<button type="button" class="btn secondary" data-sdm-back>← Back to Deal</button>` : ''}<button type="button" class="btn ghost" data-sdm-close>Close</button></div></div>
      <div class="sdm-view" id="sdm-view" role="tabpanel" aria-labelledby="sdm-tab-${tab}" data-tab="${tab}">
        ${tab === 'manage' ? `<div class="sdm-manage${d ? ' has-sel' : ''}"><div class="sdm-col-list">${listHtml()}</div><div class="sdm-col-ed">${d ? '<button type="button" class="linkish sdm-back-list" data-sp-back>← All closings</button>' : ''}${editorHtml()}</div></div>` : tab === 'preview' ? previewHtml() : placementsHtml()}
      </div>`;
  };
  const refreshPreview = async () => {
    const d = deal(); if (!d || !draft) return;
    const seq = ++pvSeq;
    try { const r = await apiPost<Preview>(`/api/proofcards/${encodeURIComponent(d.cardId)}/preview`, { draft: readForm() }); if (seq !== pvSeq) return; preview = r; }
    catch (e) { if (seq !== pvSeq) return; preview = { card: null, problems: [(e as Error).message], omitted: [], feed: { count: 0 }, live: null }; }
    // Update only the public-value cells and the preview pane, so typing and focus are not disturbed.
    for (const el of root.querySelectorAll<HTMLElement>('[data-pub]')) { const v = pub(el.dataset.pub!); el.textContent = v ?? 'Not shown'; el.classList.toggle('off', !v); }
    const pvBox = root.querySelector('.sdm-ed-pv'); if (pvBox && pane === 'draft') { const tmp = document.createElement('div'); tmp.innerHTML = editorHtml(); const nb = tmp.querySelector('.sdm-ed-pv'); if (nb) pvBox.innerHTML = nb.innerHTML; }
  };
  const schedulePreview = () => { clearTimeout(pvTimer); pvTimer = window.setTimeout(() => void refreshPreview(), 250); };
  const openDeal = (id: string, mode: SdmStart['mode'] = 'continue') => {
    sel = id; const d = deal(); draft = d ? normalize(d) : null; preview = null; msg = '';
    editing = !(mode === 'view' && d?.card?.published); pane = editing ? 'draft' : 'live'; phoneView = 'edit';
    render(); if (editing) void refreshPreview();
    (root.querySelector(editing ? '#sp-form input[name="addrMode"]:checked' : '[data-sdm-edit], .sdm-liveonly') as HTMLElement | null)?.focus();
  };
  const act = async (a: string) => {
    const d = deal(); if (!d) return; draft = readForm();
    const btns = root.querySelectorAll<HTMLButtonElement>('[data-sp]'); btns.forEach((b) => { b.disabled = true; });
    try {
      if (a === 'save') { await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}`, { draft }); await load(); await refreshPreview(); msg = preview?.problems?.length ? `<p class="err" role="alert">Draft saved, but it cannot be published yet: ${esc(preview.problems.join(' '))}</p>` : `<p class="ok">Draft saved. ${deal()?.card?.published ? 'The live card stays as published until you publish the update.' : 'Nothing is public yet.'}</p>`; }
      else if (a === 'publish') { const wasLive = !!d.card?.published; await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}`, { draft }); await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}/publish`, {}); await load(); msg = `<p class="ok">${wasLive ? 'Update published.' : 'Published.'} The public map and feed now show this card.</p>`; h.toast(wasLive ? 'Seller card update published.' : 'Seller card published.'); }
      else if (a === 'unpublish') { if (!confirm('Remove this card from the public Seller Deal Map? The draft and its history are kept.')) { btns.forEach((b) => { b.disabled = false; }); return; } await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}/unpublish`, {}); await load(); msg = '<p class="ok">Unpublished. The card is no longer on the public map or in the feed.</p>'; h.toast('Seller card unpublished.'); }
    } catch (e) { msg = `<p class="err" role="alert">${esc((e as Error).message)}</p>`; }
    if (pane === 'live' && !deal()?.card?.published) pane = 'draft';
    render(); void refreshPreview(); (root.querySelector(`[data-sp="${a === 'unpublish' ? 'publish' : a}"]`) as HTMLElement | null)?.focus();
  };
  const copy = (text: string, what: string) => void navigator.clipboard?.writeText(text).then(() => h.toast(`${what} copied.`), () => h.toast(`Select the ${what.toLowerCase()} and copy it.`));

  root.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape' && !root.querySelector('.sdm-pl-modal') && !document.querySelector('#dialog-host .modal')) { e.stopPropagation(); close(); } });
  root.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-sdm-close]')) { close(); return; }
    if (t.closest('[data-sdm-back]')) { close(true); return; }
    const tb = t.closest<HTMLElement>('[data-sdm-tab]');
    if (tb) { tab = tb.dataset.sdmTab as typeof tab; if (tab !== 'manage' && !places) { try { await loadPlaces(); } catch (er) { h.toast((er as Error).message, true); } } render(); (root.querySelector(`[data-sdm-tab="${tab}"]`) as HTMLElement | null)?.focus(); return; }
    const fe = t.closest<HTMLElement>('[data-edit-field]'); if (fe) { h.editDeal(fe.dataset.tx!, fe.dataset.editField); return; }
    const o = t.closest<HTMLElement>('[data-sp-open]'); if (o) { const d = data.deals.find((x) => x.cardId === o.dataset.spOpen); openDeal(o.dataset.spOpen!, d?.card?.published ? 'view' : 'continue'); return; }
    if (t.closest('[data-sp-back]')) { sel = null; draft = null; render(); (root.querySelector('.sdm-open') as HTMLElement | null)?.focus(); return; }
    if (t.closest('[data-sdm-edit]')) { editing = true; pane = 'draft'; render(); void refreshPreview(); (root.querySelector('#sp-form input[name="addrMode"]:checked') as HTMLElement | null)?.focus(); return; }
    if (t.closest('[data-sp-suggest]')) { const i = root.querySelector('#sp-form [name="label"]') as HTMLInputElement; i.value = deal()!.suggestedLabel; i.focus(); schedulePreview(); return; }
    const fl = t.closest<HTMLElement>('[data-sdm-filter]'); if (fl) { filter = fl.dataset.sdmFilter!; render(); (root.querySelector(`[data-sdm-filter="${filter}"]`) as HTMLElement | null)?.focus(); return; }
    if (t.closest('[data-pl-new]')) { placementDialog(null); return; }
    const pe = t.closest<HTMLElement>('[data-pl-edit]'); if (pe) { placementDialog(places!.placements.find((x) => x.id === pe.dataset.plEdit) ?? null); return; }
    const pc = t.closest<HTMLElement>('[data-pl-copy]'); if (pc) { const p = places!.placements.find((x) => x.id === pc.dataset.plCopy); if (p) copy(p.mode === 'fixed' ? fixedSnippet(p) : responsiveSnippet(p), p.mode === 'fixed' ? 'Fixed iframe code' : 'Embed code'); return; }
    const pd = t.closest<HTMLElement>('[data-pl-dup]'); if (pd) { const p = places!.placements.find((x) => x.id === pd.dataset.plDup); if (p) placementDialog(null, { duplicate: p, back: pd }); return; }
    const ps = t.closest<HTMLElement>('[data-pl-save-tpl]'); if (ps) { const p = places!.placements.find((x) => x.id === ps.dataset.plSaveTpl); if (p) saveTemplateDialog({ width: p.width, height: p.height, mode: p.mode ?? 'responsive', kind: p.kind, cta: p.cta }, '', p.id, ps); return; }
    const pf = t.closest<HTMLElement>('[data-pl-from-tpl]'); if (pf) { chooseTemplateDialog(pf); return; }
    const pu = t.closest<HTMLElement>('[data-pl-use-tpl]'); if (pu) { const tp = places!.templates.find((x) => x.id === pu.dataset.plUseTpl); if (tp) placementDialog(null, { template: tp, back: pu }); return; }
    const px = t.closest<HTMLElement>('[data-pl-del-tpl]');
    if (px) {
      const tp = places!.templates.find((x) => x.id === px.dataset.plDelTpl); if (!tp || !confirm(`Delete template “${tp.name}”? Placements started from it keep their settings.`)) return;
      try { await apiPost(`/api/placementtemplates/${encodeURIComponent(tp.id)}/delete`, {}); await loadPlaces(); render(); h.toast('Template deleted. Placements are unchanged.'); (root.querySelector('[data-pl-new]') as HTMLElement | null)?.focus(); } catch (er) { h.toast((er as Error).message, true); }
      return;
    }
    const pp = t.closest<HTMLElement>('[data-pl-preview]'); if (pp) { previewTarget = pp.dataset.plPreview!; tab = 'preview'; render(); return; }
    const pa = t.closest<HTMLElement>('[data-pl-active]');
    if (pa) {
      const on = pa.dataset.on === '1'; const p = places!.placements.find((x) => x.id === pa.dataset.plActive);
      if (!on && !confirm(`Deactivate “${p?.name}”? Its page shows an “not available” notice instead of the map. Published deal cards and other placements are not affected.`)) return;
      try { await apiPost(`/api/placements/${encodeURIComponent(pa.dataset.plActive!)}/active`, { active: on }); await loadPlaces(); render(); h.toast(on ? 'Placement activated.' : 'Placement deactivated. Other placements and the published cards are unchanged.'); }
      catch (er) { h.toast((er as Error).message, true); }
      return;
    }
    const a = t.closest<HTMLElement>('[data-sp]')?.dataset.sp; if (a) void act(a);
  });
  root.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.matches('[data-sdm-q]')) { q = t.value; const pos = t.selectionStart; render(); const i = root.querySelector<HTMLInputElement>('[data-sdm-q]')!; i.focus(); i.setSelectionRange(pos, pos); return; }
    if (t.closest('#sp-form')) schedulePreview();
  });
  root.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === 'sdmPane') { pane = t.value as 'draft' | 'live'; draft = readForm(); const box = root.querySelector('.sdm-ed-pv'); if (box) { const tmp = document.createElement('div'); tmp.innerHTML = editorHtml(); box.innerHTML = tmp.querySelector('.sdm-ed-pv')!.innerHTML; } return; }
    if (t.name === 'sdmPhone') { phoneView = t.value as 'edit' | 'preview'; root.querySelector('.sdm-ed-grid')?.setAttribute('data-phone', phoneView); return; }
    if (t.name === 'sdmWidth') { previewWidth = t.value as 'desktop' | 'phone'; render(); return; }
    if (t.matches('[data-sdm-target]')) { previewTarget = t.value; render(); return; }
    const f = root.querySelector('#sp-form'); if (!f || !t.closest('#sp-form')) return;
    const show = (sel2: string, on: boolean) => { const x = f.querySelector(sel2) as HTMLElement | null; if (x) x.hidden = !on; };
    if (t.name === 'priceMode') {
      show('.sp-price', t.value !== 'hidden'); show('.pm-exact', t.value === 'exact'); show('.pm-range', t.value === 'range');
      const d = deal(); const basis = ((f.querySelector('input[name="priceBasis"]:checked') as HTMLInputElement | null)?.value ?? 'purchase') as 'purchase' | 'sold';
      const amt = f.querySelector('[name="priceAmount"]') as HTMLInputElement; if (t.value === 'exact' && !amt.value && d && d[BASIS[basis].from] != null) amt.value = String(d[BASIS[basis].from]);
    }
    if (t.name === 'addrMode') { show('.sp-addr-area', t.value === 'area'); show('.sp-addr-masked', t.value === 'masked'); show('.sp-addr-full', t.value === 'full'); }
    if (t.name === 'closingMode') show('.sp-date-ok', t.value === 'date');
    if (t.type === 'checkbox' && t.closest('.sdm-show')) { const ic = t.parentElement!.querySelector('.sdm-eye'); if (ic) ic.outerHTML = t.checked ? EYE : EYE_OFF; }
    schedulePreview();
  });

  root.innerHTML = '<p class="muted sdm-loading">Loading the Seller Deal Map…</p>';
  try {
    await load();
    if (tab !== 'manage') await loadPlaces();
    if (start.cardId && data.deals.some((d) => d.cardId === start.cardId)) openDeal(start.cardId, start.mode);
    else { sel = null; render(); (root.querySelector('[data-sdm-tab][aria-selected="true"]') as HTMLElement | null)?.focus(); }
  } catch (e) { root.innerHTML = `<div class="sdm-bar"><h2 id="sdm-title">Seller Deal Map</h2><button type="button" class="btn ghost" data-sdm-close>Close</button></div><p class="err">${esc((e as Error).message)}</p>`; }
  // A deal edit from the workspace (a missing fact filled in) changes the recorded values: re-read them, keep unsaved card choices.
  current = async () => { if (!root.isConnected) return; const keep = sel && editing ? readForm() : null; await load(); if (keep) draft = keep; render(); if (sel && editing) void refreshPreview(); };
}
let current: (() => Promise<void>) | null = null;
/** Re-read the open Seller Deal Map workspace (no-op when it is closed). */
export const refreshSellerDealMap = () => (current && openWs ? current() : Promise.resolve());
