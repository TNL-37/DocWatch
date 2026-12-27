import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatCurrentIST, formatIST, IST_TIMEZONE } from '../time';

afterEach(() => {
  vi.useRealTimers();
});

describe('time helpers', () => {
  it('uses Asia/Kolkata as the IST timezone', () => {
    expect(IST_TIMEZONE).toBe('Asia/Kolkata');
  });

  it('handles missing and invalid timestamps gracefully', () => {
    expect(formatIST(null)).toBe('Not yet');
    expect(formatIST(undefined)).toBe('Not yet');
    expect(formatIST('')).toBe('Not yet');
    expect(formatIST('not-a-timestamp')).toBe('Unknown time');
  });

  it('converts UTC timestamps to IST including midnight date rollover', () => {
    const rolled = formatIST('2026-12-27T18:30:00.000Z');
    expect(rolled).toMatch(/28/);
    expect(rolled).toMatch(/Dec/i);
    expect(rolled).toMatch(/2026/);
    expect(rolled).toMatch(/12:00/);
    expect(rolled.endsWith(' IST')).toBe(true);

    const morning = formatIST('2026-06-15T06:15:00.000Z');
    expect(morning).toMatch(/15/);
    expect(morning).toMatch(/Jun/i);
    expect(morning).toMatch(/2026/);
    expect(morning).toMatch(/11:45/);
    expect(morning.endsWith(' IST')).toBe(true);
  });

  it('formats the current clock time in IST', () => {
    vi.useFakeTimers();
    const fixed = new Date('2026-10-02T09:05:00.000Z');
    vi.setSystemTime(fixed);
    expect(formatCurrentIST()).toBe(formatIST(fixed.toISOString()));
  });
});
