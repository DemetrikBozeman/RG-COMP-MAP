// Restore an RG Maps recovery export into an EMPTY directory, then point a fresh app at it (RG_MAPS_DATA_DIR).
// Every checksum is verified before anything is written; a directory that already holds files is refused, so a
// restore can never overwrite a running app's records.
//
//   node scripts/restore-export.mjs --from-dir <export folder> --into <empty dir> [--pick <bundle name>|latest]
//   node scripts/restore-export.mjs --from-drive <Drive folder id> --into <empty dir>     (uses the server's Google sign-in env)
//   node scripts/restore-export.mjs --from-dir <export folder> --list
import { openDestination, restoreExport, EXPORT_PREFIX } from '../server/exports.mjs';

const args = process.argv.slice(2); const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const fromDir = opt('--from-dir'), fromDrive = opt('--from-drive'), into = opt('--into'), pick = opt('--pick') ?? 'latest';
if (!fromDir && !fromDrive) { console.error('Give --from-dir <folder> or --from-drive <folder id>.'); process.exit(2); }
const dest = openDestination(process.env, fromDir ? { dir: fromDir } : { driveFolder: fromDrive });
try {
  if (args.includes('--list')) {
    for (const f of (await dest.list(EXPORT_PREFIX)).sort((a, b) => a.name.localeCompare(b.name))) console.log(`${f.name}  ${f.bytes} bytes`);
    process.exit(0);
  }
  if (!into) { console.error('Give --into <empty directory>.'); process.exit(2); }
  const out = await restoreExport({ dest, name: pick, into });
  console.log(JSON.stringify(out, null, 1));
  console.log(`\nRestored ${out.restored} (taken ${out.createdAt}). Start a fresh app with RG_MAPS_DATA_DIR=${out.into}, check it, then switch over.`);
} catch (e) { console.error(`Restore stopped: ${e.message}`); process.exit(1); }
