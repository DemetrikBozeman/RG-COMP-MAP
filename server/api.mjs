// Staff API for RG Maps work records. Every route here requires a signed-in user except
// /api/hooks/* (shared secret) and /api/public/proof/* (published seller-proof maps only).
// Writes must be JSON with the X-RG-Request header (blocks cross-site form posts).
import crypto from 'node:crypto';
import { emailStatus, sendEmail, emailDeliveryStatus, crmStatus, searchContacts, sheetStatus, syncSheetRow } from './integrations.mjs';

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' };
const now = () => new Date().toISOString();
const err = (status, message) => Object.assign(new Error(message), { status });
const str = (v, max = 2000) => (v == null ? null : String(v).slice(0, max));
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const PRIVATE_LINK = /(drive|docs)\.google\.com/i;

export const OFFER_STATUSES = ['recorded', 'sent', 'countered', 'accepted', 'declined', 'withdrawn', 'closed'];
const TIERS = ['light', 'medium', 'heavy'];
/** Facts a verification vouches for; changing one sends the closing back for re-verification. */
const VERIFY_FIELDS = ['status', 'contractPrice', 'dispoPrice', 'assignmentFee', 'closeDate', 'address', 'lon', 'lat'];
const OVERRIDE_FIELDS = ['beds', 'baths', 'sqft', 'propertyType', 'yearBuilt', 'condition', 'conditionNotes', 'rehab', 'zip', 'notes'];

async function readJson(req, limit) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw err(413, 'Request too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw err(400, 'Body must be JSON'); }
}
function withHistory(rec, by, action, data = {}, note = null) {
  return { ...rec, history: [...(rec.history ?? []), { at: now(), by, action, ...(Object.keys(data).length ? { data } : {}), ...(note ? { note } : {}) }] };
}
const summary = (r, sends) => {
  const mine = sends.filter((s) => s.reportId === r.id).sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
  return {
    id: r.id, family: r.family, version: r.version, parentId: r.parentId ?? null, createdAt: r.createdAt, createdBy: r.createdBy,
    title: r.title, address: r.subject?.label ?? null, zip: r.subject?.zip ?? null, compCount: r.snapshot?.rows?.length ?? 0, gaps: r.gaps?.length ?? 0,
    email: mine[0] ? { status: mine[0].status, to: mine[0].to, at: mine[0].attemptedAt, count: mine.length } : null,
  };
};

