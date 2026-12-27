export type TrackedSourceType =
  | 'google_doc'
  | 'google_sheet'
  | 'google_drive_other'
  | 'upload_docx'
  | 'upload_xlsx'
  | 'upload_csv'
  | 'upload_pdf'
  | 'upload_txt';

export type UploadSourceType =
  | 'upload_docx'
  | 'upload_xlsx'
  | 'upload_csv'
  | 'upload_pdf'
  | 'upload_txt';

export type AccessMode = 'oauth_drive' | 'public_link' | 'uploaded';
export type FileStatus = 'active' | 'paused' | 'access_lost' | 'error';
export type ChangeType =
  | 'initial'
  | 'added'
  | 'removed'
  | 'edited'
  | 'mixed'
  | 'structure'
  | 'metadata';
export type AiStatus = 'pending' | 'batched' | 'completed' | 'skipped' | 'failed';
export type VersionOrigin =
  | 'initial_import'
  | 'google_revision_import'
  | 'webhook'
  | 'live_poll'
  | 'user_upload';

export interface TrackedFile {
  id: string;
  user_id: string;
  source_type: TrackedSourceType;
  access_mode: AccessMode;
  google_file_id: string | null;
  source_url: string | null;
  title: string;
  mime_type: string | null;
  status: FileStatus;
  can_read_revisions: boolean | null;
  history_started_at: string;
  latest_version_number: number;
  latest_raw_storage_path: string | null;
  latest_raw_size_bytes: number;
  total_compressed_bytes: number;
  last_revision_id: string | null;
  last_content_hash: string | null;
  last_remote_modified_at: string | null;
  last_checked_at: string | null;
  last_synced_at: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserTab {
  user_id: string;
  file_id: string;
  position: number;
  is_active: boolean;
  opened_at: string;
}

export interface FileVersion {
  id: string;
  file_id: string;
  user_id: string;
  version_number: number;
  origin: VersionOrigin;
  google_revision_id: string | null;
  snapshot_storage_path: string | null;
  snapshot_compressed_bytes: number;
  snapshot_uncompressed_bytes: number;
  raw_upload_storage_path: string | null;
  raw_upload_size_bytes: number;
  content_hash: string;
  author_name: string | null;
  author_email: string | null;
  source_modified_at: string | null;
  detected_at: string;
  is_imported_history: boolean;
}

export interface FileChange {
  id: string;
  file_id: string;
  user_id: string;
  from_version_id: string | null;
  to_version_id: string;
  change_type: ChangeType;
  diff_json: Record<string, unknown>;
  diff_storage_path: string | null;
  diff_stats: Record<string, unknown>;
  author_name: string | null;
  author_email: string | null;
  ai_batch_id: string | null;
  ai_summary: string | null;
  ai_status: AiStatus;
  ai_model: string | null;
  ai_error: string | null;
  changed_at: string;
  detected_at: string;
}

export interface StorageUsage {
  storage_bytes: number;
  storage_objects_bytes: number;
  raw_latest_bytes: number;
  compressed_snapshots_bytes: number;
  db_bytes_estimate: number;
  file_count: number;
  version_count: number;
  storage_limit_bytes: number;
  db_limit_bytes: number;
  warning_threshold: number;
}

export interface DriveBrowseItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  size: number | null;
  webViewLink: string | null;
  owner: string | null;
  canReadRevisions: boolean | null;
  alreadyTracked: boolean;
}

export interface DriveBrowseResponse {
  files: DriveBrowseItem[];
  nextPageToken: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseSourceType(value: unknown): TrackedSourceType {
  switch (value) {
    case 'google_doc':
    case 'google_sheet':
    case 'google_drive_other':
    case 'upload_docx':
    case 'upload_xlsx':
    case 'upload_csv':
    case 'upload_pdf':
    case 'upload_txt':
      return value;
    default:
      return 'google_drive_other';
  }
}

function parseAccessMode(value: unknown): AccessMode {
  if (value === 'oauth_drive' || value === 'public_link' || value === 'uploaded') {
    return value;
  }
  return 'uploaded';
}

function parseFileStatus(value: unknown): FileStatus {
  if (value === 'active' || value === 'paused' || value === 'access_lost' || value === 'error') {
    return value;
  }
  return 'active';
}

function parseChangeType(value: unknown): ChangeType {
  switch (value) {
    case 'initial':
    case 'added':
    case 'removed':
    case 'edited':
    case 'mixed':
    case 'structure':
    case 'metadata':
      return value;
    default:
      return 'edited';
  }
}

function parseAiStatus(value: unknown): AiStatus {
  switch (value) {
    case 'pending':
    case 'batched':
    case 'completed':
    case 'skipped':
    case 'failed':
      return value;
    default:
      return 'pending';
  }
}

function parseVersionOrigin(value: unknown): VersionOrigin {
  switch (value) {
    case 'initial_import':
    case 'google_revision_import':
    case 'webhook':
    case 'live_poll':
    case 'user_upload':
      return value;
    default:
      return 'user_upload';
  }
}

export function parseTrackedFile(raw: unknown): TrackedFile | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.user_id !== 'string') {
    return null;
  }
  return {
    id: raw.id,
    user_id: raw.user_id,
    source_type: parseSourceType(raw.source_type),
    access_mode: parseAccessMode(raw.access_mode),
    google_file_id: strOrNull(raw.google_file_id),
    source_url: strOrNull(raw.source_url),
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'Untitled file',
    mime_type: strOrNull(raw.mime_type),
    status: parseFileStatus(raw.status),
    can_read_revisions: typeof raw.can_read_revisions === 'boolean' ? raw.can_read_revisions : null,
    history_started_at: typeof raw.history_started_at === 'string' ? raw.history_started_at : '',
    latest_version_number: num(raw.latest_version_number, 0),
    latest_raw_storage_path: strOrNull(raw.latest_raw_storage_path),
    latest_raw_size_bytes: num(raw.latest_raw_size_bytes, 0),
    total_compressed_bytes: num(raw.total_compressed_bytes, 0),
    last_revision_id: strOrNull(raw.last_revision_id),
    last_content_hash: strOrNull(raw.last_content_hash),
    last_remote_modified_at: strOrNull(raw.last_remote_modified_at),
    last_checked_at: strOrNull(raw.last_checked_at),
    last_synced_at: strOrNull(raw.last_synced_at),
    error_message: strOrNull(raw.error_message),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : ''
  };
}

