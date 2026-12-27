import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type { DiffResult, SheetDiffEntry, TextDiffEntry } from './diffEngine.ts';
import { sendPushToUser } from './webPush.ts';

export interface WatchRuleRow {
  id: string;
  rule_type: 'keyword' | 'cell' | 'row' | 'formula';
  pattern: string;
  sheet_name: string | null;
  label: string | null;
  case_sensitive: boolean;
  enabled: boolean;
}

interface NotificationPrefsRow {
  push_enabled: boolean;
  notify_all_changes: boolean;
  notify_watch_matches: boolean;
  include_diff_preview: boolean;
}

export function colLettersToIndex(letters: string): number {
  const upper = letters.toUpperCase();
  let num = 0;
  for (let i = 0; i < upper.length; i += 1) {
    num = num * 26 + (upper.charCodeAt(i) - 64);
  }
  return num - 1;
}

export function parseSheetPrefix(raw: string): { sheet: string | null; rest: string } {
  const trimmed = raw.trim();
  const quoted = trimmed.match(/^'([^']+)'!(.+)$/);
  if (quoted) {
    return { sheet: quoted[1].trim(), rest: quoted[2].trim() };
  }
  const plain = trimmed.match(/^([^!]+)!(.+)$/);
  if (plain) {
    return { sheet: plain[1].trim(), rest: plain[2].trim() };
  }
  return { sheet: null, rest: trimmed };
}

export function sheetMatches(expected: string | null, actual: string): boolean {
  if (!expected) {
    return true;
  }
  return expected.trim().toLowerCase() === actual.trim().toLowerCase();
}

export function matchCellRule(rule: WatchRuleRow, entry: SheetDiffEntry): boolean {
  const parsed = parseSheetPrefix(rule.pattern);
  const sheetFilter = rule.sheet_name || parsed.sheet;
  if (!sheetMatches(sheetFilter, entry.sheetTitle)) {
    return false;
  }
  const rangeMatch = parsed.rest.match(/^\$?([A-Za-z]+)\$?(\d+)\s*:\s*\$?([A-Za-z]+)\$?(\d+)$/);
  if (rangeMatch) {
    const c1 = colLettersToIndex(rangeMatch[1]);
    const r1 = Number(rangeMatch[2]);
    const c2 = colLettersToIndex(rangeMatch[3]);
    const r2 = Number(rangeMatch[4]);
    const minC = Math.min(c1, c2);
    const maxC = Math.max(c1, c2);
    const minR = Math.min(r1, r2);
    const maxR = Math.max(r1, r2);
    return entry.col >= minC && entry.col <= maxC && entry.row >= minR && entry.row <= maxR;
  }
  const singleMatch = parsed.rest.match(/^\$?([A-Za-z]+)\$?(\d+)$/);
  if (singleMatch) {
    return entry.col === colLettersToIndex(singleMatch[1]) && entry.row === Number(singleMatch[2]);
  }
  return false;
}

export function matchRowRule(rule: WatchRuleRow, entry: SheetDiffEntry): boolean {
  const parsed = parseSheetPrefix(rule.pattern);
  const sheetFilter = rule.sheet_name || parsed.sheet;
  if (!sheetMatches(sheetFilter, entry.sheetTitle)) {
    return false;
  }
  const cleaned = parsed.rest.replace(/^rows?\s+/i, '').trim();
  const rangeMatch = cleaned.match(/^(\d+)\s*[:\-]\s*(\d+)$/);
  if (rangeMatch) {
    const r1 = Number(rangeMatch[1]);
    const r2 = Number(rangeMatch[2]);
    return entry.row >= Math.min(r1, r2) && entry.row <= Math.max(r1, r2);
  }
  const singleMatch = cleaned.match(/^(\d+)$/);
  if (singleMatch) {
    return entry.row === Number(singleMatch[1]);
  }
  return false;
}

export function containsNeedle(haystack: string | undefined, needle: string, caseSensitive: boolean): boolean {
  if (!haystack) {
    return false;
  }
  return caseSensitive
    ? haystack.includes(needle)
    : haystack.toLowerCase().includes(needle.toLowerCase());
}

