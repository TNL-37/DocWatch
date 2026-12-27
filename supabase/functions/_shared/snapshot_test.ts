import { assertEquals, assertNotEquals } from 'jsr:@std/assert@1';
import { gunzipBytes } from './diffEngine.ts';
import {
  csvToSpreadsheetSnapshot,
  encodeAndHashSnapshot,
  parseCsvRows,
  plainTextToSnapshot
} from './snapshot.ts';

Deno.test('encodeAndHashSnapshot round-trips and deduplicates identical content via SHA-256', async () => {
  const s1 = plainTextToSnapshot('Doc', 'Line 1\r\nLine 2\n', 'note');
  const s2 = plainTextToSnapshot('Doc', 'Line 1\nLine 2', 'note');
  const s3 = plainTextToSnapshot('Doc', 'Line 1\nLine 3', 'note');

  const p1 = await encodeAndHashSnapshot(s1);
  const p2 = await encodeAndHashSnapshot(s2);
  const p3 = await encodeAndHashSnapshot(s3);

  assertEquals(p1.contentHash.length, 64);
  assertEquals(p1.contentHash, p2.contentHash);
  assertNotEquals(p1.contentHash, p3.contentHash);

  const inflated = await gunzipBytes(p1.compressed);
  assertEquals(JSON.parse(new TextDecoder().decode(inflated)), s1);
});

Deno.test('parseCsvRows and csvToSpreadsheetSnapshot handle quoting and sparse cells', async () => {
  const rows = parseCsvRows('\uFEFFH1,H2\r\n"a, b","say ""yo"""\n,42');
  assertEquals(rows, [
    ['H1', 'H2'],
    ['a, b', 'say "yo"'],
    ['', '42']
  ]);

  const sheetSnap = csvToSpreadsheetSnapshot('Table', 'A,B\n,10\n20,', 'Tab1');
  assertEquals(sheetSnap.sheets[0].rows, [
    { r: 0, cells: [{ c: 0, v: 'A' }, { c: 1, v: 'B' }] },
    { r: 1, cells: [{ c: 1, v: '10' }] },
    { r: 2, cells: [{ c: 0, v: '20' }] }
  ]);

  const packed = await encodeAndHashSnapshot(sheetSnap);
  const inflated = await gunzipBytes(packed.compressed);
  assertEquals(JSON.parse(new TextDecoder().decode(inflated)), sheetSnap);
});
