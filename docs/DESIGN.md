# DocWatch Architecture & Design

DocWatch tracks Google Docs, Google Sheets, Google Drive files, and uploaded documents (`.docx`, `.xlsx`, `.csv`, `.pdf`, `.txt`), storing compressed snapshots, computing text/cell/visual diffs, matching watchlist rules, and generating batched AI change summaries.

## 1. System Architecture

* **Frontend (React + Vite PWA + Tailwind / Bento Split-Pane UI)**
  * Deployed on Vercel (`https://doc-watch.vercel.app`) with Workbox service worker precaching.
  * Core client modules under `src/lib/`:
    * `fileParser.ts` — client-side parsing for `.docx`, `.xlsx`, `.csv`, `.pdf`, `.txt` (including embedded media, chart, drawing, style, and PDF visual metadata).
    * `visualMeta.ts` — shared pure TS visual/media metadata extractor and diff helper (mirrors `supabase/functions/_shared/visualMeta.ts`).
    * `snapshotCompare.ts` — arbitrary two-version snapshot comparator (including visual/media change reporting).
    * `ignoreRules.ts` — diff noise filter (`ignoreWhitespace` + literal/regex patterns), persisted per file in `localStorage` with a `Show hidden` / `Hide filtered` toggle in `DiffDetailView.tsx`.
    * `digestFormatter.ts` — groups `WatchAlert`s by file with unread counts and text export, surfaced in `AlertDigestBar.tsx` above `AlertsInbox.tsx`.
    * `shareLink.ts` — client-encoded snapshot deep-link helper (`/?share=<token>`); server-backed share links with SHA-256 hashed opaque tokens, expiry, and revocation are implemented via `public.share_links`, `share-create`, `share-revoke`, `share-read`, and `/share/:token` (`ShareViewPage.tsx`).
    * `googlePicker.ts` — lazy-loaded Google Picker API integration (supports Shared Drives).
* **Backend (Supabase Postgres + Storage + Edge Functions)**
  * Live project ref: `qsvigrgbukwyylnvccsd`.
  * Private Storage bucket `tracked-files` stores raw uploads and gzipped JSON snapshots (`FileSnapshot`: `text` or `spreadsheet`, with optional `visual?: SnapshotVisualMeta`).
  * Edge Functions run with `verify_jwt = false` in `supabase/config.toml` and perform explicit authentication (`requireAuthenticatedUser`), timing-safe secret checks (`WORKER_SHARED_SECRET`), or SHA-256 webhook token verification inside each handler.
* **AI Summarization**
  * Uses `gemini-3.5-flash-lite` (`supabase/functions/_shared/geminiSummary.ts`) over batched `ai_summary_batches` windows (2-minute collection window). Prompt rules describe added, removed, or replaced images, charts, drawings, and formatting updates whenever `visualChanges` or visual stats are present.

## 2. Database Schema & Migrations

Apply migrations in numeric order from `supabase/migrations/`:

1. `0001_initial_schema.sql` — Core tables (`tracked_files`, `file_versions`, `file_changes`, `ai_summary_batches`, `google_connections`, `drive_watch_channels`, `sync_jobs`, RLS policies, and `tracked-files` storage bucket).
2. `0002_oauth_rpcs.sql` — Server-only OAuth state/token RPCs (`consume_oauth_state`, `upsert_google_tokens`, `get_google_tokens`).
3. `0003_watchlists_and_sync.sql` — `watch_rules`, `watch_alerts`, `notification_preferences`, `push_subscriptions`, sync queue RPCs (`enqueue_sync_job`, `claim_sync_jobs`, `requeue_stale_sync_jobs`), `increment_watch_rule_match`, and Realtime publication.
4. `0004_storage_quota_rpc.sql` — Server-only `public.get_user_storage_bytes(uuid)` enforcing a `1073741824`-byte (1 GiB) per-user storage cap.
5. `0005_abuse_controls_and_backoff.sql` — `consecutive_failures` and `next_check_after` columns (+ partial polling index `idx_tracked_files_poll_due`) on `tracked_files`, `private.ai_usage_daily` table, and atomic `service_role`-only `public.consume_ai_summary_quota(uuid, integer)`.

## 3. Edge Functions (13)

