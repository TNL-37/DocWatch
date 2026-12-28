import { buildOfficeVisualMeta, buildPdfVisualMeta, type OfficeZipAssetEntry, type SnapshotVisualMeta } from './visualMeta';
import { XMLParser } from 'fast-xml-parser';
import { gunzipSync, gzipSync, strFromU8, strToU8, unzipSync } from 'fflate';
import pdfWorkerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  isFileSnapshot,
  type FileSnapshot,
  type SheetCell,
  type SheetRow,
  type SheetTab,
  type SpreadsheetSnapshot,
  type TextBlock,
  type TextSnapshot
} from '../types/snapshot';
import type { UploadSourceType } from '../types/files';
import {
  detectUploadFileType,
  MAX_SHEET_CELLS,
  MAX_SHEET_COLS,
  MAX_SHEET_ROWS
} from './format';

const MAX_XML_ENTRY_BYTES = 40 * 1024 * 1024;
const MAX_TOTAL_XML_BYTES = 100 * 1024 * 1024;
const MAX_PDF_PAGES = 500;
const MAX_PDF_CHARS = 2000000;

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function compressSnapshot(snapshot: FileSnapshot): {
  json: string;
  compressed: Uint8Array;
  uncompressedBytes: number;
  compressedBytes: number;
} {
  const json = JSON.stringify(snapshot);
  const raw = strToU8(json);
  const compressed = gzipSync(raw, { level: 6 });
  return {
    json,
    compressed,
    uncompressedBytes: raw.byteLength,
    compressedBytes: compressed.byteLength
  };
}

export function decompressSnapshot(compressedBytes: Uint8Array): FileSnapshot {
  const raw = gunzipSync(compressedBytes);
  const text = strFromU8(raw);
  const parsed: unknown = JSON.parse(text);
  if (!isFileSnapshot(parsed)) {
    throw new Error('Stored snapshot format is invalid.');
  }
  return parsed;
}

function assertSafeXml(xml: string): void {
  if (/<!ENTITY/i.test(xml)) {
    throw new Error('Unsafe XML entity declaration rejected.');
  }
}

function createPlainXmlParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    preserveOrder: false,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    processEntities: true,
    htmlEntities: true
  });
}

function createOrderedXmlParser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    preserveOrder: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    processEntities: true,
    htmlEntities: true
  });
}

