# Property records loaded into RG Maps (live mode)

**Property-level data only**: no seller names, phones or emails. Everything here is private.
The server returns `data/live/*.json` only to signed-in users. Nothing in this folder or in
`data/live/` is copied into `dist/` or `public/`.

Pipeline:

```
npm run geocode        # US Census geocoder for new addresses → geocode-cache.json
npm run drive:crawl    # (needs Drive access) lists the source folders → drive-index.json
npm run data           # drive:match → drive-links.json, then build-data → data/live/*.json
```

## Sources

| File | Source | Notes |
|---|---|---|
| `rg-closings.csv` | RG deal sheet: the 8 closed deals | The deal record of truth. Simple schema, below. |
| `packets/*.csv` | Comp-packet index exports (Atlas, USA Property Hunters, RG rows) | Every CSV in `packets/` is read. Drop a newer export in beside the old one, or replace it. |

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
| Private Drive address folder / pictures folder | `drive-links.json` candidates | **Never trusted as-is.** Used only as a cross-check after the Drive match. |

Unknown values stay blank (`null`). Rows with no packet status and no PDF page are listed on the
live site only. They are reported in `sources.json → review.notImported` and are not imported.

## Matching key and re-imports

- **Record ID**: `<source>:<slug(normalized street, city)>`, e.g. `atlas:1910-deborah-st-pearl`.
  The street is normalized by `scripts/normalize.mjs`. That means lower case, and street types and
  directions abbreviated **by position**, so Drive/Dr, Street/St, Cove/Cv, South/S all match. A
  "Lane" or "South" inside a street name is left alone. Explicit units (`A and B`, `Unit 2`,
  `Apt 3`) are part of the key.
- **Observation key**: `observedDate | pdfPage | statusPacket | packetPosted | livePosted`.
  Re-importing the same CSV, or the same rows in a second file, replaces those observations, so
  nothing is duplicated. A later capture of the same property, with a new date or price, is
  added as another observation under the same record.
- The same property listed by two sources keeps one record per source, cross-linked with `alsoListedBy`.

## Geocoding

`npm run geocode` writes `geocode-cache.json` entries with a `status`:

- `matched`: a pin is placed.
- `ambiguous`: no pin. The candidates are kept for review.
- `unresolved`: no pin.

Unpinned records still load and stay searchable, marked "not on map". `build-data` flags spelling
differences, a missing street type, ZIP mismatches and invalid ZIPs for review.

## Drive pictures folders

Layout: RG Comp project → source → property address → `pictures`. The source folder IDs are in
`drive-sources.json`.

1. `GOOGLE_DRIVE_TOKEN=<token with drive.metadata.readonly> npm run drive:crawl` lists each source
   folder, its address folders, and their children, with a file count for `pictures`. Read-only:
   it never changes files or sharing.
2. `npm run drive:match` matches each record to an address folder. It uses the normalized street
   plus city/ZIP where the folder name has them (Atlas names carry the full address; USA Property
   Hunters and RG carry the street only). It then requires exactly one child folder named
   `pictures`. Only then is the link `verified` and stored as that pictures folder's URL.
   - Several equal matches → `ambiguous`, with candidates and no link.
   - No match → `unmatched`.
   - Address folders that no record uses are listed under `extras`.
3. `npm run data` copies verified links into `data/live/comps.json` and `deals.json`. The signed-in
   drawer shows **Open pictures in Drive** for verified links only, and **No photos uploaded** when
   the pictures folder is empty.

Without `drive-index.json`, every link stays `unverified` and no button is shown.
