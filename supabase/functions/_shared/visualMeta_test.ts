import { assertEquals, assertNotEquals } from 'jsr:@std/assert@1';
import { isTrivialChangeForAi } from './abuseControls.ts';
import { diffSnapshots } from './diffEngine.ts';
import {
  buildOfficeVisualMeta,
  buildPdfVisualMeta,
  countPdfImageXObjects,
  diffVisualMeta,
  extractGoogleDocVisualMeta,
  extractGoogleSheetVisualMeta,
  fastHashHex
} from './visualMeta.ts';

Deno.test('fastHashHex produces deterministic 16-char hex digests', () => {
  const a = fastHashHex('hello-docwatch');
  const b = fastHashHex('hello-docwatch');
  const c = fastHashHex('hello-docwatch-2');
  assertEquals(a.length, 16);
  assertEquals(a, b);
  assertNotEquals(a, c);
});

Deno.test('PDF visual meta detects /Subtype /Image XObjects and raw binary hash changes', () => {
  const pdf1 = new TextEncoder().encode('1 0 obj << /Subtype /Image /Width 100 >> endobj');
  const pdf2 = new TextEncoder().encode(
    '1 0 obj << /Subtype /Image >> endobj 2 0 obj << /Subtype /Image >> endobj'
  );
  assertEquals(countPdfImageXObjects(pdf1), 1);
  assertEquals(countPdfImageXObjects(pdf2), 2);
  const v1 = buildPdfVisualMeta(pdf1);
  const v2 = buildPdfVisualMeta(pdf2);
  const vd = diffVisualMeta(v1, v2);
  assertEquals(vd.hasVisualChange, true);
  assertEquals(vd.changes[0].includes('1 → 2'), true);
});

Deno.test('diffVisualMeta treats first-time visual metadata as a quiet baseline', () => {
  const vd = diffVisualMeta(undefined, { images: 3, styleHash: '0123456789abcdef' });
  assertEquals(vd.hasVisualChange, false);
  assertEquals(vd.isBaseline, true);
  assertEquals(vd.changes.length, 0);
});

Deno.test('Google Docs and Sheets visual extractors detect images, charts, and bold/color changes', () => {
  const docA = extractGoogleDocVisualMeta({
    inlineObjects: { obj1: { inlineObjectProperties: { embeddedObject: { title: 'logo' } } } },
    body: {
      content: [
        { paragraph: { elements: [{ textRun: { content: 'Hi', textStyle: { bold: false } } }] } }
      ]
    }
  });
  const docB = extractGoogleDocVisualMeta({
    inlineObjects: {
      obj1: { inlineObjectProperties: { embeddedObject: { title: 'logo' } } },
      obj2: { inlineObjectProperties: { embeddedObject: { title: 'diagram' } } }
    },
    body: {
      content: [
        { paragraph: { elements: [{ textRun: { content: 'Hi', textStyle: { bold: true } } }] } }
      ]
    }
  });
  const dd = diffVisualMeta(docA, docB);
  assertEquals(dd.hasVisualChange, true);
  assertEquals(dd.styleChanged, true);

  const shA = extractGoogleSheetVisualMeta([{ properties: { title: 'S1' }, charts: [] }]);
  const shB = extractGoogleSheetVisualMeta([
    {
      properties: { title: 'S1' },
      charts: [{ chartId: 1, spec: { title: 'Revenue', basicChart: { chartType: 'COLUMN' } } }]
    }
  ]);
  const sd = diffVisualMeta(shA, shB);
  assertEquals(sd.hasVisualChange, true);
  assertEquals(sd.changes.some((c) => c.includes('Charts: 0 → 1')), true);
});

Deno.test('buildOfficeVisualMeta detects DOCX images/bold/drawings and diffSnapshots + AI gate preserve visual edits', () => {
  const v1 = buildOfficeVisualMeta({
    kind: 'docx',
    assets: [{ path: 'word/media/image1.png', size: 120 }],
    docXml: '<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>'
  });
  const v2 = buildOfficeVisualMeta({
    kind: 'docx',
    assets: [
      { path: 'word/media/image1.png', size: 120 },
      { path: 'word/media/image2.png', size: 240 },
      { path: 'word/charts/chart1.xml', size: 300 }
    ],
    docXml:
      '<w:document><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t></w:r></w:p></w:body></w:document>'
  });
  const diff = diffSnapshots(
    { kind: 'text', schemaVersion: 1, title: 'Doc', blocks: [{ id: '1', type: 'paragraph', text: 'Hello' }], charCount: 5, visual: v1 },
    { kind: 'text', schemaVersion: 1, title: 'Doc', blocks: [{ id: '1', type: 'paragraph', text: 'Hello' }], charCount: 5, visual: v2 }
  );
  assertEquals(diff.changeType, 'structure');
  assertEquals(diff.stats.visualChanged, true);
  assertEquals(
    isTrivialChangeForAi({
      change_type: diff.changeType,
      diff_stats: diff.stats,
      diff_json: diff.inlinePayload as unknown as Record<string, unknown>
    }).trivial,
    false
  );
  const baselineDiff = diffSnapshots(
    { kind: 'text', schemaVersion: 1, title: 'Doc', blocks: [{ id: '1', type: 'paragraph', text: 'Hello' }], charCount: 5 },
    { kind: 'text', schemaVersion: 1, title: 'Doc', blocks: [{ id: '1', type: 'paragraph', text: 'Hello' }], charCount: 5, visual: v2 }
  );
  assertEquals(
    isTrivialChangeForAi({
      change_type: baselineDiff.changeType,
      diff_stats: baselineDiff.stats,
      diff_json: baselineDiff.inlinePayload as unknown as Record<string, unknown>
    }).trivial,
    true
  );
});