function toArray<T>(value: T | T[] | null | undefined): T[] {
  if (value === null || value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readXmlText(node: unknown): string {
  if (node === null || node === undefined) {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
    return String(node);
  }
  if (isRecord(node) && '#text' in node) {
    const inner = node['#text'];
    return inner === null || inner === undefined ? '' : String(inner);
  }
  return '';
}

function buildTextSnapshot(
  title: string,
  blocks: TextBlock[],
  extras?: { note?: string; pageCount?: number; isScannedPdf?: boolean; visual?: SnapshotVisualMeta }
): TextSnapshot {
  const cleaned = blocks
    .map((block, idx) => ({
      ...block,
      id: block.id || `b-${idx}`,
      text: block.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd()
    }))
    .filter((block) => block.text.trim().length > 0);

  let charCount = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    charCount += cleaned[i].text.length;
  }

  const out: TextSnapshot = {
    kind: 'text',
    schemaVersion: 1,
    title,
    blocks: cleaned,
    charCount
  };
  if (extras?.note) {
    out.note = extras.note;
  }
  if (typeof extras?.pageCount === 'number') {
    out.pageCount = extras.pageCount;
  }
  if (extras?.isScannedPdf) {
    out.isScannedPdf = true;
  }
  if (extras?.visual) {
    out.visual = extras.visual;
  }
  return out;
}

export function parseCsvRows(csvText: string): string[][] {
  const normalized = csvText.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      if (normalized[i + 1] === '\n') {
        i += 1;
      }
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

export function csvToSpreadsheetSnapshot(
  title: string,
  csvText: string,
  sheetTitle = 'Sheet1'
): SpreadsheetSnapshot {
  const rawRows = parseCsvRows(csvText);
  const sheetRows: SheetRow[] = [];
  let maxCol = 0;
  let cellTotal = 0;
  let truncated = false;

  const rowLimit = Math.min(rawRows.length, MAX_SHEET_ROWS);
  if (rawRows.length > MAX_SHEET_ROWS) {
    truncated = true;
  }

  for (let r = 0; r < rowLimit; r += 1) {
    const sourceRow = rawRows[r];
    if (sourceRow.length > MAX_SHEET_COLS) {
      truncated = true;
    }
    const colLimit = Math.min(sourceRow.length, MAX_SHEET_COLS);
    const cells: SheetCell[] = [];
    for (let c = 0; c < colLimit; c += 1) {
      const value = sourceRow[c] ?? '';
      if (value === '') {
        continue;
      }
      if (cellTotal >= MAX_SHEET_CELLS) {
        truncated = true;
        break;
      }
      cells.push({ c, v: value });
      cellTotal += 1;
      if (c + 1 > maxCol) {
        maxCol = c + 1;
      }
    }
    if (cells.length > 0) {
      sheetRows.push({ r, cells });
    }
    if (cellTotal >= MAX_SHEET_CELLS) {
      break;
    }
  }

  const out: SpreadsheetSnapshot = {
    kind: 'spreadsheet',
    schemaVersion: 1,
    title,
    sheets: [
      {
        sheetId: 'csv-0',
        title: sheetTitle,
        index: 0,
        rowCount: rawRows.length,
        colCount: maxCol,
        rows: sheetRows
      }
    ]
  };
  if (truncated) {
    out.truncated = true;
    out.truncationNote = `Large CSV capped at ${MAX_SHEET_ROWS.toLocaleString()} rows / ${MAX_SHEET_COLS} columns / ${MAX_SHEET_CELLS.toLocaleString()} cells.`;
  }
  return out;
}

export function plainTextToSnapshot(title: string, text: string): TextSnapshot {
  const lines = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const blocks: TextBlock[] = lines
    .map((line, idx) => ({
      id: `p-${idx}`,
      type: 'paragraph' as const,
      text: line
    }))
    .filter((block) => block.text.trim().length > 0);

  return buildTextSnapshot(title, blocks);
}

function findZipEntry(files: Record<string, Uint8Array>, targetPath: string): Uint8Array | null {
  if (targetPath in files) {
    return files[targetPath];
  }
  const lower = targetPath.toLowerCase();
  for (const key of Object.keys(files)) {
    if (key.toLowerCase() === lower) {
      return files[key];
    }
  }
  return null;
}

function normalizeZipPath(baseDir: string, target: string): string {
  const cleaned = target.replace(/\\/g, '/').trim();
  const raw = cleaned.startsWith('/') ? cleaned.slice(1) : `${baseDir}${cleaned}`;
  const parts = raw.split('/');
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

function validateExtractedSizes(files: Record<string, Uint8Array>): void {
  let total = 0;
  for (const key of Object.keys(files)) {
    const size = files[key].byteLength;
    if (size > MAX_XML_ENTRY_BYTES) {
      throw new Error(`Archive XML entry "${key}" exceeds safe extraction limit.`);
    }
    total += size;
    if (total > MAX_TOTAL_XML_BYTES) {
      throw new Error('Archive XML content exceeds safe extraction limit.');
    }
  }
}

type OrderedNode = Record<string, unknown>;

function getOrderedTag(node: OrderedNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ':@') {
      return key;
    }
  }
  return null;
}

function getOrderedChildren(node: OrderedNode, tag: string): OrderedNode[] {
  const val = node[tag];
  return Array.isArray(val) ? (val as OrderedNode[]) : [];
}

function getOrderedAttrs(node: OrderedNode): Record<string, string> {
  const attrs = node[':@'];
  if (isRecord(attrs)) {
    return attrs as Record<string, string>;
  }
  return {};
}

function detectHeadingLevel(styleValue: string, styleMap: Map<string, number>): number | null {
  const mapped = styleMap.get(styleValue.toLowerCase());
  if (mapped) {
    return mapped;
  }
  const normalized = styleValue.trim().toLowerCase();
  const match = normalized.match(/^heading\s*([1-6])$/);
  if (match) {
    return Number(match[1]);
  }
  if (normalized === 'title') {
    return 1;
  }
  if (normalized === 'subtitle') {
    return 2;
  }
  return null;
}

function readDocxRunText(nodes: OrderedNode[]): string {
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const tag = getOrderedTag(node);
    if (!tag) {
      continue;
    }
    if (tag === '#text') {
      out += String(node['#text'] ?? '');
      continue;
    }
    if (tag === 'w:del' || tag === 'w:delText' || tag === 'w:instrText' || tag === 'w:moveFrom') {
      continue;
    }
    if (tag === 'w:tab') {
      out += '\t';
      continue;
    }
    if (tag === 'w:br' || tag === 'w:cr') {
      out += '\n';
      continue;
    }
    out += readDocxRunText(getOrderedChildren(node, tag));
  }
  return out;
}

