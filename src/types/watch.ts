export type WatchRuleType = 'keyword' | 'cell' | 'row' | 'formula';
export type AlertRuleType = WatchRuleType | 'file_change';
export type PushDeliveryStatus = 'pending' | 'sent' | 'skipped' | 'failed';

export interface WatchRule {
  id: string;
  user_id: string;
  file_id: string;
  rule_type: WatchRuleType;
  pattern: string;
  sheet_name: string | null;
  label: string | null;
  case_sensitive: boolean;
  enabled: boolean;
  match_count: number;
  last_matched_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WatchAlert {
  id: string;
  user_id: string;
  file_id: string;
  rule_id: string | null;
  change_id: string;
  rule_type: AlertRuleType;
  title: string;
  snippet: string;
  location: string | null;
  is_read: boolean;
  push_status: PushDeliveryStatus;
  created_at: string;
}

export interface NotificationPreferences {
  user_id: string;
  push_enabled: boolean;
  notify_all_changes: boolean;
  notify_watch_matches: boolean;
  include_diff_preview: boolean;
  updated_at: string;
}

export interface TextDiffEntry {
  kind: 'added' | 'removed' | 'edited';
  blockType: string;
  index: number;
  page?: number;
  before?: string;
  after?: string;
}

export interface SheetDiffEntry {
  kind: 'added' | 'removed' | 'edited' | 'formula_changed';
  sheetTitle: string;
  cellRef: string;
  row: number;
  col: number;
  oldValue?: string;
  newValue?: string;
  oldFormula?: string;
  newFormula?: string;
}

export interface TextDiffPayload {
  kind: 'text';
  entries: TextDiffEntry[];
  truncated: boolean;
  totalEntries: number;
  note?: string;
  visualChanges?: string[];
}

export interface SpreadsheetDiffPayload {
  kind: 'spreadsheet';
  addedSheets: string[];
  removedSheets: string[];
  entries: SheetDiffEntry[];
  truncated: boolean;
  totalEntries: number;
  note?: string;
  visualChanges?: string[];
}

export type DiffPayload = TextDiffPayload | SpreadsheetDiffPayload;

export interface SyncFileResult {
  fileId: string;
  title: string;
  status: 'updated' | 'unchanged' | 'skipped' | 'access_lost' | 'error';
  versionNumber?: number;
  summaryHint?: string;
  watchMatches?: number;
  alertsCreated?: number;
  message?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseWatchRuleType(value: unknown): WatchRuleType {
  if (value === 'keyword' || value === 'cell' || value === 'row' || value === 'formula') {
    return value;
  }
  return 'keyword';
}

function parseAlertRuleType(value: unknown): AlertRuleType {
  if (
    value === 'keyword' ||
    value === 'cell' ||
    value === 'row' ||
    value === 'formula' ||
    value === 'file_change'
  ) {
    return value;
  }
  return 'file_change';
}

function parsePushStatus(value: unknown): PushDeliveryStatus {
  if (value === 'pending' || value === 'sent' || value === 'skipped' || value === 'failed') {
    return value;
  }
  return 'skipped';
}

export function parseWatchRule(raw: unknown): WatchRule | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.file_id !== 'string') {
    return null;
  }
  return {
    id: raw.id,
    user_id: typeof raw.user_id === 'string' ? raw.user_id : '',
    file_id: raw.file_id,
    rule_type: parseWatchRuleType(raw.rule_type),
    pattern: typeof raw.pattern === 'string' ? raw.pattern : '',
    sheet_name: strOrNull(raw.sheet_name),
    label: strOrNull(raw.label),
    case_sensitive: raw.case_sensitive === true,
    enabled: raw.enabled !== false,
    match_count: num(raw.match_count, 0),
    last_matched_at: strOrNull(raw.last_matched_at),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : ''
  };
}

export function parseWatchAlert(raw: unknown): WatchAlert | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.file_id !== 'string') {
    return null;
  }
  return {
    id: raw.id,
    user_id: typeof raw.user_id === 'string' ? raw.user_id : '',
    file_id: raw.file_id,
    rule_id: strOrNull(raw.rule_id),
    change_id: typeof raw.change_id === 'string' ? raw.change_id : '',
    rule_type: parseAlertRuleType(raw.rule_type),
    title: typeof raw.title === 'string' ? raw.title : 'File updated',
    snippet: typeof raw.snippet === 'string' ? raw.snippet : '',
    location: strOrNull(raw.location),
    is_read: raw.is_read === true,
    push_status: parsePushStatus(raw.push_status),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : ''
  };
}

