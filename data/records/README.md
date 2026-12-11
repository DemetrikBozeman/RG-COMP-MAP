# Property records loaded into RG Maps (live mode)

One CSV per source. **Property-level columns only**: no seller names, phones or emails.
`npm run geocode` geocodes new addresses with the US Census geocoder and caches them in
`geocode-cache.json`. `npm run data` then rebuilds `data/live/*.json`. The server returns
those files only to signed-in users. They never go into `dist/`.

| File | Source | Status |
|---|---|---|
| `rg-closings.csv` | RG Deal sheet (8 closed deals) | loaded |
| `atlas.csv` | Atlas export | **awaiting export**: drop the file here with the columns below |
| `usa-property-hunters.csv` | USA Property Hunters export | **awaiting export** |

Columns (header row required, extra columns ignored):

```
address,city,zip,type,rehab_level,agreement_price,dispo_price,beds,baths,units,sqft,rented,note[,status,close_date]
```

- `rehab_level`: `light cosmetic`, `turnkey` or `light` → Light. `moderate` or `medium` → Medium. `heavy` or `heavy rehab` → Heavy.
- `status` (optional): `offer_made`, `under_contract`, `marketing`, `assigned` or `closed`. Defaults to `closed`.
- `close_date` (optional): ISO date (`2025-10-29`).
