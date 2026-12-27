import { useEffect, useState } from 'react';
import { AlertCircle, Loader2, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { formatIST } from '../lib/time';
import {
  createWatchRule,
  deleteWatchRule,
  listWatchRules,
  toggleWatchRule
} from '../lib/watchApi';
import '../styles/phase3.css';
import type { TrackedSourceType } from '../types/files';
import type { WatchRule, WatchRuleType } from '../types/watch';

interface WatchlistPanelProps {
  userId: string;
  fileId: string;
  sourceType: TrackedSourceType;
  refreshSignal: number;
  onActiveCountChange: (count: number) => void;
}

function rulePlaceholder(ruleType: WatchRuleType): string {
  switch (ruleType) {
    case 'cell':
      return 'e.g. B2 or C2:C20 or Sheet1!D4';
    case 'row':
      return 'e.g. 5 or 5:12';
    case 'formula':
      return 'e.g. SUM or VLOOKUP or * for any';
    case 'keyword':
      return 'e.g. approved, deadline, invoice';
  }
}

export function WatchlistPanel({
  userId,
  fileId,
  sourceType,
  refreshSignal,
  onActiveCountChange
}: WatchlistPanelProps) {
  const isSpreadsheet =
    sourceType === 'google_sheet' || sourceType === 'upload_xlsx' || sourceType === 'upload_csv';

  const [rules, setRules] = useState<WatchRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [ruleType, setRuleType] = useState<WatchRuleType>('keyword');
  const [pattern, setPattern] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [label, setLabel] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const showSpinner = refreshSignal === 0;
    const load = async () => {
      if (showSpinner) {
        setLoading(true);
      }
      setError(null);
      try {
        const list = await listWatchRules(userId, fileId);
        if (!active) {
          return;
        }
        setRules(list);
        onActiveCountChange(list.filter((r) => r.enabled).length);
      } catch (err) {
        if (!active) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Could not load watchlist rules.');
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [fileId, onActiveCountChange, refreshSignal, userId]);

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault();
    const cleaned = pattern.trim();
    if (!cleaned) {
      setError('Enter a keyword, cell reference, row number, or formula pattern.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const created = await createWatchRule({
        userId,
        fileId,
        ruleType,
        pattern: cleaned,
        sheetName: isSpreadsheet ? sheetName : null,
        label,
        caseSensitive
      });
      setRules((prev) => {
        const next = [created, ...prev];
        onActiveCountChange(next.filter((r) => r.enabled).length);
        return next;
      });
      setPattern('');
      setSheetName('');
      setLabel('');
      setCaseSensitive(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save watch rule.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggle(rule: WatchRule) {
    setBusyId(rule.id);
    setError(null);
    try {
      await toggleWatchRule(userId, rule.id, !rule.enabled);
      setRules((prev) => {
        const next = prev.map((item) =>
          item.id === rule.id ? { ...item, enabled: !rule.enabled } : item
        );
        onActiveCountChange(next.filter((r) => r.enabled).length);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update rule.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(ruleId: string) {
    setBusyId(ruleId);
    setError(null);
    try {
      await deleteWatchRule(userId, ruleId);
      setRules((prev) => {
        const next = prev.filter((item) => item.id !== ruleId);
        onActiveCountChange(next.filter((r) => r.enabled).length);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete rule.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="dw-watch-panel">
      <p className="dw-helper-text">
        Get instant Alerts and device notifications whenever matching text
        {isSpreadsheet ? ', cells, rows, or formulas' : ''} change in this file.
      </p>

      <form
        className="dw-watch-form"
        onSubmit={(e) => {
          void handleCreate(e);
        }}
      >
        <div className="dw-field">
          <label htmlFor="dw-rule-type">Watch type</label>
          <select
            id="dw-rule-type"
            className="dw-select"
            value={ruleType}
            onChange={(e) => setRuleType(e.target.value as WatchRuleType)}
            disabled={submitting}
          >
            <option value="keyword">Keyword / phrase</option>
            {isSpreadsheet && <option value="cell">Cell or range</option>}
            {isSpreadsheet && <option value="row">Row or row range</option>}
            {isSpreadsheet && <option value="formula">Formula change</option>}
          </select>
        </div>

        <div className="dw-field">
          <label htmlFor="dw-rule-pattern">Target / pattern</label>
          <input
            id="dw-rule-pattern"
            type="text"
            className="dw-input"
            placeholder={rulePlaceholder(ruleType)}
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            disabled={submitting}
          />
        </div>

        {isSpreadsheet && (
          <div className="dw-field">
            <label htmlFor="dw-rule-sheet">Sheet tab (optional)</label>
            <input
              id="dw-rule-sheet"
              type="text"
              className="dw-input"
              placeholder="Any sheet"
              value={sheetName}
              onChange={(e) => setSheetName(e.target.value)}
              disabled={submitting}
            />
          </div>
        )}

        <div className="dw-field">
          <label htmlFor="dw-rule-label">Alert label (optional)</label>
          <input
            id="dw-rule-label"
            type="text"
            className="dw-input"
            placeholder="e.g. Budget Total"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            disabled={submitting}
          />
        </div>

        {(ruleType === 'keyword' || ruleType === 'formula') && (
          <label className="dw-check-label">
            <input
              type="checkbox"
              checked={caseSensitive}
              onChange={(e) => setCaseSensitive(e.target.checked)}
              disabled={submitting}
            />
            <span>Case-sensitive</span>
          </label>
        )}

        <button type="submit" className="dw-btn dw-btn-primary" disabled={submitting}>
          {submitting ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />}
          <span>{submitting ? 'Saving...' : 'Add watch rule'}</span>
        </button>
      </form>

      {error && (
        <div className="dw-notice dw-notice-error" role="alert" style={{ marginTop: 0 }}>
          <AlertCircle size={16} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="dw-empty-box">
          <Loader2 size={20} className="spin" aria-hidden="true" />
          <p>Loading watch rules...</p>
        </div>
      ) : rules.length === 0 ? (
        <div className="dw-empty-box">
          <p>No watch rules on this file yet. Add one above to get targeted alerts.</p>
        </div>
      ) : (
        <div className="dw-timeline" style={{ marginTop: 0 }}>
          {rules.map((rule) => {
            const busy = busyId === rule.id;
            return (
              <article
                key={rule.id}
                className={rule.enabled ? 'dw-watch-card' : 'dw-watch-card dw-watch-card-paused'}
              >
                <div className="dw-watch-info">
                  <div className="dw-badges-row" style={{ marginTop: 0 }}>
                    <span className="dw-badge dw-badge-info">{rule.rule_type}</span>
                    {rule.sheet_name && <span className="dw-badge">{rule.sheet_name}</span>}
                    {rule.label && <span className="dw-badge dw-badge-ok">{rule.label}</span>}
                    {!rule.enabled && <span className="dw-badge">Paused</span>}
                  </div>
                  <span className="dw-watch-pattern">{rule.pattern}</span>
                  <div className="dw-timeline-meta">
                    <span>Matches: {rule.match_count}</span>
                    {rule.last_matched_at && <span>Last hit: {formatIST(rule.last_matched_at)}</span>}
                    {rule.case_sensitive && <span>Case-sensitive</span>}
                  </div>
                </div>

                <div className="dw-hub-actions">
                  <button
                    type="button"
                    className="dw-btn dw-btn-secondary dw-btn-sm"
                    onClick={() => {
                      void handleToggle(rule);
                    }}
                    disabled={busy}
                  >
                    {rule.enabled ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    <span>{rule.enabled ? 'Pause' : 'Resume'}</span>
                  </button>
                  <button
                    type="button"
                    className="dw-btn dw-btn-danger dw-btn-sm"
                    onClick={() => {
                      void handleDelete(rule.id);
                    }}
                    disabled={busy}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
