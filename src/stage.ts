// Staff work features layered on the map: Saved Lists, Save to List, Draft Offer, Quick Compare and the
// offers log in a resizable bottom dock, a drag-resizable side panel, the mobile menu, Confirm closing,
// deal and property photos, source conflicts, and address type-ahead in forms.
import { esc, k, money, shortDate, miles, TIER_LABEL, COMP_SOURCE_LABEL, compSource, type Comp, type Dataset, type Deal } from './data';
import { apiGet, apiPost, uploadPhoto, type StoreState, type ListRecord, type ListEntryRecord, type PropertyRecord, type OfferRecord, type Roles, type DealRecord, type PhotoRecord } from './api';
import { downloadCsv, OFFER_STATUS_LABEL } from './history';
import type { Subject } from './compset';
import { priceBasis, propertyFormBody, PROPERTY_FORM_KEYS, NUMERIC_KEYS } from './workspace';
import { compDate } from './requirements';
import { initLists, sameAddr, listDetailHtml, listChange, type ListsCtx } from './lists';
import { ICON } from './icons';
import { addressSuggest } from './subject';

export const LEAD_UNKNOWN = 'Unknown — needs review';
interface FormOpts { title: string; body: string; submit: string; onSubmit: (f: HTMLFormElement, submitter: string) => Promise<void>; extraSubmit?: { id: string; label: string }; wide?: boolean }
export interface StageCtx extends ListsCtx {
  picks: () => readonly { id: string; note: string }[];
  togglePick: (id: string) => void;
  roles: () => Roles | null;
  /** Panel actions the dock delegates back to the app (offer-open, comp, ...). */
  action: (el: HTMLElement) => void;
  onLayout: () => void;
  live: () => boolean; offersLayerOn: () => boolean; toggleOffersLayer: () => void;
  /** The one Offers Log (rows, counts, filters, export, Show on Map), rendered by the app. */
  offersLog: () => string; offerInput: (t: HTMLInputElement, final: boolean) => boolean; offersMade: () => number;
  /** Saved lists drawn on the map (Layers → Saved Lists). */
  listOnMap: (id: string) => boolean; toggleListOnMap: (id: string) => void;
}
let C: StageCtx;
export function initStage(ctx: StageCtx) { C = ctx; initLists(ctx); initDock(); initResize(); initMobile(); }

// Saved Lists live in ./lists (Save to List, list views, bulk actions, templates, Next/Previous).
export { actionToast, listsFor, milestones, listsBlocked, openSaveToList, listsHtml, newListDialog, listDetailHtml, listAction, listChange, saveChipsHtml, saveGroupToList, useAsCompsDialog, draftOffersDialog, listNavHtml, propertyForTarget, readNav, type SaveTarget, type GroupItem } from './lists';

