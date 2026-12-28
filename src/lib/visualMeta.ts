export interface SnapshotVisualMeta {
  images?: number;
  drawings?: number;
  charts?: number;
  mediaHashes?: string[];
  styleHash?: string;
  styleNotes?: string[];
  rawFileHash?: string;
}

export interface OfficeZipAssetEntry {
  path: string;
  size: number;
  bytes?: Uint8Array;
}

export interface VisualDiffSummary {
  hasVisualChange: boolean;
  isBaseline: boolean;
  changes: string[];
  mediaDelta: number;
  styleChanged: boolean;
}

const MAX_MEDIA_HASHES = 40;
const MAX_STYLE_NOTES = 8;
const MAX_PDF_SCAN_BYTES = 8 * 1024 * 1024;

export function fastHashHex(input: string | Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  if (typeof input === 'string') {
    for (let i = 0; i < input.length; i += 1) {
      const code = input.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (code + i) & 0xff;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
  } else {
    const len = Math.min(input.byteLength, MAX_PDF_SCAN_BYTES);
    for (let i = 0; i < len; i += 1) {
      const b = input[i];
      h1 ^= b;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (b ^ (i & 0xff)) & 0xff;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    h1 ^= input.byteLength;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= input.byteLength;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function roundNum(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? Math.round(val * 100) / 100 : null;
}

function colorKey(colorObj: unknown): string {
  if (!colorObj || typeof colorObj !== 'object') {
    return '';
  }
  const outer = colorObj as Record<string, unknown>;
  const c =
    (outer.rgbColor && typeof outer.rgbColor === 'object'
      ? (outer.rgbColor as Record<string, unknown>)
      : outer.color && typeof outer.color === 'object'
        ? ((outer.color as Record<string, unknown>).rgbColor as Record<string, unknown> | undefined)
        : undefined) ?? undefined;
  if (!c) {
    return '';
  }
  const r = roundNum(c.red) ?? 0;
  const g = roundNum(c.green) ?? 0;
  const b = roundNum(c.blue) ?? 0;
  return `${r},${g},${b}`;
}

export function countPdfImageXObjects(bytes: Uint8Array): number {
  const limit = Math.min(bytes.byteLength, MAX_PDF_SCAN_BYTES);
  let text = '';
  const chunkSize = 8192;
  for (let i = 0; i < limit; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, limit));
    text += String.fromCharCode(...slice);
  }
  const matches = text.match(/\/Subtype\s*\/Image\b/g);
  return matches ? matches.length : 0;
}

export function buildPdfVisualMeta(bytes: Uint8Array): SnapshotVisualMeta {
  const images = countPdfImageXObjects(bytes);
  const rawFileHash = fastHashHex(bytes);
  const styleNotes: string[] = [];
  if (images > 0) {
    styleNotes.push(`${images} embedded image${images === 1 ? '' : 's'}`);
  }
  const out: SnapshotVisualMeta = { rawFileHash };
  if (images > 0) {
    out.images = images;
  }
  if (styleNotes.length > 0) {
    out.styleNotes = styleNotes;
  }
  return out;
}

function countMatches(text: string, pattern: RegExp): number {
  const m = text.match(pattern);
  return m ? m.length : 0;
}

export function buildOfficeVisualMeta(params: {
  kind: 'docx' | 'xlsx';
  assets: OfficeZipAssetEntry[];
  stylesXml?: string;
  docXml?: string;
  sheetXmls?: string[];
}): SnapshotVisualMeta | undefined {
  let images = 0;
  let drawings = 0;
  let charts = 0;
  const mediaHashes: string[] = [];
  const sortedAssets = [...params.assets].sort((a, b) => a.path.localeCompare(b.path));

  for (const asset of sortedAssets) {
    const lower = asset.path.toLowerCase();
    if (lower.includes('/media/')) {
      images += 1;
    } else if (lower.includes('/charts/') && lower.endsWith('.xml')) {
      charts += 1;
    } else if (lower.includes('/drawings/') && lower.endsWith('.xml')) {
      drawings += 1;
    }
    if (mediaHashes.length < MAX_MEDIA_HASHES) {
      const sig = asset.bytes ? fastHashHex(asset.bytes) : `${asset.size}b`;
      mediaHashes.push(`${lower}:${sig}`);
    }
  }

  const styleNotes: string[] = [];
  const styleProfileParts: string[] = [];

  if (params.kind === 'docx') {
    const docXml = params.docXml ?? '';
    const stylesXml = params.stylesXml ?? '';
    if (docXml) {
      const inlineDrawings = countMatches(docXml, /<(?:\w+:)?drawing\b/g);
      const pictCount = countMatches(docXml, /<(?:\w+:)?pict\b/g);
      const blipCount = countMatches(docXml, /<(?:\w+:)?blip\b/g);
      const xmlCharts = countMatches(docXml, /<(?:\w+:)?chart\b/g);
      images = Math.max(images, blipCount);
      drawings = Math.max(drawings, inlineDrawings + pictCount);
      charts = Math.max(charts, xmlCharts);

      const boldCount = countMatches(docXml, /<(?:\w+:)?b(?:\s+(?![^>]*\bw:val="(?:0|false)")[^>]*|\s*\/?>)/g);
      const italicCount = countMatches(docXml, /<(?:\w+:)?i(?:\s+(?![^>]*\bw:val="(?:0|false)")[^>]*|\s*\/?>)/g);
      const underlineCount = countMatches(docXml, /<(?:\w+:)?u\s[^>]*>/g);
      const strikeCount = countMatches(docXml, /<(?:\w+:)?strike(?:\s+(?![^>]*\bw:val="(?:0|false)")[^>]*|\s*\/?>)/g);
      const colorCount = countMatches(docXml, /<(?:\w+:)?color\s[^>]*w:val="(?!auto)[^"]+"/g);
      const highlightCount = countMatches(docXml, /<(?:\w+:)?highlight\s[^>]*>/g);
      const shadingCount = countMatches(docXml, /<(?:\w+:)?shd\s[^>]*>/g);
      const fontTags = docXml.match(/<(?:\w+:)?rFonts\s[^>]*>/g) ?? [];
      const sizeTags = docXml.match(/<(?:\w+:)?sz\s[^>]*w:val="([^"]+)"/g) ?? [];
      const alignTags = docXml.match(/<(?:\w+:)?jc\s[^>]*w:val="([^"]+)"/g) ?? [];
      const distinctFonts = Array.from(new Set(fontTags)).sort().slice(0, 20);
      const distinctSizes = Array.from(new Set(sizeTags)).sort().slice(0, 20);
      const distinctAlign = Array.from(new Set(alignTags)).sort().slice(0, 10);

      styleProfileParts.push(
        `b:${boldCount}`,
        `i:${italicCount}`,
        `u:${underlineCount}`,
        `s:${strikeCount}`,
        `c:${colorCount}`,
        `hl:${highlightCount}`,
        `shd:${shadingCount}`,
        `f:${distinctFonts.join('|')}`,
        `sz:${distinctSizes.join('|')}`,
        `jc:${distinctAlign.join('|')}`
      );
      if (boldCount > 0) styleNotes.push(`bold: ${boldCount}`);
      if (italicCount > 0) styleNotes.push(`italic: ${italicCount}`);
      if (colorCount + highlightCount + shadingCount > 0) {
        styleNotes.push(`colors/fills: ${colorCount + highlightCount + shadingCount}`);
      }
      if (distinctFonts.length > 0) styleNotes.push(`font specs: ${distinctFonts.length}`);
    }
    if (stylesXml) {
      styleProfileParts.push(`stylesXml:${fastHashHex(stylesXml)}`);
    }
  } else {
    const stylesXml = params.stylesXml ?? '';
    if (stylesXml) {
      styleProfileParts.push(`xlStyles:${fastHashHex(stylesXml)}`);
    }
    let styledCells = 0;
    let colWidths = 0;
    let rowHeights = 0;
    let sheetDrawings = 0;
    const widthSig: string[] = [];
    const sheetXmls = params.sheetXmls ?? [];
    for (let i = 0; i < Math.min(sheetXmls.length, 10); i += 1) {
      const xml = sheetXmls[i].slice(0, 250_000);
      styledCells += countMatches(xml, /\bs="\d+"/g);
      const cols = xml.match(/<col\b[^>]*width="[^"]+"/g) ?? [];
      colWidths += cols.length;
      if (cols.length > 0 && widthSig.length < 30) {
        widthSig.push(`s${i}:${cols.slice(0, 15).join(',')}`);
      }
      rowHeights += countMatches(xml, /<row\b[^>]*ht="[^"]+"/g);
      sheetDrawings += countMatches(xml, /<(?:\w+:)?(?:legacyD|d)rawing\b/g);
    }
    drawings = Math.max(drawings, sheetDrawings);
    styleProfileParts.push(`sc:${styledCells}`, `cw:${colWidths}`, `rh:${rowHeights}`, `ws:${widthSig.join('|')}`);
    if (styledCells > 0) styleNotes.push(`styled cells: ${styledCells}`);
    if (colWidths > 0) styleNotes.push(`custom col widths: ${colWidths}`);
    if (rowHeights > 0) styleNotes.push(`custom row heights: ${rowHeights}`);
  }

  const styleHash = styleProfileParts.length > 0 ? fastHashHex(styleProfileParts.join(';')) : undefined;
  if (images === 0 && drawings === 0 && charts === 0 && mediaHashes.length === 0 && !styleHash) {
    return undefined;
  }
  const out: SnapshotVisualMeta = {};
  if (images > 0) out.images = images;
  if (drawings > 0) out.drawings = drawings;
  if (charts > 0) out.charts = charts;
  if (mediaHashes.length > 0) out.mediaHashes = mediaHashes;
  if (styleHash) out.styleHash = styleHash;
  if (styleNotes.length > 0) out.styleNotes = styleNotes.slice(0, MAX_STYLE_NOTES);
  return out;
}

