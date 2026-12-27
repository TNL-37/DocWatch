export const IST_TIMEZONE = 'Asia/Kolkata';

const fullFormatter = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST_TIMEZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true
});

export function formatIST(isoValue: string | null | undefined): string {
  if (!isoValue) {
    return 'Not yet';
  }
  const parsed = new Date(isoValue);
  if (Number.isNaN(parsed.getTime())) {
    return 'Unknown time';
  }
  return `${fullFormatter.format(parsed)} IST`;
}

export function formatCurrentIST(): string {
  return `${fullFormatter.format(new Date())} IST`;
}