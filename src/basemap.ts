import type { StyleSpecification, LayerSpecification } from 'maplibre-gl';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
export const FONT_REGULAR = ['Noto Sans Regular'];
export const FONT_BOLD = ['Noto Sans Bold'];

/** OpenFreeMap "dark" vector style, re-tuned to a charcoal palette with readable street labels. */
export async function charcoalStyle(): Promise<StyleSpecification> {
  const style: StyleSpecification = await fetch(STYLE_URL).then((r) => r.json());
  const paint = (id: string, key: string, value: unknown) => {
    const l = style.layers.find((x) => x.id === id) as (LayerSpecification & { paint?: Record<string, unknown> }) | undefined;
    if (l) (l.paint ||= {})[key] = value;
  };
  paint('background', 'background-color', '#1b1d21');
  paint('water', 'fill-color', '#121519');
  paint('landuse_residential', 'fill-color', '#202227');
  paint('landcover_wood', 'fill-color', '#1d2321');
  paint('landuse_park', 'fill-color', '#1d2421');
  paint('building', 'fill-color', '#25272c');
  // Airports: the source style draws runways pure black, which reads as a rendering glitch on charcoal.
  paint('aeroway-area', 'fill-color', '#1f2125');
  paint('aeroway-runway-casing', 'line-color', 'rgba(70,74,82,0.5)');
  paint('aeroway-runway', 'line-color', '#2a2d33');
  paint('aeroway-taxiway', 'line-color', '#26292e');
  for (const id of ['highway_minor', 'highway_path']) paint(id, 'line-color', '#33363d');
  for (const id of ['highway_major_inner', 'highway_major_subtle']) paint(id, 'line-color', '#40444c');
  for (const id of ['highway_motorway_inner', 'highway_motorway_subtle']) paint(id, 'line-color', '#4a4f59');
  for (const l of style.layers) {
    if (l.type !== 'symbol') continue;
    const p = ((l as { paint?: Record<string, unknown> }).paint ||= {});
    const isRoad = l.id.startsWith('highway_name');
    p['text-color'] = isRoad ? '#b9bfc9' : l.id.startsWith('place') ? '#d5dae2' : '#8f96a3';
    p['text-halo-color'] = '#15171a';
    p['text-halo-width'] = 1.4;
    if (isRoad) {
      const lay = ((l as { layout?: Record<string, unknown> }).layout ||= {});
      lay['text-size'] = ['interpolate', ['linear'], ['zoom'], 13, 11, 17, 14];
    }
  }
  return style;
}

/** OpenFreeMap "liberty" (light): green land cover, blue water, readable street names. */
export async function lightStyle(): Promise<StyleSpecification> {
  const style: StyleSpecification = await fetch('https://tiles.openfreemap.org/styles/liberty').then((r) => r.json());
  const paint = (id: string, key: string, value: unknown) => {
    const l = style.layers.find((x) => x.id === id) as (LayerSpecification & { paint?: Record<string, unknown> }) | undefined;
    if (l) (l.paint ||= {})[key] = value;
  };
  // Warm off-white land, muted greens and blues, softer orange roads: the zones and pins carry the colour.
  paint('background', 'background-color', '#f6f3ec');
  paint('water', 'fill-color', '#b8d2e6');
  for (const l of style.layers) {
    const p = ((l as { paint?: Record<string, unknown> }).paint ||= {});
    if (l.type === 'fill' && /park|wood|grass|forest|landcover|cemetery|pitch/.test(l.id)) { p['fill-color'] = '#dfe7d2'; p['fill-opacity'] = 0.75; }
    else if (l.type === 'fill' && /residential|landuse/.test(l.id)) p['fill-color'] = '#f1ede4';
    else if (l.type === 'fill' && l.id.startsWith('building')) { p['fill-color'] = '#e8e3d9'; delete p['fill-outline-color']; }
    else if (l.type === 'line' && /waterway|river/.test(l.id)) p['line-color'] = '#b8d2e6';
    else if (l.type === 'line' && !/casing|rail|path|bridge-casing|tunnel-casing/.test(l.id)) {
      if (/motorway|trunk/.test(l.id)) p['line-color'] = '#efc58f';
      else if (/primary|secondary|tertiary/.test(l.id)) p['line-color'] = '#f6dcb4';
    }
  }
  for (const l of style.layers) {
    if (l.type !== 'symbol' || !l.id.startsWith('highway-name')) continue;
    const p = ((l as { paint?: Record<string, unknown> }).paint ||= {});
    p['text-color'] = '#2c3038'; p['text-halo-color'] = '#ffffff'; p['text-halo-width'] = 1.5;
  }
  return style;
}
