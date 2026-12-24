const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const UNITS: [seconds: number, label: string][] = [
  [365 * DAY, 'y'],
  [30 * DAY, 'mo'],
  [7 * DAY, 'w'],
  [DAY, 'd'],
  [HOUR, 'h'],
  [MINUTE, 'm'],
];

/** How long ago, short: "2m ago", "4h ago", "1d ago" ("now" in the first minute) */
export function formatShortAgo(date: Date | string | number): string {
  const seconds = (Date.now() - new Date(date).getTime()) / 1000;
  for (const [unit, label] of UNITS) {
    if (seconds >= unit) return `${Math.floor(seconds / unit)}${label} ago`;
  }
  return 'now';
}

/** The date, short: "12/24/26" */
export function formatShortDate(date: Date | string | number): string {
  const day = new Date(date);
  return `${day.getMonth() + 1}/${day.getDate()}/${String(day.getFullYear()).slice(-2)}`;
}
