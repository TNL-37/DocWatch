import { CheckCheck, Trash2, X } from 'lucide-react';
import { formatIST } from '../lib/time';
import '../styles/phase3.css';
import type { WatchAlert } from '../types/watch';

interface AlertsInboxProps {
  alerts: WatchAlert[];
  unreadCount: number;
  onOpenAlert: (alert: WatchAlert) => void;
  onMarkAllRead: () => void;
  onDeleteAlert: (alertId: string) => void;
  onClose: () => void;
}

function formatAlertBadge(ruleType: string): string {
  switch (ruleType) {
    case 'file_change':
      return 'File updated';
    case 'keyword':
      return 'Keyword alert';
    case 'cell':
      return 'Cell alert';
    case 'row':
      return 'Row alert';
    case 'formula':
      return 'Formula alert';
    default:
      return 'Alert';
  }
}

export function AlertsInbox({
  alerts,
  unreadCount,
  onOpenAlert,
  onMarkAllRead,
  onDeleteAlert,
  onClose
}: AlertsInboxProps) {
  return (
    <section className="dw-alerts-panel" aria-label="Recent alerts">
      <div className="dw-alerts-head">
        <h2>
          Recent alerts{unreadCount > 0 ? ` (${unreadCount} new)` : ''}
        </h2>
        <div className="dw-hub-actions">
          {unreadCount > 0 && (
            <button type="button" className="dw-btn dw-btn-secondary dw-btn-sm" onClick={onMarkAllRead}>
              <CheckCheck size={14} aria-hidden="true" />
              <span>Mark all read</span>
            </button>
          )}
          <button
            type="button"
            className="dw-btn dw-btn-ghost dw-btn-icon"
            onClick={onClose}
            aria-label="Close alerts"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      {alerts.length === 0 ? (
        <div className="dw-empty-box" style={{ padding: '1rem' }}>
          <p>No alerts yet. When a tracked file changes or triggers a keyword alert, it will appear here.</p>
        </div>
      ) : (
        <div className="dw-alerts-list">
          {alerts.map((alert) => (
            <div
              key={alert.id}
              className={alert.is_read ? 'dw-alert-row' : 'dw-alert-row dw-alert-row-unread'}
            >
              <button
                type="button"
                className="dw-alert-body"
                onClick={() => onOpenAlert(alert)}
              >
                <div className="dw-badges-row" style={{ marginTop: 0 }}>
                  <span className={alert.rule_type === 'file_change' ? 'dw-badge' : 'dw-badge dw-badge-info'}>
                    {formatAlertBadge(alert.rule_type)}
                  </span>
                  {alert.location && <span className="dw-badge">{alert.location}</span>}
                  {!alert.is_read && <span className="dw-badge dw-badge-warn">New</span>}
                </div>
                <span className="dw-alert-title">{alert.title}</span>
                <span className="dw-alert-snippet">{alert.snippet}</span>
                <span className="dw-helper-text">{formatIST(alert.created_at)}</span>
              </button>

              <button
                type="button"
                className="dw-btn dw-btn-ghost dw-btn-icon"
                onClick={() => onDeleteAlert(alert.id)}
                title="Dismiss alert"
                aria-label="Dismiss alert"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