// ---------------------------------------------------------------- Draft Offer
export function openDraftOffer() {
  if (C.store.offline) { C.toast(C.store.offline, true); return; }
  const s = C.subject(); if (!s) return;
  const prior = C.store.offers.filter((o) => (s.propertyId && o.propertyId === s.propertyId) || sameAddr(o.address, s.label)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const draft = prior.find((o) => o.status === 'draft');
  const picks = C.picks().map((p) => C.compById(p.id)).filter((c): c is Comp => !!c);
  C.formDialog({
    title: draft ? 'Update draft offer' : 'Draft Offer', wide: true,
    body: `<p class="muted"><strong>${esc(s.label)}</strong> · ${s.tier ? `${TIER_LABEL[s.tier]} rehab` : 'rehab level not set'}. A draft is saved for this property only; it is not sent and it does not count as an offer made until you log it as sent.</p>
      ${prior.length ? `<p class="small">Offer history: ${prior.map((o) => `${esc(OFFER_STATUS_LABEL[o.status] ?? o.status)} ${o.amount != null ? k(o.amount) : '(no amount)'} · ${esc(o.createdAt.slice(0, 10))}`).join('; ')}</p>` : ''}
      <div class="fd-row"><label>Offer amount <input name="amount" type="number" min="0" step="500" value="${draft?.amount ?? ''}" placeholder="Leave blank if not decided"></label></div>
      <label>Terms and notes <textarea name="note" rows="2" placeholder="e.g. cash, close in 21 days, seller leaves contents"></textarea></label>
      <h3>Property details</h3>${propertyFormBody(s)}
      ${picks.length ? `<p class="muted small">Comps in the report (${picks.length}): ${picks.map((c) => esc(c.address)).join(', ')}. They are saved with the property.</p>` : ''}`,
    submit: draft ? 'Save draft' : 'Save draft offer',
    onSubmit: async (f) => {
      const details: Record<string, string | number | null> = {};
      for (const key of PROPERTY_FORM_KEYS) { const v = C.fval(f, key); details[key] = v === '' ? null : NUMERIC_KEYS.has(key) ? Number(v) : v; }
      const prop = await C.ensureProperty({ details, note: 'Updated while drafting an offer', where: 'workspace/draft-offer' });
      if (!prop) throw new Error('The property could not be saved.');
      const amount = C.fval(f, 'amount') === '' ? undefined : Number(C.fval(f, 'amount'));
      if (amount != null && !(amount > 0)) throw new Error('Enter a positive amount, or leave it blank.');
      const base = { address: s.label.split(',')[0], city: s.city, zip: s.zip, lon: s.lon, lat: s.lat, zone: s.zoneName, tier: s.tier, propertyId: prop.id, ...details };
      await apiPost<OfferRecord>(`/api/offers${draft ? `/${encodeURIComponent(draft.id)}` : ''}`, { ...base, amount, status: 'draft', note: C.fval(f, 'note') || undefined });
      await C.reload('offers', 'properties');
      C.rerender();
      C.toast('Draft offer saved for this property. Use Log Offer when it is actually sent.');
    },
  });
}

// ---------------------------------------------------------------- Quick Compare + offers log dock
const CMP_KEY = 'rgmaps.compare';
let compare: string[] = (() => { try { return JSON.parse(sessionStorage.getItem(CMP_KEY) ?? '[]'); } catch { return []; } })();
const saveCmp = () => { try { sessionStorage.setItem(CMP_KEY, JSON.stringify(compare)); } catch { /* ignore */ } };
export const isCompared = (id: string) => compare.includes(id);
/** Quick Compare rows: comps being compared, then comps already in the report (both kept as they are). */
const compareIds = () => [...new Set([...compare, ...C.picks().map((p) => p.id)])];
export function toggleCompare(id: string) {
  if (compare.includes(id)) compare = compare.filter((x) => x !== id);
  else { if (compare.length >= 6) { C.toast('Quick Compare holds up to 6 comps. Remove one first.', true); return; } compare = [...compare, id]; }
  saveCmp(); openDock('compare'); C.rerender();
}
type DockTab = 'compare' | 'offers' | 'list';
let dock: HTMLElement; let dockTab: DockTab = 'compare'; let dockList: string | null = null;
const DOCK_H = 'rgmaps.dockH';
function initDock() {
  dock = document.getElementById('dock') ?? Object.assign(document.createElement('section'), { id: 'dock' });
  dock.className = 'dock'; dock.setAttribute('role', 'region'); dock.hidden = true;
  if (!dock.isConnected) document.querySelector('main')!.append(dock);
  try { const h = Number(localStorage.getItem(DOCK_H)); if (h > 120) document.documentElement.style.setProperty('--dock-h', `${h}px`); } catch { /* ignore */ }
  dock.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-dock],[data-action]'); if (!b) return;
    const d = b.dataset.dock;
    if (d === 'close') { closeDock(); return; }
    if (d === 'expand') { dock.classList.toggle('expanded'); renderDock(); C.onLayout(); (dock.querySelector('[data-dock="expand"]') as HTMLElement | null)?.focus(); return; }
    if (d === 'tab') { dockTab = b.dataset.tab as DockTab; dock.classList.remove('expanded'); renderDock(); C.onLayout(); return; }
    if (d === 'offers-layer') { C.toggleOffersLayer(); renderDock(); return; }
    if (d === 'compare') { if (!compare.includes(b.dataset.comp!)) { compare = [...compare, b.dataset.comp!]; saveCmp(); } renderDock(); C.rerender(); return; }
    if (d === 'uncompare') { compare = compare.filter((x) => x !== b.dataset.comp); saveCmp(); renderDock(); C.rerender(); return; }
    if (d === 'clear') { compare = []; saveCmp(); renderDock(); C.rerender(); return; }
    if (d === 'pick') { C.togglePick(b.dataset.comp!); renderDock(); return; }
    if (b.dataset.action) C.action(b);
  });
  dock.addEventListener('change', (e) => { const t = e.target as HTMLInputElement; if (!t.closest('.dock-body')) return; if (dockTab === 'offers') { C.offerInput(t, true); return; } listChange(t); });
  // Filters give feedback while typing; the panel re-renders with the caret kept, so the next click is never lost.
  dock.addEventListener('input', (e) => { const t = e.target as HTMLInputElement; if (dockTab === 'offers') { C.offerInput(t, false); return; } if ((t.dataset.entryField && t.tagName === 'TEXTAREA') || t.matches('[data-list-q]')) listChange(t); });
  // Drag the top edge to resize; the height is remembered.
  dock.addEventListener('pointerdown', (e) => {
    const h = (e.target as HTMLElement).closest('.dock-grip'); if (!h) return;
    e.preventDefault(); const startY = e.clientY; const startH = dock.getBoundingClientRect().height; dock.classList.add('dragging');
    const mv = (ev: PointerEvent) => { const nh = Math.max(140, Math.min(window.innerHeight * 0.8, startH + startY - ev.clientY)); document.documentElement.style.setProperty('--dock-h', `${nh}px`); };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); dock.classList.remove('dragging'); try { localStorage.setItem(DOCK_H, String(Math.round(dock.getBoundingClientRect().height))); } catch { /* ignore */ } C.onLayout(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
  dock.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('.dock-grip') && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const h = dock.getBoundingClientRect().height + (e.key === 'ArrowUp' ? 40 : -40); document.documentElement.style.setProperty('--dock-h', `${Math.max(140, Math.min(window.innerHeight * 0.8, h))}px`); e.preventDefault(); C.onLayout();
    }
    if (e.key === 'Escape' && dock.classList.contains('expanded')) { dock.classList.remove('expanded'); renderDock(); }
  });
}
/** Open a saved list in the bottom panel (like the offers log and Quick Compare). */
export function openListDock(id: string) { dockList = id; openDock('list'); }
export const dockListId = () => (dock && !dock.hidden && dockTab === 'list' ? dockList : null);
export function openDock(tab: DockTab) { if (dockTab !== tab) dock.classList.remove('expanded'); dockTab = tab; dock.hidden = false; document.body.classList.add('dock-open'); renderDock(); C.onLayout(); }
export function closeDock() { if (dockTab === 'list') C.mapFocus(null); dock.hidden = true; dock.classList.remove('expanded'); document.body.classList.remove('dock-open'); C.onLayout(); }
export function refreshDock() { if (!dock.hidden) renderDock(); }
export const dockTabOpen = () => (dock && !dock.hidden ? dockTab : null);
export const dockHeight = () => (dock && !dock.hidden ? dock.getBoundingClientRect().height : 0);
/** Re-render keeping keyboard focus (and the caret) on the same control: filters stay usable while typing. */
function renderDock() {
  const a = document.activeElement as HTMLInputElement | null;
  const key = a && dock.contains(a) ? ['data-ofilter', 'data-list-q', 'data-list-step', 'data-list-assignee', 'data-dock', 'data-action'].find((n) => a.hasAttribute(n)) : null;
  const sel = key ? `[${key}${a!.getAttribute(key) ? `="${CSS.escape(a!.getAttribute(key)!)}"` : ''}]` : null;
  const caret = a && 'selectionStart' in a && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd ?? a.selectionStart] : null;
  const scroll = dock.querySelector('.dock-body')?.scrollTop ?? 0;
  drawDock();
  const body = dock.querySelector('.dock-body'); if (body) body.scrollTop = scroll;
  if (sel) { const n = dock.querySelector<HTMLInputElement>(sel); if (n) { n.focus({ preventScroll: true }); if (caret && typeof n.setSelectionRange === 'function' && /^(search|text)$/.test(n.type)) { try { n.setSelectionRange(caret[0], caret[1]); } catch { /* not a text box */ } } } }
}
function drawDock() {
  const exp = dock.classList.contains('expanded');
  const nCmp = compareIds().length;
  if (dockTab === 'list' && !C.store.lists.some((l) => l.id === dockList)) dockTab = nCmp ? 'compare' : 'offers';
  const cmp = dockTab === 'compare'; const lst = dockTab === 'list' ? C.store.lists.find((l) => l.id === dockList)! : null;
  const tabs = ([['compare', `Quick Compare (${nCmp})`, nCmp > 0], ['offers', 'Offers Log', true], ['list', lst ? '' : C.store.lists.find((l) => l.id === dockList)?.name ?? '', !!dockList && C.store.lists.some((l) => l.id === dockList)]] as [DockTab, string, boolean][])
    .filter(([t, , ok]) => ok && t !== dockTab).map(([t, label]) => `<button type="button" class="btn ghost" data-dock="tab" data-tab="${t}">${t === 'list' ? `${ICON.list}<span>${esc(label)}</span>` : label}</button>`).join('');
  if (lst) {
    const n = C.store.listentries.filter((e) => e.listId === lst.id && !e.removed).length;
    dock.setAttribute('aria-label', `Saved list ${lst.name}`);
    dock.innerHTML = `<div class="dock-grip" role="separator" aria-orientation="horizontal" aria-label="Resize (drag, or arrow keys)" tabindex="0"><span></span></div>
    <div class="dock-head"><h2 class="dock-title">${ICON.list}<span>${esc(lst.name)}</span> <span class="muted small">${n} propert${n === 1 ? 'y' : 'ies'} · ${lst.kind === 'team' ? 'team list' : 'personal list'}</span></h2>
      <span class="spacer"></span>${tabs}<button type="button" class="btn ghost" data-dock="expand" aria-pressed="${exp}">${exp ? 'Restore' : 'Expand'}</button><button type="button" class="x" data-dock="close" aria-label="Close the list">×</button></div>
    <div class="dock-body dock-list">${listDetailHtml(lst.id, { dock: true })}</div>`;
    return;
  }
  const nPick = C.picks().length;
  const title = cmp ? `Quick Compare <span class="muted small">${nCmp} comp${nCmp === 1 ? '' : 's'} · ${nPick} in the report · comparing alone does not add to the report</span>` : `Offers Log <span class="muted small">${C.offersMade()} Offers Made · ${C.store.offers.length} logged</span>`;
  const other = tabs;
  dock.setAttribute('aria-label', cmp ? 'Quick Compare' : 'Offers Log');
  dock.innerHTML = `<div class="dock-grip" role="separator" aria-orientation="horizontal" aria-label="Resize (drag, or arrow keys)" tabindex="0"><span></span></div>
    <div class="dock-head"><h2 class="dock-title">${title}</h2>
      <span class="spacer"></span>${cmp && compare.length ? '<button type="button" class="btn quiet sm" data-dock="clear" title="Stop comparing every comp (report picks stay)">Clear compare</button>' : ''}${other}<button type="button" class="btn ghost" data-dock="expand" aria-pressed="${exp}">${exp ? 'Restore' : 'Expand'}</button><button type="button" class="x" data-dock="close" aria-label="Close ${cmp ? 'Quick Compare' : 'Offers log'}">×</button></div>
    <div class="dock-body${cmp ? '' : ' dock-log'}">${cmp ? compareTable() : C.offersLog()}</div>`;
}
/** Quick Compare: one row per property. The subject is pinned under the column headers; comps scroll beneath it. */
function compareTable() {
  const s = C.subject();
  const comps = compareIds().map((id) => C.compById(id)).filter((c): c is Comp => !!c);
  if (!comps.length) return '<p class="empty">Use <strong>Compare</strong> on a comp to line it up against the property, or add comps to the report: both show here. Comparing alone does not add a comp to the report.</p>';
  const d = (s?.details ?? {}) as Record<string, string | number | null>;
  const miss = (what = 'Unknown') => `<span class="miss">${what}</span>`;
  const n = (v: unknown) => (v == null || v === '' ? miss() : esc(String(v)));
  const price = (c: Comp) => (c.dealId ? c.dispoPrice ?? c.soldPrice : c.price ?? null);
  const priceCell = (c: Comp) => { const p = price(c); return `${p == null ? miss('No price') : money(p)}<span class="basis">${esc(priceBasis(c))}${p != null && c.sqft ? ` · $${Math.round(p / c.sqft)}/sq ft` : ''}</span>`; };
  const dateCell = (c: Comp) => { const x = compDate(c); return x.date ? `${esc(shortDate(x.date))}<span class="basis">${esc(x.basis)}</span>` : miss(`No ${x.basis}`); };
  const cond = (c: Comp) => n((c as unknown as { condition?: string | null }).condition ?? null);
  const head = ['Property', 'Price · basis', 'Beds', 'Baths', 'Sq ft', 'Rehab level', 'Condition', 'Distance', 'Date', 'Report'];
  const subj = `<tr class="subj-row"><th scope="row"><span class="subj-badge" aria-hidden="true">S</span>${esc(s?.label.split(',')[0] ?? 'No property selected')}<span class="basis">Subject property</span></th>
    <td>${d.price != null && d.price !== '' ? money(Number(d.price)) : miss('—')}<span class="basis">Subject</span></td><td>${n(d.beds)}</td><td>${n(d.baths)}</td><td>${n(d.sqft != null ? Number(d.sqft).toLocaleString() : null)}</td>
    <td>${s?.tier ? TIER_LABEL[s.tier] : miss('Not assessed')}</td><td>${n(d.condition)}</td><td>—</td><td>—</td><td class="acts"></td></tr>`;
  const row = (c: Comp) => `<tr><th scope="row"><button type="button" class="linkish" data-action="comp" data-comp="${esc(c.id)}">${esc(c.address)}</button><span class="basis">${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[compSource(c)])}</span></th>
    <td>${priceCell(c)}</td><td>${n(c.beds)}</td><td>${n(c.baths)}</td><td>${n(c.sqft?.toLocaleString())}</td><td>${c.tier ? TIER_LABEL[c.tier] : miss()}</td><td>${cond(c)}</td>
    <td>${s && c.lon != null ? `${miles([s.lon, s.lat], [c.lon, c.lat!]).toFixed(2)} mi` : miss('Not mapped')}</td><td>${dateCell(c)}</td>
    <td class="acts"><div><button type="button" class="btn sm pick ${C.isPicked(c.id) ? 'selected' : 'secondary'}" data-dock="pick" data-comp="${esc(c.id)}" aria-pressed="${C.isPicked(c.id)}">${C.isPicked(c.id) ? 'In report · remove' : 'Add to report'}</button>${compare.includes(c.id) ? `<button type="button" class="btn quiet sm" data-dock="uncompare" data-comp="${esc(c.id)}">Stop comparing</button>` : `<button type="button" class="btn quiet sm" data-dock="compare" data-comp="${esc(c.id)}" title="Keep it here even if it leaves the report">Keep comparing</button>`}</div></td></tr>`;
  return `<table class="cmp-v"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr>${subj}</thead><tbody>${comps.map(row).join('')}</tbody></table>`;
}

