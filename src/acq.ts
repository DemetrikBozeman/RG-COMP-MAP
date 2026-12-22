// Acquisitions connection. "Open in RG Maps" on an opportunity arrives as
//   /map?opp=<opportunityId>&property=<shared property id>[&crmProperty=<id>][&address=<text>][&back=<url>]
// Maps selects the shared property (shared IDs only; an address alone must be confirmed by staff),
// keeps a Back to Opportunity link, and lets staff attach the exact saved comp report version.
import { esc, k } from './data';
import { apiGet, apiPost, type PropertyRecord, type ReportSummary } from './api';
import { geocodeLookup } from './subject';

export interface Attachment { id: string; opportunityId: string; propertyId: string; address: string; reportId: string; reportFamily: string; reportVersion: number; reportCreatedAt: string; comps: { n: number; id: string | null; address: string | null; price: number | null; distanceMi: number | null }[]; note: string | null; by: string; at: string; supersedes: string | null; mapsUrl: string; sync: { status: string; detail: string; at: string } }
export interface Activity { id: string; opportunityId: string; attachmentId: string; kind: string; text: string; by: string; at: string }
export interface OppView { link: { id: string; propertyId: string | null; address: string | null; source: string } | null; attachments: Attachment[]; activity: Activity[]; oppUrl: string | null }
interface Resolve { link: OppView['link']; property: PropertyRecord | null; matched: string | null; address: string | null; needsConfirm: boolean; candidates: PropertyRecord[]; oppUrl: string | null }
export interface OppCtx { id: string; back: string | null; propertyId: string | null; address: string | null; view: OppView | null; candidates?: { label: string; lon: number; lat: number; zip: string | null; propertyId?: string }[] }
const KEY = 'rgmaps.opp';
let opp: OppCtx | null = (() => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null'); } catch { return null; } })();
const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(opp)); } catch { /* ignore */ } };
export const currentOpp = () => opp;
export function clearOpp() { opp = null; save(); }