export function extractGoogleDocVisualMeta(docJson: {
  inlineObjects?: Record<string, unknown>;
  positionedObjects?: Record<string, unknown>;
  body?: { content?: unknown[] };
}): SnapshotVisualMeta | undefined {
  const inlineObj = docJson.inlineObjects ?? {};
  const posObj = docJson.positionedObjects ?? {};
  const inlineKeys = Object.keys(inlineObj).sort();
  const posKeys = Object.keys(posObj).sort();

  const mediaHashes: string[] = [];
  for (const key of inlineKeys) {
    if (mediaHashes.length >= MAX_MEDIA_HASHES) break;
    const raw = inlineObj[key];
    mediaHashes.push(`inline:${key}:${fastHashHex(JSON.stringify(raw ?? {}))}`);
  }
  for (const key of posKeys) {
    if (mediaHashes.length >= MAX_MEDIA_HASHES) break;
    const raw = posObj[key];
    mediaHashes.push(`pos:${key}:${fastHashHex(JSON.stringify(raw ?? {}))}`);
  }

  let bold = 0;
  let italic = 0;
  let underline = 0;
  let strike = 0;
  let colored = 0;
  let highlighted = 0;
  const fonts = new Set<string>();
  const sizes = new Set<string>();
  const alignments = new Set<string>();
  const spacings = new Set<string>();

  const walkElements = (els: unknown[]) => {
    for (const rawEl of els) {
      if (!rawEl || typeof rawEl !== 'object') continue;
      const el = rawEl as Record<string, unknown>;
      if (el.paragraph && typeof el.paragraph === 'object') {
        const p = el.paragraph as Record<string, unknown>;
        const ps = p.paragraphStyle as Record<string, unknown> | undefined;
        if (ps) {
          if (typeof ps.alignment === 'string' && ps.alignment) alignments.add(ps.alignment);
          const ls = roundNum(ps.lineSpacing);
          if (ls !== null) spacings.add(`ls:${ls}`);
          const sa = roundNum((ps.spaceAbove as Record<string, unknown> | undefined)?.magnitude);
          const sb = roundNum((ps.spaceBelow as Record<string, unknown> | undefined)?.magnitude);
          if (sa !== null || sb !== null) spacings.add(`sp:${sa ?? 0}/${sb ?? 0}`);
        }
        const pEls = Array.isArray(p.elements) ? p.elements : [];
        for (const pe of pEls) {
          if (!pe || typeof pe !== 'object') continue;
          const ts = ((pe as Record<string, unknown>).textRun as Record<string, unknown> | undefined)?.textStyle as
            | Record<string, unknown>
            | undefined;
          if (!ts) continue;
          if (ts.bold === true) bold += 1;
          if (ts.italic === true) italic += 1;
          if (ts.underline === true) underline += 1;
          if (ts.strikethrough === true) strike += 1;
          const fg = colorKey(ts.foregroundColor);
          if (fg) {
            colored += 1;
            fonts.add(`fg:${fg}`);
          }
          const bg = colorKey(ts.backgroundColor);
          if (bg) {
            highlighted += 1;
            fonts.add(`bg:${bg}`);
          }
          const wff = (ts.weightedFontFamily as Record<string, unknown> | undefined)?.fontFamily;
          if (typeof wff === 'string' && wff) fonts.add(`ff:${wff}`);
          const fs = roundNum((ts.fontSize as Record<string, unknown> | undefined)?.magnitude);
          if (fs !== null) sizes.add(`${fs}`);
        }
      } else if (el.table && typeof el.table === 'object') {
        const rows = Array.isArray((el.table as Record<string, unknown>).tableRows)
          ? ((el.table as Record<string, unknown>).tableRows as unknown[])
          : [];
        for (const r of rows) {
          if (!r || typeof r !== 'object') continue;
          const cells = Array.isArray((r as Record<string, unknown>).tableCells)
            ? ((r as Record<string, unknown>).tableCells as unknown[])
            : [];
          for (const c of cells) {
            if (!c || typeof c !== 'object') continue;
            const content = Array.isArray((c as Record<string, unknown>).content)
              ? ((c as Record<string, unknown>).content as unknown[])
              : [];
            walkElements(content);
          }
        }
      }
    }
  };

  walkElements(Array.isArray(docJson.body?.content) ? docJson.body.content : []);

  const profile = [
    `b:${bold}`,
    `i:${italic}`,
    `u:${underline}`,
    `s:${strike}`,
    `c:${colored}`,
    `hl:${highlighted}`,
    `f:${Array.from(fonts).sort().join('|')}`,
    `sz:${Array.from(sizes).sort().join('|')}`,
    `al:${Array.from(alignments).sort().join('|')}`,
    `sp:${Array.from(spacings).sort().join('|')}`
  ].join(';');

  const styleNotes: string[] = [];
  if (bold > 0) styleNotes.push(`bold runs: ${bold}`);
  if (italic > 0) styleNotes.push(`italic runs: ${italic}`);
  if (colored + highlighted > 0) styleNotes.push(`colors/highlights: ${colored + highlighted}`);
  if (sizes.size > 0) styleNotes.push(`font sizes: ${sizes.size}`);
  if (alignments.size > 0) styleNotes.push(`alignments: ${Array.from(alignments).sort().join(', ')}`);

  return {
    images: inlineKeys.length > 0 ? inlineKeys.length : undefined,
    drawings: posKeys.length > 0 ? posKeys.length : undefined,
    mediaHashes: mediaHashes.length > 0 ? mediaHashes : undefined,
    styleHash: fastHashHex(profile),
    styleNotes: styleNotes.length > 0 ? styleNotes.slice(0, MAX_STYLE_NOTES) : undefined
  };
}

