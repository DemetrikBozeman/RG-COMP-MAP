# RG Maps: Jackson, MS

RG Maps is a standalone internal webpage for RG's map views. It requires sign-in. It has two views on one live MapLibre map:

| View | Who | What it does |
|---|---|---|
| **Deal Map** | Dispositions | Deals cluster at metro zoom and split into status-coloured pins as you zoom in. Hover a pin for a photo card. Click a pin to open the property drawer: prices, rehab tier, beds/baths, data flags and nearby deals. The map stays in view while the drawer is open. |
| **Offer Map** | Acquisitions | Real ZIP (ZCTA) boundaries labelled with the offer band for the chosen rehab tier. Hover or focus a zone for a preview. Click to lock it and see the evidence. Light / Medium / Heavy (or keys `1` `2` `3`) updates the band, the labels, the evidence list and the map dots together. |

Under 760 px the side panel becomes a bottom drawer with peek, half and full heights. You can drag or tap the handle.

## Deep links for the Acq and Dispo apps

```
https://<rg-maps-host>/map?view=offers                    Acquisitions: Offer Map
https://<rg-maps-host>/map?view=deals&status=closed       Dispositions: Deal Map, Closed only
```

Optional parameters, which the page keeps in sync as you click:

| Param | Values | Example |
|---|---|---|
| `view` | `offers`, `deals` | `view=offers` |
| `zip` | a mapped ZIP (offers) | `view=offers&zip=39209` opens West Jackson |
| `tier` | `light`, `medium`, `heavy` (offers) | `view=offers&zip=39213&tier=light` |
| `status` | comma list of `offer_made`, `under_contract`, `marketing`, `assigned`, `closed` | `view=deals&status=closed,assigned` |
| `deal` | a record id (deals) | `view=deals&deal=RG-003` |
| `comp` | a comp record id (offers) | `view=offers&comp=atlas:1910-deborah-st-pearl` |
| `sources` | comma list of `atlas`, `usaph`, `rg`: comp sources shown (offers) | `view=offers&sources=atlas` |
| `demo` | `1` = sample data instead of live records | `view=deals&demo=1` |

A link opened without a session goes to `/login?next=…` and comes back to the same view after sign-in.

## Sign-in

`server/index.mjs` is a dependency-free Node server, and the only way the page is meant to be served:

- `/map` and `/api/data/*` require a session. A session is an HMAC-signed, HttpOnly, SameSite=Lax cookie that lasts 12 hours by default.
- `/login` is the email + password form. Passwords are stored as scrypt hashes, made with `npm run add-user -- you@company.com`. Failed attempts are rate-limited per IP and per account. Post-login redirects only go to `/map…`.
- **SSO (optional):** put RG Maps behind an auth proxy such as Cloudflare Access, oauth2-proxy or Google IAP. Then set `RG_MAPS_TRUSTED_HEADER` (e.g. `cf-access-authenticated-user-email`) and `RG_MAPS_ALLOWED_DOMAINS`. Only do this if the proxy strips that header from client requests.
- `/map` gets a strict CSP and `X-Frame-Options: DENY`. Live records are never written to `dist/`.

```bash
npm install
npm run data                                  # rebuild demo + live datasets
npm run add-user -- dispo@rgbuyshomes.com     # prompts for a password (12+ chars)
RG_MAPS_SECRET=$(openssl rand -hex 32) npm run serve   # build + serve on :8080
```

| Env | Default | |
|---|---|---|
| `RG_MAPS_SECRET` | random per start | **Required in production.** 32+ chars, signs cookies |
| `RG_MAPS_USERS_FILE` | `server/users.json` (git-ignored) | from `add-user` |
| `RG_MAPS_USERS` | | inline `email:scrypt$…` list instead of a file |
| `RG_MAPS_TRUSTED_HEADER`, `RG_MAPS_ALLOWED_DOMAINS` | | SSO through a proxy |
| `RG_MAPS_SESSION_HOURS` | `12` | |
| `RG_MAPS_SECURE_COOKIE`, `RG_MAPS_TRUST_PROXY` | | set `1` behind a TLS-terminating proxy |
| `PORT`, `HOST` | `8080`, `0.0.0.0` | |

`npm run dev` (Vite) serves `/map` and the live data with **no sign-in**, for local development only.

## Data: live vs demo

**Live (default).** Records come from `data/records/`. These hold property-level columns only, with no seller names or contact details. `npm run geocode` geocodes them with the US Census geocoder into `geocode-cache.json`. `npm run data` matches Drive pictures folders and writes `data/live/`. The server returns those files only to signed-in users. The header mapping, matching key and Drive workflow are in `data/records/README.md`.

| Source | File | Status |
|---|---|---|
| RG closings (Deal sheet) | `data/records/rg-closings.csv` | **8 loaded**. The comp-packet rows for them are attached as observations; disagreements are shown as flags. |
| Atlas | `data/records/packets/rg-comp-and-offer-map-index.csv` | **33 loaded** (33 pinned) |
| USA Property Hunters | same file | **33 loaded** (32 pinned, 1 unresolved). 3 site-only rows are not imported. |

