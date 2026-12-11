// Lists the RG Comp source folders in Drive (two levels: address folders and their children,
// with a file count for each "pictures" folder) into data/records/drive-index.json.
// Read-only: it never changes files or sharing.
//
//   GOOGLE_DRIVE_TOKEN=<OAuth access token with drive.metadata.readonly> node scripts/crawl-drive.mjs
//
// Then run `node scripts/match-drive.mjs && npm run data`.
import fs from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const token = process.env.GOOGLE_DRIVE_TOKEN;
if (!token) { console.error('Set GOOGLE_DRIVE_TOKEN (OAuth access token, drive.metadata.readonly scope).'); process.exit(1); }
const sources = JSON.parse(fs.readFileSync(root + 'data/records/drive-sources.json', 'utf8'));

async function list(parent) {
  const out = []; let pageToken = '';
  do {
    const q = encodeURIComponent(`'${parent}' in parents and trashed = false`);
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,mimeType)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${pageToken}` : ''}`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`Drive ${r.status} listing ${parent}: ${await r.text()}`);
    const j = await r.json(); out.push(...j.files); pageToken = j.nextPageToken ?? '';
  } while (pageToken);
  return out;
}

const index = { generatedAt: new Date().toISOString(), sources: {} };
for (const [source, { folderId }] of Object.entries(sources)) {
  const folders = (await list(folderId)).filter((f) => f.mimeType === 'application/vnd.google-apps.folder');
  for (const f of folders) {
    f.children = await list(f.id);
    for (const c of f.children) if (c.mimeType === 'application/vnd.google-apps.folder' && c.name.trim().toLowerCase() === 'pictures') c.fileCount = (await list(c.id)).length;
  }
  index.sources[source] = { folderId, folders };
  console.log(`${source}: ${folders.length} address folders`);
}
fs.writeFileSync(root + 'data/records/drive-index.json', JSON.stringify(index, null, 1) + '\n');
