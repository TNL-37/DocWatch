import { describe, expect, it } from 'vitest';
import { parseDiffPayload } from '../../types/watch';
import { compareSnapshots } from '../snapshotCompare';
import {
  buildOfficeVisualMeta,
  buildPdfVisualMeta,
  countPdfImageXObjects,
  diffVisualMeta,
  extractGoogleDocVisualMeta,
  extractGoogleSheetVisualMeta,
  fastHashHex
} from '../visualMeta';

describe('visualMeta and snapshotCompare', () => {
  it('detects PDF image count and binary hash updates', () => {
    const a = buildPdfVisualMeta(new TextEncoder().encode('<< /Subtype /Image >>'));
    const b = buildPdfVisualMeta(new TextEncoder().encode('<< /Subtype /Image >> << /Subtype /Image >>'));
    const vd = diffVisualMeta(a, b);
    expect(vd.hasVisualChange).toBe(true);
    expect(vd.changes[0]).toContain('Embedded images: 1 \u2192 2');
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
    expect(res.payload.visualChanges?.length).toBe(2);
  });

  it('preserves visualChanges when parsing text and spreadsheet diff payloads', () => {
    const textPayload = parseDiffPayload({
      kind: 'text',
      entries: [],
      truncated: false,
      totalEntries: 0,
      visualChanges: ['Embedded images: 1 \u2192 2 (+1)', '']
    });
    expect(textPayload?.visualChanges).toEqual(['Embedded images: 1 \u2192 2 (+1)']);

    const sheetPayload = parseDiffPayload({
      kind: 'spreadsheet',
      addedSheets: [],
      removedSheets: [],
      entries: [],
      truncated: false,
      totalEntries: 0,
      visualChanges: ['Charts: 0 \u2192 1 (+1)']
    });
    expect(sheetPayload?.visualChanges).toEqual(['Charts: 0 \u2192 1 (+1)']);
  });

  it('fastHashHex and countPdfImageXObjects are deterministic', () => {
    const hStr1 = fastHashHex('docwatch');
    const hStr2 = fastHashHex('docwatch');
    const hStr3 = fastHashHex('docwatch!');
    expect(hStr1).toHaveLength(16);
    expect(hStr1).toBe(hStr2);
    expect(hStr1).not.toBe(hStr3);

    const hBytes1 = fastHashHex(new TextEncoder().encode('docwatch'));
    const hBytes2 = fastHashHex(new TextEncoder().encode('docwatch'));
    expect(hBytes1).toHaveLength(16);
    expect(hBytes1).toBe(hBytes2);

    const pdf = new TextEncoder().encode(
      '1 0 obj << /Subtype /Image >> endobj 2 0 obj << /Subtype /Image >> endobj'
    );
    expect(countPdfImageXObjects(pdf)).toBe(2);
    expect(countPdfImageXObjects(new TextEncoder().encode('plain text'))).toBe(0);
  });

  it('buildOfficeVisualMeta tracks media, charts, drawings, and styles across zip entries', () => {
    const baseEntries = [
      { path: 'word/media/image1.png', size: 3, bytes: new Uint8Array([1, 2, 3]) },
      { path: 'word/charts/chart1.xml', size: 3, bytes: new Uint8Array([4, 5, 6]) },
      { path: 'word/drawings/drawing1.xml', size: 3, bytes: new Uint8Array([7, 8, 9]) },
      {
        path: 'word/styles.xml',
        size: 31,
        bytes: new TextEncoder().encode('<w:b/><w:color w:val="FF0000"/>')
      }
    ];
    const m1 = buildOfficeVisualMeta({
      kind: 'docx',
      assets: baseEntries,
      stylesXml: '<w:b/><w:color w:val="FF0000"/>'
    });
    const m2 = buildOfficeVisualMeta({
      kind: 'docx',
      assets: [
        ...baseEntries,
        { path: 'word/media/image2.png', size: 3, bytes: new Uint8Array([9, 9, 9]) }
      ],
      stylesXml: '<w:b/><w:i/><w:color w:val="00FF00"/>'
    });
    expect(m1?.images).toBe(1);
    expect(m2?.images).toBe(2);
    expect(m1?.charts).toBe(1);
    expect(m1?.drawings).toBe(1);
    const diff = diffVisualMeta(m1, m2);
    expect(diff.hasVisualChange).toBe(true);
    expect(diff.changes.length).toBeGreaterThan(0);
  });

  it('extractGoogleDocVisualMeta detects inline objects and text style changes', () => {
    const d1 = extractGoogleDocVisualMeta({
      inlineObjects: {
        obj1: {
          inlineObjectProperties: {
            embeddedObject: {
              imageProperties: { contentUri: 'https://example.test/a.png' }
            }
          }
        }
      },
      body: {
        content: [
          {
            paragraph: {
              elements: [
                {
                  textRun: {
                    content: 'Hello',
                    textStyle: { bold: true, foregroundColor: { color: { rgbColor: { red: 1 } } } }
                  }
                }
              ]
            }
          }
        ]
      }
    });
    const d2 = extractGoogleDocVisualMeta({
      inlineObjects: {
        obj1: {
          inlineObjectProperties: {
            embeddedObject: {
              imageProperties: { contentUri: 'https://example.test/a.png' }
            }
          }
        },
        obj2: {
          inlineObjectProperties: {
            embeddedObject: {
              imageProperties: { contentUri: 'https://example.test/b.png' }
            }
          }
        }
      },
      body: {
        content: [
          {
            paragraph: {
              elements: [
                {
                  textRun: {
                    content: 'Hello',
                    textStyle: { italic: true, foregroundColor: { color: { rgbColor: { blue: 1 } } } }
                  }
                }
              ]
            }
          }
        ]
      }
    });
    expect(d1?.images).toBe(1);
    expect(d2?.images).toBe(2);
    const diff = diffVisualMeta(d1, d2);
    expect(diff.hasVisualChange).toBe(true);
  });

  it('extractGoogleSheetVisualMeta detects charts across tabs', () => {
    const s1 = extractGoogleSheetVisualMeta([
      {
        properties: { title: 'Q1' },
        charts: [{ chartId: 1, spec: { title: 'Sales', basicChart: { chartType: 'BAR' } } }]
      }
    ]);
    const s2 = extractGoogleSheetVisualMeta([
      {
        properties: { title: 'Q1' },
        charts: [
          { chartId: 1, spec: { title: 'Sales', basicChart: { chartType: 'BAR' } } },
          { chartId: 2, spec: { title: 'Profit', basicChart: { chartType: 'LINE' } } }
        ]
      }
    ]);
    expect(s1?.charts).toBe(1);
    expect(s2?.charts).toBe(2);
    const diff = diffVisualMeta(s1, s2);
    expect(diff.hasVisualChange).toBe(true);
  });
});