In the Offer Map, every comp is a pin coloured by source: Atlas blue, USA Property Hunters amber, RG closings pink. The legend toggles each source. Clicking a pin opens its drawer with the following:

- the advertised price and its basis, kept apart from the verified closing price (a Sold badge is not one)
- packet and live status
- in-place and projected rent
- facts, condition notes and the listing link
- review flags
- the **Open pictures in Drive** button, shown only for a verified Drive match

Records without a pin stay searchable. Atlas and USA Property Hunters comps have no rehab tier, so they are listed as market comps in each zone and are not counted in the offer band.

Each record is mapped in the ZIP polygon its geocoded point falls in. If that ZIP differs from the source ZIP, a **data flag** appears in the drawer. Notes in the CSV also show as flags:

- **1731 Maria Dr** and **1080 Maria Dr**: the deal sheet says 39212, but the Census geocoder places both in **39204**. The 1731 purchase contract also says 39204, and $12,500 against $12,000 on the sheet.
- **220-22 Eastview St**: the $9,000 assignment-fee agreement matches dispo minus agreement.

Close dates aren't in the deal sheet or the GHL export, so they show as "Not recorded". Photos are still procedural illustrations, labelled as such.

**Demo (`&demo=1`).** These are the seeded sample comps and deals on real streets from the previous milestone, in `public/data/`. Use it for training and demos. A "Demo · sample data" chip and an amber topbar line mark the mode. Sample data never appears in live mode.

## Offer bands are Draft until approved

Every band carries `bandStatus` in `data/pricing.json`, and all are `"draft"` today. Draft bands show a Draft badge in the tooltip, panel, list and legend, plus a "not approved for quoting sellers" note. To approve a ZIP, set `"bandStatus": "approved"` (ideally with `approvedBy` / `approvedOn`) and run `npm run data`.

- **Live band** = RG's cheat-sheet MAO over the zone's ARV range and the tier's repair band: `ARV × 70% (65% in 39209/12/13/04) − (repairs + $10K) − $8K − $10K`. No sample data is used. Where the formula is negative across the whole band, the label reads **No formula spread**. Where only the low end is negative, it reads **Up to $X**. The panel puts RG's own buys in that zone and tier next to it. For example, in 39213 Light the formula allows "Up to $2.5K", but RG bought two houses there for $17K–$31K. That gap is what an approver needs to resolve.
- **Demo band** = the middle 50% of sample as-is sales at the tier, less RG's assignment target (as before).
- **Review Needed** zones (no cheat-sheet pricing) are unchanged.

## Preview

`docs/preview/` was recorded by `scripts/rg-maps-walkthrough.cjs` against the real server, sign-in included. It used real mouse input in Chromium at 1440×900 and 390×844. The last full run, with this release's comp-layer and Drive-button checks, passed 38/38 checks with no console or CSP errors.

- `dispo-deals-closed.webm`: `/map?view=deals&status=closed`. Sign in, metro, cluster zoom, hover card, property drawer, flagged Maria Dr record, "Open in Offer Map".
- `acq-offers.webm`: `/map?view=offers`. Sign in, zone hover (Draft band and evidence), lock 39213, Light / Heavy / Medium, evidence row ↔ map, then the `zip`+`tier` deep link and demo mode.
- `mobile-*.jpg`: the same flows in the bottom drawer.

```bash
npm run build && RG_MAPS_USERS_FILE=… npm start &
RG_USER=… RG_PASS=… npm run walkthrough      # OUT_DIR=docs/preview by default
```

## Not in this release

The seller-facing widget (`embed.html`, `src/embed.ts`, `embed-demo.html`) and the funnel integration are unchanged. They still read only the demo sample data and come in the next release.

## Structure

```
map.html, src/app.ts   RG Maps page: views, deep links, live/demo, panels, search
src/data.ts            types, loaders (demo: /data, live: /api/data), band formatting
src/deal-layer.ts      clustering, pins and hover photo card (shared with the embed)
src/search.ts, src/sheet.ts, src/basemap.ts, src/photos.ts, src/motion.ts
server/index.mjs       sign-in, sessions, /map, /api/data, static files
server/auth.mjs        scrypt hashes, signed sessions, rate limiter
server/add-user.mjs    create/update a user
scripts/records.mjs, scripts/normalize.mjs, scripts/geocode-records.mjs   readers, address keys, geocoding
scripts/crawl-drive.mjs, scripts/match-drive.mjs                           Drive pictures folders (read-only)
scripts/build-data.mjs                                                     data/live + demo build
scripts/rg-maps-walkthrough.cjs                                            recorded preview
data/records/          source CSVs + geocode cache (property-level only)
data/live/             generated live dataset (served behind sign-in)
data/pricing.json      ARV ranges, repair tiers, formula, bandStatus per ZIP
```