export function createApi({ store, isApprover, hookSecret, funnelUrl }) {
  const send = (res, status, body) => { res.writeHead(status, { ...JSON_HEADERS, 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' }); res.end(JSON.stringify(body)); };
  const needApprover = (user) => { if (!isApprover(user.email)) throw err(403, 'Only an approver can do this. Approvers are listed in RG_MAPS_APPROVERS on the server.'); };

  async function syncRow(col, rec) {
    const row = col === 'offers'
      ? { ID: rec.id, Kind: 'Offer sent', Source: rec.source, Status: rec.status, Amount: rec.amount, Address: rec.address, ZIP: rec.zip, 'Lead / CRM ref': rec.leadRef ?? '', Created: rec.createdAt, Updated: rec.updatedAt, By: rec.createdBy }
      : { ID: rec.id, Kind: 'Estimate', Source: rec.source, Status: rec.status, Low: rec.result?.low ?? '', High: rec.result?.high ?? '', Address: rec.subject?.address ?? '', ZIP: rec.subject?.zip ?? '', 'Funnel / page': [rec.funnel, rec.page].filter(Boolean).join(' / '), 'Lead / CRM ref': rec.leadRef ?? '', Created: rec.createdAt, Updated: rec.updatedAt ?? rec.createdAt, By: rec.createdBy };
    const r = await syncSheetRow(store.dir, row);
    return store.put(col, { ...rec, sync: { ...r, at: now() } }, 'sheet-sync', 'sync');
  }

  // ---------------------------------------------------------------- shared upserts (UI + webhooks)
  function upsertOffer(input, by, source) {
    const id = str(input.offerId ?? input.id, 120) || store.newId('OFR');
    if (!store.validId(id)) throw err(400, 'offerId may use letters, digits, . _ : -');
    const status = String(input.status ?? 'recorded').toLowerCase();
    if (!OFFER_STATUSES.includes(status)) throw err(400, `status must be one of ${OFFER_STATUSES.join(', ')}`);
    const amount = num(input.amount);
    const prev = store.get('offers', id);
    if (prev) {
      // Links (deal, property, lead) can be added without a status change; the original amount is never overwritten.
      const links = Object.fromEntries(['dealId', 'propertyId', 'leadRef', 'reportId'].map((f) => [f, str(input[f], 120)]).filter(([f, v]) => v != null && v !== prev[f]));
      const statusChange = prev.status !== status || (amount != null && prev.amount !== amount);
      // Idempotent: a repeat of the current status, amount and links changes nothing.
      if (!statusChange && !Object.keys(links).length) return { rec: prev, changed: false };
      let rec = { ...prev, ...links, updatedAt: now() };
      if (statusChange) rec = withHistory({ ...rec, status, amount: amount ?? prev.amount, sentAt: prev.sentAt ?? (status === 'sent' ? now() : null) }, by, 'status', { from: prev.status, to: status, amount: amount ?? prev.amount, previousAmount: prev.amount }, str(input.note, 500));
      if (Object.keys(links).length) rec = withHistory(rec, by, 'link', links, statusChange ? null : str(input.note, 500));
      return { rec: store.put('offers', rec, by, statusChange ? 'status' : 'link'), changed: true };
    }
    const lon = num(input.lon), lat = num(input.lat);
    const rec = withHistory({
      id, source, status, amount, originalAmount: amount, address: str(input.address, 200), city: str(input.city, 80), zip: str(input.zip, 10),
      lon, lat, zone: str(input.zone, 80), propertyType: str(input.propertyType, 40), beds: num(input.beds), baths: num(input.baths), sqft: num(input.sqft), tier: TIERS.includes(input.tier) ? input.tier : null,
      dealId: str(input.dealId, 80), propertyId: str(input.propertyId, 80), reportId: str(input.reportId, 80), estimateId: str(input.estimateId, 80), leadRef: str(input.leadRef, 120),
      emailStatus: str(input.emailStatus, 40), sendId: str(input.sendId, 80),
      sentAt: str(input.sentAt, 40) ?? (status === 'recorded' ? null : now()), createdAt: now(), updatedAt: now(), createdBy: by,
    }, by, 'create', { status, amount }, str(input.note, 500));
    return { rec: store.insert('offers', rec, by), changed: true };
  }
  function upsertDeal(input, by, source) {
    const id = str(input.transactionId ?? input.id, 120);
    if (!id || !store.validId(id)) throw err(400, 'transactionId is required (letters, digits, . _ : -)');
    const fields = {
      address: str(input.address, 200), city: str(input.city, 80), zip: str(input.zip, 10), lon: num(input.lon), lat: num(input.lat),
      status: ['closed', 'active', 'fell_through', 'under_contract', 'marketing', 'assigned', 'offer_made'].includes(input.status) ? input.status : undefined,
      originalOffer: num(input.originalOffer), counterOffers: Array.isArray(input.counterOffers) ? input.counterOffers.map(num).filter((x) => x != null) : undefined,
      contractPrice: num(input.contractPrice), dispoPrice: num(input.dispoPrice), assignmentFee: num(input.assignmentFee), closeDate: str(input.closeDate, 20), contractDate: str(input.contractDate, 20),
      tier: TIERS.includes(input.tier) ? input.tier : undefined, condition: str(input.condition, 200), propertyType: str(input.propertyType, 40), beds: num(input.beds), baths: num(input.baths), sqft: num(input.sqft),
      leadSource: str(input.leadSource, 80), transactionSource: str(input.transactionSource, 80), whyItWorked: str(input.whyItWorked, 2000), doDifferently: str(input.doDifferently, 2000),
      dealId: str(input.dealId, 40), propertyId: str(input.propertyId, 80),
    };
    // "verified" is never taken from the request: only an approver verifies a closing (POST /api/deals/:id/verify).
    for (const [k, v] of Object.entries(fields)) if (v === undefined || v === null) delete fields[k];
    if (fields.closeDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.closeDate)) throw err(400, 'closeDate must be YYYY-MM-DD');
    if (fields.contractDate && !/^\d{4}-\d{2}-\d{2}$/.test(fields.contractDate)) throw err(400, 'contractDate must be YYYY-MM-DD');
    const prev = store.get('deals', id);
    if (prev) {
      const changes = Object.fromEntries(Object.entries(fields).filter(([k, v]) => JSON.stringify(prev[k]) !== JSON.stringify(v)));
      if (!Object.keys(changes).length) return { rec: prev, changed: false };
      // Keep what each field was, so a correction never loses the original value.
      const before = input.previous && typeof input.previous === 'object' ? input.previous : {};
      const fromTo = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, { from: prev[k] ?? before[k] ?? null, to: v }]));
      let rec = withHistory({ ...prev, ...changes, updatedAt: now() }, by, 'update', fromTo, str(input.note, 500));
      if (prev.verified && Object.keys(changes).some((k) => VERIFY_FIELDS.includes(k))) rec = withHistory({ ...rec, verified: false, verifiedBy: null, verifiedAt: null }, by, 'unverify', {}, 'Closing facts changed after verification; needs re-verification.');
      return { rec: store.put('deals', rec, by, 'update'), changed: true };
    }
    if (!fields.address && !fields.dealId) throw err(400, 'A new transaction needs an address, or the RG deal ID (dealId) it updates');
    if (fields.address && !fields.dealId && (fields.lon == null || fields.lat == null)) throw err(400, 'A new transaction needs a map location (lon and lat): place it on the map or look up the address');
    // A first correction to a deal-sheet deal records what the deal sheet said (sent by the client) as "from".
    const prevVals = input.previous && typeof input.previous === 'object' ? input.previous : null;
    const created = prevVals ? Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, k in prevVals ? { from: prevVals[k] ?? null, to: v } : v])) : fields;
    return { rec: store.insert('deals', withHistory({ id, source, status: 'closed', ...fields, verified: false, createdAt: now(), updatedAt: now(), createdBy: by }, by, fields.dealId && !fields.address ? 'correct' : 'create', created, str(input.note, 500)), by), changed: true };
  }
  function insertEstimate(input, by, source) {
    const id = str(input.estimateId ?? input.id, 120) || store.newId('EST');
    if (!store.validId(id)) throw err(400, 'invalid estimateId');
    const prev = store.get('estimates', id);
    if (prev) return { rec: prev, changed: false };
    const rec = {
      id, source, status: input.status === 'needs-review' ? 'needs-review' : 'logged', createdAt: str(input.createdAt, 40) ?? now(), createdBy: by,
      subject: input.subject && typeof input.subject === 'object' ? JSON.parse(JSON.stringify(input.subject).slice(0, 20000)) : null,
      inputs: input.inputs ?? null, missing: Array.isArray(input.missing) ? input.missing.slice(0, 40).map((x) => str(x, 200)) : [], rules: input.rules ?? null,
      result: input.result ?? null, confidence: input.confidence ?? null, reviewReasons: Array.isArray(input.reviewReasons) ? input.reviewReasons.map((x) => str(x, 300)) : [],
      funnel: str(input.funnel, 120), page: str(input.page, 300), leadRef: str(input.leadRef, 120),
    };
    return { rec: store.insert('estimates', rec, by), changed: true };
  }

  // ---------------------------------------------------------------- routes
  return async function handle(req, res, url, user) {
    const p = url.pathname;
    if (!p.startsWith('/api/') || p.startsWith('/api/data/') || p === '/api/session' || p === '/api/geocode') return false;
    try {
      // Webhooks: Dispo closing records, offers sent, website estimates. Shared secret, idempotent by id.
      if (p.startsWith('/api/hooks/')) {
        if (req.method !== 'POST') throw err(405, 'POST only');
        const got = String(req.headers['x-rg-hook-secret'] ?? '');
        if (!hookSecret || got.length !== hookSecret.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(hookSecret))) throw err(401, 'Bad or missing X-RG-Hook-Secret');
        const body = await readJson(req, 64 * 1024);
        const kind = p.slice('/api/hooks/'.length);
        const by = `hook:${kind}`;
        let out;
        if (kind === 'dispo-closing') out = upsertDeal({ ...body, status: body.status ?? 'closed' }, by, 'dispo-hook');
        else if (kind === 'offer') out = upsertOffer(body, by, str(body.source, 40) ?? 'offer-hook');
        else if (kind === 'estimate') out = insertEstimate(body, by, 'website');
        else throw err(404, 'Unknown hook');
        if (out.changed && (kind === 'offer' || kind === 'estimate')) out.rec = await syncRow(kind === 'offer' ? 'offers' : 'estimates', out.rec);
        return send(res, out.changed ? 200 : 208, { id: out.rec.id, changed: out.changed }), true;
      }
      // Published seller-proof maps: public, allow-listed fields only.
      if (p.startsWith('/api/public/proof/')) {
        const m = store.get('proofmaps', decodeURIComponent(p.slice('/api/public/proof/'.length)));
        if (!m || !m.published) throw err(404, 'Not found');
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' });
        res.end(JSON.stringify(m.published)); return true;
      }

      if (!user) throw err(401, 'sign-in required');
      if (req.method !== 'GET') {
        if (req.headers['x-rg-request'] !== '1') throw err(403, 'Missing X-RG-Request header');
        const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) throw err(403, 'Bad origin');
      }
      const by = user.email;
      const parts = p.split('/').filter(Boolean).slice(1).map(decodeURIComponent); // after "api"
      const [a, id, action] = parts;

      if (a === 'config' && req.method === 'GET') {
        return send(res, 200, { user: user.email, approver: isApprover(user.email), store: { durable: store.durable }, email: emailStatus(), crm: crmStatus(), sheet: sheetStatus(), hooks: { configured: !!hookSecret }, funnelUrl: funnelUrl || null }), true;
      }
      if (a === 'store' && req.method === 'GET') { // read-only listing for the client
        const allowed = ['ranges', 'locations', 'overrides', 'properties', 'deals', 'offers', 'estimates', 'neighborhoods', 'proofmaps'];
        if (!allowed.includes(id)) throw err(404, 'Not found');
        return send(res, 200, store.list(id)), true;
      }

      // ---- reports: immutable versions
      if (a === 'reports') {
        if (req.method === 'GET' && !id) {
          const q = (url.searchParams.get('q') ?? '').toLowerCase(), byQ = (url.searchParams.get('by') ?? '').toLowerCase();
          const from = url.searchParams.get('from'), to = url.searchParams.get('to'), em = url.searchParams.get('email');
          const sends = store.list('sends');
          let list = store.list('reports').map((r) => summary(r, sends));
          if (q) list = list.filter((r) => `${r.address} ${r.zip} ${r.title}`.toLowerCase().includes(q));
          if (byQ) list = list.filter((r) => r.createdBy.toLowerCase().includes(byQ));
          if (from) list = list.filter((r) => r.createdAt.slice(0, 10) >= from);
          if (to) list = list.filter((r) => r.createdAt.slice(0, 10) <= to);
          if (em === 'none') list = list.filter((r) => !r.email); else if (em) list = list.filter((r) => r.email?.status === em);
          return send(res, 200, list.sort((x, y) => y.createdAt.localeCompare(x.createdAt))), true;
        }
        if (req.method === 'GET' && id) {
          const r = store.get('reports', id); if (!r) throw err(404, 'Report not found');
          const fam = store.list('reports').filter((x) => x.family === r.family).map((x) => ({ id: x.id, version: x.version, createdAt: x.createdAt, createdBy: x.createdBy }));
          return send(res, 200, { ...r, versions: fam.sort((x, y) => x.version - y.version), sends: store.list('sends').filter((s) => s.reportId === id).sort((x, y) => y.attemptedAt.localeCompare(x.attemptedAt)) }), true;
        }
        if (req.method === 'POST' && !id) {
          const b = await readJson(req, 8 * 1024 * 1024);
          if (!b.snapshot || !Array.isArray(b.snapshot.rows) || !b.snapshot.rows.length) throw err(400, 'A report needs at least one selected comp');
          if (typeof b.external?.html !== 'string' || PRIVATE_LINK.test(b.external.html)) throw err(400, 'External report content is missing or contains a private Drive link');
          const parent = b.parentId ? store.get('reports', String(b.parentId)) : null;
          if (b.parentId && !parent) throw err(400, 'Parent report not found');
          const family = parent?.family ?? null;
          const version = family ? Math.max(...store.list('reports').filter((x) => x.family === family).map((x) => x.version)) + 1 : 1;
          const rid = store.newId('RPT');
          const rec = {
            id: rid, family: family ?? rid, version, parentId: parent?.id ?? null, createdAt: now(), createdBy: by, title: str(b.title, 200),
            subject: b.snapshot.subject ?? null, snapshot: b.snapshot, gaps: Array.isArray(b.gaps) ? b.gaps : [], guidance: b.guidance ?? null,
            mapImage: typeof b.mapImage === 'string' && b.mapImage.startsWith('data:image/') ? b.mapImage : null,
            internalHtml: typeof b.internalHtml === 'string' ? b.internalHtml : null, external: { html: b.external.html, text: str(b.external.text, 200000) },
          };
          return send(res, 201, summary(store.insert('reports', rec, by), [])), true;
        }
        if (req.method === 'POST' && id && action === 'send') {
          const r = store.get('reports', id); if (!r) throw err(404, 'Report not found');
          const b = await readJson(req, 32 * 1024);
          const to = String(b.to ?? '').trim();
          if (!/^[^@\s<>"']+@[^@\s<>"']+\.[^@\s<>"']+$/.test(to)) throw err(400, 'Enter a valid email address');
          const subject = str(b.subject, 200) || `Comparable properties: ${r.subject?.label ?? 'report'}`;
          const intro = str(b.message, 4000) ?? '';
          const escHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
          const html = `${intro ? `<p>${escHtml(intro).replace(/\n/g, '<br>')}</p>` : ''}${r.external.html}`;
          const result = await sendEmail(store.dir, { to, subject, html, text: `${intro}\n\n${r.external.text ?? ''}`, attachments: [{ filename: 'comp-report.html', content: `<!doctype html><meta charset="utf-8"><title>${escHtml(subject)}</title>${r.external.html}` }] });
          const sid = store.newId('SND');
          const rec = { id: sid, reportId: r.id, family: r.family, version: r.version, to, toSource: b.contactId ? 'crm' : 'manual', contactId: str(b.contactId, 80), contactName: str(b.contactName, 120), subject, message: intro, provider: emailStatus().provider, status: result.status, providerId: result.providerId, detail: result.detail, attemptedAt: now(), by, history: [{ at: now(), status: result.status, detail: result.detail }] };
          // Offer stated in this email: logged automatically as "sent" (or "recorded" if the email did not go out).
          const offerAmt = num(b.offer?.amount);
          if (offerAmt != null) {
            const went = result.status === 'accepted' || result.status === 'delivered'; // a fixture outbox write is not an offer sent
            const sj = r.subject ?? {};
            let o = upsertOffer({ status: went ? 'sent' : 'recorded', amount: offerAmt, address: sj.label?.split(',')[0] ?? null, city: sj.city ?? null, zip: sj.zip ?? null, lon: sj.lon, lat: sj.lat, zone: sj.zoneName ?? null,
              tier: sj.tier, propertyType: sj.details?.propertyType, beds: sj.details?.beds, baths: sj.details?.baths, sqft: sj.details?.sqft, reportId: r.id, propertyId: sj.propertyId ?? null, leadRef: b.contactId ?? null,
              emailStatus: result.status, sendId: sid, note: `Logged from the report email to ${to}${went ? '' : ` (email ${result.status}; offer not marked sent)`}.` }, by, 'report-email').rec;
            o = await syncRow('offers', o);
            rec.offerId = o.id;
          }
          store.insert('sends', rec, by);
          return send(res, result.status === 'failed' ? 502 : 200, rec), true;
        }
      }
      if (a === 'sends' && id && action === 'refresh' && req.method === 'POST') {
        const s = store.get('sends', id); if (!s) throw err(404, 'Not found');
        const d = await emailDeliveryStatus(s.providerId);
        if (!d) return send(res, 200, { ...s, note: 'No status lookup is available for this send (provider not Resend, or not configured).' }), true;
        const rec = d.event && d.event !== s.status ? { ...s, status: d.event, history: [...s.history, { at: now(), status: d.event, detail: d.detail }] } : s;
        return send(res, 200, store.put('sends', rec, by, 'refresh')), true;
      }
      if (a === 'contacts' && req.method === 'GET') return send(res, 200, await searchContacts(url.searchParams.get('q'))), true;

      // ---- offer bands: proposals by any staff member; approval by an approver
      if (a === 'ranges' && req.method === 'POST') {
        const b = await readJson(req, 32 * 1024);
        if (!id) {
          const scope = b.scope === 'neighborhood' ? 'neighborhood' : 'zip';
          const key = str(b.key, 80); const tier = TIERS.includes(b.tier) ? b.tier : null;
          const low = num(b.low), high = num(b.high);
          if (!key || !tier || low == null || high == null || low > high || low < 0) throw err(400, 'Give a zone, a rehab tier and a low–high range (low ≤ high)');
          if (!str(b.rationale)) throw err(400, 'Add a rationale: what evidence supports this range?');
          const rid = `${scope}:${key}:${tier}`;
          const prev = store.get('ranges', rid) ?? { id: rid, scope, key, tier, createdAt: now() };
          const rec = withHistory({ ...prev, low, high, status: 'draft', rationale: str(b.rationale), evidence: Array.isArray(b.evidence) ? b.evidence.slice(0, 50).map((x) => str(x, 120)) : [], proposedBy: by, proposedAt: now(), approvedBy: null, approvedAt: null }, by, 'propose', { low, high }, str(b.rationale));
          return send(res, 200, store.put('ranges', rec, by, 'propose')), true;
        }
        const r = store.get('ranges', id); if (!r) throw err(404, 'Range not found');
        needApprover(user);
        if (!str(b.rationale)) throw err(400, 'Add the reviewer rationale');
        if (action === 'approve') {
          if (r.status === 'approved') return send(res, 200, r), true;
          return send(res, 200, store.put('ranges', withHistory({ ...r, status: 'approved', approvedBy: by, approvedAt: now(), approvalRationale: str(b.rationale) }, by, 'approve', { low: r.low, high: r.high }, str(b.rationale)), by, 'approve')), true;
        }
        if (action === 'reject' || action === 'revoke') return send(res, 200, store.put('ranges', withHistory({ ...r, status: action === 'reject' ? 'rejected' : 'draft', approvedBy: null, approvedAt: null }, by, action, {}, str(b.rationale)), by, action)), true;
      }

      // ---- location flags and pin corrections: original kept, approver applies
      if (a === 'locations' && req.method === 'POST') {
        const b = await readJson(req, 16 * 1024);
        if (!id) {
          const compId = str(b.compId, 160); if (!compId || !store.validId(compId)) throw err(400, 'compId required');
          const prev = store.get('locations', compId) ?? { id: compId, original: { lon: num(b.original?.lon), lat: num(b.original?.lat) }, createdAt: now() };
          const proposed = num(b.lon) != null && num(b.lat) != null ? { lon: num(b.lon), lat: num(b.lat) } : null;
          if (!str(b.reason)) throw err(400, 'Say what is wrong with the location');
          return send(res, 200, store.put('locations', withHistory({ ...prev, status: proposed ? 'proposed' : 'flagged', proposed, reason: str(b.reason), flaggedBy: by }, by, proposed ? 'propose' : 'flag', proposed ?? {}, str(b.reason)), by)), true;
        }
        const r = store.get('locations', id); if (!r) throw err(404, 'Not found');
        needApprover(user);
        if (action === 'approve') { if (!r.proposed) throw err(400, 'No proposed pin to approve'); return send(res, 200, store.put('locations', withHistory({ ...r, status: 'approved', applied: r.proposed, approvedBy: by, approvedAt: now() }, by, 'approve', r.proposed, str(b.note)), by)), true; }
        if (action === 'reject') return send(res, 200, store.put('locations', withHistory({ ...r, status: 'rejected', applied: null }, by, 'reject', {}, str(b.note)), by)), true;
      }

      // ---- comp fact corrections (applied on top of the import; saved reports keep their snapshot)
      if (a === 'overrides' && req.method === 'POST' && id) {
        if (!store.validId(id)) throw err(400, 'bad id');
        const b = await readJson(req, 16 * 1024);
        const fields = Object.fromEntries(Object.entries(b.fields ?? {}).filter(([k2]) => OVERRIDE_FIELDS.includes(k2)).map(([k2, v]) => [k2, typeof v === 'number' ? v : str(v, 1000)]));
        if (!Object.keys(fields).length) throw err(400, `Nothing to change. Editable: ${OVERRIDE_FIELDS.join(', ')}`);
        const prev = store.get('overrides', id) ?? { id, fields: {}, createdAt: now() };
        return send(res, 200, store.put('overrides', withHistory({ ...prev, fields: { ...prev.fields, ...fields }, updatedAt: now() }, by, 'edit', fields, str(b.note, 500)), by)), true;
      }
      // ---- saved subject properties (search results are temporary until saved)
      if (a === 'properties' && req.method === 'POST') {
        const b = await readJson(req, 32 * 1024);
        if (!str(b.address) || num(b.lon) == null || num(b.lat) == null) throw err(400, 'address, lon and lat are required');
        const pid = id ?? store.newId('PROP');
        const prev = store.get('properties', pid);
        const rec = { ...(prev ?? { id: pid, createdAt: now(), createdBy: by }), address: str(b.address, 200), zip: str(b.zip, 10), lon: num(b.lon), lat: num(b.lat), details: b.details ?? {}, updatedAt: now() };
        return send(res, 200, store.put('properties', withHistory(rec, by, prev ? 'edit' : 'create'), by)), true;
      }
      // ---- RG transactions (manual add / correct) and offers (manual log / status)
      if (a === 'deals' && req.method === 'POST' && id && (action === 'verify' || action === 'unverify')) {
        const d = store.get('deals', id); if (!d) throw err(404, 'Transaction not found');
        needApprover(user);
        const b = await readJson(req, 16 * 1024);
        if (!str(b.note)) throw err(400, action === 'verify' ? 'Say what confirms the closing (e.g. settlement statement, title company email)' : 'Say why verification is withdrawn');
        if (action === 'verify') {
          // A correction record for a deal-sheet deal holds only what staff changed; the client sends the facts
          // the approver is looking at, and they are recorded with the verification.
          const facts = { status: d.status ?? str(b.facts?.status, 20), closeDate: d.closeDate ?? str(b.facts?.closeDate, 20), contractPrice: d.contractPrice ?? num(b.facts?.contractPrice), dispoPrice: d.dispoPrice ?? num(b.facts?.dispoPrice) };
          if (facts.status !== 'closed') throw err(400, 'Only a closed transaction can be verified');
          if (!facts.closeDate || facts.contractPrice == null) throw err(400, 'Add the close date and the contract price before verifying');
          if (d.verified) return send(res, 200, d), true;
          return send(res, 200, store.put('deals', withHistory({ ...d, verified: true, verifiedBy: by, verifiedAt: now(), verifyNote: str(b.note, 500), verifiedFacts: facts }, by, 'verify', facts, str(b.note, 500)), by, 'verify')), true;
        }
        return send(res, 200, store.put('deals', withHistory({ ...d, verified: false, verifiedBy: null, verifiedAt: null }, by, 'unverify', {}, str(b.note, 500)), by, 'unverify')), true;
      }
      if (a === 'deals' && req.method === 'POST') { const b = await readJson(req, 64 * 1024); const out = upsertDeal({ ...b, transactionId: id ?? b.transactionId }, by, 'manual'); return send(res, 200, out.rec), true; }
      if (a === 'offers' && req.method === 'POST') { const b = await readJson(req, 64 * 1024); let out = upsertOffer({ ...b, offerId: id ?? b.offerId }, by, 'staff'); if (out.changed) out = { rec: await syncRow('offers', out.rec) }; return send(res, 200, out.rec), true; }
      if (a === 'estimates' && req.method === 'POST') { const b = await readJson(req, 128 * 1024); let out = insertEstimate(b, by, 'staff'); if (out.changed) out = { rec: await syncRow('estimates', out.rec) }; return send(res, 200, out.rec), true; }

      // ---- neighborhoods: staff confirm and draw; bands go through /api/ranges (scope neighborhood)
      if (a === 'neighborhoods' && req.method === 'POST') {
        const b = await readJson(req, 256 * 1024);
        const nid = id ?? store.newId('NBH');
        const ring = Array.isArray(b.polygon) ? b.polygon.map((pt) => [num(pt?.[0]), num(pt?.[1])]).filter((pt) => pt[0] != null && pt[1] != null) : null;
        if (!str(b.name)) throw err(400, 'Name the neighborhood');
        if (!ring || ring.length < 3) throw err(400, 'Draw a boundary with at least three points');
        const prev = store.get('neighborhoods', nid);
        const rec = withHistory({ ...(prev ?? { id: nid, createdAt: now(), createdBy: by }), name: str(b.name, 80), zip: str(b.zip, 10), polygon: ring, status: b.status === 'active' ? 'active' : 'candidate', updatedAt: now() }, by, prev ? 'edit' : 'create', { status: b.status === 'active' ? 'active' : 'candidate' }, str(b.note, 500));
        return send(res, 200, store.put('neighborhoods', rec, by)), true;
      }
      // ---- seller-proof maps: staff build; publish is explicit and approver-only
      if (a === 'proofmaps' && req.method === 'POST') {
        const b = await readJson(req, 256 * 1024);
        const mid = id ?? store.newId('PRF');
        const prev = store.get('proofmaps', mid);
        if (action === 'publish' || action === 'unpublish') {
          if (!prev) throw err(404, 'Not found'); needApprover(user);
          if (action === 'unpublish') return send(res, 200, store.put('proofmaps', withHistory({ ...prev, published: null, publishedAt: null }, by, 'unpublish'), by)), true;
          if (!prev.draft?.items?.length) throw err(400, 'Nothing approved to publish');
          return send(res, 200, store.put('proofmaps', withHistory({ ...prev, published: prev.draft, publishedAt: now(), publishedBy: by }, by, 'publish', { items: prev.draft.items.length }), by)), true;
        }
        const items = Array.isArray(b.items) ? b.items : [];
        // The client sends only approved public fields; the server re-checks the allow-list.
        const PUBLIC = ['ref', 'lon', 'lat', 'area', 'zip', 'propertyType', 'beds', 'baths', 'closedMonth', 'headline', 'photos'];
        const clean = items.slice(0, 60).map((it) => Object.fromEntries(Object.entries(it).filter(([k2]) => PUBLIC.includes(k2))));
        if (clean.some((it) => /\d+\s+\w+\s+(st|ave|dr|rd|ln|blvd|ct|cir|pl|way)\b/i.test(JSON.stringify(it)))) throw err(400, 'Public fields look like they contain a street address');
        const draft = { title: str(b.title, 120) || 'Homes RG has bought', cta: { label: 'Get My Offer', url: funnelUrl || null }, items: clean, updatedAt: now() };
        return send(res, 200, store.put('proofmaps', withHistory({ ...(prev ?? { id: mid, createdAt: now(), createdBy: by, published: null }), draft }, by, prev ? 'edit' : 'create', { items: clean.length }), by)), true;
      }
      throw err(404, 'Not found');
    } catch (e) {
      if (e.status) { send(res, e.status, { error: e.message }); return true; }
      console.error(e); send(res, 500, { error: 'Server error' }); return true;
    }
  };
}
