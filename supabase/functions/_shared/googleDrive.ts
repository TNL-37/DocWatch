import { extractGoogleDocVisualMeta, extractGoogleSheetVisualMeta } from './visualMeta.ts';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { decryptSecret, encryptSecret } from './crypto.ts';
import { getGoogleOAuthConfig } from './googleOAuth.ts';
import {
  buildTextSnapshot,
  csvToSpreadsheetSnapshot,
  plainTextToSnapshot,
  type FileSnapshot,
  type SheetCell,
  type SheetRow,
  type SheetTab,
  type TextBlock
} from './snapshot.ts';
import {
  cleanExtractedText,
  parseDocxSnapshot,
  parsePdfSnapshot,
  parseXlsxSnapshot
} from './driveBinaryParser.ts';

export type TrackedSourceType =
  | 'google_doc'
  | 'google_sheet'
  | 'google_drive_other';

export interface ParsedGoogleLink {
  fileId: string;
  hintType: TrackedSourceType;
  canonicalUrl: string;
}

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  version?: string;
  headRevisionId?: string;
  size?: string;
  md5Checksum?: string;
  trashed?: boolean;
  webViewLink?: string;
  capabilities?: {
    canReadRevisions?: boolean;
  };
  lastModifyingUser?: {
    displayName?: string;
    emailAddress?: string;
  };
}

export interface RevisionInfo {
  id: string;
  modifiedTime?: string;
  lastModifyingUser?: {
    displayName?: string;
    emailAddress?: string;
  };
}

interface StoredTokenRow {
  encrypted_refresh_token: string;
  refresh_token_iv: string;
  encrypted_access_token: string | null;
  access_token_iv: string | null;
  access_token_expires_at: string | null;
}

export function parseGoogleLink(rawInput: string): ParsedGoogleLink | null {
  const input = rawInput.trim();
  if (!input) {
    return null;
  }

  if (/^[a-zA-Z0-9_-]{15,120}$/.test(input)) {
    return {
      fileId: input,
      hintType: 'google_drive_other',
      canonicalUrl: `https://drive.google.com/file/d/${input}/view`
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const isGoogleHost =
    host === 'docs.google.com' ||
    host === 'drive.google.com' ||
    host === 'sheets.google.com';

  if (!isGoogleHost) {
    return null;
  }

  const path = parsed.pathname;
  const docMatch = path.match(/\/document\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{15,120})/);
  if (docMatch) {
    return {
      fileId: docMatch[1],
      hintType: 'google_doc',
      canonicalUrl: `https://docs.google.com/document/d/${docMatch[1]}/edit`
    };
  }

  const sheetMatch = path.match(/\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{15,120})/);
  if (sheetMatch) {
    return {
      fileId: sheetMatch[1],
      hintType: 'google_sheet',
      canonicalUrl: `https://docs.google.com/spreadsheets/d/${sheetMatch[1]}/edit`
    };
  }

  const fileMatch = path.match(/\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{15,120})/);
  if (fileMatch) {
    return {
      fileId: fileMatch[1],
      hintType: 'google_drive_other',
      canonicalUrl: `https://drive.google.com/file/d/${fileMatch[1]}/view`
    };
  }

  const idParam = parsed.searchParams.get('id');
  if (idParam && /^[a-zA-Z0-9_-]{15,120}$/.test(idParam)) {
    return {
      fileId: idParam,
      hintType: 'google_drive_other',
      canonicalUrl: `https://drive.google.com/file/d/${idParam}/view`
    };
  }

  return null;
}

export function mimeToSourceType(
  mimeType: string,
  hintType: TrackedSourceType = 'google_drive_other'
): TrackedSourceType {
  const normalized = mimeType.trim().toLowerCase();
  if (normalized === 'application/vnd.google-apps.document') {
    return 'google_doc';
  }
  if (normalized === 'application/vnd.google-apps.spreadsheet') {
    return 'google_sheet';
  }
  if (normalized.length > 0) {
    return 'google_drive_other';
  }
  return hintType === 'google_doc' || hintType === 'google_sheet' ? hintType : 'google_drive_other';
}

