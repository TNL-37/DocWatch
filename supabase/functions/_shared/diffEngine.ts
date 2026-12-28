import { diffVisualMeta } from './visualMeta.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { gzipBytes, type FileSnapshot, type SheetCell, type SpreadsheetSnapshot, type TextBlock, type TextSnapshot } from './snapshot.ts';

export type ChangeType = 'added' | 'removed' | 'edited' | 'mixed' | 'structure';

export interface TextDiffEntry {
  kind: 'added' | 'removed' | 'edited';
  blockType: TextBlock['type'];
  index: number;
  page?: number;
  before?: string;
  after?: string;
}

export interface SheetDiffEntry {
  kind: 'added' | 'removed' | 'edited' | 'formula_changed';
  sheetTitle: string;
  cellRef: string;
  row: number; // 1-indexed
  col: number; // 0-indexed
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

export interface DiffResult {
  changeType: ChangeType;
  inlinePayload: DiffPayload;
  fullPayload: DiffPayload;
  stats: Record<string, unknown>;
  hasOverflow: boolean;
  summaryHint: string;
}

const INLINE_ENTRY_LIMIT = 200;
const FULL_ENTRY_LIMIT = 5000;
const MAX_LCS_CELLS = 160000;

function columnIndexToLetter(colIndex: number): string {
  let n = colIndex + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

function clipText(value: string, maxLen = 400): string {
  if (value.length <= maxLen) {
    return value;
  }
  return `${value.slice(0, maxLen)}…`;
}

export async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

export async function downloadSnapshot(
  adminClient: SupabaseClient,
  storagePath: string
): Promise<FileSnapshot> {
  const { data, error } = await adminClient.storage.from('tracked-files').download(storagePath);
  if (error || !data) {
    throw new Error(error?.message ?? 'Could not download previous snapshot.');
  }
  const compressed = new Uint8Array(await data.arrayBuffer());
  const raw = await gunzipBytes(compressed);
  const text = new TextDecoder().decode(raw);
  return JSON.parse(text) as FileSnapshot;
}

function blockSignature(block: TextBlock): string {
  return `${block.type}|${block.text}`;
}

interface RawOp {
  op: 'equal' | 'remove' | 'add';
  oldBlock?: TextBlock;
  newBlock?: TextBlock;
  newIndex: number;
  oldIndex: number;
}

function diffTextBlocks(oldBlocks: TextBlock[], newBlocks: TextBlock[]): TextDiffEntry[] {
  let prefix = 0;
  while (
    prefix < oldBlocks.length &&
    prefix < newBlocks.length &&
    blockSignature(oldBlocks[prefix]) === blockSignature(newBlocks[prefix])
  ) {
    prefix += 1;
  }

  let oldEnd = oldBlocks.length;
  let newEnd = newBlocks.length;
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    blockSignature(oldBlocks[oldEnd - 1]) === blockSignature(newBlocks[newEnd - 1])
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const aSlice = oldBlocks.slice(prefix, oldEnd);
  const bSlice = newBlocks.slice(prefix, newEnd);
  const ops: RawOp[] = [];

  if (aSlice.length * bSlice.length <= MAX_LCS_CELLS) {
    const m = aSlice.length;
    const n = bSlice.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const width = n + 1;

    for (let i = m - 1; i >= 0; i -= 1) {
      const aSig = blockSignature(aSlice[i]);
      const rowOffset = i * width;
      const nextRowOffset = (i + 1) * width;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (aSig === blockSignature(bSlice[j])) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (blockSignature(aSlice[i]) === blockSignature(bSlice[j])) {
        ops.push({
          op: 'equal',
          oldBlock: aSlice[i],
          newBlock: bSlice[j],
          oldIndex: prefix + i,
          newIndex: prefix + j
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
        ops.push({ op: 'remove', oldBlock: aSlice[i], oldIndex: prefix + i, newIndex: prefix + j });
        i += 1;
      } else {
        ops.push({ op: 'add', newBlock: bSlice[j], oldIndex: prefix + i, newIndex: prefix + j });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ op: 'remove', oldBlock: aSlice[i], oldIndex: prefix + i, newIndex: prefix + j });
      i += 1;
    }
    while (j < n) {
      ops.push({ op: 'add', newBlock: bSlice[j], oldIndex: prefix + i, newIndex: prefix + j });
      j += 1;
    }
  } else {
    // Fast multiset fallback for very large documents
    const bCount = new Map<string, number>();
    for (let j = 0; j < bSlice.length; j += 1) {
      const sig = blockSignature(bSlice[j]);
      bCount.set(sig, (bCount.get(sig) ?? 0) + 1);
    }
    const aMatched = new Array<boolean>(aSlice.length).fill(false);
    const aUsed = new Map<string, number>();
    for (let i = 0; i < aSlice.length; i += 1) {
      const sig = blockSignature(aSlice[i]);
      const avail = bCount.get(sig) ?? 0;
      if (avail > 0) {
        aMatched[i] = true;
        bCount.set(sig, avail - 1);
        aUsed.set(sig, (aUsed.get(sig) ?? 0) + 1);
      } else {
        ops.push({ op: 'remove', oldBlock: aSlice[i], oldIndex: prefix + i, newIndex: prefix });
      }
    }
    for (let j = 0; j < bSlice.length; j += 1) {
      const sig = blockSignature(bSlice[j]);
      const keep = aUsed.get(sig) ?? 0;
      if (keep > 0) {
        aUsed.set(sig, keep - 1);
      } else {
        ops.push({ op: 'add', newBlock: bSlice[j], oldIndex: prefix, newIndex: prefix + j });
      }
    }
  }

  // Pair contiguous remove/add sequences into clean "edited" entries
  const entries: TextDiffEntry[] = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx].op === 'equal') {
      idx += 1;
      continue;
    }
    const removed: RawOp[] = [];
    const added: RawOp[] = [];
    while (idx < ops.length && ops[idx].op !== 'equal') {
      if (ops[idx].op === 'remove') {
        removed.push(ops[idx]);
      } else {
        added.push(ops[idx]);
      }
      idx += 1;
    }

    const pairCount = Math.min(removed.length, added.length);
    for (let p = 0; p < pairCount; p += 1) {
      const oldB = removed[p].oldBlock!;
      const newB = added[p].newBlock!;
      entries.push({
        kind: 'edited',
        blockType: newB.type,
        index: added[p].newIndex + 1,
        page: newB.page ?? oldB.page,
        before: clipText(oldB.text, 600),
        after: clipText(newB.text, 600)
      });
    }
    for (let p = pairCount; p < removed.length; p += 1) {
      const oldB = removed[p].oldBlock!;
      entries.push({
        kind: 'removed',
        blockType: oldB.type,
        index: removed[p].oldIndex + 1,
        page: oldB.page,
        before: clipText(oldB.text, 600)
      });
    }
    for (let p = pairCount; p < added.length; p += 1) {
      const newB = added[p].newBlock!;
      entries.push({
        kind: 'added',
        blockType: newB.type,
        index: added[p].newIndex + 1,
        page: newB.page,
        after: clipText(newB.text, 600)
      });
    }
  }

