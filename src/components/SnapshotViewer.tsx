import { useMemo, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Search,
  X
} from 'lucide-react';
import { columnIndexToLetter } from '../lib/format';
import type { FileSnapshot, SheetCell, SpreadsheetSnapshot, TextSnapshot } from '../types/snapshot';

interface SnapshotViewerProps {
  snapshot: FileSnapshot | null;
  loading: boolean;
  error: string | null;
  isHistorical: boolean;
  versionNumber: number | null;
  onBackToLatest: () => void;
}

const ROWS_PER_PAGE = 100;
const MAX_MATCH_CHIPS = 18;

function renderHighlighted(text: string, needle: string): ReactNode {
  if (!needle) {
    return text;
  }
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lowerText.indexOf(lowerNeedle, cursor);
  let hitCount = 0;

  while (matchIdx !== -1 && hitCount < 25) {
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    const end = matchIdx + needle.length;
    parts.push(
      <mark key={`${matchIdx}-${hitCount}`} className="dw-highlight">
        {text.slice(matchIdx, end)}
      </mark>
    );
    cursor = end;
    hitCount += 1;
    matchIdx = lowerText.indexOf(lowerNeedle, cursor);
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

function TextPreview({ snapshot }: { snapshot: TextSnapshot }) {
  const [findQuery, setFindQuery] = useState('');
  const needle = findQuery.trim();

  const matchingCount = useMemo(() => {
    if (!needle) {
      return 0;
    }
    const lower = needle.toLowerCase();
    let count = 0;
    for (const block of snapshot.blocks) {
      if (block.text.toLowerCase().includes(lower)) {
        count += 1;
      }
    }
    return count;
  }, [needle, snapshot.blocks]);

  return (
    <div className="dw-viewer">
      {snapshot.isScannedPdf && (
        <div className="dw-notice dw-notice-warn" role="status">
          <AlertCircle size={16} aria-hidden="true" />
          <span>No selectable text was detected in this PDF (scanned/image-only). OCR is not enabled.</span>
        </div>
      )}

      {snapshot.note && !snapshot.isScannedPdf && (
        <div className="dw-notice dw-notice-info" role="status">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{snapshot.note}</span>
        </div>
      )}

      <div className="dw-viewer-toolbar">
        <div className="dw-search-box">
          <Search size={14} className="dw-search-icon" aria-hidden="true" />
          <input
            type="text"
            className="dw-search-input"
            placeholder="Find text in document..."
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            aria-label="Find text in document"
          />
          {findQuery && (
            <button
              type="button"
              className="dw-search-clear"
              onClick={() => setFindQuery('')}
              aria-label="Clear search"
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>
        <span className="dw-helper-text">
          {needle
            ? `${matchingCount} matching block${matchingCount === 1 ? '' : 's'}`
            : `${snapshot.blocks.length} block${snapshot.blocks.length === 1 ? '' : 's'} · ${snapshot.charCount.toLocaleString()} chars`}
        </span>
      </div>

      <div className="dw-doc-surface">
        {snapshot.blocks.length === 0 ? (
          <div className="dw-empty-box">
            <p>This snapshot contains no text blocks.</p>
          </div>
        ) : (
          snapshot.blocks.map((block) => {
            if (block.type === 'heading') {
              if (block.level === 1) {
                return (
                  <h3 key={block.id} className="dw-doc-h1">
                    {renderHighlighted(block.text, needle)}
                  </h3>
                );
              }
              if (block.level === 2) {
                return (
                  <h4 key={block.id} className="dw-doc-h2">
                    {renderHighlighted(block.text, needle)}
                  </h4>
                );
              }
              return (
                <h5 key={block.id} className="dw-doc-h3">
                  {renderHighlighted(block.text, needle)}
                </h5>
              );
            }
            if (block.type === 'list_item') {
              return (
                <p key={block.id} className="dw-doc-li">
                  {renderHighlighted(block.text, needle)}
                </p>
              );
            }
            if (block.type === 'table_row') {
              return (
                <pre key={block.id} className="dw-doc-row">
                  {renderHighlighted(block.text, needle)}
                </pre>
              );
            }
            if (block.type === 'page') {
              return (
                <div key={block.id} className="dw-doc-page">
                  <span className="dw-page-pill">Page {block.page ?? '?'}</span>
                  <p className="dw-doc-p">{renderHighlighted(block.text, needle)}</p>
                </div>
              );
            }
            return (
              <p key={block.id} className="dw-doc-p">
                {renderHighlighted(block.text, needle)}
              </p>
            );
          })
        )}
      </div>
    </div>
  );
}

interface CellMatch {
  sheetIndex: number;
  sheetTitle: string;
  rowIndexInSheet: number;
  ref: string;
  preview: string;
}

function SpreadsheetPreview({ snapshot }: { snapshot: SpreadsheetSnapshot }) {
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [showFormulas, setShowFormulas] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [page, setPage] = useState(0);

  const safeSheetIdx = activeSheetIdx < snapshot.sheets.length ? activeSheetIdx : 0;
  const activeSheet = snapshot.sheets[safeSheetIdx] ?? null;
  const needle = findQuery.trim();
  const lowerNeedle = needle.toLowerCase();

  const matches = useMemo<CellMatch[]>(() => {
    if (!lowerNeedle) {
      return [];
    }
    const found: CellMatch[] = [];
    for (let s = 0; s < snapshot.sheets.length; s += 1) {
      const sheet = snapshot.sheets[s];
      for (let ri = 0; ri < sheet.rows.length; ri += 1) {
        const row = sheet.rows[ri];
        for (const cell of row.cells) {
          const hitValue = cell.v.toLowerCase().includes(lowerNeedle);
          const hitFormula = typeof cell.f === 'string' && cell.f.toLowerCase().includes(lowerNeedle);
          if (hitValue || hitFormula) {
            found.push({
              sheetIndex: s,
              sheetTitle: sheet.title,
              rowIndexInSheet: ri,
              ref: `${columnIndexToLetter(cell.c)}${row.r + 1}`,
              preview: hitFormula && cell.f ? cell.f : cell.v
            });
            if (found.length >= 200) {
              return found;
            }
          }
        }
      }
    }
    return found;
  }, [lowerNeedle, snapshot.sheets]);

  const totalCols = useMemo(() => {
    if (!activeSheet) {
      return 0;
    }
    let maxCol = Math.min(activeSheet.colCount, 50);
    for (const row of activeSheet.rows) {
      for (const cell of row.cells) {
        if (cell.c + 1 > maxCol) {
          maxCol = Math.min(cell.c + 1, 50);
        }
      }
    }
    return Math.max(maxCol, 1);
  }, [activeSheet]);

  const totalRows = activeSheet?.rows.length ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalRows / ROWS_PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const sliceStart = safePage * ROWS_PER_PAGE;
  const visibleRows = activeSheet ? activeSheet.rows.slice(sliceStart, sliceStart + ROWS_PER_PAGE) : [];

  const colIndices = useMemo(() => {
    const out: number[] = [];
    for (let c = 0; c < totalCols; c += 1) {
      out.push(c);
    }
    return out;
  }, [totalCols]);

  if (!activeSheet) {
    return (
      <div className="dw-viewer">
        <div className="dw-empty-box">
          <p>This spreadsheet has no sheets to display.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="dw-viewer">
      {snapshot.truncated && snapshot.truncationNote && (
        <div className="dw-notice dw-notice-warn" role="status">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{snapshot.truncationNote}</span>
        </div>
      )}

      <div className="dw-viewer-toolbar">
        <div className="dw-sheet-tabs" role="tablist" aria-label="Worksheet tabs">
          {snapshot.sheets.map((sheet, idx) => (
            <button
              key={sheet.sheetId}
              type="button"
              role="tab"
              aria-selected={idx === safeSheetIdx}
              className={idx === safeSheetIdx ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
              onClick={() => {
                setActiveSheetIdx(idx);
                setPage(0);
              }}
            >
              {sheet.title}
            </button>
          ))}
        </div>

        <div className="dw-hub-actions">
          <div className="dw-search-box">
            <Search size={14} className="dw-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="dw-search-input"
              placeholder="Find cell or formula..."
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              aria-label="Find cell value or formula"
            />
            {findQuery && (
              <button
                type="button"
                className="dw-search-clear"
                onClick={() => setFindQuery('')}
                aria-label="Clear search"
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
          <button
            type="button"
            className={showFormulas ? 'dw-btn dw-btn-primary dw-btn-sm' : 'dw-btn dw-btn-secondary dw-btn-sm'}
            onClick={() => setShowFormulas((prev) => !prev)}
          >
            {showFormulas ? 'Showing Formulas (fx)' : 'Show Formulas (fx)'}
          </button>
        </div>
      </div>

      {lowerNeedle && (
        <div className="dw-sheet-matches">
          <span>
            {matches.length >= 200 ? '200+' : matches.length} match{matches.length === 1 ? '' : 'es'}
          </span>
          {matches.slice(0, MAX_MATCH_CHIPS).map((match) => (
            <button
              key={`${match.sheetIndex}-${match.ref}`}
              type="button"
              className="dw-match-chip"
              title={match.preview}
              onClick={() => {
                setActiveSheetIdx(match.sheetIndex);
                setPage(Math.floor(match.rowIndexInSheet / ROWS_PER_PAGE));
              }}
            >
              {match.sheetTitle}!{match.ref}
            </button>
          ))}
        </div>
      )}

      {visibleRows.length === 0 ? (
        <div className="dw-empty-box">
          <p>No non-empty cells found on this sheet.</p>
        </div>
      ) : (
        <div className="dw-table-wrap">
          <table className="dw-sheet-table">
            <thead>
              <tr>
                <th className="dw-row-num">#</th>
                {colIndices.map((c) => (
                  <th key={c}>{columnIndexToLetter(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row) => {
                const cellMap = new Map<number, SheetCell>();
                for (const cell of row.cells) {
                  cellMap.set(cell.c, cell);
                }
                return (
                  <tr key={row.r}>
                    <td className="dw-row-num">{row.r + 1}</td>
                    {colIndices.map((c) => {
                      const cell = cellMap.get(c);
                      if (!cell) {
                        return <td key={c} />;
                      }
                      const hasFormula = typeof cell.f === 'string' && cell.f.length > 0;
                      const displayText = showFormulas && hasFormula ? cell.f ?? '' : cell.v;
                      const hit =
                        lowerNeedle.length > 0 &&
                        (cell.v.toLowerCase().includes(lowerNeedle) ||
                          (hasFormula && (cell.f ?? '').toLowerCase().includes(lowerNeedle)));

                      const classes: string[] = [];
                      if (showFormulas && hasFormula) {
                        classes.push('dw-cell-formula');
                      } else if (hasFormula) {
                        classes.push('dw-cell-has-fx');
                      }
                      if (hit) {
                        classes.push('dw-cell-hit');
                      }

                      let tooltip = displayText;
                      if (hasFormula && showFormulas && cell.v) {
                        tooltip = `Value: ${cell.v}`;
                      } else if (hasFormula && !showFormulas) {
                        tooltip = `Formula: ${cell.f}`;
                      }

                      return (
                        <td key={c} className={classes.join(' ')} title={tooltip}>
                          {displayText}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="dw-pager">
        <span>
          Showing non-empty rows {totalRows === 0 ? 0 : sliceStart + 1}–{Math.min(sliceStart + ROWS_PER_PAGE, totalRows)} of {totalRows} (cells with blue bottom border contain formulas)
        </span>
        {totalPages > 1 && (
          <div className="dw-hub-actions">
            <button
              type="button"
              className="dw-btn dw-btn-secondary dw-btn-sm"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              <ChevronLeft size={14} aria-hidden="true" />
              <span>Prev</span>
            </button>
            <span>
              Page {safePage + 1} / {totalPages}
            </span>
            <button
              type="button"
              className="dw-btn dw-btn-secondary dw-btn-sm"
              disabled={safePage + 1 >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              <span>Next</span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function SnapshotViewer({
  snapshot,
  loading,
  error,
  isHistorical,
  versionNumber,
  onBackToLatest
}: SnapshotViewerProps) {
  if (loading) {
    return (
      <div className="dw-empty-box">
        <Loader2 size={22} className="spin" aria-hidden="true" />
        <p>Loading compressed snapshot...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="dw-notice dw-notice-error" role="alert">
        <AlertCircle size={16} aria-hidden="true" />
        <span>{error}</span>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="dw-empty-box">
        <p>No content snapshot is stored for this version yet.</p>
      </div>
    );
  }

  return (
    <div>
      {isHistorical && (
        <div className="dw-notice dw-notice-info" role="status">
          <AlertCircle size={16} aria-hidden="true" />
          <span style={{ flex: 1 }}>
            Previewing historical version <strong>v{versionNumber}</strong>.
          </span>
          <button
            type="button"
            className="dw-btn dw-btn-secondary dw-btn-sm"
            onClick={onBackToLatest}
          >
            Back to latest
          </button>
        </div>
      )}

      {snapshot.kind === 'spreadsheet' ? (
        <SpreadsheetPreview snapshot={snapshot} />
      ) : (
        <TextPreview snapshot={snapshot} />
      )}
    </div>
  );
}