function readDocxParagraphInfo(
  pChildren: OrderedNode[],
  styleMap: Map<string, number>
): { text: string; headingLevel: number | null; isListItem: boolean } {
  let headingLevel: number | null = null;
  let isListItem = false;
  let text = '';

  for (let i = 0; i < pChildren.length; i += 1) {
    const child = pChildren[i];
    const tag = getOrderedTag(child);
    if (!tag) {
      continue;
    }
    if (tag === 'w:pPr') {
      const props = getOrderedChildren(child, tag);
      for (let j = 0; j < props.length; j += 1) {
        const prop = props[j];
        const pTag = getOrderedTag(prop);
        if (pTag === 'w:pStyle') {
          const val = getOrderedAttrs(prop)['@_w:val'] ?? '';
          const level = detectHeadingLevel(val, styleMap);
          if (level !== null) {
            headingLevel = level;
          }
        } else if (pTag === 'w:numPr') {
          isListItem = true;
        }
      }
      continue;
    }
    if (tag === 'w:del' || tag === 'w:moveFrom') {
      continue;
    }
    text += readDocxRunText([child]);
  }

  return { text, headingLevel, isListItem };
}

function collectCellText(tcChildren: OrderedNode[], styleMap: Map<string, number>): string {
  const parts: string[] = [];
  for (let i = 0; i < tcChildren.length; i += 1) {
    const child = tcChildren[i];
    const tag = getOrderedTag(child);
    if (tag === 'w:p') {
      const txt = readDocxParagraphInfo(getOrderedChildren(child, tag), styleMap).text.trim();
      if (txt) {
        parts.push(txt);
      }
    } else if (tag === 'w:tbl') {
      const nestedRows = getOrderedChildren(child, tag);
      for (const rNode of nestedRows) {
        if (getOrderedTag(rNode) === 'w:tr') {
          const cellTexts: string[] = [];
          for (const cNode of getOrderedChildren(rNode, 'w:tr')) {
            if (getOrderedTag(cNode) === 'w:tc') {
              cellTexts.push(collectCellText(getOrderedChildren(cNode, 'w:tc'), styleMap));
            }
          }
          const rowJoined = cellTexts.join(' | ').trim();
          if (rowJoined) {
            parts.push(rowJoined);
          }
        }
      }
    }
  }
  return parts.join(' ');
}

function walkDocxBody(
  nodes: OrderedNode[],
  styleMap: Map<string, number>,
  blocks: TextBlock[]
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const tag = getOrderedTag(node);
    if (!tag) {
      continue;
    }
    if (tag === 'w:p') {
      const info = readDocxParagraphInfo(getOrderedChildren(node, tag), styleMap);
      if (info.text.trim().length === 0) {
        continue;
      }
      if (info.headingLevel !== null) {
        blocks.push({
          id: `h-${blocks.length}`,
          type: 'heading',
          level: info.headingLevel,
          text: info.text
        });
      } else if (info.isListItem) {
        blocks.push({
          id: `li-${blocks.length}`,
          type: 'list_item',
          text: info.text
        });
      } else {
        blocks.push({
          id: `p-${blocks.length}`,
          type: 'paragraph',
          text: info.text
        });
      }
      continue;
    }
    if (tag === 'w:tbl') {
      const trNodes = getOrderedChildren(node, tag);
      for (let r = 0; r < trNodes.length; r += 1) {
        const rowNode = trNodes[r];
        if (getOrderedTag(rowNode) !== 'w:tr') {
          continue;
        }
        const cellTexts: string[] = [];
        const rowChildren = getOrderedChildren(rowNode, 'w:tr');
        for (let c = 0; c < rowChildren.length; c += 1) {
          const cellNode = rowChildren[c];
          if (getOrderedTag(cellNode) === 'w:tc') {
            cellTexts.push(collectCellText(getOrderedChildren(cellNode, 'w:tc'), styleMap));
          }
        }
        const joined = cellTexts.join(' | ').trim();
        if (joined) {
          blocks.push({
            id: `tr-${blocks.length}`,
            type: 'table_row',
            text: joined
          });
        }
      }
      continue;
    }
    if (tag === 'w:sdt' || tag === 'w:sdtContent' || tag === 'w:ins') {
      walkDocxBody(getOrderedChildren(node, tag), styleMap, blocks);
    }
  }
}