  return entries;
}

function resolveChangeType(added: number, removed: number, edited: number, structural: number): ChangeType {
  const activeKinds = [added > 0, removed > 0, edited > 0].filter(Boolean).length;
  if (activeKinds === 0 && structural > 0) {
    return 'structure';
  }
  if (activeKinds > 1) {
    return 'mixed';
  }
  if (added > 0) {
    return 'added';
  }
  if (removed > 0) {
    return 'removed';
  }
  if (edited > 0) {
    return 'edited';
  }
  return 'structure';
}

function diffTextSnapshots(oldSnap: TextSnapshot, newSnap: TextSnapshot): DiffResult {
  const allEntries = diffTextBlocks(oldSnap.blocks, newSnap.blocks);
  let addedCount = 0;
  let removedCount = 0;
  let editedCount = 0;

  for (const e of allEntries) {
    if (e.kind === 'added') addedCount += 1;
    else if (e.kind === 'removed') removedCount += 1;
    else editedCount += 1;
  }

  const totalEntries = allEntries.length;
  const fullEntries = allEntries.slice(0, FULL_ENTRY_LIMIT);
  const inlineEntries = allEntries.slice(0, INLINE_ENTRY_LIMIT);
  const hasOverflow = totalEntries > INLINE_ENTRY_LIMIT;

  const summaryParts: string[] = [];
  if (editedCount > 0) summaryParts.push(`${editedCount} edited`);
  if (addedCount > 0) summaryParts.push(`${addedCount} added`);
  if (removedCount > 0) summaryParts.push(`${removedCount} removed`);
  const summaryHint = summaryParts.length > 0 ? summaryParts.join(', ') : 'Metadata or formatting update';

  return {
    changeType: resolveChangeType(addedCount, removedCount, editedCount, 0),
    inlinePayload: {
      kind: 'text',
      entries: inlineEntries,
      truncated: totalEntries > INLINE_ENTRY_LIMIT,
      totalEntries,
      note: totalEntries === 0 ? 'Content hash changed with no visible block differences.' : undefined
    },
    fullPayload: {
      kind: 'text',
      entries: fullEntries,
      truncated: totalEntries > FULL_ENTRY_LIMIT,
      totalEntries
    },
    stats: {
      kind: 'text',
      addedCount,
      removedCount,
      editedCount,
      totalChanges: totalEntries,
      charDelta: newSnap.charCount - oldSnap.charCount,
      truncated: totalEntries > INLINE_ENTRY_LIMIT
    },
    hasOverflow,
    summaryHint
  };
}

