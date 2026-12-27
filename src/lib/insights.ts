import { addDays, addMonths, diffDays, monthKey, type ISODate } from './dates';
import { totals } from './ledger';
import { addMinor, toMinor } from './money';
import { virtualOccurrences } from './recurrence';
import type { Recurrence, Txn } from './types';

// Read-only views over the caller's OWN records (the same set the dashboard uses). Same counting rules as totals():
// transfers, openings, adjustments and debt principal are not spending; a debt payment counts only its cost part.

const spendOf = (t: Txn) => (t.status !== 'posted' ? 0 : t.kind === 'expense' || t.kind === 'interest' ? t.amountMinor : t.kind === 'debt_payment' ? t.costMinor ?? 0 : 0);
const catOf = (t: Pick<Txn, 'category' | 'kind'>) => t.category || (t.kind === 'interest' ? 'Faiz ve vergi' : 'Diğer');

function sumBy(txns: Txn[], value: (t: Txn) => number, from: ISODate, to: ISODate) {
  const m = new Map<string, bigint>();
  for (const t of txns) {
    const v = value(t);
    if (v > 0 && t.date >= from && t.date <= to) m.set(catOf(t), (m.get(catOf(t)) ?? 0n) + BigInt(v));
  }
  return [...m].map(([category, v]) => ({ category, minor: toMinor(v) })).sort((a, b) => b.minor - a.minor);
}

/** Spending of the Monday–Sunday week containing `day` (nothing after `upTo`) per category and day. */
export function weekSpend(txns: Txn[], day: ISODate, upTo: ISODate = day) {
  const start = addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const rows = new Map<string, bigint[]>();
  for (const t of txns) {
    const v = spendOf(t), i = diffDays(start, t.date);
    if (!v || i < 0 || i > 6 || t.date > upTo) continue;
    const row = rows.get(catOf(t)) ?? Array<bigint>(7).fill(0n);
    row[i] += BigInt(v);
    rows.set(catOf(t), row);
  }
  return {
    days,
    rows: [...rows].map(([category, r]) => ({ category, days: r.map(toMinor), totalMinor: toMinor(r.reduce((a, b) => a + b, 0n)) })).sort((a, b) => b.totalMinor - a.totalMinor),
  };
}

export const expenseByCategory = (txns: Txn[], from: ISODate, to: ISODate) => sumBy(txns, spendOf, from, to);
export const incomeBySource = (txns: Txn[], from: ISODate, to: ISODate) => sumBy(txns, (t) => (t.status === 'posted' && t.kind === 'income' ? t.amountMinor : 0), from, to);

/** First day of the month `n - 1` months back: the start of an n-month window that ends today. */
export const windowStart = (today: ISODate, n: number) => `${monthKey(addMonths(today, -(n - 1)))}-01`;

/** Income and expense per month for the last n months (the current month up to today). */
export function monthlyFlow(txns: Txn[], today: ISODate, n: number) {
  return Array.from({ length: n }, (_, i) => {
    const month = monthKey(addMonths(today, i - (n - 1)));
    return { month, ...totals(txns, `${month}-01`, i === n - 1 ? today : `${month}-31`) };
  });
}

/**
 * "What if" over the month-end forecast, never stored: `extraMinor` is added every month (negative = spend more),
 * `onceMinor` is spent once in the first month. Returns today's start followed by each scenario month end.
 */
export function scenario(startMinor: number, months: readonly { endMinor: number }[], extraMinor: number, onceMinor: number): number[] {
  return [startMinor, ...months.map((m, i) => addMinor(addMinor(m.endMinor, extraMinor * (i + 1)), -onceMinor))];
}

export interface CalItem { id: string; date: ISODate; kind: Txn['kind']; label: string; amountMinor: number; state: 'posted' | 'planned' | 'overdue'; txn?: Txn }

/**
 * Everything dated in `month` (YYYY-MM): stored transactions (cancelled ones left out) plus recurring occurrences not
 * generated yet. `amountMinor` is signed from the owner's view: income +, spending and payments −, transfers 0-signed +.
 */
export function monthItems(txns: Txn[], recurrences: Recurrence[], month: string, today: ISODate): CalItem[] {
  const out: CalItem[] = [];
  const state = (status: string, date: ISODate) => (status === 'posted' ? 'posted' as const : date < today ? 'overdue' as const : 'planned' as const);
  const sign = (kind: Txn['kind'], v: number) => (kind === 'income' || kind === 'transfer' || kind === 'opening' || kind === 'adjustment' ? v : -v);
  for (const t of txns) {
    if (t.status === 'cancelled' || monthKey(t.date) !== month) continue;
    out.push({ id: t.id, date: t.date, kind: t.kind, label: t.note || t.merchant || catOf(t), amountMinor: sign(t.kind, t.amountMinor), state: state(t.status, t.date), txn: t });
  }
  const known = new Set(txns.map((t) => t.id));
  for (const r of recurrences) {
    if (!r.active) continue;
    for (const o of virtualOccurrences(r, r.generatedThrough ?? addDays(r.startDate, -1), `${month}-31`)) {
      if (monthKey(o.date) === month && !known.has(o.id)) out.push({ id: o.id, date: o.date, kind: r.kind, label: r.note || catOf(r), amountMinor: sign(r.kind, o.amountMinor), state: state('scheduled', o.date) });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