function inspectClientZipVisuals(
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
        const norm = file.name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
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
      const norm = name.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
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
    // Non-fatal: proceed without visual metadata if zip inspection fails
  }
  return { assets: Array.from(metaMap.values()), stylesXml, sheetXmls };
}

export function parseDocxBuffer(bytes: Uint8Array, title: string): TextSnapshot {
  const entries = unzipSync(bytes, {
    filter(file) {
      const lower = file.name.toLowerCase();
      if (lower !== 'word/document.xml' && lower !== 'word/styles.xml') {
        return false;
      }
      return file.originalSize <= MAX_XML_ENTRY_BYTES;
    }
  });
  validateExtractedSizes(entries);

  const docBytes = findZipEntry(entries, 'word/document.xml');
  if (!docBytes) {
    throw new Error('Could not find word/document.xml inside this .docx file.');
  }

  const styleMap = new Map<string, number>();
  const stylesBytes = findZipEntry(entries, 'word/styles.xml');
  if (stylesBytes) {
    const stylesXml = strFromU8(stylesBytes);
    assertSafeXml(stylesXml);
    const parsedStyles = createPlainXmlParser().parse(stylesXml) as Record<string, unknown>;
    const stylesRoot = isRecord(parsedStyles['w:styles']) ? parsedStyles['w:styles'] : null;
    for (const styleObj of toArray(stylesRoot?.['w:style'])) {
      if (!isRecord(styleObj)) {
        continue;
      }
      const styleId = typeof styleObj['@_w:styleId'] === 'string' ? styleObj['@_w:styleId'] : '';
      const nameObj = styleObj['w:name'];
      const styleName = isRecord(nameObj) && typeof nameObj['@_w:val'] === 'string' ? nameObj['@_w:val'] : '';
      const level = detectHeadingLevel(styleName, new Map());
      if (styleId && level !== null) {
        styleMap.set(styleId.toLowerCase(), level);
      }
    }
  }

  const docXml = strFromU8(docBytes);
  assertSafeXml(docXml);
  const parsedDoc = createOrderedXmlParser().parse(docXml) as OrderedNode[];
  const blocks: TextBlock[] = [];

  for (const rootNode of parsedDoc) {
    if (getOrderedTag(rootNode) === 'w:document') {
      for (const child of getOrderedChildren(rootNode, 'w:document')) {
        if (getOrderedTag(child) === 'w:body') {
          walkDocxBody(getOrderedChildren(child, 'w:body'), styleMap, blocks);
        }
      }
    }
  }

  const visAssets = inspectClientZipVisuals(bytes, 'word');
  const visual = buildOfficeVisualMeta({
    kind: 'docx',
    assets: visAssets.assets,
    stylesXml: stylesBytes ? strFromU8(stylesBytes) : visAssets.stylesXml,
    docXml
  });
  return buildTextSnapshot(title, blocks, { visual });
}

function readSharedStringItem(si: unknown): string {
  if (!isRecord(si)) {
    return readXmlText(si);
  }
  if ('t' in si) {
    return readXmlText(si.t);
  }
  if ('r' in si) {
    return toArray(si.r)
      .map((run) => (isRecord(run) && 't' in run ? readXmlText(run.t) : ''))
      .join('');
  }
  return '';
}

function parseExcelCellRef(ref: string): { r: number; c: number } | null {
  const match = ref.trim().match(/^([A-Za-z]+)(\d+)$/);
  if (!match) {
    return null;
  }
  const colLetters = match[1].toUpperCase();
  let colNum = 0;
  for (let i = 0; i < colLetters.length; i += 1) {
    colNum = colNum * 26 + (colLetters.charCodeAt(i) - 64);
  }
  const rowNum = Number(match[2]);
  if (!Number.isFinite(rowNum) || rowNum < 1 || colNum < 1) {
    return null;
  }
  return { r: rowNum - 1, c: colNum - 1 };
}

