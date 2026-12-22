// Saved Lists: Save to List from any property (searched, RG deal pin, outside listing, map selection),
// the list table and map views, bulk actions (move, copy, remove, assign and follow up, export, use as
// comps, draft offers), list templates, and working through a list with Next and Previous.
// Each property is one shared record; list-specific notes, assignment, next step and due date live on
// the list entry. Permissions are the server's: personal lists are only their owner's, team lists are
// every staff member's, and exports only carry columns the server allows.
import { esc, k, money, TIER_LABEL, COMP_SOURCE_LABEL, compSource, type Comp, type Dataset } from './data';
import { apiGet, apiPost, type StoreState, type ListRecord, type ListEntryRecord, type PropertyRecord, type OfferRecord, type ListTemplate, type SourceRef } from './api';
import { OFFER_STATUS_LABEL } from './history';
import { ICON } from './icons';
import type { Subject } from './compset';

interface FormOpts { title: string; body: string; submit: string; onSubmit: (f: HTMLFormElement, submitter: string) => Promise<void>; extraSubmit?: { id: string; label: string }; wide?: boolean }
export interface ListsCtx {
  store: StoreState; data: () => Dataset;
  toast: (msg: string, bad?: boolean) => void;
  formDialog: (o: FormOpts) => void;
  fval: (f: HTMLFormElement, n: string) => string;
  reload: (...cols: string[]) => Promise<void>;
  subject: () => Subject | null;
  ensureProperty: (extra?: Record<string, unknown>) => Promise<PropertyRecord | null>;
  openProperty: (p: PropertyRecord) => void;
  openSide: (panel: string) => void;
  rerender: () => void;
  fitPoints: (pts: [number, number][]) => void;
  /** Highlight a list's properties on the map (null clears). */
  /** Draw rows on the map in focus (on-map Exit focus); null clears a list focus. */
  mapFocus: (pts: { lon: number; lat: number; label: string; on: boolean }[] | null, meta?: { label: string; scope: string; missing: string[]; onExit?: () => void }) => void;
  compById: (id: string) => Comp | null;
  isPicked: (id: string) => boolean;
  addComp: (id: string) => void;
  /** Ids of every source record that is the same property as this comp (several sources at one address). */
  groupIds: (id: string) => string[];
  openDraftFor: (p: PropertyRecord) => void;
}
let C: ListsCtx;
export function initLists(ctx: ListsCtx) { C = ctx; }

// ---------------------------------------------------------------- toast with actions
export function actionToast(msg: string, actions: { label: string; run: () => void }[], ms = 9000) {
  let el = document.getElementById('toast-actions');
  if (!el) { el = document.createElement('div'); el.id = 'toast-actions'; el.className = 'toast act'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.append(el); }
  el.innerHTML = `<span>${esc(msg)}</span>${actions.map((a, i) => `<button type="button" class="btn ghost" data-i="${i}">${esc(a.label)}</button>`).join('')}<button type="button" class="x" aria-label="Dismiss">×</button>`;
  el.hidden = false;
  const hide = () => { el!.hidden = true; };
  el.onclick = (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('button'); if (!b) return; if (b.dataset.i != null) actions[Number(b.dataset.i)].run(); hide(); };
  clearTimeout((el as unknown as { _t?: number })._t);
  (el as unknown as { _t?: number })._t = window.setTimeout(hide, ms);
}

// ---------------------------------------------------------------- shared helpers
const visibleEntries = (listId: string) => C.store.listentries.filter((e) => e.listId === listId && !e.removed);
const propById = (id: string) => C.store.properties.find((p) => p.id === id) ?? null;
const listName = (id: string) => C.store.lists.find((l) => l.id === id)?.name ?? 'the list';
export const sameAddr = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.split(',')[0].trim().toLowerCase().replace(/\s+/g, ' ') === b.split(',')[0].trim().toLowerCase().replace(/\s+/g, ' ');
export function listsFor(propertyId: string | null | undefined) {
  if (!propertyId) return [];
  const ids = new Set(C.store.listentries.filter((e) => e.propertyId === propertyId && !e.removed).map((e) => e.listId));
  return C.store.lists.filter((l) => ids.has(l.id));
}
/** A property someone can save: the subject, a searched address, an RG deal or an outside listing. */
export interface SaveTarget { label: string; address: string; lon: number; lat: number; zip: string | null; details?: Record<string, unknown>; sources?: SourceRef[]; propertyId?: string | null; recordType?: string }
/** The shared property record already on file for a target, if any (same address within ~200 m). */
export function propertyForTarget(t: { address: string; lon: number; lat: number; propertyId?: string | null }): PropertyRecord | null {
  if (t.propertyId) { const p = propById(t.propertyId); if (p) return p; }
  return C.store.properties.find((p) => sameAddr(p.address, t.address) && Math.abs(p.lon - t.lon) < 0.002 && Math.abs(p.lat - t.lat) < 0.002) ?? null;
}
/** Where a property stands: saved, comps picked, assessment, draft or sent offer, under contract or closed. */
export function milestones(p: { id?: string | null; address: string } | null): string[] {
  if (!p) return [];
  const out: string[] = [];
  const prop = p.id ? propById(p.id) : null;
  if (p.id && listsFor(p.id).length) out.push('Saved');
  if (prop?.work?.picks.length) out.push(`${prop.work.picks.length} comp${prop.work.picks.length === 1 ? '' : 's'} picked`);
  const offers = C.store.offers.filter((o) => (p.id && o.propertyId === p.id) || sameAddr(o.address, p.address));
  if (offers.some((o) => o.status === 'draft')) out.push('Draft offer');
  const sent = offers.filter((o) => o.status !== 'draft' && o.status !== 'recorded');
  if (sent.length) out.push(`Offer ${OFFER_STATUS_LABEL[sent[sent.length - 1].status]?.toLowerCase() ?? sent[sent.length - 1].status}`);
  else if (offers.some((o) => o.status === 'recorded')) out.push('Offer logged');
  const deal = C.data().deals.find((d) => sameAddr(d.address, p.address));
  if (deal) out.push(deal.status === 'closed' ? (deal.verified ? 'Closed · confirmed' : 'Closed · pending confirmation') : deal.status === 'under_contract' ? 'Under contract' : deal.status === 'fell_through' ? 'Fell through' : 'In progress');
  return out;
}

interface Meta { templates: ListTemplate[]; columns: [string, string][]; notExportable: string[]; nextSteps: string[] }
let metaCache: Meta | null = null;
async function meta(fresh = false): Promise<Meta> {
  if (!metaCache || fresh) {
    try { const j = await apiGet<Meta & { lists: unknown[] }>('/api/lists'); metaCache = { templates: j.templates ?? [], columns: j.columns ?? [], notExportable: j.notExportable ?? [], nextSteps: j.nextSteps ?? [] }; }
    catch { metaCache = metaCache ?? { templates: [], columns: [], notExportable: [], nextSteps: [] }; }
  }
  return metaCache;
}
const nextSteps = () => metaCache?.nextSteps?.length ? metaCache.nextSteps : C.store.config?.nextSteps ?? ['Needs Comps', 'Ready for Review'];
const colLabel = (id: string) => metaCache?.columns.find((c) => c[0] === id)?.[1] ?? id.replace(/_/g, ' ');

/** Why lists cannot be saved right now (server offline, or a server build without Saved Lists), or null. */
export function listsBlocked(): string | null {
  const st = C.store;
  if (st.offline) return st.offline;
  const miss = (['lists', 'listentries', 'properties'] as const).filter((c) => st.unavailable?.[c]);
  return miss.length ? `Saved Lists are unavailable: the server did not return ${miss.join(', ')} (${st.unavailable[miss[0]]}). Restart RG Maps on the current version, then reload this page.` : null;
}

