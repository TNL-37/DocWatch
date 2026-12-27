import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  checkTrackedFilesLimit,
  computeBackoffMinutes,
  computeJobRetryDelayMs,
  computeNextCheckAfterIso,
  consumeAiSummaryQuota,
  DEFAULT_MAX_AI_SUMMARIES_PER_USER_DAY,
  DEFAULT_MAX_TRACKED_FILES_PER_USER,
  getMaxAiSummariesPerUserDay,
  getMaxTrackedFilesPerUser,
  isMissingColumnError,
  isTrivialChangeForAi
} from './abuseControls.ts';

function mockCountClient(count: number | null, error?: { message: string } | null): SupabaseClient {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            gte: () => Promise.resolve({ count, error: error ?? null })
          }),
          then: (resolve: (v: { count: number | null; error: { message: string } | null }) => void) =>
            resolve({ count, error: error ?? null })
        })
      })
    }),
    rpc: () => Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'not found' } })
  } as unknown as SupabaseClient;
}

Deno.test('env cap parsers use defaults and reject invalid values', () => {
  const prevFiles = Deno.env.get('MAX_TRACKED_FILES_PER_USER');
  const prevAi = Deno.env.get('MAX_AI_SUMMARIES_PER_USER_DAY');
  try {
    Deno.env.delete('MAX_TRACKED_FILES_PER_USER');
    Deno.env.delete('MAX_AI_SUMMARIES_PER_USER_DAY');
    assertEquals(getMaxTrackedFilesPerUser(), DEFAULT_MAX_TRACKED_FILES_PER_USER);
    assertEquals(getMaxAiSummariesPerUserDay(), DEFAULT_MAX_AI_SUMMARIES_PER_USER_DAY);

    Deno.env.set('MAX_TRACKED_FILES_PER_USER', '40');
    Deno.env.set('MAX_AI_SUMMARIES_PER_USER_DAY', '0');
    assertEquals(getMaxTrackedFilesPerUser(), 40);
    assertEquals(getMaxAiSummariesPerUserDay(), 0);

    Deno.env.set('MAX_TRACKED_FILES_PER_USER', '-5');
    Deno.env.set('MAX_AI_SUMMARIES_PER_USER_DAY', 'abc');
    assertEquals(getMaxTrackedFilesPerUser(), DEFAULT_MAX_TRACKED_FILES_PER_USER);
    assertEquals(getMaxAiSummariesPerUserDay(), DEFAULT_MAX_AI_SUMMARIES_PER_USER_DAY);
  } finally {
    if (prevFiles === undefined) Deno.env.delete('MAX_TRACKED_FILES_PER_USER');
    else Deno.env.set('MAX_TRACKED_FILES_PER_USER', prevFiles);
    if (prevAi === undefined) Deno.env.delete('MAX_AI_SUMMARIES_PER_USER_DAY');
    else Deno.env.set('MAX_AI_SUMMARIES_PER_USER_DAY', prevAi);
  }
});

Deno.test('exponential backoff grows cleanly and caps at 60 minutes', () => {
  assertEquals(computeBackoffMinutes(0), 0);
  assertEquals(computeBackoffMinutes(1), 2);
  assertEquals(computeBackoffMinutes(2), 4);
  assertEquals(computeBackoffMinutes(3), 8);
  assertEquals(computeBackoffMinutes(4), 16);
  assertEquals(computeBackoffMinutes(5), 32);
  assertEquals(computeBackoffMinutes(6), 60);
  assertEquals(computeBackoffMinutes(20), 60);

  assertEquals(computeNextCheckAfterIso(0, 1_000_000), null);
  assertEquals(computeNextCheckAfterIso(2, 1_000_000), new Date(1_000_000 + 4 * 60_000).toISOString());
  assertEquals(computeJobRetryDelayMs(3), 8 * 60_000);
  assertEquals(isMissingColumnError({ code: '42703', message: 'column does not exist' }), true);
  assertEquals(isMissingColumnError({ code: '57014', message: 'timeout' }), false);
});

