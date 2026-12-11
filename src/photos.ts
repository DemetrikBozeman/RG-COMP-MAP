// Procedural, clearly-illustrative property images. Each deal carries a photoSeed so its
// gallery is stable. Swap `dealPhotos()` for real media URLs when the Dispositions media feed is wired.
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SIDING = ['#c9b79c', '#9fb2c3', '#d7d2c4', '#a7b89a', '#c4a18a', '#e2ddd3', '#8e9aa8', '#b8a07e'];
const BRICK = ['#8d4f3c', '#9b5b45', '#7d4535', '#a8705a'];
const ROOF = ['#3b3f46', '#4b4038', '#2f3540', '#5a4a3f', '#3f4a3f'];
const DOOR = ['#7a2e2e', '#2e4a7a', '#2f5a45', '#3a3a3a', '#8a6a2e'];
const SKY = [['#8fb8e8', '#d9e8f6'], ['#a9c6e6', '#eef3f8'], ['#f2c9a0', '#f8e6d2'], ['#9cc0d8', '#e4eef4']];
const WALL = ['#eae5dc', '#e3e7ea', '#efe9df', '#dfe4dc'];
const FLOOR = ['#a57a52', '#8c6a4a', '#c19a6b', '#7b6656'];
const CAB = ['#f3f1ec', '#2f3a48', '#4e6b5a', '#d9d2c4', '#6b4f3a'];
const pickFrom = <T,>(r: () => number, a: T[]) => a[Math.floor(r() * a.length)];

const svg = (body: string) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 320" preserveAspectRatio="xMidYMid slice">${body}</svg>`)}`;