// ---------------------------------------------------------------- Save to List (one property)
function subjectTarget(): SaveTarget | null {
  const s = C.subject(); if (!s) return null;
  return { label: s.label, address: s.label, lon: s.lon, lat: s.lat, zip: s.zip, details: s.details ?? {}, propertyId: s.propertyId ?? null, sources: [{ kind: 'search', id: null, label: s.provider }] };
}
const listChoice = (l: ListRecord, mine: Set<string>, checked = false) => `<label class="chk list-pick"><input type="checkbox" name="list" value="${esc(l.id)}"${mine.has(l.id) ? ' checked disabled' : checked ? ' checked' : ''}><span>${esc(l.name)}</span> <span class="kind ${l.kind}">${l.kind === 'team' ? 'Team' : 'Personal'}</span> <span class="muted small">${visibleEntries(l.id).length}${mine.has(l.id) ? ' · <strong>already saved here</strong>' : ''}</span></label>`;
function listChoicesHtml(mine: Set<string>) {
  const personal = C.store.lists.filter((l) => l.kind === 'personal'); const team = C.store.lists.filter((l) => l.kind === 'team');
  return `<fieldset data-list-choices><legend>Your lists</legend>${personal.map((l) => listChoice(l, mine)).join('') || '<p class="muted small" data-no-personal>No personal lists yet.</p>'}</fieldset>
    <fieldset data-team-choices><legend>Team lists</legend>${team.map((l) => listChoice(l, mine)).join('') || '<p class="muted small" data-no-team>No team lists yet.</p>'}</fieldset>`;
}
function createListFieldset(tpls: ListTemplate[]) {
  return `<fieldset><legend>Create a list</legend>
    <label>Start from <select name="template"><option value="">Blank list</option>${tpls.map((t) => `<option value="${esc(t.id)}">${esc(t.name)} (${t.kind === 'team' ? 'team' : 'personal'}${t.builtIn ? '' : ', saved template'})</option>`).join('')}</select></label>
    <div class="fd-row"><label>Name <input name="newName" placeholder="e.g. South Jackson follow-ups"></label>
    <label>Visible to <select name="kind"><option value="personal">Only me (personal)</option><option value="team">Everyone on staff (team)</option></select></label></div>
    <button type="button" class="btn ghost" data-create-list>Create list</button> <span class="muted small" data-create-status role="status"></span></fieldset>`;
}
/** Create the list named in a dialog, add it to the ticked choices and clear the inputs. */
async function createInDialog(f: HTMLFormElement, mine: Set<string>): Promise<ListRecord> {
  const tpl = C.fval(f, 'template'); const nn = C.fval(f, 'newName');
  if (!tpl && !nn) throw new Error('Name the list or choose a template.');
  const l = await apiPost<ListRecord>('/api/lists', { template: tpl || undefined, name: nn || undefined, kind: tpl && !nn ? undefined : C.fval(f, 'kind') });
  if (!C.store.lists.some((x) => x.id === l.id)) C.store.lists.push(l);
  const box = f.querySelector(l.kind === 'team' ? '[data-team-choices]' : '[data-list-choices]')!;
  box.querySelector('[data-no-personal],[data-no-team]')?.remove();
  box.insertAdjacentHTML('beforeend', listChoice(l, mine, true));
  (f.elements.namedItem('newName') as HTMLInputElement).value = ''; (f.elements.namedItem('template') as HTMLSelectElement).value = '';
  return l;
}
function wireCreate(form: HTMLFormElement | null, mine: Set<string>) {
  form?.querySelector('[data-create-list]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLButtonElement; const st = form.querySelector<HTMLElement>('[data-create-status]')!; const err = form.querySelector<HTMLElement>('.fd-err')!;
    btn.disabled = true; err.textContent = ''; st.textContent = 'Creating…';
    try { const l = await createInDialog(form, mine); st.textContent = `Created ${l.name}. It is ticked above; press Save to add the property.`; }
    catch (x) { st.textContent = ''; err.textContent = `List not created: ${(x as Error).message}`; }
    finally { btn.disabled = false; }
  });
}
/** Reload lists from the server so lists made in another tab, by a teammate, or before a server restart are offered. */
async function freshLists(): Promise<string | null> {
  try { await C.reload('lists', 'listentries', 'properties'); await meta(true); return null; }
  catch (e) { return `The lists could not be loaded from the server: ${(e as Error).message}`; }
}
export async function openSaveToList(target?: SaveTarget) {
  const blocked = listsBlocked(); if (blocked) { C.toast(blocked, true); return; }
  const t0 = target ?? subjectTarget(); if (!t0) return;
  const loadErr = await freshLists();
  if (loadErr) { C.toast(loadErr, true); return; }
  const existing = propertyForTarget(t0);
  const mine = new Set(listsFor(existing?.id).map((l) => l.id));
  const tpls = (await meta()).templates;
  C.formDialog({
    title: 'Save to List', wide: true,
    body: `<p class="muted"><strong>${esc(t0.label)}</strong>${t0.recordType ? ` · ${esc(t0.recordType)}` : ''}. One shared property record; each list keeps its own notes, assignee, next step and due date.</p>
      ${mine.size ? `<p class="small">Already on: ${[...mine].map((id) => `<strong>${esc(listName(id))}</strong>`).join(', ')}. It can be on several lists.</p>` : ''}
      ${listChoicesHtml(mine)}${createListFieldset(tpls)}
      <div class="fd-grid"><label class="wide">Notes for this list <textarea name="notes" rows="2"></textarea></label>
        <label>Assigned to <input name="assignee" placeholder="name or email"></label><label>Next step <input name="nextStep" list="next-steps" placeholder="e.g. Needs Comps"></label><label>Due <input name="due" type="date"></label></div>
      <datalist id="next-steps">${nextSteps().map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`,
    submit: 'Save',
    onSubmit: async (f) => {
      // A name typed but not yet created is created on Save, once (a retry reuses it).
      if (C.fval(f, 'template') || C.fval(f, 'newName')) await createInDialog(f, mine);
      const chosen = [...f.querySelectorAll<HTMLInputElement>('input[name=list]:checked:not(:disabled)')].map((x) => x.value);
      if (!chosen.length) throw new Error(mine.size ? 'It is already on the ticked lists. Choose another list or create one.' : 'Choose a list or create one.');
      let propertyId = existing?.id ?? null;
      if (!target) { const prop = await C.ensureProperty(); if (!prop) throw new Error('The property could not be saved, so it was not added to a list.'); propertyId = prop.id; }
      const made: { entry: ListEntryRecord; existed: boolean }[] = [];
      for (const listId of chosen) {
        const body = { listId, notes: C.fval(f, 'notes') || undefined, assignee: C.fval(f, 'assignee') || undefined, nextStep: C.fval(f, 'nextStep') || undefined, due: C.fval(f, 'due') || undefined,
          ...(propertyId ? { propertyId, property: t0.sources?.length ? { sources: t0.sources } : undefined } : { property: { address: t0.address, lon: t0.lon, lat: t0.lat, zip: t0.zip, details: t0.details ?? {}, sources: t0.sources ?? [] } }) };
        try { const r = await apiPost<{ entry: ListEntryRecord; existed: boolean; property: PropertyRecord }>('/api/listentries', body); made.push(r); propertyId = r.property?.id ?? r.entry.propertyId; }
        catch (e) { throw new Error(`Not saved to ${listName(listId)}: ${(e as Error).message}${made.length ? ` (saved to ${made.map((m) => listName(m.entry.listId)).join(', ')} first)` : ''}`); }
      }
      await C.reload('lists', 'listentries', 'properties');
      // Only confirm what the server now returns.
      const ok = chosen.filter((id) => C.store.listentries.some((e) => e.listId === id && e.propertyId === propertyId && !e.removed));
      if (ok.length < chosen.length) throw new Error('The server accepted the save but the list does not show the property. Reload the page and check the list.');
      const created = made.filter((m) => !m.existed).map((m) => m.entry.id);
      C.rerender();
      actionToast(`Saved to ${ok.map(listName).join(', ')}`, [
        { label: 'Open List', run: () => C.openSide(`list:${ok[0]}`) },
        ...(created.length ? [{ label: 'Undo', run: () => void undoEntries(created) }] : []),
      ]);
    },
  });
  wireCreate(document.querySelector<HTMLFormElement>('#dialog-host form'), mine);
}
async function undoEntries(ids: string[], restore = false) {
  try { for (const id of ids) await apiPost(`/api/listentries/${encodeURIComponent(id)}/${restore ? 'restore' : 'remove'}`, {}); await C.reload('listentries'); C.rerender(); C.toast(restore ? 'Restored.' : 'Undone: removed from the list.'); }
  catch (e) { C.toast((e as Error).message, true); }
}
/** "Saved to …" chips and a Save to List button for a map card (RG deal or outside listing). */
export function saveChipsHtml(t: SaveTarget) {
  const p = propertyForTarget(t); const on = listsFor(p?.id);
  return `<div class="save-row">${on.map((l) => `<button type="button" class="chip" data-action="open-list" data-list="${esc(l.id)}">Saved to ${esc(l.name)}</button>`).join('')}
    <button type="button" class="btn ghost" data-action="save-record"${listsBlocked() ? ' disabled' : ''}>${ICON.save}<span>Save to List</span></button></div>`;
}