Deno.test('isTrivialChangeForAi skips whitespace/empty/initial/metadata and keeps real edits', () => {
  assertEquals(isTrivialChangeForAi({ change_type: 'initial', diff_json: null }).trivial, true);
  assertEquals(isTrivialChangeForAi({ change_type: 'metadata', diff_json: { note: 'size changed' } }).trivial, true);
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'edited',
      diff_json: { note: 'Content updated (previous snapshot was unavailable for comparison).' }
    }).trivial,
    true
  );

  // Text whitespace-only vs real change
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'edited',
      diff_json: {
        kind: 'text',
        entries: [{ kind: 'edited', before: 'Hello   world\n', after: ' Hello world ' }]
      }
    }).trivial,
    true
  );
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'added',
      diff_json: { kind: 'text', entries: [{ kind: 'added', after: '   \n\t  ' }] }
    }).trivial,
    true
  );
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'edited',
      diff_json: { kind: 'text', entries: [{ kind: 'edited', before: '$5', after: '$9' }] }
    }).trivial,
    false
  );

  // Spreadsheet empty / whitespace vs tab add / formula change
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'edited',
      diff_json: { kind: 'spreadsheet', addedSheets: [], removedSheets: [], entries: [] }
    }).trivial,
    true
  );
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'edited',
      diff_json: {
        kind: 'spreadsheet',
        addedSheets: [],
        removedSheets: [],
        entries: [{ kind: 'edited', oldValue: '10 ', newValue: ' 10' }]
      }
    }).trivial,
    true
  );
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'edited',
      diff_json: {
        kind: 'spreadsheet',
        addedSheets: ['Q4'],
        removedSheets: [],
        entries: []
      }
    }).trivial,
    false
  );
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'edited',
      diff_json: {
        kind: 'spreadsheet',
        addedSheets: [],
        removedSheets: [],
        entries: [{ kind: 'formula_changed', oldFormula: '=SUM(A1:A2)', newFormula: '=SUM(A1:A3)', oldValue: '2', newValue: '5' }]
      }
    }).trivial,
    false
  );

  // Structure change always kept
  assertEquals(
    isTrivialChangeForAi({
      change_type: 'structure',
      diff_stats: { structureChanged: true },
      diff_json: { note: 'Format changed' }
    }).trivial,
    false
  );
});

Deno.test('checkTrackedFilesLimit enforces exact cap boundary', async () => {
  const below = await checkTrackedFilesLimit(mockCountClient(24), 'u-1', 25);
  assertEquals(below.allowed, true);
  assertEquals(below.currentCount, 24);

  const atCap = await checkTrackedFilesLimit(mockCountClient(25), 'u-1', 25);
  assertEquals(atCap.allowed, false);
  assertEquals(atCap.currentCount, 25);

  await assertRejects(
    () => checkTrackedFilesLimit(mockCountClient(null, { message: 'boom' }), 'u-1', 25),
    Error,
    'boom'
  );
});

Deno.test('consumeAiSummaryQuota uses RPC, handles zero cap, falls back on missing RPC, and throws on DB errors', async () => {
  const zero = await consumeAiSummaryQuota(mockCountClient(0), 'u-1', 0);
  assertEquals(zero.allowed, false);
  assertEquals(zero.limit, 0);

  const rpcClient = {
    rpc: () =>
      Promise.resolve({
        data: { allowed: true, used: 12, limit: 50, remaining: 38, usage_date: '2026-12-28' },
        error: null
      })
  } as unknown as SupabaseClient;
  const rpcRes = await consumeAiSummaryQuota(rpcClient, 'u-1', 50);
  assertEquals(rpcRes.source, 'rpc');
  assertEquals(rpcRes.allowed, true);
  assertEquals(rpcRes.used, 12);
  assertEquals(rpcRes.remaining, 38);

  const fbAllowed = await consumeAiSummaryQuota(mockCountClient(49), 'u-1', 50, new Date('2026-12-28T01:00:00Z'));
  assertEquals(fbAllowed.source, 'fallback');
  assertEquals(fbAllowed.allowed, true);
  assertEquals(fbAllowed.used, 50);
  assertEquals(fbAllowed.remaining, 0);

  const fbBlocked = await consumeAiSummaryQuota(mockCountClient(50), 'u-1', 50, new Date('2026-12-28T01:00:00Z'));
  assertEquals(fbBlocked.source, 'fallback');
  assertEquals(fbBlocked.allowed, false);

  const errClient = {
    rpc: () => Promise.resolve({ data: null, error: { code: '57014', message: 'statement timeout' } })
  } as unknown as SupabaseClient;
  await assertRejects(
    () => consumeAiSummaryQuota(errClient, 'u-1', 50),
    Error,
    'statement timeout'
  );
});
