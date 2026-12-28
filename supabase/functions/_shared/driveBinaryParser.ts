import { buildOfficeVisualMeta, buildPdfVisualMeta, type OfficeZipAssetEntry } from './visualMeta.ts';
import { XMLParser } from 'npm:fast-xml-parser@5.12.2';
import { strFromU8, unzipSync } from 'npm:fflate@0.8.4';
import { extractText, getDocumentProxy } from 'npm:unpdf@3.1.0';
import {
  buildTextSnapshot,
  type FileSnapshot,
  type SheetCell,
  type SheetRow,
  type SheetTab,
  type TextBlock
} from './snapshot.ts';

const MAX_XML_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_XML_BYTES = 50 * 1024 * 1024;
const MAX_SHEET_ROWS = 3000;
const MAX_SHEET_COLS = 50;
const MAX_SHEET_CELLS = 60000;
const MAX_PDF_PAGES = 200;
const MAX_PDF_CHARS = 1_500_000;

type OrderedNode = Record<string, unknown>;

export function cleanExtractedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u000b/g, '\n')
    .replace(/\f/g, '\n')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, '');
}

function decodeExcelEscapes(raw: string): string {
  const decoded = raw.replace(/_x([0-9A-Fa-f]{4})_/g, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
  return cleanExtractedText(decoded);
}

function assertSafeXml(xml: string): void {
  if (/<!ENTITY/i.test(xml)) {
    throw new Error('Unsafe XML entity declaration rejected.');
  }
}

function createOrderedXmlParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    preserveOrder: true,
    trimValues: false,
    parseTagValue: false,
    processEntities: true
  });
}

function stripNs(tag: string): string {
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1) : tag;
}

function nodeTag(node: OrderedNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@') {
      return key;
    }
  }
  return null;
}

function nodeChildren(node: OrderedNode, tag: string): OrderedNode[] {
  const val = node[tag];
  return Array.isArray(val) ? (val as OrderedNode[]) : [];
}

function nodeAttrs(node: OrderedNode): Record<string, unknown> {
  const raw = node[':@'];
  return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
}

function attrByLocal(node: OrderedNode, localName: string, preferPrefixed = false): string {
  const attrs = nodeAttrs(node);
  let fallback = '';
  for (const [k, v] of Object.entries(attrs)) {
    if (!k.startsWith('@_')) {
      continue;
    }
    const rawKey = k.slice(2);
    const local = stripNs(rawKey);
    if (local !== localName) {
      continue;
    }
    const str = v === null || v === undefined ? '' : String(v);
    if (preferPrefixed && rawKey.includes(':')) {
      return str;
    }
    if (!preferPrefixed && !rawKey.includes(':')) {
      return str;
    }
    if (!fallback) {
      fallback = str;
    }
  }
  return fallback;
}

function findFirstChildByLocal(children: OrderedNode[], localName: string): OrderedNode | null {
  for (let i = 0; i < children.length; i += 1) {
    const tag = nodeTag(children[i]);
    if (tag && stripNs(tag) === localName) {
      return children[i];
    }
  }
  return null;
}

function findChildrenByLocal(children: OrderedNode[], localName: string): OrderedNode[] {
  const out: OrderedNode[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const tag = nodeTag(children[i]);
    if (tag && stripNs(tag) === localName) {
      out.push(children[i]);
    }
  }
  return out;
}

function readDirectText(children: OrderedNode[]): string {
  let out = '';
  for (let i = 0; i < children.length; i += 1) {
    const txt = children[i]['#text'];
    if (typeof txt === 'string' || typeof txt === 'number' || typeof txt === 'boolean') {
      out += String(txt);
    }
  }
  return out;
}

function normalizeZipPath(path: string): string {
  const parts = path.replace(/\\/g, '/').replace(/^\/+/, '').split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function resolveWorkbookTarget(target: string): string {
  const cleaned = target.replace(/\\/g, '/');
  if (cleaned.startsWith('/')) {
    return normalizeZipPath(cleaned.slice(1)).toLowerCase();
  }
  const lowered = cleaned.toLowerCase();
  if (lowered.startsWith('xl/')) {
    return normalizeZipPath(cleaned).toLowerCase();
  }
  return normalizeZipPath(`xl/${cleaned}`).toLowerCase();
}

function unzipSelected(
  bytes: Uint8Array,
  wantEntry: (normalizedLowerPath: string) => boolean
): Map<string, Uint8Array> {
  let totalSize = 0;
  const raw = unzipSync(bytes, {
    filter(file) {
      const norm = normalizeZipPath(file.name).toLowerCase();
      if (!wantEntry(norm)) {
        return false;
      }
      if (file.originalSize > MAX_XML_ENTRY_BYTES) {
        throw new Error('Document XML entry exceeds the safe parsing size limit.');
      }
      totalSize += file.originalSize;
      if (totalSize > MAX_TOTAL_XML_BYTES) {
        throw new Error('Document exceeds the safe decompressed parsing size limit.');
      }
      return true;
    }
  });

  const out = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(raw)) {
    out.set(normalizeZipPath(name).toLowerCase(), data);
  }
  return out;
}

