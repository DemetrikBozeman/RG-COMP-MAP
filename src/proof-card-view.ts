// One renderer for a published Seller Proof card, used by the public map (/proof, standalone and in iframes) and by the
// staff "As sellers see it" preview, so both show exactly the same thing. Only fields present on the card are drawn:
// a field that staff turned off, or that is empty, is not in the card and so is not shown.
import './proof-card.css';

export interface PublicPhoto { id: string; url: string; alt?: string }
export interface PublicCard {
  id: string; label: string; labelKind?: 'area' | 'masked' | 'full'; lon: number; lat: number; approximate?: boolean;
  closed?: string; closedLabel?: string;
  facts?: { propertyType?: string; beds?: number; baths?: number; sqft?: number; rehab?: string };
  photos?: PublicPhoto[]; review?: { text: string; attribution?: string | null }; price?: { kind: string; basis?: string; label: string; text: string };
  updatedAt?: string;
}
export interface ViewOpts { photoUrl?: (p: PublicPhoto) => string; distance?: string | null; back?: string | null }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const num = (n: number) => n.toLocaleString('en-US');
const bb = (f: NonNullable<PublicCard['facts']>) => [f.beds != null ? `${f.beds} bd` : '', f.baths != null ? `${f.baths} ba` : ''].filter(Boolean).join(' · ');

/** Short facts for compact cards and the pin preview: beds/baths, square footage (whatever staff chose to show). */
export function keyFacts(c: PublicCard): string {
  const f = c.facts ?? {};
  return [bb(f), f.sqft ? `${num(f.sqft)} sq ft` : ''].filter(Boolean).join(' · ');
}
function photoBlock(c: PublicCard, ix: number, o: ViewOpts, size: 'sm' | 'lg') {
  const ph = c.photos ?? []; if (!ph.length) return '';
  const i = ((ix % ph.length) + ph.length) % ph.length; const p = ph[i];
  return `<figure class="pcv-photo ${size}"><img src="${esc(o.photoUrl ? o.photoUrl(p) : p.url)}" alt="${esc(p.alt ?? `Home RG bought, ${c.label}`)}" loading="lazy" />
    ${ph.length > 1 ? `<button type="button" class="pcv-nav prev" data-photo="-1" aria-label="Previous photo">‹</button><button type="button" class="pcv-nav next" data-photo="1" aria-label="Next photo">›</button><figcaption>${i + 1} / ${ph.length}</figcaption>` : ''}</figure>`;
}
const kindNote = (c: PublicCard) => (c.labelKind === 'masked' ? '<span class="pcv-kind">Partial address</span>' : c.labelKind === 'area' ? '<span class="pcv-kind">Area</span>' : '');

/** Compact preview anchored at the pin. */
export function pinPreviewHtml(c: PublicCard, ix = 0, o: ViewOpts = {}) {
  const facts = keyFacts(c);
  return `<div class="pcv pcv-pin">${photoBlock(c, ix, o, 'sm')}
    <div class="pcv-body"><strong class="pcv-label">${esc(c.label)}</strong>
      ${c.closedLabel ? `<span class="pcv-meta">RG bought here · ${esc(c.closedLabel)}</span>` : '<span class="pcv-meta">RG bought here</span>'}
      ${facts ? `<span class="pcv-facts">${esc(facts)}</span>` : ''}
      ${c.price ? `<span class="pcv-price"><span>${esc(c.price.label)}</span> ${esc(c.price.text)}</span>` : ''}
      <button type="button" class="pcv-more" data-details="${esc(c.id)}">View details</button></div></div>`;
}

/** Full details for the side panel. */
export function detailHtml(c: PublicCard, ix = 0, o: ViewOpts = {}) {
  const f = c.facts ?? {};
  const rows: [string, string][] = [];
  if (c.closedLabel) rows.push(['Closed', c.closedLabel]);
  if (f.propertyType) rows.push(['Property type', f.propertyType]);
  if (bb(f)) rows.push(['Beds and baths', bb(f)]);
  if (f.sqft) rows.push(['Square footage', `${num(f.sqft)} sq ft`]);
  if (f.rehab) rows.push(['Rehab level', f.rehab]);
  if (c.price) rows.push([c.price.label, c.price.text]);
  return `<article class="pcv pcv-detail" aria-labelledby="pcv-t-${esc(c.id)}">
    ${o.back ? `<button type="button" class="pcv-back" data-back>← ${esc(o.back)}</button>` : ''}
    ${photoBlock(c, ix, o, 'lg')}
    <h2 class="pcv-title" id="pcv-t-${esc(c.id)}" tabindex="-1">${esc(c.label)} ${kindNote(c)}</h2>
    <p class="pcv-meta">RG bought a home here${o.distance ? ` · ${esc(o.distance)} from your address` : ''}</p>
    ${rows.length ? `<dl class="pcv-dl">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    ${c.review?.text ? `<blockquote class="pcv-review"><p>“${esc(c.review.text)}”</p>${c.review.attribution ? `<footer>${esc(c.review.attribution)}</footer>` : ''}</blockquote>` : ''}
    <p class="pcv-approx">The map pin shows the general area, not the exact home.</p></article>`;
}

/** Compact result card for the nearby / all purchases list. */
export function listItemHtml(c: PublicCard, distance: string | null, selected = false) {
  const facts = keyFacts(c);
  const meta = [distance, c.closedLabel].filter(Boolean).join(' · ');
  return `<li><button type="button" class="pcv-item${selected ? ' on' : ''}" data-open="${esc(c.id)}" aria-current="${selected}">
    <span class="t">${esc(c.label)}</span>${meta ? `<span class="s">${esc(meta)}</span>` : ''}${facts ? `<span class="s">${esc(facts)}</span>` : ''}${c.price ? `<span class="s pr">${esc(c.price.label)} ${esc(c.price.text)}</span>` : ''}</button></li>`;
}