export function extractGoogleSheetVisualMeta(
  metaSheets: Array<{
    properties?: { title?: string };
    charts?: Array<{ chartId?: number; spec?: { title?: string; basicChart?: { chartType?: string } } }>;
  }>,
  gridSheets?: Array<{
    properties?: { title?: string };
    data?: Array<{
      columnMetadata?: Array<{ pixelSize?: number }>;
      rowMetadata?: Array<{ pixelSize?: number }>;
      rowData?: Array<{
        values?: Array<{
          effectiveFormat?: {
            textFormat?: {
              bold?: boolean;
              italic?: boolean;
              underline?: boolean;
              strikethrough?: boolean;
              fontFamily?: string;
              fontSize?: number;
              foregroundColor?: Record<string, unknown>;
            };
            backgroundColor?: Record<string, unknown>;
            horizontalAlignment?: string;
            verticalAlignment?: string;
          };
        }>;
      }>;
    }>;
  }>
): SnapshotVisualMeta | undefined {
  let charts = 0;
  const mediaHashes: string[] = [];
  const styleNotes: string[] = [];

  for (const sheet of metaSheets) {
    const sTitle = sheet.properties?.title ?? 'Sheet';
    const sheetCharts = Array.isArray(sheet.charts) ? sheet.charts : [];
    for (const chart of sheetCharts) {
      charts += 1;
      if (mediaHashes.length < MAX_MEDIA_HASHES) {
        const label = chart.spec?.title || chart.spec?.basicChart?.chartType || 'chart';
        mediaHashes.push(`chart:${sTitle}:${chart.chartId ?? charts}:${fastHashHex(JSON.stringify(chart.spec ?? label))}`);
      }
    }
  }

  let boldCells = 0;
  let italicCells = 0;
  let coloredFills = 0;
  let resizedCols = 0;
  let resizedRows = 0;
  const fonts = new Set<string>();
  const colors = new Set<string>();
  const colSig: string[] = [];
  const rowSig: string[] = [];

  if (Array.isArray(gridSheets)) {
    for (const gs of gridSheets) {
      const sTitle = gs.properties?.title ?? 'Sheet';
      const dataBlocks = Array.isArray(gs.data) ? gs.data : [];
      for (const db of dataBlocks) {
        const cols = Array.isArray(db.columnMetadata) ? db.columnMetadata : [];
        cols.forEach((cm, idx) => {
          if (typeof cm?.pixelSize === 'number') {
            resizedCols += 1;
            if (colSig.length < 40) colSig.push(`${sTitle}!c${idx}:${cm.pixelSize}`);
          }
        });
        const rowsMeta = Array.isArray(db.rowMetadata) ? db.rowMetadata : [];
        rowsMeta.forEach((rm, idx) => {
          if (typeof rm?.pixelSize === 'number') {
            resizedRows += 1;
            if (rowSig.length < 40) rowSig.push(`${sTitle}!r${idx}:${rm.pixelSize}`);
          }
        });
        const rowData = Array.isArray(db.rowData) ? db.rowData : [];
        for (const row of rowData) {
          const vals = Array.isArray(row?.values) ? row.values : [];
          for (const cell of vals) {
            const ef = cell?.effectiveFormat;
            if (!ef) continue;
            const tf = ef.textFormat;
            if (tf?.bold === true) boldCells += 1;
            if (tf?.italic === true) italicCells += 1;
            if (tf?.fontFamily) fonts.add(tf.fontFamily);
            if (typeof tf?.fontSize === 'number') fonts.add(`${tf.fontSize}pt`);
            const fg = colorKey(tf?.foregroundColor);
            if (fg && fg !== '0,0,0') colors.add(`fg:${fg}`);
            const bg = colorKey(ef.backgroundColor);
            if (bg && bg !== '1,1,1') {
              coloredFills += 1;
              colors.add(`bg:${bg}`);
            }
          }
        }
      }
    }
  }

  const profile = [
    `b:${boldCells}`,
    `i:${italicCells}`,
    `fills:${coloredFills}`,
    `rc:${resizedCols}`,
    `rr:${resizedRows}`,
    `f:${Array.from(fonts).sort().join('|')}`,
    `c:${Array.from(colors).sort().join('|')}`,
    `cs:${colSig.join(',')}`,
    `rs:${rowSig.join(',')}`
  ].join(';');

  if (charts > 0) styleNotes.push(`charts: ${charts}`);
  if (boldCells > 0) styleNotes.push(`bold cells: ${boldCells}`);
  if (coloredFills > 0) styleNotes.push(`colored fills: ${coloredFills}`);
  if (resizedCols > 0) styleNotes.push(`col sizes: ${resizedCols}`);
  if (resizedRows > 0) styleNotes.push(`row sizes: ${resizedRows}`);

  const styleHash = Array.isArray(gridSheets) ? fastHashHex(profile) : undefined;
  if (charts === 0 && mediaHashes.length === 0 && !styleHash) {
    return metaSheets.length > 0 ? { charts: 0 } : undefined;
  }
  return {
    charts: charts > 0 ? charts : undefined,
    mediaHashes: mediaHashes.length > 0 ? mediaHashes : undefined,
    styleHash,
    styleNotes: styleNotes.length > 0 ? styleNotes.slice(0, MAX_STYLE_NOTES) : undefined
  };
}

