import { gzipSync, strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import type { FileSnapshot } from '../../types/snapshot';
import {
  compressSnapshot,
  csvToSpreadsheetSnapshot,
  decompressSnapshot,
  parseCsvRows,
  parseDocxBuffer,
  parseUploadedFile,
  parseXlsxBuffer,
  plainTextToSnapshot,
  sha256HexBytes,
  toArrayBuffer
} from '../fileParser';
import { MAX_SHEET_COLS, MAX_SHEET_ROWS } from '../format';

function buildTinyDocx(options?: { unsafeEntity?: boolean; omitDocument?: boolean }): Uint8Array {
  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="MyHead1">
    <w:name w:val="Heading 1"/>
  </w:style>
</w:styles>`;

  const entityHeader = options?.unsafeEntity
    ? '<!DOCTYPE x [<!ENTITY bomb "boom">]>'
    : '';

  const documentXml = `<?xml version="1.0" encoding="UTF-8"?>${entityHeader}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="MyHead1"/></w:pPr><w:r><w:t>Doc Title</w:t></w:r></w:p><w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>First bullet</w:t></w:r></w:p><w:p><w:r><w:t>Hello</w:t><w:tab/><w:t>World</w:t></w:r><w:del><w:r><w:delText>Removed</w:delText></w:r></w:del></w:p><w:p><w:r><w:t>   </w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Col A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Col B</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;

  const archive: Record<string, Uint8Array> = {
    'word/styles.xml': strToU8(stylesXml)
  };
  if (!options?.omitDocument) {
    archive['word/document.xml'] = strToU8(documentXml);
  }
  return zipSync(archive);
}

function buildTinyXlsx(options?: {
  date1904?: boolean;
  omitWorkbook?: boolean;
  unsafeEntity?: boolean;
}): Uint8Array {
  const entityHeader = options?.unsafeEntity
    ? '<!DOCTYPE x [<!ENTITY bomb "boom">]>'
    : '';
  const dateAttr = options?.date1904 ? ' date1904="1"' : '';

  const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
${entityHeader}
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <workbookPr${dateAttr}/>
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Details" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Item</t></si>
  <si><r><t>Rich </t></r><r><t>Label</t></r></si>
</sst>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts>
    <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
  </numFmts>
  <cellXfs>
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
  </cellXfs>
</styleSheet>`;

  const dateSerial = options?.date1904 ? '0' : '45658';
  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="inlineStr"><is><t>Total</t></is></c>
      <c r="C1" t="b"><v>1</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>1</v></c>
      <c r="B2"><f>SUM(D2:D3)</f><v>42</v></c>
      <c r="C2" s="1"><v>${dateSerial}</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="b"><v>0</v></c>
      <c r="B1"><v>99</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const archive: Record<string, Uint8Array> = {
    'xl/_rels/workbook.xml.rels': strToU8(relsXml),
    'xl/sharedStrings.xml': strToU8(sharedStringsXml),
    'xl/styles.xml': strToU8(stylesXml),
    'xl/worksheets/sheet1.xml': strToU8(sheet1Xml),
    'xl/worksheets/sheet2.xml': strToU8(sheet2Xml)
  };
  if (!options?.omitWorkbook) {
    archive['xl/workbook.xml'] = strToU8(workbookXml);
  }
  return zipSync(archive);
}

describe('binary & snapshot compression helpers', () => {
  it('copies bytes into an independent ArrayBuffer', () => {
    const src = new Uint8Array([1, 2, 3]);
    const buf = toArrayBuffer(src);
    src[0] = 99;
    expect(Array.from(new Uint8Array(buf))).toEqual([1, 2, 3]);
  });

  it('computes known SHA-256 hex digest', async () => {
    const digest = await sha256HexBytes(strToU8('abc'));
    expect(digest).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('round-trips compressed text and spreadsheet snapshots', () => {
    const textSnap: FileSnapshot = plainTextToSnapshot('Notes', 'Line 1\nLine 2');
    const packedText = compressSnapshot(textSnap);
    expect(packedText.compressedBytes).toBeGreaterThan(0);
    expect(decompressSnapshot(packedText.compressed)).toEqual(textSnap);

    const sheetSnap: FileSnapshot = csvToSpreadsheetSnapshot('Sales', 'A,B\n1,2', 'Sheet1');
    const packedSheet = compressSnapshot(sheetSnap);
    expect(decompressSnapshot(packedSheet.compressed)).toEqual(sheetSnap);
  });

  it('rejects snapshots with an invalid schema', () => {
    const badGzip = gzipSync(strToU8(JSON.stringify({ kind: 'unknown' })));
    expect(() => decompressSnapshot(badGzip)).toThrow('Stored snapshot format is invalid.');
  });
});

describe('CSV and plain text parsing', () => {
  it('parses quoted fields, escaped quotes, BOM, and mixed line endings', () => {
    const csv = '\uFEFFName,Note\r\n"Alice, A.","Said ""hi"""\nBob,Line1\rCarol,End';
    expect(parseCsvRows(csv)).toEqual([
      ['Name', 'Note'],
      ['Alice, A.', 'Said "hi"'],
      ['Bob', 'Line1'],
      ['Carol', 'End']
    ]);
  });

  it('converts CSV to SpreadsheetSnapshot and marks oversized inputs truncated', () => {
    const snap = csvToSpreadsheetSnapshot('Budget', 'ColA,ColB\n,10\n20,');
    expect(snap.kind).toBe('spreadsheet');
    expect(snap.sheets[0].rows).toEqual([
      { r: 0, cells: [{ c: 0, v: 'ColA' }, { c: 1, v: 'ColB' }] },
      { r: 1, cells: [{ c: 1, v: '10' }] },
      { r: 2, cells: [{ c: 0, v: '20' }] }
    ]);

    const wideRow = Array.from({ length: MAX_SHEET_COLS + 5 }, (_, idx) => `c${idx}`).join(',');
    const tallRows = Array.from({ length: MAX_SHEET_ROWS + 2 }, () => 'x').join('\n');
    const wideSnap = csvToSpreadsheetSnapshot('Wide', wideRow);
    const tallSnap = csvToSpreadsheetSnapshot('Tall', tallRows);
    expect(wideSnap.truncated).toBe(true);
    expect(tallSnap.truncated).toBe(true);
  });

  it('normalizes line endings and omits blank lines for plain text', () => {
    const snap = plainTextToSnapshot('Log', '\uFEFFAlpha\r\n\r\nBeta  \rGamma');
    expect(snap.blocks.map((b) => b.text)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(snap.charCount).toBe(14);
  });
});

describe('DOCX parsing', () => {
  it('extracts headings, list items, paragraphs without deleted text, and table rows', () => {
    const snap = parseDocxBuffer(buildTinyDocx(), 'Sample Doc');
    expect(snap.kind).toBe('text');
    expect(snap.blocks).toEqual([
      { id: 'h-0', type: 'heading', level: 1, text: 'Doc Title' },
      { id: 'li-1', type: 'list_item', text: 'First bullet' },
      { id: 'p-2', type: 'paragraph', text: 'Hello\tWorld' },
      { id: 'tr-3', type: 'table_row', text: 'Col A | Col B' }
    ]);
  });

  it('throws on missing document.xml and unsafe XML entities', () => {
    expect(() => parseDocxBuffer(buildTinyDocx({ omitDocument: true }), 'Bad')).toThrow(
      'word/document.xml'
    );
    expect(() => parseDocxBuffer(buildTinyDocx({ unsafeEntity: true }), 'XXE')).toThrow(
      'Unsafe XML entity declaration rejected.'
    );
  });
});

describe('XLSX parsing', () => {
  it('extracts multiple sheets, shared/rich/inline strings, booleans, formulas, and dates', () => {
    const snap = parseXlsxBuffer(buildTinyXlsx(), 'Workbook');
    expect(snap.sheets.map((s) => s.title)).toEqual(['Summary', 'Details']);

    expect(snap.sheets[0].rows).toEqual([
      {
        r: 0,
        cells: [
          { c: 0, v: 'Item' },
          { c: 1, v: 'Total' },
          { c: 2, v: 'TRUE' }
        ]
      },
      {
        r: 1,
        cells: [
          { c: 0, v: 'Rich Label' },
          { c: 1, v: '42', f: '=SUM(D2:D3)' },
          { c: 2, v: '2025-01-01' }
        ]
      }
    ]);

    expect(snap.sheets[1].rows).toEqual([
      {
        r: 0,
        cells: [
          { c: 0, v: 'FALSE' },
          { c: 1, v: '99' }
        ]
      }
    ]);
  });

  it('supports the 1904 Excel date epoch', () => {
    const snap = parseXlsxBuffer(buildTinyXlsx({ date1904: true }), 'MacBook');
    expect(snap.sheets[0].rows[1].cells[2].v).toBe('1904-01-01');
  });

  it('throws on missing workbook.xml and unsafe XML entities', () => {
    expect(() => parseXlsxBuffer(buildTinyXlsx({ omitWorkbook: true }), 'Bad')).toThrow(
      'xl/workbook.xml'
    );
    expect(() => parseXlsxBuffer(buildTinyXlsx({ unsafeEntity: true }), 'XXE')).toThrow(
      'Unsafe XML entity declaration rejected.'
    );
  });
});

describe('parseUploadedFile orchestration', () => {
  it('parses txt, csv, docx, and xlsx uploads with deterministic SHA-256 hashes', async () => {
    const stages: string[] = [];
    const txtFile = new File(['Hello DocWatch'], 'hello.txt', { type: 'text/plain' });
    const txtRes1 = await parseUploadedFile(txtFile, 'Hello', (label) => stages.push(label));
    const txtRes2 = await parseUploadedFile(txtFile, 'Hello');

    expect(txtRes1.sourceType).toBe('upload_txt');
    expect(txtRes1.contentHash).toBe(txtRes2.contentHash);
    expect(txtRes1.isScannedPdf).toBe(false);
    expect(stages.length).toBeGreaterThanOrEqual(3);

    const csvRes = await parseUploadedFile(new File(['a,b\n1,2'], 't.csv'), 'Table');
    expect(csvRes.sourceType).toBe('upload_csv');

    const docxRes = await parseUploadedFile(
      new File([toArrayBuffer(buildTinyDocx())], 'd.docx'),
      'Doc'
    );
    expect(docxRes.sourceType).toBe('upload_docx');

    const xlsxRes = await parseUploadedFile(
      new File([toArrayBuffer(buildTinyXlsx())], 's.xlsx'),
      'Sheet'
    );
    expect(xlsxRes.sourceType).toBe('upload_xlsx');
  });

  it('rejects unsupported file formats', async () => {
    const badFile = new File(['bin'], 'archive.zip', { type: 'application/zip' });
    await expect(parseUploadedFile(badFile, 'Archive')).rejects.toThrow('Unsupported file format');
  });
});
