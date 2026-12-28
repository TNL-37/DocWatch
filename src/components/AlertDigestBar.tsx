import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, ListFilter } from 'lucide-react';
import { buildAlertDigestGroups, formatDigestText } from '../lib/digestFormatter';
import type { WatchAlert } from '../types/watch';

interface AlertDigestBarProps {
  alerts: WatchAlert[];
  fileTitlesById: Record<string, string>;
}

export function AlertDigestBar({ alerts, fileTitlesById }: AlertDigestBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  if (alerts.length === 0) {
    return null;
  }

  const groups = buildAlertDigestGroups(alerts);
  const unreadTotal = alerts.filter((a) => !a.is_read).length;

  async function handleCopyDigest() {
    const text = formatDigestText(alerts, fileTitlesById);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      className="dw-card"
      style={{ padding: '0.6rem 0.75rem', marginBottom: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}
      aria-label="Alert digest summary"
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="dw-btn dw-btn-ghost dw-btn-sm"
          style={{ padding: '0.2rem 0.35rem', gap: '0.35rem' }}
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
        >
          <ListFilter size={13} aria-hidden="true" />
          <span>
            Digest: {groups.length} file{groups.length === 1 ? '' : 's'}
            {unreadTotal > 0 ? ` · ${unreadTotal} unread` : ''}
          </span>
          {expanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
        </button>

        <button
          type="button"
          className="dw-btn dw-btn-secondary dw-btn-sm"
          style={{ padding: '0.2rem 0.5rem', gap: '0.3rem' }}
          onClick={() => {
            void handleCopyDigest();
          }}
          title="Copy grouped alert digest"
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? 'Copied' : 'Copy digest'}</span>
        </button>
      </div>

      {expanded && (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          {groups.map((group) => (
            <li
              key={group.fileId}
              style={{ fontSize: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.1rem' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem' }}>
                <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {fileTitlesById[group.fileId] || 'Tracked file'}
                </strong>
                <span className={group.unreadCount > 0 ? 'dw-badge dw-badge-info' : 'dw-badge'}>
                  {group.alertCount} alert{group.alertCount === 1 ? '' : 's'}
                  {group.unreadCount > 0 ? ` · ${group.unreadCount} new` : ''}
                </span>
              </div>
              <span className="dw-helper-text" style={{ margin: 0 }}>
                {group.titles.slice(0, 2).join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
