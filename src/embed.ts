// Seller-facing widget. Reuses the live basemap, clustering and photo cards with only
// approved-public deals (Closed / Assigned) at approximate (offset) locations and no prices.
//
// Query params:
//   ?cta=<url>      send the CTA to an existing funnel page instead of the inline form
//   ?zip=39209      start zoomed to a ZIP
// Inline form submissions are posted to the host page as
//   window.parent.postMessage({ type: 'rg:offer-request', address, name, phone }, '*')
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import { loadData } from './data';
import { charcoalStyle } from './basemap';
import { createDealLayer, approximate } from './deal-layer';

const params = new URLSearchParams(location.search);

(async () => {
  const [data, style] = await Promise.all([loadData(), charcoalStyle()]);
  const publicDeals = data.deals.filter((d) => d.public);
  const b = new maplibregl.LngLatBounds();
  const zip = params.get('zip');
  const focus = zip && data.zones[zip] ? publicDeals.filter((d) => d.zip === zip) : publicDeals;
  for (const d of focus.length ? focus : publicDeals) b.extend(approximate(d));

  document.getElementById('embed-sub')!.textContent = `${publicDeals.length} homes bought in the Jackson metro · approximate locations`;
  const map = new maplibregl.Map({ container: 'map', style, bounds: b, fitBoundsOptions: { padding: 40 }, maxZoom: 15, minZoom: 8, dragRotate: false, attributionControl: { compact: true }, cooperativeGestures: window.self !== window.top });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');
  (window as unknown as { __map: typeof map }).__map = map;
  map.on('load', () => {
    createDealLayer(map, publicDeals, { id: 'public', approximate: true, tapShowsCard: true });
    document.body.classList.add('ready');
  });

  const dialog = document.getElementById('offer-dialog')!;
  const form = document.getElementById('offer-form') as HTMLFormElement;
  const cta = params.get('cta');
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-cta]')) btn.addEventListener('click', () => {
    if (cta) { (window.top ?? window).location.href = cta; return; }
    dialog.hidden = false; (form.elements.namedItem('address') as HTMLInputElement).focus();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog || (e.target as HTMLElement).closest('[data-close]')) dialog.hidden = true; });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') dialog.hidden = true; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form)) as Record<string, string>;
    window.parent.postMessage({ type: 'rg:offer-request', ...fd }, '*');
    form.innerHTML = `<h2>Thanks, ${fd.name.split(' ')[0].replace(/[<>&]/g, '')}!</h2><p>We received your request. A local RG rep will reach out shortly.</p><div class="actions"><button type="button" class="btn" data-close>Done</button></div>`;
  });
})();
