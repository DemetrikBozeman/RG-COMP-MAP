# RG Comp Map: Jackson, MS

A map-first analytics app for RG Buys Homes. It has three surfaces that share one live MapLibre map stack:

| Surface | File | What it does |
|---|---|---|
| **Deal Map** | `index.html#deals` | RG deals clustered at metro zoom, splitting into status-coloured pins as you zoom in. Hover a pin for a photo card. Click or tap one to open the deal drawer (gallery, prices, condition, beds/baths, nearby deals). The map stays in place while the drawer is open. |
| **Offer Map** | `index.html#offers` | Real ZIP (ZCTA) boundaries with offer ranges for the chosen rehab tier. Hover or focus a zone for a preview. Click or tap to lock it and see the comps behind the range. Switching the tier (Light / Medium / Heavy, or keys `1` `2` `3`) updates the guidance, the labels, the evidence list and the comps on the map together. |
| **Seller embed** | `embed.html` (preview: `embed-demo.html`) | A compact widget that shows only public deals (Closed / Assigned), at locations offset by roughly 250–450 m, with no prices. It has a "Request my cash offer" button and fits both a 390 px phone funnel and a full desktop page. |

## Milestone walkthrough (real interactions, recorded)

`docs/demo/walkthrough-desktop.webm` records `scripts/demo-walkthrough.cjs` driving real mouse input in Chromium. The numbered screenshots next to it show each step:

1. Whole metro → click the largest cluster repeatedly until individual pins appear (`01`–`05`)
2. Hover a pin for the photo card, then click it to open the deal drawer and browse the gallery (`06`–`08`)
3. Switch to **Offer Map** (`09`)
4. Hover West Jackson (ZIP 39209) for its range, tier and evidence count, then click to lock it. The boundary pulses and the map frames it (`10`–`11`)
5. Change the tier Medium → Light → Heavy. The range, the evidence list and the comps on the map all update (`12`–`13`)
6. Hovering a list row highlights its comp on the map. Clicking a comp on the map highlights and scrolls to its row (`14`–`15`)
7. Search "Riverside" → the map flies to the street and lists matching deals and comps (`16`–`17`)

Mobile (bottom drawer) and embed captures are also in `docs/demo/`.

## Run

```bash
npm install
npm run dev          # http://localhost:5173  (embed: /embed.html, embed preview: /embed-demo.html)
npm run build        # static site in dist/ (relative base, deployable anywhere)
npm run data         # rebuild public/data/* from data/
```

To re-record the walkthrough: `npm run build && npx vite preview --port 4173 &`, then `npm run demo`. It uses a globally available Playwright, and `MOBILE=1` emulates a phone viewport.

## Data: what's real and what's sample

| Data | Source | Status |
|---|---|---|
| Basemap | OpenFreeMap vector tiles (OpenMapTiles schema), restyled to charcoal in `src/basemap.ts` | Real |
| Zone boundaries | 2020 US Census ZCTA polygons for 24 Jackson-metro ZIPs (TIGERweb) → `data/raw/zcta.geojson` | Real |
| Approved pricing | `data/pricing.json`, transcribed from RG's *Jackson MS Wholesale Cheatsheet* and *jackson_offer_knowledge_base.xlsx*: ARV by ZIP, Light/Medium/Heavy repair bands, MAO formula, the 65% conservative-ZIP rule, map anchors | Real (RG docs) |
| Review Needed zones | Every ZIP not in the cheat sheet. Where the knowledge base has a map anchor (Pearl, Flowood, Clinton, Richland), it is shown as a *draft anchor (not approved)* | Real (RG docs) |
| Street locations | 191 points on real streets, sampled with Photon reverse geocoding (OSM) → `data/raw/streets.json` | Real |
| Comps and deals | Seeded, deterministic **sample** records generated on those streets by `scripts/build-data.mjs` (house numbers, prices, dates, statuses) | **Sample** |
| Property photos | Procedural illustrations (`src/photos.ts`), labelled "illustration" in the UI | **Placeholder** |

**How a zone's offer range is computed:** take the middle 50% (P25–P75) of as-is investor sales in that zone at the selected rehab tier, then subtract RG's assignment target. The knowledge base gives that target as about $6.5K for small deals, $10K typical and $15K for higher-value deals. The cheat-sheet formula (MAO = ARV × 70% (65% in 39209/12/13/04) − (repairs + $10K) − $8K − $10K) appears alongside as a *formula check*. When it comes out negative, which it does for most low-ARV Jackson ZIPs, the panel flags the zone for manual review.

To connect real data, replace `public/data/comps.json` and `deals.json` (types in `src/data.ts`) with exports from the Acquisitions and Dispositions apps, and swap `dealPhotos()` for media URLs. Zones become "approved" by adding them to `data/pricing.json → approved`.

## Seller embed

```html
<iframe src="https://<host>/embed.html" style="width:100%;height:560px;border:0" title="Homes RG has bought"></iframe>
```

- `?cta=https://your-funnel/page` sends the button to an existing funnel. Without it, an inline form posts `{ type: 'rg:offer-request', address, name, phone }` to the host page via `postMessage`. Nothing is sent to a server.
- `?zip=39209` opens the map on one ZIP.
- Only deals with `public: true` are loaded. Pin positions are offset deterministically, the map is capped at zoom 15, and prices are never rendered.

## Interaction notes

- **Motion:** camera moves use `flyTo`/`fitBounds`/`easeTo` with a selection pulse. Animation turns off under `prefers-reduced-motion` or with the "Motion" toggle at the bottom left: cameras jump and CSS transitions are removed.
- **Panel / drawer:** on desktop the side panel is a persistent map inset, so fly-to and fit never hide the target behind it. Under 760 px it becomes a bottom drawer (peek / half / full, drag or tap the handle) and the map inset follows the drawer height.
- **Keyboard:** `/` focuses search. Arrow keys and Enter work in the suggestions. `Esc` goes back. Zone and comp rows highlight their map feature on focus as well as on hover.
- **Search:** suggestions cover zones, ZIPs, streets, deal addresses and comp addresses. Picking a street frames every record on it. Pressing Enter on free text geocodes through Photon (bounded to the metro) and lists RG records within ¾ mile.

## Structure

```
src/app.ts         app controller: modes, Offer Map zones/comps, Deal Map, panel views, search wiring
src/deal-layer.ts  shared clustering + pins + hover photo card (used by app and embed)
src/embed.ts       seller widget
src/search.ts      local search index + combobox
src/sheet.ts       mobile bottom drawer
src/basemap.ts     charcoal restyle of the OpenFreeMap dark style
src/photos.ts      placeholder property imagery
scripts/build-data.mjs        builds public/data/* from data/
scripts/demo-walkthrough.cjs  records the milestone walkthrough
```
