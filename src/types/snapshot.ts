import type { SnapshotVisualMeta } from '../lib/visualMeta';
export type { SnapshotVisualMeta };

export type TextBlockType = 'heading' | 'paragraph' | 'list_item' | 'table_row' | 'page';

export interface TextBlock {
  id: string;
  type: TextBlockType;
  text: string;
  level?: number;
  page?: number;
}

export interface TextSnapshot {
  kind: 'text';
  schemaVersion: 1;
  title: string;
  blocks: TextBlock[];
  charCount: number;
  pageCount?: number;
  isScannedPdf?: boolean;
  note?: string;
  visual?: SnapshotVisualMeta;
}

export interface SheetCell {
  c: number;
  v: string;
  f?: string;
}

export interface SheetRow {
  r: number;
  cells: SheetCell[];
}

export interface SheetTab {
  sheetId: string;
  title: string;
  index: number;
  rowCount: number;
  colCount: number;
  rows: SheetRow[];
}

export interface SpreadsheetSnapshot {
  kind: 'spreadsheet';
  schemaVersion: 1;
  title: string;
  sheets: SheetTab[];
  truncated?: boolean;
  truncationNote?: string;
  visual?: SnapshotVisualMeta;
}

export type FileSnapshot = TextSnapshot | SpreadsheetSnapshot;

export function isFileSnapshot(value: unknown): value is FileSnapshot {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (obj.kind === 'text') {
    return Array.isArray(obj.blocks) && typeof obj.title === 'string';
  }
  if (obj.kind === 'spreadsheet') {
    return Array.isArray(obj.sheets) && typeof obj.title === 'string';
  }
  return false;
}
