import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const DEFAULT_MAX_TRACKED_FILES_PER_USER = 25;
export const DEFAULT_MAX_AI_SUMMARIES_PER_USER_DAY = 50;
export const MAX_BACKOFF_MINUTES = 60;

export interface TrackedFilesLimitResult {
  allowed: boolean;
  currentCount: number;
  limit: number;
}

export interface AiQuotaResult {
  allowed: boolean;
  used: number;
  limit: number;
  remaining: number;
  usageDate: string;
  source: 'rpc' | 'fallback';
}

export interface ChangeForTrivialCheck {
  change_type: string;
  diff_stats?: Record<string, unknown> | null;
  diff_json?: Record<string, unknown> | null;
}

function parsePositiveIntEnv(name: string, fallback: number, allowZero = false): number {
  const raw = (Deno.env.get(name) ?? '').trim();
  if (!raw) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) {
    return fallback;
  }
  if (allowZero ? parsed < 0 : parsed <= 0) {
    return fallback;
  }
  return parsed;
}

export function getMaxTrackedFilesPerUser(): number {
  return parsePositiveIntEnv('MAX_TRACKED_FILES_PER_USER', DEFAULT_MAX_TRACKED_FILES_PER_USER, false);
}

export function getMaxAiSummariesPerUserDay(): number {
  return parsePositiveIntEnv(
    'MAX_AI_SUMMARIES_PER_USER_DAY',
    DEFAULT_MAX_AI_SUMMARIES_PER_USER_DAY,
    true
  );
}

export function computeBackoffMinutes(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) {
    return 0;
  }
  const step = Math.min(Math.floor(consecutiveFailures), 6);
  return Math.min(MAX_BACKOFF_MINUTES, Math.pow(2, step));
}

export function computeNextCheckAfterIso(consecutiveFailures: number, nowMs = Date.now()): string | null {
  const mins = computeBackoffMinutes(consecutiveFailures);
  if (mins <= 0) {
    return null;
  }
  return new Date(nowMs + mins * 60_000).toISOString();
}

export function computeJobRetryDelayMs(attempts: number): number {
  const safeAttempts = Number.isFinite(attempts) ? Math.max(1, Math.floor(attempts)) : 1;
  return computeBackoffMinutes(safeAttempts) * 60_000;
}

function normalizeWhitespace(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/\s+/g, ' ').trim();
}

function toNonNegativeInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }
  return 0;
}

export function isMissingRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) {
    return false;
  }
  if (error.code === 'PGRST202' || error.code === '42883') {
    return true;
  }
  const msg = error.message ?? '';
  return /consume_ai_summary_quota|could not find the function|does not exist/i.test(msg);
}

export function isMissingColumnError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) {
    return false;
  }
  if (error.code === '42703' || error.code === 'PGRST204') {
    return true;
  }
  const msg = error.message ?? '';
  return /next_check_after|consecutive_failures|does not exist|schema cache/i.test(msg);
}

