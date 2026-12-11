# Property records loaded into RG Maps (live mode)

**Property-level data only**: no seller names, phones or emails. Everything here is private.
The server returns `data/live/*.json` only to signed-in users. Nothing in this folder or in
`data/live/` is copied into `dist/` or `public/`.

Pipeline:

```
npm run geocode        # US Census geocoder for new addresses → geocode-cache.json
npm run geocode -- --retry   # re-try needs-review / unresolved entries with address variants + Photon
npm run drive:crawl    # optional (needs Drive access): lists the source folders → drive-index.json
npm run data           # drive:match → drive-links.json, then build-data → data/live/*.json + reconciliation-log.json
```

## Sources

| File | Source | Notes |
|---|---|---|
| `rg-closings.csv` | RG deal sheet: the 8 closed deals | The deal record of truth. Simple schema, below. |
| `packets/*.csv` | Comp-packet index exports (Atlas, USA Property Hunters, RG rows) | Historical observations. Every CSV in `packets/` is read. |
| `workbook/atlas.csv`, `workbook/usa-property-hunters.csv`, `workbook/rg.csv` | Tabs of the workbook **RG Comp and Offer Map — Updated** (`workbook.json` has the Drive file ID and export date) | **Current values.** Read after the packets, so the workbook's listing status and prices are the record's current values. Same headers as the packet CSV. Expected: 33 / 36 / 8. |
| `workbook/index.csv` | Workbook Index tab | Lookup only: cross-checked against the source tabs (`index-checked` in the log). Never creates records. |
| `workbook/offer-zones.csv` | Workbook Offer Zones tab | Pricing reference only ("Reference / not approved"). Shown in the zone list under *Offer-zone references*. It has no geometry and does not change any band. |
| `drive-verification.json` | Read-only Drive check of each workbook pictures folder | See "Drive pictures folders" below. |
| `reconciliation-log.json` | Written by `npm run data` | Every correction, disagreement and review item, by record. |

To refresh from the workbook, export the three source tabs (plus Index and Offer Zones) as CSV into `workbook/` with the same file names, then run `npm run geocode && npm run data`.

### `rg-closings.csv`

```
address,city,zip,type,rehab_level,agreement_price,dispo_price,beds,baths,units,sqft,rented,note[,status,close_date]
```

- `rehab_level`: `light cosmetic`, `turnkey` or `light` → Light. `moderate` or `medium` → Medium. `heavy` or `heavy rehab` → Heavy.
- `status` (optional): `offer_made`, `under_contract`, `marketing`, `assigned` or `closed`. Defaults to `closed`.
- `close_date` (optional): ISO date (`2025-10-29`).

### Comp-packet CSV (`packets/*.csv`) → app fields

| CSV header | App field | Rule |
|---|---|---|
| Source | `source` | `Atlas` → atlas, `USA Property Hunters` → usaph, `RG` → attached to the matching RG closing as a packet observation (never a new record) |
| Property, City, ZIP | `address`, `city`, `sourceZip` | ZIP kept as given. An invalid ZIP is flagged, never guessed. |
| Map address | geocoder query | ` A and B` unit suffix dropped for the geocoder only |
| Status in packet / Status on site | `statusPacket`, `statusSite` | Both kept. A disagreement is flagged. |
| Listing section | `listingSection` | |
| Packet posted price / Live posted price | `prices.packetPosted`, `prices.livePosted` | Advertised prices. Display uses live, else packet. A disagreement is flagged. |
| Price basis | `priceLabel` | Shown as the label of the price |
| Verified closing price | `prices.verifiedClosing` | Only this field can mark `closingVerified`. A **Sold** badge does not. |
| Seller agreement / Buyer dispo / Reported contract amount… / New closing date | `prices.sellerAgreement`, `prices.buyerDispo`, `prices.reportedContract`, `prices.newClosingDate` | RG rows: compared with the deal sheet; disagreements go into the deal's data flags. The deal sheet is not overwritten. |
| Type, Rehab, Beds, Baths, Beds/Baths, Sq ft, Floors, Year built, Occupancy | same names | Free text kept in `bedsBathsText`. Beds/baths that look transposed are flagged, not swapped. |
| In-place rent / Projected rent / Rent amount with unspecified basis / Rent / occupancy as stated | `rent.inPlace`, `rent.projected`, `rent.unspecifiedBasis`, `rent.stated` | Kept as separate fields |
| Listing summary, Condition notes, Notes, Data review | `summary`, `conditionNotes`, `notes`, `flags` | |
| Listing URL | `listingUrl` | |
| Observed date, PDF page | `observedDate`, `pdfPage` | |
| Photos found / saved / coverage, Public gallery image URLs (JSON) | `photos` | Public listing photos only |
| Private Drive address folder / pictures folder | `drive.url` of the record and of each observation | The exact workbook URL, served only behind sign-in. |

