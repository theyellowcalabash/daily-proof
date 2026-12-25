// Calendar dates are plain 'YYYY-MM-DD' strings and months are 'YYYY-MM'.
// All arithmetic is done in UTC so daylight saving never shifts a day.

export type ISODate = string;
export type ISOMonth = string;

const DAY_MS = 86_400_000;

export const isDate = (s: unknown): s is ISODate =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

export const isMonth = (s: unknown): s is ISOMonth => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

export const monthOf = (date: ISODate): ISOMonth => date.slice(0, 7);
export const dayOf = (date: ISODate): number => Number(date.slice(8, 10));

export function addDays(date: ISODate, n: number): ISODate {
  return new Date(Date.parse(date) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from a to b (positive when b is later). */
export const daysBetween = (a: ISODate, b: ISODate): number => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);

export function addMonths(month: ISOMonth, n: number): ISOMonth {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

export function daysInMonth(month: ISOMonth): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export const datesInMonth = (month: ISOMonth): ISODate[] =>
  Array.from({ length: daysInMonth(month) }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);

/** 0 = Monday … 6 = Sunday. */
export const weekdayOf = (date: ISODate): number => (new Date(date).getUTCDay() + 6) % 7;

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** The calendar date it currently is in a time zone. */
export function dateInZone(at: Date, timeZone: string): ISODate {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Minutes after midnight in a time zone. */
export function minutesInZone(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return get('hour') * 60 + get('minute');
}
