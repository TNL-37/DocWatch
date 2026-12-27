# DocWatch

[![CI](https://github.com/TNL-37/DocWatch/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/TNL-37/DocWatch/actions/workflows/ci.yml)

Track live changes across Google Docs, Google Sheets, Google Drive files, and local uploads - with exact line/cell diffs, version history, keyword/cell alerts, device push notifications, and plain-English AI summaries.

**Live App:** https://doc-watch.vercel.app

## Features

- **Google Docs:** Paragraph, heading, list, and table diffs via the Google Docs API (with Drive export fallbacks).
- **Google Sheets:** Cell-by-cell value and formula diffs across all tabs via the Google Sheets API (with CSV fallbacks).
- **Google Drive Binary Files (`.docx`, `.xlsx`, `.pdf`, `.csv`, `.txt`):** Server-side content extraction via Drive `alt=media` for real content diffs instead of metadata only. Scanned PDFs, unsupported formats, or oversized files fall back to metadata tracking (size, modified time, checksum).
- **Local File Uploads:** Resumable uploads for `.docx`, `.xlsx`, `.csv`, `.pdf`, and `.txt` up to 50 MB, with gzip-compressed snapshots and SHA-256 deduplication.
- **2-Pane Workspace (Light & Dark Mode):** Activity (diffs + AI summaries), Content (document & searchable spreadsheet viewer), Keyword alerts (keywords, cells, rows, formulas), and Versions (history + original downloads).
- **Auto-Syncing:** 20-second foreground checks while the tab is open and visible, plus a 1-minute background worker (`pg_cron` + `pg_net`) and live UI updates via Supabase Realtime.
- **AI Summaries:** Grouped 2-minute change batches summarized in plain English via Google Gemini (`gemini-3.5-flash-lite`).
- **Alerts & Push Notifications:** In-app Alerts inbox and Web Push notifications (`/push-sw.js`) that deep-link straight to the updated file (`/?file=<uuid>`).
- **PWA & Storage Meter:** Installable web app (`manifest.webmanifest`, Workbox `sw.js`, icons) and per-user storage meter against a 1 GB cap (80% warning threshold).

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
  components/   AddSourceModal, AlertsInbox, AppShell, AuthGuard, DiffDetailView,
                FileWorkspace, GoogleConnectCard, GoogleLogo, NotificationsCard,
                SnapshotViewer, SourceIcon, StorageMeter, WatchlistPanel
  lib/          fileParser, filesApi, format, notifications, supabase, time, watchApi
  pages/        AuthCallbackPage, DashboardPage, LoginPage, ResetPasswordPage, SettingsPage
  styles/       workspace.css, phase3.css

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

Frontend unit tests (Vitest + coverage):

```bash
npm test
npm run test:coverage
```

Edge Function unit and auth tests (Deno 2.x):

```bash
deno test --node-modules-dir=none --allow-env supabase/functions/_shared/ supabase/functions/auth_test.ts
```

Database RLS and Storage isolation tests (pgTAP - runs automatically in GitHub Actions CI; local run requires Docker):

```bash
npx supabase start
npx supabase test db
npx supabase stop
```

## Edge Function Secrets

Set these in **Supabase Dashboard -> Edge Functions -> Secrets**:

- `GEMINI_API_KEY` - Google AI Studio key for `gemini-3.5-flash-lite`
- `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` - Google OAuth (`drive.readonly` scope)
- `GOOGLE_API_KEY` *(optional)* - Enhances unauthenticated public Sheet/Drive reads
- `WORKER_SHARED_SECRET` - Shared secret for `pg_cron` -> `sync-worker`

Deploy functions:

```bash
npx supabase functions deploy --project-ref <your-project-ref> --no-verify-jwt
```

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