export function parseNotificationPreferences(raw: unknown): NotificationPreferences | null {
  if (!isRecord(raw) || typeof raw.user_id !== 'string') {
    return null;
  }
  return {
    user_id: raw.user_id,
    push_enabled: raw.push_enabled === true,
    notify_all_changes: raw.notify_all_changes !== false,
    notify_watch_matches: raw.notify_watch_matches !== false,
    include_diff_preview: raw.include_diff_preview !== false,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : ''
  };
}

export function parseDiffPayload(raw: unknown): DiffPayload | null {
  if (!isRecord(raw)) {
    return null;
  }
  if (raw.kind === 'text' && Array.isArray(raw.entries)) {
    const entries: TextDiffEntry[] = raw.entries
      .filter(isRecord)
      .map((item) => {
        const kind =
          item.kind === 'added' || item.kind === 'removed' || item.kind === 'edited'
            ? item.kind
            : 'edited';
        return {
          kind,
          blockType: typeof item.blockType === 'string' ? item.blockType : 'paragraph',
          index: num(item.index, 0),
          page: typeof item.page === 'number' ? item.page : undefined,
          before: typeof item.before === 'string' ? item.before : undefined,
          after: typeof item.after === 'string' ? item.after : undefined
        };
      });
    const visualChanges = Array.isArray(raw.visualChanges)
      ? raw.visualChanges.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : undefined;
    return {
      kind: 'text',
      entries,
      truncated: raw.truncated === true,
      totalEntries: num(raw.totalEntries, entries.length),
      note: typeof raw.note === 'string' ? raw.note : undefined,
      visualChanges: visualChanges && visualChanges.length > 0 ? visualChanges : undefined
    };
  }
  if (raw.kind === 'spreadsheet' && Array.isArray(raw.entries)) {
    const entries: SheetDiffEntry[] = raw.entries
      .filter(isRecord)
      .map((item) => {
        const kind =
          item.kind === 'added' ||
          item.kind === 'removed' ||
          item.kind === 'edited' ||
          item.kind === 'formula_changed'
            ? item.kind
            : 'edited';
        return {
          kind,
          sheetTitle: typeof item.sheetTitle === 'string' ? item.sheetTitle : 'Sheet1',
          cellRef: typeof item.cellRef === 'string' ? item.cellRef : '',
          row: num(item.row, 1),
          col: num(item.col, 0),
          oldValue: typeof item.oldValue === 'string' ? item.oldValue : undefined,
          newValue: typeof item.newValue === 'string' ? item.newValue : undefined,
          oldFormula: typeof item.oldFormula === 'string' ? item.oldFormula : undefined,
          newFormula: typeof item.newFormula === 'string' ? item.newFormula : undefined
        };
      });
    const addedSheets = Array.isArray(raw.addedSheets)
      ? raw.addedSheets.filter((s): s is string => typeof s === 'string')
      : [];
    const removedSheets = Array.isArray(raw.removedSheets)
      ? raw.removedSheets.filter((s): s is string => typeof s === 'string')
      : [];
    const visualChanges = Array.isArray(raw.visualChanges)
      ? raw.visualChanges.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : undefined;
    return {
      kind: 'spreadsheet',
      addedSheets,
      removedSheets,
      entries,
      truncated: raw.truncated === true,
      totalEntries: num(raw.totalEntries, entries.length),
      note: typeof raw.note === 'string' ? raw.note : undefined,
      visualChanges: visualChanges && visualChanges.length > 0 ? visualChanges : undefined
    };
  }
  return null;
}

export function parseSyncFileResult(raw: unknown): SyncFileResult | null {
  if (!isRecord(raw) || typeof raw.fileId !== 'string') {
    return null;
  }
  const status =
    raw.status === 'updated' ||
    raw.status === 'unchanged' ||
    raw.status === 'skipped' ||
    raw.status === 'access_lost' ||
    raw.status === 'error'
      ? raw.status
      : 'error';
  return {
    fileId: raw.fileId,
    title: typeof raw.title === 'string' ? raw.title : 'File',
    status,
    versionNumber: typeof raw.versionNumber === 'number' ? raw.versionNumber : undefined,
    summaryHint: typeof raw.summaryHint === 'string' ? raw.summaryHint : undefined,
    watchMatches: typeof raw.watchMatches === 'number' ? raw.watchMatches : undefined,
    alertsCreated: typeof raw.alertsCreated === 'number' ? raw.alertsCreated : undefined,
    message: typeof raw.message === 'string' ? raw.message : undefined
  };
}
