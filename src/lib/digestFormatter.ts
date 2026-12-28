import type { WatchAlert } from '../types/watch';

export interface FileDigestGroup {
  fileId: string;
  alertCount: number;
  unreadCount: number;
  latestCreatedAt: string;
  titles: string[];
}

export function buildAlertDigestGroups(alerts: WatchAlert[]): FileDigestGroup[] {
  const byFile = new Map<string, FileDigestGroup>();

  for (const alert of alerts) {
    const existing = byFile.get(alert.file_id);
    if (!existing) {
      byFile.set(alert.file_id, {
        fileId: alert.file_id,
        alertCount: 1,
        unreadCount: alert.is_read ? 0 : 1,
        latestCreatedAt: alert.created_at,
        titles: [alert.title]
      });
    } else {
      existing.alertCount += 1;
      if (!alert.is_read) {
        existing.unreadCount += 1;
      }
      if (Date.parse(alert.created_at) > Date.parse(existing.latestCreatedAt)) {
        existing.latestCreatedAt = alert.created_at;
      }
      if (!existing.titles.includes(alert.title) && existing.titles.length < 5) {
        existing.titles.push(alert.title);
      }
    }
  }

  return Array.from(byFile.values()).sort(
    (a, b) => Date.parse(b.latestCreatedAt) - Date.parse(a.latestCreatedAt)
  );
}

export function formatDigestText(
  alerts: WatchAlert[],
  fileTitlesById: Record<string, string> = {}
): string {
  const groups = buildAlertDigestGroups(alerts);
  if (groups.length === 0) {
    return 'DocWatch Digest: No alerts in this window.';
  }

  const lines: string[] = [
    `DocWatch Digest (${alerts.length} alert${alerts.length === 1 ? '' : 's'} across ${groups.length} file${groups.length === 1 ? '' : 's'})`
  ];

  for (const g of groups) {
    const label = fileTitlesById[g.fileId] || g.fileId;
    lines.push(
      `- ${label}: ${g.alertCount} alert${g.alertCount === 1 ? '' : 's'} (${g.unreadCount} unread) — ${g.titles.join('; ')}`
    );
  }

  return lines.join('\n');
}
