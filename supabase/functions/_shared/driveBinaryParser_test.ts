import { assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { strToU8, zipSync } from 'npm:fflate@0.8.4';
import { cleanExtractedText, parseDocxSnapshot, parseXlsxSnapshot } from './driveBinaryParser.ts';

function tinyDocx(options?: { unsafeEntity?: boolean; omitDoc?: boolean }): Uint8Array {
  const entity = options?.unsafeEntity ? '<!DOCTYPE x [<!ENTITY e "boom">]>' : '';
  const styles = '<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="Heading 1"/></w:style></w:styles>';
  const doc = `<?xml version="1.0" encoding="UTF-8"?>${entity}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p><w:p><w:r><w:t>LineA</w:t><w:br/><w:t>LineB</w:t></w:r><w:del><w:r><w:delText>Gone</w:delText></w:r></w:del></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>C1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>C2</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
  const files: Record<string, Uint8Array> = { 'word/styles.xml': strToU8(styles) };
  if (!options?.omitDoc) {
    files['word/document.xml'] = strToU8(doc);
  }
  return zipSync(files);
}

function tinyXlsx(options?: { unsafeEntity?: boolean; omitWorkbook?: boolean }): Uint8Array {
  const entity = options?.unsafeEntity ? '<!DOCTYPE x [<!ENTITY e "boom">]>' : '';
  const wb = `<?xml version="1.0" encoding="UTF-8"?>${entity}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
  const sst = '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Header</t></si></sst>';
  const s1 = '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Inline_x0020_OK</t></is></c></row><row r="2"><c r="A2"><f>SUM(C1:C2)</f><v>15</v></c><c r="B2" t="b"><v>1</v></c></row></sheetData></worksheet>';
  const files: Record<string, Uint8Array> = {
    'xl/_rels/workbook.xml.rels': strToU8(rels),
    'xl/sharedStrings.xml': strToU8(sst),
    'xl/worksheets/sheet1.xml': strToU8(s1)
  };
  if (!options?.omitWorkbook) {
    files['xl/workbook.xml'] = strToU8(wb);
  }
  return zipSync(files);
}

Deno.test('cleanExtractedText strips vertical tabs and control characters cleanly', () => {
  const input = 'A\r\nB\rC\u000bD\fE\u0000\u0007\u001f\u007f\tF → ₹';
  assertEquals(cleanExtractedText(input), 'A\nB\nC\nD\nE\tF → ₹');
});

Deno.test('parseDocxSnapshot extracts text blocks and rejects invalid or unsafe XML', () => {
  const snap = parseDocxSnapshot(tinyDocx(), 'Sample');
  assertEquals(snap.kind, 'text');
  if (snap.kind !== 'text') {
    throw new Error('Expected text snapshot');
  }
  assertEquals(snap.blocks.some((b) => b.text === 'Title'), true);
  assertEquals(snap.blocks.some((b) => b.text.includes('Gone')), false);
  assertEquals(snap.blocks.some((b) => b.type === 'table_row' && b.text === 'C1 | C2'), true);

  assertThrows(() => parseDocxSnapshot(tinyDocx({ omitDoc: true }), 'Bad'));
  assertThrows(() => parseDocxSnapshot(tinyDocx({ unsafeEntity: true }), 'Unsafe'), Error, 'Unsafe XML');
});

Deno.test('parseXlsxSnapshot extracts cells, formulas, shared strings, and rejects unsafe XML', () => {
  const snap = parseXlsxSnapshot(tinyXlsx(), 'Book');
  assertEquals(snap.kind, 'spreadsheet');
  if (snap.kind !== 'spreadsheet') {
    throw new Error('Expected spreadsheet snapshot');
  }
  assertEquals(snap.sheets.length, 1);
  assertEquals(snap.sheets[0].title, 'S1');
  assertEquals(snap.sheets[0].rows[0].cells[0].v, 'Header');
  assertEquals(snap.sheets[0].rows[0].cells[1].v, 'Inline OK');
  assertEquals(snap.sheets[0].rows[1].cells[0].v, '15');
  assertEquals(snap.sheets[0].rows[1].cells[0].f, '=SUM(C1:C2)');
  assertEquals(snap.sheets[0].rows[1].cells[1].v, 'TRUE');

  assertThrows(() => parseXlsxSnapshot(tinyXlsx({ omitWorkbook: true }), 'Bad'));
  assertThrows(() => parseXlsxSnapshot(tinyXlsx({ unsafeEntity: true }), 'Unsafe'), Error, 'Unsafe XML');
});