function isPureExcelDateFormat(numFmtId: number, customFormats: Map<number, string>): boolean {
  if (numFmtId === 14 || numFmtId === 15 || numFmtId === 16 || numFmtId === 17 || numFmtId === 22) {
    return true;
  }
  const code = customFormats.get(numFmtId);
  if (!code) {
    return false;
  }
  const stripped = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .toLowerCase();
  if (stripped.includes('0') || stripped.includes('#')) {
    return false;
  }
  return (stripped.includes('y') || stripped.includes('d')) && stripped.includes('m');
}

function formatExcelSerialDate(serial: number, use1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2958465) {
    return null;
  }
  const epochMs = use1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 30);
  const wholeDays = Math.floor(serial);
  const frac = serial - wholeDays;
  const totalMs = epochMs + Math.round((wholeDays + frac) * 86400000);
  const date = new Date(totalMs);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  if (frac > 0.00001) {
    const hh = String(date.getUTCHours()).padStart(2, '0');
    const min = String(date.getUTCMinutes()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}

export function parseXlsxBuffer(bytes: Uint8Array, title: string): SpreadsheetSnapshot {
  const entries = unzipSync(bytes, {
    filter(file) {
      const lower = file.name.toLowerCase();
      if (lower.includes('/media/') || lower.endsWith('.png') || lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
        return false;
      }
      if (!lower.endsWith('.xml') && !lower.endsWith('.rels')) {
        return false;
      }
      return file.originalSize <= MAX_XML_ENTRY_BYTES;
    }
  });
  validateExtractedSizes(entries);

  const parser = createPlainXmlParser();

  const workbookBytes = findZipEntry(entries, 'xl/workbook.xml');
  if (!workbookBytes) {
    throw new Error('Could not find xl/workbook.xml inside this .xlsx file.');
  }
  const workbookXml = strFromU8(workbookBytes);
  assertSafeXml(workbookXml);
  const workbookParsed = parser.parse(workbookXml) as Record<string, unknown>;
  const workbookRoot = isRecord(workbookParsed.workbook) ? workbookParsed.workbook : {};

  const wbProps = isRecord(workbookRoot.workbookPr) ? workbookRoot.workbookPr : {};
  const use1904 = wbProps['@_date1904'] === '1' || wbProps['@_date1904'] === 'true';

  const relsMap = new Map<string, string>();
  let sharedStringsPath = 'xl/sharedStrings.xml';
  let stylesPath = 'xl/styles.xml';

  const relsBytes = findZipEntry(entries, 'xl/_rels/workbook.xml.rels');
  if (relsBytes) {
    const relsXml = strFromU8(relsBytes);
    assertSafeXml(relsXml);
    const relsParsed = parser.parse(relsXml) as Record<string, unknown>;
    const relationships = isRecord(relsParsed.Relationships) ? relsParsed.Relationships : {};
    for (const rel of toArray(relationships.Relationship)) {
      if (!isRecord(rel)) {
        continue;
      }
      const id = typeof rel['@_Id'] === 'string' ? rel['@_Id'] : '';
      const target = typeof rel['@_Target'] === 'string' ? rel['@_Target'] : '';
      const relType = typeof rel['@_Type'] === 'string' ? rel['@_Type'].toLowerCase() : '';
      if (!id || !target) {
        continue;
      }
      const normalized = normalizeZipPath('xl/', target);
      relsMap.set(id, normalized);
      if (relType.includes('/sharedstrings')) {
        sharedStringsPath = normalized;
      } else if (relType.includes('/styles')) {
        stylesPath = normalized;
      }
    }
  }

  const sharedStrings: string[] = [];
  const ssBytes = findZipEntry(entries, sharedStringsPath);
  if (ssBytes) {
    const ssXml = strFromU8(ssBytes);
    assertSafeXml(ssXml);
    const ssParsed = parser.parse(ssXml) as Record<string, unknown>;
    const sst = isRecord(ssParsed.sst) ? ssParsed.sst : {};
    for (const si of toArray(sst.si)) {
      sharedStrings.push(readSharedStringItem(si));
    }
  }

  const customFormats = new Map<number, string>();
  const xfDateFlags: boolean[] = [];
  const stylesBytes = findZipEntry(entries, stylesPath);
  if (stylesBytes) {
    const stylesXml = strFromU8(stylesBytes);
    assertSafeXml(stylesXml);
    const stylesParsed = parser.parse(stylesXml) as Record<string, unknown>;
    const styleSheet = isRecord(stylesParsed.styleSheet) ? stylesParsed.styleSheet : {};
    const numFmts = isRecord(styleSheet.numFmts) ? styleSheet.numFmts : {};
    for (const fmt of toArray(numFmts.numFmt)) {
      if (!isRecord(fmt)) {
        continue;
      }
      const fmtId = Number(fmt['@_numFmtId']);
      const fmtCode = typeof fmt['@_formatCode'] === 'string' ? fmt['@_formatCode'] : '';
      if (Number.isFinite(fmtId) && fmtCode) {
        customFormats.set(fmtId, fmtCode);
      }
    }
    const cellXfs = isRecord(styleSheet.cellXfs) ? styleSheet.cellXfs : {};
    for (const xf of toArray(cellXfs.xf)) {
      if (!isRecord(xf)) {
        xfDateFlags.push(false);
        continue;
      }
      const numFmtId = Number(xf['@_numFmtId'] ?? 0);
      xfDateFlags.push(Number.isFinite(numFmtId) && isPureExcelDateFormat(numFmtId, customFormats));
    }
  }

  const sheetsContainer = isRecord(workbookRoot.sheets) ? workbookRoot.sheets : {};
  const sheetDefs = toArray(sheetsContainer.sheet)
    .filter(isRecord)
    .map((s, idx) => {
      const rId = typeof s['@_r:id'] === 'string' ? s['@_r:id'] : '';
      const targetPath = (rId && relsMap.get(rId)) || `xl/worksheets/sheet${idx + 1}.xml`;
      return {
        sheetId: typeof s['@_sheetId'] === 'string' ? s['@_sheetId'] : String(idx + 1),
        title: typeof s['@_name'] === 'string' && s['@_name'].trim() ? s['@_name'] : `Sheet${idx + 1}`,
        index: idx,
        path: targetPath
      };
    });

  const sheets: SheetTab[] = [];
  let cellTotal = 0;
  let truncated = false;

  for (const def of sheetDefs) {
    const wsBytes = findZipEntry(entries, def.path);
    if (!wsBytes) {
      continue;
    }
    const wsXml = strFromU8(wsBytes);
    assertSafeXml(wsXml);
    const wsParsed = parser.parse(wsXml) as Record<string, unknown>;
    const worksheet = isRecord(wsParsed.worksheet) ? wsParsed.worksheet : {};
    const sheetData = isRecord(worksheet.sheetData) ? worksheet.sheetData : {};
    const rawRows = toArray(sheetData.row).filter(isRecord);

    const parsedRows: SheetRow[] = [];
    let maxRowSeen = 0;
    let maxColSeen = 0;
    let fallbackRow = 0;

    for (const rawRow of rawRows) {
      const rowNumAttr = rawRow['@_r'];
      const rIndex = rowNumAttr ? Number(rowNumAttr) - 1 : fallbackRow;
      fallbackRow = rIndex + 1;
      if (!Number.isFinite(rIndex) || rIndex < 0) {
        continue;
      }
      if (rIndex >= MAX_SHEET_ROWS) {
        truncated = true;
        continue;
      }
      if (rIndex + 1 > maxRowSeen) {
        maxRowSeen = rIndex + 1;
      }

      const cells: SheetCell[] = [];
      let fallbackCol = 0;
      for (const rawCell of toArray(rawRow.c).filter(isRecord)) {
        const ref = typeof rawCell['@_r'] === 'string' ? parseExcelCellRef(rawCell['@_r']) : null;
        const cIndex = ref ? ref.c : fallbackCol;
        fallbackCol = cIndex + 1;
        if (cIndex >= MAX_SHEET_COLS) {
          truncated = true;
          continue;
        }

        const cellType = typeof rawCell['@_t'] === 'string' ? rawCell['@_t'] : '';
        const styleIdx = rawCell['@_s'] !== undefined ? Number(rawCell['@_s']) : -1;
        const rawFormulaText = 'f' in rawCell ? readXmlText(rawCell.f).trim() : '';
        const formula =
          rawFormulaText.length > 0
            ? rawFormulaText.startsWith('=')
              ? rawFormulaText
              : `=${rawFormulaText}`
            : undefined;

        let value = '';
        if (cellType === 's') {
          const ssIndex = Number(readXmlText(rawCell.v));
          if (Number.isInteger(ssIndex) && ssIndex >= 0 && ssIndex < sharedStrings.length) {
            value = sharedStrings[ssIndex];
          }
        } else if (cellType === 'inlineStr') {
          value = readSharedStringItem(rawCell.is);
        } else if (cellType === 'b') {
          const boolText = readXmlText(rawCell.v).trim().toLowerCase();
          value = boolText === '1' || boolText === 'true' ? 'TRUE' : 'FALSE';
        } else {
          value = readXmlText(rawCell.v);
          if (
            value !== '' &&
            (cellType === '' || cellType === 'n') &&
            styleIdx >= 0 &&
            styleIdx < xfDateFlags.length &&
            xfDateFlags[styleIdx]
          ) {
            const serial = Number(value);
            const formatted = formatExcelSerialDate(serial, use1904);
            if (formatted) {
              value = formatted;
            }
          }
        }

        if (value === '' && !formula) {
          continue;
        }
        if (cellTotal >= MAX_SHEET_CELLS) {
          truncated = true;
          break;
        }
        cells.push(formula ? { c: cIndex, v: value, f: formula } : { c: cIndex, v: value });
        cellTotal += 1;
        if (cIndex + 1 > maxColSeen) {
          maxColSeen = cIndex + 1;
        }
      }

      if (cells.length > 0) {
        parsedRows.push({ r: rIndex, cells });
      }
      if (cellTotal >= MAX_SHEET_CELLS) {
        break;
      }
    }

    parsedRows.sort((a, b) => a.r - b.r);
    sheets.push({
      sheetId: def.sheetId,
      title: def.title,
      index: def.index,
      rowCount: maxRowSeen,
      colCount: maxColSeen,
      rows: parsedRows
    });
  }

  const out: SpreadsheetSnapshot = {
    kind: 'spreadsheet',
    schemaVersion: 1,
    title,
    sheets
  };
  if (truncated) {
    out.truncated = true;
    out.truncationNote = `Large workbook capped at ${MAX_SHEET_ROWS.toLocaleString()} rows / ${MAX_SHEET_COLS} columns per sheet (${MAX_SHEET_CELLS.toLocaleString()} cells total).`;
  }
  const visAssets = inspectClientZipVisuals(bytes, 'xl');
  const visual = buildOfficeVisualMeta({
    kind: 'xlsx',
    assets: visAssets.assets,
    stylesXml: visAssets.stylesXml,
    sheetXmls: visAssets.sheetXmls
  });
  if (visual) {
    out.visual = visual;
  }
  return out;
}

export async function parsePdfBuffer(bytes: Uint8Array, title: string): Promise<TextSnapshot> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;

  const loadingTask = pdfjs.getDocument({
    data: bytes.slice(),
    useSystemFonts: true
  });

  try {
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages;
    const limit = Math.min(totalPages, MAX_PDF_PAGES);
    const blocks: TextBlock[] = [];
    let totalChars = 0;
    let capped = totalPages > MAX_PDF_PAGES;

    const extractSinglePage = async (pageNum: number): Promise<string> => {
      const page = await pdf.getPage(pageNum);
      try {
        const textContent = await page.getTextContent();
        const lines: string[] = [];
        let currentLine = '';

        for (const item of textContent.items) {
          if (!('str' in item) || typeof item.str !== 'string') {
            continue;
          }
          currentLine += item.str;
          if ('hasEOL' in item && item.hasEOL) {
            if (currentLine.trim()) {
              lines.push(currentLine.trimEnd());
            }
            currentLine = '';
          }
        }
        if (currentLine.trim()) {
          lines.push(currentLine.trimEnd());
        }
        return lines.join('\n').trim();
      } finally {
        page.cleanup();
      }
    };

    const BATCH_SIZE = 4;
    const readPagesInBatches = async (startPage: number): Promise<void> => {
      if (startPage > limit) {
        return;
      }
      const endPage = Math.min(limit, startPage + BATCH_SIZE - 1);
      const pageNumbers: number[] = [];
      for (let pageNum = startPage; pageNum <= endPage; pageNum += 1) {
        pageNumbers.push(pageNum);
      }

      const pageTexts = await Promise.all(pageNumbers.map((pageNum) => extractSinglePage(pageNum)));
      for (let i = 0; i < pageNumbers.length; i += 1) {
        const pageNum = pageNumbers[i];
        const pageText = pageTexts[i];
        if (!pageText) {
          continue;
        }
        if (totalChars + pageText.length > MAX_PDF_CHARS) {
          capped = true;
          const remaining = Math.max(0, MAX_PDF_CHARS - totalChars);
          if (remaining > 0) {
            blocks.push({
              id: `pg-${pageNum}`,
              type: 'page',
              page: pageNum,
              text: pageText.slice(0, remaining)
            });
            totalChars += remaining;
          }
          return;
        }
        blocks.push({
          id: `pg-${pageNum}`,
          type: 'page',
          page: pageNum,
          text: pageText
        });
        totalChars += pageText.length;
      }

      await readPagesInBatches(endPage + 1);
    };

    await readPagesInBatches(1);

    const isScannedPdf = totalChars < 25;
    let note: string | undefined;
    if (isScannedPdf) {
      note = 'No selectable text detected (scanned/image-only PDF). OCR is disabled.';
    } else if (capped) {
      note = `Large PDF capped at ${MAX_PDF_PAGES} pages / ${MAX_PDF_CHARS.toLocaleString()} characters.`;
    }

    if (isScannedPdf && blocks.length === 0) {
      blocks.push({
        id: 'pg-notice',
        type: 'paragraph',
        text: `PDF uploaded (${totalPages} page${totalPages === 1 ? '' : 's'}) with no selectable text.`
      });
    }

    return buildTextSnapshot(title, blocks, {
      pageCount: totalPages,
      isScannedPdf,
      note,
      visual: buildPdfVisualMeta(bytes)
    });
  } finally {
    await loadingTask.destroy();
  }
}

