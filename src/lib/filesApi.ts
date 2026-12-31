import type {
  DriveBrowseItem,
  DriveBrowseResponse,
  FileChange,
  FileVersion,
  StorageUsage,
  TrackedFile,
  UploadSourceType,
  UserTab
} from '../types/files';
import {
  parseFileChange,
  parseFileVersion,
  parseStorageUsage,
  parseTrackedFile,
  parseUserTab
} from '../types/files';
import type { FileSnapshot } from '../types/snapshot';
import { decompressSnapshot } from './fileParser';
import { supabase } from './supabase';

async function extractEdgeError(error: unknown, data: unknown): Promise<string> {
  if (typeof data === 'object' && data !== null && 'error' in data) {
    const candidate = (data as { error: unknown }).error;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate;
    }
  }
  if (typeof error === 'object' && error !== null && 'context' in error) {
    const ctx = (error as { context: unknown }).context;
    if (ctx instanceof Response) {
      try {
        const rawText = await ctx.clone().text();
        if (rawText.trim()) {
          try {
            const parsed: unknown = JSON.parse(rawText);
            if (typeof parsed === 'object' && parsed !== null) {
              const obj = parsed as { error?: unknown; message?: unknown; msg?: unknown };
              const msg = obj.error ?? obj.message ?? obj.msg;
              if (typeof msg === 'string' && msg.trim()) {
                return msg;
              }
            }
          } catch {
            // Non-JSON error body
          }
          return `HTTP ${ctx.status}: ${rawText.slice(0, 240)}`;
        }
        return `HTTP ${ctx.status}: ${ctx.statusText || 'Edge Function error'}`;
      } catch {
        // Ignore body read failure
      }
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Request failed. Please try again.';
}

export async function browseDriveFiles(params: {
  query?: string;
  pageToken?: string | null;
  scope?: 'all' | 'my_drive' | 'shared';
}): Promise<DriveBrowseResponse> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('drive-browse', {
    body: {
      query: params.query ?? '',
      pageToken: params.pageToken ?? undefined,
      scope: params.scope ?? 'all'
    }
  });
  if (error || typeof data !== 'object' || data === null) {
    throw new Error(await extractEdgeError(error, data));
  }
  const obj = data as { files?: unknown; nextPageToken?: unknown };
  const files: DriveBrowseItem[] = Array.isArray(obj.files)
    ? obj.files
        .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        .map((item) => ({
          id: typeof item.id === 'string' ? item.id : '',
          name: typeof item.name === 'string' ? item.name : 'Untitled',
          mimeType: typeof item.mimeType === 'string' ? item.mimeType : '',
          modifiedTime: typeof item.modifiedTime === 'string' ? item.modifiedTime : null,
          size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : null,
          webViewLink: typeof item.webViewLink === 'string' ? item.webViewLink : null,
          owner: typeof item.owner === 'string' ? item.owner : null,
          canReadRevisions:
            typeof item.canReadRevisions === 'boolean' ? item.canReadRevisions : null,
          alreadyTracked: item.alreadyTracked === true
        }))
        .filter((item) => item.id.length > 0)
    : [];

  return {
    files,
    nextPageToken: typeof obj.nextPageToken === 'string' ? obj.nextPageToken : null
  };
}

export async function addGoogleLink(url: string): Promise<{
  file: TrackedFile;
  alreadyTracked: boolean;
}> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('files-add-link', {
    body: { url }
  });
  if (error || typeof data !== 'object' || data === null || !('file' in data)) {
    throw new Error(await extractEdgeError(error, data));
  }
  const obj = data as { file: unknown; alreadyTracked?: unknown };
  const parsed = parseTrackedFile(obj.file);
  if (!parsed) {
    throw new Error('Server returned an invalid file record.');
  }
  return { file: parsed, alreadyTracked: obj.alreadyTracked === true };
}

export async function commitUploadedFile(params: {
  fileId: string;
  isNew: boolean;
  title: string;
  sourceType: UploadSourceType;
  mimeType: string;
  rawStoragePath: string;
  snapshotStoragePath: string;
  snapshotUncompressedBytes: number;
  contentHash: string;
  isScannedPdf: boolean;
  pageCount: number | null;
}): Promise<{
  status: 'created' | 'updated' | 'unchanged';
  file: TrackedFile;
  message?: string;
}> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('files-upload-commit', {
    body: params
  });
  if (error || typeof data !== 'object' || data === null || !('file' in data)) {
    throw new Error(await extractEdgeError(error, data));
  }
  const obj = data as { status?: unknown; file: unknown; message?: unknown };
  const parsed = parseTrackedFile(obj.file);
  if (!parsed) {
    throw new Error('Server returned an invalid file record.');
  }
  const status =
    obj.status === 'updated' || obj.status === 'unchanged' ? obj.status : 'created';
  return {
    status,
    file: parsed,
    message: typeof obj.message === 'string' ? obj.message : undefined
  };
}