export async function getValidGoogleAccessToken(
  adminClient: SupabaseClient,
  userId: string
): Promise<string | null> {
  const { data: rows, error } = await adminClient.rpc('get_google_tokens', {
    p_user_id: userId
  });
  if (error) {
    return null;
  }

  const row: StoredTokenRow | null = Array.isArray(rows)
    ? ((rows[0] as StoredTokenRow | undefined) ?? null)
    : ((rows as StoredTokenRow | null) ?? null);

  if (!row) {
    return null;
  }

  const nowMs = Date.now();
  const expiresMs = row.access_token_expires_at
    ? new Date(row.access_token_expires_at).getTime()
    : 0;

  if (
    row.encrypted_access_token &&
    row.access_token_iv &&
    expiresMs > nowMs + 2 * 60 * 1000
  ) {
    try {
      return await decryptSecret(row.encrypted_access_token, row.access_token_iv);
    } catch {
      // Fall through to refresh token exchange
    }
  }

  const refreshToken = await decryptSecret(row.encrypted_refresh_token, row.refresh_token_iv);
  const { clientId, clientSecret } = getGoogleOAuthConfig();

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  });

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000)
  });

  const tokenJson = (await tokenRes.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!tokenRes.ok || !tokenJson.access_token) {
    if (tokenJson.error === 'invalid_grant') {
      await adminClient
        .from('google_connections')
        .update({
          status: 'needs_reauth',
          last_error: 'Google access expired or was revoked. Please reconnect Google Drive.'
        })
        .eq('user_id', userId);
    }
    return null;
  }

  const encryptedAccess = await encryptSecret(tokenJson.access_token);
  const expiresIn =
    typeof tokenJson.expires_in === 'number' && tokenJson.expires_in > 0
      ? tokenJson.expires_in
      : 3600;
  const expiresAtIso = new Date(Date.now() + expiresIn * 1000).toISOString();

  await adminClient.rpc('upsert_google_tokens', {
    p_user_id: userId,
    p_encrypted_refresh_token: null,
    p_refresh_token_iv: null,
    p_encrypted_access_token: encryptedAccess.ciphertext,
    p_access_token_iv: encryptedAccess.iv,
    p_access_token_expires_at: expiresAtIso,
    p_encryption_key_version: 1
  });

  return tokenJson.access_token;
}

export function getGoogleApiKey(): string | null {
  const key = (Deno.env.get('GOOGLE_API_KEY') ?? '').trim();
  return key.length > 0 ? key : null;
}

export async function fetchDriveMetadata(
  fileId: string,
  auth: { accessToken?: string | null; apiKey?: string | null }
): Promise<{ status: number; data: DriveFileMetadata | null; error?: string }> {
  const params = new URLSearchParams({
    fields:
      'id,name,mimeType,modifiedTime,version,headRevisionId,size,md5Checksum,trashed,webViewLink,capabilities(canReadRevisions),lastModifyingUser(displayName,emailAddress)',
    supportsAllDrives: 'true'
  });

  const headers = new Headers();
  if (auth.accessToken) {
    headers.set('Authorization', `Bearer ${auth.accessToken}`);
  } else if (auth.apiKey) {
    params.set('key', auth.apiKey);
  } else {
    return { status: 401, data: null, error: 'No Google credentials available.' };
  }

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    { headers, signal: AbortSignal.timeout(15_000) }
  );

  if (!res.ok) {
    let msg = `Google Drive returned HTTP ${res.status}.`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson.error?.message) {
        msg = errJson.error.message;
      }
    } catch {
      // Ignore parse error
    }
    return { status: res.status, data: null, error: msg };
  }

  const data = (await res.json()) as DriveFileMetadata;
  return { status: res.status, data };
}