export function matchFormulaRule(rule: WatchRuleRow, entry: SheetDiffEntry): boolean {
  if (rule.sheet_name && !sheetMatches(rule.sheet_name, entry.sheetTitle)) {
    return false;
  }
  const hasFormulaInvolvement = Boolean(entry.oldFormula || entry.newFormula);
  if (!hasFormulaInvolvement) {
    return false;
  }
  const pattern = rule.pattern.trim();
  if (pattern === '*' || pattern.toLowerCase() === 'any') {
    return (entry.oldFormula ?? '') !== (entry.newFormula ?? '');
  }
  return (
    containsNeedle(entry.newFormula, pattern, rule.case_sensitive) ||
    containsNeedle(entry.oldFormula, pattern, rule.case_sensitive)
  );
}

function formatSheetSnippet(entry: SheetDiffEntry): string {
  const where = `${entry.sheetTitle}!${entry.cellRef}`;
  if (entry.kind === 'formula_changed') {
    return `${where}: formula ${entry.oldFormula ?? '(none)'} → ${entry.newFormula ?? '(none)'} (value: ${entry.newValue ?? ''})`;
  }
  if (entry.kind === 'added') {
    return `${where}: added "${entry.newFormula ?? entry.newValue ?? ''}"`;
  }
  if (entry.kind === 'removed') {
    return `${where}: removed "${entry.oldFormula ?? entry.oldValue ?? ''}"`;
  }
  return `${where}: "${entry.oldValue ?? ''}" → "${entry.newValue ?? ''}"`;
}

function formatTextSnippet(entry: TextDiffEntry): string {
  const loc = entry.page ? `Page ${entry.page}` : `Block #${entry.index}`;
  if (entry.kind === 'added') {
    return `${loc}: + "${(entry.after ?? '').slice(0, 140)}"`;
  }
  if (entry.kind === 'removed') {
    return `${loc}: - "${(entry.before ?? '').slice(0, 140)}"`;
  }
  return `${loc}: "${(entry.before ?? '').slice(0, 70)}" → "${(entry.after ?? '').slice(0, 70)}"`;
}