Unknown values stay blank (`null`). Rows with no packet status and no PDF page (seen on the live
site only, e.g. 171 Bellegrove Cir, 440 W Lane Dr, 2327 Coronet Pl) are imported with `siteOnly: true`
and logged as `site-only`.

**ZIP repair.** A ZIP that is not 5 digits is replaced only by the 5-digit ZIP in the same row's
Map address, and the raw value is logged (`zip-corrected`). Example: 105 Heron Ct, raw `9047`, now 39047.

## Matching key and re-imports

- **Record ID**: `<source>:<slug(normalized street, city)>`, e.g. `atlas:1910-deborah-st-pearl`.
  The street is normalized by `scripts/normalize.mjs`. That means lower case, and street types and
  directions abbreviated **by position**, so Drive/Dr, Street/St, Cove/Cv, South/S all match. A
  "Lane" or "South" inside a street name is left alone. Explicit units (`A and B`, `Unit 2`,
  `Apt 3`) are part of the key.
- **Observation key**: `observedDate | pdfPage | statusPacket | statusSite | packetPosted | livePosted`.
  Re-importing the same CSV, or the same rows in a second file, replaces those observations, so
  nothing is duplicated. An identical row in both a packet and the workbook is one observation,
  with both files in `origins`. Verified: two consecutive imports give byte-identical output, and
  importing the workbook tabs twice still gives 33 / 36 / 8 records with unique IDs. A later capture of the same property, with a new date or price, is
  added as another observation under the same record.
- The same property listed by two sources keeps one record per source, cross-linked with `alsoListedBy`.

## Geocoding

`npm run geocode` writes `geocode-cache.json` entries with a `status`:

- `matched`: a pin is placed.
- `needs-review`: no pin. The street was found but not the house number (e.g. 1933 Alta Vista Blvd). The candidates are kept.
- `ambiguous`: no pin. The candidates are kept for review.
- `unresolved`: no pin.

`--retry` re-checks every non-matched entry with address variants (street type spelled out or
abbreviated, ZIP dropped) and then Photon (OpenStreetMap). Unpinned records still load and stay
searchable, marked **Location needs review**. `build-data` flags spelling
differences, a missing street type, ZIP mismatches and invalid ZIPs for review.

## Drive pictures folders

**Primary: the workbook link.** Each record's **Open pictures in Drive** button opens the exact URL in the
workbook's "Private Drive pictures folder" column. Each source observation keeps its own link. The link is
served only through `/api/data` (signed in) and never appears in `dist/`, `public/` or the embed.

**Verification is separate from linking.** `drive-verification.json` records a read-only check made with
the Drive connector on 2026-12-11. For each pictures folder ID in the workbook, the check confirmed that
the folder exists, is named `pictures`, and sits under the address folder the workbook names. RG folders were also checked for files.

- `verified: true` → the drawer says **Drive access verified**.
- No entry, or not verified → **Folder linked from workbook**, with a note that access could not be verified in the import session.
- RG pictures folders are empty today → **No photos uploaded**.

Current result: 77 of 77 workbook folders verified (Atlas 33, USA Property Hunters 36, RG 8). Sharing
was not read or changed.

**Optional crawl.** `npm run drive:crawl` / `drive:match` (below) is still supported as a cross-check.
When the crawl disagrees with the workbook, the workbook link is kept and the difference is logged.

1. `GOOGLE_DRIVE_TOKEN=<token with drive.metadata.readonly> npm run drive:crawl` lists each source folder
   and its address folders. Read-only.
2. `npm run drive:match` matches each record to one address folder with exactly one `pictures` child.