export interface ParsedUploadResult {
  sourceType: UploadSourceType;
  mimeType: string;
  title: string;
  snapshot: FileSnapshot;
  contentHash: string;
  compressedSnapshot: Uint8Array;
  compressedBytes: number;
  uncompressedBytes: number;
  isScannedPdf: boolean;
  pageCount: number | null;
}

export async function parseUploadedFile(
  file: File,
  title: string,
  onStage?: (label: string) => void
): Promise<ParsedUploadResult> {
  const detected = detectUploadFileType(file);
  if (!detected) {
    throw new Error('Unsupported file format. Please upload a .docx, .xlsx, .csv, .pdf, or .txt file.');
  }

  onStage?.('Reading file locally...');
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);

  onStage?.('Extracting content & formulas...');
  let snapshot: FileSnapshot;
  let isScannedPdf = false;
  let pageCount: number | null = null;

  switch (detected.sourceType) {
    case 'upload_docx':
      snapshot = parseDocxBuffer(bytes, title);
      break;
    case 'upload_xlsx':
      snapshot = parseXlsxBuffer(bytes, title);
      break;
    case 'upload_csv':
      snapshot = csvToSpreadsheetSnapshot(title, strFromU8(bytes));
      break;
    case 'upload_txt':
      snapshot = plainTextToSnapshot(title, strFromU8(bytes));
      break;
    case 'upload_pdf': {
      const pdfSnap = await parsePdfBuffer(bytes, title);
      snapshot = pdfSnap;
      isScannedPdf = pdfSnap.isScannedPdf === true;
      pageCount = typeof pdfSnap.pageCount === 'number' ? pdfSnap.pageCount : null;
      break;
    }
  }

  onStage?.('Compressing & fingerprinting snapshot...');
  const packed = compressSnapshot(snapshot);
  const contentHash = await sha256HexBytes(strToU8(packed.json));

  return {
    sourceType: detected.sourceType,
    mimeType: detected.mimeType,
    title,
    snapshot,
    contentHash,
    compressedSnapshot: packed.compressed,
    compressedBytes: packed.compressedBytes,
    uncompressedBytes: packed.uncompressedBytes,
    isScannedPdf,
    pageCount
  };
}
