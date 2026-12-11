// Links each property to its exact "pictures" folder in Drive.
//
// Drive layout: RG Comp project → <source> → <property address> → pictures
//   Atlas folders carry the full address ("1910 Deborah Street, Pearl, MS 39208").
//   USA Property Hunters folders carry the street address only.
//   RG folders carry the street address.
//
// Input:  data/records/drive-index.json  (listing of the three source folders; written by
//         scripts/crawl-drive.mjs with authorized Drive access)
// Output: data/records/drive-links.json  (private; read by build-data.mjs)
//
// A link is "verified" only when exactly one address folder matches the record (street number,
// name and unit, plus city/ZIP where the folder name has them) and that folder has a child named
// "pictures". Several equally good folders → "ambiguous" (candidates reported, no link). With no
// Drive index, every record stays "unverified" and the packet's folder IDs are kept only as
// candidates: the app shows no Drive button for them.
import fs from 'node:fs';
import { readRecords, readPackets } from './records.mjs';
import { streetMatch, normCity, normZip, propertyKey } from './normalize.mjs';

const root = new URL('..', import.meta.url).pathname;
// DRIVE_INDEX overrides the index path (used by the fixture test).
const indexPath = process.env.DRIVE_INDEX || root + 'data/records/drive-index.json';
const outPath = root + 'data/records/drive-links.json';
const SOURCE_DIRS = JSON.parse(fs.readFileSync(root + 'data/records/drive-sources.json', 'utf8'));

/** "1910 Deborah Street, Pearl, MS 39208" → { street, city, zip } (city / zip blank when absent). */
function parseFolderName(name) {
  const parts = String(name).split(',').map((s) => s.trim()).filter(Boolean);
  const zip = normZip(parts.at(-1));
  const city = parts.length >= 2 ? parts[1].replace(/\b(MS|Mississippi)\b.*$/i, '').trim() : '';
  return { street: parts[0] ?? '', city, zip };
}

export function matchRecord(rec, folders) {
  const scored = [];
  for (const f of folders) {
    const fn = parseFolderName(f.name);
    const m = streetMatch(rec.street, fn.street);
    if (!m) continue;
    if (fn.city && rec.city && normCity(fn.city) !== normCity(rec.city)) continue;
    if (fn.zip && rec.zip && fn.zip !== rec.zip) { scored.push({ f, m: 'loose', zipConflict: true }); continue; }
    scored.push({ f, m });
  }
  const best = scored.filter((s) => s.m === 'exact').length ? scored.filter((s) => s.m === 'exact') : scored;
  if (!best.length) return { status: 'unmatched' };
  if (best.length > 1) return { status: 'ambiguous', candidates: best.map((s) => ({ name: s.f.name, id: s.f.id })) };
  const { f } = best[0];
  const pics = (f.children ?? []).filter((c) => c.mimeType === 'application/vnd.google-apps.folder' && c.name.trim().toLowerCase() === 'pictures');
  if (pics.length !== 1) return { status: pics.length ? 'ambiguous' : 'no-pictures-folder', addressFolderId: f.id, folderName: f.name, candidates: pics.map((p) => ({ name: `${f.name}/pictures`, id: p.id })) };
  return {
    status: 'verified', folderName: f.name, addressFolderId: f.id, picturesFolderId: pics[0].id,
    picturesUrl: `https://drive.google.com/drive/folders/${pics[0].id}`, fileCount: pics[0].fileCount ?? null, empty: pics[0].fileCount === 0,
    ...(best[0].zipConflict ? { note: 'Folder ZIP differs from the record ZIP' } : {}),
  };
}

export function buildLinks(index) {
  const packets = readPackets(root);
  const recs = [
    ...[...packets.records.values()].map((r) => ({ id: r.id, source: r.source, street: r.street, city: r.city, zip: r.zip, candidate: [...r.observations.values()].at(-1).driveCandidate })),
    ...readRecords(root).map((r) => {
      const obs = [...(packets.rgObservations.get(propertyKey(r.address, r.city)) ?? new Map()).values()];
      return { id: `rg:${r.address}`, source: 'rg', street: r.address, city: r.city, zip: r.zip, candidate: obs.at(-1)?.driveCandidate ?? null };
    }),
  ];
  const links = {}; const used = new Set();
  for (const r of recs) {
    const folders = index?.sources?.[r.source]?.folders;
    if (!folders) { links[r.id] = { status: 'unverified', source: r.source, candidatePicturesFolderId: r.candidate?.picturesFolderId ?? null, candidateAddressFolderId: r.candidate?.addressFolderId ?? null }; continue; }
    const m = matchRecord(r, folders);
    if (m.addressFolderId) used.add(m.addressFolderId);
    if (m.status === 'verified' && r.candidate?.picturesFolderId && r.candidate.picturesFolderId !== m.picturesFolderId) m.packetLinkDiffers = r.candidate.picturesFolderId;
    links[r.id] = { source: r.source, ...m };
  }
  const extras = {};
  for (const [s, v] of Object.entries(index?.sources ?? {})) extras[s] = (v.folders ?? []).filter((f) => !used.has(f.id)).map((f) => ({ name: f.name, id: f.id, hasPictures: (f.children ?? []).some((c) => c.name.trim().toLowerCase() === 'pictures') }));
  return { indexAvailable: !!index, indexGeneratedAt: index?.generatedAt ?? null, sourceFolders: SOURCE_DIRS, links, extras };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const index = fs.existsSync(indexPath) ? JSON.parse(fs.readFileSync(indexPath, 'utf8')) : null;
  const out = buildLinks(index);
  fs.writeFileSync(outPath, JSON.stringify(out, null, 1) + '\n');
  const tally = {};
  for (const l of Object.values(out.links)) tally[`${l.source}:${l.status}`] = (tally[`${l.source}:${l.status}`] ?? 0) + 1;
  console.log(index ? `Drive index from ${index.generatedAt}` : 'No Drive index (data/records/drive-index.json): all links stay unverified. Run scripts/crawl-drive.mjs with Drive access.');
  console.log(tally, Object.fromEntries(Object.entries(out.extras).map(([k, v]) => [k, v.map((x) => x.name)])));
}
