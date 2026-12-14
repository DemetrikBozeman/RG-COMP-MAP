// Price trends for an area (neighborhood or ZIP), month by month, with three series kept apart:
//   RG closings (buy price, by close date) · offers RG logged (by date sent/recorded, with outcomes)
//   · advertised prices (Atlas / USA Property Hunters, by the date the listing was observed).
// Each point is the month's median with its sample size; undated records are counted, not plotted.
// Colors: the dataviz reference palette's first three categorical slots (validated all-pairs).
import { esc, k, type Comp, type Deal } from './data';
import type { OfferRecord } from './api';

export interface TrendInput { closings: Deal[]; offers: OfferRecord[]; listings: Comp[] }
interface Pt { month: string; median: number; n: number; detail?: string }
interface Series { id: 'closed' | 'offers' | 'advertised'; label: string; pts: Pt[]; undated: number; total: number }

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function byMonth<T>(items: T[], date: (x: T) => string | null | undefined, value: (x: T) => number | null | undefined, detail?: (xs: T[]) => string): { pts: Pt[]; undated: number; total: number } {
  const groups = new Map<string, { v: number[]; xs: T[] }>(); let undated = 0, total = 0;
  for (const x of items) {
    const v = value(x); if (v == null) continue; total++;
    const d = date(x); if (!d) { undated++; continue; }
    const m = d.slice(0, 7); const g = groups.get(m) ?? { v: [], xs: [] }; g.v.push(v); g.xs.push(x); groups.set(m, g);
  }
  return { pts: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, g]) => ({ month, median: median(g.v), n: g.v.length, detail: detail?.(g.xs) })), undated, total };
}

export function trendSeries(t: TrendInput): Series[] {
  const c = byMonth(t.closings.filter((d) => d.status === 'closed'), (d) => d.closeDate, (d) => d.contractPrice);
  const o = byMonth(t.offers, (x) => x.sentAt ?? x.createdAt, (x) => x.amount, (xs) => {
    const counts = new Map<string, number>(); for (const x of xs) counts.set(x.status, (counts.get(x.status) ?? 0) + 1);
    return [...counts].map(([s, n]) => `${n} ${s}`).join(', ');
  });
  const a = byMonth(t.listings.filter((x) => !x.dealId), (x) => x.observedDate, (x) => x.price ?? null);
  return [
    { id: 'closed', label: 'RG closings (buy price)', ...c },
    { id: 'offers', label: 'Offers logged', ...o },
    { id: 'advertised', label: 'Advertised prices', ...a },
  ];
}

const monthLabel = (m: string) => `${new Date(`${m}-15T12:00:00`).toLocaleDateString('en-US', { month: 'short' })} ’${m.slice(2, 4)}`;
/** Inline SVG chart + table view. One y-axis (dollars); x is calendar months. */
export function trendHtml(t: TrendInput, title: string) {
  const series = trendSeries(t);
  const months = [...new Set(series.flatMap((s) => s.pts.map((p) => p.month)))].sort();
  const counts = `<ul class="trend-n">${series.map((s) => `<li><span class="sw sw-${s.id}" aria-hidden="true"></span>${esc(s.label)}: <strong>${s.total}</strong> with a price${s.undated ? ` · <span class="warn">${s.undated} undated, not plotted</span>` : ''}</li>`).join('')}</ul>`;
  if (!months.length) return `<section class="trend" aria-label="${esc(title)}"><h4>${esc(title)}</h4>${counts}<p class="muted small">No dated prices yet, so there is no trend to draw. Add close dates to RG deals (Correct deal) or log offers.</p></section>`;
  const all = series.flatMap((s) => s.pts.map((p) => p.median));
  const lo = Math.min(...all), hi = Math.max(...all);
  const pad = (hi - lo) * 0.12 || Math.max(5000, hi * 0.1);
  const y0 = Math.max(0, lo - pad), y1 = hi + pad;
  const W = 360, H = 170, L = 46, R = 26, T = 12, B = 26;
  const x = (m: string) => (months.length === 1 ? L + (W - L - R) / 2 : L + (months.indexOf(m) / (months.length - 1)) * (W - L - R));
  const y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const ticks = [y0, (y0 + y1) / 2, y1];
  const svg = `<svg class="trend-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}: monthly medians by series">
    ${ticks.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="axis" x="${L - 6}" y="${(y(v) + 3).toFixed(1)}" text-anchor="end">${k(v)}</text>`).join('')}
    ${months.map((m, i) => (months.length <= 8 || i % Math.ceil(months.length / 6) === 0 ? `<text class="axis" x="${x(m).toFixed(1)}" y="${H - 8}" text-anchor="middle">${monthLabel(m)}</text>` : '')).join('')}
    ${series.map((s) => `<g class="s-${s.id}">${s.pts.length > 1 ? `<polyline fill="none" points="${s.pts.map((p) => `${x(p.month).toFixed(1)},${y(p.median).toFixed(1)}`).join(' ')}"/>` : ''}
      ${s.pts.map((p) => `<circle cx="${x(p.month).toFixed(1)}" cy="${y(p.median).toFixed(1)}" r="4.5" tabindex="0"><title>${esc(s.label)} · ${monthLabel(p.month)}: median ${k(p.median)} (n=${p.n})${p.detail ? ` · ${esc(p.detail)}` : ''}</title></circle>`).join('')}</g>`).join('')}
  </svg>`;
  const table = `<details class="trend-table"><summary>Table view</summary><table><thead><tr><th>Month</th>${series.map((s) => `<th>${esc(s.label)}</th>`).join('')}</tr></thead><tbody>
    ${months.map((m) => `<tr><td>${monthLabel(m)}</td>${series.map((s) => { const p = s.pts.find((q) => q.month === m); return `<td>${p ? `${k(p.median)} <small>n=${p.n}${p.detail ? ` · ${esc(p.detail)}` : ''}</small>` : '—'}</td>`; }).join('')}</tr>`).join('')}</tbody></table></details>`;
  return `<section class="trend" aria-label="${esc(title)}"><h4>${esc(title)}</h4>
    <div class="trend-legend">${series.map((s) => `<span><span class="sw sw-${s.id}" aria-hidden="true"></span>${esc(s.label)}</span>`).join('')}</div>
    ${svg}${counts}<p class="muted small">Each point is that month's median. Advertised prices are asking prices, not sales; offers are not closings.</p>${table}</section>`;
}
