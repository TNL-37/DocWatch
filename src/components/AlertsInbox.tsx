import { useState } from 'react';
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
  onClose?: () => void;
  variant?: 'panel' | 'rail';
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
  onClose,
  variant = 'panel'
}: AlertsInboxProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'unread'>('all');
  const visibleAlerts =
    filterMode === 'unread' ? alerts.filter((alert) => !alert.is_read) : alerts;

  return (
    <section className="dw-alerts-panel" aria-label="Recent alerts and events">
      <div className="dw-alerts-head">
        <h2>
          {variant === 'rail' ? 'Recent Alerts & Events' : 'Recent alerts'}
          {unreadCount > 0 ? ` (${unreadCount})` : ''}
        </h2>
        <div className="dw-hub-actions">
          <div className="bento-alerts-filter" role="group" aria-label="Filter alerts">
            <button
              type="button"
              className={
                filterMode === 'all' ? 'bento-alerts-filter-btn active' : 'bento-alerts-filter-btn'
              }
              onClick={() => setFilterMode('all')}
            >
              All
            </button>
            <button
              type="button"
              className={
                filterMode === 'unread'
                  ? 'bento-alerts-filter-btn active'
                  : 'bento-alerts-filter-btn'
              }
              onClick={() => setFilterMode('unread')}
            >
              Unread
            </button>
          </div>

          {unreadCount > 0 && (
            <button
              type="button"
              className="dw-btn dw-btn-ghost dw-btn-sm"
              onClick={onMarkAllRead}
              title="Mark all alerts read"
            >
              <CheckCheck size={14} aria-hidden="true" />
              {variant === 'panel' && <span>Mark all read</span>}
            </button>
          )}

          {onClose && (
            <button
              type="button"
              className="dw-btn dw-btn-ghost dw-btn-icon"
              onClick={onClose}
              aria-label="Close alerts"
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {visibleAlerts.length === 0 ? (
        <div className="dw-empty-box" style={{ padding: '0.9rem' }}>
          <p>
            {filterMode === 'unread'
              ? 'No unread alerts right now.'
              : 'No alerts yet. Edits and keyword matches will appear here.'}
          </p>
        </div>
      ) : (
        <div className="dw-alerts-list">
          {visibleAlerts.map((alert) => (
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
                  <span
                    className={
                      alert.rule_type === 'file_change' ? 'dw-badge' : 'dw-badge dw-badge-info'
                    }
                  >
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
