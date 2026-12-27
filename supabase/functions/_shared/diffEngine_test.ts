import { assert, assertEquals } from 'jsr:@std/assert@1';
import { diffSnapshots, gunzipBytes } from './diffEngine.ts';
import {
  buildTextSnapshot,
  encodeAndHashSnapshot,
  type SpreadsheetSnapshot,
  type TextSnapshot
} from './snapshot.ts';

function makeText(blocks: Array<{ type?: 'heading' | 'paragraph' | 'list_item' | 'table_row' | 'page'; text: string; page?: number }>): TextSnapshot {
  return buildTextSnapshot(
    'Test Doc',
    blocks.map((b, i) => ({
      id: `b-${i}`,
      type: b.type ?? 'paragraph',
      text: b.text,
      ...(b.page !== undefined ? { page: b.page } : {})
    }))
  );
}

function makeSheet(
  sheets: Array<{
    sheetId: string;
    title: string;
    rows: Array<{ r: number; cells: Array<{ c: number; v: string; f?: string }> }>;
  }>
): SpreadsheetSnapshot {
  return {
    kind: 'spreadsheet',
    schemaVersion: 1,
    title: 'Test Sheet',
    sheets: sheets.map((s, idx) => ({
      sheetId: s.sheetId,
      title: s.title,
      index: idx,
      rowCount: s.rows.length,
      colCount: 10,
      rows: s.rows
    }))
  };
}

Deno.test('diffSnapshots: identical and empty text snapshots produce no diff', () => {
  const same = makeText([{ text: 'Alpha' }, { text: 'Beta' }]);
  const sameDiff = diffSnapshots(same, same);
  assertEquals(sameDiff.inlinePayload.totalEntries, 0);
  assertEquals(sameDiff.inlinePayload.entries.length, 0);
  assertEquals(sameDiff.stats.totalChanges, 0);

  const empty = makeText([]);
  const emptyDiff = diffSnapshots(empty, empty);
  assertEquals(emptyDiff.inlinePayload.totalEntries, 0);
  assertEquals(emptyDiff.inlinePayload.entries.length, 0);
});

Deno.test('diffSnapshots: text added, removed, edited, and mixed', () => {
  const base = makeText([{ text: 'Line 1' }, { text: 'Line 2' }]);

  const added = diffSnapshots(base, makeText([{ text: 'Line 1' }, { text: 'Line 2' }, { text: 'Line 3' }]));
  assertEquals(added.changeType, 'added');
  assertEquals(added.inlinePayload.kind, 'text');
  assertEquals(added.stats.addedCount, 1);
  assertEquals(added.inlinePayload.entries[0].kind, 'added');

  const removed = diffSnapshots(base, makeText([{ text: 'Line 1' }]));
  assertEquals(removed.changeType, 'removed');
  assertEquals(removed.stats.removedCount, 1);
  assertEquals(removed.inlinePayload.entries[0].kind, 'removed');

  const edited = diffSnapshots(base, makeText([{ text: 'Line 1' }, { text: 'Line Two' }]));
  assertEquals(edited.changeType, 'edited');
  assertEquals(edited.stats.editedCount, 1);
  assertEquals(edited.inlinePayload.entries[0].kind, 'edited');

  const mixed = diffSnapshots(
    makeText([{ text: 'A' }, { text: 'B' }, { text: 'C' }, { text: 'D' }]),
    makeText([{ text: 'A' }, { text: 'B modified' }, { text: 'D' }, { text: 'E' }, { text: 'F' }])
  );
  assertEquals(mixed.changeType, 'mixed');
  assert((mixed.stats.totalChanges as number) >= 2);
});

Deno.test('diffSnapshots: text overflow keeps inline capped at 200 and full preserved', () => {
  const oldSnap = makeText([]);
  const newBlocks = Array.from({ length: 205 }, (_, i) => ({ text: `Block ${i}` }));
  const diff = diffSnapshots(oldSnap, makeText(newBlocks));
  assertEquals(diff.hasOverflow, true);
  assertEquals(diff.inlinePayload.truncated, true);
  assertEquals(diff.inlinePayload.entries.length, 200);
  assertEquals(diff.fullPayload.entries.length, 205);
  assertEquals(diff.inlinePayload.totalEntries, 205);
});