function exterior(r: () => number, close = false) {
  const sky = pickFrom(r, SKY); const brick = r() < 0.4; const wall = brick ? pickFrom(r, BRICK) : pickFrom(r, SIDING);
  const roof = pickFrom(r, ROOF); const door = pickFrom(r, DOOR); const s = close ? 1.25 : 1; const ox = close ? -60 : 0; const oy = close ? -30 : 0;
  const w = 300 * s, h = 110 * s, x = 90 * s + ox, y = 150 * s + oy; const ridge = y - 70 * s;
  const garage = r() < 0.45; const porch = r() < 0.6;
  let win = '';
  const winW = 46 * s, winH = 40 * s;
  const slots = garage ? [x + 30 * s, x + 110 * s] : [x + 28 * s, x + 96 * s, x + 214 * s];
  for (const wx of slots) win += `<rect x="${wx}" y="${y + 24 * s}" width="${winW}" height="${winH}" fill="#2a3a4a" stroke="#f5f5f0" stroke-width="${4 * s}"/><line x1="${wx + winW / 2}" y1="${y + 24 * s}" x2="${wx + winW / 2}" y2="${y + 24 * s + winH}" stroke="#f5f5f0" stroke-width="${2 * s}"/>`;
  const doorX = garage ? x + 180 * s - 60 * s : x + 156 * s;
  return svg(`<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky[0]}"/><stop offset="1" stop-color="${sky[1]}"/></linearGradient></defs>
  <rect width="480" height="320" fill="url(#s)"/>
  <ellipse cx="${60 + r() * 360}" cy="${40 + r() * 30}" rx="60" ry="14" fill="#fff" opacity=".55"/>
  <rect y="${y + h - 4}" width="480" height="${320 - y - h + 4}" fill="#5f8a4a"/>
  <circle cx="${30 + r() * 30}" cy="${y + 10}" r="${55 * s}" fill="#3e6b3a"/><rect x="${38}" y="${y + 40}" width="10" height="${h}" fill="#5a4332"/>
  <circle cx="${440 - r() * 20}" cy="${y + 30}" r="${45 * s}" fill="#4a7a41"/>
  <polygon points="${x - 18 * s},${y + 2} ${x + w / 2},${ridge} ${x + w + 18 * s},${y + 2}" fill="${roof}"/>
  <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${wall}"/>
  ${brick ? Array.from({ length: 9 }, (_, i) => `<line x1="${x}" y1="${y + 12 * s * (i + 1)}" x2="${x + w}" y2="${y + 12 * s * (i + 1)}" stroke="#000" stroke-opacity=".12"/>`).join('') : Array.from({ length: 12 }, (_, i) => `<line x1="${x}" y1="${y + 9 * s * (i + 1)}" x2="${x + w}" y2="${y + 9 * s * (i + 1)}" stroke="#000" stroke-opacity=".08"/>`).join('')}
  ${win}
  <rect x="${doorX}" y="${y + 40 * s}" width="${34 * s}" height="${h - 40 * s}" fill="${door}"/><circle cx="${doorX + 27 * s}" cy="${y + 78 * s}" r="${2.5 * s}" fill="#e8d48a"/>
  ${garage ? `<rect x="${x + 196 * s}" y="${y + 34 * s}" width="${90 * s}" height="${h - 34 * s}" fill="#e9e7e1"/>${[1, 2, 3, 4].map((i) => `<line x1="${x + 196 * s}" y1="${y + 34 * s + i * 15 * s}" x2="${x + 286 * s}" y2="${y + 34 * s + i * 15 * s}" stroke="#bbb"/>`).join('')}` : ''}
  ${porch ? `<rect x="${doorX - 30 * s}" y="${y + 26 * s}" width="${94 * s}" height="${8 * s}" fill="${roof}"/><rect x="${doorX - 26 * s}" y="${y + 34 * s}" width="${5 * s}" height="${h - 34 * s}" fill="#eee"/><rect x="${doorX + 54 * s}" y="${y + 34 * s}" width="${5 * s}" height="${h - 34 * s}" fill="#eee"/>` : ''}
  <rect x="${doorX - 6 * s}" y="${y + h - 4}" width="${46 * s}" height="${320}" fill="#b9b3a6"/>`);
}
function kitchen(r: () => number) {
  const wall = pickFrom(r, WALL), cab = pickFrom(r, CAB), floor = pickFrom(r, FLOOR); const counter = r() < 0.5 ? '#e9e9e6' : '#3a3a3c';
  return svg(`<rect width="480" height="320" fill="${wall}"/><rect y="250" width="480" height="70" fill="${floor}"/>
  <rect x="30" y="40" width="250" height="80" fill="${cab}" stroke="#000" stroke-opacity=".15"/>${[0, 1, 2, 3, 4].map((i) => `<line x1="${30 + i * 50}" y1="40" x2="${30 + i * 50}" y2="120" stroke="#000" stroke-opacity=".18"/>`).join('')}
  <rect x="300" y="50" width="140" height="90" fill="#cfe3f2" stroke="#fff" stroke-width="8"/><line x1="370" y1="50" x2="370" y2="140" stroke="#fff" stroke-width="5"/>
  <rect x="20" y="170" width="440" height="14" fill="${counter}"/><rect x="20" y="184" width="440" height="66" fill="${cab}" stroke="#000" stroke-opacity=".15"/>
  ${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `<line x1="${20 + i * 55}" y1="184" x2="${20 + i * 55}" y2="250" stroke="#000" stroke-opacity=".18"/><circle cx="${45 + i * 55}" cy="200" r="2.5" fill="#888"/>`).join('')}
  <rect x="320" y="150" width="70" height="20" rx="4" fill="#bfc4c9"/><rect x="351" y="128" width="6" height="26" fill="#9aa0a6"/>
  <rect x="120" y="140" width="40" height="30" fill="#2b2f33"/>`);
}
function living(r: () => number) {
  const wall = pickFrom(r, WALL), floor = pickFrom(r, FLOOR), sofa = pickFrom(r, ['#6d7b8a', '#8a7a6a', '#4f5d4f', '#9a8f84']);
  return svg(`<rect width="480" height="320" fill="${wall}"/><rect y="240" width="480" height="80" fill="${floor}"/>
  ${Array.from({ length: 10 }, (_, i) => `<line x1="${i * 52}" y1="240" x2="${i * 52 - 40}" y2="320" stroke="#000" stroke-opacity=".12"/>`).join('')}
  <rect x="60" y="50" width="150" height="120" fill="#cfe3f2" stroke="#fff" stroke-width="10"/><line x1="135" y1="50" x2="135" y2="170" stroke="#fff" stroke-width="6"/>
  <rect x="280" y="60" width="120" height="80" fill="${pickFrom(r, ['#c8a27a', '#7a9cc8', '#9ac8a2'])}" opacity=".7" stroke="#3a3a3a" stroke-width="5"/>
  <rect x="240" y="180" width="210" height="60" rx="10" fill="${sofa}"/><rect x="240" y="160" width="210" height="34" rx="10" fill="${sofa}" opacity=".85"/>
  <rect x="90" y="215" width="110" height="12" fill="#5a4636"/><rect x="100" y="227" width="6" height="22" fill="#5a4636"/><rect x="184" y="227" width="6" height="22" fill="#5a4636"/>
  <ellipse cx="160" cy="292" rx="130" ry="18" fill="#000" opacity=".08"/>`);
}
function bath(r: () => number) {
  const wall = pickFrom(r, ['#e6eef0', '#f0ece4', '#e3e6ea']); const tile = pickFrom(r, ['#ffffff', '#dfe7ea', '#cfd6cf']);
  return svg(`<rect width="480" height="320" fill="${wall}"/>${Array.from({ length: 12 }, (_, i) => Array.from({ length: 5 }, (_, j) => `<rect x="${i * 40}" y="${200 + j * 24}" width="40" height="24" fill="${tile}" stroke="#000" stroke-opacity=".08"/>`).join('')).join('')}
  <rect x="40" y="150" width="200" height="80" rx="12" fill="#fafafa" stroke="#ccc"/><rect x="300" y="60" width="110" height="80" fill="#cfdde6" stroke="#9aa" stroke-width="5"/>
  <rect x="300" y="170" width="120" height="70" fill="${pickFrom(r, CAB)}"/><ellipse cx="360" cy="168" rx="40" ry="8" fill="#fafafa"/>`);
}
function yard(r: () => number) {
  const sky = pickFrom(r, SKY);
  return svg(`<rect width="480" height="320" fill="${sky[1]}"/><rect y="170" width="480" height="150" fill="#6a9a52"/>
  ${Array.from({ length: 14 }, (_, i) => `<rect x="${i * 36}" y="120" width="30" height="80" fill="#c8b48e" stroke="#9c8a68"/>`).join('')}
  <circle cx="380" cy="110" r="70" fill="#3f6b3a"/><rect x="372" y="150" width="14" height="80" fill="#5a4332"/>
  <rect x="60" y="210" width="120" height="70" fill="#9b8b7a" opacity=".6"/>`);
}

export function dealPhotos(seed: number, count = 5): string[] {
  const makers = [(r: () => number) => exterior(r), (r: () => number) => exterior(r, true), kitchen, living, bath, yard];
  return Array.from({ length: Math.min(count, makers.length) }, (_, i) => makers[i](rng(seed * 31 + i)));
}
export const PHOTO_CAPTIONS = ['Front exterior', 'Street view', 'Kitchen', 'Living room', 'Bathroom', 'Back yard'];