// ---------------------------------------------------------------- save a group (map selection)
export interface GroupItem extends SaveTarget { key: string }
export async function saveGroupToList(items: GroupItem[], mode: 'create' | 'existing' = 'existing', after?: () => void, opts: { assign?: boolean } = {}) {
  const blocked = listsBlocked(); if (blocked) { C.toast(blocked, true); return; }
  if (!items.length) return;
  const loadErr = await freshLists(); if (loadErr) { C.toast(loadErr, true); return; }
  const tpls = (await meta()).templates;
  const none = new Set<string>();
  C.formDialog({
    title: opts.assign ? `Assign and follow up (${items.length} propert${items.length === 1 ? 'y' : 'ies'})` : mode === 'create' ? `Create List from Selection (${items.length})` : `Save ${items.length} propert${items.length === 1 ? 'y' : 'ies'} to a list`, wide: true,
    body: `<p class="muted">Each property is saved once and reused if it is already on file. Properties already on the chosen list are not added twice.</p>
      ${mode === 'create' ? `<div hidden>${listChoicesHtml(none)}</div>${createListFieldset(tpls).replace('name="newName"', `name="newName" value="Map selection ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}"`)}` : `${listChoicesHtml(none)}<details><summary>Or create a new list</summary>${createListFieldset(tpls)}</details>`}
      <div class="fd-grid"><label>Assigned to <input name="assignee"></label><label>Next step <input name="nextStep" list="next-steps"></label><label>Due <input name="due" type="date"></label></div>
      <datalist id="next-steps">${nextSteps().map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`,
    submit: opts.assign ? 'Assign and save' : 'Save to List',
    onSubmit: async (f) => {
      if (C.fval(f, 'template') || C.fval(f, 'newName')) await createInDialog(f, none);
      const chosen = [...f.querySelectorAll<HTMLInputElement>('input[name=list]:checked')].map((x) => x.value);
      if (!chosen.length) throw new Error('Choose a list or create one.');
      if (opts.assign && !C.fval(f, 'assignee') && !C.fval(f, 'nextStep')) throw new Error('Enter who it is assigned to or a next step.');
      const summary: string[] = []; const added: string[] = []; let failedAll: { address: string; error: string }[] = [];
      for (const listId of chosen) {
        const r = await apiPost<{ added: { entryId: string }[]; existed: unknown[]; failed: { address: string; error: string }[] }>('/api/listentries/bulk', {
          listId, assignee: C.fval(f, 'assignee') || undefined, nextStep: C.fval(f, 'nextStep') || undefined, due: C.fval(f, 'due') || undefined,
          items: items.map((t) => (t.propertyId ? { propertyId: t.propertyId } : { property: { address: t.address, lon: t.lon, lat: t.lat, zip: t.zip, details: t.details ?? {}, sources: t.sources ?? [] } })),
        });
        added.push(...r.added.map((x) => x.entryId)); failedAll = failedAll.concat(r.failed);
        summary.push(`${listName(listId)}: ${r.added.length} added${r.existed.length ? `, ${r.existed.length} already there` : ''}${r.failed.length ? `, ${r.failed.length} failed` : ''}`);
      }
      await C.reload('lists', 'listentries', 'properties');
      if (failedAll.length && !added.length) throw new Error(`Nothing was saved. ${failedAll.slice(0, 3).map((x) => `${x.address}: ${x.error}`).join('; ')}`);
      after?.(); C.rerender();
      actionToast(`Saved to ${chosen.map(listName).join(', ')} · ${summary.join(' · ')}${failedAll.length ? ` · not saved: ${failedAll.slice(0, 2).map((x) => `${x.address} (${x.error})`).join(', ')}` : ''}`, [
        { label: 'Open List', run: () => C.openSide(`list:${chosen[0]}`) },
        ...(added.length ? [{ label: 'Undo', run: () => void undoEntries(added) }] : []),
      ], 14000);
    },
  });
  wireCreate(document.querySelector<HTMLFormElement>('#dialog-host form'), none);
}

// ---------------------------------------------------------------- Saved Lists panel
export function listsHtml() {
  const s = C.store;
  void meta().then((m) => { const box = document.querySelector(':is(#panel-body, #dock) [data-templates]'); if (box) box.innerHTML = templatesHtml(m.templates); });
  const row = (l: ListRecord) => `<li><button type="button" class="row" data-action="open-list" data-list="${esc(l.id)}"><span class="row-main"><span class="row-title">${esc(l.name)}</span><span class="row-sub">${l.kind === 'team' ? 'Team list · everyone on staff' : 'Personal · only you'}${l.template ? ' · from a template' : ''}</span></span><span class="row-price">${visibleEntries(l.id).length}</span></button></li>`;
  const personal = s.lists.filter((l) => l.kind === 'personal'); const team = s.lists.filter((l) => l.kind === 'team');
  const nav = readNav();
  return `<div class="panel-head"><button type="button" class="back" data-action="panel-close" aria-label="Close Saved Lists">←</button><div><h2>Saved Lists</h2><p class="muted">Properties you are working. Open one to pick up where you left off.</p></div></div>
    <div class="record-tools"><button type="button" class="btn" data-action="list-new"${listsBlocked() ? ' disabled' : ''}>New list</button></div>${listsBlocked() ? `<p class="notice err" role="alert">${esc(listsBlocked()!)}</p>` : ''}
    ${nav && C.store.lists.some((l) => l.id === nav.listId) ? `<p class="notice"><button type="button" class="linkish" data-action="list-nav-resume">Resume ${esc(listName(nav.listId))} at property ${nav.i + 1} of ${nav.ids.length}</button></p>` : ''}
    <h3>Personal</h3>${personal.length ? `<ul class="list">${personal.map(row).join('')}</ul>` : '<p class="muted small">No personal lists yet. Use Save to List on a property, or New list.</p>'}
    <h3>Team</h3>${team.length ? `<ul class="list">${team.map(row).join('')}</ul>` : '<p class="muted small">No team lists yet.</p>'}
    <h3>List templates</h3><div data-templates>${templatesHtml(metaCache?.templates ?? [])}</div>`;
}
function templatesHtml(t: ListTemplate[]) {
  if (!t.length) return '<p class="muted small">Loading templates…</p>';
  return `<ul class="list tpl-list">${t.map((x) => `<li class="tpl-row"><span class="row-main"><span class="row-title">${esc(x.name)}</span><span class="row-sub">${x.builtIn ? 'Built in' : x.kind === 'team' ? 'Saved team template' : 'Your saved template'} · ${x.columns.length} columns${x.defaults?.nextStep ? ` · next step “${esc(x.defaults.nextStep)}”` : ''}${x.hint ? ` · ${esc(x.hint)}` : ''}</span></span>
    <button type="button" class="btn ghost" data-action="list-from-template" data-template="${esc(x.id)}"${listsBlocked() ? ' disabled' : ''}>New list</button></li>`).join('')}</ul>`;
}
export function newListDialog(templateId?: string) {
  const blocked = listsBlocked(); if (blocked) { C.toast(blocked, true); return; }
  void meta().then((m) => C.formDialog({
    title: 'New list',
    body: `<label>Start from <select name="template"><option value="">Blank list</option>${m.templates.map((t) => `<option value="${esc(t.id)}"${t.id === templateId ? ' selected' : ''}>${esc(t.name)} (${t.kind})</option>`).join('')}</select></label>
      <label>Name <input name="name" placeholder="Leave blank to use the template name"></label>
      <label>Visible to <select name="kind"><option value="personal">Only me (personal)</option><option value="team">Everyone on staff (team)</option></select></label>
      <p class="muted small">A template sets the list's columns and its default next step and due date. The new list starts empty.</p>`,
    submit: 'Create list',
    onSubmit: async (f) => {
      if (!C.fval(f, 'template') && !C.fval(f, 'name')) throw new Error('Name the list or choose a template.');
      const l = await apiPost<ListRecord>('/api/lists', { template: C.fval(f, 'template') || undefined, name: C.fval(f, 'name') || undefined, kind: C.fval(f, 'template') && !C.fval(f, 'name') ? undefined : C.fval(f, 'kind') });
      await C.reload('lists');
      if (!C.store.lists.some((x) => x.id === l.id)) throw new Error('The list was not found after saving. Reload the page and try again.');
      C.openSide(`list:${l.id}`); C.toast(`Created ${l.name}.`);
    },
  }));
}

