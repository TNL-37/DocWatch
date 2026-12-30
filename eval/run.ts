import {
  diffSnapshots,
  gunzipBytes,
  type DiffResult
} from '../supabase/functions/_shared/diffEngine.ts';
import {
  encodeAndHashSnapshot,
  type FileSnapshot,
  type SpreadsheetSnapshot,
  type TextSnapshot
} from '../supabase/functions/_shared/snapshot.ts';
import { EVAL_FIXTURES } from './fixtures.ts';

interface LatencyStats {
  p50: number;
  p95: number;
  max: number;
}

function extractSignals(result: DiffResult | null): string[] {
  if (!result) return [];
  const payload = result.fullPayload;
  const out: string[] = [];

  if (payload.kind === 'text') {
    for (const entry of payload.entries) {
      if (entry.kind === 'added' && entry.after !== undefined) {
        out.push(`+${entry.after.trim()}`);
      } else if (entry.kind === 'removed' && entry.before !== undefined) {
        out.push(`-${entry.before.trim()}`);
      } else if (entry.kind === 'edited') {
        if (entry.before !== undefined) out.push(`-${entry.before.trim()}`);
        if (entry.after !== undefined) out.push(`+${entry.after.trim()}`);
      }
    }
    return out;
  }

  for (const name of payload.addedSheets) {
    out.push(`sheet:+${name}`);
  }
  for (const name of payload.removedSheets) {
    out.push(`sheet:-${name}`);
  }
  for (const entry of payload.entries) {
    const key = `${entry.sheetTitle}!R${entry.row}C${entry.col}`;
    if (entry.kind === 'added') {
      out.push(`add:${key}:${entry.newValue ?? ''}`);
      if (entry.newFormula) out.push(`formula:+${key}:${entry.newFormula}`);
    } else if (entry.kind === 'removed') {
      out.push(`del:${key}:${entry.oldValue ?? ''}`);
    } else {
      if ((entry.oldValue ?? '') !== (entry.newValue ?? '')) {
        out.push(`val:${key}:${entry.oldValue ?? ''}->${entry.newValue ?? ''}`);
      }
      if ((entry.oldFormula ?? '') !== (entry.newFormula ?? '')) {
        out.push(`formula:${key}:${entry.oldFormula ?? ''}->${entry.newFormula ?? ''}`);
      }
    }
  }
  return out;
}

function compareMultisets(expected: string[], actual: string[]): {
  tp: number;
  fp: number;
  fn: number;
  missing: string[];
  unexpected: string[];
} {
  const counts = new Map<string, number>();
  for (const sig of expected) {
    counts.set(sig, (counts.get(sig) ?? 0) + 1);
  }
  let tp = 0;
  let fp = 0;
  const unexpected: string[] = [];

  for (const sig of actual) {
    const remaining = counts.get(sig) ?? 0;
    if (remaining > 0) {
      tp += 1;
      counts.set(sig, remaining - 1);
    } else {
      fp += 1;
      unexpected.push(sig);
    }
  }

  let fn = 0;
  const missing: string[] = [];
  for (const [sig, remaining] of counts.entries()) {
    for (let i = 0; i < remaining; i += 1) {
      fn += 1;
      missing.push(sig);
    }
  }

  return { tp, fp, fn, missing, unexpected };
}

function computeStats(samples: number[]): LatencyStats {
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p: number): number => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
    return sorted[idx];
  };
  return {
    p50: pick(0.5),
    p95: pick(0.95),
    max: sorted[sorted.length - 1]
  };
}

function fmtMs(v: number): string {
  return `${v.toFixed(2)}ms`;
}

