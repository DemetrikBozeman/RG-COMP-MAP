// Reads the property-record CSVs in data/records/. Property-level columns only.
import fs from 'node:fs';

export const SOURCES = [
  { id: 'rg', file: 'rg-closings.csv', label: 'RG closings' },
  { id: 'atlas', file: 'atlas.csv', label: 'Atlas' },
  { id: 'usaph', file: 'usa-property-hunters.csv', label: 'USA Property Hunters' },
];

function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((v) => v.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some((v) => v.trim())) rows.push(row);
  const [head, ...body] = rows; const h = head.map((x) => x.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(h.map((k, i) => [k, (r[i] ?? '').trim()])));
}

export function readRecords(root) {
  const out = [];
  for (const s of SOURCES) {
    const p = `${root}data/records/${s.file}`; if (!fs.existsSync(p)) continue;
    for (const r of parseCsv(fs.readFileSync(p, 'utf8'))) if (r.address) out.push({ ...r, source: s.id });
  }
  return out;
}

export function sourceStatus(root) {
  return SOURCES.map((s) => {
    const p = `${root}data/records/${s.file}`; const has = fs.existsSync(p);
    return { id: s.id, label: s.label, loaded: has, count: has ? parseCsv(fs.readFileSync(p, 'utf8')).filter((r) => r.address).length : 0 };
  });
}
