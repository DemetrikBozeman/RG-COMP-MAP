// Report preview, explicit Save, saved-version viewer, past-report search and the email dialog.
// Previewing never creates history; Save and Send do (the version sent is always the saved one).
// Staff see the complete internal report in the app. Print, Save as PDF, Download and Email always use the
// Buyer Comp Report, which the server rebuilds from the snapshot's public fields every time.
import type { StyleSpecification } from 'maplibre-gl';
import { esc } from './data';
import { apiGet, apiPost, type ApiConfig, type ReportSummary, type SendRecord, type HistoryTab } from './api';
import { mapFigure, openOverlay, renderReport, reportText, snapshotReport, type OverlayHandle, type ReportSnapshot } from './report';

interface SavedReport extends Omit<ReportSummary, "gaps"> {
  snapshot: ReportSnapshot; internalHtml: string; external: { html: string; text: string }; gaps: { text: string; fix: string }[];
  versions: { id: string; version: number; createdAt: string; createdBy: string }[]; sends: SendRecord[];
  events?: { id: string; kind: string; mode: string; by: string; at: string; status?: string }[];
}
export const BUYER = 'Buyer Comp Report';
const BUYER_NOTE = `<p class="notice small buyer-note"><strong>${BUYER}.</strong> This exact copy is what Print, Save as PDF, Download and Email produce. Third-party comps are labelled as such with their price basis; company names, listing details, third-party photos, private links, staff notes and internal pricing are left out.</p>`;
/** Buyer Comp Report HTML, always built on the server from the snapshot (same as print, download and email). */
async function buyerHtml(s: ReportSnapshot, mapImage: string | null) {
  const r = await apiPost<{ html: string }>('/api/reports/buyer-preview', { snapshot: s, mapImage });
  return r.html;
}
const download = (id: string) => { const link = Object.assign(document.createElement('a'), { href: `/api/reports/${encodeURIComponent(id)}/download` }); document.body.append(link); link.click(); link.remove(); };
const modeLabel = (m: string) => (m === 'internal' ? ' <strong>(internal, before buyer-only exports)</strong>' : m === 'seller' || m === 'buyer' ? ` (${BUYER})` : '');
export interface ReportsCtx {
  config: () => ApiConfig | null; offline: () => string | null; style: () => StyleSpecification;
  useAsStart: (snap: ReportSnapshot, reportId: string) => void; onSaved: () => void;
}

const fmtTime = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const statusLabel: Record<string, string> = { accepted: 'Accepted by provider', 'written-to-outbox': 'Fixture outbox (not delivered)', failed: 'Failed', 'not-configured': 'Not sent: email not configured', delivered: 'Delivered', bounced: 'Bounced', sent: 'Sent', opened: 'Opened', complained: 'Marked as spam', delivery_delayed: 'Delivery delayed' };
const durability = (cfg: ApiConfig | null) => (cfg && !cfg.store.durable
  ? '<p class="notice warn"><strong>Report history is not durable on this server.</strong> Saved reports live on the server disk, which this host wipes on every deploy or restart. To keep history, attach a persistent disk and set RG_MAPS_DATA_DIR and RG_MAPS_STORE_DURABLE=1 (see docs/DEPLOY.md).</p>' : '');

function modal(html: string, label: string) {
  const host = document.getElementById('dialog-host')!;
  host.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(label)}"><div class="modal-card wide">${html}</div></div>`;
  const el = host.querySelector('.modal') as HTMLElement;
  const close = () => { host.innerHTML = ''; };
  el.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Escape') { e.stopPropagation(); close(); } });
  return { el, close };
}