function buildTextPair(blockCount: number): { before: TextSnapshot; after: TextSnapshot } {
  const beforeBlocks = Array.from({ length: blockCount }, (_, i) => ({
    id: `b${i + 1}`,
    type: 'paragraph' as const,
    text: `Section ${i + 1}: steady content for latency benchmark row ${i + 1}.`
  }));
  const afterBlocks = beforeBlocks.map((b, i) =>
    i % 10 === 0 ? { ...b, text: `${b.text} Revised value ${i}.` } : b
  );
  return {
    before: {
      kind: 'text',
      schemaVersion: 1,
      title: `Bench-${blockCount}.docx`,
      blocks: beforeBlocks,
      charCount: beforeBlocks.reduce((s, b) => s + b.text.length, 0)
    },
    after: {
      kind: 'text',
      schemaVersion: 1,
      title: `Bench-${blockCount}.docx`,
      blocks: afterBlocks,
      charCount: afterBlocks.reduce((s, b) => s + b.text.length, 0)
    }
  };
}

function buildSheetPair(): { before: SpreadsheetSnapshot; after: SpreadsheetSnapshot } {
  const makeRows = (mod: number) => {
    const rows: SpreadsheetSnapshot['sheets'][number]['rows'] = [];
    for (let rIdx = 0; rIdx < 50; rIdx += 1) {
      const cells: SpreadsheetSnapshot['sheets'][number]['rows'][number]['cells'] = [];
      for (let cIdx = 0; cIdx < 5; cIdx += 1) {
        const changed = mod === 1 && rIdx % 10 === 0 && cIdx === 2;
        cells.push({
          c: cIdx,
          v: String(rIdx * 10 + cIdx + (changed ? 99 : 0)),
          ...(cIdx === 4 ? { f: `=SUM(A${rIdx + 1}:D${rIdx + 1})` } : {})
        });
      }
      rows.push({ r: rIdx, cells });
    }
    return rows;
  };
  return {
    before: {
      kind: 'spreadsheet',
      schemaVersion: 1,
      title: 'Bench-500.xlsx',
      sheets: [
        { sheetId: 's1', title: 'Data1', index: 0, rowCount: 50, colCount: 5, rows: makeRows(0) },
        { sheetId: 's2', title: 'Data2', index: 1, rowCount: 50, colCount: 5, rows: makeRows(0) }
      ]
    },
    after: {
      kind: 'spreadsheet',
      schemaVersion: 1,
      title: 'Bench-500.xlsx',
      sheets: [
        { sheetId: 's1', title: 'Data1', index: 0, rowCount: 50, colCount: 5, rows: makeRows(1) },
        { sheetId: 's2', title: 'Data2', index: 1, rowCount: 50, colCount: 5, rows: makeRows(0) }
      ]
    }
  };
}

async function benchCase(
  name: string,
  before: FileSnapshot,
  after: FileSnapshot,
  iterations: number
): Promise<void> {
  const baseline = await encodeAndHashSnapshot(before);
  const decoder = new TextDecoder();

  async function runWarmups(remaining: number): Promise<void> {
    if (remaining <= 0) return;
    await encodeAndHashSnapshot(after);
    const raw = JSON.parse(decoder.decode(await gunzipBytes(baseline.compressed))) as FileSnapshot;
    diffSnapshots(raw, after);
    await runWarmups(remaining - 1);
  }

  const encodeSamples: number[] = [];
  const decodeSamples: number[] = [];
  const diffSamples: number[] = [];
  const totalSamples: number[] = [];

  async function runSamples(remaining: number): Promise<void> {
    if (remaining <= 0) return;
    const t0 = performance.now();
    await encodeAndHashSnapshot(after);
    const t1 = performance.now();
    const prev = JSON.parse(decoder.decode(await gunzipBytes(baseline.compressed))) as FileSnapshot;
    const t2 = performance.now();
    diffSnapshots(prev, after);
    const t3 = performance.now();

    encodeSamples.push(t1 - t0);
    decodeSamples.push(t2 - t1);
    diffSamples.push(t3 - t2);
    totalSamples.push(t3 - t0);
    await runSamples(remaining - 1);
  }

  await runWarmups(3);
  await runSamples(iterations);

  const enc = computeStats(encodeSamples);
  const dec = computeStats(decodeSamples);
  const dif = computeStats(diffSamples);
  const tot = computeStats(totalSamples);
  const ratio = ((baseline.compressedBytes / Math.max(1, baseline.uncompressedBytes)) * 100).toFixed(1);

  console.log(
    `[LATENCY] ${name} (${iterations} runs, ${baseline.uncompressedBytes}B -> ${baseline.compressedBytes}B gz, ${ratio}%)\n` +
      `          encode p50=${fmtMs(enc.p50)} p95=${fmtMs(enc.p95)} | ` +
      `decode p50=${fmtMs(dec.p50)} p95=${fmtMs(dec.p95)} | ` +
      `diff p50=${fmtMs(dif.p50)} p95=${fmtMs(dif.p95)} | ` +
      `total p50=${fmtMs(tot.p50)} p95=${fmtMs(tot.p95)} max=${fmtMs(tot.max)}`
  );
}

