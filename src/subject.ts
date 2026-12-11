// "Subject address" search: any address, on file or not. On-file records are offered first; then
// the configured geocoder (/api/geocode: US Census, then Photon). Staff confirm one candidate.
// Searching never creates a comp; a failed lookup leaves the current subject and comp set alone.
import { esc, type Comp, type Dataset, type Deal } from './data';

export interface SubjectCandidate {
  kind: 'record' | 'geocode'; label: string; lon: number | null; lat: number | null; zip: string | null;
  provider: 'record' | 'census' | 'photon'; precision: string; inMetro?: boolean; recordId?: string; recordLabel?: string; note?: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[.,#]/g, ' ')
  .replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\bdrive\b/g, 'dr').replace(/\broad\b/g, 'rd').replace(/\bcircle\b/g, 'cir')
  .replace(/\bcourt\b/g, 'ct').replace(/\bcove\b/g, 'cv').replace(/\bplace\b/g, 'pl').replace(/\blane\b/g, 'ln').replace(/\bboulevard\b/g, 'blvd')
  .replace(/\bnorth\b/g, 'n').replace(/\bsouth\b/g, 's').replace(/\beast\b/g, 'e').replace(/\bwest\b/g, 'w').replace(/\s+/g, ' ').trim();

/** "1200 N STATE ST, JACKSON, MS, 39202" → "1200 N State St, Jackson, MS 39202". */
export function tidyAddress(s: string) {
  if (s !== s.toUpperCase()) return s.replace(/,\s*,/g, ',');
  const t = s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(N|S|E|W|Ne|Nw|Se|Sw)\b/g, (m) => m.toUpperCase()).replace(/\bMs\b/, 'MS');
  return t.replace(/, MS, (\d{5})/, ', MS $1');
}

/** On-file records whose address matches every token of the query. */
export function recordMatches(data: Dataset, q: string): SubjectCandidate[] {
  const toks = norm(q).split(' ').filter(Boolean);
  if (!toks.length) return [];
  const out: SubjectCandidate[] = [];
  const seen = new Set<string>();
  const push = (id: string, address: string, city: string, zip: string | null, lon: number | null, lat: number | null, src: string) => {
    const text = norm(`${address} ${city} ${zip ?? ''}`);
    if (!toks.every((t) => text.includes(t))) return;
    const key = norm(address) + '|' + norm(city);
    if (seen.has(key)) return; seen.add(key);
    out.push({ kind: 'record', label: `${address}, ${city}${zip ? `, MS ${zip}` : ', MS'}`, lon, lat, zip, provider: 'record', precision: lon == null ? 'needs-review' : 'record', recordId: id, recordLabel: src });
  };
  for (const d of data.deals as Deal[]) push(d.id, d.address, d.city, d.zip, d.lon, d.lat, d.source === 'sample' ? 'RG deal (sample)' : 'RG closing');
  for (const c of data.comps as Comp[]) if (!c.dealId) push(c.id, c.address, c.city ?? '', c.zip, c.lon, c.lat, c.sourceLabel ?? 'Comp');
  return out.slice(0, 5);
}

export async function geocodeLookup(q: string): Promise<SubjectCandidate[]> {
  const r = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, { credentials: 'same-origin' });
  if (r.status === 401) throw Object.assign(new Error('Sign-in required'), { status: 401 });
  if (!r.ok) throw Object.assign(new Error('Geocoder unavailable'), { unavailable: true });
  const j = await r.json();
  return (j.candidates ?? []).map((c: { label: string; lon: number; lat: number; zip: string | null; provider: 'census' | 'photon'; precision: string; inMetro?: boolean }) => ({
    kind: 'geocode', label: tidyAddress(c.label), lon: c.lon, lat: c.lat, zip: c.zip, provider: c.provider, precision: c.precision, inMetro: c.inMetro,
  }));
}

