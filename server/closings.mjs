// Closed-deal intake rules shared by the server (authoritative) and the closing form (same messages inline).
// Plain functions, no I/O. Dates are calendar dates (YYYY-MM-DD); Days to Close counts calendar days.

export const CLASSIFICATIONS = { standard: 'Standard', jv: 'JV' };
/** Default choices for the two lessons dropdowns; an admin can change them (store setting "closing-options"). */
export const DEFAULT_OPTIONS = {
  worked: ['Fast, reliable close', 'Accurate repair estimate', 'Strong buyer demand', 'Good seller rapport', 'Priced right for the zone', 'Clean title', 'Partner brought the buyer'],
  differently: ['Get repair bids earlier', 'Order title sooner', 'Market to buyers sooner', 'Tighter contract terms', 'Verify occupancy earlier', 'Better photos at walkthrough', 'Nothing major'],
};
export const OTHER = 'Other';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dayNum = (ymd) => { const [y, m, d] = ymd.split('-').map(Number); const t = Date.UTC(y, m - 1, d); const back = new Date(t); return back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d ? t / 864e5 : null; };
export const validDate = (v) => typeof v === 'string' && ISO.test(v) && dayNum(v) != null;
/** Calendar days from contract to close; a same-day close is 0. null when a date is missing, invalid, or out of order. */
export function daysToClose(contractDate, closeDate) {
  if (!validDate(contractDate) || !validDate(closeDate)) return null;
  const n = dayNum(closeDate) - dayNum(contractDate);
  return n >= 0 ? n : null;
}
/** Why a closed record is left out of the Days to Close KPI (null when it counts). */
export function kpiExclusion(rec) {
  if ((rec.status ?? 'closed') !== 'closed') return 'not closed';
  if (!validDate(rec.contractDate) && !validDate(rec.closeDate)) return 'contract and close dates not recorded';
  if (!validDate(rec.contractDate)) return 'contract date not recorded';
  if (!validDate(rec.closeDate)) return 'close date not recorded';
  if (daysToClose(rec.contractDate, rec.closeDate) == null) return 'close date is before the contract date';
  return null;
}

const blank = (v) => v == null || (typeof v === 'string' && !v.trim()) || (typeof v === 'number' && !Number.isFinite(v));
const nonNeg = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
/** A lesson answer: { choice, other }. "Other" needs its own explanation. */
export function lessonText(v) {
  if (!v || typeof v !== 'object') return typeof v === 'string' && v.trim() ? v.trim() : null;
  if (!v.choice) return null;
  return v.choice === OTHER ? (String(v.other ?? '').trim() || null) : String(v.choice);
}

/**
 * Field-by-field check of a complete closing record. Returns { field: reason } for every problem
 * (empty object = valid). Field names match the closing form's inputs.
 *   r: { address, lon, lat, propertyType, beds, baths, sqft, tier, contractDate, closeDate, contractPrice, dispoPrice,
 *        assignmentFee, leadSource, evidence, photoCount, worked{choice,other}, differently{choice,other},
 *        classification, jvPartner{contactId|create{name,email,phone}}, jvPartnerFee }
 */
