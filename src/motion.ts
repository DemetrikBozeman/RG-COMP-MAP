import type { Map as MLMap, FlyToOptions, FitBoundsOptions, EaseToOptions, LngLatBoundsLike } from 'maplibre-gl';

const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
export const reducedMotion = () => mq.matches || document.documentElement.dataset.motion === 'reduced';

export function fly(map: MLMap, opts: FlyToOptions) {
  if (reducedMotion()) map.jumpTo({ center: opts.center, zoom: opts.zoom, bearing: opts.bearing, pitch: opts.pitch }); else map.flyTo({ speed: 1.1, curve: 1.45, essential: false, ...opts });
}
export function ease(map: MLMap, opts: EaseToOptions) {
  map.easeTo({ duration: reducedMotion() ? 0 : 650, ...opts });
}
export function fit(map: MLMap, b: LngLatBoundsLike, opts: FitBoundsOptions = {}) {
  map.fitBounds(b, { duration: reducedMotion() ? 0 : 1100, ...opts });
}
