# Backup and recovery

RG Maps is the source of truth. Recovery has three layers:

| Layer | What it is | Restores the app? |
|---|---|---|
| Durable disk | Records, photos and the Sheets write queue on a persistent disk. Every write is flushed to disk before it is confirmed | It *is* the app's data |
| Recovery exports | Scheduled, versioned bundles of every record, plus photo files, in private storage away from the app's disk | **Yes**: `scripts/restore-export.mjs` |
| Google Sheets activity log | Append-only, readable rows for offers and estimates, closings, report activity and Seller Deal Map publishing | No: it is the readable copy for staff |

Code: `server/store.mjs` (durable writes), `server/exports.mjs` (exports and restore), `server/backup.mjs` (Sheets
log), `server/google-auth.mjs` (Google sign-in). Tests: `tests/recovery.mjs` and `tests/sheets-backup.mjs`.

**Status:** everything has been tested locally only, against a local stand-in for Google sign-in, Sheets and Drive,
with isolated test data. Nothing is connected to a real Google project, Render setting or production data.

## Google sign-in (no service-account keys)

**Production plan (decided): option 2, OAuth offline access with an RG-managed Google account.** `iam.disableServiceAccountKeyCreation` stays on, and the app calls the Sheets and Drive REST APIs directly. Option 1 is documented and tested in case RG later moves to a Render Pro workspace. Both unattended options work on our host (Render):

