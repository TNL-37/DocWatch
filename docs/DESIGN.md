# DocWatch Architecture & Design

DocWatch tracks Google Docs, Google Sheets, Google Drive files, and uploaded documents (`.docx`, `.xlsx`, `.csv`, `.pdf`, `.txt`), storing compressed snapshots, computing diffs, matching watchlist rules, and generating batched AI change summaries.

## 1. System Architecture

* **Frontend (React + Vite PWA + Tailwind / Bento Split-Pane UI)**
  * Deployed on Vercel (`https://doc-watch.vercel.app`) with Workbox service worker precaching.
  * Parses uploaded files client-side (`src/lib/fileParser.ts`), handles arbitrary two-version snapshot diffing (`src/lib/snapshotCompare.ts`), applies diff ignore rules (`src/lib/ignoreRules.ts`), formats alert digests (`src/lib/digestFormatter.ts`), encodes/decodes read-only share preview tokens (`src/lib/shareLink.ts`), and lazy-loads the Google Picker API (`src/lib/googlePicker.ts`).
* **Backend (Supabase Postgres + Storage + Edge Functions)**
  * Live project ref: `qsvigrgbukwyylnvccsd`.
  * Private Storage bucket `tracked-files` stores raw uploads and gzipped JSON snapshots (`FileSnapshot`: `text` or `spreadsheet`).
  * Edge Functions run with `verify_jwt = false` in `supabase/config.toml` and perform explicit authentication (`requireAuthenticatedUser`), timing-safe secret checks (`WORKER_SHARED_SECRET`), or SHA-256 webhook token verification inside each handler.
* **AI Summarization**
  * Uses `gemini-3.5-flash-lite` (`supabase/functions/_shared/geminiSummary.ts`) over batched `ai_summary_batches` windows (2-minute collection window).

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
| `google-oauth-start` | User JWT | Builds PKCE OAuth URL using `GOOGLE_DRIVE_SCOPE_MODE` (`readonly` or `file`). |
| `google-oauth-callback` | OAuth `state` | Validates PKCE state, accepts `drive.readonly` or `drive.file`, encrypts tokens (AES-256-GCM). |
| `google-oauth-disconnect` | User JWT | Revokes Google tokens, updates `drive_watch_channels`, clears connection state. |
| `google-picker-token` | User JWT | Returns short-lived Google access token and optional `GOOGLE_CLOUD_PROJECT_NUMBER` for Picker. |
| `drive-browse` | User JWT | Searches/lists supported Drive files (`my_drive`, `shared`, `all`). |
| `drive-webhook` | Channel token hash | Verifies `x-goog-channel-id` / `x-goog-channel-token`, handles `sync` pings, enqueues deduplicated `sync_file` jobs. |
| `files-add-link` | User JWT | Tracks Google Docs/Sheets/Drive URLs or IDs; enforces per-user tracked-file cap (`429`). |
| `files-upload-commit` | User JWT | Finalizes client-uploaded files (`50 MB` max); enforces tracked-file cap (`isNew`) and 1 GiB storage cap. |
| `files-remove` | User JWT | Removes a tracked file and associated storage assets. |
| `files-sync-now` | User JWT | Runs an immediate on-demand sync via `syncCore.ts`. |
| `files-get-diff` | User JWT | Returns stored full diff payloads for expanded diffs. |
| `push-test` | User JWT | Sends a test Web Push notification to active subscriptions. |
| `sync-worker` | `x-worker-secret` | Requeues stale jobs, claims `sync_file` / `explain_batch` jobs, polls due files (respecting backoff), runs AI batch summaries under quota, logs `sync_worker_run` metrics. |

Shared backend modules (`supabase/functions/_shared/`): `abuseControls.ts`, `crypto.ts`, `diffEngine.ts`, `driveBinaryParser.ts`, `driveWebhook.ts`, `geminiSummary.ts`, `googleDrive.ts`, `googleOAuth.ts`, `http.ts`, `snapshot.ts`, `storageQuota.ts`, `syncCore.ts`, `telemetry.ts`, `watchlist.ts`, `webPush.ts`.

## 4. Security & OAuth Posture

