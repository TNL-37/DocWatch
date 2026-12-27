import { useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import { fetchFullDiff } from '../lib/watchApi';
import '../styles/phase3.css';
import { parseDiffPayload, type DiffPayload } from '../types/watch';

interface DiffDetailViewProps {
  changeId: string;
  inlineDiffJson: Record<string, unknown>;
  diffStoragePath: string | null;
  defaultExpanded?: boolean;
}

export function DiffDetailView({
  changeId,
  inlineDiffJson,
  diffStoragePath,
  defaultExpanded = false
}: DiffDetailViewProps) {
  const initialPayload = parseDiffPayload(inlineDiffJson);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [fullPayload, setFullPayload] = useState<DiffPayload | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);

  const activePayload = fullPayload ?? initialPayload;
  if (!activePayload) {
    return null;
  }

  const hasSheetMeta =
    activePayload.kind === 'spreadsheet' &&
    (activePayload.addedSheets.length > 0 || activePayload.removedSheets.length > 0);
  const hasEntries = activePayload.entries.length > 0 || hasSheetMeta;

  if (!hasEntries && !activePayload.note) {
    return null;
  }

  async function handleLoadFull() {
    setLoadingFull(true);
    setFullError(null);
    try {
      const res = await fetchFullDiff(changeId);
      if (res.diff) {
        setFullPayload(res.diff);
      }
    } catch (err) {
      setFullError(err instanceof Error ? err.message : 'Could not load full diff.');
    } finally {
      setLoadingFull(false);
    }
  }

  return (
    <div className="dw-diff-shell">
      <button
        type="button"
        className="dw-diff-toggle"
        onClick={() => setExpanded((prev) => !prev)}
      >
        {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        <span>
          {expanded ? 'Hide exact diff' : `View exact diff (${activePayload.totalEntries})`}
        </span>
      </button>

      {expanded && (
        <div className="dw-diff-list">
          {activePayload.note && (
            <p className="dw-timeline-text">{activePayload.note}</p>
          )}

          {activePayload.kind === 'spreadsheet' && activePayload.addedSheets.length > 0 && (
            <div className="dw-diff-row dw-diff-added">
              <div className="dw-diff-meta">Added tabs</div>
              <div>{activePayload.addedSheets.join(', ')}</div>
            </div>
          )}

          {activePayload.kind === 'spreadsheet' && activePayload.removedSheets.length > 0 && (
            <div className="dw-diff-row dw-diff-removed">
              <div className="dw-diff-meta">Removed tabs</div>
              <div>{activePayload.removedSheets.join(', ')}</div>
            </div>
          )}

          {activePayload.kind === 'text' &&
            activePayload.entries.map((entry) => (
              <div
                key={`${entry.kind}-${entry.index}-${entry.blockType}-${entry.page ?? 0}-${(entry.before ?? entry.after ?? '').slice(0, 32)}`}
                className={`dw-diff-row dw-diff-${entry.kind}`}
              >
                <div className="dw-diff-meta">
                  <span>{entry.kind.toUpperCase()}</span>
                  <span>{entry.page ? `Page ${entry.page}` : `Block #${entry.index}`}</span>
                  <span>{entry.blockType}</span>
                </div>
                {entry.before !== undefined && (
                  <p className="dw-diff-before">{entry.before}</p>
                )}
                {entry.after !== undefined && (
                  <p className="dw-diff-after">{entry.after}</p>
                )}
              </div>
            ))}

          {activePayload.kind === 'spreadsheet' &&
            activePayload.entries.map((entry) => (
              <div
                key={`${entry.sheetTitle}-${entry.cellRef}-${entry.row}-${entry.col}-${entry.kind}`}
                className={`dw-diff-row dw-diff-${entry.kind}`}
              >
                <div className="dw-diff-meta">
                  <span>{entry.kind === 'formula_changed' ? 'FORMULA' : entry.kind.toUpperCase()}</span>
                  <span>
                    {entry.sheetTitle}!{entry.cellRef}
                  </span>
                </div>
                {entry.kind === 'formula_changed' ? (
                  <>
                    <p className="dw-diff-before">
                      {entry.oldFormula || '(value)'} {entry.oldValue ? `→ ${entry.oldValue}` : ''}
                    </p>
                    <p className="dw-diff-after">
                      {entry.newFormula || '(value)'} {entry.newValue ? `→ ${entry.newValue}` : ''}
                    </p>
                  </>
                ) : (
                  <>
                    {entry.oldValue !== undefined && (
                      <p className="dw-diff-before">{entry.oldValue || '(empty)'}</p>
                    )}
                    {entry.newValue !== undefined && (
                      <p className="dw-diff-after">{entry.newValue || '(empty)'}</p>
                    )}
                  </>
                )}
              </div>
            ))}

          {activePayload.truncated && diffStoragePath && !fullPayload && (
            <div className="dw-hub-actions">
              <button
                type="button"
                className="dw-btn dw-btn-secondary dw-btn-sm"
                onClick={() => {
                  void handleLoadFull();
                }}
                disabled={loadingFull}
              >
                {loadingFull ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null}
                <span>
                  {loadingFull
                    ? 'Loading archived diff...'
                    : `Load full diff (${activePayload.totalEntries} total)`}
                </span>
              </button>
            </div>
          )}

          {activePayload.truncated && fullPayload && (
            <p className="dw-helper-text">
              Showing up to {activePayload.entries.length} of {activePayload.totalEntries} archived entries.
            </p>
          )}

          {fullError && (
            <div className="dw-notice dw-notice-error" role="alert" style={{ marginTop: 0 }}>
              <AlertCircle size={15} aria-hidden="true" />
              <span>{fullError}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