function indexSheetCells(rows: SpreadsheetSnapshot['sheets'][number]['rows']): Map<string, { r: number; c: number; cell: SheetCell }> {
  const map = new Map<string, { r: number; c: number; cell: SheetCell }>();
  for (const row of rows) {
    for (const cell of row.cells) {
      map.set(`${row.r}:${cell.c}`, { r: row.r, c: cell.c, cell });
    }
  }
  return map;
}

function diffSpreadsheetSnapshots(
  oldSnap: SpreadsheetSnapshot,
  newSnap: SpreadsheetSnapshot
): DiffResult {
  const oldByTitle = new Map<string, SpreadsheetSnapshot['sheets'][number]>();
  const oldById = new Map<string, SpreadsheetSnapshot['sheets'][number]>();
  for (const s of oldSnap.sheets) {
    oldByTitle.set(s.title.toLowerCase(), s);
    oldById.set(s.sheetId, s);
  }

  const matchedOldIds = new Set<string>();
  const addedSheets: string[] = [];
  const removedSheets: string[] = [];
  const allEntries: SheetDiffEntry[] = [];

  for (const newSheet of newSnap.sheets) {
    let oldSheet = oldByTitle.get(newSheet.title.toLowerCase()) ?? null;
    if (!oldSheet) {
      const byId = oldById.get(newSheet.sheetId) ?? null;
      if (byId && !matchedOldIds.has(byId.sheetId)) {
        oldSheet = byId;
      }
    }

    if (!oldSheet) {
      addedSheets.push(newSheet.title);
      const newCells = indexSheetCells(newSheet.rows);
      for (const item of newCells.values()) {
        if (allEntries.length >= FULL_ENTRY_LIMIT) break;
        allEntries.push({
          kind: 'added',
          sheetTitle: newSheet.title,
          cellRef: `${columnIndexToLetter(item.c)}${item.r + 1}`,
          row: item.r + 1,
          col: item.c,
          newValue: clipText(item.cell.v, 250),
          newFormula: item.cell.f ? clipText(item.cell.f, 300) : undefined
        });
      }
      continue;
    }

    matchedOldIds.add(oldSheet.sheetId);
    const oldCells = indexSheetCells(oldSheet.rows);
    const newCells = indexSheetCells(newSheet.rows);

    const changedKeys: Array<{ r: number; c: number; key: string }> = [];
    const seen = new Set<string>();

    for (const [key, item] of newCells.entries()) {
      seen.add(key);
      const prev = oldCells.get(key);
      if (!prev) {
        changedKeys.push({ r: item.r, c: item.c, key });
      } else if (prev.cell.v !== item.cell.v || (prev.cell.f ?? '') !== (item.cell.f ?? '')) {
        changedKeys.push({ r: item.r, c: item.c, key });
      }
    }
    for (const [key, item] of oldCells.entries()) {
      if (!seen.has(key)) {
        changedKeys.push({ r: item.r, c: item.c, key });
      }
    }

    changedKeys.sort((a, b) => (a.r !== b.r ? a.r - b.r : a.c - b.c));

    for (const entry of changedKeys) {
      const prev = oldCells.get(entry.key)?.cell;
      const next = newCells.get(entry.key)?.cell;
      const ref = `${columnIndexToLetter(entry.c)}${entry.r + 1}`;
      if (!prev && next) {
        allEntries.push({
          kind: 'added',
          sheetTitle: newSheet.title,
          cellRef: ref,
          row: entry.r + 1,
          col: entry.c,
          newValue: clipText(next.v, 250),
          newFormula: next.f ? clipText(next.f, 300) : undefined
        });
      } else if (prev && !next) {
        allEntries.push({
          kind: 'removed',
          sheetTitle: newSheet.title,
          cellRef: ref,
          row: entry.r + 1,
          col: entry.c,
          oldValue: clipText(prev.v, 250),
          oldFormula: prev.f ? clipText(prev.f, 300) : undefined
        });
      } else if (prev && next) {
        const formulaChanged = (prev.f ?? '') !== (next.f ?? '');
        allEntries.push({
          kind: formulaChanged ? 'formula_changed' : 'edited',
          sheetTitle: newSheet.title,
          cellRef: ref,
          row: entry.r + 1,
          col: entry.c,
          oldValue: clipText(prev.v, 250),
          newValue: clipText(next.v, 250),
          oldFormula: prev.f ? clipText(prev.f, 300) : undefined,
          newFormula: next.f ? clipText(next.f, 300) : undefined
        });
      }
    }
  }

  for (const oldSheet of oldSnap.sheets) {
    if (!matchedOldIds.has(oldSheet.sheetId)) {
      removedSheets.push(oldSheet.title);
    }
  }

  let addedCount = 0;
  let removedCount = 0;
  let editedCount = 0;
  let formulaChangedCount = 0;
  for (const e of allEntries) {
    if (e.kind === 'added') addedCount += 1;
    else if (e.kind === 'removed') removedCount += 1;
    else if (e.kind === 'formula_changed') {
      formulaChangedCount += 1;
      editedCount += 1;
    } else {
      editedCount += 1;
    }
  }

  const totalEntries = allEntries.length;
  const fullEntries = allEntries.slice(0, FULL_ENTRY_LIMIT);
  const inlineEntries = allEntries.slice(0, INLINE_ENTRY_LIMIT);
  const hasOverflow = totalEntries > INLINE_ENTRY_LIMIT;

  const summaryParts: string[] = [];
  if (addedSheets.length > 0) summaryParts.push(`+${addedSheets.length} tab${addedSheets.length === 1 ? '' : 's'}`);
  if (removedSheets.length > 0) summaryParts.push(`-${removedSheets.length} tab${removedSheets.length === 1 ? '' : 's'}`);
  if (formulaChangedCount > 0) summaryParts.push(`${formulaChangedCount} formula`);
  if (editedCount - formulaChangedCount > 0) summaryParts.push(`${editedCount - formulaChangedCount} edited`);
  if (addedCount > 0) summaryParts.push(`${addedCount} added`);
  if (removedCount > 0) summaryParts.push(`${removedCount} removed`);
  const summaryHint = summaryParts.length > 0 ? `${summaryParts.join(', ')} cell change${totalEntries === 1 ? '' : 's'}` : 'Spreadsheet structure updated';

  return {
    changeType: resolveChangeType(addedCount, removedCount, editedCount, addedSheets.length + removedSheets.length),
    inlinePayload: {
      kind: 'spreadsheet',
      addedSheets,
      removedSheets,
      entries: inlineEntries,
      truncated: totalEntries > INLINE_ENTRY_LIMIT,
      totalEntries
    },
    fullPayload: {
      kind: 'spreadsheet',
      addedSheets,
      removedSheets,
      entries: fullEntries,
      truncated: totalEntries > FULL_ENTRY_LIMIT,
      totalEntries
    },
    stats: {
      kind: 'spreadsheet',
      addedCount,
      removedCount,
      editedCount,
      formulaChangedCount,
      sheetAddedCount: addedSheets.length,
      sheetRemovedCount: removedSheets.length,
      totalChanges: totalEntries,
      truncated: totalEntries > INLINE_ENTRY_LIMIT
    },
    hasOverflow,
    summaryHint
  };
}

