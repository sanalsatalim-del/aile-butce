import { addDays, addMonths, daysInMonth, type ISODate } from './dates';
import { divRound, applyRate } from './money';
import { effects } from './ledger';
import type { Account, KmhTerms, Txn } from './types';

/**
 * KMH (kredili mevduat / ek hesap) interest — conventions (docs/CALCULATIONS.md):
 *  - faiz = Σ over days (|interest-bearing principal of the day| × that day's monthly rate) / 30
 *  - No interest on interest (Tüketicinin Korunması Hakkında Kanun m.4/7): previously charged interest and
 *    taxes are tracked separately and never bear interest. Payments settle unpaid charges first.
 *  - Day count: 'includeRepaymentDay' (default; the day a negative balance is repaid still bears interest,
 *    as documented by e.g. İş Bankası) or 'endOfDay' (only days whose closing balance is negative).
 *    Within a day, outflows are assumed before inflows (same-day use bears one day). Weekend/holiday value-date
 *    shifts are NOT modelled (needs each bank's calendar); confirm with the bank's figure.
 *  - Rates: base monthly rate, plus dated rateChanges applied from their fromDate (never retroactively).
 *  - KKDF and BSMV are on the interest. Exact BigInt arithmetic; one half-up rounding per component.
 */
export interface KmhAccrual {
  periodStart: ISODate;
  periodEnd: ISODate;
  daysUsed: number;
  sumNegativeMinorDays: number;
  interestMinor: number;
  kkdfMinor: number;
  bsmvMinor: number;
  totalMinor: number;
}

export interface KmhDay { date: ISODate; balanceMinor: number; principalMinor: number; ratePpm: number }

export function rateOn(terms: KmhTerms, date: ISODate): number {
  let rate = terms.monthlyRatePpm;
  const changes = (Array.isArray(terms.rateChanges) ? terms.rateChanges : []).filter((c) => c && typeof c.fromDate === 'string' && Number.isInteger(c.monthlyRatePpm)).sort((a, b) => a.fromDate.localeCompare(b.fromDate));
  for (const c of changes) if (c.fromDate <= date) rate = c.monthlyRatePpm;
  return rate;
}

/**
 * Rate history after setting `ppm` from `from`. The entry for the same date is replaced (even by a rate equal to
 * today's); otherwise it is compared with the rate in force ON that date. Never retroactive.
 * null = nothing to change; 'full' = would be a 7th dated change.
 */
export function withRateChange(k: KmhTerms, from: ISODate, ppm: number): KmhTerms['rateChanges'] | null | 'full' {
  const old = k.rateChanges ?? [];
  const history = old.filter((c) => c.fromDate !== from);
  if (history.length === old.length && ppm === rateOn(k, from)) return null;
  if (history.length >= 6) return 'full';
  return [...history, { fromDate: from, monthlyRatePpm: ppm }].sort((x, y) => x.fromDate.localeCompare(y.fromDate));
}

/** Accrual from per-day rows (principal ≤ 0). Also accepts plain {date, balanceMinor} rows (principal = balance). */
export function kmhAccrual(daily: { date: ISODate; balanceMinor: number; principalMinor?: number; ratePpm?: number }[], terms: KmhTerms): Omit<KmhAccrual, 'periodStart' | 'periodEnd'> {
  let weighted = 0n, sum = 0n, days = 0;
  for (const d of daily) {
    const p = d.principalMinor ?? d.balanceMinor;
    if (p >= 0) continue;
    const abs = BigInt(-p);
    sum += abs;
    weighted += abs * BigInt(d.ratePpm ?? rateOn(terms, d.date));
    days++;
  }
  const interest = Number(divRound(weighted, 1_000_000n * BigInt(terms.dayBasis)));
  const kkdf = applyRate(interest, terms.kkdfPpm);
  const bsmv = applyRate(interest, terms.bsmvPpm);
  return { daysUsed: days, sumNegativeMinorDays: Number(sum), interestMinor: interest, kkdfMinor: kkdf, bsmvMinor: bsmv, totalMinor: interest + kkdf + bsmv };
}

/** End-of-day balance for each day in [start, end], from posted transactions. */
export function dailyBalances(accountId: string, txns: Txn[], start: ISODate, end: ISODate, excludeIds = new Set<string>()): { date: ISODate; balanceMinor: number }[] {
  const byDate = new Map<ISODate, number>();
  let before = 0;
  for (const t of txns) {
    if (t.status !== 'posted' || excludeIds.has(t.id) || t.date > end) continue;
    for (const [acc, v] of effects(t)) {
      if (acc !== accountId) continue;
      if (t.date < start) before += v;
      else byDate.set(t.date, (byDate.get(t.date) ?? 0) + v);
    }
  }
  const out: { date: ISODate; balanceMinor: number }[] = [];
  let bal = before;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    bal += byDate.get(d) ?? 0;
    out.push({ date: d, balanceMinor: bal });
  }
  return out;
}

