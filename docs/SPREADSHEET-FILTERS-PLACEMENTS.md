# Spreadsheet filters, saved views, placement templates and Duplicate Placement

**Baseline:** commit `c60fa23` on `claude/happy-bardeen-4y0fhj` ("Spreadsheet View with filters and saved views; placement templates and duplicates").
**Status:** verified locally only. Not deployed and not tested on Render.

## Where each item was checked

| Label | What it means |
|---|---|
| **Local · 8090** | Checked on screen in the isolated review build at `http://127.0.0.1:8090/map`, built from `c60fa23`, on 2026-12-28. Its data folder is separate from real local records. It uses the fixture CRM and the outbox email and sheet providers. The test account has every role. Labelled test records were added there for this check: deals named `DOC-…` at public-place addresses, and placements and templates named `Doc check · …` on example.com pages. |
| **Local · automated** | Covered by the automated suites. Each one starts its own throwaway server and data: `tests/spreadsheet.mjs` (35 checks), `tests/placement-templates.mjs` (28 checks), and browser runs for filters (45), placements (36) and the spreadsheet (86). |
| **Render** | Not tested. `c60fa23` has not been deployed, and Render settings were not changed. Nothing in this document is confirmed on Render. |
| **Deferred** | Needs a live integration that was not connected for this check (see [Deferred live integrations](#deferred-live-integrations)). |

Screenshots from the 8090 check show test data. They are kept with the local review files, not in this repository.

---

## 1. Expanded spreadsheet filters

**Where:** Deal Map or Offer Map, then **Spreadsheet** (grid icon in the toolbar), then **Filters**.

**How it works:**
- The **Filters** button shows how many filters are active.
- Each active filter appears as a chip with ✕. **Clear Filters** removes them all.
- The map and the spreadsheet use the same filters. On the map, the map key lists the spreadsheet filters, with ✕, **Edit filters** and **Clear Filters**.
- CSV export uses the filtered rows and only the columns the person may see.
- A record with no value for a field is left out by that field's min/max. **Not recorded** (choice filters) or **Include not recorded** (ranges and dates) keeps or finds those records.

| Filter group | Filters |
|---|---|
| Property (both maps) | Property type, Bedrooms, Bathrooms, Bed / bath (exact pair, e.g. 3 bed / 2 bath), Square feet, Rehab level, ZIP, Offer Zone |
| Deal (Deal Map) | Deal status, Standard / JV, Lead source, Contract date, Closed date (recorded closing date), Days to Close, RG contract price, Final dispo price. Dates offer Last 30 / 90 days, Last 12 months, This year, Last year and a custom range. |
| Financial (Deal Map; financial access only) | Deal spread (dispo − contract, when both are recorded), Assignment fee (recorded), JV partner share |
| Pricing and offers (Offer Map) | Source, Listed price, ARV, Estimated repairs (choose whether min/max compare the **low end** or the **high end** of the saved range), Offer ceiling, Has offer history, Latest offer status, Latest offer date, Latest offer amount |
| Awaiting mapping | Assigned rep (Deal Map), Seller asking price (Offer Map) |

Some filters are the map's own controls, so changing them in either place changes both:
- Deal Map: status, lead source and ZIP.
- Offer Map: property type, beds, baths, square feet and rehab level (Layers).

| Check | Local · 8090 | Local · automated | Render |
|---|---|---|---|
| Drawer groups: Property, Deal, Financial | Verified | Verified | Not tested |
| Closed + ZIP 39204 + 3 bed / 2 bath + closed date Jun 1–30, 2026 + fee ≥ $10,000 lists only the deal meeting all five (13 → 1) | Verified | Verified | Not tested |
| Active count and one removable chip per filter | Verified | Verified | Not tested |
| CSV export contains only the filtered rows | Verified | Verified | Not tested |
| Map pins match the filtered rows; map key lists the filters | Verified | Verified | Not tested |
| Removing a filter on the map changes the spreadsheet | Verified | Verified | Not tested |
| Closed date "Not recorded" finds closings with no closing date | Not checked on 8090 | Verified | Not tested |
| Offer Map: repairs filter names the end it compares | Verified | Verified | Not tested |
| Offer Map: latest offer status narrows rows (82 → 1) and map pins | Verified (rows) | Verified (rows and pins) | Not tested |
| Bedrooms filter is the same as Layers › Beds; Clear Filters resets it | Not checked on 8090 | Verified | Not tested |
| Assigned rep and Seller asking price shown as Awaiting mapping | Verified | Verified | Deferred (needs CRM field mapping) |
| Staff without financial access see Financial filters as restricted, with no controls | Not checked on 8090 (its accounts all have financial access) | Verified | Not tested |

## 2. Saved Views

**Where:** in the spreadsheet, **View: …**. Views are saved separately for the Deal Map and the Offer Map, and are personal to the person who saves them.

**How it works:**
- A view saves the filters, sort, columns, column order and widths.
- After any change the toolbar shows **Unsaved changes**, with **Update Saved View** and **Save as New View**.
- **Clear Filters** resets the filters, but the named view stays selected and listed.
- **Financial access:**
  - Financial columns (Expected profit, Actual assignment fee) and financial filters (spread, assignment fee, JV share) are removed by the server when someone without financial access saves a view.
  - They are removed again when a view is listed for someone who no longer has that access.
  - Opening such a view says which filters were not applied.

| Check | Local · 8090 | Local · automated | Render |
|---|---|---|---|
| Save as New View saves and selects the view | Verified | Verified | Not tested |
| Clear Filters keeps the view selected; Unsaved changes, Update Saved View and Save as New View appear | Verified | Verified | Not tested |
| After a reload, reopening the view restores the same five filters, rows, columns and order | Verified | Verified | Not tested |
| Update Saved View saves the change and clears Unsaved changes; the server copy matches | Verified | Verified | Not tested |
| Save as New View from an edited view keeps both views with their own filters | Not checked on 8090 | Verified | Not tested |
| Server drops financial columns, sort and filters for staff without access | Not checked on 8090 | Verified | Not tested |
| A view is re-checked after financial access is removed | Not checked on 8090 | Verified (server restarted without the role) | Not tested |

## 3. Placement templates

**Where:** **Seller Deal Map**, then **Placements**.

**How it works:**
- Each placement now has an **Embed mode**: Responsive embed or Fixed iframe. **Copy Embed** copies the code for that mode.
- **Save as Template**, on a placement row or inside the editor, saves the width, height, embed mode and CTA (shown or not, label, destination, above or below) under a name, such as "Compact Funnel · CTA Above".
- A template has no page URL, embed code or activity. Saving one from the editor registers nothing.
- **Start from Template** opens the resizable preview with the template's settings:
  - Drag or type the size and confirm the CTA.
  - Enter the page URL (required) and confirm the name, then click **Register Placement**.
  - The placement gets its own id and records which template it came from.
- Only Seller Deal Map publishers can save or delete templates.

| Check | Local · 8090 | Local · automated | Render |
|---|---|---|---|
| Editor shows Embed mode (Responsive / Fixed iframe) | Verified | Verified | Not tested |
| Save as Template from a row and from the editor; the draft registers nothing | Verified | Verified | Not tested |
| Template stores width, height, mode and CTA, with no page or activity | Verified | Verified | Not tested |
| Duplicate template name refused with a reason | Not checked on 8090 | Verified | Not tested |
| Start from Template opens the preview at the template size with an empty page URL | Verified | Verified | Not tested |
| Dragging the preview edge changes the height (480 → 520) | Verified | Verified | Not tested |
| Registering requires the page URL | Verified | Verified | Not tested |
| Registered placement has its own id, the confirmed size and the template recorded | Verified | Verified | Not tested |
| Copy Embed copies the fixed iframe for a fixed placement | Not checked on 8090 | Verified | Not tested |
| Deleting a template leaves placements made from it unchanged | Not checked on 8090 | Verified | Not tested |
| Staff without publishing rights cannot save templates | Not checked on 8090 | Verified | Not tested |

## 4. Duplicate Placement

**Where:** Placements list, then **Duplicate** on a placement row.

**How it works:**
- The editor opens prefilled with the placement's size, embed mode and CTA. The name gets "(copy)" and can be edited.
- The page URL is empty and must be a different page. The server refuses the original's page after ignoring capitals, `www.`, a trailing slash, the `#section` and `utm_`/click-id parameters.
- The copy gets its own id, embed URL, on/off state and activity counts. Editing or deactivating it leaves the original's settings and history unchanged.

| Check | Local · 8090 | Local · automated | Render |
|---|---|---|---|
| Duplicate opens a prefilled editor with an empty page URL | Verified | Verified | Not tested |
| The original's page (`https://EXAMPLE.com/sold-homes/?utm_source=fb#map`) is refused | Verified | Verified | Not tested |
| Copy has its own id and embed, with the same size, mode and CTA | Verified | Verified | Not tested |
| Deactivating the copy leaves the original active | Verified | Verified | Not tested |
| Original settings and history unchanged | Verified | Verified | Not tested |
| Editing the copy's CTA leaves the original's CTA unchanged | Not checked on 8090 | Verified | Not tested |
| Copy works as an embed on a real host website or funnel | Deferred | Deferred (example.com only) | Not tested |

---

## Deferred live integrations

These were not connected for the checks in this document. Treat them as not yet verified.

| Integration | State in this build | What is deferred |
|---|---|---|
| GoHighLevel CRM field mapping | 8090 uses the fixture CRM | Assigned rep, seller asking price, deal name and contract status show as awaiting mapping until the opportunity fields are mapped |
| Live GoHighLevel CRM data | Fixture CRM | CRM-linked records were not exercised with real CRM data |
| Email sending | Outbox provider (nothing sent) | Delivery of offer and report emails |
| Google Sheet sync | Outbox provider | Writes to the live deal sheet |
| Host pages for placements | example.com page URLs only | Pasting embed code on a real website or GoHighLevel funnel, and conversions reported from those pages |
| Render deployment | Not deployed | Every check above on Render, including sign-in, durable storage and the production data folder |

## Known limits

- **Spread can be worked out by anyone.** Deal spread is limited to staff with financial access in filters, saved views and exports. But contract and dispo prices are visible to everyone, so anyone can work out the spread from them.
- **Offer Zone, not neighborhoods.** "Neighborhood or Offer Zone" is filtered by Offer Zone. The drawn neighborhood boundaries are not a filter.
- **Filters stay in the browser.** Filters a person sets are kept in that browser between visits. Only saved views follow the person to another browser.