function attachVisualDiff(res: DiffResult, oldSnap: FileSnapshot, newSnap: FileSnapshot): DiffResult {
  const vd = diffVisualMeta(oldSnap.visual, newSnap.visual);
  const noContentDiff =
    res.inlinePayload.totalEntries === 0 &&
    (res.inlinePayload.kind !== 'spreadsheet' ||
      (res.inlinePayload.addedSheets.length === 0 && res.inlinePayload.removedSheets.length === 0));
  if (vd.isBaseline && noContentDiff) {
    const baselineNote = 'Visual & media tracking baseline saved for future comparisons.';
    res.inlinePayload.note = baselineNote;
    res.fullPayload.note = baselineNote;
    res.stats.visualBaseline = true;
    res.stats.visualChanged = false;
    res.summaryHint = 'Visual tracking baseline saved';
    return res;
  }
  if (!vd.hasVisualChange) {
    return res;
  }
  res.inlinePayload.visualChanges = vd.changes;
  res.fullPayload.visualChanges = vd.changes;
  res.stats.visualChanged = true;
  res.stats.visualChangeCount = vd.changes.length;
  res.stats.mediaDelta = vd.mediaDelta;
  res.stats.styleChanged = vd.styleChanged;
  if (noContentDiff) {
    const joined = vd.changes.join(' · ');
    res.changeType = 'structure';
    res.inlinePayload.note = joined;
    res.fullPayload.note = joined;
    res.summaryHint = vd.changes.slice(0, 2).join('; ');
  } else {
    res.summaryHint = `${res.summaryHint}; ${vd.changes.length} visual/media update${vd.changes.length === 1 ? '' : 's'}`;
  }
  return res;
}

