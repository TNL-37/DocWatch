import { describe, expect, it } from 'vitest';
import { compareSnapshots } from '../snapshotCompare';
import { buildPdfVisualMeta, diffVisualMeta } from '../visualMeta';

describe('visualMeta and snapshotCompare', () => {
  it('detects PDF image count and binary hash updates', () => {
    const a = buildPdfVisualMeta(new TextEncoder().encode('<< /Subtype /Image >>'));
    const b = buildPdfVisualMeta(new TextEncoder().encode('<< /Subtype /Image >> << /Subtype /Image >>'));
    const vd = diffVisualMeta(a, b);
    expect(vd.hasVisualChange).toBe(true);
    expect(vd.changes[0]).toContain('Embedded images: 1 → 2');
  });

  it('surfaces visual/media changes in compareSnapshots even when text is identical', () => {
    const res = compareSnapshots(
      {
        kind: 'text',
        schemaVersion: 1,
        title: 'Spec',
        blocks: [{ id: '1', type: 'paragraph', text: 'Unchanged' }],
        charCount: 9,
        visual: { images: 1, styleHash: '1111111111111111' }
      },
      {
        kind: 'text',
        schemaVersion: 1,
        title: 'Spec',
        blocks: [{ id: '1', type: 'paragraph', text: 'Unchanged' }],
        charCount: 9,
        visual: { images: 2, styleHash: '2222222222222222' }
      }
    );
    expect(res.visualChangeCount).toBe(2);
    expect((res.payload as { visualChanges?: string[] }).visualChanges?.length).toBe(2);
  });
});
