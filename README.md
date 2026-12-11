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

The current records come from the workbook **RG Comp and Offer Map — Updated**. Its Atlas, USA Property Hunters and RG tabs are exported to `data/records/workbook/`. Index is used for lookup only, and Offer Zones is used as a pricing reference. The comp-packet CSVs are kept as historical observations. Re-importing never duplicates a record. See `data/records/README.md`.

| Source | Imported | Pinned | Folder links (workbook) | Drive access verified |
|---|---|---|---|---|
| RG closings (deal sheet + RG tab) | **8** | 8 | 8 | 8 (all empty: "No photos uploaded") |
| Atlas | **33** | 33 | 33 | 33 |
| USA Property Hunters | **36** (incl. 171 Bellegrove Cir, 440 W Lane Dr, 2327 Coronet Pl) | 35 | 36 | 36 |

1933 Alta Vista Blvd has no pin: the geocoders find the street but not the house number. It stays searchable, marked "Location needs review".

In the Offer Map, every comp is a pin coloured by source: Atlas blue, USA Property Hunters amber, RG closings pink. The legend toggles each source. Clicking a pin opens its drawer with the following:

- the advertised price and its basis, kept apart from the verified closing price (a Sold badge is not one)
- packet and live status
- in-place and projected rent
- facts, condition notes and the listing link
- review flags
- **Open pictures in Drive**: the exact "Private Drive pictures folder" URL from the workbook, one per source observation. It is labelled **Drive access verified** when the read-only import session could open the folder, and **Folder linked from workbook** otherwise. Sharing is never changed.
- **Location needs review** for addresses that could not be pinned or whose spelling, street type or ZIP conflicts
- RG deal-sheet conflicts in a "Source values for review" table. The deal-sheet value is kept and nothing is silently replaced.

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

`docs/preview/` was recorded by `scripts/rg-maps-walkthrough.cjs` against the real server, sign-in included. It used real mouse input in Chromium at 1440×900 and 390×844. It was re-run for the workbook release with updated expectations: 36 USA Property Hunters records and workbook Drive links. It passed 41/41 checks with no console or CSP errors.

- `dispo-deals-closed.webm`: `/map?view=deals&status=closed`. Sign in, metro, cluster zoom, hover card, property drawer, flagged Maria Dr record, "Open in Offer Map".
- `acq-offers.webm`: `/map?view=offers`. Sign in, zone hover (Draft band and evidence), lock 39213, Light / Heavy / Medium, evidence row ↔ map, then the `zip`+`tier` deep link and demo mode.
- `mobile-*.jpg`: the same flows in the bottom drawer.

```bash
npm run build && RG_MAPS_USERS_FILE=… npm start &
RG_USER=… RG_PASS=… npm run walkthrough      # OUT_DIR=docs/preview by default
RG_USER=… RG_PASS=… npm run walkthrough:report   # subject search, comp set, report, print, signed-out checks
```

`docs/preview/comp-report/` holds screenshots and `checks.json` from `scripts/comp-report-walkthrough.cjs` (48/48 passed). The report PDFs it writes contain private Drive links, so they are not committed.

## Subject search, comp sets and the comp report

- **Subject address.** In the search bar, switch to *Subject address* and type any address. Records on file are listed first. Enter looks the address up server-side (`/api/geocode`, sign-in required): US Census first, then OpenStreetMap Photon. A single exact match is confirmed directly. Otherwise staff choose from the possible matches. The map flies to a yellow **S** pin, and the panel shows the ZIP, the offer zone and its Draft band (or **Outside the mapped offer zones**) and nearby comps with distances. The subject is a working selection only: it never creates a comp. If the geocoder is unavailable, an error says so and the current subject and comp set are unchanged.
- **Select Comp** appears on every comp row, in the comp drawer and in the map popup when a pin is clicked. These stay in sync. Picked comps get a numbered yellow ring on the map, and stay drawn even when their source is filtered off. Picks survive pan, zoom, filters and reload (sessionStorage, this browser tab only). Changing the subject asks whether to keep or clear the comp set.
- **Comp set tray** (bottom left; top right on mobile): count, numbered list, remove ×, an optional comparison note per comp, Clear, and **Print Comp Report**.
- **Comp report.** The preview snapshots the subject and exactly the selected comps when it opens. Nearby or visible comps are never added, and later selection changes don't alter an open preview. It contains:
  - report date, preparer, data as-of, subject and zone;
  - a print-friendly map with S and numbered pins;
  - side-by-side tables;
  - one detail section per comp (source, status, date, distance, beds/baths, sqft, type, rehab tier, condition notes, rent and basis, price and basis, packet vs live price, flags, RG conflicts, listing link, photos, staff note, Drive link and its status).

  Photos that fail to load are replaced by a note and the private folder link. **Print** and **Save as PDF** use the browser print dialog; print CSS shows only the report. The report is built in the browser from signed-in data and is not stored or sent anywhere.

## Not in this release

The seller-facing widget (`embed.html`, `src/embed.ts`, `embed-demo.html`) and the funnel integration are unchanged. They still read only the demo sample data and come in a later release.

## Structure

```
map.html, src/app.ts   RG Maps page: views, deep links, live/demo, panels, search, subject, comp set
src/subject.ts         subject-address search (records first, then /api/geocode)
src/compset.ts         subject + selected comps (sessionStorage)
src/report.ts, src/workset.css   comp report preview / print, and styles for this release
src/data.ts            types, loaders (demo: /data, live: /api/data), band formatting
src/deal-layer.ts      clustering, pins and hover photo card (shared with the embed)
src/search.ts, src/sheet.ts, src/basemap.ts, src/photos.ts, src/motion.ts
server/index.mjs       sign-in, sessions, /map, /api/data, /api/geocode, static files
server/geocode.mjs     subject geocoding: US Census, then Photon (metro-biased)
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
