import { useState } from 'react';
import { AlertCircle, ChevronDown, ChevronUp, Download, Image as ImageIcon, Loader2 } from 'lucide-react';
import { filterDiffPayload, type IgnoreRuleConfig } from '../lib/ignoreRules';
import { fetchFullDiff } from '../lib/watchApi';
import '../styles/phase3.css';
import { parseDiffPayload, type DiffPayload } from '../types/watch';

type DiffViewMode = 'split' | 'unified' | 'compact';

interface DiffDetailViewProps {
  changeId: string;
  inlineDiffJson: Record<string, unknown>;
  diffStoragePath: string | null;
  defaultExpanded?: boolean;
  title?: string;
  leftLabel?: string;
  rightLabel?: string;
  statsSummary?: string;
  onDownloadOriginal?: () => void;
  downloadingOriginal?: boolean;
  ignoreRules?: IgnoreRuleConfig;
}

export function DiffDetailView({
  changeId,
  inlineDiffJson,
  diffStoragePath,
  defaultExpanded = false,
  title,
  leftLabel = 'Previous',
  rightLabel = 'Updated',
  statsSummary,
  onDownloadOriginal,
  downloadingOriginal = false,
  ignoreRules
}: DiffDetailViewProps) {
  const initialPayload = parseDiffPayload(inlineDiffJson);
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [viewMode, setViewMode] = useState<DiffViewMode>('split');
  const [fullPayload, setFullPayload] = useState<DiffPayload | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);
  const [showIgnored, setShowIgnored] = useState(false);

  const rawPayload = fullPayload ?? initialPayload;
  const filtered =
    rawPayload && ignoreRules && !showIgnored ? filterDiffPayload(rawPayload, ignoreRules) : null;
  const ignoredCount = filtered?.ignoredCount ?? 0;
  const activePayload = filtered ? filtered.payload : rawPayload;
  if (!activePayload) {
    return null;
  }

  const hasSheetMeta =
    activePayload.kind === 'spreadsheet' &&
    (activePayload.addedSheets.length > 0 || activePayload.removedSheets.length > 0);
  const payloadVisual = (activePayload as { visualChanges?: unknown }).visualChanges;
  const inlineVisual = inlineDiffJson.visualChanges;
  const rawVisualChanges = Array.isArray(payloadVisual)
    ? payloadVisual.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : Array.isArray(inlineVisual)
      ? inlineVisual.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
  const hasVisualChanges = rawVisualChanges.length > 0;
  const hasEntries = activePayload.entries.length > 0 || hasSheetMeta;

  if (!hasEntries && !hasVisualChanges && !activePayload.note) {
    if (ignoredCount > 0) {
      return (
        <div className="dw-diff-shell" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span className="dw-helper-text" style={{ margin: 0 }}>
            {ignoredCount} change{ignoredCount === 1 ? '' : 's'} hidden by your ignore rules.
          </span>
          <button
            type="button"
            className="dw-btn dw-btn-secondary dw-btn-sm"
            onClick={() => setShowIgnored(true)}
          >
            Show hidden
          </button>
        </div>
      );
    }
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

  if (!expanded) {
    return (
      <div className="dw-diff-shell">
        <button
          type="button"
          className="dw-diff-toggle"
          onClick={() => setExpanded(true)}
        >
          <ChevronDown size={14} aria-hidden="true" />
          <span>
            View exact diff (
            {hasEntries
              ? `${activePayload.totalEntries}${hasVisualChanges ? ` + ${rawVisualChanges.length} visual` : ''}`
              : `${rawVisualChanges.length} visual`}
            )
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="bento-diff-card">
      <div className="bento-diff-bar">
        <div className="dw-hub-actions" style={{ gap: '0.45rem' }}>
          <button
            type="button"
            className="dw-btn dw-btn-ghost dw-btn-icon"
            onClick={() => setExpanded(false)}
            aria-label="Hide exact diff"
            title="Hide exact diff"
            style={{ width: 28, height: 28 }}
          >
            <ChevronUp size={15} aria-hidden="true" />
          </button>
          <h3 className="bento-diff-title">
            {title || `Exact Diff (${activePayload.totalEntries})`}
          </h3>
          {ignoredCount > 0 && (
            <button
              type="button"
              className="dw-badge"
              style={{ border: 'none', cursor: 'pointer' }}
              onClick={() => setShowIgnored(true)}
              title="Click to show filtered changes"
            >
              {ignoredCount} hidden
            </button>
          )}
          {showIgnored && ignoreRules && (ignoreRules.ignoreWhitespace || ignoreRules.patterns.length > 0) && (
            <button
              type="button"
              className="dw-badge dw-badge-info"
              style={{ border: 'none', cursor: 'pointer' }}
              onClick={() => setShowIgnored(false)}
              title="Click to re-apply ignore rules"
            >
              Hide filtered
            </button>
          )}
        </div>

        <div className="bento-diff-controls">
          {hasEntries && (
            <div className="bento-seg-group" role="group" aria-label="Diff view mode">
              <button
                type="button"
                className={
                  viewMode === 'split' ? 'bento-seg-btn bento-seg-btn-active' : 'bento-seg-btn'
                }
                onClick={() => setViewMode('split')}
              >
                Split View
              </button>
              <button
                type="button"
                className={
                  viewMode === 'unified' ? 'bento-seg-btn bento-seg-btn-active' : 'bento-seg-btn'
                }
                onClick={() => setViewMode('unified')}
              >
                Unified
              </button>
              <button
                type="button"
                className={
                  viewMode === 'compact' ? 'bento-seg-btn bento-seg-btn-active' : 'bento-seg-btn'
                }
                onClick={() => setViewMode('compact')}
              >
                Changes Only
              </button>
            </div>
          )}

          {onDownloadOriginal && (
            <button
              type="button"
              className="dw-btn dw-btn-secondary dw-btn-sm"
              onClick={onDownloadOriginal}
              disabled={downloadingOriginal}
            >
              <Download size={13} aria-hidden="true" />
              <span>Download Original</span>
            </button>
          )}
        </div>
      </div>

      {activePayload.note && (
        <p className="dw-timeline-text" style={{ padding: '0.6rem 0.9rem 0' }}>
          {activePayload.note}
        </p>
      )}

      {hasVisualChanges && (
        <div
          className="bento-compact-list"
          style={{ paddingBottom: hasEntries ? 0 : '0.7rem' }}
          aria-label="Visual and embedded media changes"
        >
          {rawVisualChanges.map((item) => (
            <div
              key={item}
              className="bento-compact-item"
              style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}
            >
              <ImageIcon size={14} aria-hidden="true" style={{ flexShrink: 0 }} />
              <span>{item}</span>
            </div>
          ))}
        </div>
      )}

      {activePayload.kind === 'spreadsheet' && hasSheetMeta && (
        <div className="bento-compact-list" style={{ paddingBottom: 0 }}>
          {activePayload.addedSheets.length > 0 && (
            <div className="bento-compact-item bento-compact-add">
              <strong>Added tabs:</strong> {activePayload.addedSheets.join(', ')}
            </div>
          )}
          {activePayload.removedSheets.length > 0 && (
            <div className="bento-compact-item bento-compact-del">
              <strong>Removed tabs:</strong> {activePayload.removedSheets.join(', ')}
            </div>
          )}
        </div>
      )}

      {hasEntries && viewMode === 'split' && (
        <div className="bento-split-grid">
          <div className="bento-split-col-head bento-split-col-head-left">{leftLabel}</div>
          <div className="bento-split-col-head">{rightLabel}</div>

          {activePayload.kind === 'text' &&
            activePayload.entries.map((entry) => {
              const loc = entry.page ? `P.${entry.page}` : `#${entry.index}`;
              const hasBefore = entry.before !== undefined;
              const hasAfter = entry.after !== undefined;
              return (
                <div
                  key={`${entry.kind}-${entry.index}-${entry.blockType}-${entry.page ?? 0}-${(entry.before ?? entry.after ?? '').slice(0, 32)}`}
                  className="bento-split-row"
                >
                  <div
                    className={
                      hasBefore
                        ? 'bento-split-cell bento-split-cell-left bento-split-cell-del'
                        : 'bento-split-cell bento-split-cell-left bento-split-cell-empty'
                    }
                  >
                    <span className="bento-diff-tag">{loc}</span>
                    {hasBefore ? entry.before || '(empty)' : '—'}
                  </div>
                  <div
                    className={
                      hasAfter
                        ? 'bento-split-cell bento-split-cell-add'
                        : 'bento-split-cell bento-split-cell-empty'
                    }
                  >
                    <span className="bento-diff-tag">{loc}</span>
                    {hasAfter ? entry.after || '(empty)' : '—'}
                  </div>
                </div>
              );
            })}

          {activePayload.kind === 'spreadsheet' &&
            activePayload.entries.map((entry) => {
              const refLabel = `${entry.sheetTitle}!${entry.cellRef}`;
              const beforeText =
                entry.kind === 'formula_changed'
                  ? `${entry.oldFormula || '(value)'}${entry.oldValue ? ` → ${entry.oldValue}` : ''}`
                  : entry.oldValue !== undefined
                    ? entry.oldValue || '(empty)'
                    : null;
              const afterText =
                entry.kind === 'formula_changed'
                  ? `${entry.newFormula || '(value)'}${entry.newValue ? ` → ${entry.newValue}` : ''}`
                  : entry.newValue !== undefined
                    ? entry.newValue || '(empty)'
                    : null;

              return (
                <div
                  key={`${entry.sheetTitle}-${entry.cellRef}-${entry.row}-${entry.col}-${entry.kind}`}
                  className="bento-split-row"
                >
                  <div
                    className={
                      beforeText !== null
                        ? 'bento-split-cell bento-split-cell-left bento-split-cell-del'
                        : 'bento-split-cell bento-split-cell-left bento-split-cell-empty'
                    }
                  >
                    <span className="bento-diff-tag">{refLabel}</span>
                    {beforeText !== null ? beforeText : '—'}
                  </div>
                  <div
                    className={
                      afterText !== null
                        ? 'bento-split-cell bento-split-cell-add'
                        : 'bento-split-cell bento-split-cell-empty'
                    }
                  >
                    <span className="bento-diff-tag">
                      {entry.kind === 'formula_changed' ? `fx ${refLabel}` : refLabel}
                    </span>
                    {afterText !== null ? afterText : '—'}
                  </div>
                </div>
              );
            })}
        </div>
      )}

      {hasEntries && viewMode === 'unified' && (
        <div className="dw-diff-list" style={{ borderRadius: 0, border: 0 }}>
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
                {entry.before !== undefined && <p className="dw-diff-before">{entry.before}</p>}
                {entry.after !== undefined && <p className="dw-diff-after">{entry.after}</p>}
              </div>
            ))}

          {activePayload.kind === 'spreadsheet' &&
            activePayload.entries.map((entry) => (
              <div
                key={`${entry.sheetTitle}-${entry.cellRef}-${entry.row}-${entry.col}-${entry.kind}`}
                className={`dw-diff-row dw-diff-${entry.kind}`}
              >
                <div className="dw-diff-meta">
                  <span>
                    {entry.kind === 'formula_changed' ? 'FORMULA' : entry.kind.toUpperCase()}
                  </span>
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
        </div>
      )}

      {hasEntries && viewMode === 'compact' && (
        <div className="bento-compact-list">
          {activePayload.kind === 'text' &&
            activePayload.entries.map((entry) => {
              const cls =
                entry.kind === 'added'
                  ? 'bento-compact-item bento-compact-add'
                  : entry.kind === 'removed'
                    ? 'bento-compact-item bento-compact-del'
                    : 'bento-compact-item';
              return (
                <div
                  key={`${entry.kind}-${entry.index}-${entry.blockType}-${entry.page ?? 0}-${(entry.before ?? entry.after ?? '').slice(0, 32)}`}
                  className={cls}
                >
                  <span className="bento-diff-tag">{entry.kind}</span>
                  <strong>{entry.page ? `Page ${entry.page}` : `Block #${entry.index}`}</strong>
                  <span>
                    {entry.kind === 'edited'
                      ? `"${(entry.before ?? '').slice(0, 90)}" → "${(entry.after ?? '').slice(0, 90)}"`
                      : (entry.after ?? entry.before ?? '').slice(0, 140)}
                  </span>
                </div>
              );
            })}

          {activePayload.kind === 'spreadsheet' &&
            activePayload.entries.map((entry) => {
              const cls =
                entry.kind === 'added'
                  ? 'bento-compact-item bento-compact-add'
                  : entry.kind === 'removed'
                    ? 'bento-compact-item bento-compact-del'
                    : 'bento-compact-item';
              return (
                <div
                  key={`${entry.sheetTitle}-${entry.cellRef}-${entry.row}-${entry.col}-${entry.kind}`}
                  className={cls}
                >
                  <span className="bento-diff-tag">
                    {entry.kind === 'formula_changed' ? 'formula' : entry.kind}
                  </span>
                  <strong>
                    {entry.sheetTitle}!{entry.cellRef}
                  </strong>
                  <span>
                    {entry.kind === 'formula_changed'
                      ? `${entry.oldFormula || entry.oldValue || '(empty)'} → ${entry.newFormula || entry.newValue || '(empty)'}`
                      : entry.kind === 'added'
                        ? entry.newValue || '(empty)'
                        : entry.kind === 'removed'
                          ? entry.oldValue || '(empty)'
                          : `${entry.oldValue || '(empty)'} → ${entry.newValue || '(empty)'}`}
                  </span>
                </div>
              );
            })}
        </div>
      )}

      {(statsSummary || (activePayload.truncated && diffStoragePath)) && (
        <div className="bento-diff-footer">
          <span>{statsSummary || `${activePayload.totalEntries} diff entries`}</span>
          {activePayload.truncated && diffStoragePath && !fullPayload && (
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
                  ? 'Loading...'
                  : `Load full diff (${activePayload.totalEntries} total)`}
              </span>
            </button>
          )}
          {activePayload.truncated && fullPayload && (
            <span>
              Showing {activePayload.entries.length} of {activePayload.totalEntries} archived entries.
            </span>
          )}
        </div>
      )}

      {fullError && (
        <div className="dw-notice dw-notice-error" role="alert" style={{ margin: '0.6rem 0.9rem' }}>
          <AlertCircle size={15} aria-hidden="true" />
          <span>{fullError}</span>
        </div>
      )}
    </div>
  );
}