export async function evaluateWatchRulesAndNotify(params: {
  adminClient: SupabaseClient;
  userId: string;
  fileId: string;
  fileTitle: string;
  changeId: string;
  diff: DiffResult;
  changedAtIso: string;
}): Promise<{ alertsCreated: number; watchMatches: number; pushSent: number }> {
  const { adminClient, userId, fileId, fileTitle, changeId, diff, changedAtIso } = params;

  const [{ data: rulesRaw }, { data: prefsRaw }] = await Promise.all([
    adminClient
      .from('watch_rules')
      .select('id, rule_type, pattern, sheet_name, label, case_sensitive, enabled')
      .eq('user_id', userId)
      .eq('file_id', fileId)
      .eq('enabled', true),
    adminClient
      .from('notification_preferences')
      .select('push_enabled, notify_all_changes, notify_watch_matches, include_diff_preview')
      .eq('user_id', userId)
      .maybeSingle()
  ]);

  const rules: WatchRuleRow[] = Array.isArray(rulesRaw) ? (rulesRaw as WatchRuleRow[]) : [];
  const prefs: NotificationPrefsRow = (prefsRaw as NotificationPrefsRow | null) ?? {
    push_enabled: false,
    notify_all_changes: true,
    notify_watch_matches: true,
    include_diff_preview: true
  };

  const alertsToInsert: Array<{
    user_id: string;
    file_id: string;
    rule_id: string | null;
    change_id: string;
    rule_type: 'keyword' | 'cell' | 'row' | 'formula' | 'file_change';
    title: string;
    snippet: string;
    location: string | null;
    push_status: 'pending' | 'sent' | 'skipped' | 'failed';
  }> = [];

  const matchedRuleIds: string[] = [];
  let firstWatchAlert: { title: string; snippet: string } | null = null;

  for (const rule of rules) {
    let hitCount = 0;
    let firstSnippet = '';
    let firstLocation: string | null = null;

    if (diff.fullPayload.kind === 'spreadsheet') {
      for (const entry of diff.fullPayload.entries) {
        let matched = false;
        if (rule.rule_type === 'cell') matched = matchCellRule(rule, entry);
        else if (rule.rule_type === 'row') matched = matchRowRule(rule, entry);
        else if (rule.rule_type === 'formula') matched = matchFormulaRule(rule, entry);
        else if (rule.rule_type === 'keyword') {
          if (rule.sheet_name && !sheetMatches(rule.sheet_name, entry.sheetTitle)) {
            continue;
          }
          matched =
            containsNeedle(entry.newValue, rule.pattern, rule.case_sensitive) ||
            containsNeedle(entry.oldValue, rule.pattern, rule.case_sensitive) ||
            containsNeedle(entry.newFormula, rule.pattern, rule.case_sensitive) ||
            containsNeedle(entry.oldFormula, rule.pattern, rule.case_sensitive);
        }

        if (matched) {
          hitCount += 1;
          if (!firstSnippet) {
            firstSnippet = formatSheetSnippet(entry);
            firstLocation = `${entry.sheetTitle}!${entry.cellRef}`;
          }
        }
      }
    } else if (rule.rule_type === 'keyword') {
      for (const entry of diff.fullPayload.entries) {
        const matched =
          containsNeedle(entry.after, rule.pattern, rule.case_sensitive) ||
          containsNeedle(entry.before, rule.pattern, rule.case_sensitive);
        if (matched) {
          hitCount += 1;
          if (!firstSnippet) {
            firstSnippet = formatTextSnippet(entry);
            firstLocation = entry.page ? `Page ${entry.page}` : `Block #${entry.index}`;
          }
        }
      }
    }

    if (hitCount > 0) {
      matchedRuleIds.push(rule.id);
      const displayLabel = rule.label?.trim() || `${rule.rule_type}: ${rule.pattern}`;
      const snippet =
        hitCount > 1
          ? `${firstSnippet} (+${hitCount - 1} more match${hitCount - 1 === 1 ? '' : 'es'})`
          : firstSnippet;
      const alertTitle = `Watch hit in ${fileTitle} — ${displayLabel}`;
      alertsToInsert.push({
        user_id: userId,
        file_id: fileId,
        rule_id: rule.id,
        change_id: changeId,
        rule_type: rule.rule_type,
        title: alertTitle,
        snippet: snippet.slice(0, 280),
        location: firstLocation,
        push_status: prefs.push_enabled && prefs.notify_watch_matches ? 'pending' : 'skipped'
      });
      if (!firstWatchAlert) {
        firstWatchAlert = { title: alertTitle, snippet };
      }
    }
  }

  for (const ruleId of matchedRuleIds) {
    await adminClient.rpc('increment_watch_rule_match', {
      p_rule_id: ruleId,
      p_matched_at: changedAtIso
    });
  }

  if (prefs.notify_all_changes || alertsToInsert.length === 0) {
    alertsToInsert.push({
      user_id: userId,
      file_id: fileId,
      rule_id: null,
      change_id: changeId,
      rule_type: 'file_change',
      title: `Updated: ${fileTitle}`,
      snippet: diff.summaryHint,
      location: null,
      push_status: prefs.push_enabled && prefs.notify_all_changes ? 'pending' : 'skipped'
    });
  }

  const { data: insertedAlerts } = await adminClient
    .from('watch_alerts')
    .insert(alertsToInsert)
    .select('id, push_status');

  let pushSent = 0;
  const shouldSendWatchPush = prefs.push_enabled && prefs.notify_watch_matches && firstWatchAlert !== null;
  const shouldSendGeneralPush = prefs.push_enabled && prefs.notify_all_changes;

  if (shouldSendWatchPush || shouldSendGeneralPush) {
    const pushTitle = shouldSendWatchPush
      ? firstWatchAlert!.title
      : `DocWatch: ${fileTitle} updated`;
    const pushBody = prefs.include_diff_preview
      ? shouldSendWatchPush
        ? firstWatchAlert!.snippet
        : diff.summaryHint
      : 'Open DocWatch to review the latest changes.';

    const pushResult = await sendPushToUser(adminClient, userId, {
      title: pushTitle,
      body: pushBody,
      url: `/?file=${encodeURIComponent(fileId)}`,
      tag: `docwatch-file-${fileId}`
    });
    pushSent = pushResult.sent;

    const pendingIds = Array.isArray(insertedAlerts)
      ? insertedAlerts
          .filter((a) => a.push_status === 'pending' && typeof a.id === 'string')
          .map((a) => a.id as string)
      : [];

    if (pendingIds.length > 0) {
      await adminClient
        .from('watch_alerts')
        .update({ push_status: pushSent > 0 ? 'sent' : pushResult.failed > 0 ? 'failed' : 'skipped' })
        .in('id', pendingIds);
    }
  }

  return {
    alertsCreated: alertsToInsert.length,
    watchMatches: matchedRuleIds.length,
    pushSent
  };
}
