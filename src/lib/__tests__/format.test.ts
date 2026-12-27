import { describe, expect, it } from 'vitest';
import {
  accessModeLabel,
  columnIndexToLetter,
  detectUploadFileType,
  fileStatusLabel,
  formatBytes,
  MAX_SHEET_CELLS,
  MAX_SHEET_COLS,
  MAX_SHEET_ROWS,
  MAX_UPLOAD_BYTES,
  mimeLabel,
  sanitizeStorageFileName,
  sourceTypeLabel,
  stripExtension,
  versionOriginLabel
} from '../format';

describe('format constants', () => {
  it('matches documented limits', () => {
    expect(MAX_UPLOAD_BYTES).toBe(52428800);
    expect(MAX_SHEET_ROWS).toBe(3000);
    expect(MAX_SHEET_COLS).toBe(50);
    expect(MAX_SHEET_CELLS).toBe(60000);
  });
});

describe('formatBytes', () => {
  it('formats zero, negative, and non-finite inputs as 0 B', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  });

  it('formats bytes, KB, MB, and GB across precision tiers', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(15 * 1024)).toBe('15 KB');
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.50 MB');
    expect(formatBytes(12.3 * 1024 * 1024)).toBe('12.3 MB');
    expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.00 GB');
  });
});

describe('columnIndexToLetter', () => {
  it('converts zero-based indices to Excel column letters', () => {
    expect(columnIndexToLetter(0)).toBe('A');
    expect(columnIndexToLetter(25)).toBe('Z');
    expect(columnIndexToLetter(26)).toBe('AA');
    expect(columnIndexToLetter(51)).toBe('AZ');
    expect(columnIndexToLetter(701)).toBe('ZZ');
    expect(columnIndexToLetter(702)).toBe('AAA');
    expect(columnIndexToLetter(-1)).toBe('A');
  });
});

describe('label helpers', () => {
  it('maps every TrackedSourceType', () => {
    expect(sourceTypeLabel('google_doc')).toBe('Google Doc');
    expect(sourceTypeLabel('google_sheet')).toBe('Google Sheet');
    expect(sourceTypeLabel('google_drive_other')).toBe('Drive File');
    expect(sourceTypeLabel('upload_docx')).toBe('Word (.docx)');
    expect(sourceTypeLabel('upload_xlsx')).toBe('Excel (.xlsx)');
    expect(sourceTypeLabel('upload_csv')).toBe('CSV');
    expect(sourceTypeLabel('upload_pdf')).toBe('PDF');
    expect(sourceTypeLabel('upload_txt')).toBe('Text (.txt)');
  });

  it('maps known MIME types and falls back for unknown types', () => {
    expect(mimeLabel('application/vnd.google-apps.document')).toBe('Google Doc');
    expect(mimeLabel('application/vnd.google-apps.spreadsheet')).toBe('Google Sheet');
    expect(mimeLabel('application/pdf')).toBe('PDF');
    expect(mimeLabel('text/plain')).toBe('Text');
    expect(mimeLabel('text/csv')).toBe('CSV');
    expect(
      mimeLabel('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    ).toBe('Word (.docx)');
    expect(
      mimeLabel('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    ).toBe('Excel (.xlsx)');
    expect(mimeLabel('application/octet-stream')).toBe('Drive File');
  });

  it('maps access modes, statuses, and version origins', () => {
    expect(accessModeLabel('oauth_drive')).toBe('Google Drive');
    expect(accessModeLabel('public_link')).toBe('Public link');
    expect(accessModeLabel('uploaded')).toBe('Uploaded');

    expect(fileStatusLabel('active')).toBe('Active');
    expect(fileStatusLabel('paused')).toBe('Paused');
    expect(fileStatusLabel('access_lost')).toBe('Access lost');
    expect(fileStatusLabel('error')).toBe('Needs attention');

    expect(versionOriginLabel('initial_import')).toBe('First snapshot');
    expect(versionOriginLabel('google_revision_import')).toBe('Google revision');
    expect(versionOriginLabel('webhook')).toBe('Auto-detected');
    expect(versionOriginLabel('live_poll')).toBe('Auto-check');
    expect(versionOriginLabel('user_upload')).toBe('Manual upload');
  });
});

describe('detectUploadFileType', () => {
  it('detects supported extensions case-insensitively', () => {
    expect(detectUploadFileType(new File(['a'], 'notes.DOCX'))?.sourceType).toBe('upload_docx');
    expect(detectUploadFileType(new File(['a'], 'sheet.xlsx'))?.sourceType).toBe('upload_xlsx');
    expect(detectUploadFileType(new File(['a'], 'data.csv'))?.sourceType).toBe('upload_csv');
    expect(detectUploadFileType(new File(['a'], 'doc.PDF'))?.sourceType).toBe('upload_pdf');
    expect(detectUploadFileType(new File(['a'], 'log.txt'))?.sourceType).toBe('upload_txt');
  });

  it('falls back to MIME type when filename has no extension', () => {
    expect(
      detectUploadFileType(
        new File(['a'], 'word', {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        })
      )?.sourceType
    ).toBe('upload_docx');
    expect(
      detectUploadFileType(
        new File(['a'], 'book', {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        })
      )?.sourceType
    ).toBe('upload_xlsx');
    expect(detectUploadFileType(new File(['a'], 'table', { type: 'text/csv' }))?.sourceType).toBe(
      'upload_csv'
    );
    expect(
      detectUploadFileType(new File(['a'], 'scan', { type: 'application/pdf' }))?.sourceType
    ).toBe('upload_pdf');
    expect(detectUploadFileType(new File(['a'], 'readme', { type: 'text/plain' }))?.sourceType).toBe(
      'upload_txt'
    );
  });

  it('returns null for unsupported files', () => {
    expect(
      detectUploadFileType(new File(['a'], 'app.exe', { type: 'application/octet-stream' }))
    ).toBeNull();
  });
});

describe('filename helpers', () => {
  it('strips only the final extension when present', () => {
    expect(stripExtension('Report.Q4.pdf')).toBe('Report.Q4');
    expect(stripExtension('README')).toBe('README');
    expect(stripExtension('.env')).toBe('.env');
    expect(stripExtension('   ')).toBe('Untitled file');
  });

  it('sanitizes storage object filenames safely', () => {
    expect(sanitizeStorageFileName('My Report (v2)!.pdf')).toBe('My_Report_v2_.pdf');
    expect(sanitizeStorageFileName('...__weird___name.txt')).toBe('weird_name.txt');
    expect(sanitizeStorageFileName('...')).toBe('file');
    expect(sanitizeStorageFileName(`${'a'.repeat(150)}.txt`).length).toBeLessThanOrEqual(120);
  });
});
