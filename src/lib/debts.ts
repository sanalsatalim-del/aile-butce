import type { ISODate } from './dates';
import { installmentSchedule, loanSchedule } from './loan';
import type { Account, Txn } from './types';

/** JSON with object keys sorted: the same value read from the cache and from the server compares equal. */
export const stableJson = (x: unknown): string =>
  JSON.stringify(x ?? null, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([p], [q]) => (p < q ? -1 : 1))) : v));

export const scheduleTxnId = (accountId: string, n: number) => `sch_${accountId}_${n}`;

/**
 * Scheduled debt_payment transactions for a loan / installment account's remaining payments.
 * The account's existing balance (opening or disbursement) is the debt; these payments only settle it,
 * so the same debt is never counted twice. Sum of principal parts == remaining balance.
 */
export function debtScheduleTxns(a: Account): Txn[] {
  // Always private: sharing an account shares its balance, never its payments.
  const base = { ownerUid: a.ownerUid, familyId: a.familyId, share: 'private' as const, status: 'scheduled' as const, kind: 'debt_payment' as const, toAccountId: a.id, manual: false };
  if (a.type === 'loan' && a.loan) {
    return loanSchedule(a.loan).rows.slice(Math.max(0, Math.trunc(a.loan.paidCount) || 0)).map((r) => ({
      ...base,
      id: scheduleTxnId(a.id, r.n),
      date: r.date,
      occurrenceDate: r.date,
      accountId: a.loan!.payFromAccountId,
      amountMinor: r.paymentMinor,
      costMinor: r.interestMinor + r.kkdfMinor + r.bsmvMinor,
      category: 'Kredi taksiti',
      note: `${a.name} ${r.n}/${a.loan!.termCount}. taksit`,
      scheduleRef: `${a.id}#${r.n}`,
      details: { principalMinor: r.principalMinor, interestMinor: r.interestMinor, kkdfMinor: r.kkdfMinor, bsmvMinor: r.bsmvMinor },
    }));
  }
  if (a.type === 'installment' && a.installment) {
    return installmentSchedule(a.installment).rows.map((r) => ({
      ...base,
      id: scheduleTxnId(a.id, r.n),
      date: r.date,
      occurrenceDate: r.date,
      accountId: a.installment!.payFromAccountId,
      amountMinor: r.paymentMinor,
      costMinor: 0,
      category: 'Taksit',
      note: `${a.name} ${r.n}/${a.installment!.termCount}. taksit`,
      scheduleRef: `${a.id}#${r.n}`,
    }));
  }
  return [];
}

/**
 * Installment number -> principal actually settled by its posted schedule item (amount - interest/tax part).
 * With `asOf`, only items dated up to that day — the same day the balance is taken on.
 */
export function postedSchedulePrincipal(accountId: string, txns: Txn[], asOf?: ISODate): Map<number, number> {
  const prefix = `sch_${accountId}_`;
  const out = new Map<number, number>();
  for (const t of txns) {
    // only what actually reached THIS debt: an item edited into a payment to another account settles nothing here
    if (t.status !== 'posted' || !t.id.startsWith(prefix) || t.kind !== 'debt_payment' || t.toAccountId !== accountId || (asOf && t.date > asOf)) continue;
    const n = Number(t.id.slice(prefix.length));
    if (Number.isInteger(n)) out.set(n, t.amountMinor - (t.costMinor ?? 0));
  }
  return out;
}

/**
 * Remaining principal implied by the plan — must equal the account's current debt.
 * A row is paid if its schedule item was posted (counts the principal ACTUALLY settled, which may differ from the
 * plan when the user entered the real amount) or, before the app, if it is within paidCount.
 */
export function planRemainingMinor(a: Account, posted: Map<number, number> = new Map()): number | null {
  if (a.type === 'loan' && a.loan) {
    const s = loanSchedule(a.loan);
    const paidCount = Math.max(0, Math.trunc(a.loan.paidCount) || 0);
    return s.rows.reduce((rem, r) => (posted.has(r.n) ? rem - posted.get(r.n)! : r.n <= paidCount ? rem - r.principalMinor : rem), a.loan.principalMinor);
  }
  if (a.type === 'installment' && a.installment) {
    const all = installmentSchedule({ ...a.installment, paidCount: 0 }).rows;
    const paidCount = Math.max(0, Math.trunc(a.installment.paidCount) || 0);
    return all.reduce((rem, r) => (posted.has(r.n) ? rem - posted.get(r.n)! : r.n <= paidCount ? rem - r.paymentMinor : rem), a.installment.totalMinor);
  }
  return null;
}

/**
 * When a plan is attached to a debt that already has a balance (e.g. from the opening sheet), we never add a
 * second debt. If the balances differ, the caller offers a one-off adjustment of exactly this delta.
 */
export function planBalanceDelta(currentBalanceMinor: number, a: Account, posted: Map<number, number> = new Map()): number {
  const remaining = planRemainingMinor(a, posted);
  if (remaining === null) return 0;
  return -remaining - currentBalanceMinor || 0; // never -0
}

export function openingDate(txns: Txn[]): ISODate | null {
  return txns.filter((t) => t.kind === 'opening').map((t) => t.date).sort()[0] ?? null;
}
