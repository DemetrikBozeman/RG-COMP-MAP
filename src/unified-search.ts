// One search box for addresses, streets, ZIPs and neighborhoods. On-file records and saved properties
// come first, then zones/ZIPs, neighborhoods and streets; "Look up address" asks the geocoder
// (/api/geocode: US Census, then OpenStreetMap). Several geocoder matches are listed for staff to
// confirm. A failed lookup leaves the current subject and comp set unchanged. While staff type a
// house number and street, suggested addresses (/api/geocode/suggest) are listed before "Look up".
import { esc, STATUS, type Dataset } from './data';
import { addressSuggest, geocodeLookup, recordMatches, addressParts, addressMismatch, isSpecificAddress, type AddressParts, type SubjectCandidate } from './subject';
import type { NeighborhoodRecord, PropertyRecord } from './api';

export type Hit =
  | { kind: 'address'; c: SubjectCandidate }
  | { kind: 'zone'; zip: string }
  | { kind: 'neighborhood'; id: string }
  | { kind: 'street'; street: string }
  | { kind: 'deal'; id: string }
  | { kind: 'record'; id: string };
export interface SearchHandlers { onHit: (h: Hit, query: string) => void; mode: () => 'deals' | 'offers' }

const norm = (s: string) => s.toLowerCase().replace(/[.,#]/g, ' ').replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\bdrive\b/g, 'dr').replace(/\broad\b/g, 'rd').replace(/\bboulevard\b/g, 'blvd').replace(/\s+/g, ' ').trim();

interface Suggested { label: string; zip: string | null; lon?: number | null; lat?: number | null }
interface Item { hit?: Hit; lookup?: boolean; fill?: Suggested; disabled?: boolean; kind: string; cls: string; title: string; sub: string; warn?: boolean }

export function createUnifiedSearch(input: HTMLInputElement, list: HTMLElement, data: () => Dataset, extras: () => { properties: PropertyRecord[]; neighborhoods: NeighborhoodRecord[] }, h: SearchHandlers) {
  let items: Item[] = []; let active = -1; let seq = 0; let head = '';
  let typeTimer: ReturnType<typeof setTimeout> | undefined; let typeCtl: AbortController | null = null;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; input.removeAttribute('aria-activedescendant'); };
  const render = () => {
    list.innerHTML = head + items.map((it, i) => `<li role="option" id="sg-${i}" data-i="${i}" aria-selected="${i === active}"${it.disabled ? ' aria-disabled="true"' : ''}${it.lookup ? ' class="sg-free"' : it.warn ? ' class="sg-warn"' : ''}><span class="sg-kind ${it.cls}">${esc(it.kind)}</span><span class="sg-text"><strong>${esc(it.title)}</strong><small>${esc(it.sub)}</small></span></li>`).join('');
    list.hidden = !list.innerHTML; input.setAttribute('aria-expanded', String(!list.hidden));
    if (active >= 0) input.setAttribute('aria-activedescendant', `sg-${active}`); else input.removeAttribute('aria-activedescendant');
  };
  const candItem = (c: SubjectCandidate, diff: string[] = []): Item => ({ warn: diff.length > 0,
    // A record with no pin cannot be the subject pin, but its record card still opens.
    hit: c.lon == null && c.recordId ? { kind: 'record', id: c.recordId } : { kind: 'address', c }, disabled: c.lon == null && !c.recordId, kind: c.provider === 'record' ? 'On file' : c.provider === 'saved' ? 'Saved' : 'Address', cls: c.provider === 'record' || c.provider === 'saved' ? 'deal' : 'zone', title: c.label,
    sub: c.lon == null ? `${c.recordLabel} · not on map (location needs review) · opens the record; use “Look up address” to set a subject`
      : c.provider === 'record' ? `${c.recordLabel} · set as subject` : c.provider === 'saved' ? 'Saved property · set as subject'
      : `${diff.length ? `Not what you chose: ${diff.join(', ')} · ` : ''}${c.provider === 'census' ? 'US Census geocoder' : c.provider === 'photon' ? 'OpenStreetMap' : 'Suggested street'}${c.precision === 'street' ? ' · street location, house number not verified' : ''}${c.inMetro === false ? ' · outside the Jackson metro' : ''}`,
  });
  function suggest(qRaw: string) {
    const d = data(); const q = norm(qRaw); const toks = q.split(' ').filter(Boolean);
    const has = (t: string) => toks.every((x) => norm(t).includes(x));
    const out: Item[] = [];
    // Saved properties, then on-file records (city and ZIP shown).
    for (const p of extras().properties) if (has(`${p.address} ${p.zip ?? ''}`)) out.push(candItem({ kind: 'record', label: p.address, lon: p.lon, lat: p.lat, zip: p.zip, provider: 'saved', precision: 'saved', recordId: p.id, recordLabel: 'Saved property' }));
    const recs = recordMatches(d, qRaw);
    if (h.mode() === 'deals') for (const r of recs) { const deal = d.deals.find((x) => x.id === r.recordId); if (deal) out.push({ hit: { kind: 'deal', id: deal.id }, kind: 'Deal', cls: 'deal', title: r.label, sub: `${STATUS[deal.status].label} · ${deal.id} · open on the Deal Map` }); }
    for (const r of recs) out.push(candItem(r));
    for (const z of Object.values(d.zones)) if (has(`${z.name} ${z.zip}`)) out.push({ hit: { kind: 'zone', zip: z.zip }, kind: 'ZIP', cls: 'zone', title: `${z.name} · ${z.zip}`, sub: `Offer zone${z.approved ? '' : ' · review needed'}` });
    for (const n of extras().neighborhoods) if (has(n.name)) out.push({ hit: { kind: 'neighborhood', id: n.id }, kind: 'Area', cls: 'zone', title: n.name, sub: `Neighborhood${n.zip ? ` · ZIP ${n.zip}` : ''}${n.status === 'candidate' ? ' · candidate' : ''}` });
    const streets = new Map<string, number>();
    for (const x of [...d.deals, ...d.comps]) if (x.street && has(x.street)) streets.set(x.street, (streets.get(x.street) ?? 0) + 1);
    for (const [s, n] of [...streets].slice(0, 3)) out.push({ hit: { kind: 'street', street: s }, kind: 'Street', cls: 'street', title: s, sub: `${n} record${n === 1 ? '' : 's'} on this street` });
    const seen = new Set<string>();
    items = out.filter((it) => { const key = `${it.kind}|${it.title}`; if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 9);
    if (qRaw.trim().length > 3) items.push({ lookup: true, kind: 'Find', cls: 'street', title: `Look up address “${qRaw.trim()}”`, sub: 'Any address · US Census geocoder, then OpenStreetMap' });
  }
  // Address type-ahead: once the text looks like "number + street", ask for matching addresses after
  // a short pause. Picking one fills the box and runs the normal lookup (Census first) to place it.
  function typeAhead(q: string) {
    clearTimeout(typeTimer); typeCtl?.abort(); typeCtl = null;
    if (!/^\d+[A-Za-z]?\s+\S{2,}/.test(q)) return;
    const my = seq;
    typeTimer = setTimeout(async () => {
      typeCtl = new AbortController();
      const found = await addressSuggest(q, typeCtl.signal);
      if (my !== seq || !found.length || document.activeElement !== input) return;
      // Skip suggestions that repeat an on-file record already listed (same number and street).
      const listed = items.filter((it) => it.hit).map((it) => norm(it.title));
      const key = (label: string) => norm(label.split(',')[0]);
      const add: Item[] = found.filter((x) => !listed.some((t) => t.startsWith(key(x.label))))
        .map((x) => ({ fill: x, kind: 'Address', cls: 'zone', title: x.label, sub: 'Suggested · checked with US Census when picked' }));
      if (!add.length) return;
      const at = items.findIndex((it) => it.lookup);
      items = at < 0 ? [...items, ...add] : [...items.slice(0, at), ...add, ...items.slice(at)];
      if (at >= 0 && active >= at) active += add.length;
      render();
    }, 250);
  }
  input.addEventListener('input', () => {
    const q = input.value.trim(); active = -1; seq++; head = '';
    if (q.length < 2) { items = []; clearTimeout(typeTimer); close(); return; }
    suggest(q); render(); typeAhead(q);
  });
  /**
   * Geocode the text in the box. `chosen` is the suggestion staff picked, if any: the result must match it part by
   * part (number, street, suffix, city, ZIP). A typed specific address is checked the same way. One exact match is
   * used directly; otherwise every candidate is listed, differences spelled out, for staff to confirm or choose.
   */
  async function lookup(chosen?: Suggested) {
    const q = input.value.trim(); if (q.length < 4) return;
    const want: AddressParts | null = chosen ? addressParts(chosen.label) : isSpecificAddress(q) ? addressParts(q) : null;
    const my = ++seq;
    items = []; active = -1; head = `<li class="sg-status" role="status">Looking up “${esc(q)}”…</li>`; render();
    try {
      const cands = await geocodeLookup(q);
      if (my !== seq) return;
      // The street the suggestion came from, as a last resort when no geocoder result is the chosen address.
      const street: SubjectCandidate[] = chosen?.lon != null && chosen.lat != null ? [{ kind: 'geocode', label: chosen.label, lon: chosen.lon, lat: chosen.lat, zip: chosen.zip, provider: 'photon', precision: 'street' }] : [];
      if (!cands.length && !street.length) { head = `<li class="sg-status" role="status">No address found for “${esc(q)}”. Check the spelling or add the city.</li>`; render(); return; }
      const records = recordMatches(data(), q).filter((c) => c.lon != null);
      const diffOf = (c: SubjectCandidate) => (want ? addressMismatch(want, addressParts(c.label)) : []);
      const exact = cands.filter((c) => c.precision === 'address' && !diffOf(c).length);
      if (!records.length && exact.length === 1 && (want ? true : cands.length === 1)) { pickHit({ kind: 'address', c: exact[0] }); return; }
      const ordered = [...exact, ...cands.filter((c) => !exact.includes(c))];
      active = -1; // a new list: arrow keys start from its first row
      items = [...records.map((c) => candItem(c)), ...ordered.map((c) => candItem(c, diffOf(c))), ...(exact.length ? [] : street.map((c) => candItem(c)))];
      head = want && !exact.length && chosen
        ? `<li class="sg-status warn" role="status">The geocoder did not return “${esc(chosen.label)}” exactly. Confirm one of these, or choose another address:</li>`
        : `<li class="sg-status" role="status">${items.length} possible matches. Confirm the subject property:</li>`;
      render();
    } catch {
      if (my !== seq) return;
      head = '<li class="sg-status error" role="alert">The address lookup is unavailable right now. Your current subject and comp set are unchanged. Try again shortly.</li>'; render();
    }
  }
  function pickHit(hit: Hit) { const q = input.value.trim(); close(); if (hit.kind === 'address') input.value = hit.c.label; input.blur(); h.onHit(hit, q); }
  function pick(i: number) {
    const it = items[i]; if (!it || it.disabled) return;
    if (it.fill) { input.value = it.fill.label; void lookup(it.fill); return; }
    if (it.lookup) { void lookup(); return; }
    if (it.hit) pickHit(it.hit);
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!items.length) return; e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; render(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) pick(active); else if (items.length && items[0].hit && !items[0].disabled && items.filter((x) => x.hit).length === 1) pick(0); else void lookup(); }
    else if (e.key === 'Escape') close();
  });
  list.addEventListener('mousedown', (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-i]'); if (!li) return; e.preventDefault(); pick(Number(li.dataset.i)); });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) close(); }, 150));
  return { close, lookup };
}