// --- DOCX Parser ---

function readDocxInlineText(children: OrderedNode[]): string {
  let out = '';
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const tag = nodeTag(node);
    if (!tag) {
      continue;
    }
    const local = stripNs(tag);
    if (
      local === 'del' ||
      local === 'instrText' ||
      local === 'delInstrText' ||
      local === 'pPr' ||
      local === 'rPr' ||
      local === 'drawing' ||
      local === 'pict'
    ) {
      continue;
    }
    const inner = nodeChildren(node, tag);
    if (local === 't') {
      out += readDirectText(inner);
    } else if (local === 'tab') {
      out += '\t';
    } else if (local === 'br' || local === 'cr') {
      out += '\n';
    } else {
      out += readDocxInlineText(inner);
    }
  }
  return out;
}

function classifyDocxParagraph(children: OrderedNode[]): {
  type: TextBlock['type'];
  level?: number;
} {
  const pPrNode = findFirstChildByLocal(children, 'pPr');
  if (!pPrNode) {
    return { type: 'paragraph' };
  }
  const pPrTag = nodeTag(pPrNode);
  if (!pPrTag) {
    return { type: 'paragraph' };
  }
  const pPrChildren = nodeChildren(pPrNode, pPrTag);
  const pStyleNode = findFirstChildByLocal(pPrChildren, 'pStyle');
  if (pStyleNode) {
    const val = attrByLocal(pStyleNode, 'val').trim();
    const headingMatch = /^heading\s*([1-6])$/i.exec(val);
    if (headingMatch) {
      return { type: 'heading', level: Number(headingMatch[1]) };
    }
    if (/^title$/i.test(val)) {
      return { type: 'heading', level: 1 };
    }
    if (/^subtitle$/i.test(val)) {
      return { type: 'heading', level: 2 };
    }
  }
  if (findFirstChildByLocal(pPrChildren, 'numPr')) {
    return { type: 'list_item' };
  }
  return { type: 'paragraph' };
}

function collectDocxCellText(tcChildren: OrderedNode[]): string {
  const parts: string[] = [];
  for (let i = 0; i < tcChildren.length; i += 1) {
    const node = tcChildren[i];
    const tag = nodeTag(node);
    if (!tag) {
      continue;
    }
    const local = stripNs(tag);
    const inner = nodeChildren(node, tag);
    if (local === 'p') {
      const txt = cleanExtractedText(readDocxInlineText(inner)).trim();
      if (txt) {
        parts.push(txt);
      }
    } else if (local === 'sdt') {
      const sdtContent = findFirstChildByLocal(inner, 'sdtContent');
      const sTag = sdtContent ? nodeTag(sdtContent) : null;
      if (sdtContent && sTag) {
        const nested = collectDocxCellText(nodeChildren(sdtContent, sTag));
        if (nested) {
          parts.push(nested);
        }
      }
    }
  }
  return parts.join(' ');
}

