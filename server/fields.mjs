// Field-level access for deal records. Financial actuals (RG's assignment fee and a JV partner's share) are sent only to
// staff allowed to see them: admins, dispositions managers, approvers, and anyone listed in RG_MAPS_FINANCE_VIEWERS.
// Everyone else gets the record without those fields, in every response that carries deal records (/api/data/deals.json,
// /api/store/deals) and therefore in every export built from them. Prices (offer, contract, dispo) are not restricted:
// Acquisitions uses RG's contract and dispo prices as comp evidence.
export const FINANCIAL_FIELDS = ['assignmentFee', 'jvPartnerFee'];

/** A copy of a deal record without the financial actuals, including the values kept in its change history. */
export function redactDeal(d) {
  if (!d || typeof d !== 'object') return d;
  const out = { ...d };
  for (const f of FINANCIAL_FIELDS) if (f in out) out[f] = null;
  out.financialsRestricted = true;
  if (Array.isArray(d.history)) out.history = d.history.map((h) => (h?.data && typeof h.data === 'object' ? { ...h, data: strip(h.data) } : h));
  if (Array.isArray(d.corrections)) out.corrections = d.corrections.filter((c) => !FINANCIAL_FIELDS.includes(c?.field));
  return out;
}
function strip(obj) {
  const o = { ...obj };
  for (const f of FINANCIAL_FIELDS) delete o[f];
  for (const k of ['from', 'to', 'previous', 'facts', 'fields']) if (o[k] && typeof o[k] === 'object') o[k] = strip(o[k]);
  return o;
}

// Saved spreadsheet views: columns and filters on financial actuals (and the spread derived from them) are kept only
// for staff allowed to see financials. They are removed when such a view is saved, and again whenever it is listed,
// so a view opened after access changes never applies them.
export const RESTRICTED_VIEW_COLUMNS = ['expectedProfit', 'assignmentFee'];
export const RESTRICTED_VIEW_FILTERS = ['spread', 'assignmentFee', 'jvShare'];
/** A saved view as a person without financial access may have it. */
export function permittedView(v) {
  if (!v || typeof v !== 'object') return v;
  const out = { ...v };
  if (Array.isArray(v.columns)) out.columns = v.columns.filter((c) => !RESTRICTED_VIEW_COLUMNS.includes(c));
  if (v.widths && typeof v.widths === 'object') out.widths = Object.fromEntries(Object.entries(v.widths).filter(([k]) => !RESTRICTED_VIEW_COLUMNS.includes(k)));
  if (v.sort && RESTRICTED_VIEW_COLUMNS.includes(v.sort.col)) out.sort = null;
  const f = v.filters;
  if (f && typeof f === 'object' && f.adv && typeof f.adv === 'object') out.filters = { ...f, adv: Object.fromEntries(Object.entries(f.adv).filter(([k]) => !RESTRICTED_VIEW_FILTERS.includes(k))) };
  return out;
}
