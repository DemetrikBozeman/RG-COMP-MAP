// Seller offer proofs: a Preliminary Offer Range and a Formal Offer Letter, each shown to staff exactly as the seller
// would receive it (email or SMS) before anything is sent. Plain ESM, no dependencies.
//
// The wording below is a draft pending RG's template approval. Until RG_MAPS_OFFER_TEMPLATES_APPROVED=1 is set (and
// the channel is connected), proofs can only be saved as drafts or sent as a test to the staff member's own address.

export const TEMPLATE_VERSION = 'offer-letters-2026-12-22-draft';
export const PRELIM_NOTICE = 'This is a preliminary offer range, not a formal offer. A formal offer may change, may fall below this range, or may not be made at all, based on market conditions at the time, the home’s condition, and verified property information.';
export const AGREEMENT_NOTICE = 'This letter is not a purchase agreement. A separately signed purchase agreement will govern the transaction and may contain different terms, including inspection periods and contingencies.';
export const TIME_ZONES = [['America/Chicago', 'Central Time'], ['America/New_York', 'Eastern Time'], ['America/Denver', 'Mountain Time'], ['America/Los_Angeles', 'Pacific Time']];
export const COSTS = { rg: 'RG pays the standard closing costs.', customary: 'Each party pays its customary closing costs.' };

const bad = (message) => Object.assign(new Error(message), { status: 400 });
const s = (v, max) => (v == null ? '' : String(v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max));
const usd = (v) => `$${Math.round(v).toLocaleString('en-US')}`;
const money = (v) => { const n = Number(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) && n > 0 && n < 1e8 ? Math.round(n) : null; };
const escHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The instant of a wall-clock date and time in a time zone (DST-aware). */
export function zonedInstant(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number); const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t;
  };
  let t = guess - offsetAt(guess); t = guess - offsetAt(t);
  return new Date(t);
}
/** "Tuesday, December 29, 2026 at 5:00 PM CST (Central Time)" */
export function deadlineText(instant, tz) {
  const name = TIME_ZONES.find((z) => z[0] === tz)?.[1] ?? tz;
  const day = instant.toLocaleDateString('en-US', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = instant.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  return `${day} at ${time} (${name})`;
}
const shortDeadline = (instant, tz) => instant.toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

/** Check and normalize a proof from the form. `property` is the shared property record (address comes from it). */
export function cleanProof(b, property, nowMs = Date.now()) {
  const kind = b.kind === 'formal' ? 'formal' : b.kind === 'preliminary' ? 'preliminary' : null;
  if (!kind) throw bad('Choose Preliminary Offer Range or Formal Offer Letter.');
  const channel = b.channel === 'sms' ? 'sms' : 'email';
  const name = s(b.recipient?.name, 120); if (!name) throw bad('Enter the recipient’s name.');
  const email = s(b.recipient?.email, 200).toLowerCase(); const phoneDigits = s(b.recipient?.phone, 40).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (channel === 'email' && !/^[^@\s<>"']+@[^@\s<>"']+\.[^@\s<>"']+$/.test(email)) throw bad('Enter a valid email address for the recipient.');
  if (channel === 'sms' && !/^\d{10}$/.test(phoneDigits)) throw bad('Enter a 10-digit mobile number for the recipient.');
  const terms = { closeDays: Number.isInteger(Number(b.terms?.closeDays)) && Number(b.terms.closeDays) > 0 && Number(b.terms.closeDays) <= 365 ? Number(b.terms.closeDays) : null, costs: COSTS[b.terms?.costs] ? b.terms.costs : null, notes: s(b.terms?.notes, 500) };
  const out = { kind, channel, propertyId: property.id, address: property.address, zip: property.zip ?? null, recipient: { name, email: email || null, phone: phoneDigits ? `(${phoneDigits.slice(0, 3)}) ${phoneDigits.slice(3, 6)}-${phoneDigits.slice(6)}` : null }, terms, templateVersion: TEMPLATE_VERSION };
  if (kind === 'preliminary') {
    const low = money(b.low), high = money(b.high);
    if (low == null || high == null) throw bad('Enter the low and high ends of the preliminary range.');
    if (low > high) throw bad('The low end must not be above the high end.');
    return { ...out, low, high, amount: null, deadline: null };
  }
  const amount = money(b.amount); if (amount == null) throw bad('Enter the offer amount.');
  const date = s(b.deadline?.date, 10), time = s(b.deadline?.time, 5), tz = TIME_ZONES.some((z) => z[0] === b.deadline?.tz) ? b.deadline.tz : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time) || !tz) throw bad('Give the response deadline: date, time and time zone.');
  const at = zonedInstant(date, time, tz);
  if (Number.isNaN(at.getTime())) throw bad('The response deadline is not a valid date and time.');
  if (at.getTime() <= nowMs + 60 * 60e3) throw bad('The response deadline must be at least an hour from now.');
  return { ...out, low: null, high: null, amount, deadline: { date, time, tz, iso: at.toISOString(), text: deadlineText(at, tz) } };
}