export async function checkRevisionsAccess(
  fileId: string,
  accessToken: string,
  capabilityHint?: boolean
): Promise<{ canRead: boolean; latestRevision: RevisionInfo | null; count: number }> {
  if (capabilityHint === false) {
    return { canRead: false, latestRevision: null, count: 0 };
  }

  const params = new URLSearchParams({
    fields: 'revisions(id,modifiedTime,lastModifyingUser(displayName,emailAddress))',
    pageSize: '20'
  });

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/revisions?${params.toString()}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15_000) }
  );

  if (!res.ok) {
    return { canRead: false, latestRevision: null, count: 0 };
  }

  const json = (await res.json()) as { revisions?: RevisionInfo[] };
  const list = Array.isArray(json.revisions) ? json.revisions : [];
  if (list.length === 0) {
    return { canRead: false, latestRevision: null, count: 0 };
  }

  return {
    canRead: true,
    latestRevision: list[list.length - 1],
    count: list.length
  };
}

interface DocParagraphElement {
  textRun?: { content?: string };
}

interface DocTableCell {
  content?: DocStructuralElement[];
}

interface DocStructuralElement {
  paragraph?: {
    paragraphStyle?: { namedStyleType?: string };
    bullet?: Record<string, unknown>;
    elements?: DocParagraphElement[];
  };
  table?: {
    tableRows?: Array<{
      tableCells?: DocTableCell[];
    }>;
  };
}

function readDocParagraphText(elements: DocParagraphElement[] | undefined): string {
  if (!Array.isArray(elements)) {
    return '';
  }
  let out = '';
  for (let i = 0; i < elements.length; i += 1) {
    const content = elements[i]?.textRun?.content;
    if (typeof content === 'string') {
      out += content;
    }
  }
  return cleanExtractedText(out).replace(/\n$/, '');
}

function readDocTableCellText(cell: DocTableCell): string {
  if (!Array.isArray(cell.content)) {
    return '';
  }
  const parts: string[] = [];
  for (let i = 0; i < cell.content.length; i += 1) {
    const el = cell.content[i];
    if (el.paragraph) {
      const txt = readDocParagraphText(el.paragraph.elements).trim();
      if (txt) {
        parts.push(txt);
      }
    }
  }
  return parts.join(' ');
}

function extractGoogleDocBlocks(elements: DocStructuralElement[] | undefined): TextBlock[] {
  if (!Array.isArray(elements)) {
    return [];
  }
  const blocks: TextBlock[] = [];
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    if (el.paragraph) {
      const text = readDocParagraphText(el.paragraph.elements);
      if (text.trim().length === 0) {
        continue;
      }
      const style = el.paragraph.paragraphStyle?.namedStyleType ?? '';
      const headingMatch = style.match(/^HEADING_([1-6])$/);
      if (headingMatch) {
        blocks.push({
          id: `h-${blocks.length}`,
          type: 'heading',
          level: Number(headingMatch[1]),
          text
        });
      } else if (style === 'TITLE') {
        blocks.push({ id: `h-${blocks.length}`, type: 'heading', level: 1, text });
      } else if (style === 'SUBTITLE') {
        blocks.push({ id: `h-${blocks.length}`, type: 'heading', level: 2, text });
      } else if (el.paragraph.bullet) {
        blocks.push({ id: `li-${blocks.length}`, type: 'list_item', text });
      } else {
        blocks.push({ id: `p-${blocks.length}`, type: 'paragraph', text });
      }
    } else if (el.table && Array.isArray(el.table.tableRows)) {
      for (let r = 0; r < el.table.tableRows.length; r += 1) {
        const row = el.table.tableRows[r];
        const cells = Array.isArray(row.tableCells) ? row.tableCells : [];
        const joined = cells.map((cell) => readDocTableCellText(cell)).join(' | ').trim();
        if (joined) {
          blocks.push({ id: `tr-${blocks.length}`, type: 'table_row', text: joined });
        }
      }
    }
  }
  return blocks;
}