console.log('=== DocWatch Evaluation Suite ===');
console.log('1) Diff Accuracy (offline fixtures)');

let totalTp = 0;
let totalFp = 0;
let totalFn = 0;
let failedFixtures = 0;

for (const fixture of EVAL_FIXTURES) {
  const result = diffSnapshots(fixture.before, fixture.after);
  const actual = extractSignals(result);
  const cmp = compareMultisets(fixture.expectedSignals, actual);
  totalTp += cmp.tp;
  totalFp += cmp.fp;
  totalFn += cmp.fn;

  let overflowOk = true;
  let overflowNote = '';
  if (fixture.expectOverflow) {
    const inlineLen = result?.inlinePayload.entries.length ?? 0;
    const totalEntries = result?.fullPayload.totalEntries ?? 0;
    overflowOk =
      Boolean(result?.hasOverflow) &&
      inlineLen <= fixture.expectOverflow.inlineMax &&
      totalEntries >= fixture.expectOverflow.minTotalEntries;
    overflowNote = ` [overflow=${result?.hasOverflow ?? false}, inline=${inlineLen}, total=${totalEntries}]`;
  }

  const ok = cmp.fp === 0 && cmp.fn === 0 && overflowOk;
  if (!ok) failedFixtures += 1;

  const status = ok ? 'PASS' : 'FAIL';
  console.log(
    `[${status}] ${fixture.id}: tp=${cmp.tp} fp=${cmp.fp} fn=${cmp.fn}${overflowNote}`
  );
  if (!ok) {
    if (cmp.missing.length > 0) console.log(`       missing: ${cmp.missing.slice(0, 8).join(', ')}`);
    if (cmp.unexpected.length > 0) console.log(`       unexpected: ${cmp.unexpected.slice(0, 8).join(', ')}`);
  }
}

const precision = totalTp + totalFp === 0 ? 1 : totalTp / (totalTp + totalFp);
const recall = totalTp + totalFn === 0 ? 1 : totalTp / (totalTp + totalFn);
const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

console.log(
  `Accuracy summary: ${EVAL_FIXTURES.length - failedFixtures}/${EVAL_FIXTURES.length} fixtures passed | ` +
    `tp=${totalTp} fp=${totalFp} fn=${totalFn} | ` +
    `precision=${(precision * 100).toFixed(2)}% recall=${(recall * 100).toFixed(2)}% f1=${(f1 * 100).toFixed(2)}%`
);

console.log('');
console.log('2) Local In-Process Sync Pipeline Latency (excludes Google Drive & Supabase network RTT)');
const smallText = buildTextPair(20);
const largeText = buildTextPair(250);
const sheet500 = buildSheetPair();

await benchCase('text-20-blocks', smallText.before, smallText.after, 30);
await benchCase('text-250-blocks', largeText.before, largeText.after, 30);
await benchCase('sheet-500-cells', sheet500.before, sheet500.after, 30);

if (failedFixtures > 0) {
  Deno.exit(1);
}
