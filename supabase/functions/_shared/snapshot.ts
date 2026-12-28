import { sha256Hex } from './crypto.ts';
import type { SnapshotVisualMeta } from './visualMeta.ts';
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

export async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(input);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

export async function encodeAndHashSnapshot(snapshot: FileSnapshot): Promise<{
  contentHash: string;
  compressed: Uint8Array;
  compressedBytes: number;
  uncompressedBytes: number;
}> {
  const json = JSON.stringify(snapshot);
  const rawBytes = new TextEncoder().encode(json);
  const contentHash = await sha256Hex(json);
  const compressed = await gzipBytes(rawBytes);
  return {
    contentHash,
    compressed,
    compressedBytes: compressed.byteLength,
    uncompressedBytes: rawBytes.byteLength
  };
}

export function buildTextSnapshot(
  title: string,
  blocks: TextBlock[],
  extras?: { note?: string; pageCount?: number; isScannedPdf?: boolean; visual?: SnapshotVisualMeta }
): TextSnapshot {
  const cleaned = blocks
    .map((block, idx) => ({
      ...block,
      id: block.id || `b-${idx}`,
      text: block.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd()
    }))
    .filter((block) => block.text.trim().length > 0);

  let charCount = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    charCount += cleaned[i].text.length;
  }

  const out: TextSnapshot = {
    kind: 'text',
    schemaVersion: 1,
    title,
    blocks: cleaned,
    charCount
  };
  if (extras?.note) {
    out.note = extras.note;
  }
  if (typeof extras?.pageCount === 'number') {
    out.pageCount = extras.pageCount;
  }
  if (extras?.isScannedPdf) {
    out.isScannedPdf = true;
  }
  if (extras?.visual) {
    out.visual = extras.visual;
  }
  return out;
}

export function parseCsvRows(csvText: string): string[][] {
  const normalized = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      if (normalized[i + 1] === '\n') {
        i += 1;
      }
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

export function csvToSpreadsheetSnapshot(
  title: string,
  csvText: string,
  sheetTitle = 'Sheet1'
): SpreadsheetSnapshot {
  const MAX_ROWS = 3000;
  const MAX_COLS = 50;
  const MAX_CELLS = 60000;

  const rawRows = parseCsvRows(csvText);
  const sheetRows: SheetRow[] = [];
  let maxCol = 0;
  let cellTotal = 0;
  let truncated = false;

  const rowLimit = Math.min(rawRows.length, MAX_ROWS);
  if (rawRows.length > MAX_ROWS) {
    truncated = true;
  }

  for (let r = 0; r < rowLimit; r += 1) {
    const sourceRow = rawRows[r];
    if (sourceRow.length > MAX_COLS) {
      truncated = true;
    }
    const colLimit = Math.min(sourceRow.length, MAX_COLS);
    const cells: SheetCell[] = [];
    for (let c = 0; c < colLimit; c += 1) {
      const value = sourceRow[c] ?? '';
      if (value === '') {
        continue;
      }
      if (cellTotal >= MAX_CELLS) {
        truncated = true;
        break;
      }
      cells.push({ c, v: value });
      cellTotal += 1;
      if (c + 1 > maxCol) {
        maxCol = c + 1;
      }
    }
    if (cells.length > 0) {
      sheetRows.push({ r, cells });
    }
    if (cellTotal >= MAX_CELLS) {
      break;
    }
  }

  const out: SpreadsheetSnapshot = {
    kind: 'spreadsheet',
    schemaVersion: 1,
    title,
    sheets: [
      {
        sheetId: 'csv-0',
        title: sheetTitle,
        index: 0,
        rowCount: rawRows.length,
        colCount: maxCol,
        rows: sheetRows
      }
    ]
  };
  if (truncated) {
    out.truncated = true;
    out.truncationNote = 'Large sheet capped at 3,000 rows / 50 columns / 60,000 cells for fast tracking.';
  }
  return out;
}

export function plainTextToSnapshot(title: string, text: string, note?: string): TextSnapshot {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: TextBlock[] = lines
    .map((line, idx) => ({
      id: `p-${idx}`,
      type: 'paragraph' as const,
      text: line
    }))
    .filter((b) => b.text.trim().length > 0);

  return buildTextSnapshot(title, blocks, note ? { note } : undefined);
}