function walkDocxBlocks(children: OrderedNode[], blocks: TextBlock[]): void {
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const tag = nodeTag(node);
    if (!tag) {
      continue;
    }
    const local = stripNs(tag);
    const inner = nodeChildren(node, tag);

    if (local === 'p') {
      const text = cleanExtractedText(readDocxInlineText(inner));
      if (!text.trim()) {
        continue;
      }
      const meta = classifyDocxParagraph(inner);
      if (meta.type === 'heading') {
        blocks.push({
          id: `h-${blocks.length}`,
          type: 'heading',
          level: meta.level ?? 2,
          text
        });
      } else if (meta.type === 'list_item') {
        blocks.push({
          id: `li-${blocks.length}`,
          type: 'list_item',
          text
        });
      } else {
        blocks.push({
          id: `p-${blocks.length}`,
          type: 'paragraph',
          text
        });
      }
    } else if (local === 'tbl') {
      const rows = findChildrenByLocal(inner, 'tr');
      for (const tr of rows) {
        const trTag = nodeTag(tr);
        if (!trTag) {
          continue;
        }
        const cells = findChildrenByLocal(nodeChildren(tr, trTag), 'tc');
        const cellTexts = cells.map((tc) => {
          const tcTag = nodeTag(tc);
          return tcTag ? collectDocxCellText(nodeChildren(tc, tcTag)) : '';
        });
        const joined = cellTexts.join(' | ').trim();
        if (joined) {
          blocks.push({
            id: `tr-${blocks.length}`,
            type: 'table_row',
            text: joined
          });
        }
      }
    } else if (local === 'sdt') {
      const sdtContent = findFirstChildByLocal(inner, 'sdtContent');
      const sTag = sdtContent ? nodeTag(sdtContent) : null;
      if (sdtContent && sTag) {
        walkDocxBlocks(nodeChildren(sdtContent, sTag), blocks);
      }
    }
  }
}

function unzipOfficeVisualAssets(
  bytes: Uint8Array,
  prefix: 'word' | 'xl'
): { assets: OfficeZipAssetEntry[]; stylesXml?: string; sheetXmls: string[] } {
  const metaMap = new Map<string, OfficeZipAssetEntry>();
  let totalAssetBytes = 0;
  let stylesXml: string | undefined;
  const sheetXmls: string[] = [];
  try {
    const raw = unzipSync(bytes, {
      filter(file) {
        const norm = normalizeZipPath(file.name).toLowerCase();
        const isMedia = norm.startsWith(`${prefix}/media/`);
        const isChart = norm.startsWith(`${prefix}/charts/`) && norm.endsWith('.xml');
        const isDrawing = norm.startsWith(`${prefix}/drawings/`) && norm.endsWith('.xml');
        const isStyles = norm === `${prefix}/styles.xml`;
        const isSheet = prefix === 'xl' && norm.startsWith('xl/worksheets/') && norm.endsWith('.xml');
        if (isMedia || isChart || isDrawing) {
          metaMap.set(norm, { path: norm, size: file.originalSize });
          if (file.originalSize <= 512 * 1024 && totalAssetBytes + file.originalSize <= 4 * 1024 * 1024) {
            totalAssetBytes += file.originalSize;
            return true;
          }
          return false;
        }
        if (isStyles && file.originalSize <= 1024 * 1024) {
          return true;
        }
        if (isSheet && sheetXmls.length < 10 && file.originalSize <= 250 * 1024) {
          return true;
        }
        return false;
      }
    });
    for (const [name, data] of Object.entries(raw)) {
      const norm = normalizeZipPath(name).toLowerCase();
      const existing = metaMap.get(norm);
      if (existing) {
        existing.bytes = data;
      } else if (norm === `${prefix}/styles.xml`) {
        stylesXml = strFromU8(data);
      } else if (prefix === 'xl' && norm.startsWith('xl/worksheets/') && norm.endsWith('.xml')) {
        sheetXmls.push(strFromU8(data));
      }
    }
  } catch {
    // Non-fatal: text/spreadsheet parsing proceeds without visual metadata
  }
  return { assets: Array.from(metaMap.values()), stylesXml, sheetXmls };
}

export function parseDocxSnapshot(bytes: Uint8Array, title: string): FileSnapshot {
  const entries = unzipSelected(bytes, (p) => p === 'word/document.xml');
  const docBytes = entries.get('word/document.xml');
  if (!docBytes) {
    throw new Error('Missing word/document.xml inside DOCX file.');
  }
  const xml = strFromU8(docBytes);
  assertSafeXml(xml);

  const parser = createOrderedXmlParser();
  const parsed = parser.parse(xml) as OrderedNode[];
  const docNode = findFirstChildByLocal(parsed, 'document');
  const docTag = docNode ? nodeTag(docNode) : null;
  if (!docNode || !docTag) {
    throw new Error('Invalid DOCX document XML structure.');
  }
  const bodyNode = findFirstChildByLocal(nodeChildren(docNode, docTag), 'body');
  const bodyTag = bodyNode ? nodeTag(bodyNode) : null;
  if (!bodyNode || !bodyTag) {
    throw new Error('Missing document body inside DOCX file.');
  }

  const blocks: TextBlock[] = [];
  walkDocxBlocks(nodeChildren(bodyNode, bodyTag), blocks);
  const vis = unzipOfficeVisualAssets(bytes, 'word');
  const visual = buildOfficeVisualMeta({
    kind: 'docx',
    assets: vis.assets,
    stylesXml: vis.stylesXml,
    docXml: xml
  });
  return buildTextSnapshot(title, blocks, { visual });
}

