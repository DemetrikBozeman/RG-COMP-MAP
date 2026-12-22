// Restored original Offer Zones: the smaller areas from the original RG offer map, imported as
// neighborhood candidates so staff can review and adjust each boundary before it is approved.
//
// Source: data/records/workbook/original-zones.json (traced from the original screenshot and aligned
// to roads; see the file's source and georeference notes). The import is idempotent:
//   - Each zone has a stable id (OZ-<key>). A missing record is created as a candidate.
//   - A record staff have not edited gets the latest traced boundary and reference metadata.
//   - A boundary staff have edited, a rename, a status change and history are never overwritten;
//     only the original reference details are refreshed.
// Run from the server at startup, or by hand: node scripts/import-original-zones.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ORIGINAL_ZONES_FILE = path.join(root, 'data', 'records', 'workbook', 'original-zones.json');
const ZONES_GEO = path.join(root, 'public', 'data', 'zones.geojson');

function inRing(x, y, ring) {
  let ins = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; }
  return ins;
}
/** Parent ZIP zone: the ZIP polygon holding most of the boundary's corners and its centre. */
function parentZip(polygon, zonesGeo) {
  if (!zonesGeo) return null;
  const pts = [...polygon, polygon.reduce((s, p) => [s[0] + p[0] / polygon.length, s[1] + p[1] / polygon.length], [0, 0])];
  const tally = new Map();
  for (const [x, y] of pts) for (const f of zonesGeo.features) {
    const g = f.geometry; const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    if (polys.some((poly) => inRing(x, y, poly[0]) && !poly.slice(1).some((h) => inRing(x, y, h)))) { const z = String(f.properties?.zip ?? f.id); tally.set(z, (tally.get(z) ?? 0) + 1); break; }
  }
  return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function loadOriginalZones(file = ORIGINAL_ZONES_FILE) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** Import or refresh the restored zones. Returns counts; writes only records that change. */
export function importOriginalZones(store, { file = ORIGINAL_ZONES_FILE, by = 'import:original-zones', at = new Date().toISOString() } = {}) {
  const doc = loadOriginalZones(file);
  const out = { created: 0, updated: 0, unchanged: 0, keptStaffBoundary: 0, total: 0 };
  if (!doc) return out;
  const zonesGeo = fs.existsSync(ZONES_GEO) ? JSON.parse(fs.readFileSync(ZONES_GEO, 'utf8')) : null;
  const source = `Original RG offer map (screenshot), traced and aligned to roads, ${doc.georeference?.accuracy ?? ''}`.trim();
  for (const z of doc.zones) {
    out.total++;
    const meta = { original: z.original, trace: { method: z.trace.method, detail: z.trace.detail, touchesFrameEdge: z.trace.touchesFrameEdge }, importVersion: doc.version };
    const zip = parentZip(z.polygon, zonesGeo);
    const prev = store.get('neighborhoods', z.id);
    if (!prev) {
      store.put('neighborhoods', {
        id: z.id, name: z.name, zip, polygon: z.polygon, status: 'candidate', boundarySource: source, boundaryVersion: doc.version,
        boundaryReview: 'needs-review', importedPolygon: z.polygon, reviewedBy: null, createdAt: at, createdBy: by, updatedAt: at, ...meta,
        history: [{ at, by, action: 'import', note: `Restored from the original offer map (${z.trace.method}). Needs boundary review.` }],
      }, by, 'import');
      out.created++; continue;
    }
    // Staff edits win: a boundary that no longer matches what was imported is kept as is.
    const staffEdited = prev.importedPolygon && !same(prev.polygon, prev.importedPolygon);
    const next = { ...prev, ...meta };
    // The parent ZIP follows the traced boundary until staff edit it.
    if (zip && (!prev.zip || !staffEdited)) next.zip = zip;
    if (!staffEdited && !same(prev.polygon, z.polygon)) { next.polygon = z.polygon; next.importedPolygon = z.polygon; next.boundaryVersion = doc.version; }
    if (staffEdited) out.keptStaffBoundary++;
    const changed = !same({ ...next, history: null, updatedAt: null }, { ...prev, history: null, updatedAt: null });
    if (!changed) { out.unchanged++; continue; }
    next.updatedAt = at;
    next.history = [...(prev.history ?? []), { at, by, action: 'reimport', note: staffEdited ? 'Reference details refreshed; staff-edited boundary kept.' : 'Reference details and traced boundary refreshed.' }];
    store.put('neighborhoods', next, by, 'reimport');
    out.updated++;
  }
  return out;
}
