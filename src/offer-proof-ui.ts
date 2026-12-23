// Seller offer proofs: Preliminary Offer Range and Formal Offer Letter. Two short steps: Details, then the exact proof
// (recipient, property, amount, terms, deadline, and the exact email or SMS) before anything is sent.
// While RG's template approval and live delivery are pending, a proof can be saved as a draft or sent as a test to the
// signed-in staff member only; "Send to seller" says what it is waiting for.
import { esc } from './data';
import { apiGet, apiPost, type ApiConfig, type PropertyRecord } from './api';

export type ProofKind = 'preliminary' | 'formal';
interface Rendered { email: { subject: string; text: string; html: string }; sms: { text: string; segments: number } }
interface ProofSend { at: string; by: string; mode: 'test' | 'seller'; channel: string; to: string; status: string; detail: string | null }
interface OfferProof {
  id: string; kind: ProofKind; channel: 'email' | 'sms'; propertyId: string; address: string; status: 'draft' | 'sent';
  recipient: { name: string; email: string | null; phone: string | null }; low: number | null; high: number | null; amount: number | null;
  terms: { closeDays: number | null; costs: 'rg' | 'customary' | null; notes: string }; deadline: { date: string; time: string; tz: string; text: string } | null;
  templateVersion: string; sends: ProofSend[]; rendered: Rendered; updatedAt: string; offerId?: string;
}
interface ProofMeta { delivery: NonNullable<ApiConfig['offerProofs']>; timeZones: [string, string][]; costs: Record<string, string>; notices: { preliminary: string; agreement: string }; proofs: OfferProof[] }
export interface ProofCtx { property: PropertyRecord; config: () => ApiConfig | null; toast: (m: string, bad?: boolean) => void; onChanged?: () => void }

const TITLE: Record<ProofKind, string> = { preliminary: 'Preliminary Offer Range', formal: 'Formal Offer Letter' };
const usd = (n: number | null) => (n == null ? '—' : `$${Math.round(n).toLocaleString('en-US')}`);
const STATUS: Record<string, string> = { 'written-to-outbox': 'Written to the test outbox (not delivered)', accepted: 'Accepted by the email provider', delivered: 'Delivered', 'not-configured': 'Not sent: channel not connected', failed: 'Failed' };

function modal(label: string) {
  const host = document.getElementById('dialog-host')!;
  host.innerHTML = `<div class="modal"><div class="modal-card wide proof-card" role="dialog" aria-modal="true" aria-label="${esc(label)}"></div></div>`;
  const card = host.querySelector('.proof-card') as HTMLElement;
  const close = () => { host.innerHTML = ''; };
  card.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); close(); } });
  return { card, close };
}