export async function removeTrackedFile(fileId: string): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('files-remove', {
    body: { fileId }
  });
  if (error) {
    throw new Error(await extractEdgeError(error, data));
  }
}

export async function listTrackedFiles(userId: string): Promise<TrackedFile[]> {
  if (!supabase) {
    return [];
  }
  const { data, error } = await supabase
    .from('tracked_files')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }
  return (Array.isArray(data) ? data : [])
    .map(parseTrackedFile)
    .filter((item): item is TrackedFile => item !== null);
}

export async function listUserTabs(userId: string): Promise<UserTab[]> {
  if (!supabase) {
    return [];
  }
  const { data, error } = await supabase
    .from('user_tabs')
    .select('user_id, file_id, position, is_active, opened_at')
    .eq('user_id', userId)
    .order('position', { ascending: true });

  if (error) {
    throw new Error(error.message);
  }
  return (Array.isArray(data) ? data : [])
    .map(parseUserTab)
    .filter((item): item is UserTab => item !== null);
}

export async function activateOrOpenTab(
  userId: string,
  fileId: string,
  existingTabs: UserTab[]
): Promise<void> {
  if (!supabase) {
    return;
  }
  await supabase
    .from('user_tabs')
    .update({ is_active: false })
    .eq('user_id', userId)
    .eq('is_active', true);

  const alreadyOpen = existingTabs.some((tab) => tab.file_id === fileId);
  if (alreadyOpen) {
    await supabase
      .from('user_tabs')
      .update({ is_active: true })
      .eq('user_id', userId)
      .eq('file_id', fileId);
    return;
  }

  let maxPos = -1;
  for (const tab of existingTabs) {
    if (tab.position > maxPos) {
      maxPos = tab.position;
    }
  }
  await supabase.from('user_tabs').insert({
    user_id: userId,
    file_id: fileId,
    position: maxPos + 1,
    is_active: true
  });
}

export async function closeUserTab(
  userId: string,
  fileId: string,
  fallbackActiveFileId: string | null
): Promise<void> {
  if (!supabase) {
    return;
  }
  await supabase
    .from('user_tabs')
    .delete()
    .eq('user_id', userId)
    .eq('file_id', fileId);

  if (fallbackActiveFileId) {
    await supabase
      .from('user_tabs')
      .update({ is_active: true })
      .eq('user_id', userId)
      .eq('file_id', fallbackActiveFileId);
  }
}

export async function listFileVersions(userId: string, fileId: string): Promise<FileVersion[]> {
  if (!supabase) {
    return [];
  }
  const { data, error } = await supabase
    .from('file_versions')
    .select('*')
    .eq('user_id', userId)
    .eq('file_id', fileId)
    .order('version_number', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }
  return (Array.isArray(data) ? data : [])
    .map(parseFileVersion)
    .filter((item): item is FileVersion => item !== null);
}

export async function listFileChanges(userId: string, fileId: string): Promise<FileChange[]> {
  if (!supabase) {
    return [];
  }
  const { data, error } = await supabase
    .from('file_changes')
    .select('*')
    .eq('user_id', userId)
    .eq('file_id', fileId)
    .order('changed_at', { ascending: false });

  if (error) {
    throw new Error(error.message);
  }
  return (Array.isArray(data) ? data : [])
    .map(parseFileChange)
    .filter((item): item is FileChange => item !== null);
}

export async function fetchStorageUsage(): Promise<StorageUsage | null> {
  if (!supabase) {
    return null;
  }
  const { data, error } = await supabase.rpc('get_my_storage_usage');
  if (error) {
    throw new Error(error.message);
  }
  return parseStorageUsage(data);
}

export async function loadSnapshot(storagePath: string): Promise<FileSnapshot> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.storage.from('tracked-files').download(storagePath);
  if (error || !data) {
    throw new Error(error?.message ?? 'Could not download file snapshot.');
  }
  const bytes = new Uint8Array(await data.arrayBuffer());
  return decompressSnapshot(bytes);
}

export async function getSignedDownloadUrl(storagePath: string): Promise<string> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { data, error } = await supabase.storage
    .from('tracked-files')
    .createSignedUrl(storagePath, 60);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message ?? 'Could not generate download link.');
  }
  return data.signedUrl;
}
export async function deleteAccount(): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  const { data, error } = await supabase.functions.invoke('delete-account', {
    body: { confirm: 'DELETE' }
  });
  if (error) {
    throw new Error(await extractEdgeError(error, data));
  }
}
