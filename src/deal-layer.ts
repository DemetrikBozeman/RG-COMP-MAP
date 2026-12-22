import maplibregl, { type Map as MLMap, type GeoJSONSource, type MapLayerMouseEvent, type ExpressionSpecification } from 'maplibre-gl';
import { STATUS, type Deal, k, esc, dealPrice, opt } from './data';
import { dealPhotos } from './photos';
import { ease } from './motion';
import { FONT_BOLD } from './basemap';

export interface DealLayerOptions {
  id?: string;
  /** Seller-facing mode: jittered locations, soft area markers, no prices. */
  approximate?: boolean;
  onSelect?: (d: Deal) => void;
  onHover?: (d: Deal | null) => void;
  cardHtml?: (d: Deal) => string;
  /** On touch devices, a tap shows the photo card instead of selecting. */
  tapShowsCard?: boolean;
  /** While true (map selection mode) pin and cluster clicks are left to the caller. */
  suppress?: () => boolean;
}

export function defaultCard(d: Deal, approximate = false) {
  const st = STATUS[d.status];
  const photo = dealPhotos(d.photoSeed, 1)[0];
  const title = approximate ? `${esc(d.zone)} area` : esc(d.address);
  const sub = approximate ? `${esc(d.city)}, MS` : `${esc(d.zone)} · ${d.zip}`;
  const p = dealPrice(d); const price = approximate || p == null ? '' : `<strong>${k(p)}</strong> · `;
  return `<div class="card"><div class="card-photo" style="background-image:url('${photo}')"><span class="pill" style="--c:${st.color}">${approximate ? (d.status === 'closed' ? 'Bought by RG' : 'Under agreement') : st.label}</span></div>
  <div class="card-body"><div class="card-title">${title}</div><div class="card-sub">${sub}</div>
  <div class="card-stats">${price}${opt(d.beds)} bd · ${opt(d.baths)} ba · ${opt(d.sqft, (n) => n.toLocaleString())} sqft</div>
  ${approximate && d.daysToClose ? `<div class="card-note">Closed in ${d.daysToClose} days</div>` : ''}</div></div>`;
}

/** Deterministic ~250–450 m offset so seller-facing pins never reveal an exact house. */
export function approximate(d: Deal): [number, number] {
  const h = [...d.id].reduce((a, c) => (a * 33 + c.charCodeAt(0)) >>> 0, 5381);
  const ang = (h % 360) * (Math.PI / 180), dist = 0.0025 + ((h >> 9) % 100) / 100 * 0.0017;
  return [d.lon + Math.cos(ang) * dist, d.lat + Math.sin(ang) * dist * 0.85];
}

