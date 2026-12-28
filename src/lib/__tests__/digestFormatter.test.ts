import { describe, expect, it } from 'vitest';
import { buildAlertDigestGroups, formatDigestText } from '../digestFormatter';
import type { WatchAlert } from '../../types/watch';

function makeAlert(overrides: Partial<WatchAlert>): WatchAlert {
  return {
    id: 'a1',
    user_id: 'u1',
    file_id: 'f1',
    rule_id: null,
    change_id: 'c1',
    rule_type: 'file_change',
    title: 'Updated',
    snippet: 'Changed line 1',
    location: null,
    is_read: false,
    push_status: 'sent',
    created_at: '2026-12-28T06:00:00.000Z',
    ...overrides
  };
}

describe('digestFormatter', () => {
  it('groups alerts by file and sorts newest first', () => {
    const groups = buildAlertDigestGroups([
      makeAlert({ id: '1', file_id: 'f-old', is_read: true, created_at: '2026-12-28T01:00:00.000Z' }),
      makeAlert({ id: '2', file_id: 'f-new', is_read: false, created_at: '2026-12-28T08:00:00.000Z' }),
      makeAlert({ id: '3', file_id: 'f-new', is_read: true, created_at: '2026-12-28T07:00:00.000Z' })
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0].fileId).toBe('f-new');
    expect(groups[0].alertCount).toBe(2);
    expect(groups[0].unreadCount).toBe(1);
  });

  it('formats readable digest text with file title overrides', () => {
    const text = formatDigestText([makeAlert({ file_id: 'f1', title: 'Budget edit' })], {
      f1: 'Q4 Budget.xlsx'
    });
    expect(text).toContain('Q4 Budget.xlsx');
    expect(text).toContain('1 alert');
  });
});