export function diffVisualMeta(
  oldVisual?: SnapshotVisualMeta,
  newVisual?: SnapshotVisualMeta
): VisualDiffSummary {
  if (!oldVisual && !newVisual) {
    return { hasVisualChange: false, isBaseline: false, changes: [], mediaDelta: 0, styleChanged: false };
  }
  if (!oldVisual && newVisual) {
    return { hasVisualChange: false, isBaseline: true, changes: [], mediaDelta: 0, styleChanged: false };
  }
  if (!oldVisual || !newVisual) {
    return { hasVisualChange: false, isBaseline: false, changes: [], mediaDelta: 0, styleChanged: false };
  }

  const changes: string[] = [];
  let mediaDelta = 0;
  let styleChanged = false;

  const prevImg = oldVisual.images ?? 0;
  const nextImg = newVisual.images ?? 0;
  if (prevImg !== nextImg) {
    const d = nextImg - prevImg;
    mediaDelta += Math.abs(d);
    changes.push(`Embedded images: ${prevImg} → ${nextImg} (${d > 0 ? '+' : ''}${d})`);
  }

  const prevDrw = oldVisual.drawings ?? 0;
  const nextDrw = newVisual.drawings ?? 0;
  if (prevDrw !== nextDrw) {
    const d = nextDrw - prevDrw;
    mediaDelta += Math.abs(d);
    changes.push(`Drawings/shapes: ${prevDrw} → ${nextDrw} (${d > 0 ? '+' : ''}${d})`);
  }

  const prevCh = oldVisual.charts ?? 0;
  const nextCh = newVisual.charts ?? 0;
  if (prevCh !== nextCh) {
    const d = nextCh - prevCh;
    mediaDelta += Math.abs(d);
    changes.push(`Charts: ${prevCh} → ${nextCh} (${d > 0 ? '+' : ''}${d})`);
  }

  const prevSet = new Set(oldVisual.mediaHashes ?? []);
  const nextSet = new Set(newVisual.mediaHashes ?? []);
  if (prevSet.size > 0 || nextSet.size > 0) {
    let addedAssets = 0;
    let removedAssets = 0;
    for (const h of nextSet) if (!prevSet.has(h)) addedAssets += 1;
    for (const h of prevSet) if (!nextSet.has(h)) removedAssets += 1;
    if (addedAssets > 0 || removedAssets > 0) {
      if (mediaDelta === 0) {
        const replaced = Math.max(addedAssets, removedAssets);
        mediaDelta += replaced;
        changes.push(`Embedded media or chart contents updated (${replaced} changed)`);
      }
    }
  }

  if (oldVisual.styleHash && newVisual.styleHash && oldVisual.styleHash !== newVisual.styleHash) {
    styleChanged = true;
    const prevNotes = new Set(oldVisual.styleNotes ?? []);
    const nextNotes = (newVisual.styleNotes ?? []).filter((n) => !prevNotes.has(n));
    changes.push(
      nextNotes.length > 0
        ? `Visual formatting updated (${nextNotes.slice(0, 3).join(', ')})`
        : 'Visual formatting or styling changed'
    );
  }

  if (
    oldVisual.rawFileHash &&
    newVisual.rawFileHash &&
    oldVisual.rawFileHash !== newVisual.rawFileHash &&
    changes.length === 0
  ) {
    changes.push('PDF visual layer or embedded binary content changed');
  }

  return {
    hasVisualChange: changes.length > 0,
    isBaseline: false,
    changes,
    mediaDelta,
    styleChanged
  };
}
