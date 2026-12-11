import type { Dataset } from './data';
import { esc, k, STATUS, SOURCE_LABEL } from './data';

export type SearchHit =
  | { kind: 'zone'; zip: string; label: string; sub: string }
  | { kind: 'deal'; id: string; label: string; sub: string }
  | { kind: 'comp'; id: string; label: string; sub: string }
  | { kind: 'street'; street: string; label: string; sub: string };

const norm = (s: string) => s.toLowerCase().replace(/[.,#]/g, ' ').replace(/\b(street)\b/g, 'st').replace(/\b(avenue)\b/g, 'ave').replace(/\b(drive)\b/g, 'dr').replace(/\b(road)\b/g, 'rd').replace(/\s+/g, ' ').trim();

export function createSearch(input: HTMLInputElement, list: HTMLElement, data: Dataset, onPick: (h: SearchHit) => void, onFree: (q: string) => void) {
  const index: { hit: SearchHit; text: string; rank: number }[] = [];
  for (const z of Object.values(data.zones)) index.push({ hit: { kind: 'zone', zip: z.zip, label: z.name, sub: `Offer zone · ZIP ${z.zip}${z.approved ? '' : ' · review needed'}` }, text: norm(`${z.name} ${z.zip}`), rank: 0 });
  const streets = new Map<string, { deals: number; comps: number }>();
  for (const d of data.deals) {
    index.push({ hit: { kind: 'deal', id: d.id, label: d.address, sub: `${d.source === 'sample' ? 'RG deal (sample)' : SOURCE_LABEL[d.source]} · ${STATUS[d.status].label} · ${d.zone}` }, text: norm(`${d.address} ${d.zip} ${d.id}`), rank: 2 });
    const s = streets.get(d.street) ?? { deals: 0, comps: 0 }; s.deals++; streets.set(d.street, s);
  }
  for (const c of data.comps) {
    if (c.dealId) continue; // live evidence rows are the deals themselves
    // Live records keep their source label; unpinned records (no geocode) stay searchable.
    const price = c.price ?? c.soldPrice;
    const sub = c.sourceLabel
      ? `${c.sourceLabel}${c.status ? ` · ${c.status}` : ''} · ${price == null ? 'price not listed' : `${k(price)}${c.closingVerified ? '' : ' advertised'}`}${c.zip ? ` · ZIP ${c.zip}` : ''}${c.lon == null ? ' · not on map' : ''}`
      : `Comp · sold ${c.soldPrice == null ? '—' : k(c.soldPrice)} · ZIP ${c.zip}`;
    index.push({ hit: { kind: 'comp', id: c.id, label: c.address, sub }, text: norm(`${c.address} ${c.city ?? ''} ${c.zip ?? ''} ${c.sourceLabel ?? ''}`), rank: 3 });
    const s = streets.get(c.street) ?? { deals: 0, comps: 0 }; s.comps++; streets.set(c.street, s);
  }
  for (const [street, n] of streets) index.push({ hit: { kind: 'street', street, label: street, sub: `Street · ${n.deals} deals · ${n.comps} comps` }, text: norm(street), rank: 1 });

  let hits: SearchHit[] = []; let active = -1;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; input.removeAttribute('aria-activedescendant'); };
  const render = () => {
    list.innerHTML = hits.map((h, i) => `<li role="option" id="sg-${i}" aria-selected="${i === active}" data-i="${i}"><span class="sg-kind ${h.kind}">${h.kind === 'zone' ? 'Zone' : h.kind === 'deal' ? 'Deal' : h.kind === 'comp' ? 'Comp' : 'Street'}</span><span class="sg-text"><strong>${esc(h.label)}</strong><small>${esc(h.sub)}</small></span></li>`).join('')
      + (input.value.trim().length > 2 ? `<li role="option" id="sg-free" class="sg-free" data-free="1" aria-selected="${active === hits.length}">Search map for “${esc(input.value.trim())}”</li>` : '');
    list.hidden = !list.innerHTML; input.setAttribute('aria-expanded', String(!list.hidden));
    if (active >= 0) input.setAttribute('aria-activedescendant', active === hits.length ? 'sg-free' : `sg-${active}`);
  };
  input.addEventListener('input', () => {
    const q = norm(input.value); active = -1;
    if (q.length < 2) { hits = []; close(); return; }
    const toks = q.split(' ');
    hits = index.filter((e) => toks.every((t) => e.text.includes(t)))
      .sort((a, b) => Number(!a.text.startsWith(toks[0])) - Number(!b.text.startsWith(toks[0])) || a.rank - b.rank || a.text.length - b.text.length)
      .slice(0, 8).map((e) => e.hit);
    render();
  });
  const choose = (i: number) => {
    const free = i === hits.length || i < 0;
    const q = input.value.trim();
    close(); input.blur();
    if (free) { if (q) onFree(q); return; }
    input.value = hits[i].label; onPick(hits[i]);
  };
  input.addEventListener('keydown', (e) => {
    const n = hits.length + (input.value.trim().length > 2 ? 1 : 0);
    if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % Math.max(n, 1); render(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + n) % Math.max(n, 1); render(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active >= 0 ? active : hits.length ? 0 : -1); }
    else if (e.key === 'Escape') { close(); }
  });
  list.addEventListener('pointerdown', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('li'); if (!li) return;
    e.preventDefault(); choose(li.dataset.free ? hits.length : Number(li.dataset.i));
  });
  input.addEventListener('blur', () => setTimeout(close, 120));
}