| Option | How it works | Needs | Status |
|---|---|---|---|
| **1. Keyless workload identity** (not chosen: needs Render Pro) | Render gives the service a short-lived OIDC token. Google STS exchanges it, then the app impersonates a service account. No key ever exists | Render **Pro workspace** ($25/month plus compute). In Google Cloud: a workload identity pool, a provider and a service account | Supported by Render ([docs](https://render.com/docs/oidc)). Tested against the stand-in |
| **2. OAuth offline access** (production plan) | An RG-managed Google account approves RG Maps once. The server keeps the refresh token and renews short-lived tokens | An OAuth client (Desktop app, consent screen user type *Internal*). Any Render plan | Tested against the stand-in |

The app picks workload identity when its credential file is present, otherwise OAuth. A legacy
`GOOGLE_SERVICE_ACCOUNT_JSON` key still works, but RG's policy blocks creating one.

### Option 1: keyless workload identity on Render

1. **Render (workspace owner):** upgrade the workspace to Pro. Note the workspace ID (`tea-…`) and the service ID (`srv-…`).
2. **Google Cloud (project owner, or IAM and workload identity pool admins):**
   ```
   gcloud services enable iam.googleapis.com sts.googleapis.com iamcredentials.googleapis.com sheets.googleapis.com drive.googleapis.com
   gcloud iam workload-identity-pools create render --location=global
   gcloud iam workload-identity-pools providers create-oidc render-oidc --location=global --workload-identity-pool=render \
     --issuer-uri="https://oidc.render.com/<WORKSPACE_ID>" --attribute-mapping="google.subject=assertion.sub" \
     --attribute-condition='assertion.sub == "workspace:<WORKSPACE_ID>:environment:<ENV_ID or default>:service:<SERVICE_ID>"'
   gcloud iam service-accounts create rg-maps-backup --display-name="RG Maps backup"
   gcloud iam service-accounts add-iam-policy-binding rg-maps-backup@<PROJECT_ID>.iam.gserviceaccount.com \
     --role=roles/iam.workloadIdentityUser \
     --member="principal://iam.googleapis.com/projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/render/subject/workspace:<WORKSPACE_ID>:environment:<ENV_ID or default>:service:<SERVICE_ID>"
   ```
   If the organization restricts allowed identity providers (`constraints/iam.workloadIdentityPoolProviders`), an
   Org Policy admin must allow `https://oidc.render.com/<WORKSPACE_ID>`.
3. **Sharing:** share the backup workbook(s) with `rg-maps-backup@<PROJECT_ID>.iam.gserviceaccount.com` as **Editor**.
   A service account has no Drive storage of its own, so the export folder must be in a **Shared drive**. Add the
   service account to that Shared drive as **Content manager**, with RG staff limited to the people allowed to
   restore. Check that RG's Workspace edition includes Shared drives.
4. **Render environment:** set `GCP_WORKLOAD_IDENTITY_PROVIDER=projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/render/providers/render-oidc`
   and `GCP_SERVICE_ACCOUNT_EMAIL`, then redeploy. Render writes the credential file and sets `GOOGLE_APPLICATION_CREDENTIALS`.
   Do not set that variable yourself.

### Option 2: OAuth offline access (RG-managed account)

1. In RG's Google Cloud project, enable the Sheets and Drive APIs. Set the OAuth consent screen to **Internal**:
   only RG accounts can approve it, and it needs no Google verification. Internal apps also don't get the 7-day
   refresh-token expiry that applies to External apps in Testing.
2. Create an OAuth client of type **Desktop app**.
3. On a computer with a browser, run this as the RG-managed account, for example a shared
   `rg-maps-backup@rgbuyshomes.com` mailbox kept by RG IT:
   ```
   GOOGLE_OAUTH_CLIENT_ID=… GOOGLE_OAUTH_CLIENT_SECRET=… node scripts/google-authorize.mjs --out ~/rg-maps-refresh-token.txt --create-folder
   ```
   It asks for Sheets plus `drive.file` (only files RG Maps creates) with offline access and PKCE. It writes the
   refresh token to the file without printing it, and it creates the private "RG Maps recovery exports" folder
   and prints its ID.
4. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN` (the file's contents),
   `GOOGLE_OAUTH_ACCOUNT` and `RG_MAPS_EXPORT_DRIVE_FOLDER_ID` on the host. Then delete the file.
5. Share the backup workbook with that account as Editor. Keep the export folder private to that account and the
   people allowed to restore.

The token stops working if the account is suspended or deleted, its password is reset with sign-out of all apps,
an admin or the user removes RG Maps' access, or Workspace API controls block the app. The panel then shows the
sign-in error as needing attention. Re-run step 3 to fix it.

## Recovery exports

- **Schedule:** every `RG_MAPS_EXPORT_INTERVAL_HOURS` (default **6**), at start-up when one is due, after a failure
  every 15 minutes, and on **Export now** (admins).
- **What a run writes:** a new bundle, `rg-maps-export-<UTC time>.json.gz`, which is never overwritten. It holds
  every record of every collection, the audit log, and a manifest with counts and SHA-256 checksums. Each photo
  file is written once as `rg-maps-file-<sha256>` and shared by later bundles. The bundle is written last, so it
  never refers to a missing file. Drive uploads are checked against Drive's MD5; directory writes are read back and compared.
- **Retention:** the newest `RG_MAPS_EXPORT_KEEP` bundles are kept (default 120, which is 30 days at 6 hours).
  Photo files are never deleted.
- **Destination:** a private Google Drive folder (`RG_MAPS_EXPORT_DRIVE_FOLDER_ID`), or a directory on separate
  storage (`RG_MAPS_EXPORT_DIR`, refused inside `RG_MAPS_DATA_DIR`).
- **Sensitive data:** the bundles contain closing financials, JV partner details and seller contact details from
  offer proofs and report emails. Keep the folder restricted. Bundles are not separately encrypted.

### What a restore brings back

Every record of every collection:
- saved lists and their entries, list templates;
- the Offer Log and generated estimates;
- closings and deals, including corrections, confirmations, financials and JV details;
- properties and assessments;
- offer zones and neighborhoods, offer ranges, pin corrections, saved locations;
- comp report versions (snapshot and stored HTML), report activity, report email records;
- Seller Deal Map cards (drafts and published), proof maps, placements, placement stats and templates;
- photo records **and the photo files**;
- attachments, opportunity links, activity notes, Buy Box rules, offer proofs, saved spreadsheet views, app settings, and the Sheets queue;
- the audit log.

### What cannot be recovered from an export

- **Staff accounts and password hashes** (`RG_MAPS_USERS` or the users file): re-enter them from the host
  settings or password manager.
- **Server settings and secrets**, including the Google sign-in and `RG_MAPS_SECRET`: re-enter them on the host.
  Staff sign in again.
- **Deal sheet and market data** in `data/live`: this is code in Git, rebuilt by the data scripts.
- **Report PDFs:** RG Maps never stores PDFs. Each version keeps its snapshot and HTML and reprints from them.
  A PDF someone saved on their own computer is not in the export.
- **Email as delivered:** the export keeps who, when and which report version, not the provider's copy of the message.
- **Fixture outboxes:** test files only.
- **Photo files missing from the disk:** the export lists any photo record without a file, and the panel flags them.
- **Work saved after the newest export.**

### Restore

```
node scripts/restore-export.mjs --from-drive <folder id> --list
node scripts/restore-export.mjs --from-drive <folder id> --into /var/data-restore         # newest bundle
node scripts/restore-export.mjs --from-dir <downloaded folder> --pick rg-maps-export-….json.gz --into ./restored
```

The script checks every checksum before writing anything. It refuses any directory that already holds files, so
it cannot overwrite a running app. Start a fresh app with `RG_MAPS_DATA_DIR` pointing at the restored directory,
check it, then switch over. Run `--from-drive` where the Google sign-in variables are set, such as the Render shell.

## How much work could be lost

| Event | Lost |
|---|---|
| App crash, restart or deploy, with the persistent disk | Nothing that was confirmed to the user. Queued Sheets writes are sent once after the restart |
| Disk lost or corrupted, restored from the newest export | Up to **6 hours** of work (one export interval). Sheets-logged activity from that window is still readable in the sheet, but must be re-entered |
| Exports failing | The window grows until they work again. The panel flags any failure immediately, and an overdue export after 12 hours |
| No persistent disk (Render free plan) | Everything since the last export, on every restart or deploy |

To lose less, lower `RG_MAPS_EXPORT_INTERVAL_HOURS`, for example to 1. Each run is a full bundle (about 15 KB of
compressed records today) plus only the new photos. Render's own daily disk snapshots are a further fallback.

## Google Sheets activity log

Saves go to RG Maps first. Each change becomes rows with a unique Event ID, queued on the disk and appended in the
background. Before appending, the app reads the Event ID column, so a write whose response was lost is never
duplicated. A write that hangs times out after 30 seconds and is retried. Activity tabs only grow. **Backup Now**
replaces only the `Snapshot · …` tabs.

| Workbook | Tab | Contents |
|---|---|---|
| Main | Offers & Estimates | Offers and generated estimates, kept apart by Record type and "Communicated to seller" |
| Main | Confirmed Closings | Closing submitted, confirmed, confirmation removed, and corrections (dates, Days to Close, before → after). No amounts |
| Main | Comp Report History | Saved, downloaded, emailed and printed, with the exact version |
| Main | Seller Deal Map | Card published, updated and unpublished; placement and template changes |
| Restricted (optional) | Closing Financials | Prices, fee and JV share, and financial corrections |

Raw homeowner searches, seller and JV partner contact details, credentials and report PDFs are never written to a sheet.

## Admin panel

**Backup** sits next to Sign out, for admins on desktop and tablet. The panel shows:

- **Needs attention:** temporary storage, no export destination, a failed or overdue export, failed or stuck Sheets
  writes, photos missing from the disk, and legacy key sign-in;
- **Recovery exports:** last successful export (records, files, size), next run, versions kept, how much could be
  lost, what a restore brings back and what it doesn't, and **Export now**;
- **Sheets log:** sign-in method, last successful sync, pending and failed writes, **Retry now** and **Backup Now**.

The routes are `GET /api/backup`, `POST /api/backup/retry`, `POST /api/backup/export` and `POST /api/backup/snapshot`. All are admin-only.

## Settings

| Setting | Purpose |
|---|---|
| `RG_MAPS_DATA_DIR`, `RG_MAPS_STORE_DURABLE=1` | Records and queue on the persistent disk (Render: `/var/data`) |
| `RG_MAPS_BACKUP_SHEET_ID` | Main Sheets activity workbook |
| `RG_MAPS_BACKUP_FINANCE_SHEET_ID` | Optional restricted workbook for amounts |
| `RG_MAPS_EXPORT_DRIVE_FOLDER_ID` or `RG_MAPS_EXPORT_DIR` | Recovery export destination |
| `RG_MAPS_EXPORT_INTERVAL_HOURS`, `RG_MAPS_EXPORT_KEEP` | Schedule (default 6) and versions kept (default 120) |
| `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT_EMAIL` | Keyless sign-in (Render Pro) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN`, `GOOGLE_OAUTH_ACCOUNT` | OAuth sign-in |

Test-only settings, which accept only `127.0.0.1` or `localhost`: `RG_MAPS_BACKUP_SHEETS_API`,
`RG_MAPS_EXPORT_DRIVE_API`, `RG_MAPS_GOOGLE_OAUTH_TOKEN_URL`, `RG_MAPS_GOOGLE_AUTH_URL`. There is also
`RG_MAPS_BACKUP_PROVIDER=outbox`. Never set these on a staff server.

## Cost and owner access (not applied)

| Item | Cost | Who |
|---|---|---|
| Persistent disk: paid instance plus 1 GB disk, already in `render.yaml` and awaiting approval | About $7/month (smallest paid instance) plus $0.25/month | Render workspace owner |
| Keyless sign-in: Render Pro workspace (not needed with the OAuth plan) | $25/month plus compute | Render workspace owner |
| Workload identity pool, provider and service account | Free | Google Cloud project owner, plus an Org Policy admin if providers are restricted |
| Sheets and Drive APIs; Drive storage | Free; storage comes from RG's Workspace pool | Workspace admin (Shared drive for option 1) |
| OAuth sign-in (production plan) | Free | Cloud project owner (OAuth client), RG IT (managed account) |