/** Preview: a snapshot taken now; nothing is stored until Save, Download or Email. */
export async function previewReport(ctx: ReportsCtx, snap: ReportSnapshot, onClose: () => void) {
  const s = snapshotReport(snap);
  const fig = await mapFigure(s, ctx.style());
  let mode: 'internal' | 'buyer' = 'internal';
  let saved: { id: string; version: number } | null = null;
  let buyer: string | null = null;
  const getBuyer = async () => (buyer ??= await buyerHtml(s, fig.image));
  const buyerBody = async () => { try { return BUYER_NOTE + await getBuyer(); } catch (e) { return `<p class="err">The ${BUYER} could not be built: ${esc((e as Error).message)}</p>`; } };
  const gapsN = s.gaps?.length ?? 0;
  const banner = () => `${s.rows.length} selected comp${s.rows.length === 1 ? '' : 's'} · snapshot ${new Date(s.createdAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}${gapsN ? ` · <strong class="gap-count">${gapsN} evidence gap${gapsN === 1 ? '' : 's'} disclosed</strong>` : ''}${saved ? ` · <strong>Saved as version ${saved.version}</strong>` : ' · not saved'}${s.parentId ? ' · revision of a saved report' : ''}`;
  const h = openOverlay({
    title: 'Comp report preview', banner: banner(), body: renderReport(s, 'internal', fig.html), docTitle: `${BUYER} – ${s.subject?.label ?? 'No subject'} – ${s.createdAt.slice(0, 10)}`,
    buttons: [{ id: 'save', label: 'Save Report', primary: true, disabled: !!ctx.offline() }, { id: 'download', label: `Download ${BUYER}` }, { id: 'email', label: 'Email…' }, { id: 'mode', label: `View ${BUYER}` }, { id: 'past', label: 'Comp Report History' }],
    onClose,
    onPrint: async () => {
      try { const html = await getBuyer(); if (saved) await apiPost(`/api/reports/${encodeURIComponent(saved.id)}/events`, { kind: 'print' }).catch(() => {}); return html; }
      catch (e) { h.setStatus(`<span class="err">The ${BUYER} could not be built for printing: ${esc((e as Error).message)}</span>`); return false; }
    },
    onAction: async (id, hh) => {
      if (id === 'mode') { mode = mode === 'internal' ? 'buyer' : 'internal'; (hh.el.querySelector('.report-body') as HTMLElement).innerHTML = mode === 'internal' ? renderReport(s, 'internal', fig.html) : await buyerBody(); (hh.el.querySelector('[data-r="mode"]') as HTMLElement).textContent = mode === 'internal' ? `View ${BUYER}` : 'View internal report'; return; }
      if (id === 'past') { openPastReports(ctx, { q: s.subject?.label.split(',')[0] ?? '' }); return; }
      if (id === 'save') { if (await save()) refresh(); return; }
      if (id === 'download') { const v = saved ?? await save(); if (v) { refresh(); download(v.id); h.setStatus(`Downloading the ${BUYER} for saved version ${v.version}. The download is recorded in the report’s activity.`); } return; }
      if (id === 'email') { const v = saved ?? await save(); if (v) { refresh(); openEmailDialog(ctx, v.id, await getBuyer()); } }
    },
  });
  const refresh = () => { (h.el.querySelector('.report-banner') as HTMLElement).innerHTML = banner(); const b = h.el.querySelector('[data-r="save"]') as HTMLButtonElement; b.textContent = saved ? `Saved · v${saved.version}` : 'Save Report'; b.disabled = !!saved; };
  async function save() {
    if (saved) return saved;
    if (ctx.offline()) { h.setStatus(`<span class="err">${esc(ctx.offline()!)}</span>`); return null; }
    h.setStatus('Saving…');
    try {
      const rec = await apiPost<ReportSummary>('/api/reports', {
        snapshot: s, gaps: s.gaps ?? [], guidance: s.guidance ?? null, parentId: s.parentId ?? null, title: s.subject?.label ?? null, mapImage: fig.image,
        internalHtml: renderReport(s, 'internal', fig.html), text: reportText(s),
      });
      h.setStatus(`Saved as version ${rec.version} (${esc(rec.id)}) in Comp Report History with the complete comp snapshot. It will not change when comps are edited later.`);
      ctx.onSaved();
      saved = { id: rec.id, version: rec.version }; // Download and Email save first; later clicks reuse this version
      return saved;
    } catch (e) { h.setStatus(`<span class="err">Not saved: ${esc((e as Error).message)}</span>`); return null; }
  }
  return h;
}

