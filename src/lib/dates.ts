// Dates are calendar days as ISO strings "YYYY-MM-DD" in Europe/Istanbul. No times, no timezone drift.

import { locale } from './lang';

export type ISODate = string;

export function todayTR(now = new Date()): ISODate {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function parts(d: ISODate): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) throw new Error(`Geçersiz tarih: ${d}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isValidDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y, m, day] = parts(d);
  return m >= 1 && m <= 12 && day >= 1 && day <= daysInMonth(y, m);
}

const iso = (y: number, m: number, d: number) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Adds months keeping the day, clamped to month end (31 Oca + 1 ay = 28/29 Şub). `anchorDay` keeps 31 across short months. */
export function addMonths(d: ISODate, n: number, anchorDay?: number): ISODate {
  const [y, m, day] = parts(d);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12), nm = (total % 12) + 1;
  return iso(ny, nm, Math.min(anchorDay ?? day, daysInMonth(ny, nm)));
}

export function addDays(d: ISODate, n: number): ISODate {
  const [y, m, day] = parts(d);
  const t = new Date(Date.UTC(y, m - 1, day + n));
  return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function diffDays(a: ISODate, b: ISODate): number {
  const [y1, m1, d1] = parts(a), [y2, m2, d2] = parts(b);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

export const monthKey = (d: ISODate) => d.slice(0, 7);
export const dayOf = (d: ISODate) => parts(d)[2];

export function formatDateTR(d: ISODate, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' }): string {
  const [y, m, day] = parts(d);
  return new Intl.DateTimeFormat(locale(), { ...opts, timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, day)));
}

export function formatMonthTR(key: string): string {
  return formatDateTR(key + '-01', { month: 'long', year: 'numeric' });
}
