// Buy Box rules and the Acquisitions connection.
//
// Buy Box: where RG buys, where manager review is required, and area-specific offer rules. One record per
// area (market, ZIP zone or neighborhood) with an editable draft, published versions with effective dates,
// and a change history. Only Buy Box managers (RG_MAPS_BUYBOX_MANAGERS) or admins edit and publish.
// The criteria are free-form configuration until RG supplies them; nothing here hard-codes a rule.
//
// Acquisitions: an opportunity links to one shared property record (by shared IDs, or by staff confirming
// the match for address-only opportunities). Staff attach the selected comps, the exact saved comp report
// version and an internal note. Each attach action is idempotent (client idempotency key, and one
// attachment per opportunity + report version) and creates exactly one activity entry. Attachments reach
// Acquisitions by webhook (RG_MAPS_ACQ_WEBHOOK_URL) and/or by Acquisitions pulling
// GET /api/acq/opportunities/:id with X-RG-Hook-Secret. See docs/ACQUISITIONS.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);
const err = (status, message) => Object.assign(new Error(message), { status });
const str = (v, max = 2000) => (v == null || v === '' ? null : String(v).slice(0, max));
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const send = (res, status, body) => { res.writeHead(status, JSON_HEADERS); res.end(JSON.stringify(body)); };
async function readJson(req, limit) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw err(413, 'Request too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw err(400, 'Body must be JSON'); }
}
const withHistory = (rec, by, action, data = {}, note = null) => ({ ...rec, history: [...(rec.history ?? []), { at: now(), by, action, ...(Object.keys(data).length ? { data } : {}), ...(note ? { note } : {}) }] });
const addrKey = (a) => String(a ?? '').toLowerCase().split(',')[0].replace(/[.#]/g, ' ').replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\bdrive\b/g, 'dr').replace(/\broad\b/g, 'rd').replace(/\bboulevard\b/g, 'blvd').replace(/\blane\b/g, 'ln').replace(/\bcircle\b/g, 'cir').replace(/\btrail\b/g, 'trl').replace(/\s+/g, ' ').trim();
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---------------------------------------------------------------- Buy Box
export const BUY_STATUSES = ['buy', 'review', 'no-buy'];
const SCOPES = ['market', 'zip', 'neighborhood'];
const lines = (v) => (Array.isArray(v) ? v : String(v ?? '').split('\n')).map((x) => String(x).trim()).filter(Boolean).slice(0, 40).map((x) => x.slice(0, 300));
function criteria(b) {
  if (!BUY_STATUSES.includes(b.status)) throw err(400, `status must be one of ${BUY_STATUSES.join(', ')}`);
  return { status: b.status, propertyTypes: lines(b.propertyTypes).slice(0, 20), purchaseCriteria: str(b.purchaseCriteria, 2000) ?? '', pricingRule: str(b.pricingRule, 2000) ?? '', reviewTriggers: lines(b.reviewTriggers), exceptions: lines(b.exceptions) };
}
/** The published version in force on a date: latest effective date not after it (ties: latest version). */
export function activeVersion(rec, on = today()) {
  return (rec?.versions ?? []).filter((v) => v.effectiveFrom <= on).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.v - a.v)[0] ?? null;
}

export function createWorkApi({ store, roles, hookSecret, publicUrl }) {
  const isManager = (email) => { const r = roles(email); return !!(r.buyboxManager || r.admin); };
  const needManager = (user) => { if (!isManager(user.email)) throw err(403, 'Only a Buy Box manager or an admin can change Buy Box rules.'); };

  // ---------------------------------------------------------------- Acquisitions delivery
  const acqStatus = () => {
    const p = String(process.env.RG_MAPS_ACQ_PROVIDER ?? '').toLowerCase();
    if (p === 'outbox') return { configured: true, provider: 'outbox', fixture: true };
    if (process.env.RG_MAPS_ACQ_WEBHOOK_URL) return { configured: true, provider: 'webhook', fixture: false };
    return { configured: false, provider: null, needs: 'RG_MAPS_ACQ_WEBHOOK_URL (and RG_MAPS_ACQ_WEBHOOK_SECRET), or Acquisitions pulling GET /api/acq/opportunities/:id' };
  };
  const oppUrl = (id) => { const t = process.env.RG_MAPS_ACQ_OPP_URL ?? ''; return t.includes('{id}') ? t.replace('{id}', encodeURIComponent(id)) : null; };
  const mapsUrl = (oppId, propertyId, reportId) => `${publicUrl || ''}/map?${new URLSearchParams({ view: 'offers', opp: oppId, property: propertyId, ...(reportId ? { report: reportId } : {}) })}`;
  async function deliver(att) {
    const s = acqStatus();
    const payload = { kind: 'rg-maps.attachment', idempotencyKey: att.id, attachment: att, activity: store.list('activity').filter((a) => a.attachmentId === att.id) };
    let sync;
    if (!s.configured) sync = { status: 'not-configured', detail: `Acquisitions delivery not configured. Needs ${s.needs}.` };
    else if (s.provider === 'outbox') { fs.appendFileSync(path.join(store.dir, 'acq-outbox.jsonl'), JSON.stringify({ at: now(), ...payload }) + '\n'); sync = { status: 'written-to-outbox', detail: 'Fixture outbox: written on the server, not sent to Acquisitions.' }; }
    else {
      try {
        const r = await fetch(process.env.RG_MAPS_ACQ_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RG-Idempotency-Key': att.id, 'X-RG-Hook-Secret': process.env.RG_MAPS_ACQ_WEBHOOK_SECRET ?? '' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
        sync = r.ok ? { status: 'delivered', detail: `Acquisitions accepted (${r.status})` } : { status: 'failed', detail: `Acquisitions refused (${r.status})` };
      } catch (e) { sync = { status: 'failed', detail: e.message }; }
    }
    return store.put('attachments', { ...att, sync: { ...sync, at: now() } }, 'system', 'sync');
  }
  const oppView = (id) => ({
    link: store.get('opplinks', id) ?? null,
    attachments: store.list('attachments').filter((x) => x.opportunityId === id).sort((a, b) => a.at.localeCompare(b.at)),
    activity: store.list('activity').filter((x) => x.opportunityId === id).sort((a, b) => a.at.localeCompare(b.at)),
    oppUrl: oppUrl(id),
  });
  function linkOpp(oppId, prop, by, source, note) {
    const prev = store.get('opplinks', oppId);
    if (prev?.propertyId === prop.id) return prev;
    const rec = withHistory({ ...(prev ?? { id: oppId, createdAt: now() }), propertyId: prop.id, address: prop.address, confirmedBy: by, confirmedAt: now(), source }, by, prev?.propertyId ? 'relink' : 'link', { from: prev?.propertyId ?? null, to: prop.id }, note);
    store.put('opplinks', rec, by);
    const crm = { ...(prop.crm ?? {}), crmOpportunityId: oppId };
    if (prop.crm?.crmOpportunityId !== oppId) store.put('properties', withHistory({ ...prop, crm }, by, 'link', { crmOpportunityId: oppId }), by, 'link');
    return rec;
  }

  return async function handle(req, res, url, user) {
    const p = url.pathname;
    const parts = p.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
    const [a, id, action, sub, subAction] = parts;
    if (!['buybox', 'opportunities', 'acq', 'hooks'].includes(a)) return false;
    if (a === 'hooks' && id !== 'opportunity') return false;
    try {
      // ---- server-to-server: Acquisitions registers an opportunity, or pulls attachments and activity
      if (a === 'hooks' || a === 'acq') {
        const got = String(req.headers['x-rg-hook-secret'] ?? '');
        if (!hookSecret || !safeEq(got, hookSecret)) throw err(401, 'Bad or missing X-RG-Hook-Secret');
        if (a === 'acq' && id === 'opportunities' && action && req.method === 'GET') return send(res, 200, { ...oppView(action), mapsUrl: store.get('opplinks', action) ? mapsUrl(action, store.get('opplinks', action).propertyId) : null }), true;
        if (a === 'hooks' && req.method === 'POST') {
          const b = await readJson(req, 16 * 1024);
          const oppId = str(b.opportunityId, 120); if (!oppId || !store.validId(oppId)) throw err(400, 'opportunityId is required (letters, digits, . _ : -)');
          let prop = b.propertyId ? store.get('properties', str(b.propertyId, 80)) : null;
          if (!prop && b.crmPropertyId) prop = store.list('properties').find((x) => x.crm?.crmPropertyId === String(b.crmPropertyId)) ?? null;
          if (prop) return send(res, 200, { link: linkOpp(oppId, prop, 'hook:acquisitions', 'shared-ids', 'Registered by Acquisitions') }), true;
          // Address only: kept unconfirmed; staff confirm the matching property in Maps before anything is attached.
          const prev = store.get('opplinks', oppId);
          if (prev?.propertyId) return send(res, 208, { link: prev }), true;
          const rec = withHistory({ ...(prev ?? { id: oppId, createdAt: now() }), propertyId: null, address: str(b.address, 200), crmPropertyId: str(b.crmPropertyId, 80), source: 'acquisitions-address' }, 'hook:acquisitions', 'register');
          return send(res, 200, { link: store.put('opplinks', rec, 'hook:acquisitions') }), true;
        }
        throw err(404, 'Not found');
      }
      if (!user) throw err(401, 'sign-in required');
      if (req.method !== 'GET') {
        if (req.headers['x-rg-request'] !== '1') throw err(403, 'Missing X-RG-Request header');
        const origin = req.headers.origin; if (origin && new URL(origin).host !== req.headers.host) throw err(403, 'Bad origin');
      }
      const by = user.email;

      // ---------------------------------------------------------------- Buy Box
      if (a === 'buybox') {
        if (req.method === 'GET' && !id) return send(res, 200, { records: store.list('buybox'), manager: isManager(by), today: today() }), true;
        if (req.method !== 'POST' || !id) throw err(404, 'Not found');
        needManager(user);
        const [scope, ...rest] = id.split(':'); const key = rest.join(':');
        if (!SCOPES.includes(scope) || !key || !store.validId(id)) throw err(400, 'Rule id must be market:<key>, zip:<zip> or neighborhood:<id>');
        const b = await readJson(req, 32 * 1024);
        const prev = store.get('buybox', id);
        if (action === 'draft') {
          const c = criteria(b);
          if (prev?.draft && JSON.stringify(prev.draft) === JSON.stringify(c)) return send(res, 200, prev), true;
          const base = prev ?? { id, scope, key, name: str(b.name, 120) ?? key, versions: [], createdAt: now() };
          const changed = Object.fromEntries(Object.keys(c).filter((k) => JSON.stringify(c[k]) !== JSON.stringify((prev?.draft ?? activeVersion(prev)?.criteria ?? {})[k])).map((k) => [k, { from: (prev?.draft ?? activeVersion(prev)?.criteria ?? {})[k] ?? null, to: c[k] }]));
          return send(res, 200, store.put('buybox', withHistory({ ...base, name: str(b.name, 120) ?? base.name, draft: c, draftBy: by, draftAt: now() }, by, 'draft', changed, str(b.note, 500)), by, 'draft')), true;
        }
        if (action === 'publish') {
          if (!prev?.draft) throw err(400, 'There is no draft to publish');
          const eff = str(b.effectiveFrom, 10) ?? today();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(eff)) throw err(400, 'effectiveFrom must be YYYY-MM-DD');
          if (eff < today()) throw err(400, 'The effective date cannot be in the past; earlier versions stay in the history');
          const v = Math.max(0, ...prev.versions.map((x) => x.v)) + 1;
          const ver = { v, criteria: prev.draft, effectiveFrom: eff, publishedBy: by, publishedAt: now(), note: str(b.note, 500) };
          return send(res, 200, store.put('buybox', withHistory({ ...prev, versions: [...prev.versions, ver], draft: null, draftBy: null, draftAt: null }, by, 'publish', { version: v, effectiveFrom: eff }, ver.note), by, 'publish')), true;
        }
        if (action === 'discard') {
          if (!prev?.draft) return send(res, 200, prev ?? null), true;
          return send(res, 200, store.put('buybox', withHistory({ ...prev, draft: null, draftBy: null, draftAt: null }, by, 'discard-draft', {}, str(b.note, 500)), by)), true;
        }
        throw err(404, 'Not found');
      }

      // ---------------------------------------------------------------- opportunities
      if (a === 'opportunities') {
        if (!id || !store.validId(id)) throw err(400, 'Opportunity id may use letters, digits, . _ : -');
        if (req.method === 'GET' && !action) return send(res, 200, oppView(id)), true;
        if (req.method === 'GET' && action === 'resolve') {
          // Shared IDs first; an address alone is never trusted: staff confirm the match.
          const link = store.get('opplinks', id);
          const q = url.searchParams;
          let prop = link?.propertyId ? store.get('properties', link.propertyId) : null; let matched = prop ? 'link' : null;
          if (!prop && q.get('property')) { prop = store.get('properties', q.get('property')); if (prop) matched = 'property-id'; }
          if (!prop && (q.get('crmProperty') || link?.crmPropertyId)) { const c = q.get('crmProperty') || link.crmPropertyId; prop = store.list('properties').find((x) => x.crm?.crmPropertyId === c) ?? null; if (prop) matched = 'crm-property-id'; }
          if (!prop) { prop = store.list('properties').find((x) => x.crm?.crmOpportunityId === id) ?? null; if (prop) matched = 'crm-opportunity-id'; }
          const address = q.get('address') || link?.address || null;
          const candidates = !prop && address ? store.list('properties').filter((x) => addrKey(x.address) === addrKey(address)) : [];
          return send(res, 200, { link: link ?? null, property: prop, matched, address, needsConfirm: !prop, candidates, oppUrl: oppUrl(id) }), true;
        }
        if (req.method === 'POST' && action === 'link') {
          const b = await readJson(req, 16 * 1024);
          let prop = b.propertyId ? store.get('properties', str(b.propertyId, 80)) : null;
          if (!prop && b.property) {
            const pIn = b.property;
            if (!str(pIn.address) || num(pIn.lon) == null || num(pIn.lat) == null) throw err(400, 'Give propertyId, or a property with address, lon and lat');
            prop = store.list('properties').find((x) => addrKey(x.address) === addrKey(pIn.address) && Math.abs(x.lon - num(pIn.lon)) < 0.002 && Math.abs(x.lat - num(pIn.lat)) < 0.002)
              ?? store.insert('properties', withHistory({ id: store.newId('PROP'), address: str(pIn.address, 200), zip: str(pIn.zip, 10), lon: num(pIn.lon), lat: num(pIn.lat), details: {}, createdAt: now(), createdBy: by, updatedAt: now() }, by, 'create', {}, `Confirmed for opportunity ${id}`), by);
          }
          if (!prop) throw err(404, 'Property not found');
          if (b.matched !== 'shared-ids' && b.confirm !== true) throw err(400, 'Confirm that this is the opportunity’s property');
          const prev = store.get('opplinks', id);
          if (prev?.propertyId && prev.propertyId !== prop.id && b.relink !== true) throw err(409, `Opportunity ${id} is already linked to ${prev.address}. Relinking needs an explicit confirmation.`);
          return send(res, 200, { link: linkOpp(id, store.get('properties', prop.id), by, b.matched === 'shared-ids' ? 'shared-ids' : 'staff-confirmed', str(b.note, 300)), property: store.get('properties', prop.id) }), true;
        }
        if (req.method === 'POST' && action === 'attachments' && !sub) {
          const b = await readJson(req, 16 * 1024);
          const key = str(b.idempotencyKey ?? req.headers['x-idempotency-key'], 80);
          if (!key || !/^[A-Za-z0-9-]{8,80}$/.test(key)) throw err(400, 'idempotencyKey is required');
          const same = store.list('attachments').find((x) => x.idemKey === key);
          if (same) return send(res, 200, { attachment: same, existed: true }), true;
          const link = store.get('opplinks', id);
          if (!link?.propertyId) throw err(409, 'Confirm the matching property for this opportunity before attaching anything');
          if (str(b.propertyId, 80) !== link.propertyId) throw err(409, 'This opportunity is linked to a different property');
          const prop = store.get('properties', link.propertyId);
          const rep = store.get('reports', str(b.reportId, 80)); if (!rep) throw err(404, 'Saved comp report not found');
          if (rep.subject?.propertyId !== prop.id && addrKey(rep.subject?.label) !== addrKey(prop.address)) throw err(400, 'That report is for a different property');
          // One attachment per opportunity and report version: repeating the action returns the original.
          const dup = store.list('attachments').find((x) => x.opportunityId === id && x.reportId === rep.id);
          if (dup) return send(res, 200, { attachment: dup, existed: true }), true;
          const prior = store.list('attachments').filter((x) => x.opportunityId === id).sort((x, y) => y.at.localeCompare(x.at))[0] ?? null;
          const comps = (rep.snapshot?.rows ?? []).map((r) => ({ n: r.n, id: r.comp?.id ?? null, address: r.comp?.address ?? null, distanceMi: r.distanceMi ?? null, price: r.comp?.dealId ? (r.comp.dispoPrice ?? r.comp.soldPrice ?? null) : (r.comp?.price ?? null), source: r.comp?.sourceLabel ?? r.comp?.source ?? null, note: r.note || null }));
          const att = { id: store.newId('ATT'), idemKey: key, opportunityId: id, propertyId: prop.id, address: prop.address, reportId: rep.id, reportFamily: rep.family, reportVersion: rep.version, reportCreatedAt: rep.createdAt,
            comps, note: str(b.note, 2000), by, at: now(), supersedes: prior?.id ?? null, mapsUrl: mapsUrl(id, prop.id, rep.id), sync: { status: 'pending', detail: 'Not delivered yet', at: now() } };
          store.insert('attachments', att, by);
          store.insert('activity', { id: store.newId('ACT'), opportunityId: id, attachmentId: att.id, kind: prior ? 'attach-new-version' : 'attach', by, at: att.at,
            text: `${prior ? 'Attached a new comp report version' : 'Attached a comp report'} (v${rep.version}, ${comps.length} comp${comps.length === 1 ? '' : 's'}) from RG Maps${prior ? `; v${prior.reportVersion} remains attached` : ''}`, mapsUrl: att.mapsUrl }, by);
          return send(res, 201, { attachment: await deliver(att), existed: false }), true;
        }
        if (req.method === 'POST' && action === 'attachments' && sub && subAction === 'sync') {
          const att = store.get('attachments', sub); if (!att || att.opportunityId !== id) throw err(404, 'Attachment not found');
          return send(res, 200, { attachment: await deliver(att) }), true; // Acquisitions dedupes on X-RG-Idempotency-Key (the attachment id)
        }
        throw err(404, 'Not found');
      }
      throw err(404, 'Not found');
    } catch (e) {
      send(res, e.status ?? 500, { error: e.status ? e.message : 'Server error' });
      if (!e.status) console.error(e);
      return true;
    }
  };
}
export { addrKey };