/** Exactly what the seller receives: email (subject, text, HTML) and SMS text. */
export function renderProof(p) {
  const street = String(p.address ?? 'the property').split(',')[0];
  const first = p.recipient.name.split(/\s+/)[0];
  const termLines = [p.terms.closeDays ? `Closing in about ${p.terms.closeDays} days.` : null, p.terms.costs ? COSTS[p.terms.costs] : null, p.terms.notes || null].filter(Boolean);
  let subject, paras, sms;
  if (p.kind === 'preliminary') {
    subject = `Preliminary offer range for ${street}`;
    paras = [`Hi ${first},`, `Thank you for telling us about ${p.address}. Based on what we know so far, our preliminary offer range is ${usd(p.low)} to ${usd(p.high)}.`,
      { notice: PRELIM_NOTICE }, ...(termLines.length ? [{ list: 'What we discussed', items: termLines }] : []),
      'The next step is a walkthrough so we can confirm the home’s condition and details. Reply to this message to set a time.', 'RG Investment Group'];
    sms = `RG Investment Group: preliminary offer range for ${street}: ${usd(p.low)} to ${usd(p.high)}. Not a formal offer: a formal offer may change, fall below this range, or not be made, based on market conditions at the time, the home's condition and verified property information. Reply STOP to opt out.`;
  } else {
    const d = new Date(p.deadline.iso);
    subject = `Formal offer for ${street}: please respond by ${shortDeadline(d, p.deadline.tz)}`;
    paras = [`Hi ${first},`, `RG Investment Group offers to purchase ${p.address} for ${usd(p.amount)}.`,
      ...(termLines.length ? [{ list: 'Terms of this offer', items: termLines }] : []),
      { notice: `Response deadline: this offer expires if it is not accepted by ${p.deadline.text}.` }, { notice: AGREEMENT_NOTICE },
      'To accept or ask a question, reply to this message.', 'RG Investment Group'];
    sms = `RG Investment Group: formal offer of ${usd(p.amount)} for ${street}. Respond by ${shortDeadline(d, p.deadline.tz)} or the offer expires. This is not a purchase agreement; a separately signed purchase agreement will govern and may contain different terms, including inspection periods and contingencies. Reply STOP to opt out.`;
  }
  const text = paras.map((x) => (typeof x === 'string' ? x : x.notice ? `IMPORTANT: ${x.notice}` : `${x.list}:\n${x.items.map((i) => `- ${i}`).join('\n')}`)).join('\n\n');
  const html = paras.map((x) => (typeof x === 'string' ? `<p>${escHtml(x)}</p>` : x.notice ? `<p style="border-left:4px solid #b45309;background:#fff7ed;padding:10px 12px;margin:14px 0"><strong>Important:</strong> ${escHtml(x.notice)}</p>` : `<p><strong>${escHtml(x.list)}:</strong></p><ul>${x.items.map((i) => `<li>${escHtml(i)}</li>`).join('')}</ul>`)).join('');
  return { email: { subject, text, html }, sms: { text: sms, segments: Math.ceil(sms.length / 153) } };
}