// ---------------------------------------------------------------- resizable side panel
const PANEL_W = 'rgmaps.panelW';
function initResize() {
  const panel = document.getElementById('panel'); if (!panel) return;
  const clamp = (w: number) => Math.round(Math.max(340, Math.min(Math.min(820, window.innerWidth * 0.6), w)));
  const set = (w: number) => { document.documentElement.style.setProperty('--panel-w', `${clamp(w)}px`); C.onLayout(); };
  try { const w = Number(localStorage.getItem(PANEL_W)); if (w >= 340) document.documentElement.style.setProperty('--panel-w', `${clamp(w)}px`); } catch { /* ignore */ }
  const grip = document.createElement('div'); grip.className = 'panel-grip'; grip.tabIndex = 0; grip.setAttribute('role', 'separator'); grip.setAttribute('aria-orientation', 'vertical'); grip.setAttribute('aria-label', 'Resize panel (drag, or arrow keys)');
  panel.append(grip);
  const save = () => { try { localStorage.setItem(PANEL_W, String(panel.getBoundingClientRect().width)); } catch { /* ignore */ } };
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault(); const startX = e.clientX; const startW = panel.getBoundingClientRect().width; panel.classList.add('resizing');
    const mv = (ev: PointerEvent) => set(startW + startX - ev.clientX);
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); panel.classList.remove('resizing'); save(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  });
  grip.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); set(panel.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 32 : -32)); save(); } });
  grip.addEventListener('dblclick', () => { document.documentElement.style.removeProperty('--panel-w'); try { localStorage.removeItem(PANEL_W); } catch { /* ignore */ } C.onLayout(); });
}