// --- XLSX Parser ---

function parseCellRef(ref: string): { col: number; row: number } | null {
  const m = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!m) {
    return null;
  }
  const letters = m[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  const row = Number.parseInt(m[2], 10);
  if (!Number.isFinite(row) || row < 1 || col < 1) {
    return null;
  }
  return { col: col - 1, row: row - 1 };
}

function readXlsxRichText(children: OrderedNode[]): string {
  let out = '';
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    const tag = nodeTag(node);
    if (!tag) {
      continue;
    }
    const local = stripNs(tag);
    if (local === 'rPh' || local === 'phoneticPr') {
      continue;
    }
    const inner = nodeChildren(node, tag);
    if (local === 't') {
      out += readDirectText(inner);
    } else if (local === 'r') {
      out += readXlsxRichText(inner);
    }
  }
  return decodeExcelEscapes(out);
}

export function parseXlsxSnapshot(bytes: Uint8Array, title: string): FileSnapshot {
  const entries = unzipSelected(
    bytes,
    (p) =>
      p === 'xl/workbook.xml' ||
      p === 'xl/_rels/workbook.xml.rels' ||
      p === 'xl/sharedstrings.xml' ||
      (p.startsWith('xl/worksheets/') && p.endsWith('.xml'))
  );

  const wbBytes = entries.get('xl/workbook.xml');
  if (!wbBytes) {
    throw new Error('Missing xl/workbook.xml inside XLSX file.');
  }

  const parser = createOrderedXmlParser();

  // Shared strings (optional)
  const sharedStrings: string[] = [];
  const sstBytes = entries.get('xl/sharedstrings.xml');
  if (sstBytes) {
    const sstXml = strFromU8(sstBytes);
    assertSafeXml(sstXml);
    const sstParsed = parser.parse(sstXml) as OrderedNode[];
    const sstNode = findFirstChildByLocal(sstParsed, 'sst');
    const sstTag = sstNode ? nodeTag(sstNode) : null;
    if (sstNode && sstTag) {
      const siNodes = findChildrenByLocal(nodeChildren(sstNode, sstTag), 'si');
      for (const si of siNodes) {
        const siTag = nodeTag(si);
        sharedStrings.push(siTag ? readXlsxRichText(nodeChildren(si, siTag)) : '');
      }
    }
  }

  // Workbook relationships
  const relMap = new Map<string, string>();
  const relsBytes = entries.get('xl/_rels/workbook.xml.rels');
  if (relsBytes) {
    const relsXml = strFromU8(relsBytes);
    assertSafeXml(relsXml);
    const relsParsed = parser.parse(relsXml) as OrderedNode[];
    const relRoot = findFirstChildByLocal(relsParsed, 'Relationships');
    const relRootTag = relRoot ? nodeTag(relRoot) : null;
    if (relRoot && relRootTag) {
      const relNodes = findChildrenByLocal(nodeChildren(relRoot, relRootTag), 'Relationship');
      for (const rel of relNodes) {
        const id = attrByLocal(rel, 'Id');
        const target = attrByLocal(rel, 'Target');
        if (id && target) {
          relMap.set(id, resolveWorkbookTarget(target));
        }
      }
    }
  }

  // Sheet definitions
  const wbXml = strFromU8(wbBytes);
  assertSafeXml(wbXml);
  const wbParsed = parser.parse(wbXml) as OrderedNode[];
  const wbNode = findFirstChildByLocal(wbParsed, 'workbook');
  const wbTag = wbNode ? nodeTag(wbNode) : null;
  if (!wbNode || !wbTag) {
    throw new Error('Invalid XLSX workbook XML structure.');
  }
  const sheetsContainer = findFirstChildByLocal(nodeChildren(wbNode, wbTag), 'sheets');
  const sheetsContainerTag = sheetsContainer ? nodeTag(sheetsContainer) : null;
  if (!sheetsContainer || !sheetsContainerTag) {
    throw new Error('No sheets container found in XLSX workbook.');
  }

  const sheetNodes = findChildrenByLocal(nodeChildren(sheetsContainer, sheetsContainerTag), 'sheet');
  const sheets: SheetTab[] = [];
  let cellTotal = 0;
  let truncated = false;

  for (let idx = 0; idx < sheetNodes.length; idx += 1) {
    const sNode = sheetNodes[idx];
    const sheetTitle = decodeExcelEscapes(attrByLocal(sNode, 'name') || `Sheet${idx + 1}`);
    const sheetId = attrByLocal(sNode, 'sheetId') || String(idx + 1);
    const relId = attrByLocal(sNode, 'id', true) || attrByLocal(sNode, 'id', false);
    const mappedPath = relId ? relMap.get(relId) : undefined;
    const fallbackPath = `xl/worksheets/sheet${idx + 1}.xml`;
    const wsBytes =
      (mappedPath ? entries.get(mappedPath) : undefined) ?? entries.get(fallbackPath);

    if (!wsBytes) {
      continue;
    }

    const wsXml = strFromU8(wsBytes);
    assertSafeXml(wsXml);
    const wsParsed = parser.parse(wsXml) as OrderedNode[];
    const wsNode = findFirstChildByLocal(wsParsed, 'worksheet');
    const wsTag = wsNode ? nodeTag(wsNode) : null;
    if (!wsNode || !wsTag) {
      continue;
    }

    const sheetDataNode = findFirstChildByLocal(nodeChildren(wsNode, wsTag), 'sheetData');
    const sheetDataTag = sheetDataNode ? nodeTag(sheetDataNode) : null;
    const rowNodes =
      sheetDataNode && sheetDataTag
        ? findChildrenByLocal(nodeChildren(sheetDataNode, sheetDataTag), 'row')
        : [];

    const rows: SheetRow[] = [];
    let prevRowIdx = -1;
    let maxRowSeen = 0;
    let maxColSeen = 0;

    for (let ri = 0; ri < rowNodes.length; ri += 1) {
      if (cellTotal >= MAX_SHEET_CELLS) {
        truncated = true;
        break;
      }
      const rNode = rowNodes[ri];
      const rTag = nodeTag(rNode);
      if (!rTag) {
        continue;
      }
      const rAttr = attrByLocal(rNode, 'r');
      const parsedRowNum = rAttr ? Number.parseInt(rAttr, 10) : Number.NaN;
      const rowIndex = Number.isFinite(parsedRowNum) && parsedRowNum >= 1 ? parsedRowNum - 1 : prevRowIdx + 1;
      prevRowIdx = rowIndex;
      maxRowSeen = Math.max(maxRowSeen, rowIndex + 1);

      if (rowIndex >= MAX_SHEET_ROWS) {
        truncated = true;
        continue;
      }

      const cellNodes = findChildrenByLocal(nodeChildren(rNode, rTag), 'c');
      const cells: SheetCell[] = [];
      let prevColIdx = -1;

      for (let ci = 0; ci < cellNodes.length; ci += 1) {
        if (cellTotal >= MAX_SHEET_CELLS) {
          truncated = true;
          break;
        }
        const cNode = cellNodes[ci];
        const cTag = nodeTag(cNode);
        if (!cTag) {
          continue;
        }
        const refAttr = attrByLocal(cNode, 'r');
        const parsedRef = refAttr ? parseCellRef(refAttr) : null;
        const colIndex = parsedRef ? parsedRef.col : prevColIdx + 1;
        prevColIdx = colIndex;
        maxColSeen = Math.max(maxColSeen, colIndex + 1);

        if (colIndex >= MAX_SHEET_COLS) {
          truncated = true;
          continue;
        }

        const cType = attrByLocal(cNode, 't') || 'n';
        const cChildren = nodeChildren(cNode, cTag);

        const fNode = findFirstChildByLocal(cChildren, 'f');
        const fTag = fNode ? nodeTag(fNode) : null;
        const rawFormula = fNode && fTag ? readDirectText(nodeChildren(fNode, fTag)).trim() : '';
        const f = rawFormula
          ? rawFormula.startsWith('=')
            ? rawFormula
            : `=${rawFormula}`
          : undefined;

        const vNode = findFirstChildByLocal(cChildren, 'v');
        const vTag = vNode ? nodeTag(vNode) : null;
        const rawVal = vNode && vTag ? readDirectText(nodeChildren(vNode, vTag)) : '';

        let v = '';
        if (cType === 's') {
          const sIdx = Number.parseInt(rawVal, 10);
          v = Number.isFinite(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
        } else if (cType === 'inlineStr') {
          const isNode = findFirstChildByLocal(cChildren, 'is');
          const isTag = isNode ? nodeTag(isNode) : null;
          v = isNode && isTag ? readXlsxRichText(nodeChildren(isNode, isTag)) : '';
        } else if (cType === 'b') {
          v = rawVal === '1' || rawVal.toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
        } else if (cType === 'str' || cType === 'e') {
          v = decodeExcelEscapes(rawVal);
        } else {
          v = rawVal;
        }

        if (v === '' && !f) {
          continue;
        }

        cells.push(f ? { c: colIndex, v, f } : { c: colIndex, v });
        cellTotal += 1;
      }

      if (cells.length > 0) {
        rows.push({ r: rowIndex, cells });
      }
    }

    sheets.push({
      sheetId,
      title: sheetTitle,
      index: idx,
      rowCount: maxRowSeen,
      colCount: maxColSeen,
      rows
    });
  }

  if (sheets.length === 0) {
    throw new Error('No worksheets could be read from this XLSX file.');
  }

  const snapshot: FileSnapshot = {
    kind: 'spreadsheet',
    schemaVersion: 1,
    title,
    sheets
  };
  if (truncated) {
    snapshot.truncated = true;
    snapshot.truncationNote =
      'Large workbook capped at 3,000 rows / 50 columns per tab (60,000 non-empty cells total).';
  }
  const vis = unzipOfficeVisualAssets(bytes, 'xl');
  const visual = buildOfficeVisualMeta({
    kind: 'xlsx',
    assets: vis.assets,
    stylesXml: vis.stylesXml,
    sheetXmls: vis.sheetXmls
  });
  if (visual) {
    snapshot.visual = visual;
  }
  return snapshot;
}

// --- PDF Parser ---

export async function parsePdfSnapshot(bytes: Uint8Array, title: string): Promise<FileSnapshot> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const pdf = await getDocumentProxy(copy, { verbosity: 0 });
  try {
    const total = Number.isFinite(pdf.numPages) && pdf.numPages > 0 ? pdf.numPages : 0;
    const pageCap = Math.min(total, MAX_PDF_PAGES);
    const pageNums = Array.from({ length: pageCap }, (_, i) => i + 1);

    const extracted =
      pageNums.length > 0
        ? await extractText(pdf, { mergePages: false, pages: pageNums })
        : { totalPages: total, text: [] as string[] };

    const pages = Array.isArray(extracted.text) ? extracted.text : [String(extracted.text ?? '')];
    const blocks: TextBlock[] = [];
    let charTotal = 0;
    let truncated = total > pageCap;

    for (let i = 0; i < pages.length; i += 1) {
      if (charTotal >= MAX_PDF_CHARS) {
        truncated = true;
        break;
      }
      const cleaned = cleanExtractedText(pages[i] ?? '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (!cleaned) {
        continue;
      }
      const slice =
        charTotal + cleaned.length > MAX_PDF_CHARS
          ? cleaned.slice(0, MAX_PDF_CHARS - charTotal)
          : cleaned;
      if (slice.length < cleaned.length) {
        truncated = true;
      }
      charTotal += slice.length;
      blocks.push({
        id: `page-${i + 1}`,
        type: 'page',
        page: i + 1,
        text: slice
      });
    }

    const pdfVisual = buildPdfVisualMeta(bytes);
    if (blocks.length === 0) {
      return buildTextSnapshot(
        title,
        [
          {
            id: 'pdf-empty',
            type: 'paragraph',
            text: 'No selectable text found in this PDF (it may be scanned or image-only).'
          }
        ],
        {
          pageCount: total,
          isScannedPdf: true,
          note: 'No selectable text layer detected in this PDF; tracking visual/file-hash updates instead.',
          visual: pdfVisual
        }
      );
    }

    const note = truncated
      ? `Large PDF capped at the first ${pageCap} pages (or 1.5M characters) for fast syncing.`
      : undefined;

    return buildTextSnapshot(title, blocks, {
      pageCount: total,
      note,
      visual: pdfVisual
    });
  } finally {
    const pdfWithDestroy = pdf as unknown as { destroy?: () => Promise<void> | void };
    if (typeof pdfWithDestroy.destroy === 'function') {
      await Promise.resolve(pdfWithDestroy.destroy()).catch(() => undefined);
    }
  }
}