* **Encryption:** Google OAuth access/refresh tokens and PKCE verifiers are encrypted with AES-256-GCM via `TOKEN_ENCRYPTION_KEY` (32 bytes) and stored/retrieved strictly server-side.
* **Privilege Isolation:** `private.ai_usage_daily`, `drive_watch_channels`, `sync_jobs`, and quota/queue RPCs (`get_user_storage_bytes`, `consume_ai_summary_quota`, `enqueue_sync_job`, `claim_sync_jobs`, `requeue_stale_sync_jobs`) are revoked from `public`, `anon`, and `authenticated` and granted only to `service_role`.
* **OAuth Scopes & Verification:** Current Google Auth Platform audience is **External / Testing** (2 / 100 user cap while unverified for restricted `drive.readonly`), where Google typically expires refresh tokens after 7 days. Setting `GOOGLE_DRIVE_SCOPE_MODE=file` switches new connections to non-restricted `drive.file`, paired with the Google Picker UI in `AddSourceModal.tsx`.
* **Webhooks:** `drive-webhook` validates channel UUIDs and compares the SHA-256 hash of `x-goog-channel-token` against `webhook_token_hash` in constant time.
* **Read-Only Share Previews:** Share links (`/?share=<token>`) encode only `{ fileId, title, version, summary? }` in base64url JSON; opening a link renders a dismissible preview banner in `DashboardPage.tsx` without exposing credentials or mutating database state.

## 5. Cost & Abuse Controls

* **Upload & Storage Quotas:** 50 MB max single upload (`AddSourceModal.tsx`) and 1 GiB (`1073741824` bytes) total per-user storage cap enforced server-side (`files-upload-commit`).
* **Tracked-Source Cap:** `MAX_TRACKED_FILES_PER_USER` (default `25`). Enforced in `files-add-link` (after `alreadyTracked` check) and `files-upload-commit` (`isNew` only, cleaning up uploaded objects on `429`).
* **Daily AI Quota:** `MAX_AI_SUMMARIES_PER_USER_DAY` (default `50` per UTC day), atomically incremented via `public.consume_ai_summary_quota`. Falls back to counting completed batches if RPC `0005` is unavailable.
* **Trivial-Diff Skipping:** `isTrivialChangeForAi` skips `initial`, `metadata`, empty-diff, missing-snapshot, and whitespace-only edits before creating batches or calling Gemini, recording `ai_status: 'skipped'`.
* **Exponential Backoff:** Failing sync sources and retried `explain_batch` jobs back off as `2 -> 4 -> 8 -> 16 -> 32 -> 60` minutes (capped at 60 minutes) and reset on success.

## 6. Observability & Testing

* **Telemetry (`_shared/telemetry.ts`):** `sync-worker` logs a structured JSON line per run: `{ event: "sync_worker_run", durationMs, checked, aiBatchesProcessed, errors, skipped }`.
* **CI & Dependencies:** GitHub Actions CI + Dependabot configured under `.github/`.
* **Test Suites:**
  * **Deno unit/auth tests:** 32 passed (`supabase/functions/_shared/` and `supabase/functions/auth_test.ts`).
  * **Vitest:** 6 test files, 36 passed (`fileParser`, `format`, `time`, `ignoreRules`, `digestFormatter`, `shareLink`).
  * **pgTAP (`supabase/tests/database/01_rls_and_storage.sql`):** 82 assertions covering RLS, storage isolation, `get_user_storage_bytes`, `private.ai_usage_daily`, and `consume_ai_summary_quota`.

## 7. Environment Variables & Secrets Reference

* **Frontend (`VITE_*`):** `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_API_KEY` (optional, for Picker developer key), `VITE_VAPID_PUBLIC_KEY` (optional, Web Push).
* **Supabase Edge Function Secrets:**
  * Required: `TOKEN_ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `WORKER_SHARED_SECRET`, `GEMINI_API_KEY` (for AI summaries).
  * Optional: `GOOGLE_API_KEY`, `GOOGLE_DRIVE_SCOPE_MODE` (`readonly` | `file`), `GOOGLE_CLOUD_PROJECT_NUMBER` (Picker `appId`), `APP_DEFAULT_RETURN_URL`, `APP_ALLOWED_ORIGINS`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `MAX_TRACKED_FILES_PER_USER` (default `25`), `MAX_AI_SUMMARIES_PER_USER_DAY` (default `50`).
