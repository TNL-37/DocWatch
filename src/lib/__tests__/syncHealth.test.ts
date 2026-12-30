import { describe, expect, it } from 'vitest';
import { summarizeSyncHealth, type SyncHealthRow } from '../syncHealth';

const NOW = Date.parse('2026-12-31T04:00:00Z');

function makeRow(overrides: Partial<SyncHealthRow> = {}): SyncHealthRow {
  return {
    id: 'file-1',
    title: 'Project Plan',
    access_mode: 'oauth_drive',
    status: 'active',
    last_checked_at: '2026-12-31T03:58:00Z',
    last_synced_at: '2026-12-31T03:50:00Z',
    error_message: null,
    consecutive_failures: 0,
    next_check_after: null,
    ...overrides
  };
}

describe('summarizeSyncHealth', () => {
  it('returns idle with null timestamps when there are no tracked files', () => {
    const summary = summarizeSyncHealth([], { nowMs: NOW });
    expect(summary.level).toBe('idle');
    expect(summary.totalFiles).toBe(0);
    expect(summary.lastCheckedAt).toBeNull();
    expect(summary.lastSyncedAt).toBeNull();
    expect(summary.attentionFiles).toEqual([]);
  });

  it('returns healthy for recently checked Drive files and ignores uploaded files for staleness', () => {
    const summary = summarizeSyncHealth(
      [
        makeRow(),
        makeRow({
          id: 'file-2',
          title: 'Local Notes.pdf',
          access_mode: 'uploaded',
          last_checked_at: null,
          last_synced_at: null
        })
      ],
      { nowMs: NOW }
    );
    expect(summary.level).toBe('healthy');
    expect(summary.monitoredFiles).toBe(1);
    expect(summary.uploadedFiles).toBe(1);
    expect(summary.staleCount).toBe(0);
    expect(summary.backingOffCount).toBe(0);
  });

  it('flags stale monitored files and files in backoff as warning', () => {
    const summary = summarizeSyncHealth(
      [
        makeRow({
          id: 'stale',
          title: 'Stale Doc',
          last_checked_at: '2026-12-31T03:40:00Z'
        }),
        makeRow({
          id: 'retry',
          title: 'Retry Sheet',
          consecutive_failures: 3,
          next_check_after: '2026-12-31T04:15:00Z',
          error_message: 'HTTP 429 rate limited'
        })
      ],
      { nowMs: NOW }
    );
    expect(summary.level).toBe('warning');
    expect(summary.staleCount).toBe(1);
    expect(summary.backingOffCount).toBe(1);
    expect(summary.attentionFiles.map((f) => f.id)).toEqual(['retry']);
  });

  it('marks error and access_lost files degraded and sorts attentionFiles by severity', () => {
    const summary = summarizeSyncHealth(
      [
        makeRow({ id: 'backoff', title: 'Retrying', consecutive_failures: 2 }),
        makeRow({
          id: 'err',
          title: 'Broken',
          status: 'error',
          consecutive_failures: 4,
          last_checked_at: '2026-12-31T03:59:00Z'
        }),
        makeRow({
          id: 'lost',
          title: 'Revoked',
          status: 'access_lost',
          last_synced_at: '2026-12-31T03:59:30Z'
        })
      ],
      { nowMs: NOW }
    );
    expect(summary.level).toBe('degraded');
    expect(summary.errorCount).toBe(1);
    expect(summary.accessLostCount).toBe(1);
    expect(summary.lastCheckedAt).toBe('2026-12-31T03:59:00Z');
    expect(summary.lastSyncedAt).toBe('2026-12-31T03:59:30Z');
    expect(summary.attentionFiles.map((f) => f.id)).toEqual(['lost', 'err', 'backoff']);
  });
});