export async function fetchGoogleDocSnapshot(
  fileId: string,
  title: string,
  accessToken: string | null
): Promise<FileSnapshot> {
  let apiErrorDetail = '';

  if (accessToken) {
    const res = await fetch(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(fileId)}`,
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) }
    );
    if (res.ok) {
      const json = (await res.json()) as {
        title?: string;
        inlineObjects?: Record<string, unknown>;
        positionedObjects?: Record<string, unknown>;
        body?: { content?: DocStructuralElement[] };
      };
      const blocks = extractGoogleDocBlocks(json.body?.content);
      const visual = extractGoogleDocVisualMeta(json);
      return buildTextSnapshot(json.title || title, blocks, { visual });
    }
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      apiErrorDetail = errJson.error?.message
        ? `Docs API HTTP ${res.status}: ${errJson.error.message}`
        : `Docs API HTTP ${res.status}.`;
    } catch {
      apiErrorDetail = `Docs API HTTP ${res.status}.`;
    }

    const driveExportRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text%2Fplain`,
      { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20_000) }
    );
    if (driveExportRes.ok) {
      const text = await driveExportRes.text();
      return plainTextToSnapshot(title, cleanExtractedText(text));
    }
  }

  // Public Google Docs fallback (Docs API v1 rejects API-key-only requests with 401)
  const exportRes = await fetch(
    `https://docs.google.com/document/d/${encodeURIComponent(fileId)}/export?format=txt`,
    { signal: AbortSignal.timeout(15_000) }
  );
  if (!exportRes.ok) {
    const extra = apiErrorDetail ? ` (${apiErrorDetail})` : '';
    throw new Error(`Could not read this Google Doc. Connect Google Drive or make the link viewable.${extra}`);
  }
  const text = await exportRes.text();
  if (text.trimStart().startsWith('<!DOCTYPE html') || text.trimStart().startsWith('<html')) {
    const extra = apiErrorDetail ? ` (${apiErrorDetail})` : '';
    throw new Error(`This Google Doc is not publicly readable. Connect Google Drive with access to it.${extra}`);
  }
  return plainTextToSnapshot(title, cleanExtractedText(text));
}

function columnNumberToLetter(colCount: number): string {
  let n = colCount;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
}

function quoteSheetTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

interface SheetMetaResponse {
  properties?: { title?: string };
  sheets?: Array<{
    properties?: {
      sheetId?: number;
      title?: string;
      index?: number;
      gridProperties?: {
        rowCount?: number;
        columnCount?: number;
      };
    };
    charts?: Array<{
      chartId?: number;
      spec?: {
        title?: string;
        basicChart?: { chartType?: string };
      };
    }>;
  }>;
}

interface BatchGetResponse {
  valueRanges?: Array<{
    range?: string;
    values?: unknown[][];
  }>;
}

