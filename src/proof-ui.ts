// Seller Proof Map publishing (authorized staff). One public card per verified RG closing: staff choose which closings
// appear, edit the public card, preview it exactly as the feed will carry it, publish, and unpublish. The public map
// project reads GET /api/public/proof-feed; nothing here is public until Publish.
import { esc } from './data';
import { apiGet, apiPost } from './api';

interface Draft { label: string; photoIds: string[]; review: { text: string; attribution: string; approved: boolean } | null; price: { mode: 'hidden' | 'exact' | 'range'; amount: number | null; low: number | null; high: number | null; approved: boolean } }
interface PublicCard { id: string; label: string; lon: number; lat: number; approximate: true; closed: string; closedLabel: string; photos: { id: string; url: string; alt: string }[]; review: { text: string; attribution: string | null } | null; price: { kind: string; text: string } | null; updatedAt: string }
interface Card { id: string; draft?: Draft; published: PublicCard | null; publishedVersion?: number; publishedAt?: string; publishedBy?: string; draftUpdatedAt?: string; draftUpdatedBy?: string; history: { at: string; by: string; action: string; note?: string }[] }
interface Deal { txId: string; cardId: string; address: string | null; city: string | null; zip: string | null; lon: number | null; lat: number | null; closeDate: string | null; contractPrice: number | null; verifiedAt: string | null; verifiedBy: string | null; photos: { id: string }[]; suggestedLabel: string; status: string; card: Card | null }
interface ListResp { canPublish: boolean; publicFields: string[]; feedPath: string; deals: Deal[]; feed: { count: number; updatedAt: string | null } }
interface Preview { card: PublicCard | null; problems: string[]; feed: { count: number }; live: PublicCard | null }

