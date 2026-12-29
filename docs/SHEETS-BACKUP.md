# Google Sheets backup

RG Maps is the source of truth. The backup is a read-only copy of important activity in an RG-owned Google
spreadsheet. It does not depend on Acquisitions or GoHighLevel. Code: `server/backup.mjs`. Test: `tests/sheets-backup.mjs`.

**Status:** tested locally only, against a local stand-in for the Google Sheets API and against the file outbox
on the isolated 8090 build. It has not been connected to a real Google spreadsheet or tested on Render.

## How it works

1. A save goes to the RG Maps store first. After the save, the change becomes one or more backup rows. Each row
   has a unique Event ID made from the collection, the record ID and the record's change number, for example
   `EV:offers:OFR-20261229-9f1babc406:2`.
2. The rows are queued in the store (`backupevents`, on the same disk as the records) and written in the background.
   The save never waits for Google, and never fails because of it.
3. A failed write stays queued and is retried. Retries back off from 30 seconds up to 30 minutes, and every
   restart and every 60 seconds also checks the queue. Admins can press **Retry now**.
4. Before appending, the backup reads the tab's Event ID column. An event already in the sheet is marked done
   and not written again. This covers a write that succeeded but whose response was lost.
5. Activity tabs only grow. Updates and corrections are new rows; earlier rows are never changed.
6. **Backup Now** (admins) rewrites only the tabs named `Snapshot · …` with the current records. The first row
   says when it was taken and by whom. Activity tabs are not touched.
7. Rows are written as plain values (`RAW`), so text that starts with `=` is stored as text, never as a formula.

## Tabs

Every activity tab starts with the Event ID column.

| Workbook | Tab | What is in it |
|---|---|---|
| Main | Offers & Estimates | Offer Log entries (logged, status changes, links) and generated estimates. **Record type** separates *Offer* from *Generated estimate*. **Communicated to seller** is Yes (channel) for sent, countered, accepted and closed offers. Columns: property ID, amount or low/high, status, source, staff, timestamp |
| Main | Confirmed Closings | Closing submitted, confirmed, confirmation removed, and corrections to closed or confirmed deals. Columns: deal ID, contract and close dates, Days to Close, and the correction (field: before → after). **No dollar amounts:** a changed amount is only named ("Assignment fee changed") |
| Main | Comp Report History | Saved, downloaded, emailed and printed, with report ID, exact version, family and property ID. Previews are left out |
| Main | Seller Deal Map | Card published, update published and unpublished (drafts are left out); placements registered, edited, activated and deactivated; placement templates saved, edited and deleted |
| Restricted (optional) | Closing Financials | RG contract price, final dispo price, assignment fee and JV partner share at each closing event, and financial corrections (before → after) |
| Both | Snapshot · … | Created by Backup Now: the current offers and estimates, confirmed closings, reports with activity counts, cards, placements and templates. Financial amounts go only to the restricted workbook's snapshot |

**Not backed up:** raw homeowner address searches, seller and JV partner contact details, credentials,
photos, and report PDF files. Report emails (`sends`), saved lists, properties, zones and other records are
also left out. The report rows say *"Not backed up: no private Drive copy of this PDF"*: RG Maps does not
keep PDF copies in Drive, so a log row does not back up the PDF itself.

Records created before the backup was connected are not replayed as activity. Press **Backup Now** once
after connecting to copy their current state into the Snapshot tabs.

## Settings

Set these in the server environment, such as Render → Environment. Never put them in the repo, in logs or in the sheet.

| Setting | Value |
|---|---|
| `RG_MAPS_BACKUP_SHEET_ID` | The main backup spreadsheet's ID (the long part of its URL between `/d/` and `/edit`) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | The service account key: the JSON file's contents, or the same contents base64-encoded. This is shared with the existing offer-sheet sync, if that is set up |
| `RG_MAPS_BACKUP_FINANCE_SHEET_ID` | Optional. A second spreadsheet, with tighter sharing, for financial amounts and JV shares. Without it, those amounts are not backed up |
| `RG_MAPS_BACKUP_INTERVAL_SECONDS` | Optional. Retry check interval (default 60, minimum 15) |
| `RG_MAPS_STORE_DURABLE=1` with `RG_MAPS_DATA_DIR` on a persistent disk | Needed for the queue to survive restarts (see below) |

Test-only settings: `RG_MAPS_BACKUP_PROVIDER=outbox` writes the workbooks to `<data dir>/backup-outbox/*.json`.
`RG_MAPS_BACKUP_SHEETS_API` points at a local stand-in and only accepts `127.0.0.1` or `localhost`. Do not set
either on a staff server.

The tabs and header rows are created on the first write. The server log shows only
`Sheets backup: connected (…)` or `Sheets backup: not connected`, never the key.

## Google setup and sharing

1. In RG's Google Cloud project, enable the **Google Sheets API**. Create a service account (for example
   `rg-maps-backup`) and a JSON key for it. Store the key only in the server environment.
2. In RG's Google Workspace, create a spreadsheet, for example "RG Maps backup". Keep it private to RG:
   General access *Restricted*, never "Anyone with the link".
3. Share it with the service account's email (`…@….iam.gserviceaccount.com`) as **Editor**. This is the only
   account that writes to it.
4. Share it with staff as **Viewer**. The app is the source of truth, and staff edits in the sheet are not read back.
5. For financial amounts, create a second spreadsheet. Share it with the service account as Editor and only
   with the people allowed to see closing financials as Viewers. Set `RG_MAPS_BACKUP_FINANCE_SHEET_ID`.
6. Set the env values, restart, open **Backup** (account area, admins) and press **Backup Now**.

## Admin panel

**Backup** appears next to Sign out for admins only (`RG_MAPS_ADMINS`). The panel is on desktop and tablet
screens; the account area is hidden on phones. It shows:

- the connection state, the last successful sync, pending and failed counts, the last error and the last Backup Now;
- whether financial amounts go to a restricted workbook, and what the backup covers;
- **Retry now** and **Backup Now**.

When nothing is set, it says **Backup not connected** and names the missing settings. Normal app work continues.

The routes are `GET /api/backup`, `POST /api/backup/retry` and `POST /api/backup/snapshot`. All three are admin-only.

## Durability warning

The queue is stored with the records. On a host without a persistent disk, such as Render's free plan or any
server without `RG_MAPS_STORE_DURABLE=1`, **writes still waiting to be sent are lost on a restart or deploy**.
The records themselves are lost there too. The panel shows this warning when storage is temporary.
