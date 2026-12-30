# DocWatch

[![CI](https://github.com/TNL-37/DocWatch/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/TNL-37/DocWatch/actions/workflows/ci.yml)

Track live changes across Google Docs, Google Sheets, Google Drive files, and local uploads - with exact line/cell diffs, version history, keyword/cell alerts, device push notifications, and plain-English AI summaries.

**Live App:** https://doc-watch.vercel.app

## Features

- **Google Docs:** Paragraph, heading, list, and table diffs via the Google Docs API (with Drive export fallbacks).
- **Google Sheets:** Cell-by-cell value and formula diffs across all tabs via the Google Sheets API (with CSV fallbacks).
- **Google Drive Binary Files (`.docx`, `.xlsx`, `.pdf`, `.csv`, `.txt`):** Server-side content extraction via Drive `alt=media` for real content diffs instead of metadata only. Scanned PDFs, unsupported formats, or oversized files fall back to metadata tracking (size, modified time, checksum).
- **Local File Uploads:** Resumable uploads for `.docx`, `.xlsx`, `.csv`, `.pdf`, and `.txt` up to 50 MB, with gzip-compressed snapshots and SHA-256 deduplication.
- **Bento Workspace (Light & Dark Mode):** Responsive layout across phones, tablets, and desktops with single-finger vertical scrolling, Activity (split/unified diffs + AI summaries), Content (document & searchable spreadsheet viewer), Keyword alerts, and Versions (history + original downloads).
- **Auto-Syncing:** 20-second foreground checks while the tab is open and visible, plus a 1-minute background worker (`pg_cron` + `pg_net`) and live UI updates via Supabase Realtime.
- **AI Summaries:** Grouped 2-minute change batches summarized in plain English via Google Gemini (`gemini-3.5-flash-lite`).
- **Alerts & Push Notifications:** In-app Alerts inbox and Web Push notifications (`/push-sw.js`) that deep-link straight to the updated file (`/?file=<uuid>`).
- **Google Picker & Selective Access (`drive.file`):** Choose private Drive files through Google Picker with non-restricted `drive.file` OAuth scope instead of requesting full-Drive read access.
- **Visual & Media Change Tracking:** Detects formatting edits (such as bold/color changes) and embedded image/chart/drawing updates after an initial quiet baseline, with banners inside the diff view.
- **Diff Filters, Alert Digest & Snapshot Deep Links:** Filter diffs by text/`/regex/` or ignore whitespace-only edits, copy grouped plain-text alert digests, and copy client-side base64url-encoded snapshot deep links via `/?share=...` (no server-side token, expiry, or revocation).
- **PWA & Storage Meter:** Installable web app (`manifest.webmanifest`, Workbox `sw.js`, maskable icons, `orientation: any`, safe-area support) and per-user storage meter against a 1 GB cap (80% warning threshold).

## Install on iOS, Android & Desktop

DocWatch ships as an installable Progressive Web App (PWA) with standalone display, notch/home-indicator safe areas, and automatic updates from Vercel:

- **iOS (Safari):** Open `https://doc-watch.vercel.app`, tap **Share**, then tap **Add to Home Screen**.
- **Android (Chrome):** Open `https://doc-watch.vercel.app`, tap the menu (`⋮`), and tap **Install app** (or **Add to Home screen**).
- **Desktop (Chrome / Edge):** Open `https://doc-watch.vercel.app` and click the **Install** icon in the address bar.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, React Router 7, `lucide-react`, `vite-plugin-pwa`, `fflate`, `fast-xml-parser`, `pdfjs-dist`, `tus-js-client`
- **Backend:** Supabase PostgreSQL (RLS enabled on all 13 `public` tables), Auth (PKCE), Storage (private `tracked-files` bucket, 50 MB limit), Realtime, `pg_cron`, `pg_net`, Edge Functions (Deno + `unpdf`)
- **AI:** Google Gemini `gemini-3.5-flash-lite` (`generateContent` REST API)
- **Hosting:** Vercel (auto-deploys from `main`)

## Parsing Limits

| Source / Format | Limit | Notes |
| --- | --- | --- |
| Local uploads | 50 MB | Resumable upload to private `tracked-files` bucket |
| Drive `.docx` / `.xlsx` | 15 MB | Paragraphs/tables or tabs/values/formulas |
| Drive `.pdf` | 10 MB, 200 pages / 1.5M chars | Text-layer PDFs; scanned PDFs track metadata |
| Drive `.csv` / `.txt` | 10 MB | Full table or text diffing |
| Spreadsheets | 3,000 rows x 50 cols / tab | 60,000 non-empty cells total |

## Project Structure

```text
src/
  components/   AddSourceModal, AlertDigestBar, AlertsInbox, AppShell, AuthGuard, DiffDetailView,
                FileWorkspace, GoogleConnectCard, GoogleLogo, NotificationsCard,
                SnapshotViewer, SourceIcon, StorageMeter, WatchlistPanel
  lib/          fileParser, filesApi, format, notifications, supabase, time, watchApi
  pages/        AuthCallbackPage, DashboardPage, LoginPage, ResetPasswordPage, SettingsPage
  styles/       bento.css, workspace.css, phase3.css

supabase/
  config.toml   Edge Function settings (verify_jwt = false; auth checked in code)
  functions/    drive-browse, files-add-link, files-get-diff, files-remove,
                files-sync-now, files-upload-commit, google-oauth-start,
                google-oauth-callback, google-oauth-disconnect, push-test, sync-worker
  _shared/      crypto, diffEngine, driveBinaryParser, geminiSummary, googleDrive,
                googleOAuth, http, snapshot, syncCore, watchlist, webPush
```

## Local Development

```bash
npm install
npm run dev
```

Run lint, type-check, and production build checks:

```bash
npm run check
```

## Running Tests

Frontend unit tests (Vitest + v8 coverage - **8 files, 43 tests**):

```bash
npm test
npm run test:coverage
```

Coverage thresholds enforced in `vitest.config.ts` across `src/lib/fileParser.ts`, `src/lib/format.ts`, and `src/lib/time.ts`: **75% statements / 65% branches / 90% functions / 75% lines**. Latest measured coverage (Dec 31, 2026): **79.41% statements / 67.75% branches / 93.22% functions / 79.34% lines** (`fileParser.ts`: 76.48% / 62.65% / 91.48% / 76.33%; `format.ts`: 100% / 98.64% / 100% / 100%; `time.ts`: 100% / 100% / 100% / 100%).

Edge Function unit and auth tests (Deno 2.x - **47 tests**, including Gemini prompt-hardening and request telemetry suites):

```bash
deno test --node-modules-dir=none --allow-env supabase/functions/_shared/ supabase/functions/auth_test.ts
```

Database RLS, Storage, abuse-control, and webhook-channel tests (pgTAP - **97 assertions across 2 files**: `01_rls_and_storage.sql` [82] and `02_abuse_controls_and_webhooks.sql` [15]; runs automatically in GitHub Actions CI; local run requires Docker):

```bash
npx supabase start
npx supabase test db
npx supabase stop
```

Automated dependency updates are configured via `.github/dependabot.yml` (weekly checks for `npm` and `github-actions`).

## Environment Variables & Edge Function Secrets

### Frontend variables (`import.meta.env.*`)

Set these in `.env.local` (local dev) and **Vercel -> Project Settings -> Environment Variables** (production). See `.env.example`:

| Variable | Required | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Required | Supabase project URL (`https://<YOUR_PROJECT_REF>.supabase.co`), used by Supabase client and resumable TUS uploads (`src/lib/env.ts`, `src/lib/resumableUpload.ts`). |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Required | Supabase publishable/anon key for browser API calls and TUS uploads (`src/lib/env.ts`, `src/lib/resumableUpload.ts`). |
| `VITE_GOOGLE_CLIENT_ID` | Required (for Drive) | Google OAuth 2.0 Web client ID (`src/lib/env.ts`). |
| `VITE_GOOGLE_API_KEY` | Required (for Picker) | Browser API key restricted to your live origin and **Google Picker API** only. Save as **Config** (not Secret) in Vercel. |
| `VITE_VAPID_PUBLIC_KEY` | Optional (for Push) | URL-safe base64 Web Push public key matching `VAPID_PUBLIC_KEY` (`src/lib/notifications.ts`). |

### Edge Function secrets (`Deno.env.get(...)`)

Set user-managed secrets in **Supabase Dashboard -> Edge Functions -> Secrets** (or `npx supabase secrets set`). Runtime variables are injected automatically by Supabase:

| Name | Required | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Auto-injected | Project base URL (`_shared/http.ts`). Provided automatically by the Supabase Edge Functions runtime. |
| `SUPABASE_SERVICE_ROLE_KEY` | Auto-injected | Privileged server key for `createAdminClient()` (`_shared/http.ts`). Provided automatically by Supabase; never expose to the browser. |
| `SB_SECRET_KEY` | Optional fallback | Alternate server secret key read only if `SUPABASE_SERVICE_ROLE_KEY` is unset (`_shared/http.ts`). |
| `TOKEN_ENCRYPTION_KEY` | Required | AES-256-GCM key used to encrypt Google OAuth tokens and PKCE verifiers (`_shared/crypto.ts`). **Must decode to exactly 32 bytes** (either 64 hex chars or base64 decoding to 32 bytes). |
| `GOOGLE_CLIENT_ID` | Required | Google OAuth 2.0 Web client ID (`_shared/googleOAuth.ts`). |
| `GOOGLE_CLIENT_SECRET` | Required | Google OAuth 2.0 Web client secret (`_shared/googleOAuth.ts`). |
| `GOOGLE_API_KEY` | Optional | Separate server-only API key for unauthenticated reads of public Sheets/Drive files (`_shared/googleDrive.ts`). Do not reuse the browser Picker key. |
| `GOOGLE_DRIVE_SCOPE_MODE` | Recommended (`file`) | Set to `file` to request selective `drive.file` OAuth scope instead of restricted `drive.readonly`. |
| `GOOGLE_CLOUD_PROJECT_NUMBER` | Required (for Picker) | Google Cloud project number passed by `google-picker-token` as the Picker `appId`. |
| `GEMINI_API_KEY` | Required (for AI) | Google AI Studio key for `gemini-3.5-flash-lite` change summaries (`_shared/geminiSummary.ts`). |
| `APP_ALLOWED_ORIGINS` | Required (prod) | Comma-separated CORS/redirect origin allowlist, e.g. `https://<YOUR_VERCEL_DOMAIN>,http://localhost:5173` (`_shared/http.ts`). Falls back to localhost defaults when unset. |
| `APP_DEFAULT_RETURN_URL` | Optional | Default post-OAuth redirect URL; must match an origin in `APP_ALLOWED_ORIGINS` (`_shared/http.ts`). Defaults to `<first allowed origin>/settings`. |
| `VAPID_PUBLIC_KEY` | Optional (for Push) | Web Push VAPID public key (`_shared/webPush.ts`). Must match `VITE_VAPID_PUBLIC_KEY`. |
| `VAPID_PRIVATE_KEY` | Optional (for Push) | Web Push VAPID private key (`_shared/webPush.ts`). Keep strictly server-side. |
| `VAPID_SUBJECT` | Optional | Contact URI for Web Push JWT (`mailto:<YOUR_EMAIL>` or `https://<YOUR_DOMAIN>`). Defaults to the repo URL when unset (`_shared/webPush.ts`). |
| `WORKER_SHARED_SECRET` | Required | Shared secret matched via `x-worker-secret` header on `sync-worker` (`sync-worker/index.ts`). |
| `MAX_TRACKED_FILES_PER_USER` | Optional | Per-user tracked-file cap enforced on new links/uploads (default `25`, `_shared/abuseControls.ts`). |
| `MAX_AI_SUMMARIES_PER_USER_DAY` | Optional | Daily UTC Gemini summary batch cap per user (default `50`, `_shared/abuseControls.ts`). |
| `DOCWATCH_DISABLE_SERVE` | Test-only | Set to `1` only inside Deno unit/auth tests to import `handler` without starting `Deno.serve`. **Do not set in production.** |

### Generating keys

- **`TOKEN_ENCRYPTION_KEY` (exactly 32 bytes as 64 hex chars):**
  ```bash
  openssl rand -hex 32
  ```
  *(PowerShell alternative without OpenSSL:)*
  ```powershell
  $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ([BitConverter]::ToString($b) -replace '-','').ToLower()
  ```
- **`WORKER_SHARED_SECRET`:** generate another random 32-byte hex string with the same command above (use a different value from `TOKEN_ENCRYPTION_KEY`).
- **`VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`:**
  ```bash
  npx web-push generate-vapid-keys
  ```
  Copy the **Public Key** to both `VAPID_PUBLIC_KEY` (Supabase Secret) and `VITE_VAPID_PUBLIC_KEY` (frontend env), and copy the **Private Key** only to `VAPID_PRIVATE_KEY` (Supabase Secret).

## Setup from Scratch

1. **Create the Supabase project** in the Supabase Dashboard. Note your **Project Ref** (`<YOUR_PROJECT_REF>`), **Project URL**, and **Publishable/Anon key**.
2. **Run database migrations in order** (via Supabase SQL Editor or `npx supabase db push`):
   - `supabase/migrations/0001_initial_schema.sql`
   - `supabase/migrations/0002_oauth_rpcs.sql`
   - `supabase/migrations/0003_watchlists_and_sync.sql`
   - `supabase/migrations/0004_storage_quota_rpc.sql`
   - `supabase/migrations/0005_abuse_controls_and_backoff.sql`
3. **Enable `pg_cron` and `pg_net` extensions** in **Supabase Dashboard -> Database -> Extensions** (or via SQL below).
4. **Schedule the 1-minute `sync-worker` cron job** in the Supabase SQL Editor. Replace `<YOUR_PROJECT_REF>` and `<YOUR_WORKER_SHARED_SECRET>` (must match your `WORKER_SHARED_SECRET` secret):
   ```sql
   create extension if not exists pg_cron with schema pg_catalog;
   create extension if not exists pg_net with schema extensions;

   select cron.schedule(
     'docwatch-sync-worker-1m',
     '* * * * *',
     $$
     select net.http_post(
       url := 'https://<YOUR_PROJECT_REF>.supabase.co/functions/v1/sync-worker',
       headers := jsonb_build_object(
         'Content-Type', 'application/json',
         'x-worker-secret', '<YOUR_WORKER_SHARED_SECRET>'
       ),
       body := '{}'::jsonb
     );
     $$
   );
   ```
   *(Tip: to avoid keeping the raw secret inside `cron.job`, you can store it in Supabase Vault and read `(select decrypted_secret from vault.decrypted_secrets where name = 'docwatch_worker_secret')` inside `jsonb_build_object`.)*
5. **Set Edge Function secrets** in **Supabase Dashboard -> Edge Functions -> Secrets** using the table and key-generation commands above. Do not commit secrets to git.
6. **Deploy all Edge Functions:**
   ```bash
   npx supabase functions deploy --project-ref <YOUR_PROJECT_REF> --no-verify-jwt
   ```
   *(All functions set `verify_jwt = false` in `supabase/config.toml` and enforce auth inside each handler.)*
7. **Configure the Google Cloud OAuth client:**
   - Enable the **Google Drive API**, **Google Docs API**, **Google Sheets API**, and **Google Picker API**.
   - Create an **OAuth 2.0 Client ID** (type: **Web application**).
   - Add **Authorized redirect URI:**
     `https://<YOUR_PROJECT_REF>.supabase.co/functions/v1/google-oauth-callback`
   - Add **Authorized JavaScript origins:** `http://localhost:5173` and `https://<YOUR_VERCEL_DOMAIN>`.
   - **Current OAuth status:** Publishing status is **In production** (External) using selective `drive.file` scope with Google Picker (restricted `drive.readonly` removed from Data Access).
   - Put the Client ID and Client Secret in `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, and the Client ID in `VITE_GOOGLE_CLIENT_ID`.
8. **Configure Supabase Auth URLs** (**Dashboard -> Authentication -> URL Configuration**):
   - Set **Site URL** to `https://<YOUR_VERCEL_DOMAIN>`.
   - Add redirect URLs for `http://localhost:5173/**` and `https://<YOUR_VERCEL_DOMAIN>/**`.
9. **Configure frontend env vars:** copy `.env.example` to `.env.local` for local dev (`npm install && npm run dev`), and add the `VITE_*` variables (including `VITE_GOOGLE_API_KEY` as **Config**) in **Vercel -> Project Settings -> Environment Variables**.
10. **Deploy to Vercel:** import the GitHub repo (framework: Vite, build command: `npm run build`, output directory: `dist`). `vercel.json` already handles SPA rewrites and the `/push-sw.js` `Service-Worker-Allowed: /docwatch-push/` header. Update `APP_ALLOWED_ORIGINS` and `APP_DEFAULT_RETURN_URL` in Supabase Secrets to include your live Vercel URL.

## Security Notes

- Row Level Security (RLS) is enabled on all 13 `public` tables.
- The `tracked-files` bucket is private (50 MB limit); downloads use signed URLs.
- Browser Edge Functions enforce an explicit CORS origin allowlist; `sync-worker` is internal POST-only with no browser CORS headers.
- Google OAuth tokens are stored encrypted and accessed only server-side.

## Recent Fixes

- Replaced `getWriter().write()` with `Blob.stream().pipeThrough(...)` in `snapshot.ts` and `diffEngine.ts` to eliminate gzip/gunzip stream deadlocks.
- Migrated AI summaries from deprecated `gemini-2.5-flash` to `gemini-3.5-flash-lite` (`maxOutputTokens: 350`).
- Fixed Drive MIME type detection and added server-side `.docx`, `.xlsx`, and `.pdf` content parsing in `driveBinaryParser.ts`, plus control-character cleanup (`\u000b`) for clean Word/Docs diffs.
- Added `AbortSignal.timeout` guards and Drive export fallbacks for Google API fetches.
- Redesigned the UI into a clean 2-pane workspace with plain-English wording, persistent Light/Dark mode, high-contrast diffs, and 20-second foreground auto-checking.
- Filtered unchanged `tracked_files` Realtime updates in `DashboardPage.tsx` with debounced silent reloads to prevent UI flickers during 20-second auto-checks (`f52afaf`).
- Added a fast-skip check in `syncCore.ts` comparing Drive `modifiedTime` and `headRevisionId` to avoid re-downloading and re-parsing unchanged `.docx`, `.xlsx`, and `.pdf` files on polls (`e3b44a2`).
- Migrated Google Drive integration to selective `drive.file` scope with Google Picker (`GOOGLE_DRIVE_SCOPE_MODE=file`, `GOOGLE_CLOUD_PROJECT_NUMBER`, `VITE_GOOGLE_API_KEY`) and switched Google Auth Platform to **In production**.
- Added diff filtering, alert digest copy bar, client-side `/?share=...` snapshot deep links (URL-encoded, no server-side sharing/expiry/revocation), and visual/media change tracking (`visualChanges` in `DiffDetailView`).
- Updated `supabase/tests/database/01_rls_and_storage.sql` to assert SQLSTATE `42501` on revoked server-only tables and `storage.protect_delete` on direct storage deletes (`2578a25`, `1acb8a8`).
- Improved mobile/tablet/desktop responsiveness, removed nested mobile scroll caps for single-finger vertical scrolling, added iOS/Android PWA metadata (`orientation: any`, `16px` mobile inputs, safe-area padding), and updated stale disconnected Drive card copy.
- Fitted mobile top-bar controls below `768px` (hiding the duplicate Settings gear) and enabled horizontal swipe scrolling on `.top-bar-actions` (`e1e2815`).

## Architecture & Design Docs

See [docs/DESIGN.md](docs/DESIGN.md) for the full architecture overview, migrations (`0001`–`0005`), Edge Functions, security/OAuth posture, cost/abuse controls, and observability notes.