| Function | Auth / Trigger | Purpose |
| --- | --- | --- |
| `google-oauth-start` | User JWT | Builds PKCE OAuth URL using `GOOGLE_DRIVE_SCOPE_MODE` (`readonly` or `file`); sets `include_granted_scopes=false` in `file` mode to avoid retaining prior `drive.readonly` grants. |
| `google-oauth-callback` | OAuth `state` | Validates PKCE state, accepts `drive.readonly` or `drive.file`, encrypts tokens (AES-256-GCM), and emits scope-aware consent errors. |
| `google-oauth-disconnect` | User JWT | Calls Google `channels/stop` (best effort) on active `drive_watch_channels`, revokes Google tokens, marks channels `stopped`, and clears connection state. |
| `google-picker-token` | User JWT | Returns short-lived Google access token and optional `GOOGLE_CLOUD_PROJECT_NUMBER` for Picker. |
| `drive-browse` | User JWT | Searches/lists supported Drive files (`my_drive`, `shared`, `all`). Under `drive.file`, lists only files already granted to DocWatch. |
| `drive-webhook` | Channel token hash | Matches `google_channel_id` in `drive_watch_channels`, verifies SHA-256 `x-goog-channel-token`, handles `sync` pings, records `last_notification_at` / `google_resource_id`, and enqueues deduplicated `sync_file` jobs. |
| `files-add-link` | User JWT | Tracks Google Docs/Sheets/Drive URLs or IDs; enforces per-user tracked-file cap (`429`). |
| `files-upload-commit` | User JWT | Finalizes client-uploaded files (`50 MB` max); enforces tracked-file cap (`isNew`) and 1 GiB storage cap. |
| `files-remove` | User JWT | Removes a tracked file and associated storage assets. |
| `files-sync-now` | User JWT | Runs an immediate on-demand sync via `syncCore.ts`. |
| `files-get-diff` | User JWT | Returns stored full diff payloads (including `visualChanges`) for expanded diffs. |
| `push-test` | User JWT | Sends a test Web Push notification to active subscriptions. |
| `sync-worker` | `x-worker-secret` | Requeues stale jobs, claims `sync_file` / `explain_batch` jobs, polls due files (respecting backoff), runs AI batch summaries under quota, maintains Drive webhook channels (`maintainDriveWatchChannels`, capped at 5/run with 6h renew lead and 1h failure cooldown), and logs `sync_worker_run` metrics. |

Shared backend modules (`supabase/functions/_shared/`): `abuseControls.ts`, `crypto.ts`, `diffEngine.ts`, `driveBinaryParser.ts`, `driveWebhook.ts`, `geminiSummary.ts`, `googleDrive.ts`, `googleOAuth.ts`, `http.ts`, `snapshot.ts`, `storageQuota.ts`, `syncCore.ts`, `telemetry.ts`, `visualMeta.ts`, `watchlist.ts`, `webPush.ts`.

## 4. Visual Styling & Embedded Media Detection

DocWatch attaches an optional `visual?: SnapshotVisualMeta` object (`images`, `drawings`, `charts`, `mediaHashes`, `styleHash`, `styleNotes`, `rawFileHash`) to snapshots using fast deterministic dual-FNV-1a hashes:

* **Google Docs (`googleDrive.ts`):** Tracks `inlineObjects` and `positionedObjects` counts/hashes plus normalized paragraph/text-run style profiles (bold, italic, underline, strikethrough, fonts, sizes, colors, highlights, alignment, spacing) directly from the existing Docs API JSON with zero extra API calls.
* **Google Sheets (`googleDrive.ts`):** Counts embedded `charts` from the metadata response and runs a bounded, non-fatal formatting/sizing signature pass (first 5 tabs, `A1:Z100`, 12s timeout) covering bold/italic, fonts, fills/colors, and column/row `pixelSize`.
* **`.docx` / `.xlsx` (`driveBinaryParser.ts`, `src/lib/fileParser.ts`):** Detects embedded `media/`, `charts/`, and `drawings/` ZIP entries (hashing assets up to 512 KB / 4 MB total; larger assets hashed by path + size), `<w:drawing>` / `<w:pict>` / `<a:blip>` / `<c:chart>` counts, and `styles.xml` / formatting profiles.
* **PDFs (`driveBinaryParser.ts`, `src/lib/fileParser.ts`):** Records `rawFileHash` (first 8 MB cap) and approximate `/Subtype /Image` XObject count so logo, diagram, or scanned-page swaps still register when extracted text is unchanged.
* **Safe Upgrade Baseline:** Comparing a pre-visual snapshot (`visual === undefined`) against one with `visual` records a quiet `visualBaseline: true` marker instead of generating false "added image" alerts or spending AI quota.
* **Limitations:** Does not generate pixel-level visual redlines or OCR text for scanned PDFs; Sheets API v4 does not expose floating drawings directly.

## 5. Security & OAuth Posture