const isCharge = (t: Txn, accountId: string) => t.kind === 'interest' && t.accountId === accountId;

/**
 * Interest-bearing principal per day in [start, end]. Charges (kind 'interest' on this account: KMH accruals or
 * interest the user entered) are kept in a separate bucket that inflows pay off first and that never bears interest.
 */
export function interestDays(accountId: string, txns: Txn[], start: ISODate, end: ISODate, terms: KmhTerms): KmhDay[] {
  const flows = new Map<ISODate, { in: number; out: number; charge: number }>();
  let first: ISODate | null = null;
  for (const t of txns) {
    if (t.status !== 'posted' || t.date > end) continue;
    for (const [acc, v] of effects(t)) {
      if (acc !== accountId) continue;
      const f = flows.get(t.date) ?? { in: 0, out: 0, charge: 0 };
      if (isCharge(t, accountId)) f.charge += -v;
      else if (v > 0) f.in += v;
      else f.out += v;
      flows.set(t.date, f);
      if (!first || t.date < first) first = t.date;
    }
  }
  const out: KmhDay[] = [];
  if (!first) return out;
  let bal = 0, unpaid = 0, prevPrincipal = 0;
  const includeRepaymentDay = (terms.dayCount ?? 'includeRepaymentDay') === 'includeRepaymentDay';
  for (let d: ISODate = first < start ? first : start; d <= end; d = addDays(d, 1)) {
    const f = flows.get(d);
    // Intraday low: order within a day is unknown, so outflows are assumed before inflows (a same-day
    // borrow-and-repay still bears one day of interest). Charges never bear interest.
    const intradayLow = f ? Math.min(0, bal + f.out + unpaid) : 0;
    if (f) {
      bal += f.in + f.out - f.charge;
      unpaid = Math.max(0, unpaid - f.in) + f.charge;
    }
    unpaid = Math.min(unpaid, Math.max(0, -bal)); // charges can't exceed what is actually owed
    const endPrincipal = Math.min(0, bal + unpaid);
    const principal = includeRepaymentDay ? Math.min(endPrincipal, prevPrincipal, intradayLow) : endPrincipal;
    prevPrincipal = endPrincipal;
    if (d >= start) out.push({ date: d, balanceMinor: bal, principalMinor: principal, ratePpm: rateOn(terms, d) });
  }
  return out;
}

/** Statement date in the month of `d` (statementDay clamped to month end). */
function statementIn(d: ISODate, day: number): ISODate {
  const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
  return `${d.slice(0, 7)}-${String(Math.min(day, daysInMonth(y, m))).padStart(2, '0')}`;
}

/** Completed periods (end < today) starting at `since`. A period ends on a statement date. */
export function completedPeriods(statementDay: number, since: ISODate, today: ISODate): [ISODate, ISODate][] {
  const out: [ISODate, ISODate][] = [];
  let end = statementIn(since, statementDay);
  if (end < since) end = statementIn(addMonths(since.slice(0, 7) + '-01', 1), statementDay);
  for (let i = 0; i < 240 && end < today; i++) {
    const prevEnd = statementIn(addMonths(end.slice(0, 7) + '-01', -1), statementDay);
    const start = addDays(prevEnd, 1) < since ? since : addDays(prevEnd, 1);
    out.push([start, end]);
    end = statementIn(addMonths(end.slice(0, 7) + '-01', 1), statementDay);
  }
  return out;
}

export const accrualId = (accountId: string, periodEnd: ISODate) => `kmh_${accountId}_${periodEnd}`;

export interface KmhPlan {
  creates: Txn[];
  /** Unconfirmed estimates whose amount changed after backdated entries (cancelled when it becomes zero). */
  updates: { id: string; amountMinor: number; status: 'posted' | 'cancelled'; details: Record<string, number | string> }[];
}

function details(start: ISODate, end: ISODate, a: Omit<KmhAccrual, 'periodStart' | 'periodEnd'>, terms: KmhTerms, endDate: ISODate) {
  return { periodStart: start, periodEnd: end, daysUsed: a.daysUsed, sumNegativeMinorDays: a.sumNegativeMinorDays, interestMinor: a.interestMinor, kkdfMinor: a.kkdfMinor, bsmvMinor: a.bsmvMinor, monthlyRatePpm: rateOn(terms, endDate) };
}

/** Statement dates s with a <= s <= b. */
function statementDatesBetween(a: ISODate, b: ISODate, day: number): ISODate[] {
  const out: ISODate[] = [];
  let s = statementIn(a, day);
  if (s < a) s = statementIn(addMonths(a.slice(0, 7) + '-01', 1), day);
  for (let i = 0; i < 600 && s <= b; i++) {
    out.push(s);
    s = statementIn(addMonths(s.slice(0, 7) + '-01', 1), day);
  }
  return out;
}

