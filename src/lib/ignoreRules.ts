import type { DiffPayload, SheetDiffEntry, TextDiffEntry } from '../types/watch';

export interface IgnoreRuleConfig {
  patterns: string[];
  ignoreWhitespace: boolean;
}

function normalizeForMatch(text: string, ignoreWhitespace: boolean): string {
  if (!ignoreWhitespace) {
    return text;
  }
  return text.replace(/\s+/g, ' ').trim();
}

function matchesAnyPattern(haystack: string, patterns: string[]): boolean {
  const trimmed = haystack.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  for (const raw of patterns) {
    const p = raw.trim();
    if (!p) continue;
    if (p.startsWith('/') && p.endsWith('/') && p.length > 2) {
      try {
        const re = new RegExp(p.slice(1, -1), 'i');
        if (re.test(trimmed)) return true;
        continue;
      } catch {
        // Fallback to literal substring if invalid regex
      }
    }
    if (lower.includes(p.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function isTextEntryIgnored(entry: TextDiffEntry, config: IgnoreRuleConfig): boolean {
  const before = entry.before ?? '';
  const after = entry.after ?? '';
  if (
    config.ignoreWhitespace &&
    entry.kind === 'edited' &&
    normalizeForMatch(before, true) === normalizeForMatch(after, true)
  ) {
    return true;
  }
  return matchesAnyPattern(`${before}\n${after}`, config.patterns);
}

function isSheetEntryIgnored(entry: SheetDiffEntry, config: IgnoreRuleConfig): boolean {
  const oldVal = entry.oldValue ?? '';
  const newVal = entry.newValue ?? '';
  const oldFx = entry.oldFormula ?? '';
  const newFx = entry.newFormula ?? '';
  if (
    config.ignoreWhitespace &&
    entry.kind === 'edited' &&
    normalizeForMatch(oldVal, true) === normalizeForMatch(newVal, true)
  ) {
    return true;
  }
  return matchesAnyPattern(
    `${entry.sheetTitle}!${entry.cellRef} ${oldVal} ${newVal} ${oldFx} ${newFx}`,
    config.patterns
  );
}

export function filterDiffPayload(
  payload: DiffPayload,
  config: IgnoreRuleConfig
): { payload: DiffPayload; ignoredCount: number } {
  const cleanPatterns = config.patterns.map((p) => p.trim()).filter(Boolean);
  if (!config.ignoreWhitespace && cleanPatterns.length === 0) {
    return { payload, ignoredCount: 0 };
  }

  const normalizedConfig: IgnoreRuleConfig = {
    patterns: cleanPatterns,
    ignoreWhitespace: config.ignoreWhitespace
  };

  if (payload.kind === 'text') {
    const kept: TextDiffEntry[] = [];
    let ignoredCount = 0;
    for (const entry of payload.entries) {
      if (isTextEntryIgnored(entry, normalizedConfig)) {
        ignoredCount += 1;
      } else {
        kept.push(entry);
      }
    }
    return {
      payload: {
        ...payload,
        entries: kept,
        totalEntries: Math.max(0, payload.totalEntries - ignoredCount)
      },
      ignoredCount
    };
  }

  const kept: SheetDiffEntry[] = [];
  let ignoredCount = 0;
  for (const entry of payload.entries) {
    if (isSheetEntryIgnored(entry, normalizedConfig)) {
      ignoredCount += 1;
    } else {
      kept.push(entry);
    }
  }
  return {
    payload: {
      ...payload,
      entries: kept,
      totalEntries: Math.max(0, payload.totalEntries - ignoredCount)
    },
    ignoredCount
  };
}