* **Encryption:** Google OAuth access/refresh tokens and PKCE verifiers are encrypted with AES-256-GCM via `TOKEN_ENCRYPTION_KEY` (32 bytes) and stored/retrieved strictly server-side.
* **Privilege Isolation:** `private.ai_usage_daily`, `drive_watch_channels`, `sync_jobs`, and quota/queue RPCs (`get_user_storage_bytes`, `consume_ai_summary_quota`, `enqueue_sync_job`, `claim_sync_jobs`, `requeue_stale_sync_jobs`) are revoked from `public`, `anon`, and `authenticated` and granted only to `service_role`.
* **OAuth Scopes & Verification:** Setting `GOOGLE_DRIVE_SCOPE_MODE=file` moves new connections to non-restricted `drive.file` (with `include_granted_scopes=false`), paired with the prominent Picker-first card in `AddSourceModal.tsx` and scope-aware copy in `GoogleConnectCard.tsx`. Private Drive files must be selected once via Google Picker to receive persistent per-file access; public "Anyone with the link" URLs and direct uploads work without Picker.
* **Webhooks:** `drive-webhook` validates channel UUIDs against `google_channel_id` and compares the SHA-256 hash of `x-goog-channel-token` against `webhook_token_hash` in constant time.
* **Server-Backed Share Links & Account Deletion:** `public.share_links` stores SHA-256 token hashes with `expires_at` and `revoked_at` enforced by `share-create`, `share-revoke`, and `share-read` (rendered at `/share/:token`). Self-service account deletion is implemented via `delete-account` (revoking Google tokens, removing `tracked-files` Storage objects, and deleting the `auth.users` record) with typed `DELETE` confirmation in `SettingsPage.tsx`.

## 6. Cost & Abuse Controls

* **Upload & Storage Quotas:** 50 MB max single upload (`AddSourceModal.tsx`) and 1 GiB (`1073741824` bytes) total per-user storage cap enforced server-side (`files-upload-commit`).
* **Tracked-Source Cap:** `MAX_TRACKED_FILES_PER_USER` (default `25`). Enforced in `files-add-link` (after `alreadyTracked` check) and `files-upload-commit` (`isNew` only, cleaning up uploaded objects on `429`).
* **Daily AI Quota:** `MAX_AI_SUMMARIES_PER_USER_DAY` (default `50` per UTC day), atomically incremented via `public.consume_ai_summary_quota`. Falls back to counting completed batches if RPC `0005` is unavailable.
* **Trivial-Diff Skipping:** `isTrivialChangeForAi` skips `initial`, `metadata`, empty-diff, missing-snapshot, whitespace-only edits, and one-time `visualBaseline` records; genuine visual/media diffs (`visualChanged` or `visualChanges.length > 0`) are never skipped.
* **Exponential Backoff:** Failing sync sources and retried `explain_batch` jobs back off as `2 -> 4 -> 8 -> 16 -> 32 -> 60` minutes (capped at 60 minutes) and reset on success.

## 7. Observability & Testing

* **Telemetry (`_shared/telemetry.ts`):** `sync-worker` logs a structured JSON line per run: `{ event: "sync_worker_run", durationMs, checked, aiBatchesProcessed, errors, skipped }` and returns `webhookMaintenance` counts (`registered`, `renewed`, `errors`).
* **CI & Dependencies:** GitHub Actions CI + Dependabot configured under `.github/`.
* **Test Suites:**
  * **Deno unit/auth tests:** 38 passed (`supabase/functions/_shared/` and `supabase/functions/auth_test.ts`).
  * **Vitest:** 7 test files, 39 passed (`fileParser`, `format`, `time`, `ignoreRules`, `digestFormatter`, `shareLink`, `visualMeta`).
  * **pgTAP (`supabase/tests/database/01_rls_and_storage.sql`):** 82 assertions covering RLS, storage isolation, `get_user_storage_bytes`, `private.ai_usage_daily`, and `consume_ai_summary_quota`.

## 8. Environment Variables & Secrets Reference

* **Frontend (`VITE_*`):** `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_API_KEY` (optional, Picker developer key — restrict to app origin in Google Cloud), `VITE_VAPID_PUBLIC_KEY` (optional, Web Push).
* **Supabase Edge Function Secrets:**
  * Required: `TOKEN_ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `WORKER_SHARED_SECRET`, `GEMINI_API_KEY` (for AI summaries).
  * Optional: `GOOGLE_API_KEY`, `GOOGLE_DRIVE_SCOPE_MODE` (`readonly` | `file`), `GOOGLE_CLOUD_PROJECT_NUMBER` (Picker `appId`), `ENABLE_DRIVE_WEBHOOKS` (defaults to enabled; set `false` to disable automatic watch-channel registration/renewal), `APP_DEFAULT_RETURN_URL`, `APP_ALLOWED_ORIGINS`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `MAX_TRACKED_FILES_PER_USER` (default `25`), `MAX_AI_SUMMARIES_PER_USER_DAY` (default `50`).
