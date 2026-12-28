import { describe, expect, it } from 'vitest';
import { filterDiffPayload } from '../ignoreRules';
import type { DiffPayload } from '../../types/watch';

describe('filterDiffPayload', () => {
  it('filters whitespace-only edits and literal/regex ignore patterns on text diffs', () => {
    const payload: DiffPayload = {
      kind: 'text',
      truncated: false,
      totalEntries: 3,
      entries: [
        { kind: 'edited', blockType: 'paragraph', index: 1, before: 'Hello   world', after: 'Hello world' },
        { kind: 'added', blockType: 'paragraph', index: 2, after: 'Draft watermark v1' },
        { kind: 'edited', blockType: 'paragraph', index: 3, before: 'Total: $10', after: 'Total: $25' }
      ]
    };

    const res = filterDiffPayload(payload, {
      ignoreWhitespace: true,
      patterns: ['watermark', '/draft\\s+v\\d+/i']
    });

    expect(res.ignoredCount).toBe(2);
    expect(res.payload.kind).toBe('text');
    if (res.payload.kind === 'text') {
      expect(res.payload.entries).toHaveLength(1);
      expect(res.payload.entries[0].after).toBe('Total: $25');
    }
  });

  it('filters matching spreadsheet cell diffs', () => {
    const payload: DiffPayload = {
      kind: 'spreadsheet',
      addedSheets: [],
      removedSheets: [],
      truncated: false,
      totalEntries: 2,
      entries: [
        { kind: 'edited', sheetTitle: 'Sheet1', cellRef: 'A1', row: 0, col: 0, oldValue: 'TEMP_STAMP', newValue: 'TEMP_STAMP_2' },
        { kind: 'edited', sheetTitle: 'Sheet1', cellRef: 'B2', row: 1, col: 1, oldValue: '100', newValue: '200' }
      ]
    };

    const res = filterDiffPayload(payload, {
      ignoreWhitespace: false,
      patterns: ['TEMP_STAMP']
    });

    expect(res.ignoredCount).toBe(1);
    expect(res.payload.totalEntries).toBe(1);
  });
});