/** Wires the subject input and its dropdown. onConfirm gets the candidate staff picked. */
export function createSubjectSearch(input: HTMLInputElement, list: HTMLElement, data: Dataset, onConfirm: (c: SubjectCandidate, query: string) => void) {
  let items: { c?: SubjectCandidate; action?: 'lookup'; disabled?: boolean; html: string }[] = [];
  let active = -1; let seq = 0;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; input.removeAttribute('aria-activedescendant'); };
  const render = (head = '') => {
    list.innerHTML = head + items.map((it, i) => `<li role="option" id="sj-${i}" data-i="${i}" aria-selected="${i === active}"${it.disabled ? ' aria-disabled="true"' : ''}>${it.html}</li>`).join('');
    list.hidden = !list.innerHTML; input.setAttribute('aria-expanded', String(!list.hidden));
    if (active >= 0) input.setAttribute('aria-activedescendant', `sj-${active}`);
  };
  const precisionText = (c: SubjectCandidate) => c.provider === 'record' ? `On file · ${c.recordLabel}` : `${c.provider === 'census' ? 'US Census geocoder' : 'OpenStreetMap (Photon)'}${c.precision === 'street' ? ' · street only, no house number' : ''}${c.inMetro === false ? ' · outside the Jackson metro' : ''}`;
  const candidateItem = (c: SubjectCandidate) => ({
    c, disabled: c.lon == null,
    html: `<span class="sg-kind ${c.kind === 'record' ? 'deal' : 'zone'}">${c.kind === 'record' ? 'On file' : 'Address'}</span><span class="sg-text"><strong>${esc(c.label)}</strong><small>${esc(c.lon == null ? `${c.recordLabel} record · location needs review, so it cannot be the subject pin. Look it up instead.` : precisionText(c))}</small></span>`,
  });
  const lookupItem = (q: string) => ({ action: 'lookup' as const, html: `<span class="sg-kind street">Find</span><span class="sg-text"><strong>Look up “${esc(q)}”</strong><small>Any address · US Census geocoder, then OpenStreetMap</small></span>` });

  input.addEventListener('input', () => {
    const q = input.value.trim(); active = -1; seq++;
    if (q.length < 3) { items = []; close(); return; }
    items = [...recordMatches(data, q).map(candidateItem), lookupItem(q)];
    render();
  });
  async function lookup() {
    const q = input.value.trim(); if (q.length < 4) return;
    const my = ++seq;
    items = []; render(`<li class="sg-status" role="status">Looking up “${esc(q)}”…</li>`);
    try {
      const cands = await geocodeLookup(q);
      if (my !== seq) return;
      if (!cands.length) { items = []; render(`<li class="sg-status" role="status">No address found for “${esc(q)}”. Check the spelling or add the city.</li>`); return; }
      const records = recordMatches(data, q).filter((c) => c.lon != null);
      // One exact address match: confirm it directly. Several, or street-level only: staff choose.
      if (!records.length && cands.length === 1 && cands[0].precision === 'address') { choose(cands[0]); return; }
      items = [...records.map(candidateItem), ...cands.map(candidateItem)];
      active = -1;
      render(`<li class="sg-status" role="status">${items.length} possible matches. Confirm the subject property:</li>`);
    } catch (e) {
      if (my !== seq) return;
      items = [];
      render(`<li class="sg-status error" role="alert">The geocoder is unavailable right now. Your current subject and comp set are unchanged. Try again shortly.</li>`);
    }
  }
  function choose(c: SubjectCandidate) { if (c.lon == null) return; const q = input.value.trim(); close(); input.value = c.label; onConfirm(c, q); }
  function pick(i: number) {
    const it = items[i]; if (!it || it.disabled) return;
    if (it.action === 'lookup') { void lookup(); return; }
    if (it.c) choose(it.c);
  }
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (list.hidden || !items.length) return;
      e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; render(list.querySelector('.sg-status')?.outerHTML ?? '');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0) pick(active); else void lookup();
    } else if (e.key === 'Escape') close();
  });
  list.addEventListener('mousedown', (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-i]'); if (!li) return; e.preventDefault(); pick(Number(li.dataset.i)); });
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) close(); }, 150));
  return { lookup, close };
}
