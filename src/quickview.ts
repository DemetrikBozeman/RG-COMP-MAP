// Quick view: the popup that opens when a property dot is clicked on the map. It shows the address,
// the property's configuration, price and date, condition and repair notes, and its photos with
// previous / next arrows (also arrow keys and swipe). The side panel still opens with the full record.
import { esc, money, shortDate, TIER_LABEL, COMP_SOURCE_LABEL, compSource, noPhotoHtml, type Comp } from './data';
import { compDate } from './requirements';

export interface QuickPhoto { src: string; caption: string }

const wix = (u: string) => (/^https:\/\/static\.wixstatic\.com\/media\/[^/]+$/.test(u) ? `${u}/v1/fit/w_640,h_480,q_75/photo.jpg` : u);
/** Public listing photos of a comp, sized for the popup. */
export const listingPhotos = (c: Comp): QuickPhoto[] => (c.photos?.gallery ?? []).map((u, i) => ({ src: wix(u), caption: `Listing photo ${i + 1}` }));

function priceLine(c: Comp) {
  if (c.dealId) return c.dispoPrice != null ? `${money(c.dispoPrice)} <small>RG dispo price</small>` : c.soldPrice != null ? `${money(c.soldPrice)} <small>RG purchase price</small>` : 'Price not recorded';
  if (c.price == null) return 'Not listed';
  return `${money(c.price)} <small>${c.closingVerified ? 'Confirmed sale price' : c.soldBySource ? 'Sold listing · price not confirmed' : 'Asking price'}</small>`;
}
/** Configuration: type and layout first (a duplex says so), then beds, baths, size, year, floors and occupancy. */
function configRows(c: Comp): [string, string][] {
  const bb = c.bedsBathsText ?? (c.beds != null || c.baths != null ? `${c.beds ?? '—'} bd · ${c.baths ?? '—'} ba` : null);
  return ([
    ['Type', c.propertyType ?? null],
    ['Layout', c.summary && c.summary !== c.propertyType ? c.summary : null],
    ['Beds / baths', bb],
    ['Size', c.sqft ? `${c.sqft.toLocaleString('en-US')} sq ft` : null],
    ['Year built', c.yearBuilt ? String(c.yearBuilt) : null],
    ['Floors', c.floors ? String(c.floors) : null],
    ['Occupancy', c.occupancy ?? null],
  ] as [string, string | null][]).filter((r): r is [string, string] => !!r[1]);
}

export function quickViewHtml(c: Comp, photos: QuickPhoto[], pick: { on: boolean; n: number | null }, opts: { privateDrive: boolean }) {
  const d = compDate(c);
  const rehab = [c.tier ? `${TIER_LABEL[c.tier]} rehab` : null, c.rehab].filter(Boolean).join(' · ');
  const gallery = photos.length
    ? `<div class="qv-photos" data-qv-i="0" aria-roledescription="carousel" aria-label="Photos of ${esc(c.address)}">
        <img class="qv-img" src="${esc(photos[0].src)}" alt="${esc(photos[0].caption)}" referrerpolicy="no-referrer" draggable="false">
        ${photos.length > 1 ? `<button type="button" class="qv-nav prev" data-qv="prev" aria-label="Previous photo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
        <button type="button" class="qv-nav next" data-qv="next" aria-label="Next photo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button>` : ''}
        <span class="qv-count" aria-live="polite">1 / ${photos.length}</span>
      </div>`
    : `<div class="qv-photos empty">${noPhotoHtml(opts.privateDrive ? 'Photos may be in the private Drive folder (link in the side panel).' : '', 'compact')}</div>`;
  return `${gallery}
    <div class="qv-body">
      <div class="qv-head"><strong class="qv-addr">${esc(c.address)}</strong><span class="muted">${esc([c.city, c.zip].filter(Boolean).join(', '))}</span>
        <span class="qv-src">${esc(c.sourceLabel ?? COMP_SOURCE_LABEL[compSource(c)])}</span></div>
      <div class="qv-price">${priceLine(c)}</div>
      <div class="qv-date">${d.date ? esc(shortDate(d.date)) : 'Date not recorded'} <small>${esc(d.basis)}</small></div>
      ${configRows(c).length ? `<dl class="qv-config">${configRows(c).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
      <div class="qv-cond"><span class="qv-label">Condition${rehab ? ` · ${esc(rehab)}` : ''}</span><p>${c.conditionNotes ? esc(c.conditionNotes) : '<span class="muted">No condition notes</span>'}</p></div>
      <button type="button" class="pick" data-map-pick="${esc(c.id)}" aria-pressed="${pick.on}">${pick.on ? `<span class="pick-n">${pick.n}</span>In report · remove` : 'Add to report'}</button>
    </div>`;
}

/** Previous / next, arrow keys and swipe for the photo strip in a quick view element. */
export function wireQuickView(el: HTMLElement, photos: QuickPhoto[]) {
  if (!photos.length) return;
  const broken = new Set<number>();
  const show = (i: number) => {
    const box = el.querySelector<HTMLElement>('.qv-photos'); const img = el.querySelector<HTMLImageElement>('.qv-img'); if (!box || !img) return;
    const n = photos.length; const k = ((i % n) + n) % n;
    box.dataset.qvI = String(k);
    img.src = photos[k].src; img.alt = photos[k].caption;
    box.classList.toggle('broken', broken.has(k));
    const cnt = el.querySelector('.qv-count'); if (cnt) cnt.textContent = `${k + 1} / ${n}`;
    if (n > 1) { const pre = new Image(); pre.referrerPolicy = 'no-referrer'; pre.src = photos[(k + 1) % n].src; } // next one ready
  };
  const cur = () => Number(el.querySelector<HTMLElement>('.qv-photos')?.dataset.qvI ?? 0);
  el.querySelector<HTMLImageElement>('.qv-img')?.addEventListener('error', () => { broken.add(cur()); el.querySelector('.qv-photos')?.classList.add('broken'); });
  el.querySelector<HTMLImageElement>('.qv-img')?.addEventListener('load', () => el.querySelector('.qv-photos')?.classList.remove('broken'));
  el.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-qv]'); if (!b) return;
    e.stopPropagation(); show(cur() + (b.dataset.qv === 'next' ? 1 : -1));
  });
  el.tabIndex = -1;
  el.addEventListener('keydown', (e) => {
    if (photos.length < 2) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); show(cur() + 1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); show(cur() - 1); }
  });
  let sx: number | null = null;
  const box = el.querySelector<HTMLElement>('.qv-photos');
  box?.addEventListener('pointerdown', (e) => { if (!(e.target as HTMLElement).closest('[data-qv]')) sx = e.clientX; });
  box?.addEventListener('pointerup', (e) => { if (sx == null || photos.length < 2) return; const dx = e.clientX - sx; sx = null; if (Math.abs(dx) > 40) show(cur() + (dx < 0 ? 1 : -1)); });
}
