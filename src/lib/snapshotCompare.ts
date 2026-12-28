import { columnIndexToLetter } from './format';
import { diffVisualMeta } from './visualMeta';
import type { FileSnapshot, SheetCell, SpreadsheetSnapshot, TextSnapshot } from '../types/snapshot';
import type { DiffPayload, SheetDiffEntry, TextDiffEntry } from '../types/watch';

export interface SnapshotCompareResult {
  payload: DiffPayload;
  addedCount: number;
  removedCount: number;
  editedCount: number;
  formulaChangedCount: number;
  visualChangeCount?: number;
}

function compareTextSnapshots(base: TextSnapshot, target: TextSnapshot): SnapshotCompareResult {
  const entries: TextDiffEntry[] = [];
  const maxLen = Math.max(base.blocks.length, target.blocks.length);
  let addedCount = 0;
  let removedCount = 0;
  let editedCount = 0;

  for (let i = 0; i < maxLen; i += 1) {
    const prev = base.blocks[i];
    const next = target.blocks[i];
    if (!prev && next) {
      entries.push({
        kind: 'added',
        blockType: next.type,
        index: i + 1,
        page: next.page,
        after: next.text
      });
      addedCount += 1;
    } else if (prev && !next) {
      entries.push({
        kind: 'removed',
        blockType: prev.type,
        index: i + 1,
        page: prev.page,
        before: prev.text
      });
      removedCount += 1;
    } else if (prev && next && prev.text !== next.text) {
      entries.push({
        kind: 'edited',
        blockType: next.type || prev.type,
        index: i + 1,
        page: next.page ?? prev.page,
        before: prev.text,
        after: next.text
      });
      editedCount += 1;
    }
  }

  const totalEntries = entries.length;
  const capped = entries.slice(0, 250);
  return {
    payload: {
      kind: 'text',
      entries: capped,
      truncated: totalEntries > capped.length,
      totalEntries,
      note: totalEntries === 0 ? 'No text differences between these two versions.' : undefined
    },
    addedCount,
    removedCount,
    editedCount,
    formulaChangedCount: 0
  };
}

function flattenSheetCells(snap: SpreadsheetSnapshot): Map<string, { sheetTitle: string; cellRef: string; row: number; col: number; cell: SheetCell }> {
  const map = new Map<string, { sheetTitle: string; cellRef: string; row: number; col: number; cell: SheetCell }>();
  for (const sheet of snap.sheets) {
    for (const row of sheet.rows) {
      for (const cell of row.cells) {
        const ref = `${columnIndexToLetter(cell.c)}${row.r + 1}`;
        map.set(`${sheet.title}!${ref}`, {
          sheetTitle: sheet.title,
          cellRef: ref,
          row: row.r,
          col: cell.c,
          cell
        });
      }
    }
  }
  return map;
}

function compareSpreadsheetSnapshots(
  base: SpreadsheetSnapshot,
  target: SpreadsheetSnapshot
): SnapshotCompareResult {
  const baseSheetNames = new Set(base.sheets.map((s) => s.title));
  const targetSheetNames = new Set(target.sheets.map((s) => s.title));
  const addedSheets = target.sheets.filter((s) => !baseSheetNames.has(s.title)).map((s) => s.title);
  const removedSheets = base.sheets.filter((s) => !targetSheetNames.has(s.title)).map((s) => s.title);

  const baseCells = flattenSheetCells(base);
  const targetCells = flattenSheetCells(target);
  const allKeys = new Set<string>([...baseCells.keys(), ...targetCells.keys()]);

  const entries: SheetDiffEntry[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let editedCount = 0;
  let formulaChangedCount = 0;

  for (const key of allKeys) {
    const prev = baseCells.get(key);
    const next = targetCells.get(key);
    if (!prev && next) {
      entries.push({
        kind: 'added',
        sheetTitle: next.sheetTitle,
        cellRef: next.cellRef,
        row: next.row,
        col: next.col,
        newValue: next.cell.v,
        newFormula: next.cell.f
      });
      addedCount += 1;
    } else if (prev && !next) {
      entries.push({
        kind: 'removed',
        sheetTitle: prev.sheetTitle,
        cellRef: prev.cellRef,
        row: prev.row,
        col: prev.col,
        oldValue: prev.cell.v,
        oldFormula: prev.cell.f
      });
      removedCount += 1;
    } else if (prev && next) {
      const prevFormula = prev.cell.f ?? '';
      const nextFormula = next.cell.f ?? '';
      if (prevFormula !== nextFormula) {
        entries.push({
          kind: 'formula_changed',
          sheetTitle: next.sheetTitle,
          cellRef: next.cellRef,
          row: next.row,
          col: next.col,
          oldValue: prev.cell.v,
          newValue: next.cell.v,
          oldFormula: prevFormula,
          newFormula: nextFormula
        });
        formulaChangedCount += 1;
      } else if (prev.cell.v !== next.cell.v) {
        entries.push({
          kind: 'edited',
          sheetTitle: next.sheetTitle,
          cellRef: next.cellRef,
          row: next.row,
          col: next.col,
          oldValue: prev.cell.v,
          newValue: next.cell.v
        });
        editedCount += 1;
      }
    }
  }

  const totalEntries = entries.length;
  const capped = entries.slice(0, 250);
  return {
    payload: {
      kind: 'spreadsheet',
      addedSheets,
      removedSheets,
      entries: capped,
      truncated: totalEntries > capped.length,
      totalEntries,
      note:
        totalEntries === 0 && addedSheets.length === 0 && removedSheets.length === 0
          ? 'No spreadsheet differences between these two versions.'
          : undefined
    },
    addedCount,
    removedCount,
    editedCount,
    formulaChangedCount
  };
}

function applyVisualDiff(
  res: SnapshotCompareResult,
  base: FileSnapshot,
  target: FileSnapshot
): SnapshotCompareResult {
  const vd = diffVisualMeta(base.visual, target.visual);
  if (!vd.hasVisualChange) {
    return res;
  }
  const payloadWithVisual = {
    ...res.payload,
    visualChanges: vd.changes,
    note: res.payload.totalEntries === 0 ? vd.changes.join(' · ') : res.payload.note
  } as DiffPayload;
  return {
    ...res,
    payload: payloadWithVisual,
    visualChangeCount: vd.changes.length
  };
}

export function compareSnapshots(base: FileSnapshot, target: FileSnapshot): SnapshotCompareResult {
  if (base.kind === 'text' && target.kind === 'text') {
    return applyVisualDiff(compareTextSnapshots(base, target), base, target);
  }
  if (base.kind === 'spreadsheet' && target.kind === 'spreadsheet') {
    return applyVisualDiff(compareSpreadsheetSnapshots(base, target), base, target);
  }
  return {
    payload: {
      kind: 'text',
      entries: [
        {
          kind: 'edited',
          blockType: 'page',
          index: 1,
          before: `${base.kind} snapshot (${base.title})`,
          after: `${target.kind} snapshot (${target.title})`
        }
      ],
      truncated: false,
      totalEntries: 1,
      note: 'Snapshot format changed between the selected versions.'
    },
    addedCount: 0,
    removedCount: 0,
    editedCount: 1,
    formulaChangedCount: 0
  };
}