// ---------------------------------------------------------------- one list: table and map views
interface ListView { q: string; step: string; assignee: string; view: 'table' | 'map' }
const views = new Map<string, ListView>();
const viewOf = (id: string) => { let v = views.get(id); if (!v) { v = { q: '', step: '', assignee: '', view: 'table' }; views.set(id, v); } return v; };
const sel = new Set<string>();
const DEFAULT_COLS = ['address', 'record_type', 'property_type', 'beds', 'sqft', 'assigned_to', 'next_step', 'due', 'notes'];
const KIND_LABEL: Record<string, string> = { deal: 'RG deal', comp: 'Outside listing', search: 'Searched address', saved: 'Saved property' };
function recordType(p: PropertyRecord | null) {
  const kinds = [...new Set((p?.sources ?? []).map((x) => {
    if (x.kind === 'comp' && x.id) { const c = C.compById(x.id); if (c) return c.dealId ? 'RG closing' : `${COMP_SOURCE_LABEL[compSource(c)]} listing`; }
    return KIND_LABEL[x.kind] ?? x.kind;
  }))];
  return kinds.join(' + ') || 'Saved property';
}
function offersOf(p: PropertyRecord | null) { return p ? C.store.offers.filter((o) => o.propertyId === p.id || sameAddr(o.address, p.address)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)) : []; }
function cellValue(e: ListEntryRecord, col: string): string {
  const p = propById(e.propertyId); const d = (p?.details ?? {}) as Record<string, unknown>;
  const offers = offersOf(p); const made = offers.filter((o) => o.status !== 'draft'); const last = made[made.length - 1];
  const est = C.store.estimates.filter((x) => x.propertyId === p?.id && x.result).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).pop();
  const v = (x: unknown) => (x == null || x === '' ? '' : String(x));
  switch (col) {
    case 'address': return p?.address ?? 'Property not found';
    case 'zip': return v(p?.zip); case 'record_type': return recordType(p);
    case 'property_type': return v(d.propertyType); case 'beds': return v(d.beds); case 'baths': return v(d.baths); case 'sqft': return d.sqft != null ? Number(d.sqft).toLocaleString() : '';
    case 'year_built': return v(d.yearBuilt); case 'occupancy': return v(d.occupancy); case 'condition': return v(p?.condition?.overall);
    case 'rehab_level': { const t = p?.condition?.rehab && p.condition.rehab !== 'unknown' ? p.condition.rehab : p?.work?.tier; return t ? TIER_LABEL[t as 'light'] ?? t : ''; }
    case 'comps_selected': return String(p?.work?.picks.length ?? 0);
    case 'assessment': return p?.assessment ? (p.assessment.status === 'saved' ? 'Saved' : `Draft · step ${p.assessment.step}`) : '';
    case 'latest_estimate': return est?.result ? `${k(est.result.low ?? 0)}–${k(est.result.high ?? 0)}` : '';
    case 'offer_status': return last ? OFFER_STATUS_LABEL[last.status] ?? last.status : '';
    case 'offer_amount': return last?.amount != null ? money(last.amount) : '';
    case 'draft_offer': return offers.some((o) => o.status === 'draft') ? 'Yes' : '';
    case 'assigned_to': return v(e.assignee); case 'next_step': return v(e.nextStep); case 'due': return v(e.due); case 'notes': return v(e.notes);
    case 'other_lists': return listsFor(e.propertyId).filter((l) => l.id !== e.listId).map((l) => l.name).join(', ');
    case 'added_by': return e.addedBy; case 'added_at': return e.addedAt.slice(0, 10);
  }
  return '';
}
function filtered(listId: string) {
  const v = viewOf(listId); const q = v.q.trim().toLowerCase();
  return visibleEntries(listId)
    .filter((e) => (!q || `${propById(e.propertyId)?.address ?? ''} ${e.notes} ${e.assignee ?? ''} ${e.nextStep ?? ''}`.toLowerCase().includes(q)) && (!v.step || (v.step === '(none)' ? !e.nextStep : e.nextStep === v.step)) && (!v.assignee || (v.assignee === '(none)' ? !e.assignee : e.assignee === v.assignee)))
    .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || b.addedAt.localeCompare(a.addedAt));
}
const canEditList = (l: ListRecord) => l.kind === 'team' || l.owner === C.store.config?.user;
/** A saved list: in the bottom panel (dock: true, the panel supplies the title) or the side panel. */
export function listDetailHtml(id: string, opts: { dock?: boolean } = {}) {
  const l = C.store.lists.find((x) => x.id === id);
  if (!l) { C.mapFocus(null); return `<div class="panel-head"><button type="button" class="back" data-action="lists-open" aria-label="Back to Saved Lists">←</button><div><h2>List not found</h2><p class="muted">It may be someone else's personal list, or it was removed.</p></div></div>`; }
  void meta();
  const v = viewOf(id); const all = visibleEntries(id); const entries = filtered(id);
  for (const x of [...sel]) if (!all.some((e) => e.id === x)) sel.delete(x);
  const selIn = entries.filter((e) => sel.has(e.id));
  const others = C.store.lists.filter((x) => x.id !== id);
  const off = listsBlocked() ? ' disabled' : '';
  const cols = (l.columns?.length ? l.columns : DEFAULT_COLS).filter((c) => c !== 'address');
  const steps = [...new Set([...nextSteps(), ...all.map((e) => e.nextStep).filter((x): x is string => !!x)])];
  const people = [...new Set(all.map((e) => e.assignee).filter((x): x is string => !!x))].sort();
  const nav = readNav(); const resume = nav?.listId === id && nav.ids[nav.i] && all.some((e) => e.id === nav.ids[nav.i]) ? nav : null;
  const editCell = (e: ListEntryRecord, c: string) => {
    if (c === 'assigned_to') return `<input data-entry-field="assignee" value="${esc(e.assignee ?? '')}" aria-label="Assigned to"${off}>`;
    if (c === 'next_step') return `<input data-entry-field="nextStep" list="next-steps" value="${esc(e.nextStep ?? '')}" aria-label="Next step"${off}>`;
    if (c === 'due') return `<input type="date" data-entry-field="due" value="${esc(e.due ?? '')}" aria-label="Due"${off}>`;
    if (c === 'notes') return `<textarea rows="1" data-entry-field="notes" aria-label="List notes"${off}>${esc(e.notes ?? '')}</textarea>`;
    const t = cellValue(e, c); return t ? esc(t) : '<span class="miss">—</span>';
  };
  const row = (e: ListEntryRecord, i: number) => `<tr data-entry="${esc(e.id)}"${resume && resume.ids[resume.i] === e.id ? ' class="resume-row"' : ''}><td class="sel"><input type="checkbox" data-list-sel value="${esc(e.id)}"${sel.has(e.id) ? ' checked' : ''} aria-label="Select ${esc(propById(e.propertyId)?.address ?? '')}"></td>
    <th scope="row"><button type="button" class="linkish le-addr" data-action="list-resume" data-entry="${esc(e.id)}" data-i="${i}">${esc(propById(e.propertyId)?.address.split(',')[0] ?? 'Property not found')}</button></th>
    ${cols.map((c) => `<td class="c-${c}">${editCell(e, c)}</td>`).join('')}<td class="acts"><button type="button" class="x" data-action="entry-remove" data-entry="${esc(e.id)}" aria-label="Remove from list"${off}>×</button></td></tr>`;
  const table = entries.length ? `<div class="list-table-wrap"><table class="list-table"><thead><tr><th class="sel"><input type="checkbox" data-list-all aria-label="Select all shown"${entries.length && selIn.length === entries.length ? ' checked' : ''}></th><th scope="col">Address</th>${cols.map((c) => `<th scope="col">${esc(colLabel(c))}</th>`).join('')}<th></th></tr></thead><tbody>${entries.map(row).join('')}</tbody></table></div>`
    : all.length ? '<p class="empty">No properties match the filters. <button type="button" class="linkish" data-action="list-filter-clear">Clear filters</button></p>' : '<p class="empty">No properties in this list yet. Use Save to List on a property, or select properties on the map.</p>';
  const mapRows = `<ol class="list-map-rows">${entries.map((e, i) => `<li${sel.has(e.id) ? ' class="on"' : ''}><label class="chk"><input type="checkbox" data-list-sel value="${esc(e.id)}"${sel.has(e.id) ? ' checked' : ''}><span class="n">${i + 1}</span></label><button type="button" class="linkish" data-action="list-resume" data-entry="${esc(e.id)}" data-i="${i}">${esc(propById(e.propertyId)?.address.split(',')[0] ?? '')}</button> <span class="muted small">${esc(e.nextStep ?? '')}</span></li>`).join('')}</ol>`;
  // Show on Map draws the selected rows, else the filtered rows, numbered as in the list; the bar on the map names the
  // scope, counts what is pinned and lists rows without a location. Exit focus returns to the table.
  const scopeRows = selIn.length ? selIn : entries;
  const filteredOn = !!(v.q || v.step || v.assignee);
  const scope = selIn.length ? `${selIn.length} selected row${selIn.length === 1 ? '' : 's'}` : filteredOn ? `${entries.length} filtered row${entries.length === 1 ? '' : 's'} of ${all.length}` : `all ${all.length} row${all.length === 1 ? '' : 's'}`;
  queueMicrotask(() => {
    if (v.view !== 'map' || !document.querySelector(`:is(#panel-body, #dock) [data-list-view="${CSS.escape(id)}"]`)) return;
    const num = new Map(entries.map((e, i) => [e.id, String(i + 1)]));
    const pts = scopeRows.map((e) => ({ e, p: propById(e.propertyId) })).filter((x) => x.p && x.p.lon != null && x.p.lat != null).map(({ e, p }) => ({ lon: p!.lon, lat: p!.lat, label: num.get(e.id) ?? '', on: sel.has(e.id) }));
    const missing = scopeRows.filter((e) => { const p = propById(e.propertyId); return !p || p.lon == null || p.lat == null; }).map((e) => propById(e.propertyId)?.address.split(',')[0] ?? 'Property not found');
    C.mapFocus(pts, { label: l.name, scope, missing, onExit: () => { viewOf(id).view = 'table'; C.rerender(); } });
  });
  if (v.view !== 'map') C.mapFocus(null);
  const head = opts.dock ? '' : `<div class="panel-head"><button type="button" class="back" data-action="lists-open" aria-label="Back to Saved Lists">←</button><div><h2>${esc(l.name)}</h2><p class="muted">${l.kind === 'team' ? 'Team list · everyone on staff can see and edit it' : 'Personal list · only you can see it'} · ${all.length} propert${all.length === 1 ? 'y' : 'ies'}${l.defaults?.nextStep ? ` · new entries start at “${esc(l.defaults.nextStep)}”` : ''}</p></div></div>`;
  return `${head}
    <div class="record-tools" data-list-view="${esc(id)}"><div class="seg" role="radiogroup" aria-label="List view"><button type="button" role="radio" data-action="list-view" data-view="table" aria-checked="${v.view === 'table'}">Table</button><button type="button" role="radio" data-action="list-view" data-view="map" aria-checked="${v.view === 'map'}"${all.length ? '' : ' disabled'} title="Shows ${esc(scope)} on the map">Show on Map</button></div><span class="muted small scope-note">${v.view === 'map' ? `On the map: ${esc(scope)}` : `Show on Map uses ${esc(scope)}`}</span>
      <button type="button" class="btn ghost" data-action="list-export" data-list="${esc(id)}"${all.length ? '' : ' disabled'}>${ICON.csv}<span>Export CSV…</span></button>
      ${canEditList(l) ? `<button type="button" class="btn ghost" data-action="list-rename" data-list="${esc(id)}"${off}>Rename</button><button type="button" class="btn ghost" data-action="list-columns" data-list="${esc(id)}"${off}>Columns &amp; defaults…</button>` : ''}
      <button type="button" class="btn ghost" data-action="list-save-template" data-list="${esc(id)}"${off}>Save as template…</button></div>
    ${resume ? `<p class="notice"><button type="button" class="linkish" data-action="list-nav-resume">Resume where you left off: ${esc(propById(all.find((e) => e.id === resume.ids[resume.i])!.propertyId)?.address.split(',')[0] ?? '')} (${resume.i + 1} of ${resume.ids.length})</button></p>` : ''}
    <div class="list-filters" role="search"><input type="search" data-list-q value="${esc(v.q)}" placeholder="Filter address, notes, people" aria-label="Filter the list">
      <select data-list-step aria-label="Next step"><option value="">Any next step</option><option value="(none)"${v.step === '(none)' ? ' selected' : ''}>No next step</option>${steps.map((x) => `<option${v.step === x ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
      <select data-list-assignee aria-label="Assigned to"><option value="">Anyone</option><option value="(none)"${v.assignee === '(none)' ? ' selected' : ''}>Unassigned</option>${people.map((x) => `<option${v.assignee === x ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select>
      ${v.q || v.step || v.assignee ? `<button type="button" class="linkish" data-action="list-filter-clear">Clear</button>` : ''}<span class="muted small">${entries.length} of ${all.length} shown</span></div>
    <div class="bulk-bar${selIn.length ? '' : ' none'}" role="toolbar" aria-label="Selected properties"><span class="muted small" data-sel-count>${selIn.length} selected</span>
      <button type="button" class="btn ghost" data-action="list-assign"${selIn.length ? '' : ' disabled'}${off}>Assign / follow up…</button>
      <select data-bulk-target aria-label="Target list"${others.length ? '' : ' disabled'}>${others.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('') || '<option>No other lists</option>'}</select>
      <button type="button" class="btn ghost" data-action="bulk-move"${selIn.length && others.length ? '' : ' disabled'}${off}>Move</button><button type="button" class="btn ghost" data-action="bulk-copy"${selIn.length && others.length ? '' : ' disabled'}${off}>Copy</button>
      <button type="button" class="btn ghost" data-action="bulk-remove"${selIn.length ? '' : ' disabled'}${off}>Remove</button>
      <button type="button" class="btn ghost" data-action="list-comps"${selIn.length ? '' : ' disabled'} title="${C.subject() ? `Add to the comp set for ${esc(C.subject()!.label.split(',')[0])}` : 'Open a property first'}">Use as Comps</button>
      <button type="button" class="btn ghost" data-action="bulk-draft"${selIn.length ? '' : ' disabled'}${off}>Draft Offers…</button></div>
    <datalist id="next-steps">${nextSteps().map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    ${v.view === 'map' ? mapRows : table}`;
}
const currentList = () => document.querySelector<HTMLElement>(':is(#dock, #panel-body) [data-list-view]')?.dataset.listView ?? null;
/** Handles list actions; returns true when handled. */
export function listAction(el: HTMLElement): boolean {
  const a = el.dataset.action; const listId = el.dataset.list ?? currentList();
  switch (a) {
    case 'lists-open': C.mapFocus(null); C.openSide('lists'); return true;
    case 'open-list': C.openSide(`list:${el.dataset.list}`); return true;
    case 'list-new': newListDialog(); return true;
    case 'list-from-template': newListDialog(el.dataset.template); return true;
    case 'save-to-list': void openSaveToList(); return true;
    case 'list-resume': { const e = C.store.listentries.find((x) => x.id === el.dataset.entry); if (e) openFromList(e.listId, e.id); return true; }
    case 'list-nav-resume': { const n = readNav(); if (n) openFromList(n.listId, n.ids[n.i]); return true; }
    case 'list-nav-next': case 'list-nav-prev': stepNav(a === 'list-nav-next' ? 1 : -1); return true;
    case 'list-nav-back': { const n = readNav(); if (n) { C.openSide(`list:${n.listId}`); requestAnimationFrame(() => document.querySelector(`:is(#dock, #panel-body) [data-entry="${CSS.escape(n.ids[n.i] ?? '')}"]`)?.scrollIntoView({ block: 'center' })); } return true; }
    case 'entry-remove': void undoable([el.dataset.entry!]); return true;
    case 'list-view': { if (!listId) return true; viewOf(listId).view = el.dataset.view === 'map' ? 'map' : 'table'; C.rerender(); if (el.dataset.view === 'map') fitList(listId); return true; }
    case 'list-filter-clear': { if (listId) Object.assign(viewOf(listId), { q: '', step: '', assignee: '' }); C.rerender(); return true; }
    case 'list-export': void exportDialog(listId!); return true;
    case 'list-rename': { const l = C.store.lists.find((x) => x.id === listId); if (!l) return true; C.formDialog({ title: 'Rename list', body: `<label>Name<input name="name" required value="${esc(l.name)}"></label>`, submit: 'Save', onSubmit: async (f) => { if (!C.fval(f, 'name')) throw new Error('Name the list.'); await apiPost(`/api/lists/${encodeURIComponent(l.id)}`, { name: C.fval(f, 'name') }); await C.reload('lists'); C.rerender(); C.toast(`Renamed to ${C.fval(f, 'name')}.`); } }); return true; }
    case 'list-columns': void columnsDialog(listId!); return true;
    case 'list-save-template': void saveTemplateDialog(listId!); return true;
    case 'list-assign': assignDialog(); return true;
    case 'list-comps': useAsCompsDialog(selectedItems()); return true;
    case 'bulk-move': case 'bulk-copy': void bulkMove(a === 'bulk-copy'); return true;
    case 'bulk-remove': void undoable(selectedIds()); return true;
    case 'bulk-draft': draftOffersDialog(selectedItems()); return true;
  }
  return false;
}
const selectedIds = () => { const id = currentList(); return id ? filtered(id).filter((e) => sel.has(e.id)).map((e) => e.id) : []; };
function selectedItems(): GroupItem[] {
  return selectedIds().map((eid) => C.store.listentries.find((e) => e.id === eid)).map((e) => (e ? propById(e.propertyId) : null)).filter((p): p is PropertyRecord => !!p)
    .map((p) => ({ key: `prop:${p.id}`, label: p.address, address: p.address, lon: p.lon, lat: p.lat, zip: p.zip, details: p.details, sources: p.sources, propertyId: p.id, recordType: recordType(p) }));
}
function fitList(listId: string) {
  const ents = filtered(listId); const chosen = ents.filter((e) => sel.has(e.id));
  const pts = (chosen.length ? chosen : ents).map((e) => propById(e.propertyId)).filter((p): p is PropertyRecord => !!p).map((p) => [p.lon, p.lat] as [number, number]);
  if (pts.length) C.fitPoints(pts);
}
async function undoable(ids: string[]) {
  if (!ids.length) return;
  try {
    for (const id of ids) await apiPost(`/api/listentries/${encodeURIComponent(id)}/remove`, {});
    for (const id of ids) sel.delete(id);
    await C.reload('listentries'); C.rerender();
    actionToast(`Removed ${ids.length} from the list. The propert${ids.length === 1 ? 'y and its work are' : 'ies and their work are'} kept.`, [{ label: 'Undo', run: () => void undoEntries(ids, true) }]);
  } catch (e) { C.toast((e as Error).message, true); }
}
async function bulkMove(copy: boolean) {
  const target = (document.querySelector(':is(#dock, #panel-body) [data-bulk-target]') as HTMLSelectElement | null)?.value; const ids = selectedIds(); if (!target || !ids.length) return;
  let merged = 0;
  try {
    for (const id of ids) { const r = await apiPost<{ merged?: boolean; existed?: boolean }>(`/api/listentries/${encodeURIComponent(id)}/move`, { listId: target, copy }); if (r.merged || r.existed) merged++; }
    sel.clear(); await C.reload('listentries'); C.rerender();
    actionToast(`${copy ? 'Copied' : 'Moved'} ${ids.length} to ${listName(target)}${merged ? ` (${merged} already there; kept once)` : ''}.`, [{ label: 'Open List', run: () => C.openSide(`list:${target}`) }]);
  } catch (e) { C.toast((e as Error).message, true); }
}
function assignDialog() {
  const ids = selectedIds(); if (!ids.length) return;
  const people = [...new Set([C.store.config?.user, ...C.store.listentries.map((e) => e.assignee)].filter((x): x is string => !!x))];
  C.formDialog({
    title: `Assign and follow up · ${ids.length} propert${ids.length === 1 ? 'y' : 'ies'}`,
    body: `<p class="muted small">Saved on each list entry. Leave a field blank to keep what each entry has.</p>
      <div class="fd-grid"><label>Assign to <input name="assignee" list="people" placeholder="name or email"></label>
      <label>Next step <select name="nextStep"><option value="">Keep as is</option>${nextSteps().map((x) => `<option>${esc(x)}</option>`).join('')}<option value="__other">Other…</option></select></label>
      <label>Other next step <input name="nextOther" placeholder="Type a next step"></label>
      <label>Due date (optional) <input name="due" type="date"></label></div>
      <label class="chk"><input type="checkbox" name="clearAssignee"> Unassign</label> <label class="chk"><input type="checkbox" name="clearDue"> Clear the due date</label>
      <datalist id="people">${people.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`,
    submit: 'Save',
    onSubmit: async (f) => {
      const chk = (n: string) => (f.elements.namedItem(n) as HTMLInputElement).checked;
      const step = C.fval(f, 'nextStep') === '__other' ? C.fval(f, 'nextOther') : C.fval(f, 'nextStep') || C.fval(f, 'nextOther');
      const body: Record<string, unknown> = { ids };
      if (chk('clearAssignee')) body.assignee = ''; else if (C.fval(f, 'assignee')) body.assignee = C.fval(f, 'assignee');
      if (step) body.nextStep = step;
      if (chk('clearDue')) body.due = ''; else if (C.fval(f, 'due')) body.due = C.fval(f, 'due');
      if (Object.keys(body).length === 1) throw new Error('Choose someone to assign, a next step or a due date.');
      await apiPost('/api/listentries/bulk-update', body);
      await C.reload('listentries'); C.rerender();
      C.toast(`Updated ${ids.length} list entr${ids.length === 1 ? 'y' : 'ies'}.`);
    },
  });
}
async function exportDialog(listId: string) {
  const l = C.store.lists.find((x) => x.id === listId); if (!l) return;
  const m = await meta(true); const ids = selectedIds(); const shown = filtered(listId);
  const chosen = new Set(l.columns?.length ? l.columns : ['address', ...DEFAULT_COLS]);
  C.formDialog({
    title: `Export CSV · ${l.name}`, wide: true,
    body: `<fieldset><legend>Rows</legend>
        <label class="chk"><input type="radio" name="rows" value="selected"${ids.length ? ' checked' : ' disabled'}> Selected rows (${ids.length})</label>
        <label class="chk"><input type="radio" name="rows" value="filtered"${ids.length ? '' : ' checked'}> All rows ${shown.length < visibleEntries(listId).length ? 'matching the filters' : 'in the list'} (${shown.length})</label></fieldset>
      <fieldset class="col-picks"><legend>Columns</legend>${m.columns.map(([cid, label]) => `<label class="chk"><input type="checkbox" name="col" value="${esc(cid)}"${chosen.has(cid) ? ' checked' : ''}> ${esc(label)}</label>`).join('')}</fieldset>
      <p class="muted small">Never exported: ${esc(m.notExportable.join(', ').toLowerCase())}. The server checks the list and the columns again before building the file.</p>`,
    submit: 'Download CSV',
    onSubmit: async (f) => {
      const cols = [...f.querySelectorAll<HTMLInputElement>('input[name=col]:checked')].map((x) => x.value);
      if (!cols.length) throw new Error('Choose at least one column.');
      const rows = (f.querySelector<HTMLInputElement>('input[name=rows]:checked')?.value ?? 'filtered') === 'selected' ? ids : shown.map((e) => e.id);
      const r = await apiPost<{ csv: string; rows: number; filename: string; omitted: string[] }>(`/api/lists/${encodeURIComponent(listId)}/export`, { columns: cols, entryIds: rows });
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([`\uFEFF${r.csv}`], { type: 'text/csv;charset=utf-8' })); a.download = r.filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      C.toast(`Exported ${r.rows} row${r.rows === 1 ? '' : 's'} with ${cols.length} column${cols.length === 1 ? '' : 's'}${r.omitted.length ? ` (${r.omitted.length} not allowed and left out)` : ''}.`);
    },
  });
}
async function columnsDialog(listId: string) {
  const l = C.store.lists.find((x) => x.id === listId); if (!l) return;
  const m = await meta(); const cur = new Set(l.columns?.length ? l.columns : ['address', ...DEFAULT_COLS]); const d = l.defaults ?? { nextStep: null, assignee: null, dueDays: null };
  C.formDialog({
    title: `Columns and defaults · ${l.name}`, wide: true,
    body: `<fieldset class="col-picks"><legend>Columns shown in the table</legend>${m.columns.map(([cid, label]) => `<label class="chk"><input type="checkbox" name="col" value="${esc(cid)}"${cur.has(cid) ? ' checked' : ''}${cid === 'address' ? ' checked disabled' : ''}> ${esc(label)}</label>`).join('')}</fieldset>
      <fieldset><legend>Defaults for new entries</legend><div class="fd-grid"><label>Next step <input name="nextStep" list="next-steps" value="${esc(d.nextStep ?? '')}"></label><label>Assign to <input name="assignee" value="${esc(d.assignee ?? '')}"></label><label>Due in (days) <input name="dueDays" type="number" min="1" max="365" value="${d.dueDays ?? ''}"></label></div></fieldset>
      <datalist id="next-steps">${nextSteps().map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`,
    submit: 'Save',
    onSubmit: async (f) => {
      const cols = ['address', ...[...f.querySelectorAll<HTMLInputElement>('input[name=col]:checked:not(:disabled)')].map((x) => x.value)];
      await apiPost(`/api/lists/${encodeURIComponent(l.id)}`, { columns: cols, defaults: { nextStep: C.fval(f, 'nextStep') || null, assignee: C.fval(f, 'assignee') || null, dueDays: C.fval(f, 'dueDays') ? Number(C.fval(f, 'dueDays')) : null } });
      await C.reload('lists'); C.rerender(); C.toast('List columns and defaults saved.');
    },
  });
}
async function saveTemplateDialog(listId: string) {
  const l = C.store.lists.find((x) => x.id === listId); if (!l) return;
  C.formDialog({
    title: 'Save as template',
    body: `<p class="muted small">Saves this list's columns (${(l.columns ?? DEFAULT_COLS).length}) and defaults${l.defaults?.nextStep ? ` (next step “${esc(l.defaults.nextStep)}”)` : ''}, not its properties.</p>
      <label>Template name <input name="name" required value="${esc(l.name)}"></label><label>Description <input name="hint" placeholder="What the list is for"></label>
      <label>Available to <select name="kind"><option value="personal">Only me</option><option value="team"${l.kind === 'team' ? ' selected' : ''}>Everyone on staff</option></select></label>`,
    submit: 'Save template',
    onSubmit: async (f) => {
      if (!C.fval(f, 'name')) throw new Error('Name the template.');
      await apiPost('/api/listtemplates', { name: C.fval(f, 'name'), hint: C.fval(f, 'hint') || undefined, kind: C.fval(f, 'kind'), fromList: l.id });
      await meta(true); C.toast(`Template “${C.fval(f, 'name')}” saved. Use it from Saved Lists › List templates.`);
    },
  });
}
let entryTimer = 0;
/** Inline edits in a list (checkboxes, filters and entry fields). Returns true when handled. */
export function listChange(t: HTMLInputElement): boolean {
  const lid = currentList();
  if (t.matches('[data-list-sel]')) { if (t.checked) sel.add(t.value); else sel.delete(t.value); C.rerender(); return true; }
  if (t.matches('[data-list-all]')) { for (const e of lid ? filtered(lid) : []) { if (t.checked) sel.add(e.id); else sel.delete(e.id); } C.rerender(); return true; }
  // Applied while typing; the change event on blur repeats the same value and is skipped, so the click that caused
  // the blur is never swallowed by a re-render.
  if (t.matches('[data-list-q]') && lid) { if (viewOf(lid).q === t.value) return true; const caret = t.selectionStart ?? t.value.length; viewOf(lid).q = t.value; C.rerender(); const i = document.querySelector<HTMLInputElement>(':is(#dock, #panel-body) [data-list-q]'); if (i && document.activeElement !== i) { i.focus({ preventScroll: true }); i.setSelectionRange(caret, caret); } return true; }
  if (t.matches('[data-list-step]') && lid) { viewOf(lid).step = t.value; C.rerender(); return true; }
  if (t.matches('[data-list-assignee]') && lid) { viewOf(lid).assignee = t.value; C.rerender(); return true; }
  if (t.matches('[data-bulk-target]')) return true;
  const f = t.dataset.entryField; if (!f) return false;
  const id = t.closest<HTMLElement>('[data-entry]')?.dataset.entry; if (!id) return true;
  clearTimeout(entryTimer);
  entryTimer = window.setTimeout(async () => {
    try { const rec = await apiPost<ListEntryRecord>(`/api/listentries/${encodeURIComponent(id)}`, { [f]: t.value }); const i = C.store.listentries.findIndex((x) => x.id === id); if (i >= 0) C.store.listentries[i] = rec; t.classList.add('saved'); setTimeout(() => t.classList.remove('saved'), 1200); }
    catch (e) { C.toast(`Not saved: ${(e as Error).message}`, true); }
  }, 150);
  return true;
}

// ---------------------------------------------------------------- Next / Previous property in a list
interface Nav { listId: string; ids: string[]; i: number }
const NAV_KEY = 'rgmaps.listnav';
export function readNav(): Nav | null { try { const n = JSON.parse(sessionStorage.getItem(NAV_KEY) ?? 'null') as Nav | null; return n && Array.isArray(n.ids) ? n : null; } catch { return null; } }
const writeNav = (n: Nav | null) => { try { if (n) sessionStorage.setItem(NAV_KEY, JSON.stringify(n)); else sessionStorage.removeItem(NAV_KEY); } catch { /* ignore */ } };
function openFromList(listId: string, entryId: string) {
  const order = filtered(listId).map((e) => e.id); const ids = order.includes(entryId) ? order : visibleEntries(listId).map((e) => e.id);
  const i = Math.max(0, ids.indexOf(entryId)); writeNav({ listId, ids, i });
  const e = C.store.listentries.find((x) => x.id === entryId); const p = e ? propById(e.propertyId) : null;
  if (p) { C.mapFocus(null); C.openProperty(p); } else C.toast('That property record was not found.', true);
}
function stepNav(d: number) {
  const n = readNav(); if (!n) return;
  // Skip entries removed since the list was opened.
  let i = n.i + d;
  while (i >= 0 && i < n.ids.length && !C.store.listentries.some((e) => e.id === n.ids[i] && !e.removed)) i += d;
  if (i < 0 || i >= n.ids.length) { C.toast(d > 0 ? 'That was the last property in the list.' : 'This is the first property in the list.'); return; }
  openFromList(n.listId, n.ids[i]); writeNav({ ...n, i });
}
/** Property n of N in the list, with Previous, Next and Back to list (only when this property came from that list). */
export function listNavHtml(propertyId: string | null | undefined) {
  const n = readNav(); if (!n || !propertyId) return '';
  const e = C.store.listentries.find((x) => x.id === n.ids[n.i]); if (!e || e.propertyId !== propertyId) return '';
  return `<nav class="list-nav" aria-label="Work through ${esc(listName(n.listId))}"><button type="button" class="btn ghost" data-action="list-nav-prev"${n.i ? '' : ' disabled'} aria-label="Previous property">‹ Previous</button>
    <button type="button" class="linkish" data-action="list-nav-back">${esc(listName(n.listId))} · ${n.i + 1} of ${n.ids.length}</button>
    <button type="button" class="btn ghost" data-action="list-nav-next"${n.i < n.ids.length - 1 ? '' : ' disabled'} aria-label="Next property">Next ›</button></nav>
    ${e.nextStep || e.assignee || e.due || e.notes ? `<p class="muted small list-entry-note">On this list: ${[e.nextStep && `next step ${esc(e.nextStep)}`, e.assignee && `assigned to ${esc(e.assignee)}`, e.due && `due ${esc(e.due)}`, e.notes && `“${esc(e.notes.slice(0, 120))}”`].filter(Boolean).join(' · ')}</p>` : ''}`;
}

// ---------------------------------------------------------------- Use as Comps
/** The comp records for a saved property or map item: linked source records first, else records at the same address. */
function compsForItem(t: GroupItem): Comp[] {
  const out = new Map<string, Comp>();
  for (const s of t.sources ?? []) {
    if (s.kind === 'comp' && s.id) { const c = C.compById(s.id); if (c) out.set(c.id, c); }
    if (s.kind === 'deal' && s.id) for (const c of C.data().comps.filter((x) => x.dealId === s.id)) out.set(c.id, c);
  }
  if (!out.size) for (const c of C.data().comps) if (sameAddr(c.address, t.address) && (c.lon == null || (Math.abs(c.lon - t.lon) < 0.003 && Math.abs((c.lat ?? 0) - t.lat) < 0.003))) out.set(c.id, c);
  return [...out.values()];
}
export function useAsCompsDialog(items: GroupItem[]) {
  const s = C.subject();
  if (!s) { C.toast('Open a property first (search for it or open it from a list), then use these as its comps.', true); return; }
  if (!items.length) return;
  const rows = items.map((t) => {
    const comps = compsForItem(t); const why: string[] = [];
    if (sameAddr(t.address, s.label)) why.push('This is the property being worked, so it cannot be its own comp.');
    if (!comps.length) { const deal = C.data().deals.find((d) => sameAddr(d.address, t.address)); why.push(deal ? `RG deal ${deal.status === 'closed' ? 'without a comp record' : 'not closed yet'}, so it has no sale to compare.` : 'No sale or listing record at this address, so there is nothing to compare.'); }
    const c = comps.find((x) => x.lon != null) ?? comps[0];
    if (c && c.lon == null) why.push('The record has no map location yet.');
    const already = c && [c.id, ...C.groupIds(c.id)].some((id) => C.isPicked(id));
    if (already) why.push('Already in the comp set (no duplicate added).');
    return { t, c, why };
  });
  const ok = rows.filter((r) => !r.why.length);
  C.formDialog({
    title: `Use as Comps for ${s.label.split(',')[0]}`, wide: true,
    body: `<p class="muted small">Review the properties, then add the chosen ones to this property's comp set. Comps already in the set are never added twice.</p>
      ${ok.length ? `<fieldset><legend>Eligible (${ok.length})</legend>${ok.map((r) => `<label class="chk comp-choice"><input type="checkbox" name="comp" value="${esc(r.c!.id)}" checked> <strong>${esc(r.t.address.split(',')[0])}</strong> <span class="muted small">${esc(r.c!.dealId ? 'RG closing' : `${COMP_SOURCE_LABEL[compSource(r.c!)]} · ${r.c!.closingVerified ? 'confirmed sale' : r.c!.soldBySource ? 'sold listing, price not confirmed' : 'asking price'}`)}</span></label>`).join('')}</fieldset>` : '<p class="notice">None of the selected properties can be added.</p>'}
      ${rows.length > ok.length ? `<fieldset><legend>Not eligible (${rows.length - ok.length})</legend><ul class="inelig">${rows.filter((r) => r.why.length).map((r) => `<li><strong>${esc(r.t.address.split(',')[0])}</strong>: ${esc(r.why.join(' '))}</li>`).join('')}</ul></fieldset>` : ''}`,
    submit: ok.length ? 'Add to comp set' : 'Close',
    onSubmit: async (f) => {
      const ids = [...f.querySelectorAll<HTMLInputElement>('input[name=comp]:checked')].map((x) => x.value);
      if (!ok.length) return;
      if (!ids.length) throw new Error('Choose at least one property, or Cancel.');
      let added = 0; for (const id of ids) if (!C.isPicked(id)) { C.addComp(id); added++; }
      C.rerender(); C.toast(`Added ${added} comp${added === 1 ? '' : 's'} to ${s.label.split(',')[0]}.${ids.length > added ? ` ${ids.length - added} were already there.` : ''}`);
    },
  });
}

// ---------------------------------------------------------------- Draft Offers (one per eligible property)
const draftId = (propertyId: string) => `DRAFT-${propertyId}`.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 120);
function draftCheck(t: GroupItem) {
  const p = propertyForTarget(t); const offers = offersOf(p ?? ({ id: '', address: t.address } as PropertyRecord));
  const why: string[] = []; const missing: string[] = [];
  const draft = offers.find((o) => o.status === 'draft');
  if (draft) why.push('A draft offer already exists. Review it instead of making another.');
  const out = offers.find((o) => ['sent', 'countered', 'accepted'].includes(o.status)); if (out) why.push(`An offer is already ${OFFER_STATUS_LABEL[out.status]?.toLowerCase() ?? out.status}${out.amount != null ? ` (${k(out.amount)})` : ''}.`);
  const deal = C.data().deals.find((d) => sameAddr(d.address, t.address) && (d.status === 'closed' || d.status === 'under_contract'));
  if (deal) why.push(deal.status === 'closed' ? 'RG already closed on this property.' : 'RG already has this property under contract.');
  if (!(Number.isFinite(t.lon) && Number.isFinite(t.lat))) why.push('No map location, so no zone or comps can be attached.');
  const d = (p?.details ?? t.details ?? {}) as Record<string, unknown>;
  const tier = p?.condition?.rehab && p.condition.rehab !== 'unknown' ? p.condition.rehab : p?.work?.tier;
  if (!tier) missing.push('rehab level'); if (d.beds == null || d.beds === '') missing.push('beds'); if (d.sqft == null || d.sqft === '') missing.push('square footage'); if (!p?.work?.picks.length) missing.push('comps');
  return { t, p, why, missing, draft };
}
export function draftOffersDialog(items: GroupItem[]) {
  if (C.store.offline) { C.toast(C.store.offline, true); return; }
  if (!items.length) return;
  const rows = items.map(draftCheck); const ok = rows.filter((r) => !r.why.length);
  C.formDialog({
    title: `Draft Offers · ${items.length} propert${items.length === 1 ? 'y' : 'ies'}`, wide: true,
    body: `<p class="muted small">One draft per eligible property, with no amount set. Drafts are not sent: review each one, set the amount, and log it when it is actually sent.</p>
      ${ok.length ? `<fieldset><legend>Eligible (${ok.length})</legend><ul class="elig">${ok.map((r) => `<li><strong>${esc(r.t.address.split(',')[0])}</strong>${r.missing.length ? ` <span class="muted small">· missing ${esc(r.missing.join(', '))}: fill these in when you review the draft</span>` : ' <span class="muted small">· facts, rehab level and comps on file</span>'}</li>`).join('')}</ul></fieldset>` : '<p class="notice">No drafts can be created for these properties.</p>'}
      ${rows.length > ok.length ? `<fieldset><legend>Not eligible (${rows.length - ok.length})</legend><ul class="inelig">${rows.filter((r) => r.why.length).map((r) => `<li><strong>${esc(r.t.address.split(',')[0])}</strong>: ${esc(r.why.join(' '))}${r.draft && r.p ? ` <button type="button" class="linkish" data-review-prop="${esc(r.p.id)}">Review draft</button>` : ''}</li>`).join('')}</ul></fieldset>` : ''}`,
    submit: ok.length ? `Create ${ok.length} draft${ok.length === 1 ? '' : 's'}` : 'Close',
    onSubmit: async () => {
      if (!ok.length) return;
      const made: PropertyRecord[] = []; const failed: string[] = [];
      for (const r of ok) {
        try {
          // The shared property is found or created once; the draft id is derived from it, so a retry never makes a second draft.
          const prop = r.p ?? await apiPost<PropertyRecord>('/api/properties', { address: r.t.address, zip: r.t.zip, lon: r.t.lon, lat: r.t.lat, details: r.t.details ?? {}, sources: r.t.sources ?? [], where: 'list/draft-offers' });
          const d = (prop.details ?? {}) as Record<string, unknown>;
          await apiPost<OfferRecord>('/api/offers', { offerId: draftId(prop.id), address: prop.address.split(',')[0], zip: prop.zip, lon: prop.lon, lat: prop.lat, propertyId: prop.id, status: 'draft', propertyType: d.propertyType, beds: d.beds, baths: d.baths, sqft: d.sqft, tier: prop.condition?.rehab !== 'unknown' ? prop.condition?.rehab ?? prop.work?.tier ?? undefined : prop.work?.tier ?? undefined, note: 'Draft from a group action; amount not set' });
          made.push(prop);
        } catch (e) { failed.push(`${r.t.address.split(',')[0]}: ${(e as Error).message}`); }
      }
      await C.reload('offers', 'properties');
      if (!made.length) throw new Error(`No drafts were created. ${failed.join('; ')}`);
      C.rerender();
      reviewDrafts(made, failed);
    },
  });
  document.querySelector('#dialog-host form')?.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-review-prop]'); if (b) { const p = propById(b.dataset.reviewProp!); if (p) C.openDraftFor(p); } });
}
function reviewDrafts(made: PropertyRecord[], failed: string[]) {
  // After the Draft Offers dialog has closed.
  setTimeout(() => {
    C.formDialog({
      title: `${made.length} draft offer${made.length === 1 ? '' : 's'} created`, wide: true,
      body: `<p class="muted small">Review each draft on its own before anything is sent.</p><ul class="elig">${made.map((p) => `<li><strong>${esc(p.address.split(',')[0])}</strong> <button type="button" class="btn ghost" data-review-prop="${esc(p.id)}">Review draft</button></li>`).join('')}</ul>
        ${failed.length ? `<p class="notice err">Not created: ${esc(failed.join('; '))}. Retrying never duplicates the drafts already made.</p>` : ''}`,
      submit: 'Done', onSubmit: async () => {},
    });
    document.querySelector('#dialog-host form')?.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-review-prop]'); if (b) { const p = propById(b.dataset.reviewProp!); if (p) { document.querySelector('#dialog-host')!.innerHTML = ''; C.openDraftFor(p); } } });
  }, 0);
}
