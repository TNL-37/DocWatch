import type {
  DiffPayload,
  NotificationPreferences,
  SyncFileResult,
  WatchAlert,
  WatchRule,
  WatchRuleType
} from '../types/watch';
import {
  parseDiffPayload,
  parseNotificationPreferences,
  parseSyncFileResult,
  parseWatchAlert,
  parseWatchRule
} from '../types/watch';
import { supabase } from './supabase';

async function extractEdgeError(error: unknown, data: unknown): Promise<string> {
  if (typeof data === 'object' && data !== null && 'error' in data) {
    const candidate = (data as { error: unknown }).error;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate;
    }
  }
  if (typeof error === 'object' && error !== null && 'context' in error) {
    const ctx = (error as { context: unknown }).context;
    if (ctx instanceof Response) {
      try {
        const parsed: unknown = await ctx.clone().json();
        if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
          const msg = (parsed as { error: unknown }).error;
          if (typeof msg === 'string' && msg.trim()) {
            return msg;
          }
        }
      } catch {
        // Ignore parse failure
      }
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Request failed. Please try again.';
}

export async function syncFileNow(fileId?: string): Promise<SyncFileResult[]> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('files-sync-now', {
    body: fileId ? { fileId } : {}
  });
  if (error || typeof data !== 'object' || data === null) {
    throw new Error(await extractEdgeError(error, data));
  }
  const obj = data as { results?: unknown };
  if (!Array.isArray(obj.results)) {
    return [];
  }
  return obj.results
    .map(parseSyncFileResult)
    .filter((item): item is SyncFileResult => item !== null);
}

export async function fetchFullDiff(changeId: string): Promise<{
  diff: DiffPayload | null;
  isFullArchive: boolean;
}> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('files-get-diff', {
    body: { changeId }
  });
  if (error || typeof data !== 'object' || data === null) {
    throw new Error(await extractEdgeError(error, data));
  }
  const obj = data as { diff?: unknown; isFullArchive?: unknown };
  return {
    diff: parseDiffPayload(obj.diff),
    isFullArchive: obj.isFullArchive === true
  };
}

export async function listWatchRules(userId: string, fileId: string): Promise<WatchRule[]> {
  if (!supabase) {
    return [];
  }
  const { data, error } = await supabase
    .from('watch_rules')
    .select(
      'id, user_id, file_id, rule_type, pattern, sheet_name, label, case_sensitive, enabled, match_count, last_matched_at, created_at, updated_at'
    )
    .eq('user_id', userId)
    .eq('file_id', fileId)
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }
  return (Array.isArray(data) ? data : [])
    .map(parseWatchRule)
    .filter((item): item is WatchRule => item !== null);
}

export async function createWatchRule(params: {
  userId: string;
  fileId: string;
  ruleType: WatchRuleType;
  pattern: string;
  sheetName?: string | null;
  label?: string | null;
  caseSensitive?: boolean;
}): Promise<WatchRule> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase
    .from('watch_rules')
    .insert({
      user_id: params.userId,
      file_id: params.fileId,
      rule_type: params.ruleType,
      pattern: params.pattern.trim(),
      sheet_name: params.sheetName?.trim() || null,
      label: params.label?.trim() || null,
      case_sensitive: params.caseSensitive === true,
      enabled: true
    })
    .select(
      'id, user_id, file_id, rule_type, pattern, sheet_name, label, case_sensitive, enabled, match_count, last_matched_at, created_at, updated_at'
    )
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Could not create watch rule.');
  }
  const parsed = parseWatchRule(data);
  if (!parsed) {
    throw new Error('Server returned an invalid watch rule.');
  }
  return parsed;
}

export async function toggleWatchRule(
  userId: string,
  ruleId: string,
  enabled: boolean
): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase
    .from('watch_rules')
    .update({ enabled })
    .eq('id', ruleId)
    .eq('user_id', userId);
  if (error) {
    throw new Error(error.message);
  }
}