export async function fetchGoogleSheetSnapshot(
  fileId: string,
  fallbackTitle: string,
  auth: { accessToken?: string | null; apiKey?: string | null }
): Promise<FileSnapshot> {
  const MAX_ROWS = 3000;
  const MAX_COLS = 50;
  const MAX_CELLS = 60000;

  let apiErrorDetail = '';

  if (auth.accessToken || auth.apiKey) {
    const headers = new Headers();
    const metaParams = new URLSearchParams({
      fields: 'properties.title,sheets(properties(sheetId,title,index,gridProperties(rowCount,columnCount)),charts(chartId,spec(title,basicChart(chartType))))'
    });
    if (auth.accessToken) {
      headers.set('Authorization', `Bearer ${auth.accessToken}`);
    } else if (auth.apiKey) {
      metaParams.set('key', auth.apiKey);
    }

    const metaRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(fileId)}?${metaParams.toString()}`,
      { headers, signal: AbortSignal.timeout(15_000) }
    );

    if (metaRes.ok) {
      const meta = (await metaRes.json()) as SheetMetaResponse;
      const docTitle = meta.properties?.title || fallbackTitle;
      const metaSheets = Array.isArray(meta.sheets) ? meta.sheets : [];

      let truncated = false;
      const ranges: string[] = [];
      const sheetDefs: Array<{
        sheetId: string;
        title: string;
        index: number;
        rowCount: number;
        colCount: number;
      }> = [];

      for (let i = 0; i < metaSheets.length; i += 1) {
        const props = metaSheets[i]?.properties;
        const sTitle = props?.title || `Sheet${i + 1}`;
        const rawRows = props?.gridProperties?.rowCount ?? 1000;
        const rawCols = props?.gridProperties?.columnCount ?? 26;
        const capRows = Math.max(1, Math.min(rawRows, MAX_ROWS));
        const capCols = Math.max(1, Math.min(rawCols, MAX_COLS));
        if (rawRows > MAX_ROWS || rawCols > MAX_COLS) {
          truncated = true;
        }
        ranges.push(`${quoteSheetTitle(sTitle)}!A1:${columnNumberToLetter(capCols)}${capRows}`);
        sheetDefs.push({
          sheetId: String(props?.sheetId ?? i),
          title: sTitle,
          index: props?.index ?? i,
          rowCount: rawRows,
          colCount: rawCols
        });
      }

      if (ranges.length === 0) {
        return {
          kind: 'spreadsheet',
          schemaVersion: 1,
          title: docTitle,
          sheets: []
        };
      }

      const fetchBatch = async (renderOption: 'FORMATTED_VALUE' | 'FORMULA') => {
        const params = new URLSearchParams();
        for (const r of ranges) {
          params.append('ranges', r);
        }
        params.set('valueRenderOption', renderOption);
        params.set('majorDimension', 'ROWS');
        if (!auth.accessToken && auth.apiKey) {
          params.set('key', auth.apiKey);
        }
        const batchRes = await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(fileId)}/values:batchGet?${params.toString()}`,
          { headers, signal: AbortSignal.timeout(25_000) }
        );
        if (!batchRes.ok) {
          throw new Error(`Sheets values:batchGet failed (HTTP ${batchRes.status}).`);
        }
        return (await batchRes.json()) as BatchGetResponse;
      };

      const [formattedBatch, formulaBatch] = await Promise.all([
        fetchBatch('FORMATTED_VALUE'),
        fetchBatch('FORMULA')
      ]);

      let cellTotal = 0;
      const sheets: SheetTab[] = sheetDefs.map((def, idx) => {
        const formattedRows = formattedBatch.valueRanges?.[idx]?.values ?? [];
        const formulaRows = formulaBatch.valueRanges?.[idx]?.values ?? [];
        const maxLen = Math.max(formattedRows.length, formulaRows.length);
        const rows: SheetRow[] = [];

        for (let r = 0; r < maxLen; r += 1) {
          if (cellTotal >= MAX_CELLS) {
            truncated = true;
            break;
          }
          const fRow = Array.isArray(formattedRows[r]) ? formattedRows[r] : [];
          const eqRow = Array.isArray(formulaRows[r]) ? formulaRows[r] : [];
          const cMax = Math.max(fRow.length, eqRow.length);
          const cells: SheetCell[] = [];

          for (let c = 0; c < cMax; c += 1) {
            const rawVal = fRow[c];
            const rawFormula = eqRow[c];
            const v = rawVal === null || rawVal === undefined ? '' : String(rawVal);
            const f =
              typeof rawFormula === 'string' && rawFormula.startsWith('=')
                ? rawFormula
                : undefined;

            if (v === '' && !f) {
              continue;
            }
            if (cellTotal >= MAX_CELLS) {
              truncated = true;
              break;
            }
            cells.push(f ? { c, v, f } : { c, v });
            cellTotal += 1;
          }

          if (cells.length > 0) {
            rows.push({ r, cells });
          }
        }

        return {
          sheetId: def.sheetId,
          title: def.title,
          index: def.index,
          rowCount: def.rowCount,
          colCount: def.colCount,
          rows
        };
      });

      const snapshot: FileSnapshot = {
        kind: 'spreadsheet',
        schemaVersion: 1,
        title: docTitle,
        sheets
      };
      if (truncated) {
        snapshot.truncated = true;
        snapshot.truncationNote =
          'Large spreadsheet capped at 3,000 rows / 50 columns per tab (60,000 non-empty cells total).';
      }
      let gridSheets:
        | Array<{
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
        | undefined;
      try {
        const fmtParams = new URLSearchParams();
        for (const def of sheetDefs.slice(0, 5)) {
          const rCap = Math.max(1, Math.min(def.rowCount, 100));
          const cCap = Math.max(1, Math.min(def.colCount, 26));
          fmtParams.append('ranges', `${quoteSheetTitle(def.title)}!A1:${columnNumberToLetter(cCap)}${rCap}`);
        }
        fmtParams.set(
          'fields',
          'sheets(properties(title),data(columnMetadata(pixelSize),rowMetadata(pixelSize),rowData(values(effectiveFormat(textFormat(bold,italic,underline,strikethrough,fontFamily,fontSize,foregroundColor),backgroundColor,horizontalAlignment,verticalAlignment)))))'
        );
        if (!auth.accessToken && auth.apiKey) {
          fmtParams.set('key', auth.apiKey);
        }
        const fmtRes = await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(fileId)}?${fmtParams.toString()}`,
          { headers, signal: AbortSignal.timeout(12_000) }
        );
        if (fmtRes.ok) {
          const fmtJson = (await fmtRes.json()) as { sheets?: typeof gridSheets };
          gridSheets = fmtJson.sheets;
        }
      } catch {
        // Non-fatal: values and formulas remain valid even if formatting fetch times out
      }
      const visual = extractGoogleSheetVisualMeta(metaSheets, gridSheets);
      if (visual) {
        snapshot.visual = visual;
      }
      return snapshot;
    } else {
      try {
        const errJson = (await metaRes.json()) as { error?: { message?: string } };
        apiErrorDetail = errJson.error?.message
          ? `Sheets API HTTP ${metaRes.status}: ${errJson.error.message}`
          : `Sheets API HTTP ${metaRes.status}.`;
      } catch {
        apiErrorDetail = `Sheets API HTTP ${metaRes.status}.`;
      }
    }
  }

  if (auth.accessToken) {
    const driveCsvRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text%2Fcsv`,
      { headers: { Authorization: `Bearer ${auth.accessToken}` }, signal: AbortSignal.timeout(20_000) }
    );
    if (driveCsvRes.ok) {
      const csvText = await driveCsvRes.text();
      const snap = csvToSpreadsheetSnapshot(fallbackTitle, csvText, 'Sheet1');
      snap.truncated = true;
      snap.truncationNote = apiErrorDetail
        ? `Read via Drive CSV export (first tab, values only). ${apiErrorDetail}`
        : 'Read via Drive CSV export (first tab, values only). Enable Google Sheets API for all tabs and formulas.';
      return snap;
    }
  }

  // Fallback for public Sheets when GOOGLE_API_KEY is not configured yet
  const csvRes = await fetch(
    `https://docs.google.com/spreadsheets/d/${encodeURIComponent(fileId)}/export?format=csv`,
    { signal: AbortSignal.timeout(15_000) }
  );
  if (!csvRes.ok) {
    const extra = apiErrorDetail ? ` (${apiErrorDetail})` : '';
    throw new Error(`Could not read this Google Sheet. Connect Google Drive or make the link viewable.${extra}`);
  }
  const csvText = await csvRes.text();
  if (csvText.trimStart().startsWith('<!DOCTYPE html') || csvText.trimStart().startsWith('<html')) {
    const extra = apiErrorDetail ? ` (${apiErrorDetail})` : '';
    throw new Error(`This Google Sheet is not publicly readable. Connect Google Drive with access to it.${extra}`);
  }
  const snap = csvToSpreadsheetSnapshot(fallbackTitle, csvText, 'Sheet1');
  snap.truncated = true;
  snap.truncationNote =
    'Read via public CSV fallback (first tab, values only). Connect Google Drive or add a Google API Key for all tabs and formulas.';
  return snap;
}