Deno.test('diffSnapshots: identical and empty spreadsheet snapshots produce no diff', () => {
  const empty = makeSheet([{ sheetId: '1', title: 'Sheet1', rows: [] }]);
  assertEquals(diffSnapshots(empty, empty).inlinePayload.totalEntries, 0);

  const populated = makeSheet([
    { sheetId: '1', title: 'Sheet1', rows: [{ r: 0, cells: [{ c: 0, v: '10' }] }] }
  ]);
  assertEquals(diffSnapshots(populated, populated).inlinePayload.totalEntries, 0);
});

Deno.test('diffSnapshots: spreadsheet cell and formula changes across multiple tabs', () => {
  const oldSnap = makeSheet([
    {
      sheetId: '1',
      title: 'Summary',
      rows: [
        {
          r: 0,
          cells: [
            { c: 0, v: '100' },
            { c: 1, v: '200', f: '=SUM(A1:A2)' },
            { c: 2, v: 'OldVal' }
          ]
        }
      ]
    },
    {
      sheetId: '2',
      title: 'Archive',
      rows: [{ r: 0, cells: [{ c: 0, v: 'keep' }] }]
    }
  ]);

  const newSnap = makeSheet([
    {
      sheetId: '1',
      title: 'Summary',
      rows: [
        {
          r: 0,
          cells: [
            { c: 0, v: '150' },
            { c: 1, v: '250', f: '=SUM(A1:A3)' },
            { c: 3, v: 'AddedVal' }
          ]
        }
      ]
    },
    {
      sheetId: '3',
      title: 'Q4',
      rows: [{ r: 0, cells: [{ c: 0, v: 'NewTabCell' }] }]
    }
  ]);

  const diff = diffSnapshots(oldSnap, newSnap);
  assertEquals(diff.inlinePayload.kind, 'spreadsheet');
  if (diff.inlinePayload.kind !== 'spreadsheet') {
    throw new Error('Expected spreadsheet diff payload');
  }
  assertEquals(diff.inlinePayload.addedSheets, ['Q4']);
  assertEquals(diff.inlinePayload.removedSheets, ['Archive']);
  assertEquals(diff.stats.formulaChangedCount, 1);
  assertEquals(diff.stats.addedCount, 2); // D1 on Summary + A1 on Q4
  assertEquals(diff.stats.removedCount, 1); // C1 on Summary

  const byRef = new Map(diff.inlinePayload.entries.map((e) => [`${e.sheetTitle}!${e.cellRef}`, e]));
  assertEquals(byRef.get('Summary!A1')?.kind, 'edited');
  assertEquals(byRef.get('Summary!A1')?.oldValue, '100');
  assertEquals(byRef.get('Summary!A1')?.newValue, '150');
  assertEquals(byRef.get('Summary!B1')?.kind, 'formula_changed');
  assertEquals(byRef.get('Summary!B1')?.oldFormula, '=SUM(A1:A2)');
  assertEquals(byRef.get('Summary!B1')?.newFormula, '=SUM(A1:A3)');
  assertEquals(byRef.get('Summary!C1')?.kind, 'removed');
  assertEquals(byRef.get('Summary!D1')?.kind, 'added');
  assertEquals(byRef.get('Q4!A1')?.newValue, 'NewTabCell');
});

Deno.test('diffSnapshots: format change produces structure diff', () => {
  const diff = diffSnapshots(makeText([{ text: 'Hello' }]), makeSheet([]));
  assertEquals(diff.changeType, 'structure');
});

Deno.test('gunzipBytes round-trips encodeAndHashSnapshot payload', async () => {
  const snap = makeText([{ text: 'Round trip check' }]);
  const packed = await encodeAndHashSnapshot(snap);
  const inflated = await gunzipBytes(packed.compressed);
  const parsed = JSON.parse(new TextDecoder().decode(inflated)) as TextSnapshot;
  assertEquals(parsed, snap);
});
