// Import the restored original Offer Zones into the RG Maps store (rerunnable; no duplicates).
//   node scripts/import-original-zones.mjs            uses RG_MAPS_DATA_DIR or ./var
// The server also runs this import at startup, so a restart picks up a new original-zones.json.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from '../server/store.mjs';
import { importOriginalZones } from '../server/original-zones.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.resolve(process.env.RG_MAPS_DATA_DIR ?? path.join(root, 'var'));
const r = importOriginalZones(createStore(dir));
console.log(`Original Offer Zones: ${r.total} in the file · ${r.created} created · ${r.updated} updated · ${r.unchanged} unchanged${r.keptStaffBoundary ? ` · ${r.keptStaffBoundary} staff-edited boundaries kept` : ''} (${dir})`);