// ---------------------------------------------------------------- mobile: menu and legend button
function initMobile() {
  const bar = document.querySelector('.topbar'); if (!bar || document.getElementById('menu-btn')) return;
  const menu = document.createElement('button'); menu.type = 'button'; menu.id = 'menu-btn'; menu.className = 'menu-btn'; menu.setAttribute('aria-expanded', 'false'); menu.setAttribute('aria-controls', 'topbar-menu'); menu.textContent = 'Menu';
  const box = document.createElement('div'); box.id = 'topbar-menu'; box.className = 'topbar-menu';
  for (const id of ['style-toggle', 'data-mode', 'account']) { const el = document.getElementById(id); if (el) box.append(el); }
  const lists = document.createElement('button'); lists.type = 'button'; lists.className = 'menu-item'; lists.dataset.globalAction = 'lists-open'; lists.textContent = 'Saved Lists';
  const olog = document.createElement('button'); olog.type = 'button'; olog.className = 'menu-item'; olog.dataset.globalAction = 'offers-log'; olog.textContent = 'Offers Log';
  const layers = document.createElement('button'); layers.type = 'button'; layers.className = 'menu-item'; layers.dataset.globalAction = 'layers'; layers.textContent = 'Layers';
  const sdm = document.createElement('button'); sdm.type = 'button'; sdm.className = 'menu-item'; sdm.dataset.globalAction = 'sdm'; sdm.textContent = 'Seller Deal Map';
  box.prepend(lists, olog, sdm, layers);
  bar.append(menu, box);
  menu.addEventListener('click', () => { const open = !document.body.classList.contains('menu-open'); document.body.classList.toggle('menu-open', open); menu.setAttribute('aria-expanded', String(open)); });
  document.addEventListener('click', (e) => { if (document.body.classList.contains('menu-open') && !(e.target as HTMLElement).closest('#topbar-menu, #menu-btn')) { document.body.classList.remove('menu-open'); menu.setAttribute('aria-expanded', 'false'); } });
  const lb = document.createElement('button'); lb.type = 'button'; lb.id = 'legend-btn'; lb.className = 'legend-btn'; lb.setAttribute('aria-expanded', 'false'); lb.setAttribute('aria-controls', 'legend'); lb.textContent = 'Legend';
  document.querySelector('main')!.append(lb);
  lb.addEventListener('click', () => { const open = !document.body.classList.contains('legend-open'); document.body.classList.toggle('legend-open', open); lb.setAttribute('aria-expanded', String(open)); });
  box.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('[data-global-action]'); if (b) { document.body.classList.remove('menu-open'); if (b.dataset.globalAction === 'offers-log') document.getElementById('offers-log-btn')?.click(); else if (b.dataset.globalAction === 'sdm') document.getElementById('sdm-btn')?.click(); else if (b.dataset.globalAction === 'layers') document.getElementById('layers-btn')?.click(); else C.openSide('lists'); } });
}

