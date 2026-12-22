# RG Maps ↔ Acquisitions

RG Maps implements this side of the connection. The Acquisitions app still has to add the **Open in RG Maps** button, show attachments and activity, and either receive the webhook or call the pull endpoint.

## Open in RG Maps (link from an opportunity)

```
https://<rg-maps-host>/map?view=offers&opp=<opportunityId>&property=<shared property id>&back=<opportunity URL>
```

- `property`: the shared RG property ID, if the opportunity has one. `crmProperty=<CRM property id>` also works.
- `address`: send it only when the opportunity has no shared ID. Maps then asks staff to confirm the matching property before anything can be attached.
- `back`: kept only if it is on the same origin as `RG_MAPS_ACQ_OPP_URL`. Otherwise "Back to Opportunity" falls back to the configured template URL.

## Register an opportunity (optional, server to server)

`POST /api/hooks/opportunity`, header `X-RG-Hook-Secret: <RG_MAPS_HOOK_SECRET>`

```json
{ "opportunityId": "OPP-123", "propertyId": "PROP-…", "crmPropertyId": "…", "address": "1263 Plantation Blvd, Jackson, MS 39211" }
```

Shared IDs link the opportunity at once. An address alone is stored unconfirmed.

## Attachments reach Acquisitions

**Push.** Set `RG_MAPS_ACQ_WEBHOOK_URL` (and optionally `RG_MAPS_ACQ_WEBHOOK_SECRET`, which is sent as `X-RG-Hook-Secret`). Each attachment is POSTed as:

```json
{ "kind": "rg-maps.attachment", "idempotencyKey": "ATT-…", "attachment": { … }, "activity": [ … ] }
```

The `X-RG-Idempotency-Key` header equals the attachment ID. A retry resends the same key, so Acquisitions must upsert on it.

**Pull.** `GET /api/acq/opportunities/<id>` with `X-RG-Hook-Secret` returns `{ link, attachments, activity, mapsUrl }`.

An attachment contains:
- `reportId`, `reportFamily`, `reportVersion`: the exact saved version.
- `comps`: n, id, address, price, distance, source, note.
- `note`: an internal staff note. It must never be shown to sellers.
- `mapsUrl`: the link back to the Maps workspace with the report open.
- `supersedes`: the earlier attachment, if any. That attachment stays available.

Repeating the same action (same idempotency key, or the same opportunity and report version) returns the original. It never creates a second attachment or activity entry.

## Server settings

- `RG_MAPS_ACQ_OPP_URL`: e.g. `https://acq.example.com/opportunities/{id}`.
- `RG_MAPS_PUBLIC_URL`: this server's origin, used in `mapsUrl`.
- `RG_MAPS_ACQ_WEBHOOK_URL`, `RG_MAPS_ACQ_WEBHOOK_SECRET`.
- `RG_MAPS_ACQ_PROVIDER=outbox` (fixture): writes to `<data>/acq-outbox.jsonl` instead of sending.