export function diffSnapshots(oldSnap: FileSnapshot, newSnap: FileSnapshot): DiffResult {
  if (oldSnap.kind === 'spreadsheet' && newSnap.kind === 'spreadsheet') {
    return attachVisualDiff(diffSpreadsheetSnapshots(oldSnap, newSnap), oldSnap, newSnap);
  }
  if (oldSnap.kind === 'text' && newSnap.kind === 'text') {
    return attachVisualDiff(diffTextSnapshots(oldSnap, newSnap), oldSnap, newSnap);
  }
  const fallback: TextDiffPayload = {
    kind: 'text',
    entries: [],
    truncated: false,
    totalEntries: 0,
    note: `File format changed from ${oldSnap.kind} to ${newSnap.kind}.`
  };
  return {
    changeType: 'structure',
    inlinePayload: fallback,
    fullPayload: fallback,
    stats: { kind: newSnap.kind, totalChanges: 1, structureChanged: true },
    hasOverflow: false,
    summaryHint: `File type changed (${oldSnap.kind} → ${newSnap.kind})`
  };
}

export async function uploadDiffArtifact(
  adminClient: SupabaseClient,
  userId: string,
  fileId: string,
  versionNumber: number,
  fullPayload: DiffPayload
): Promise<string | null> {
  const rawBytes = new TextEncoder().encode(JSON.stringify(fullPayload));
  const compressed = await gzipBytes(rawBytes);
  const path = `${userId}/${fileId}/diffs/${Date.now()}_v${versionNumber}.json.gz`;
  const { error } = await adminClient.storage
    .from('tracked-files')
    .upload(path, compressed, { contentType: 'application/gzip', upsert: false });
  if (error) {
    return null;
  }
  return path;
}