/** A Back link is only kept when it points at the configured Acquisitions site. */
function safeBack(back: string | null, oppUrl: string | null) {
  if (!oppUrl) return null;
  try { if (back && new URL(back).origin === new URL(oppUrl).origin && /^https?:$/.test(new URL(back).protocol)) return back; } catch { /* fall through */ }
  return oppUrl;
}
export interface AcqHooks { toast: (m: string, bad?: boolean) => void; openProperty: (p: PropertyRecord) => void; showConfirm: () => void; reloadProps: () => Promise<void> }
/** Read the entry parameters (once) and select the property. */
export async function enterFromUrl(h: AcqHooks) {
  const q = new URLSearchParams(location.search);
  const id = q.get('opp'); if (!id) return false;
  try {
    const r = await apiGet<Resolve>(`/api/opportunities/${encodeURIComponent(id)}/resolve?${new URLSearchParams({ ...(q.get('property') ? { property: q.get('property')! } : {}), ...(q.get('crmProperty') ? { crmProperty: q.get('crmProperty')! } : {}), ...(q.get('address') ? { address: q.get('address')! } : {}) })}`);
    opp = { id, back: safeBack(q.get('back'), r.oppUrl), propertyId: r.property?.id ?? null, address: r.address, view: null };
    if (r.property) {
      // Shared IDs matched: record the link (idempotent) and open the property.
      if (!r.link?.propertyId) await apiPost(`/api/opportunities/${encodeURIComponent(id)}/link`, { propertyId: r.property.id, matched: 'shared-ids' });
      await h.reloadProps();
      save(); await refreshOpp(); h.openProperty(r.property); return true;
    }
    // Address only: staff confirm the matching property before anything is attached.
    const cands: OppCtx['candidates'] = r.candidates.map((p) => ({ label: p.address, lon: p.lon, lat: p.lat, zip: p.zip, propertyId: p.id }));
    if (r.address) { try { for (const g of await geocodeLookup(r.address)) if (g.lon != null && g.precision === 'address' && !cands.some((c) => c.label.split(',')[0].toLowerCase() === g.label.split(',')[0].toLowerCase())) cands.push({ label: g.label, lon: g.lon, lat: g.lat!, zip: g.zip ?? null }); } catch { /* geocoder unavailable */ } }
    opp.candidates = cands; save(); h.showConfirm(); return true;
  } catch (e) { h.toast(`Could not open opportunity ${id}: ${(e as Error).message}`, true); return false; }
}
export async function refreshOpp() { if (!opp) return; try { opp.view = await apiGet<OppView>(`/api/opportunities/${encodeURIComponent(opp.id)}`); save(); } catch { /* keep the last view */ } }
export function confirmHtml() {
  if (!opp) return '';
  return `<div class="panel-head"><div><h2>Confirm the property</h2><p class="muted">Opportunity <strong>${esc(opp.id)}</strong> has an address but no shared property ID${opp.address ? `: “${esc(opp.address)}”` : ''}. Choose the matching property before anything is attached.</p></div></div>
    ${opp.back ? `<p><a class="btn ghost" href="${esc(opp.back)}">← Back to Opportunity</a></p>` : ''}
    ${opp.candidates?.length ? `<ul class="list">${opp.candidates.map((c, i) => `<li><div class="row"><span class="row-main"><span class="row-title">${esc(c.label)}</span><span class="row-sub">${c.propertyId ? 'Saved RG property' : 'Address lookup (US Census)'}${c.zip ? ` · ZIP ${esc(c.zip)}` : ''}</span></span><button type="button" class="btn" data-action="opp-confirm" data-i="${i}">This is the property</button></div></li>`).join('')}</ul>`
      : '<p class="notice">No matching property found. Search for the address above, open it, then use Attach to Opportunity.</p>'}
    <button type="button" class="btn ghost" data-action="opp-cancel">Not now</button>`;
}
export async function confirmCandidate(i: number, h: AcqHooks) {
  const c = opp?.candidates?.[i]; if (!opp || !c) return;
  const r = await apiPost<{ property: PropertyRecord }>(`/api/opportunities/${encodeURIComponent(opp.id)}/link`, c.propertyId ? { propertyId: c.propertyId, confirm: true } : { property: { address: c.label, lon: c.lon, lat: c.lat, zip: c.zip }, confirm: true });
  opp.propertyId = r.property.id; opp.candidates = undefined; save();
  await h.reloadProps(); await refreshOpp();
  h.toast(`Linked opportunity ${opp.id} to ${r.property.address.split(',')[0]}.`);
  h.openProperty(r.property);
}
/** Bar on the property workspace while working an opportunity. */
export function oppBar(propertyId: string | null | undefined) {
  if (!opp || !propertyId || opp.propertyId !== propertyId) return '';
  const atts = opp.view?.attachments ?? [];
  return `<div class="opp-bar" role="region" aria-label="Acquisitions opportunity"><div><span class="muted small">Acquisitions opportunity</span><strong>${esc(opp.id)}</strong></div>
    ${opp.back ? `<a class="btn ghost" href="${esc(opp.back)}">← Back to Opportunity</a>` : '<span class="muted small" title="Set RG_MAPS_ACQ_OPP_URL on the server">No Acquisitions link configured</span>'}
    <button type="button" class="btn" data-action="opp-attach">Attach to Opportunity</button>
    ${atts.length ? `<span class="muted small">${atts.length} attached</span>` : ''}</div>`;
}
const SYNC_LABEL: Record<string, string> = { delivered: 'Delivered to Acquisitions', 'written-to-outbox': 'Fixture outbox (not sent)', 'not-configured': 'Waiting: Acquisitions pulls it', failed: 'Delivery failed', pending: 'Pending' };
/** Attachments for this property's opportunities (workspace section). */
export function attachmentsHtml(atts: Attachment[]) {
  if (!atts.length) return '';
  const rows = atts.slice().sort((a, b) => b.at.localeCompare(a.at));
  return `<details class="ws-section ws-collapse" id="ws-attach"><summary><h3>Attached to opportunities (${rows.length})</h3></summary><ul class="att-list">${rows.map((a) => `<li><strong>${esc(a.opportunityId)}</strong> · report v${a.reportVersion} · ${a.comps.length} comp${a.comps.length === 1 ? '' : 's'} · ${esc(a.by.split('@')[0])} ${esc(a.at.slice(0, 10))}
      <br><span class="sync ${esc(a.sync.status)}">${esc(SYNC_LABEL[a.sync.status] ?? a.sync.status)}</span>${a.sync.status === 'failed' ? ` <button type="button" class="linkish" data-action="opp-sync" data-opp="${esc(a.opportunityId)}" data-att="${esc(a.id)}">Retry</button>` : ''}
      ${a.note ? `<br><span class="muted small">Staff note: ${esc(a.note)}</span>` : ''}<br><button type="button" class="linkish" data-action="open-report" data-report="${esc(a.reportId)}">Open report v${a.reportVersion}</button></li>`).join('')}</ul></details>`;
}
const uid = () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
interface FormOpts { title: string; body: string; submit: string; onSubmit: (f: HTMLFormElement) => Promise<void>; wide?: boolean }
/** Attach dialog: the exact saved report version, its comps, and an internal note. */
export async function openAttach(h: { toast: AcqHooks['toast']; formDialog: (o: FormOpts) => void; subject: { label: string; propertyId?: string | null } | null; picks: string[]; previewReport: () => void; ensureProperty: () => Promise<PropertyRecord | null>; after: () => Promise<void> }, attachedForProperty: Attachment[]) {
  const s = h.subject; if (!s) return;
  let reports: ReportSummary[] = [];
  try { reports = (await apiGet<ReportSummary[]>(`/api/reports?q=${encodeURIComponent(s.label.split(',')[0])}`)).sort((a, b) => b.createdAt.localeCompare(a.createdAt)); } catch (e) { h.toast((e as Error).message, true); return; }
  const oppId = opp && opp.propertyId === s.propertyId ? opp.id : attachedForProperty[0]?.opportunityId ?? '';
  const known = new Set(attachedForProperty.filter((a) => a.opportunityId === oppId).map((a) => a.reportId));
  const latest = reports[0];
  // The idempotency key is fixed when the dialog opens: double clicks and retries send the same one.
  const key = uid();
  let detail: Record<string, string[]> = {};
  try { for (const r of reports.slice(0, 6)) detail[r.id] = ((await apiGet<{ snapshot?: { rows?: { comp?: { id?: string } }[] } }>(`/api/reports/${encodeURIComponent(r.id)}`)).snapshot?.rows ?? []).map((x) => x.comp?.id ?? ''); } catch { detail = {}; }
  const differs = latest && detail[latest.id] && (detail[latest.id].length !== h.picks.length || detail[latest.id].some((x) => !h.picks.includes(x)));
  h.formDialog({
    title: 'Attach to Opportunity', wide: true,
    body: `<p class="muted"><strong>${esc(s.label)}</strong>. Attaches the saved report version you choose, its comps, and an internal staff note. Attaching the same version again does nothing; a new version is added and earlier ones stay accessible.</p>
      <label>Opportunity ID<input name="opp" required value="${esc(oppId)}" placeholder="from Acquisitions"${opp && opp.propertyId === s.propertyId ? ' readonly' : ''}></label>
      ${opp && opp.propertyId === s.propertyId ? '' : '<label class="chk"><input type="checkbox" name="confirm"> I confirm this property is the opportunity’s property</label>'}
      ${differs ? `<p class="notice">Your current comps differ from the latest saved report (v${latest.version}). To attach them, save a new report version first. <button type="button" class="btn ghost" data-preview-report>Preview Report</button></p>` : ''}
      ${reports.length ? `<fieldset><legend>Saved comp report version</legend>${reports.map((r, i) => `<label class="chk"><input type="radio" name="report" value="${esc(r.id)}"${i === 0 ? ' checked' : ''}>v${r.version} · ${esc(r.createdAt.slice(0, 16).replace('T', ' '))} · ${r.compCount} comp${r.compCount === 1 ? '' : 's'} · ${esc(r.createdBy.split('@')[0])}${known.has(r.id) ? ' · <strong>already attached</strong>' : ''}</label>`).join('')}</fieldset>`
        : `<p class="notice">No saved comp report for this property yet. Use Preview Report → Save Report first. <button type="button" class="btn ghost" data-preview-report>Preview Report</button></p>`}
      <label>Internal staff note<textarea name="note" rows="3" placeholder="Visible to RG staff in Acquisitions only; never sent to the seller"></textarea></label>`,
    submit: 'Attach',
    onSubmit: async (f) => {
      const g = (n: string) => ((f.elements.namedItem(n) as HTMLInputElement | null)?.value ?? '').trim();
      const oid = g('opp'); if (!oid) throw new Error('Enter the opportunity ID.');
      const reportId = (f.querySelector('input[name=report]:checked') as HTMLInputElement | null)?.value; if (!reportId) throw new Error('Choose a saved report version (save one first).');
      const prop = s.propertyId ? { id: s.propertyId } : await h.ensureProperty(); if (!prop) throw new Error('The property could not be saved.');
      if (!(opp && opp.id === oid && opp.propertyId === prop.id)) {
        if (!(f.elements.namedItem('confirm') as HTMLInputElement | null)?.checked) throw new Error('Confirm that this property is the opportunity’s property.');
        await apiPost(`/api/opportunities/${encodeURIComponent(oid)}/link`, { propertyId: prop.id, confirm: true });
      }
      const r = await apiPost<{ attachment: Attachment; existed: boolean }>(`/api/opportunities/${encodeURIComponent(oid)}/attachments`, { idempotencyKey: key, propertyId: prop.id, reportId, note: g('note') || undefined });
      if (opp && opp.id === oid) await refreshOpp();
      await h.after();
      h.toast(r.existed ? `Already attached: report v${r.attachment.reportVersion} is on opportunity ${oid}. Nothing duplicated.` : `Attached report v${r.attachment.reportVersion} (${r.attachment.comps.length} comp${r.attachment.comps.length === 1 ? "" : "s"}${r.attachment.comps[0]?.price != null ? `, from ${k(Math.min(...r.attachment.comps.filter((c) => c.price != null).map((c) => c.price!)))}` : ''}) to ${oid}. ${SYNC_LABEL[r.attachment.sync.status] ?? r.attachment.sync.status}.`);
    },
  });
  document.querySelectorAll<HTMLElement>('#dialog-host [data-preview-report]').forEach((b) => b.addEventListener('click', () => { (document.querySelector('#dialog-host [data-cancel]') as HTMLElement | null)?.click(); h.previewReport(); }));
}
export async function retrySync(oppId: string, attId: string) { await apiPost(`/api/opportunities/${encodeURIComponent(oppId)}/attachments/${encodeURIComponent(attId)}/sync`, {}); }