export async function openSavedReport(ctx: ReportsCtx, id: string) {
  let r: SavedReport;
  try { r = await apiGet<SavedReport>(`/api/reports/${encodeURIComponent(id)}`); } catch (e) { alert(`Could not open the report: ${(e as Error).message}`); return; }
  let mode: 'internal' | 'buyer' = 'internal';
  const evLabel: Record<string, string> = { save: 'Saved', print: 'Print requested', download: 'Downloaded', email: 'Emailed', preview: 'Previewed' };
  const side = () => `<aside class="report-side"><h3>Activity</h3>${r.events?.length ? `<ul>${r.events.map((ev) => `<li>${esc(evLabel[ev.kind] ?? ev.kind)}${ev.kind === 'save' ? '' : modeLabel(ev.mode)} · ${esc(ev.by)} · ${esc(fmtTime(ev.at))}</li>`).join('')}</ul>` : '<p class="muted small">No activity recorded.</p>'}<h3>Versions</h3><ol>${r.versions.map((v) => `<li${v.id === r.id ? ' aria-current="true"' : ''}><button type="button" class="linkish" data-open-version="${esc(v.id)}">v${v.version}</button> · ${esc(fmtTime(v.createdAt))} · ${esc(v.createdBy)}</li>`).join('')}</ol>
    <h3>Send log</h3>${r.sends.length ? `<ul>${r.sends.map((s) => `<li><strong>${esc(statusLabel[s.status] ?? s.status)}</strong> · ${esc(s.to)}${s.contactName ? ` (${esc(s.contactName)}, CRM)` : ''} · ${esc(fmtTime(s.attemptedAt))} · ${esc(s.by)}<br><span class="muted small">${esc(s.detail)}</span>${s.providerId && s.provider === 'resend' ? ` <button type="button" class="linkish" data-refresh-send="${esc(s.id)}">Check delivery</button>` : ''}</li>`).join('')}</ul>` : '<p class="muted small">Not emailed.</p>'}</aside>`;
  const body = () => `<div class="saved-wrap"><div>${mode === 'internal' ? r.internalHtml : BUYER_NOTE + r.external.html}</div>${side()}</div>`;
  const h: OverlayHandle = openOverlay({
    title: `Saved report v${r.version}`, banner: `${esc(r.address ?? '')} · saved ${esc(fmtTime(r.createdAt))} by ${esc(r.createdBy)} · immutable snapshot`, body: body(), docTitle: `${BUYER} – ${r.address ?? ''} – v${r.version}`,
    buttons: [{ id: 'email', label: 'Email…' }, { id: 'download', label: `Download ${BUYER}` }, { id: 'mode', label: `View ${BUYER}` }, { id: 'start', label: 'Use as starting point', primary: true }],
    onClose: () => {},
    onPrint: async () => {
      try { await apiPost(`/api/reports/${encodeURIComponent(r.id)}/events`, { kind: 'print' }); } catch (e) { h.setStatus(`<span class="err">${esc((e as Error).message)}</span>`); return false; }
      return r.external.html;
    },
    onAction: (a) => {
      if (a === 'mode') { mode = mode === 'internal' ? 'buyer' : 'internal'; (h.el.querySelector('.report-body') as HTMLElement).innerHTML = body(); (h.el.querySelector('[data-r="mode"]') as HTMLElement).textContent = mode === 'internal' ? `View ${BUYER}` : 'View internal report'; return; }
      if (a === 'download') {
        download(r.id); // served and logged by the server: always the Buyer Comp Report
        h.setStatus(`Downloading the ${BUYER}. The download is recorded in this report’s activity.`);
        return;
      }
      if (a === 'email') { openEmailDialog(ctx, r.id, r.external.html); return; }
      if (a === 'start') { h.close(); ctx.useAsStart(r.snapshot, r.id); }
    },
  });
  h.el.addEventListener('click', async (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>('[data-open-version]')?.dataset.openVersion; if (v) { void openSavedReport(ctx, v); return; }
    const sid = (e.target as HTMLElement).closest<HTMLElement>('[data-refresh-send]')?.dataset.refreshSend;
    if (sid) { try { const s = await apiPost<SendRecord & { note?: string }>(`/api/sends/${encodeURIComponent(sid)}/refresh`, {}); r.sends = r.sends.map((x) => (x.id === sid ? s : x)); (h.el.querySelector('.report-body') as HTMLElement).innerHTML = body(); } catch (err) { h.setStatus(`<span class="err">${esc((err as Error).message)}</span>`); } }
  });
}

