import { useEffect, useRef, useState, type DragEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FolderOpen,
  Link2,
  Loader2,
  Search,
  Upload,
  X
} from 'lucide-react';
import { parseUploadedFile } from '../lib/fileParser';
import { addGoogleLink, browseDriveFiles, commitUploadedFile } from '../lib/filesApi';
import { openGoogleDrivePicker } from '../lib/googlePicker';
import {
  detectUploadFileType,
  formatBytes,
  MAX_UPLOAD_BYTES,
  mimeLabel,
  sanitizeStorageFileName,
  stripExtension
} from '../lib/format';
import {
  removeStoragePaths,
  uploadCompressedSnapshot,
  uploadFileResumable
} from '../lib/resumableUpload';
import { formatIST } from '../lib/time';
import type { DriveBrowseItem, TrackedFile } from '../types/files';
import { SourceIcon } from './SourceIcon';

export type ModalMode = 'link' | 'drive' | 'upload';

interface AddSourceModalProps {
  userId: string;
  googleConnected: boolean;
  isFileScopeOnly?: boolean;
  initialMode: ModalMode;
  updateTargetFile?: TrackedFile | null;
  onClose: () => void;
  onComplete: (result: {
    file: TrackedFile;
    notice: string;
    shouldRefreshVersions?: boolean;
  }) => void;
}