export function isTrivialChangeForAi(
  change: ChangeForTrivialCheck
): { trivial: boolean; reason?: string } {
  if (change.change_type === 'initial') {
    return { trivial: true, reason: 'Initial snapshot saved; AI summary skipped.' };
  }

  if (change.diff_stats?.visualBaseline === true && change.diff_stats?.visualChanged !== true) {
    return { trivial: true, reason: 'Visual tracking baseline saved; AI summary skipped.' };
  }

  if (
    change.diff_stats?.structureChanged === true ||
    change.diff_stats?.visualChanged === true ||
    change.change_type === 'structure'
  ) {
    return { trivial: false };
  }

  const diff = change.diff_json;
  if (!diff || typeof diff !== 'object') {
    return { trivial: true, reason: 'No content diff available to summarize.' };
  }

  const kind = diff.kind;
  const visualChanges = Array.isArray(diff.visualChanges) ? diff.visualChanges : [];
  if (visualChanges.length > 0) {
    return { trivial: false };
  }
  const entries = Array.isArray(diff.entries) ? diff.entries : [];

  if (kind === 'text') {
    if (entries.length === 0) {
      return { trivial: true, reason: 'No text changes detected.' };
    }
    const hasMeaningful = entries.some((raw) => {
      if (!raw || typeof raw !== 'object') {
        return false;
      }
      const entry = raw as Record<string, unknown>;
      if (entry.kind === 'added') {
        return normalizeWhitespace(entry.after).length > 0;
      }
      if (entry.kind === 'removed') {
        return normalizeWhitespace(entry.before).length > 0;
      }
      return normalizeWhitespace(entry.before) !== normalizeWhitespace(entry.after);
    });
    if (!hasMeaningful) {
      return { trivial: true, reason: 'Whitespace-only edit; AI summary skipped.' };
    }
    return { trivial: false };
  }

  if (kind === 'spreadsheet') {
    const addedSheets = Array.isArray(diff.addedSheets) ? diff.addedSheets : [];
    const removedSheets = Array.isArray(diff.removedSheets) ? diff.removedSheets : [];
    if (addedSheets.length > 0 || removedSheets.length > 0) {
      return { trivial: false };
    }
    if (entries.length === 0) {
      return { trivial: true, reason: 'No cell changes detected.' };
    }
    const hasMeaningful = entries.some((raw) => {
      if (!raw || typeof raw !== 'object') {
        return false;
      }
      const entry = raw as Record<string, unknown>;
      if (entry.kind === 'formula_changed') {
        return (
          normalizeWhitespace(entry.oldFormula) !== normalizeWhitespace(entry.newFormula) ||
          normalizeWhitespace(entry.oldValue) !== normalizeWhitespace(entry.newValue)
        );
      }
      if (entry.kind === 'added') {
        return normalizeWhitespace(entry.newValue).length > 0;
      }
      if (entry.kind === 'removed') {
        return normalizeWhitespace(entry.oldValue).length > 0;
      }
      return normalizeWhitespace(entry.oldValue) !== normalizeWhitespace(entry.newValue);
    });
    if (!hasMeaningful) {
      return { trivial: true, reason: 'Whitespace-only cell edit; AI summary skipped.' };
    }
    return { trivial: false };
  }

  if (change.change_type === 'metadata') {
    return { trivial: true, reason: 'Metadata-only update; AI summary skipped.' };
  }

  const note = typeof diff.note === 'string' ? diff.note : '';
  if (/previous snapshot was unavailable|no selectable text/i.test(note)) {
    return { trivial: true, reason: 'No diff available to summarize.' };
  }

  return { trivial: true, reason: 'No meaningful content changes to summarize.' };
}

export async function checkTrackedFilesLimit(
  adminClient: SupabaseClient,
  userId: string,
  limitOverride?: number
): Promise<TrackedFilesLimitResult> {
  const limit =
    typeof limitOverride === 'number' && Number.isFinite(limitOverride) && limitOverride > 0
      ? Math.floor(limitOverride)
      : getMaxTrackedFilesPerUser();

  const { count, error } = await adminClient
    .from('tracked_files')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);

  if (error) {
    throw new Error(`Could not check tracked file limit: ${error.message}`);
  }

  const currentCount = typeof count === 'number' && Number.isFinite(count) && count >= 0 ? count : 0;
  return {
    allowed: currentCount < limit,
    currentCount,
    limit
  };
}

export async function consumeAiSummaryQuota(
  adminClient: SupabaseClient,
  userId: string,
  limitOverride?: number,
  now = new Date()
): Promise<AiQuotaResult> {
  const limit =
    typeof limitOverride === 'number' && Number.isFinite(limitOverride) && limitOverride >= 0
      ? Math.floor(limitOverride)
      : getMaxAiSummariesPerUserDay();
  const usageDate = now.toISOString().slice(0, 10);

  if (limit === 0) {
    return {
      allowed: false,
      used: 0,
      limit: 0,
      remaining: 0,
      usageDate,
      source: 'rpc'
    };
  }

  const { data, error } = await adminClient.rpc('consume_ai_summary_quota', {
    p_user_id: userId,
    p_daily_limit: limit
  });

  if (!error && data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const used = toNonNegativeInt(obj.used);
    const resolvedLimit = toNonNegativeInt(obj.limit) || limit;
    return {
      allowed: obj.allowed === true,
      used,
      limit: resolvedLimit,
      remaining: Math.max(0, resolvedLimit - used),
      usageDate: typeof obj.usage_date === 'string' ? obj.usage_date : usageDate,
      source: 'rpc'
    };
  }

  if (error && !isMissingRpcError(error)) {
    throw new Error(`Could not check AI summary quota: ${error.message ?? 'unknown RPC error'}`);
  }

  const startOfUtcDayIso = `${usageDate}T00:00:00.000Z`;
  const { count, error: fallbackErr } = await adminClient
    .from('ai_summary_batches')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('status', 'completed')
    .gte('updated_at', startOfUtcDayIso);

  if (fallbackErr) {
    throw new Error(`Could not check AI summary quota: ${fallbackErr.message}`);
  }

  const completedToday =
    typeof count === 'number' && Number.isFinite(count) && count >= 0 ? count : 0;
  const allowed = completedToday < limit;
  const used = allowed ? completedToday + 1 : completedToday;

  return {
    allowed,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    usageDate,
    source: 'fallback'
  };
}