// ---------------------------------------------------------------- deals: closing status, conflicts, photos
const canEditDeals = () => !!C.roles()?.dealEditor;
export function closingBadge(d: Deal) {
  if (d.status !== 'closed') return '';
  return d.verified ? '<span class="badge approved" title="Confirmed by an admin or dispositions manager">Confirmed closing</span>' : '<span class="badge draft" title="Waiting for an admin or dispositions manager to confirm">Pending closing confirmation</span>';
}
/** Source conflicts in the deal's notes ("X shows A; Y shows B"), with a direct way to the right field. */
export function conflictsHtml(d: Deal) {
  const items = (d.notes ?? []).filter((n) => /\bshows\b|\bvs\.?\b|\bdisagree|\bconflict|Verify\b/i.test(n));
  if (!items.length) return '';
  const fieldFor = (n: string): [string, string][] => {
    const out: [string, string][] = [];
    if (/\$\d|price/i.test(n)) out.push(['contractPrice', 'RG contract price']);
    if (/\bZIP\b/i.test(n)) out.push(['zip', 'ZIP']);
    if (/close date|closed on|closing date/i.test(n)) out.push(['closeDate', 'Close date']);
    if (/dispo/i.test(n)) out.push(['dispoPrice', 'Dispo price']);
    return out;
  };
  return `<section class="conflicts-box" aria-labelledby="cf-h"><h3 id="cf-h">Sources disagree <span class="badge review">Review needed</span></h3>
    <p class="muted small">The original source values stay on the record. A correction is saved with the reason, who made it and when.</p>
    <ul>${items.map((n) => `<li><p>${esc(n)}</p>${canEditDeals() ? `<div class="rv-actions">${fieldFor(n).map(([f, l]) => `<button type="button" class="btn ghost" data-action="deal-edit" data-deal="${esc(d.id)}" data-field="${f}">Correct ${esc(l)}</button>`).join('')}</div>` : '<p class="muted small">An admin or dispositions manager can correct it.</p>'}</li>`).join('')}</ul></section>`;
}
export function dealActionsHtml(d: Deal) {
  const off = C.store.offline ? ' disabled' : '';
  const ed = canEditDeals();
  return `<div class="record-tools deal-actions">${ed ? `<button type="button" class="btn ghost" data-action="deal-edit" data-deal="${esc(d.id)}"${off}>Edit deal information</button>` : ''}
    ${d.status === 'closed' && !d.verified ? (ed ? `<button type="button" class="btn" data-action="deal-confirm" data-deal="${esc(d.id)}"${off}>Confirm closing</button>` : '<span class="muted small">An admin or dispositions manager confirms closings and edits deal information.</span>') : ''}</div>`;
}
export function openConfirmClosing(d: Deal, after: () => Promise<void>) {
  if (!canEditDeals()) { C.toast('Only an admin or a dispositions manager can confirm a closing.', true); return; }
  const v = (x: unknown) => (x == null ? '' : esc(String(x)));
  C.formDialog({
    title: 'Confirm closing', wide: true,
    body: `<p><strong>${esc(d.address)}</strong> · ${esc(d.id)}. Review or enter the closing facts. Changes are recorded with the previous value before the closing is confirmed.</p>
      <div class="fd-grid"><label>Close date<input name="closeDate" type="date" value="${v(d.closeDate)}" required></label>
      <label>RG contract price<input name="contractPrice" type="number" min="0" step="1" value="${v(d.contractPrice)}" required></label>
      <label>Dispo price<input name="dispoPrice" type="number" min="0" step="1" value="${v(d.askingPrice)}"></label>
      <label>Assignment fee (spread)<input name="assignmentFee" type="number" min="0" step="1" value="${v(d.assignmentFee)}"></label></div>
      <label>Supporting evidence<textarea name="note" rows="2" required placeholder="e.g. settlement statement reviewed; title company email 12/12"></textarea></label>
      <p class="muted small">Your name, the time, the evidence and the confirmed values are recorded on the transaction. Connected views (Deal Map, comps, reports) use the confirmed values.</p>`,
    submit: 'Confirm closing',
    onSubmit: async (f) => {
      if (!C.fval(f, 'note')) throw new Error('Name the supporting evidence.');
      if (!C.fval(f, 'closeDate') || !C.fval(f, 'contractPrice')) throw new Error('Enter the close date and the RG contract price.');
      let txId = d.txId;
      if (!txId) { txId = `CORR-${d.id}`; await apiPost(`/api/deals/${encodeURIComponent(txId)}`, { dealId: d.id, note: 'Opened to confirm the closing', where: 'deal-map/confirm-closing' }); }
      const n = (x: string) => (C.fval(f, x) === '' ? undefined : Number(C.fval(f, x)));
      await apiPost<DealRecord>(`/api/deals/${encodeURIComponent(txId)}/confirm`, { note: C.fval(f, 'note'), where: 'deal-map/confirm-closing', closeDate: C.fval(f, 'closeDate'), contractPrice: n('contractPrice'), dispoPrice: n('dispoPrice'), assignmentFee: n('assignmentFee'),
        previous: { closeDate: d.closeDate, contractPrice: d.contractPrice, dispoPrice: d.askingPrice, assignmentFee: d.assignmentFee }, facts: { status: d.status, closeDate: d.closeDate, contractPrice: d.contractPrice, dispoPrice: d.askingPrice, assignmentFee: d.assignmentFee } });
      await after();
      C.toast('Closing confirmed. It now counts as a confirmed closing everywhere.');
    },
  });
}
export function photosFor(target: string) { return C.store.photos.filter((p) => p.for === target).sort((a, b) => a.at.localeCompare(b.at)); }
export function photosSection(target: string | null, cover: string | null | undefined, canUpload: boolean, why: string) {
  const list = target ? photosFor(target) : [];
  return `<section class="photo-box" data-photo-target="${esc(target ?? '')}"><h3>Photos <span class="muted">(${list.length})</span></h3>
    ${list.length ? `<div class="photo-grid">${list.map((p) => `<figure class="${p.id === cover ? 'cover' : ''}"><img src="/api/photos/${encodeURIComponent(p.id)}" alt="${esc(p.filename ?? 'Property photo')}" loading="lazy"><figcaption>${p.id === cover ? '<strong>Cover</strong>' : canUpload ? `<button type="button" class="linkish" data-action="photo-cover" data-photo="${esc(p.id)}">Make cover</button>` : ''} <span class="muted small">${esc(p.by.split('@')[0])} · ${esc(p.at.slice(0, 10))}</span></figcaption></figure>`).join('')}</div>` : ''}
    ${canUpload && target ? `<label class="btn ghost upload-btn">Add photos<input type="file" accept="image/jpeg,image/png,image/webp" multiple data-photo-upload hidden></label><ul class="upload-list" aria-live="polite"></ul><p class="muted small">JPEG, PNG or WebP, up to 10 MB each. A failed upload can be retried without creating a duplicate.</p>` : `<p class="muted small">${esc(why)}</p>`}</section>`;
}
const pending = new Map<string, { file: File; target: string }>();
const uid = () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`).replace(/[^A-Za-z0-9-]/g, '').slice(0, 36);
export function photoChange(t: HTMLInputElement): boolean {
  if (!t.matches('[data-photo-upload]')) return false;
  const box = t.closest<HTMLElement>('[data-photo-target]'); const target = box?.dataset.photoTarget; if (!box || !target) return true;
  const files = [...(t.files ?? [])]; t.value = '';
  void (async () => { for (const file of files) { const id = uid(); pending.set(id, { file, target }); await runUpload(id, box); } await C.reload('photos', 'deals', 'properties'); C.rerender(); })();
  return true;
}
async function runUpload(id: string, box: HTMLElement) {
  const job = pending.get(id); if (!job) return;
  const ul = box.querySelector('.upload-list'); if (!ul) return;
  let li = ul.querySelector<HTMLElement>(`[data-up="${id}"]`);
  if (!li) { li = document.createElement('li'); li.dataset.up = id; ul.append(li); }
  li.className = ''; li.innerHTML = `${esc(job.file.name)} <progress max="100" value="0"></progress> <span class="pct">0%</span>`;
  try {
    await uploadPhoto(job.target, job.file, id, (pct) => { const p = li!.querySelector('progress'); if (p) p.value = pct; const s = li!.querySelector('.pct'); if (s) s.textContent = `${pct}%`; });
    li.className = 'ok'; li.innerHTML = `${esc(job.file.name)} · uploaded`; pending.delete(id);
  } catch (e) {
    li.className = 'bad'; li.innerHTML = `${esc(job.file.name)} · ${esc((e as Error).message)} <button type="button" class="linkish" data-retry="${id}">Retry</button>`;
    li.querySelector('[data-retry]')!.addEventListener('click', () => void runUpload(id, box).then(() => C.reload('photos', 'deals', 'properties')).then(() => C.rerender()));
  }
}
export async function makeCover(photoId: string) {
  try { await apiPost(`/api/photos/${encodeURIComponent(photoId)}/cover`, {}); await C.reload('deals', 'properties', 'photos'); C.rerender(); C.toast('Cover photo set.'); }
  catch (e) { C.toast((e as Error).message, true); }
}
export type { PhotoRecord };

// ---------------------------------------------------------------- address type-ahead for form fields
/** Attach street-address suggestions to a text input (forms: add deal, log offer). */
export function attachAddressSuggest(input: HTMLInputElement, onPick?: (label: string) => void) {
  const wrap = document.createElement('div'); wrap.className = 'ac-wrap';
  input.parentElement!.insertBefore(wrap, input); wrap.append(input);
  const ul = document.createElement('ul'); ul.className = 'ac-list'; ul.setAttribute('role', 'listbox'); ul.hidden = true; ul.id = `ac-${uid().slice(0, 8)}`;
  wrap.append(ul);
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-controls', ul.id); input.setAttribute('aria-expanded', 'false'); input.autocomplete = 'off';
  let t = 0; let ctrl: AbortController | null = null; let items: string[] = []; let active = -1;
  const close = () => { ul.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; };
  const draw = () => { ul.innerHTML = items.map((s, i) => `<li role="option" id="${ul.id}-${i}" aria-selected="${i === active}" data-i="${i}">${esc(s)}</li>`).join(''); ul.hidden = !items.length; input.setAttribute('aria-expanded', String(!!items.length)); if (active >= 0) input.setAttribute('aria-activedescendant', `${ul.id}-${active}`); else input.removeAttribute('aria-activedescendant'); };
  const pick = (i: number) => { const v = items[i]; if (!v) return; input.value = onPick ? v.split(',')[0] : v; close(); onPick?.(v); };
  input.addEventListener('input', () => {
    clearTimeout(t); const q = input.value.trim();
    if (!/^\d+[A-Za-z]?\s+\S{2,}/.test(q)) { items = []; close(); return; }
    t = window.setTimeout(async () => { ctrl?.abort(); ctrl = new AbortController(); try { items = (await addressSuggest(q, ctrl.signal)).map((s) => s.label); active = -1; if (document.activeElement === input) draw(); } catch { /* aborted or unavailable */ } }, 250);
  });
  input.addEventListener('keydown', (e) => {
    if (ul.hidden) return;
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; draw(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; draw(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0) { pick(active); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); e.stopPropagation(); }
  });
  ul.addEventListener('mousedown', (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>('[data-i]'); if (li) { e.preventDefault(); pick(Number(li.dataset.i)); } });
  input.addEventListener('blur', () => setTimeout(close, 120));
}