export async function deleteWatchRule(userId: string, ruleId: string): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase
    .from('watch_rules')
    .delete()
    .eq('id', ruleId)
    .eq('user_id', userId);
  if (error) {
    throw new Error(error.message);
  }
}

export async function listWatchAlerts(userId: string, limit = 40): Promise<WatchAlert[]> {
  if (!supabase) {
    return [];
  }
  const { data, error } = await supabase
    .from('watch_alerts')
    .select(
      'id, user_id, file_id, rule_id, change_id, rule_type, title, snippet, location, is_read, push_status, created_at'
    )
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(error.message);
  }
  return (Array.isArray(data) ? data : [])
    .map(parseWatchAlert)
    .filter((item): item is WatchAlert => item !== null);
}

export async function markAlertRead(userId: string, alertId: string): Promise<void> {
  if (!supabase) {
    return;
  }
  const { error } = await supabase
    .from('watch_alerts')
    .update({ is_read: true })
    .eq('id', alertId)
    .eq('user_id', userId);
  if (error) {
    throw new Error(error.message);
  }
}

export async function markAllAlertsRead(userId: string): Promise<void> {
  if (!supabase) {
    return;
  }
  const { error } = await supabase
    .from('watch_alerts')
    .update({ is_read: true })
    .eq('user_id', userId)
    .eq('is_read', false);
  if (error) {
    throw new Error(error.message);
  }
}

export async function deleteWatchAlert(userId: string, alertId: string): Promise<void> {
  if (!supabase) {
    return;
  }
  const { error } = await supabase
    .from('watch_alerts')
    .delete()
    .eq('id', alertId)
    .eq('user_id', userId);
  if (error) {
    throw new Error(error.message);
  }
}

export async function getNotificationPrefs(userId: string): Promise<NotificationPreferences | null> {
  if (!supabase) {
    return null;
  }
  const { data, error } = await supabase
    .from('notification_preferences')
    .select(
      'user_id, push_enabled, notify_all_changes, notify_watch_matches, include_diff_preview, updated_at'
    )
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message);
  }
  return data ? parseNotificationPreferences(data) : null;
}

export async function saveNotificationPrefs(
  userId: string,
  prefs: {
    push_enabled: boolean;
    notify_all_changes: boolean;
    notify_watch_matches: boolean;
    include_diff_preview: boolean;
  }
): Promise<NotificationPreferences> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase
    .from('notification_preferences')
    .upsert(
      {
        user_id: userId,
        push_enabled: prefs.push_enabled,
        notify_all_changes: prefs.notify_all_changes,
        notify_watch_matches: prefs.notify_watch_matches,
        include_diff_preview: prefs.include_diff_preview
      },
      { onConflict: 'user_id' }
    )
    .select(
      'user_id, push_enabled, notify_all_changes, notify_watch_matches, include_diff_preview, updated_at'
    )
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? 'Could not save notification preferences.');
  }
  const parsed = parseNotificationPreferences(data);
  if (!parsed) {
    throw new Error('Server returned invalid notification preferences.');
  }
  return parsed;
}

export async function sendTestPush(): Promise<{
  sent: number;
  failed: number;
  deactivated: number;
  skippedReason?: string;
}> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('push-test', {
    body: {}
  });
  if (error || typeof data !== 'object' || data === null) {
    throw new Error(await extractEdgeError(error, data));
  }
  const obj = data as {
    sent?: unknown;
    failed?: unknown;
    deactivated?: unknown;
    skippedReason?: unknown;
  };
  return {
    sent: typeof obj.sent === 'number' ? obj.sent : 0,
    failed: typeof obj.failed === 'number' ? obj.failed : 0,
    deactivated: typeof obj.deactivated === 'number' ? obj.deactivated : 0,
    skippedReason: typeof obj.skippedReason === 'string' ? obj.skippedReason : undefined
  };
}