export function closingProblems(r, opts = {}) {
  const e = {};
  const options = opts.options ?? DEFAULT_OPTIONS;
  if (blank(r.address)) e.address = 'Enter the property address.';
  else if (r.lon == null || r.lat == null) e.address = 'Choose the matching address so the closing has a map location.';
  if (blank(r.propertyType)) e.propertyType = 'Choose the property type.';
  if (blank(r.beds)) e.beds = 'Enter the number of bedrooms.'; else if (!nonNeg(r.beds) || r.beds > 30) e.beds = 'Bedrooms must be a number from 0 to 30.';
  if (blank(r.baths)) e.baths = 'Enter the number of bathrooms.'; else if (!nonNeg(r.baths) || r.baths > 20) e.baths = 'Bathrooms must be a number from 0 to 20.';
  if (blank(r.sqft)) e.sqft = 'Enter the finished square footage.'; else if (!nonNeg(r.sqft) || r.sqft < 100 || r.sqft > 20000) e.sqft = 'Square footage must be between 100 and 20,000.';
  if (!['light', 'medium', 'heavy'].includes(r.tier)) e.tier = 'Choose the rehab level (light, medium or heavy).';
  if (blank(r.contractDate)) e.contractDate = 'Enter the contract date.'; else if (!validDate(r.contractDate)) e.contractDate = 'Enter a real calendar date.';
  if (blank(r.closeDate)) e.closeDate = 'Enter the closing date.'; else if (!validDate(r.closeDate)) e.closeDate = 'Enter a real calendar date.';
  else if (validDate(r.contractDate) && daysToClose(r.contractDate, r.closeDate) == null) e.closeDate = 'The closing date cannot be earlier than the contract date.';
  if (blank(r.contractPrice)) e.contractPrice = 'Enter the RG contract (purchase) price.'; else if (!nonNeg(r.contractPrice) || r.contractPrice === 0) e.contractPrice = 'The contract price must be more than $0.';
  if (blank(r.dispoPrice)) e.dispoPrice = 'Enter the final dispo (sold) price.'; else if (!nonNeg(r.dispoPrice) || r.dispoPrice === 0) e.dispoPrice = 'The dispo price must be more than $0.';
  if (blank(r.assignmentFee)) e.assignmentFee = 'Enter the total assignment fee (enter 0 if there was none).'; else if (!nonNeg(r.assignmentFee)) e.assignmentFee = 'The assignment fee cannot be negative.';
  if (blank(r.leadSource)) e.leadSource = 'Choose the lead source.';
  if (blank(r.evidence)) e.evidence = 'Name the closing evidence (e.g. settlement statement, title company email).';
  if (!(r.photoCount > 0)) e.photos = 'Add at least one photo of the property (or keep one already on file).';
  for (const [k, list] of [['worked', options.worked], ['differently', options.differently]]) {
    const v = r[k];
    const label = k === 'worked' ? 'what worked' : 'what you would do differently';
    if (!v?.choice) e[k] = `Choose ${label}.`;
    else if (v.choice === OTHER) { if (blank(v.other)) e[`${k}Other`] = 'Explain “Other”.'; }
    else if (!list.includes(v.choice) && !v.legacy) e[k] = 'Choose one of the listed answers, or Other.';
  }
  if (!Object.keys(CLASSIFICATIONS).includes(r.classification)) e.classification = 'Choose Standard or JV.';
  if (r.classification === 'jv') {
    const p = r.jvPartner;
    if (!p || (!p.contactId && !p.create)) e.jvPartner = 'A JV closing needs its partner: search the CRM contacts or create the partner.';
    else if (p.create && blank(p.create.name)) e.jvPartner = 'Enter the new partner’s name.';
    else if (p.create && blank(p.create.email) && blank(p.create.phone)) e.jvPartner = 'Enter the new partner’s email or phone.';
    else if (p.create && !blank(p.create.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.create.email)) e.jvPartner = 'Enter a valid email for the partner.';
    if (blank(r.jvPartnerFee)) e.jvPartnerFee = 'Enter the partner’s share in dollars (enter 0 if none).'; else if (!nonNeg(r.jvPartnerFee)) e.jvPartnerFee = 'The partner’s share cannot be negative.';
    else if (nonNeg(r.assignmentFee) && r.jvPartnerFee > r.assignmentFee) e.jvPartnerFee = 'The partner’s share cannot be more than the total assignment fee being split.';
  }
  return e;
}

/** The order fields appear in the form (the first problem in this order gets focus). */
export const FIELD_ORDER = ['address', 'propertyType', 'beds', 'baths', 'sqft', 'tier', 'classification', 'leadSource', 'contractDate', 'closeDate', 'contractPrice', 'dispoPrice', 'assignmentFee', 'jvPartner', 'jvPartnerFee', 'photos', 'worked', 'workedOther', 'differently', 'differentlyOther', 'evidence'];

/** The closing form's steps, in order (JV only for a JV deal), and the step each field is entered on. */
export const STEPS = ['property', 'closing', 'jv', 'photos', 'review'];
export const STEP_OF = { address: 'property', propertyType: 'property', beds: 'property', baths: 'property', sqft: 'property', tier: 'property', classification: 'closing', leadSource: 'closing', contractDate: 'closing', closeDate: 'closing', contractPrice: 'closing', dispoPrice: 'closing', assignmentFee: 'closing', jvPartner: 'jv', jvPartnerFee: 'jv', photos: 'photos', worked: 'photos', workedOther: 'photos', differently: 'photos', differentlyOther: 'photos', evidence: 'photos', confirmAck: 'review' };
