import { FileSpreadsheet, FileText, FolderOpen } from 'lucide-react';
import type { TrackedSourceType } from '../types/files';

interface SourceIconProps {
  sourceType?: TrackedSourceType;
  mimeType?: string;
  size?: 'sm' | 'md';
}

function resolveKind(sourceType?: TrackedSourceType, mimeType?: string): 'doc' | 'sheet' | 'pdf' | 'text' {
  if (sourceType === 'google_doc' || sourceType === 'upload_docx') {
    return 'doc';
  }
  if (sourceType === 'google_sheet' || sourceType === 'upload_xlsx' || sourceType === 'upload_csv') {
    return 'sheet';
  }
  if (sourceType === 'upload_pdf') {
    return 'pdf';
  }
  if (sourceType === 'upload_txt') {
    return 'text';
  }
  if (
    mimeType === 'application/vnd.google-apps.document' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'doc';
  }
  if (
    mimeType === 'application/vnd.google-apps.spreadsheet' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mimeType === 'text/csv'
  ) {
    return 'sheet';
  }
  if (mimeType === 'application/pdf') {
    return 'pdf';
  }
  return 'text';
}

export function SourceIcon({ sourceType, mimeType, size = 'md' }: SourceIconProps) {
  const kind = resolveKind(sourceType, mimeType);
  const px = size === 'sm' ? 12 : 16;
  const cls = size === 'sm' ? 'dw-source-chip dw-source-chip-sm' : 'dw-source-chip';

  if (kind === 'sheet') {
    return (
      <span className={`${cls} dw-tone-sheet`} aria-hidden="true">
        <FileSpreadsheet size={px} />
      </span>
    );
  }
  if (kind === 'doc') {
    return (
      <span className={`${cls} dw-tone-doc`} aria-hidden="true">
        <FileText size={px} />
      </span>
    );
  }
  if (kind === 'pdf') {
    return (
      <span className={`${cls} dw-tone-pdf`} aria-hidden="true">
        <FileText size={px} />
      </span>
    );
  }
  return (
    <span className={`${cls} dw-tone-text`} aria-hidden="true">
      <FolderOpen size={px} />
    </span>
  );
}
