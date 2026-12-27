import { Upload } from 'tus-js-client';
import { MAX_UPLOAD_BYTES } from './format';
import { toArrayBuffer } from './fileParser';
import { supabase } from './supabase';

const BUCKET_NAME = 'tracked-files';
const CHUNK_SIZE = 6 * 1024 * 1024; // Supabase TUS required 6 MB chunk size

function getSupabaseEnv(): { url: string; key: string } {
  const url = String(import.meta.env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const key = String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
  if (!url || !key) {
    throw new Error('Supabase environment variables are missing.');
  }
  return { url, key };
}

function getResumableEndpoint(supabaseUrl: string): string {
  const parsed = new URL(supabaseUrl);
  if (parsed.hostname.endsWith('.supabase.co')) {
    const projectHost = parsed.hostname.replace(/\.supabase\.co$/, '.storage.supabase.co');
    return `https://${projectHost}/storage/v1/upload/resumable`;
  }
  return `${supabaseUrl}/storage/v1/upload/resumable`;
}

export async function uploadFileResumable(params: {
  file: File;
  objectPath: string;
  contentType: string;
  onProgress?: (percent: number, uploadedBytes: number, totalBytes: number) => void;
  signal?: AbortSignal;
}): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  if (params.file.size === 0) {
    throw new Error('This file is empty.');
  }
  if (params.file.size > MAX_UPLOAD_BYTES) {
    throw new Error('File exceeds the 50 MB maximum upload size.');
  }

  const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
  const accessToken = sessionData.session?.access_token;
  if (sessionErr || !accessToken) {
    throw new Error('Please sign in again before uploading files.');
  }

  const env = getSupabaseEnv();
  const endpoint = getResumableEndpoint(env.url);

  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(params.file, {
      endpoint,
      retryDelays: [0, 3000, 5000, 10000, 20000],
      headers: {
        authorization: `Bearer ${accessToken}`,
        apikey: env.key,
        'x-upsert': 'true'
      },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      metadata: {
        bucketName: BUCKET_NAME,
        objectName: params.objectPath,
        contentType: params.contentType,
        cacheControl: '3600'
      },
      chunkSize: CHUNK_SIZE,
      onError(error) {
        cleanup();
        reject(new Error(error.message || 'Upload failed. Please check your connection and retry.'));
      },
      onProgress(bytesUploaded, bytesTotal) {
        const pct = bytesTotal > 0 ? Math.min(100, Math.round((bytesUploaded / bytesTotal) * 100)) : 0;
        params.onProgress?.(pct, bytesUploaded, bytesTotal);
      },
      onSuccess() {
        cleanup();
        params.onProgress?.(100, params.file.size, params.file.size);
        resolve();
      }
    });

    const handleAbort = () => {
      void upload.abort(true);
      cleanup();
      reject(new Error('Upload cancelled.'));
    };

    const cleanup = () => {
      params.signal?.removeEventListener('abort', handleAbort);
    };

    if (params.signal?.aborted) {
      handleAbort();
      return;
    }
    params.signal?.addEventListener('abort', handleAbort, { once: true });

    upload
      .findPreviousUploads()
      .then((previousUploads) => {
        if (previousUploads.length > 0) {
          upload.resumeFromPreviousUpload(previousUploads[0]);
        }
        upload.start();
      })
      .catch(() => {
        upload.start();
      });
  });
}

export async function uploadCompressedSnapshot(
  objectPath: string,
  compressedBytes: Uint8Array
): Promise<void> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const blob = new Blob([toArrayBuffer(compressedBytes)], { type: 'application/gzip' });
  const { error } = await supabase.storage.from(BUCKET_NAME).upload(objectPath, blob, {
    contentType: 'application/gzip',
    upsert: true
  });
  if (error) {
    throw new Error(`Could not upload compressed snapshot: ${error.message}`);
  }
}

export async function removeStoragePaths(paths: string[]): Promise<void> {
  if (!supabase || paths.length === 0) {
    return;
  }
  await supabase.storage.from(BUCKET_NAME).remove(paths);
}
