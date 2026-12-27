import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  checkStorageQuota,
  evaluateStorageQuota,
  STORAGE_LIMIT_BYTES
} from './storageQuota.ts';

function mockClient(opts: {
  rpcData?: unknown;
  rpcError?: { code?: string; message?: string } | null;
  rows?: Array<{ latest_raw_size_bytes: number | string; total_compressed_bytes: number | string }>;
  rowsError?: { message: string } | null;
}): SupabaseClient {
  return {
    rpc: () => Promise.resolve({ data: opts.rpcData ?? null, error: opts.rpcError ?? null }),
    from: () => ({
      select: () => ({
        eq: () => Promise.resolve({ data: opts.rows ?? [], error: opts.rowsError ?? null })
      })
    })
  } as unknown as SupabaseClient;
}

Deno.test('evaluateStorageQuota enforces exact 1 GiB boundary for incoming uploads', () => {
  const usage = {
    storageObjectsBytes: STORAGE_LIMIT_BYTES - 100,
    rawLatestBytes: STORAGE_LIMIT_BYTES - 200,
    compressedSnapshotsBytes: 100,
    storageLimitBytes: STORAGE_LIMIT_BYTES,
    source: 'rpc' as const
  };

  const exact = evaluateStorageQuota(usage, { incomingBytes: 100 });
  assertEquals(exact.allowed, true);
  assertEquals(exact.projectedBytes, STORAGE_LIMIT_BYTES);
  assertEquals(exact.remainingBytes, 0);

  const over = evaluateStorageQuota(usage, { incomingBytes: 101 });
  assertEquals(over.allowed, false);
  assertEquals(over.projectedBytes, STORAGE_LIMIT_BYTES + 1);
});

Deno.test('evaluateStorageQuota avoids double-counting alreadyUploadedBytes and accounts for releasingBytes', () => {
  const mb = 1024 * 1024;
  // User had 1000 MiB tracked, uploaded 40 MiB raw + 1 MiB snap -> storageObjectsBytes already 1041 MiB.
  const usage = {
    storageObjectsBytes: 1041 * mb,
    rawLatestBytes: 900 * mb,
    compressedSnapshotsBytes: 100 * mb,
    storageLimitBytes: STORAGE_LIMIT_BYTES,
    source: 'rpc' as const
  };

  // New file (no release): 1041 MiB > 1024 MiB -> rejected.
  const newFile = evaluateStorageQuota(usage, { alreadyUploadedBytes: 41 * mb, releasingBytes: 0 });
  assertEquals(newFile.allowed, false);
  assertEquals(newFile.projectedBytes, 1041 * mb);

  // Replacement of an existing 40 MiB raw file: 1041 - 40 = 1001 MiB <= 1024 MiB -> allowed.
  const replace = evaluateStorageQuota(usage, { alreadyUploadedBytes: 41 * mb, releasingBytes: 40 * mb });
  assertEquals(replace.allowed, true);
  assertEquals(replace.projectedBytes, 1001 * mb);
});

Deno.test('checkStorageQuota uses RPC when available and falls back only on missing function error', async () => {
  const rpcClient = mockClient({
    rpcData: {
      storage_objects_bytes: '500',
      raw_latest_bytes: '300',
      compressed_snapshots_bytes: '200',
      storage_limit_bytes: STORAGE_LIMIT_BYTES
    }
  });
  const ok = await checkStorageQuota(rpcClient, 'u-1', { incomingBytes: 100 });
  assertEquals(ok.source, 'rpc');
  assertEquals(ok.allowed, true);
  assertEquals(ok.projectedBytes, 600);

  const fallbackClient = mockClient({
    rpcError: { code: 'PGRST202', message: 'Could not find the function public.get_user_storage_bytes' },
    rows: [
      { latest_raw_size_bytes: STORAGE_LIMIT_BYTES - 10, total_compressed_bytes: 5 },
      { latest_raw_size_bytes: 0, total_compressed_bytes: '6' }
    ]
  });
  const fb = await checkStorageQuota(fallbackClient, 'u-1', { alreadyUploadedBytes: 0 });
  assertEquals(fb.source, 'fallback');
  assertEquals(fb.allowed, false);
  assertEquals(fb.projectedBytes, STORAGE_LIMIT_BYTES + 1);

  const dbErrClient = mockClient({
    rpcError: { code: '57014', message: 'statement timeout' }
  });
  await assertRejects(
    () => checkStorageQuota(dbErrClient, 'u-1', { incomingBytes: 10 }),
    Error,
    'statement timeout'
  );
});