const STATUS: Record<string, [string, string]> = { 'not-started': ['Not on the map', ''], draft: ['Draft', 'draft'], published: ['Published', 'approved'], 'published-edits': ['Published · unpublished edits', 'review'], unpublished: ['Unpublished', ''] };
const ACTION: Record<string, string> = { 'create-draft': 'Draft created', 'edit-draft': 'Draft edited', publish: 'Published', 'publish-update': 'Published update', unpublish: 'Unpublished' };
const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const month = (d: string | null) => (d && /^\d{4}-\d{2}/.test(d) ? new Date(`${d.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'Unknown');
const usd = (n: number | null) => (n == null ? '' : `$${Math.round(n).toLocaleString('en-US')}`);
const emptyDraft = (d: Deal): Draft => ({ label: d.suggestedLabel, photoIds: [], review: null, price: { mode: 'hidden', amount: null, low: null, high: null, approved: false } });

/** The public card exactly as the feed carries it. */
export function publicCardHtml(c: PublicCard, imgBase = '') {
  return `<article class="pc-card" aria-label="Public card preview">
    ${c.photos.length ? `<div class="pc-photos">${c.photos.map((p) => `<img src="${esc(imgBase ? `${imgBase}${encodeURIComponent(p.id)}` : p.url)}" alt="${esc(p.alt)}">`).join('')}</div>` : '<div class="pc-photos none">No public photo</div>'}
    <div class="pc-body"><strong class="pc-label">${esc(c.label)}</strong><span class="pc-meta">RG bought here · ${esc(c.closedLabel)}</span>
      ${c.price ? `<span class="pc-price">${esc(c.price.text)}</span>` : ''}
      ${c.review ? `<blockquote>“${esc(c.review.text)}”${c.review.attribution ? `<cite>${esc(c.review.attribution)}</cite>` : ''}</blockquote>` : ''}
      <span class="pc-pin">Map pin: approximate area (${c.lat.toFixed(3)}, ${c.lon.toFixed(3)})</span></div></article>`;
}

export async function openSellerProof(toast: (m: string, bad?: boolean) => void) {
  const host = document.getElementById('dialog-host')!;
  host.innerHTML = `<div class="modal"><div class="modal-card wide sp-card" role="dialog" aria-modal="true" aria-labelledby="sp-title"><p class="muted">Loading…</p></div></div>`;
  const card = host.querySelector('.sp-card') as HTMLElement;
  const close = () => { host.innerHTML = ''; };
  card.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); close(); } });
  let data: ListResp; let sel: string | null = null; let draft: Draft | null = null; let preview: Preview | null = null; let msg = '';

  const load = async () => { data = await apiGet<ListResp>('/api/proofcards'); };
  const deal = () => data.deals.find((d) => d.cardId === sel) ?? null;
  const readForm = (): Draft => {
    const f = card.querySelector<HTMLFormElement>('#sp-form'); if (!f || !draft) return draft!;
    const v = (n: string) => (f.elements.namedItem(n) as HTMLInputElement | null);
    const num = (n: string) => { const x = Number(String(v(n)?.value ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(x) && x > 0 ? x : null; };
    const reviewText = (v('reviewText') as unknown as HTMLTextAreaElement).value.trim();
    const mode = (f.querySelector('input[name="priceMode"]:checked') as HTMLInputElement | null)?.value as Draft['price']['mode'] ?? 'hidden';
    return {
      label: v('label')!.value.trim(), photoIds: [...f.querySelectorAll<HTMLInputElement>('input[name="photo"]:checked')].map((x) => x.value),
      review: reviewText ? { text: reviewText, attribution: v('reviewBy')!.value.trim(), approved: v('reviewOk')!.checked } : null,
      price: { mode, amount: mode === 'exact' ? num('priceAmount') : null, low: mode === 'range' ? num('priceLow') : null, high: mode === 'range' ? num('priceHigh') : null, approved: mode !== 'hidden' && v('priceOk')!.checked },
    };
  };

  const listHtml = () => `<ul class="sp-list" aria-label="Verified RG closings">${data.deals.map((d) => { const [t, cls] = STATUS[d.status] ?? [d.status, '']; return `<li><button type="button" class="sp-item${d.cardId === sel ? ' on' : ''}" data-sp-open="${esc(d.cardId)}" aria-current="${d.cardId === sel}">
      <span class="sp-addr">${esc(d.address ?? d.txId)}</span><span class="sp-sub">${esc(month(d.closeDate))} · ${d.photos.length} photo${d.photos.length === 1 ? '' : 's'}</span><span class="tag ${cls}">${esc(t)}</span></button></li>`; }).join('') || '<li class="muted">No verified RG closings yet. A closing appears here after an admin or dispositions manager confirms it.</li>'}</ul>`;

  const editorHtml = () => {
    const d = deal(); if (!d || !draft) return `<div class="sp-empty"><p>Choose a verified closing to build or edit its public card.</p><p class="muted small">Only verified RG closings can appear. The public feed carries only these fields: ${esc(data.publicFields.join(', '))}.</p></div>`;
    const c = d.card; const pub = c?.published ?? null;
    const p = draft.price;
    return `<div class="sp-editor">
      <button type="button" class="linkish sp-back" data-sp-back>← All closings</button>
      <h3>${esc(d.address ?? d.txId)} <span class="tag ${(STATUS[d.status] ?? ['', ''])[1]}">${esc((STATUS[d.status] ?? [d.status])[0])}</span></h3>
      <details class="sp-internal"><summary>Internal deal facts (never public)</summary><dl><div><dt>Address</dt><dd>${esc([d.address, d.city, d.zip].filter(Boolean).join(', '))}</dd></div><div><dt>Exact location</dt><dd>${d.lat != null ? `${d.lat.toFixed(5)}, ${d.lon!.toFixed(5)}` : 'None'}</dd></div><div><dt>Closed</dt><dd>${esc(d.closeDate ?? 'Unknown')}</dd></div><div><dt>Contract price</dt><dd>${esc(usd(d.contractPrice) || '—')}</dd></div><div><dt>Verified</dt><dd>${esc(d.verifiedBy ?? '')} · ${esc(when(d.verifiedAt))}</dd></div></dl></details>
      <form id="sp-form" class="sp-form">
        <h4>Public card</h4>
        <label>Area label or partial address <input name="label" value="${esc(draft.label)}" maxlength="80" required aria-describedby="sp-label-help"></label>
        <p class="muted small" id="sp-label-help">An area (“${esc(d.suggestedLabel)}”) or a block (“1200 block of Plantation Blvd”). Never a house number. <button type="button" class="linkish" data-sp-suggest>Use the suggestion</button></p>
        <div class="sp-facts"><span><strong>Map pin</strong> Approximate: placed by the server about 150–850 m from the home, the same spot every time.</span><span><strong>Closing</strong> ${esc(month(d.closeDate))} (from the verified close date)</span></div>
        <fieldset><legend>Photos approved for the public map</legend>${d.photos.length ? `<div class="sp-photos">${d.photos.map((ph) => `<label class="sp-photo"><input type="checkbox" name="photo" value="${esc(ph.id)}"${draft!.photoIds.includes(ph.id) ? ' checked' : ''}><img src="/api/photos/${encodeURIComponent(ph.id)}" alt="Deal photo" loading="lazy"><span>Show on public map</span></label>`).join('')}</div>` : '<p class="muted small">No photos uploaded for this closing. Add them from the deal record; the card can be published without photos.</p>'}</fieldset>
        <fieldset><legend>Seller review (optional)</legend>
          <label>Review text <textarea name="reviewText" rows="2" maxlength="600" placeholder="Only a review the seller agreed to share publicly">${esc(draft.review?.text ?? '')}</textarea></label>
          <label>Attribution <input name="reviewBy" maxlength="60" value="${esc(draft.review?.attribution ?? '')}" placeholder="e.g. Seller, Jackson"></label>
          <label class="chk"><input type="checkbox" name="reviewOk"${draft.review?.approved ? ' checked' : ''}> The seller approved this review for public use</label></fieldset>
        <fieldset><legend>Price on the card</legend>
          <div class="seg" role="radiogroup" aria-label="Price on the card">${(['hidden', 'exact', 'range'] as const).map((m) => `<label><input type="radio" name="priceMode" value="${m}"${p.mode === m ? ' checked' : ''}><span>${m === 'hidden' ? 'Hidden' : m === 'exact' ? 'Exact price' : 'Price range'}</span></label>`).join('')}</div>
          <div class="sp-price"${p.mode === 'hidden' ? ' hidden' : ''}>
            <label class="pm-exact"${p.mode === 'exact' ? '' : ' hidden'}>Public price <input name="priceAmount" inputmode="numeric" value="${p.amount ?? ''}"></label>
            <span class="pm-range"${p.mode === 'range' ? '' : ' hidden'}><label>Low <input name="priceLow" inputmode="numeric" value="${p.low ?? ''}"></label><label>High <input name="priceHigh" inputmode="numeric" value="${p.high ?? ''}"></label></span>
            <label class="chk"><input type="checkbox" name="priceOk"${p.approved ? ' checked' : ''}> Approved to show this price on this card</label>
            <p class="muted small">Shown as “Purchased for …”. Hidden unless approved. Dispo price, assignment fee and margins are never public.</p></div></fieldset>
        <div class="sp-status" role="status" aria-live="polite">${msg}</div>
        <div class="modal-actions sp-acts">
          <button type="button" class="btn secondary" data-sp="save">Save draft</button>
          <button type="button" class="btn secondary" data-sp="preview">Preview public card</button>
          <button type="button" class="btn primary" data-sp="publish">${pub ? 'Publish update' : 'Publish'}</button>
          ${pub ? '<button type="button" class="btn quiet danger" data-sp="unpublish">Unpublish</button>' : ''}
        </div>
        <p class="muted small">Saving a draft never changes the public map. ${pub ? `Live since ${esc(when(c?.publishedAt))} (version ${c?.publishedVersion}) by ${esc(c?.publishedBy ?? '')}.` : 'Not on the public map.'}</p>
      </form>
      <section class="sp-preview" aria-label="Preview"><h4>Preview</h4>${preview ? (preview.card ? `${publicCardHtml(preview.card, '/api/photos/')}<p class="muted small">After publishing, the public feed would carry ${preview.feed.count} card${preview.feed.count === 1 ? '' : 's'}.${preview.live ? ' The live card stays as it is until you publish.' : ''}</p><details><summary>Feed entry (exact JSON)</summary><pre>${esc(JSON.stringify(preview.card, null, 1))}</pre></details>` : `<div class="notice warn"><strong>Not publishable yet.</strong><ul>${preview.problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`) : '<p class="muted small">Preview shows the card exactly as the public feed will carry it.</p>'}
        ${pub ? `<h4>Live now</h4>${publicCardHtml(pub, '/api/photos/')}` : ''}</section>
      ${c?.history?.length ? `<details class="sp-hist"><summary>Publishing history (${c.history.length})</summary><ol>${c.history.slice().reverse().map((h) => `<li>${esc(ACTION[h.action] ?? h.action)} · ${esc(h.by)} · ${esc(when(h.at))}${h.note ? ` · ${esc(h.note)}` : ''}</li>`).join('')}</ol></details>` : ''}
    </div>`;
  };

  const render = () => {
    card.innerHTML = `<div class="modal-head history-head"><div class="history-brand"><img src="/brand/rg-logo-white.png" width="46" height="32" alt="RG Investment Group"><h2 id="sp-title">Seller Proof Map</h2></div><button type="button" class="btn ghost" data-sp-close>Close</button></div>
      <p class="muted small sp-intro">Public cards for verified RG closings. ${data.feed.count} card${data.feed.count === 1 ? '' : 's'} published${data.feed.updatedAt ? `, feed updated ${esc(when(data.feed.updatedAt))}` : ''}. <a href="${esc(data.feedPath)}" target="_blank" rel="noopener">Open the public feed</a></p>
      ${data.canPublish ? '' : '<p class="notice warn">You can view cards, but only Seller Proof publishers can change them.</p>'}
      <div class="sp-grid${sel ? ' has-sel' : ''}">${listHtml()}${editorHtml()}</div>`;
  };
  const openDeal = (id: string) => { sel = id; const d = deal(); draft = d ? (d.card?.draft ? JSON.parse(JSON.stringify(d.card.draft)) : emptyDraft(d)) : null; preview = null; msg = ''; render(); (card.querySelector('#sp-form [name="label"]') as HTMLElement | null)?.focus(); };
  const act = async (a: string) => {
    const d = deal(); if (!d) return; draft = readForm();
    const btns = card.querySelectorAll<HTMLButtonElement>('[data-sp]'); btns.forEach((b) => { b.disabled = true; });
    try {
      if (a === 'preview') { preview = await apiPost<Preview>(`/api/proofcards/${encodeURIComponent(d.cardId)}/preview`, { draft }); msg = ''; }
      else if (a === 'save') { await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}`, { draft }); await load(); preview = await apiPost<Preview>(`/api/proofcards/${encodeURIComponent(d.cardId)}/preview`, {}); msg = preview.problems?.length ? `<p class="err" role="alert">Draft saved, but it cannot be published yet: ${esc(preview.problems.join(' '))}</p>` : '<p class="ok">Draft saved. The public map is unchanged.</p>'; }
      else if (a === 'publish') { await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}`, { draft }); await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}/publish`, {}); await load(); preview = null; msg = '<p class="ok">Published. The public feed now carries this card.</p>'; toast('Seller Proof card published.'); }
      else if (a === 'unpublish') { if (!confirm('Remove this card from the public Seller Proof Map? The draft and history are kept.')) { btns.forEach((b) => { b.disabled = false; }); return; } await apiPost(`/api/proofcards/${encodeURIComponent(d.cardId)}/unpublish`, {}); await load(); msg = '<p class="ok">Unpublished. The card is no longer in the public feed.</p>'; toast('Seller Proof card unpublished.'); }
    } catch (e) { msg = `<p class="err">${esc((e as Error).message)}</p>`; }
    render(); (card.querySelector(`[data-sp="${a === 'unpublish' ? 'publish' : a}"]`) as HTMLElement | null)?.focus();
  };
  card.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-sp-close]')) { close(); return; }
    const o = t.closest<HTMLElement>('[data-sp-open]'); if (o) { openDeal(o.dataset.spOpen!); return; }
    if (t.closest('[data-sp-back]')) { sel = null; draft = null; render(); (card.querySelector('.sp-item') as HTMLElement | null)?.focus(); return; }
    if (t.closest('[data-sp-suggest]')) { const i = card.querySelector('#sp-form [name="label"]') as HTMLInputElement; i.value = deal()!.suggestedLabel; i.focus(); return; }
    const a = t.closest<HTMLElement>('[data-sp]')?.dataset.sp; if (a) void act(a);
  });
  card.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement; if (t.name !== 'priceMode') return;
    const f = card.querySelector('#sp-form')!; (f.querySelector('.sp-price') as HTMLElement).hidden = t.value === 'hidden';
    (f.querySelector('.pm-exact') as HTMLElement).hidden = t.value !== 'exact'; (f.querySelector('.pm-range') as HTMLElement).hidden = t.value !== 'range';
  });
  try { await load(); render(); (card.querySelector('.sp-item, [data-sp-close]') as HTMLElement | null)?.focus(); }
  catch (e) { card.innerHTML = `<p class="err">${esc((e as Error).message)}</p><div class="modal-actions"><button type="button" class="btn secondary" data-sp-close>Close</button></div>`; }
}