/**
 * What to create and correct so KMH charges match the ledger:
 *  - existing estimates (estimate:true, not manual) are recalculated in order and corrected under the SAME id
 *    (cancelled when they become zero); bank-confirmed charges are kept as entered;
 *  - EVERY completed day of the account's history that no accrual covers is reconciled — later periods, earlier
 *    history added by backdated entries, and periods that used to be zero.
 *    Uncovered intervals are split at statement dates; an interval that ends where a covered period begins is
 *    closed there. Changing the statement day therefore never re-charges a covered day.
 * Deterministic ids + create-if-absent writes make concurrent runs (devices, scheduled job) safe.
 */
export function kmhPlan(account: Account, txns: Txn[], today: ISODate): KmhPlan {
  const plan: KmhPlan = { creates: [], updates: [] };
  if (account.type !== 'bank' || !account.kmh) return plan;
  const terms = account.kmh;
  const prefix = `kmh_${account.id}_`;
  const base = txns.filter((t) => !t.id.startsWith(prefix));
  const periodOf = (t: Txn): [ISODate, ISODate] => {
    const end = typeof t.details?.periodEnd === 'string' ? t.details.periodEnd : t.date;
    return [typeof t.details?.periodStart === 'string' ? t.details.periodStart : end, end];
  };
  const accruals = txns.filter((t) => t.id.startsWith(prefix));
  const first = base.filter((t) => t.status === 'posted' && effects(t).some(([x]) => x === account.id)).map((t) => t.date).sort()[0];
  const lastDay = addDays(today, -1);

  // uncovered intervals of [first, lastDay]
  const gaps: [ISODate, ISODate][] = [];
  if (first) {
    const covered = accruals.map(periodOf).sort((a, b) => a[0].localeCompare(b[0]));
    let cursor = first;
    for (const [cs, ce] of covered) {
      if (cursor < cs) {
        const gEnd = addDays(cs, -1) < lastDay ? addDays(cs, -1) : lastDay;
        if (cursor <= gEnd) {
          let st = cursor;
          for (const e of statementDatesBetween(cursor, gEnd, terms.statementDay)) { gaps.push([st, e]); st = addDays(e, 1); }
          if (st <= gEnd) gaps.push([st, gEnd]); // closes where the covered period begins
        }
      }
      if (addDays(ce, 1) > cursor) cursor = addDays(ce, 1);
    }
    if (cursor <= lastDay) {
      let st = cursor;
      for (const e of statementDatesBetween(cursor, lastDay, terms.statementDay)) { gaps.push([st, e]); st = addDays(e, 1); }
      // the rest is the current, not yet completed period
    }
  }

  type Seg = { kind: 'existing'; t: Txn; start: ISODate; end: ISODate } | { kind: 'gap'; start: ISODate; end: ISODate };
  const segs: Seg[] = [
    ...accruals.map((t): Seg => { const [s, e] = periodOf(t); return { kind: 'existing', t, start: s, end: e }; }),
    ...gaps.map(([s, e]): Seg => ({ kind: 'gap', start: s, end: e })),
  ].sort((a, b) => a.end.localeCompare(b.end));

  const working = [...base];
  for (const seg of segs) {
    if (seg.kind === 'existing') {
      const acc = seg.t;
      const confirmed = acc.estimate !== true || acc.manual === true || typeof acc.details?.periodStart !== 'string';
      if (confirmed) { if (acc.status === 'posted') working.push(acc); continue; }
      const a = kmhAccrual(interestDays(account.id, working, seg.start, seg.end, terms), terms);
      const status = a.totalMinor > 0 ? 'posted' : 'cancelled';
      const amountMinor = a.totalMinor > 0 ? a.totalMinor : acc.amountMinor;
      if (status !== acc.status || amountMinor !== acc.amountMinor) plan.updates.push({ id: acc.id, amountMinor, status, details: details(seg.start, seg.end, a, terms, seg.end) });
      if (status === 'posted') working.push({ ...acc, amountMinor, status });
      continue;
    }
    const a = kmhAccrual(interestDays(account.id, working, seg.start, seg.end, terms), terms);
    if (a.totalMinor <= 0) continue;
    const id = accrualId(account.id, seg.end);
    const t: Txn = {
      id,
      ownerUid: account.ownerUid,
      familyId: account.familyId,
      share: 'private', // account sharing never exposes its transactions
      kind: 'interest',
      status: 'posted',
      date: seg.end,
      accountId: account.id,
      amountMinor: a.totalMinor,
      category: 'Faiz ve vergi',
      note: 'KMH faizi + KKDF + BSMV (tahmini)',
      estimate: true,
      scheduleRef: id,
      details: details(seg.start, seg.end, a, terms, seg.end),
    };
    plan.creates.push(t);
    working.push(t);
  }
  return plan;
}

/** New accrual records only (kept for callers that just create). */
export const pendingKmhAccruals = (account: Account, txns: Txn[], today: ISODate): Txn[] => kmhPlan(account, txns, today).creates;