export function createDealLayer(map: MLMap, initial: Deal[], opts: DealLayerOptions = {}) {
  const id = opts.id ?? 'deals';
  const byId = new Map<string, Deal>();
  let lastPointer = 'mouse';
  map.getCanvas().addEventListener('pointerdown', (e) => (lastPointer = e.pointerType), { passive: true });

  const toFC = (list: Deal[]): GeoJSON.FeatureCollection => ({
    type: 'FeatureCollection',
    features: list.map((d) => {
      byId.set(d.id, d);
      return { type: 'Feature', properties: { id: d.id, status: d.status, color: STATUS[d.status].color, price: dealPrice(d) == null ? '' : k(dealPrice(d)!) }, geometry: { type: 'Point', coordinates: opts.approximate ? approximate(d) : [d.lon, d.lat] } };
    }),
  });

  map.addSource(id, { type: 'geojson', data: toFC(initial), cluster: true, clusterRadius: 52, clusterMaxZoom: opts.approximate ? 12 : 13 });
  map.addLayer({ id: `${id}-cluster-halo`, type: 'circle', source: id, filter: ['has', 'point_count'],
    paint: { 'circle-color': '#4c8dff', 'circle-opacity': 0.16, 'circle-radius': ['step', ['get', 'point_count'], 24, 8, 30, 20, 38] } });
  map.addLayer({ id: `${id}-clusters`, type: 'circle', source: id, filter: ['has', 'point_count'],
    paint: { 'circle-color': '#23272f', 'circle-stroke-color': '#7aa7ff', 'circle-stroke-width': 2, 'circle-radius': ['step', ['get', 'point_count'], 16, 8, 21, 20, 27] } });
  map.addLayer({ id: `${id}-count`, type: 'symbol', source: id, filter: ['has', 'point_count'],
    layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': FONT_BOLD, 'text-size': 13, 'text-allow-overlap': true },
    paint: { 'text-color': '#ffffff' } });
  if (opts.approximate) {
    map.addLayer({ id: `${id}-area`, type: 'circle', source: id, filter: ['!', ['has', 'point_count']],
      paint: { 'circle-color': ['get', 'color'], 'circle-opacity': 0.18, 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 11, 8, 15, 70], 'circle-stroke-width': 1, 'circle-stroke-color': ['get', 'color'], 'circle-stroke-opacity': 0.5 } });
  }
  map.addLayer({ id: `${id}-halo`, type: 'circle', source: id, filter: ['==', ['get', 'id'], ''],
    paint: { 'circle-color': '#ffffff', 'circle-opacity': 0.22, 'circle-radius': 18, 'circle-blur': 0.4 } });
  map.addLayer({ id: `${id}-pins`, type: 'circle', source: id, filter: ['!', ['has', 'point_count']],
    paint: { 'circle-color': ['get', 'color'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 6, 16, 9], 'circle-stroke-color': '#15171a', 'circle-stroke-width': 2 } });
  if (!opts.approximate) {
    map.addLayer({ id: `${id}-labels`, type: 'symbol', source: id, minzoom: 14, filter: ['!', ['has', 'point_count']],
      layout: { 'text-field': ['get', 'price'], 'text-font': FONT_BOLD, 'text-size': 12, 'text-offset': [0, 1.35], 'text-anchor': 'top' },
      paint: { 'text-color': '#f1f3f6', 'text-halo-color': '#15171a', 'text-halo-width': 1.6 } });
  }
  const pinLayer = `${id}-pins`;
  const interactive = [`${id}-clusters`, pinLayer];

  let selected: string | null = null, highlighted: string | null = null;
  const applyHalo = () => {
    const ids = [selected, highlighted].filter(Boolean) as string[];
    map.setFilter(`${id}-halo`, ['in', ['get', 'id'], ['literal', ids]]);
    const on: ExpressionSpecification = ['in', ['get', 'id'], ['literal', ids]];
    map.setPaintProperty(pinLayer, 'circle-radius', ['interpolate', ['linear'], ['zoom'], 10, ['case', on, 9, 6], 16, ['case', on, 12, 9]]);
  };

  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 16, maxWidth: '290px', className: 'deal-popup' });
  const showCard = (d: Deal) => {
    popup.setLngLat(opts.approximate ? approximate(d) : [d.lon, d.lat]).setHTML((opts.cardHtml ?? ((x: Deal) => defaultCard(x, opts.approximate)))(d)).addTo(map);
  };
  const hideCard = () => popup.remove();

  map.on('click', `${id}-clusters`, async (e: MapLayerMouseEvent) => {
    const f = e.features?.[0]; if (!f || opts.suppress?.()) return;
    const zoom = await (map.getSource(id) as GeoJSONSource).getClusterExpansionZoom(f.properties!.cluster_id);
    ease(map, { center: (f.geometry as GeoJSON.Point).coordinates as [number, number], zoom: zoom + 0.4, duration: 800 });
  });
  map.on('mousemove', pinLayer, (e) => {
    if (lastPointer !== 'mouse') return;
    const d = byId.get(e.features?.[0]?.properties!.id); if (!d) return;
    map.getCanvas().style.cursor = 'pointer';
    if (highlighted !== d.id) { highlighted = d.id; applyHalo(); showCard(d); opts.onHover?.(d); }
  });
  map.on('mouseleave', pinLayer, () => { map.getCanvas().style.cursor = ''; highlighted = null; applyHalo(); hideCard(); opts.onHover?.(null); });
  map.on('mouseenter', `${id}-clusters`, () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', `${id}-clusters`, () => (map.getCanvas().style.cursor = ''));
  map.on('click', pinLayer, (e) => {
    const d = byId.get(e.features?.[0]?.properties!.id); if (!d || opts.suppress?.()) return;
    if (opts.tapShowsCard || !opts.onSelect) { showCard(d); highlighted = d.id; applyHalo(); return; }
    hideCard(); opts.onSelect(d);
  });
  map.on('click', (e) => { if (!map.queryRenderedFeatures(e.point, { layers: interactive }).length && opts.tapShowsCard) { hideCard(); highlighted = null; applyHalo(); } });

  const allLayers = () => map.getStyle().layers.filter((l) => (l as { source?: string }).source === id).map((l) => l.id);
  return {
    setDeals: (list: Deal[]) => (map.getSource(id) as GeoJSONSource).setData(toFC(list)),
    setSelected: (dealId: string | null) => { selected = dealId; applyHalo(); },
    setHighlighted: (dealId: string | null) => { highlighted = dealId; applyHalo(); },
    setVisible: (v: boolean) => { for (const l of allLayers()) map.setLayoutProperty(l, 'visibility', v ? 'visible' : 'none'); if (!v) hideCard(); },
    showCard, hideCard,
  };
}
export type DealLayer = ReturnType<typeof createDealLayer>;