export function parseUserTab(raw: unknown): UserTab | null {
  if (!isRecord(raw) || typeof raw.user_id !== 'string' || typeof raw.file_id !== 'string') {
    return null;
  }
  return {
    user_id: raw.user_id,
    file_id: raw.file_id,
    position: num(raw.position, 0),
    is_active: raw.is_active === true,
    opened_at: typeof raw.opened_at === 'string' ? raw.opened_at : ''
  };
}

export function parseFileVersion(raw: unknown): FileVersion | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.file_id !== 'string') {
    return null;
  }
  return {
    id: raw.id,
    file_id: raw.file_id,
    user_id: typeof raw.user_id === 'string' ? raw.user_id : '',
    version_number: num(raw.version_number, 1),
    origin: parseVersionOrigin(raw.origin),
    google_revision_id: strOrNull(raw.google_revision_id),
    snapshot_storage_path: strOrNull(raw.snapshot_storage_path),
    snapshot_compressed_bytes: num(raw.snapshot_compressed_bytes, 0),
    snapshot_uncompressed_bytes: num(raw.snapshot_uncompressed_bytes, 0),
    raw_upload_storage_path: strOrNull(raw.raw_upload_storage_path),
    raw_upload_size_bytes: num(raw.raw_upload_size_bytes, 0),
    content_hash: typeof raw.content_hash === 'string' ? raw.content_hash : '',
    author_name: strOrNull(raw.author_name),
    author_email: strOrNull(raw.author_email),
    source_modified_at: strOrNull(raw.source_modified_at),
    detected_at: typeof raw.detected_at === 'string' ? raw.detected_at : '',
    is_imported_history: raw.is_imported_history === true
  };
}

export function parseFileChange(raw: unknown): FileChange | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.file_id !== 'string') {
    return null;
  }
  return {
    id: raw.id,
    file_id: raw.file_id,
    user_id: typeof raw.user_id === 'string' ? raw.user_id : '',
    from_version_id: strOrNull(raw.from_version_id),
    to_version_id: typeof raw.to_version_id === 'string' ? raw.to_version_id : '',
    change_type: parseChangeType(raw.change_type),
    diff_json: isRecord(raw.diff_json) ? raw.diff_json : {},
    diff_storage_path: strOrNull(raw.diff_storage_path),
    diff_stats: isRecord(raw.diff_stats) ? raw.diff_stats : {},
    author_name: strOrNull(raw.author_name),
    author_email: strOrNull(raw.author_email),
    ai_batch_id: strOrNull(raw.ai_batch_id),
    ai_summary: strOrNull(raw.ai_summary),
    ai_status: parseAiStatus(raw.ai_status),
    ai_model: strOrNull(raw.ai_model),
    ai_error: strOrNull(raw.ai_error),
    changed_at: typeof raw.changed_at === 'string' ? raw.changed_at : '',
    detected_at: typeof raw.detected_at === 'string' ? raw.detected_at : ''
  };
}

export function parseStorageUsage(raw: unknown): StorageUsage | null {
  if (!isRecord(raw)) {
    return null;
  }
  return {
    storage_bytes: num(raw.storage_bytes, 0),
    storage_objects_bytes: num(raw.storage_objects_bytes, 0),
    raw_latest_bytes: num(raw.raw_latest_bytes, 0),
    compressed_snapshots_bytes: num(raw.compressed_snapshots_bytes, 0),
    db_bytes_estimate: num(raw.db_bytes_estimate, 0),
    file_count: num(raw.file_count, 0),
    version_count: num(raw.version_count, 0),
    storage_limit_bytes: num(raw.storage_limit_bytes, 1073741824),
    db_limit_bytes: num(raw.db_limit_bytes, 524288000),
    warning_threshold: num(raw.warning_threshold, 0.8)
  };
}
