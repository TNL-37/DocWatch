# DocWatch Evaluation Suite

Offline benchmark measuring DocWatch diff accuracy and local snapshot/diff pipeline latency using the shared Edge Function modules (
`
supabase/functions/_shared/diffEngine.ts
`
 and 
`
snapshot.ts
`
).

## Run

```bash
deno run --node-modules-dir=none --allow-env eval/run.ts
```

## What It Measures

- **Diff accuracy (
`
eval/fixtures.ts
`
):** 13 labeled fixtures covering identical/empty no-ops, text insert/delete/edit/mixed blocks, 250-block overflow capping (inline limit 200), spreadsheet value edits, cell add/remove, formula-only edits, tab add/remove, and mixed multi-tab updates. Reports TP/FP/FN, precision, recall, and F1.
- **Local pipeline latency:** p50, p95, and max timings (30 runs after 3 warm-ups) for snapshot encode+SHA-256+gzip, gunzip+JSON decode, 
`
diffSnapshots
`
, and combined local sync cycle across 20-block text, 250-block text, and 500-cell spreadsheets.

> Note: Pipeline latency measures in-process compute only. Live end-to-end sync latency (including Google Drive API and Supabase Storage network RTT) is emitted in production logs via 
`
edge_request
`
 and 
`
sync_worker_run
`
 events in 
`
_shared/telemetry.ts
`
.