function buildMetadataFallbackSnapshot(
  meta: DriveFileMetadata,
  note: string
): FileSnapshot {
  return buildTextSnapshot(
    meta.name,
    [
      {
        id: 'meta-0',
        type: 'paragraph',
        text: `Drive file tracked: ${meta.name} (${meta.mimeType})`
      },
      {
        id: 'meta-1',
        type: 'paragraph',
        text: `Size: ${meta.size ?? 'unknown'} bytes | Modified: ${meta.modifiedTime ?? 'unknown'} | Checksum: ${meta.md5Checksum ?? 'n/a'}`
      }
    ],
    { note }
  );
}

export async function fetchDriveBinaryTextFallback(
  fileId: string,
  meta: DriveFileMetadata,
  accessToken: string | null,
  apiKey: string | null
): Promise<FileSnapshot> {
  const mime = meta.mimeType.trim().toLowerCase();
  const lowerName = meta.name.toLowerCase();

  const isPlain = mime === 'text/plain' || lowerName.endsWith('.txt');
  const isCsv = mime === 'text/csv' || lowerName.endsWith('.csv');
  const isDocx =
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx');
  const isXlsx =
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    lowerName.endsWith('.xlsx');
  const isPdf = mime === 'application/pdf' || lowerName.endsWith('.pdf');

  const isSupported = isPlain || isCsv || isDocx || isXlsx || isPdf;
  const maxBytes = isDocx || isXlsx ? 15 * 1024 * 1024 : 10 * 1024 * 1024;
  const declaredSize = meta.size ? Number(meta.size) : 0;

  if (!isSupported) {
    return buildMetadataFallbackSnapshot(
      meta,
      'This Drive file type tracks metadata updates automatically. Upload a .docx, .xlsx, .csv, .pdf, or .txt copy for full content diffs.'
    );
  }

  if (!accessToken && !apiKey) {
    return buildMetadataFallbackSnapshot(
      meta,
      'Connect Google Drive in Settings to read full file contents for diffing.'
    );
  }

  if (declaredSize > maxBytes) {
    const mbCap = Math.round(maxBytes / (1024 * 1024));
    return buildMetadataFallbackSnapshot(
      meta,
      `File exceeds the ${mbCap} MB limit for automatic Drive content diffing; tracking metadata updates instead.`
    );
  }

  const params = new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' });
  const headers = new Headers();
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  } else if (apiKey) {
    params.set('key', apiKey);
  }

  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?${params.toString()}`,
    { headers, signal: AbortSignal.timeout(25_000) }
  );

  if (!res.ok) {
    return buildMetadataFallbackSnapshot(
      meta,
      `Could not download file contents from Drive (HTTP ${res.status}); tracking metadata updates instead.`
    );
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > maxBytes) {
    const mbCap = Math.round(maxBytes / (1024 * 1024));
    return buildMetadataFallbackSnapshot(
      meta,
      `Downloaded file exceeds the ${mbCap} MB limit for automatic content diffing; tracking metadata updates instead.`
    );
  }

  try {
    if (isCsv) {
      return csvToSpreadsheetSnapshot(meta.name, cleanExtractedText(new TextDecoder().decode(bytes)));
    }
    if (isPlain) {
      return plainTextToSnapshot(meta.name, cleanExtractedText(new TextDecoder().decode(bytes)));
    }
    if (isDocx) {
      return parseDocxSnapshot(bytes, meta.name);
    }
    if (isXlsx) {
      return parseXlsxSnapshot(bytes, meta.name);
    }
    if (isPdf) {
      return await parsePdfSnapshot(bytes, meta.name);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to parse file contents.';
    return buildMetadataFallbackSnapshot(
      meta,
      `Content extraction unavailable (${msg.slice(0, 140)}); tracking metadata updates instead.`
    );
  }

  return buildMetadataFallbackSnapshot(meta, 'Tracking metadata updates for this Drive file.');
}