const TABS: { id: HistoryTab; label: string; empty: string }[] = [
  { id: 'saved', label: 'Saved Internally', empty: 'No saved report versions match. A version appears here after Save Report (Download and Email save first).' },
  { id: 'downloaded', label: 'Downloaded', empty: 'No downloaded versions match. Each Download is recorded on the exact version it came from.' },
  { id: 'emailed', label: 'Emailed', empty: 'No emailed versions match. Each email is recorded on the exact version that was sent.' },
];
export async function openPastReports(ctx: ReportsCtx, initial: { q?: string; tab?: HistoryTab } = {}) {
  let tab: HistoryTab = initial.tab ?? 'saved';
  let rows: ReportSummary[] = [];
  const m = modal(`<div class="modal-head history-head"><div class="history-brand"><img src="/brand/rg-logo-white.png" width="46" height="32" alt="RG Investment Group"><h2>Comp Report History</h2></div><button type="button" class="btn ghost" data-close>Close</button></div>
    ${durability(ctx.config())}${ctx.offline() ? `<p class="notice warn">${esc(ctx.offline()!)}</p>` : ''}
    <form class="pr-filters" role="search"><input type="search" name="q" placeholder="Search by address" value="${esc(initial.q ?? '')}" aria-label="Search by address">
      <label>From <input type="date" name="from"></label><label>To <input type="date" name="to"></label>
      <input type="search" name="by" placeholder="Created by" aria-label="Created by">
      <select name="email" aria-label="Delivery"><option value="">Any delivery</option><option value="none">Not emailed</option><option value="accepted">Accepted by provider</option><option value="delivered">Delivered</option><option value="written-to-outbox">Fixture outbox</option><option value="failed">Failed</option><option value="not-configured">Not configured</option></select></form>
    <div class="pr-tabs" role="tablist" aria-label="Report activity">${TABS.map((t) => `<button type="button" role="tab" id="pr-tab-${t.id}" data-pr-tab="${t.id}" aria-controls="pr-panel" aria-selected="${t.id === tab}" tabindex="${t.id === tab ? 0 : -1}">${t.label} <span class="pr-count" data-pr-count="${t.id}">…</span></button>`).join('')}</div>
    <p class="muted small pr-help">Each row is one exact saved version. A version can be in more than one tab: saved, then downloaded and emailed.</p>
    <div class="pr-list" id="pr-panel" role="tabpanel" aria-labelledby="pr-tab-${tab}" aria-live="polite"><p class="muted">Loading…</p></div>`, 'Comp Report History');
  const form = m.el.querySelector('form') as HTMLFormElement; const list = m.el.querySelector('.pr-list') as HTMLElement;
  const also = (r: ReportSummary) => (r.tabs ?? []).filter((t) => t !== tab).map((t) => `<span class="tag">${t === 'saved' ? 'Saved' : t === 'downloaded' ? 'Downloaded' : 'Emailed'}</span>`).join(' ');
  const open = (r: ReportSummary) => `<button type="button" class="btn secondary sm" data-open="${esc(r.id)}" aria-label="Open version ${r.version} of ${esc(r.address ?? 'the report')}">Open v${r.version}</button>`;
  const ver = (r: ReportSummary) => `v${r.version}${r.parentId ? ' <small>revision</small>' : ''}`;
  const render = () => {
    for (const t of TABS) { const el = m.el.querySelector(`[data-pr-count="${t.id}"]`); if (el) el.textContent = String(rows.filter((r) => (r.tabs ?? ['saved']).includes(t.id)).length); }
    m.el.querySelectorAll<HTMLElement>('[data-pr-tab]').forEach((b) => { const on = b.dataset.prTab === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
    list.setAttribute('aria-labelledby', `pr-tab-${tab}`);
    const shown = rows.filter((r) => (r.tabs ?? ['saved']).includes(tab));
    if (!shown.length) { list.innerHTML = `<p class="muted">${TABS.find((t) => t.id === tab)!.empty}</p>`; return; }
    const head = tab === 'saved' ? ['Address', 'Version', 'Saved', 'By', 'Comps', 'Gaps', 'Also', '']
      : tab === 'downloaded' ? ['Address', 'Version', 'Last downloaded', 'By', 'Downloads', 'Also', '']
        : ['Address', 'Version', 'Recipient', 'Delivery', 'Sent', 'By', 'Also', ''];
    const cells = (r: ReportSummary) => tab === 'saved'
      ? [esc(r.address ?? '—'), ver(r), esc(fmtTime(r.createdAt)), esc(r.createdBy), String(r.compCount), String(r.gaps), also(r), open(r)]
      : tab === 'downloaded'
        ? [esc(r.address ?? '—'), ver(r), r.downloads?.last ? esc(fmtTime(r.downloads.last.at)) : '—', esc(r.downloads?.last?.by ?? '—'), String(r.downloads?.count ?? r.activity?.downloads ?? 0), also(r), open(r)]
        : [esc(r.address ?? '—'), ver(r), (r.emails ?? []).slice(0, 3).map((e) => esc(e.to)).join('<br>') + ((r.emails?.length ?? 0) > 3 ? `<small>+${r.emails!.length - 3} more</small>` : ''), r.email ? esc(statusLabel[r.email.status] ?? r.email.status) : '—', r.email ? esc(fmtTime(r.email.at)) : '—', esc(r.emails?.[0]?.by ?? '—'), also(r), open(r)];
    list.innerHTML = `<div class="table-scroll"><table class="pr-table"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${shown.map((r) => `<tr>${cells(r).map((c, i) => (i === 0 ? `<th scope="row">${c}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</tbody></table></div>`;
  };
  const load = async () => {
    const q = new URLSearchParams([...new FormData(form).entries()].filter(([, v]) => v) as [string, string][]);
    try { rows = await apiGet<ReportSummary[]>(`/api/reports?${q}`); render(); }
    catch (e) { list.innerHTML = `<p class="err">${esc((e as Error).message)}</p>`; }
  };
  form.addEventListener('input', () => void load()); form.addEventListener('submit', (e) => { e.preventDefault(); void load(); });
  m.el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-close]') || t === m.el) { m.close(); return; }
    const tb = t.closest<HTMLElement>('[data-pr-tab]'); if (tb) { tab = tb.dataset.prTab as HistoryTab; render(); tb.focus(); return; }
    const id = t.closest<HTMLElement>('[data-open]')?.dataset.open; if (id) { m.close(); void openSavedReport(ctx, id); }
  });
  m.el.querySelector('.pr-tabs')!.addEventListener('keydown', (e) => {
    const k = (e as KeyboardEvent).key; if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(k)) return;
    e.preventDefault(); const i = TABS.findIndex((x) => x.id === tab);
    tab = TABS[k === 'Home' ? 0 : k === 'End' ? TABS.length - 1 : (i + (k === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id;
    render(); (m.el.querySelector(`[data-pr-tab="${tab}"]`) as HTMLElement).focus();
  });
  await load();
  (form.querySelector('input') as HTMLInputElement).focus();
}

export function openEmailDialog(ctx: ReportsCtx, reportId: string, externalHtml: string) {
  const cfg = ctx.config();
  const em = cfg?.email; const crm = cfg?.crm;
  const emailState = !em ? 'Saved work is unavailable, so email cannot be sent.' : !em.configured ? `Email is not configured on the server, so Send will be logged as "not sent". Needs ${esc(em.needs ?? '')}.` : em.fixture ? 'FIXTURE outbox: the message is written on the server and not delivered to anyone.' : `Sends through ${esc(em.provider ?? '')} from ${esc(em.from ?? '')}.`;
  const m = modal(`<div class="modal-head"><h2>Email report</h2><button type="button" class="btn ghost" data-close>Close</button></div>
    <p class="notice${em?.configured && !em.fixture ? '' : ' warn'}">${emailState}</p>
    <p class="muted small">Recipients receive the <strong>Buyer Comp Report</strong> built on the server, in the message and as the attached file: no third-party company names, listing details or photos, private links, staff notes, internal pricing or review flags. It ends with the standard disclaimer.</p>
    <div class="email-grid"><div class="email-form">
      <label>Recipient email <input type="email" name="to" autocomplete="off" required placeholder="name@example.com"></label>
      <div class="crm"><label>Or choose a CRM contact <input type="search" name="crm" placeholder="${crm?.configured ? `Search ${crm.fixture ? 'FIXTURE contacts' : 'HighLevel contacts'}` : 'CRM not connected'}"${crm?.configured ? '' : ' disabled'}></label>
        ${crm?.configured ? '' : `<p class="muted small">CRM lookup needs ${esc(crm?.needs ?? 'server configuration')}. Enter the email manually.</p>`}<ul class="crm-results" role="listbox"></ul></div>
      <label>Subject <input type="text" name="subject" value="Comparable properties report"></label>
      <label>Message <textarea name="message" rows="4">Here are the comparable properties we reviewed.</textarea></label>
      <label>Offer stated in this email <span class="muted">(optional; logged in the Offers log as sent once the email is accepted for delivery)</span><input type="number" name="offer" min="0" step="500" placeholder="e.g. 42000"></label>
      <div class="email-check" aria-live="polite"></div>
      <div class="modal-actions"><button type="button" class="btn ghost" data-review>Review before sending</button><button type="button" class="btn" data-send disabled>Send</button></div>
    </div><div class="email-preview"><span class="label">Preview of what the recipient gets</span><iframe title="Buyer Comp Report preview" sandbox="" srcdoc="${esc(`<!doctype html><meta charset="utf-8"><style>body{font:13px system-ui;margin:12px;color:#16181c}img{max-width:100%}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:3px;font-size:11px;text-align:left}.pin{display:none}.report-brand{font-weight:700;color:#444}.logo{display:inline-grid;place-items:center;width:20px;height:20px;margin-right:4px;border-radius:5px;background:#4c8dff;color:#fff;font-size:10px}</style>${externalHtml}`)}"></iframe></div></div>`, 'Email report');
  const q = (n: string) => m.el.querySelector(`[name="${n}"]`) as HTMLInputElement;
  let contact: { id: string; name: string } | null = null;
  const sendBtn = m.el.querySelector('[data-send]') as HTMLButtonElement;
  const check = m.el.querySelector('.email-check') as HTMLElement;
  const reset = () => { sendBtn.disabled = true; check.innerHTML = ''; };
  m.el.addEventListener('input', (e) => { if ((e.target as HTMLElement).getAttribute('name') !== 'crm') reset(); });
  q('to').addEventListener('input', () => { contact = null; });
  let t: ReturnType<typeof setTimeout>;
  q('crm')?.addEventListener('input', () => { clearTimeout(t); t = setTimeout(async () => {
    const box = m.el.querySelector('.crm-results') as HTMLElement;
    try { const r = await apiGet<{ contacts: { id: string; name: string; email: string }[]; error?: string; fixture?: boolean }>(`/api/contacts?q=${encodeURIComponent(q('crm').value)}`);
      box.innerHTML = r.error ? `<li class="err">${esc(r.error)}</li>` : r.contacts.map((c) => `<li role="option"><button type="button" data-contact="${esc(c.id)}" data-email="${esc(c.email)}" data-name="${esc(c.name)}">${esc(c.name)} <small>${esc(c.email)}${r.fixture ? ' · fixture' : ''}</small></button></li>`).join('') || '<li class="muted">No contacts match.</li>';
    } catch (e) { box.innerHTML = `<li class="err">${esc((e as Error).message)}</li>`; }
  }, 250); });
  m.el.addEventListener('click', async (e) => {
    const tEl = e.target as HTMLElement;
    if (tEl.closest('[data-close]')) { m.close(); return; }
    const c = tEl.closest<HTMLElement>('[data-contact]');
    if (c) { q('to').value = c.dataset.email!; contact = { id: c.dataset.contact!, name: c.dataset.name! }; reset(); (m.el.querySelector('.crm-results') as HTMLElement).innerHTML = ''; return; }
    if (tEl.closest('[data-review]')) {
      const to = q('to').value.trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) { check.innerHTML = '<p class="err">Enter a valid recipient email.</p>'; return; }
      check.innerHTML = `<div class="confirm"><p><strong>To:</strong> ${esc(to)}${contact ? ` (${esc(contact.name)}, CRM)` : ' (entered manually)'}</p><p><strong>Subject:</strong> ${esc(q('subject').value)}</p><p><strong>Report:</strong> saved version ${esc(reportId)}, the Buyer Comp Report shown at right.</p>${q('offer').value ? `<p><strong>Offer stated:</strong> $${Number(q('offer').value).toLocaleString('en-US')} (will be logged)</p>` : ''}</div>`;
      sendBtn.disabled = false; sendBtn.focus(); return;
    }
    if (tEl.closest('[data-send]') && !sendBtn.disabled) {
      sendBtn.disabled = true; check.insertAdjacentHTML('beforeend', '<p>Sending…</p>');
      try {
        const r = await apiPost<SendRecord>(`/api/reports/${encodeURIComponent(reportId)}/send`, { to: q('to').value.trim(), subject: q('subject').value, message: (m.el.querySelector('[name="message"]') as HTMLTextAreaElement).value, contactId: contact?.id ?? null, contactName: contact?.name ?? null, offer: q('offer').value ? { amount: Number(q('offer').value) } : null });
        check.innerHTML = `<p class="${r.status === 'accepted' || r.status === 'delivered' ? 'ok' : 'warn'}"><strong>${esc(statusLabel[r.status] ?? r.status)}.</strong> ${esc(r.detail)} Logged on the report.${r.offerId ? ` Offer logged as <strong>${r.status === 'accepted' || r.status === 'delivered' ? 'sent' : 'recorded (email not delivered, so not marked sent)'}</strong> (${esc(r.offerId)}).` : ''}</p>`; ctx.onSaved();
      } catch (err) {
        const b = (err as { body?: SendRecord }).body;
        check.innerHTML = `<p class="err"><strong>${esc(b?.status ? statusLabel[b.status] ?? b.status : 'Not sent')}.</strong> ${esc(b?.detail ?? (err as Error).message)} The attempt is logged on the report.</p>`;
      }
    }
  });
  q('to').focus();
}