export async function openOfferProof(kind: ProofKind, ctx: ProofCtx, existing?: OfferProof) {
  const m = modal(TITLE[kind]);
  m.card.innerHTML = '<p class="muted">Loading…</p>';
  let meta: ProofMeta;
  try { meta = await apiGet<ProofMeta>(`/api/offerproofs?propertyId=${encodeURIComponent(ctx.property.id)}`); }
  catch (e) { m.card.innerHTML = `<p class="err">${esc((e as Error).message)}</p><div class="modal-actions"><button type="button" class="btn secondary" data-x>Close</button></div>`; m.card.querySelector('[data-x]')!.addEventListener('click', m.close); return; }
  const last = existing ?? meta.proofs.find((p) => p.kind === kind && p.status === 'draft') ?? null;
  let proof: OfferProof | null = last;
  const d = meta.delivery;
  const pending = [!d.templatesApproved ? 'RG has not approved the offer templates yet' : '', !d.email.configured || d.email.fixture ? 'email is not connected to a live provider' : ''].filter(Boolean);
  const head = (step: 1 | 2) => `<div class="modal-head"><h2>${TITLE[kind]}</h2><button type="button" class="btn ghost" data-x>Close</button></div>
    <ol class="proof-steps" aria-label="Steps"><li${step === 1 ? ' aria-current="step"' : ' class="done"'}><span class="n">1</span>Details</li><li${step === 2 ? ' aria-current="step"' : ''}><span class="n">2</span>Proof</li></ol>`;

  const details = () => {
    const p = proof; const tomorrow = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
    const ch = p?.channel ?? 'email';
    m.card.innerHTML = `${head(1)}
      <form class="proof-form" novalidate>
        <p class="proof-prop"><span class="muted small">Property</span><strong>${esc(ctx.property.address)}</strong></p>
        <fieldset><legend>Recipient</legend>
          <label>Name <input name="name" required autocomplete="off" value="${esc(p?.recipient.name ?? ctx.property.crm?.contactName ?? '')}"></label>
          <div class="seg" role="radiogroup" aria-label="Send by"><label><input type="radio" name="channel" value="email"${ch === 'email' ? ' checked' : ''}><span>Email</span></label><label><input type="radio" name="channel" value="sms"${ch === 'sms' ? ' checked' : ''}><span>SMS</span></label></div>
          <label class="ch-email"${ch === 'email' ? '' : ' hidden'}>Email <input name="email" type="email" autocomplete="off" value="${esc(p?.recipient.email ?? '')}"></label>
          <label class="ch-sms"${ch === 'sms' ? '' : ' hidden'}>Mobile number <input name="phone" type="tel" inputmode="tel" autocomplete="off" value="${esc(p?.recipient.phone ?? '')}"></label>
          ${ch === 'sms' || !d.sms.configured ? `<p class="muted small ch-sms-note"${ch === 'sms' ? '' : ' hidden'}>SMS is not connected yet: the exact SMS is shown and saved as a draft proof, but nothing is sent.</p>` : ''}
        </fieldset>
        ${kind === 'preliminary' ? `<fieldset class="proof-amount"><legend>Preliminary range</legend>
            <div class="proof-pair"><label>Low <input name="low" inputmode="numeric" required value="${p?.low ?? ''}" placeholder="40,000"></label><label>High <input name="high" inputmode="numeric" required value="${p?.high ?? ''}" placeholder="48,000"></label></div>
            <p class="proof-notice" role="note"><strong>Shown to the seller next to the range:</strong> ${esc(meta.notices.preliminary)}</p></fieldset>`
          : `<fieldset class="proof-amount"><legend>Offer</legend><label>Offer amount <input name="amount" inputmode="numeric" required value="${p?.amount ?? ''}" placeholder="45,000"></label>
            <div class="proof-deadline"><span class="lbl">Response deadline</span><label>Date <input name="date" type="date" required value="${esc(p?.deadline?.date ?? tomorrow)}"></label><label>Time <input name="time" type="time" required value="${esc(p?.deadline?.time ?? '17:00')}"></label>
              <label>Time zone <select name="tz">${meta.timeZones.map(([v, t]) => `<option value="${v}"${(p?.deadline?.tz ?? 'America/Chicago') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
            <p class="proof-notice" role="note"><strong>Shown to the seller with the deadline:</strong> ${esc(meta.notices.agreement)}</p></fieldset>`}
        <fieldset><legend>Terms</legend>
          <div class="proof-pair"><label>Closing in about <span class="inline"><input name="closeDays" type="number" min="1" max="365" value="${p?.terms.closeDays ?? ''}" placeholder="21"> days</span></label>
          <label>Closing costs <select name="costs"><option value="">Not stated</option>${Object.entries(meta.costs).map(([v, t]) => `<option value="${v}"${p?.terms.costs === v ? ' selected' : ''}>${esc(t.replace(/\.$/, ''))}</option>`).join('')}</select></label></div>
          <label>Other terms <textarea name="notes" rows="2" placeholder="e.g. as-is; seller may leave contents">${esc(p?.terms.notes ?? '')}</textarea></label></fieldset>
        <p class="err" role="alert" hidden></p>
        <div class="modal-actions"><button type="submit" class="btn primary">Review proof</button><button type="button" class="btn quiet" data-x>Cancel</button></div>
      </form>`;
    const form = m.card.querySelector('form') as HTMLFormElement;
    form.addEventListener('change', (e) => {
      const t = e.target as HTMLInputElement; if (t.name !== 'channel') return;
      (form.querySelector('.ch-email') as HTMLElement).hidden = t.value !== 'email'; (form.querySelector('.ch-sms') as HTMLElement).hidden = t.value !== 'sms';
      const n = form.querySelector('.ch-sms-note') as HTMLElement | null; if (n) n.hidden = t.value !== 'sms';
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); const f = new FormData(form); const errEl = form.querySelector('.err') as HTMLElement; errEl.hidden = true;
      const body = { kind, propertyId: ctx.property.id, channel: f.get('channel'), recipient: { name: f.get('name'), email: f.get('email'), phone: f.get('phone') }, low: f.get('low'), high: f.get('high'), amount: f.get('amount'),
        deadline: kind === 'formal' ? { date: f.get('date'), time: f.get('time'), tz: f.get('tz') } : null, terms: { closeDays: f.get('closeDays') || null, costs: f.get('costs') || null, notes: f.get('notes') } };
      const btn = form.querySelector('[type="submit"]') as HTMLButtonElement; btn.disabled = true; btn.textContent = 'Preparing proof…';
      try { proof = await apiPost<OfferProof>(proof && proof.status === 'draft' ? `/api/offerproofs/${encodeURIComponent(proof.id)}` : '/api/offerproofs', body); ctx.onChanged?.(); review(); }
      catch (err) { errEl.textContent = (err as Error).message; errEl.hidden = false; btn.disabled = false; btn.textContent = 'Review proof'; errEl.focus?.(); }
    });
    (form.querySelector('[name="name"]') as HTMLInputElement).focus();
  };

  const review = (status = '') => {
    const p = proof!; const r = p.rendered;
    const sellerBlock = !d.templatesApproved ? 'Waiting for RG to approve the offer templates.' : p.channel === 'sms' ? 'SMS is not connected yet.' : !d.email.configured || d.email.fixture ? 'Email is not connected to a live provider yet.' : p.status === 'sent' ? 'Already sent to the seller.' : '';
    const terms = [p.terms.closeDays ? `Closing in about ${p.terms.closeDays} days` : '', p.terms.costs ? meta.costs[p.terms.costs].replace(/\.$/, '') : '', p.terms.notes].filter(Boolean);
    m.card.innerHTML = `${head(2)}
      ${pending.length || p.channel === 'sms' ? `<p class="notice warn proof-mode"><strong>Test delivery only.</strong> ${esc([...pending, ...(p.channel === 'sms' ? ['SMS is not connected'] : [])].join('; '))}. You can save this draft proof or send a test to yourself; nothing goes to the seller. Template ${esc(p.templateVersion)}.</p>` : ''}
      <dl class="proof-summary">
        <div><dt>To</dt><dd>${esc(p.recipient.name)} · ${esc(p.channel === 'email' ? p.recipient.email ?? '' : p.recipient.phone ?? '')} <span class="tag">${p.channel === 'email' ? 'Email' : 'SMS'}</span></dd></div>
        <div><dt>Property</dt><dd>${esc(p.address)}</dd></div>
        <div><dt>${p.kind === 'preliminary' ? 'Preliminary range' : 'Offer amount'}</dt><dd><strong>${p.kind === 'preliminary' ? `${usd(p.low)} to ${usd(p.high)}` : usd(p.amount)}</strong></dd></div>
        ${p.kind === 'formal' ? `<div><dt>Respond by</dt><dd><strong>${esc(p.deadline?.text ?? '')}</strong></dd></div>` : ''}
        <div><dt>Terms</dt><dd>${terms.length ? terms.map(esc).join(' · ') : '<span class="muted">None stated</span>'}</dd></div>
      </dl>
      <h3 class="proof-h">Exactly what the seller receives</h3>
      ${p.channel === 'email' ? `<div class="proof-email"><p class="proof-subj"><span class="muted small">Subject</span> ${esc(r.email.subject)}</p><iframe title="Email the seller receives" sandbox="" srcdoc="${esc(`<!doctype html><meta charset="utf-8"><style>body{font:14px/1.5 system-ui,sans-serif;color:#16181c;margin:14px;background:#fff}</style>${r.email.html}`)}"></iframe></div>`
        : `<div class="proof-sms"><div class="bubble">${esc(r.sms.text)}</div><p class="muted small">${r.sms.text.length} characters · ${r.sms.segments} SMS segment${r.sms.segments === 1 ? '' : 's'}</p></div>`}
      <div class="proof-status" role="status" aria-live="polite">${status}</div>
      ${p.sends.length ? `<details class="proof-log"><summary>Delivery log (${p.sends.length})</summary><ul>${p.sends.slice().reverse().map((s) => `<li>${s.mode === 'test' ? 'Test' : 'Seller'} · ${esc(STATUS[s.status] ?? s.status)} · to ${esc(s.to)} · ${esc(new Date(s.at).toLocaleString('en-US'))}</li>`).join('')}</ul></details>` : ''}
      <div class="modal-actions proof-acts">
        <button type="button" class="btn secondary" data-p="edit"${p.status === 'sent' ? ' disabled' : ''}>← Edit details</button>
        <button type="button" class="btn secondary" data-p="test">${p.channel === 'sms' ? 'Record SMS test (not sent)' : `Send test to me`}</button>
        <button type="button" class="btn primary" data-p="seller"${sellerBlock ? ' disabled aria-describedby="proof-why"' : ''}>Send to seller</button>
        <button type="button" class="btn quiet" data-x>Done · keep draft</button>
      </div>
      ${sellerBlock ? `<p class="muted small" id="proof-why">Send to seller is off: ${esc(sellerBlock)}</p>` : ''}`;
    (m.card.querySelector(sellerBlock ? '[data-p="test"]' : '[data-p="seller"]') as HTMLElement).focus();
  };

  const send = async (mode: 'test' | 'seller') => {
    const p = proof!; const statusEl = m.card.querySelector('.proof-status') as HTMLElement; statusEl.textContent = mode === 'test' ? 'Sending test…' : 'Sending to the seller…';
    m.card.querySelectorAll<HTMLButtonElement>('[data-p]').forEach((b) => { b.disabled = true; });
    try {
      const out = await apiPost<OfferProof & { result: ProofSend }>(`/api/offerproofs/${encodeURIComponent(p.id)}/send`, { mode });
      proof = out; ctx.onChanged?.();
      const s = out.result; const msg = `<p class="${s.status === 'failed' ? 'err' : 'ok'}"><strong>${esc(STATUS[s.status] ?? s.status)}.</strong> ${mode === 'test' ? `Test for ${esc(s.to)}.` : `Sent to ${esc(s.to)}.`} ${esc(s.detail ?? '')}</p>`;
      review(msg); ctx.toast(mode === 'test' ? 'Test proof recorded. Nothing was sent to the seller.' : 'Sent to the seller and logged.');
    } catch (e) { review(`<p class="err">${esc((e as Error).message)}</p>`); }
  };

  m.card.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-x]')) { m.close(); if (proof) ctx.toast(`${TITLE[kind]} draft proof kept on the property.`); return; }
    const a = t.closest<HTMLElement>('[data-p]')?.dataset.p;
    if (a === 'edit') details(); else if (a === 'test') void send('test'); else if (a === 'seller') void send('seller');
  });
  if (proof && proof.status === 'draft') review(); else details();
}
