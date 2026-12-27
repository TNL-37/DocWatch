import type {
  AccessMode,
  FileStatus,
  TrackedSourceType,
  UploadSourceType,
  VersionOrigin
} from '../types/files';

export const MAX_UPLOAD_BYTES = 52428800; // Exact 50 MB bucket limit
export const MAX_SHEET_ROWS = 3000;
export const MAX_SHEET_COLS = 50;
export const MAX_SHEET_CELLS = 60000;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 2 : 1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function columnIndexToLetter(colIndex: number): string {
  let n = colIndex + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || 'A';
}

export function sourceTypeLabel(sourceType: TrackedSourceType): string {
  switch (sourceType) {
    case 'google_doc':
      return 'Google Doc';
    case 'google_sheet':
      return 'Google Sheet';
    case 'google_drive_other':
      return 'Drive File';
    case 'upload_docx':
      return 'Word (.docx)';
    case 'upload_xlsx':
      return 'Excel (.xlsx)';
    case 'upload_csv':
      return 'CSV';
    case 'upload_pdf':
      return 'PDF';
    case 'upload_txt':
      return 'Text (.txt)';
  }
}

export function mimeLabel(mimeType: string): string {
  if (mimeType === 'application/vnd.google-apps.document') {
    return 'Google Doc';
  }
  if (mimeType === 'application/vnd.google-apps.spreadsheet') {
    return 'Google Sheet';
  }
  if (mimeType === 'application/pdf') {
    return 'PDF';
  }
  if (mimeType === 'text/plain') {
    return 'Text';
  }
  if (mimeType === 'text/csv') {
    return 'CSV';
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return 'Word (.docx)';
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return 'Excel (.xlsx)';
  }
  return 'Drive File';
}

export function accessModeLabel(mode: AccessMode): string {
  switch (mode) {
    case 'oauth_drive':
      return 'Live Drive link';
    case 'public_link':
      return 'Public link';
    case 'uploaded':
      return 'Uploaded file';
  }
}

export function fileStatusLabel(status: FileStatus): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'paused':
      return 'Paused';
    case 'access_lost':
      return 'Access lost';
    case 'error':
      return 'Needs attention';
  }
}

export function versionOriginLabel(origin: VersionOrigin): string {
  switch (origin) {
    case 'initial_import':
      return 'Initial baseline';
    case 'google_revision_import':
      return 'Google revision';
    case 'webhook':
      return 'Live Drive alert';
    case 'live_poll':
      return 'Live check';
    case 'user_upload':
      return 'User upload';
  }
}

export interface DetectedUploadType {
  sourceType: UploadSourceType;
  mimeType: string;
  extension: string;
}

export function detectUploadFileType(file: File): DetectedUploadType | null {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.docx')) {
    return {
      sourceType: 'upload_docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      extension: '.docx'
    };
  }
  if (lowerName.endsWith('.xlsx')) {
    return {
      sourceType: 'upload_xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      extension: '.xlsx'
    };
  }
  if (lowerName.endsWith('.csv')) {
    return {
      sourceType: 'upload_csv',
      mimeType: 'text/csv',
      extension: '.csv'
    };
  }
  if (lowerName.endsWith('.pdf')) {
    return {
      sourceType: 'upload_pdf',
      mimeType: 'application/pdf',
      extension: '.pdf'
    };
  }
  if (lowerName.endsWith('.txt')) {
    return {
      sourceType: 'upload_txt',
      mimeType: 'text/plain',
      extension: '.txt'
    };
  }

  switch (file.type) {
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      return { sourceType: 'upload_docx', mimeType: file.type, extension: '.docx' };
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      return { sourceType: 'upload_xlsx', mimeType: file.type, extension: '.xlsx' };
    case 'text/csv':
      return { sourceType: 'upload_csv', mimeType: 'text/csv', extension: '.csv' };
    case 'application/pdf':
      return { sourceType: 'upload_pdf', mimeType: 'application/pdf', extension: '.pdf' };
    case 'text/plain':
      return { sourceType: 'upload_txt', mimeType: 'text/plain', extension: '.txt' };
    default:
      return null;
  }
}

export function stripExtension(filename: string): string {
  const cleaned = filename.trim();
  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx <= 0) {
    return cleaned || 'Untitled file';
  }
  return cleaned.slice(0, dotIdx).trim() || cleaned;
}

export function sanitizeStorageFileName(filename: string): string {
  const cleaned = filename
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+/, '');
  return (cleaned || 'file').slice(0, 120);
}