export function AddSourceModal({
  userId,
  googleConnected,
  isFileScopeOnly = false,
  initialMode,
  updateTargetFile = null,
  onClose,
  onComplete
}: AddSourceModalProps) {
  const isUpdatingVersion = updateTargetFile !== null;
  const [mode, setMode] = useState<ModalMode>(isUpdatingVersion ? 'upload' : initialMode);

  // Link tab state
  const [linkUrl, setLinkUrl] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  // Drive tab state
  const [driveScope, setDriveScope] = useState<'all' | 'my_drive' | 'shared'>('all');
  const [driveSearch, setDriveSearch] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [driveFiles, setDriveFiles] = useState<DriveBrowseItem[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [trackingDriveId, setTrackingDriveId] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);

  // Upload tab state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState(updateTargetFile?.title ?? '');
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadStage, setUploadStage] = useState('');
  const [uploadPercent, setUploadPercent] = useState(0);
  const [uploadByteInfo, setUploadByteInfo] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !uploadBusy && !linkBusy && !trackingDriveId) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [linkBusy, onClose, trackingDriveId, uploadBusy]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(driveSearch.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [driveSearch]);

  useEffect(() => {
    if (mode !== 'drive' || !googleConnected) {
      return;
    }
    let active = true;
    const loadDrive = async () => {
      setDriveLoading(true);
      setDriveError(null);
      try {
        const res = await browseDriveFiles({
          query: debouncedQuery,
          scope: driveScope
        });
        if (!active) {
          return;
        }
        setDriveFiles(res.files);
        setNextPageToken(res.nextPageToken);
      } catch (err) {
        if (!active) {
          return;
        }
        setDriveError(err instanceof Error ? err.message : 'Could not browse Google Drive.');
      } finally {
        if (active) {
          setDriveLoading(false);
        }
      }
    };
    void loadDrive();
    return () => {
      active = false;
    };
  }, [debouncedQuery, driveScope, googleConnected, mode]);

  async function handleLoadMoreDrive() {
    if (!nextPageToken || driveLoading) {
      return;
    }
    setDriveLoading(true);
    setDriveError(null);
    try {
      const res = await browseDriveFiles({
        query: debouncedQuery,
        scope: driveScope,
        pageToken: nextPageToken
      });
      setDriveFiles((prev) => [...prev, ...res.files]);
      setNextPageToken(res.nextPageToken);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Could not load more Drive files.');
    } finally {
      setDriveLoading(false);
    }
  }

  async function handleAddLinkSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      setLinkError('Please paste a Google Docs, Google Sheets, or Google Drive link.');
      return;
    }
    setLinkBusy(true);
    setLinkError(null);
    try {
      const res = await addGoogleLink(trimmed);
      onComplete({
        file: res.file,
        notice: res.alreadyTracked
          ? `"${res.file.title}" is already tracked — opened its tab.`
          : `Started tracking "${res.file.title}".`
      });
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Could not add this link.');
      setLinkBusy(false);
    }
  }

  async function handleTrackDriveItem(item: DriveBrowseItem) {
    setTrackingDriveId(item.id);
    setDriveError(null);
    try {
      const res = await addGoogleLink(item.id);
      onComplete({
        file: res.file,
        notice: res.alreadyTracked
          ? `"${res.file.title}" is already tracked — opened its tab.`
          : `Started tracking "${res.file.title}" from Google Drive.`
      });
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Could not track this Drive file.');
      setTrackingDriveId(null);
    }
  }

  async function handleOpenGooglePicker() {
    setPickerBusy(true);
    setDriveError(null);
    try {
      const picked = await openGoogleDrivePicker();
      if (!picked) {
        setPickerBusy(false);
        return;
      }
      const res = await addGoogleLink(picked.id);
      onComplete({
        file: res.file,
        notice: res.alreadyTracked
          ? `"${res.file.title}" is already tracked — opened its tab.`
          : `Started tracking "${res.file.title}" from Google Drive.`
      });
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Could not open Google Picker.');
      setPickerBusy(false);
    }
  }

  function applyChosenFile(file: File | null) {
    setUploadError(null);
    if (!file) {
      return;
    }
    const detected = detectUploadFileType(file);
    if (!detected) {
      setUploadError('Unsupported file format. Please choose a .docx, .xlsx, .csv, .pdf, or .txt file.');
      return;
    }
    if (file.size === 0) {
      setUploadError('This file is empty.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError(
        `This file is ${formatBytes(file.size)}, which exceeds the 50 MB limit.`
      );
      return;
    }
    setSelectedFile(file);
    if (!isUpdatingVersion) {
      setUploadTitle(stripExtension(file.name));
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    const dropped = event.dataTransfer.files?.[0] ?? null;
    applyChosenFile(dropped);
  }

  async function handleUploadSubmit() {
    if (!selectedFile) {
      setUploadError('Choose a file first.');
      return;
    }
    const finalTitle = (updateTargetFile?.title ?? uploadTitle).trim();
    if (!finalTitle) {
      setUploadError('Enter a name for this file.');
      return;
    }

    const fileId = updateTargetFile ? updateTargetFile.id : crypto.randomUUID();
    const isNew = updateTargetFile === null;
    const stamp = Date.now();
    const safeName = sanitizeStorageFileName(selectedFile.name);
    const rawStoragePath = `${userId}/${fileId}/uploads/${stamp}_${safeName}`;
    const snapshotStoragePath = `${userId}/${fileId}/snapshots/${stamp}.json.gz`;

    const controller = new AbortController();
    abortRef.current = controller;
    setUploadBusy(true);
    setUploadError(null);
    setUploadPercent(0);
    setUploadByteInfo('');

    let uploadedRaw = false;
    let uploadedSnap = false;

    try {
      const parsed = await parseUploadedFile(selectedFile, finalTitle, (stage) => {
        setUploadStage(stage);
      });

      if (controller.signal.aborted) {
        throw new Error('Upload cancelled.');
      }

      setUploadStage('Uploading original file (resumable)...');
      await uploadFileResumable({
        file: selectedFile,
        objectPath: rawStoragePath,
        contentType: parsed.mimeType,
        signal: controller.signal,
        onProgress(percent, uploadedBytes, totalBytes) {
          setUploadPercent(percent);
          setUploadByteInfo(`${formatBytes(uploadedBytes)} / ${formatBytes(totalBytes)}`);
        }
      });
      uploadedRaw = true;

      setUploadStage('Saving compressed snapshot...');
      await uploadCompressedSnapshot(snapshotStoragePath, parsed.compressedSnapshot);
      uploadedSnap = true;

      setUploadStage('Finalizing version record...');
      const commitRes = await commitUploadedFile({
        fileId,
        isNew,
        title: finalTitle,
        sourceType: parsed.sourceType,
        mimeType: parsed.mimeType,
        rawStoragePath,
        snapshotStoragePath,
        snapshotUncompressedBytes: parsed.uncompressedBytes,
        contentHash: parsed.contentHash,
        isScannedPdf: parsed.isScannedPdf,
        pageCount: parsed.pageCount
      });

      let notice = `Saved "${commitRes.file.title}".`;
      if (commitRes.status === 'unchanged') {
        notice = commitRes.message || 'No content changes detected compared to the previous version.';
      } else if (commitRes.status === 'updated') {
        notice = `Saved v${commitRes.file.latest_version_number} of "${commitRes.file.title}".`;
      }

      onComplete({
        file: commitRes.file,
        notice,
        shouldRefreshVersions: !isNew
      });
    } catch (err) {
      const toCleanup: string[] = [];
      if (uploadedRaw) {
        toCleanup.push(rawStoragePath);
      }
      if (uploadedSnap) {
        toCleanup.push(snapshotStoragePath);
      }
      if (toCleanup.length > 0) {
        await removeStoragePaths(toCleanup).catch(() => undefined);
      }
      setUploadError(err instanceof Error ? err.message : 'Upload failed. Please try again.');
      setUploadBusy(false);
      abortRef.current = null;
    }
  }

  return (
    <div
      className="dw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dw-modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget && !uploadBusy && !linkBusy && !trackingDriveId) {
          onClose();
        }
      }}
    >
      <div className="dw-modal">
        <div className="dw-modal-head">
          <h2 id="dw-modal-title">
            {isUpdatingVersion ? `Upload new version: ${updateTargetFile.title}` : 'Add file or live link'}
          </h2>
          <button
            type="button"
            className="dw-btn dw-btn-ghost dw-btn-icon"
            onClick={onClose}
            disabled={uploadBusy || linkBusy || Boolean(trackingDriveId)}
            aria-label="Close modal"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {!isUpdatingVersion && (
          <div className="dw-modal-tabs" role="tablist" aria-label="Source type">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'link'}
              className={mode === 'link' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
              onClick={() => setMode('link')}
            >
              <Link2 size={15} aria-hidden="true" />
              <span>Paste live link</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'drive'}
              className={mode === 'drive' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
              onClick={() => setMode('drive')}
            >
              <FolderOpen size={15} aria-hidden="true" />
              <span>Browse Drive</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'upload'}
              className={mode === 'upload' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
              onClick={() => setMode('upload')}
            >
              <Upload size={15} aria-hidden="true" />
              <span>Upload file</span>
            </button>
          </div>
        )}

        <div className="dw-modal-body">
          {mode === 'link' && (
            <form onSubmit={(e) => { void handleAddLinkSubmit(e); }} className="dw-field" style={{ gap: '0.85rem' }}>
              <div className="dw-field">
                <label htmlFor="dw-link-input">Google Docs, Sheets, or Drive URL</label>
                <input
                  id="dw-link-input"
                  type="url"
                  className="dw-input"
                  placeholder="https://docs.google.com/document/d/... or /spreadsheets/d/..."
                  value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  disabled={linkBusy}
                  autoFocus
                />
                <p className="dw-helper-text">
                  {isFileScopeOnly
                    ? 'Works directly for links shared as "Anyone with the link can view". For private Google Drive files, select them once with Open Google Picker in the Drive tab.'
                    : 'Works for private files accessible to your connected Google account and for public links shared as "Anyone with the link can view".'}
                </p>
              </div>

              {linkError && (
                <div className="dw-notice dw-notice-error" role="alert">
                  <AlertCircle size={16} aria-hidden="true" />
                  <span>{linkError}</span>
                </div>
              )}

              <div className="dw-hub-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="dw-btn dw-btn-secondary" onClick={onClose} disabled={linkBusy}>
                  Cancel
                </button>
                <button type="submit" className="dw-btn dw-btn-primary" disabled={linkBusy}>
                  {linkBusy ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
                  <span>{linkBusy ? 'Connecting & snapshotting...' : 'Track link'}</span>
                </button>
              </div>
            </form>
          )}

          {mode === 'drive' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {!googleConnected ? (
                <div className="dw-notice dw-notice-warn" role="status">
                  <AlertCircle size={16} aria-hidden="true" />
                  <span>
                    Connect Google Drive first (on the Hub overview or Settings) to browse and search your Drive files.
                  </span>
                </div>
              ) : (
                <>
                  <div
                    className={isFileScopeOnly ? 'dw-card' : 'dw-scope-row'}
                    style={
                      isFileScopeOnly
                        ? { padding: '0.85rem 1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.65rem' }
                        : { justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }
                    }
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', maxWidth: '380px' }}>
                      {isFileScopeOnly && (
                        <strong style={{ fontSize: '0.9rem' }}>Select files securely with Google Picker</strong>
                      )}
                      <span className="dw-helper-text" style={{ margin: 0 }}>
                        {isFileScopeOnly
                          ? 'DocWatch only gets persistent read access to the exact Google Docs, Sheets, PDFs, Word, or Excel files you pick here.'
                          : 'Use Google Picker for selective access (works with both drive.file and Shared Drives).'}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={isFileScopeOnly ? 'dw-btn dw-btn-primary' : 'dw-btn dw-btn-primary dw-btn-sm'}
                      disabled={pickerBusy || Boolean(trackingDriveId)}
                      onClick={() => {
                        void handleOpenGooglePicker();
                      }}
                    >
                      {pickerBusy ? (
                        <Loader2 size={14} className="spin" aria-hidden="true" />
                      ) : (
                        <FolderOpen size={14} aria-hidden="true" />
                      )}
                      <span>{pickerBusy ? 'Opening Picker...' : 'Open Google Picker'}</span>
                    </button>
                  </div>
                  {isFileScopeOnly && (
                    <span className="dw-helper-text" style={{ margin: 0 }}>
                      The list below shows Drive files already granted to DocWatch.
                    </span>
                  )}

                  <div className="dw-scope-row">
                    <div className="dw-search-box" style={{ maxWidth: 'none' }}>
                      <Search size={14} className="dw-search-icon" aria-hidden="true" />
                      <input
                        type="text"
                        className="dw-search-input"
                        placeholder="Search Drive files by name..."
                        value={driveSearch}
                        onChange={(e) => setDriveSearch(e.target.value)}
                        aria-label="Search Google Drive files"
                      />
                      {driveSearch && (
                        <button
                          type="button"
                          className="dw-search-clear"
                          onClick={() => setDriveSearch('')}
                          aria-label="Clear search"
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="dw-scope-row">
                    <button
                      type="button"
                      className={driveScope === 'all' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
                      onClick={() => setDriveScope('all')}
                    >
                      All files
                    </button>
                    <button
                      type="button"
                      className={driveScope === 'my_drive' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
                      onClick={() => setDriveScope('my_drive')}
                    >
                      My Drive
                    </button>
                    <button
                      type="button"
                      className={driveScope === 'shared' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
                      onClick={() => setDriveScope('shared')}
                    >
                      Shared with me
                    </button>
                  </div>

                  {driveError && (
                    <div className="dw-notice dw-notice-error" role="alert">
                      <AlertCircle size={16} aria-hidden="true" />
                      <span>{driveError}</span>
                    </div>
                  )}

                  {driveLoading && driveFiles.length === 0 ? (
                    <div className="dw-empty-box">
                      <Loader2 size={20} className="spin" aria-hidden="true" />
                      <p>Loading Google Drive files...</p>
                    </div>
                  ) : driveFiles.length === 0 ? (
                    <div className="dw-empty-box">
                      <p>No matching supported files found in Google Drive.</p>
                    </div>
                  ) : (
                    <div className="dw-drive-list">
                      {driveFiles.map((item) => {
                        const busyThis = trackingDriveId === item.id;
                        return (
                          <div key={item.id} className="dw-drive-item">
                            <div className="dw-drive-info">
                              <SourceIcon mimeType={item.mimeType} />
                              <div style={{ minWidth: 0 }}>
                                <div className="dw-drive-name" title={item.name}>
                                  {item.name}
                                </div>
                                <div className="dw-drive-meta">
                                  {mimeLabel(item.mimeType)}
                                  {item.owner ? ` · ${item.owner}` : ''}
                                  {item.modifiedTime ? ` · ${formatIST(item.modifiedTime)}` : ''}
                                  {item.size ? ` · ${formatBytes(item.size)}` : ''}
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              className={item.alreadyTracked ? 'dw-btn dw-btn-secondary dw-btn-sm' : 'dw-btn dw-btn-primary dw-btn-sm'}
                              disabled={Boolean(trackingDriveId)}
                              onClick={() => {
                                void handleTrackDriveItem(item);
                              }}
                            >
                              {busyThis ? (
                                <Loader2 size={14} className="spin" aria-hidden="true" />
                              ) : item.alreadyTracked ? (
                                <CheckCircle2 size={14} aria-hidden="true" />
                              ) : null}
                              <span>
                                {busyThis ? 'Adding...' : item.alreadyTracked ? 'Open' : 'Track'}
                              </span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {nextPageToken && (
                    <div className="dw-hub-actions" style={{ justifyContent: 'center' }}>
                      <button
                        type="button"
                        className="dw-btn dw-btn-secondary dw-btn-sm"
                        onClick={() => { void handleLoadMoreDrive(); }}
                        disabled={driveLoading}
                      >
                        {driveLoading ? 'Loading...' : 'Load more'}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {mode === 'upload' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <input
                ref={fileInputRef}
                type="file"
                className="dw-hidden-input"
                accept=".docx,.xlsx,.csv,.pdf,.txt"
                onChange={(e) => {
                  const chosen = e.target.files?.[0] ?? null;
                  applyChosenFile(chosen);
                  e.target.value = '';
                }}
              />

              <div
                className={dragActive ? 'dw-dropzone dw-dropzone-active' : 'dw-dropzone'}
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (!uploadBusy) {
                    fileInputRef.current?.click();
                  }
                }}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !uploadBusy) {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!uploadBusy) {
                    setDragActive(true);
                  }
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={handleDrop}
              >
                <Upload size={22} aria-hidden="true" />
                <strong>
                  {selectedFile ? selectedFile.name : 'Click to choose or drag & drop a file'}
                </strong>
                <span>
                  {selectedFile
                    ? formatBytes(selectedFile.size)
                    : 'Supports .docx, .xlsx, .csv, .pdf, .txt up to 50 MB (resumable upload)'}
                </span>
              </div>

              {!isUpdatingVersion && (
                <div className="dw-field">
                  <label htmlFor="dw-upload-title">Display title</label>
                  <input
                    id="dw-upload-title"
                    type="text"
                    className="dw-input"
                    value={uploadTitle}
                    onChange={(e) => setUploadTitle(e.target.value)}
                    placeholder="e.g. Q4 Budget Sheet"
                    disabled={uploadBusy}
                  />
                </div>
              )}

              {uploadBusy && (
                <div className="dw-upload-status" role="status">
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
                    <span>{uploadStage || 'Preparing upload...'}</span>
                    <span>{uploadByteInfo || `${uploadPercent}%`}</span>
                  </div>
                  <div className="dw-progress-track">
                    <div className="dw-progress-fill" style={{ width: `${uploadPercent}%` }} />
                  </div>
                </div>
              )}

              {uploadError && (
                <div className="dw-notice dw-notice-error" role="alert">
                  <AlertCircle size={16} aria-hidden="true" />
                  <span>{uploadError}</span>
                </div>
              )}

              <div className="dw-hub-actions" style={{ justifyContent: 'flex-end' }}>
                {uploadBusy ? (
                  <button
                    type="button"
                    className="dw-btn dw-btn-danger"
                    onClick={() => abortRef.current?.abort()}
                  >
                    Cancel upload
                  </button>
                ) : (
                  <button type="button" className="dw-btn dw-btn-secondary" onClick={onClose}>
                    Cancel
                  </button>
                )}
                <button
                  type="button"
                  className="dw-btn dw-btn-primary"
                  disabled={!selectedFile || uploadBusy}
                  onClick={() => { void handleUploadSubmit(); }}
                >
                  {uploadBusy ? (
                    <Loader2 size={15} className="spin" aria-hidden="true" />
                  ) : (
                    <Upload size={15} aria-hidden="true" />
                  )}
                  <span>
                    {uploadBusy
                      ? 'Uploading...'
                      : isUpdatingVersion
                        ? 'Upload new version'
                        : 'Parse & upload'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
