import { addDays, addMonths, monthKey, type ISODate } from './dates';
import { LIQUID, type Account, type Recurrence, type Txn } from './types';
import { virtualOccurrences } from './recurrence';
import { addMinor, sumMinor, toMinor } from './money';
import { catLabel, t as tl } from './lang';

/** Signed effect of one transaction on each account it touches. */
export function effects(t: Txn): [string, number][] {
  switch (t.kind) {
    case 'opening':
    case 'adjustment':
      return [[t.accountId, t.amountMinor]];
    case 'income':
      return [[t.accountId, t.amountMinor]];
    case 'expense':
    case 'interest':
      return [[t.accountId, -t.amountMinor]];
    case 'transfer':
      return [[t.accountId, -t.amountMinor], [t.toAccountId!, t.amountMinor]];
    case 'debt_payment':
      // Whole payment leaves the payer; only the principal part reduces the debt account.
      return [[t.accountId, -t.amountMinor], [t.toAccountId!, t.amountMinor - (t.costMinor ?? 0)]];
  }
}

/** Exact BigInt accumulation; each final balance is range-checked (order of entries can't cause a failure). */
export function balances(txns: Txn[], asOf?: ISODate): Map<string, number> {
  const acc = new Map<string, bigint>();
  for (const t of txns) {
    if (t.status !== 'posted' || (asOf && t.date > asOf)) continue;
    for (const [a, v] of effects(t)) acc.set(a, (acc.get(a) ?? 0n) + BigInt(v));
  }
  return new Map([...acc].map(([a, v]) => [a, toMinor(v)]));
}

/**
 * Income/expense totals. Excluded: opening balances, adjustments, transfers (incl. card repayments),
 * the principal part of debt payments, scheduled and cancelled items.
 * Credit-card purchases are expenses at purchase time (counted once); paying the card is a transfer.
 */
export function totals(txns: Txn[], from: ISODate, to: ISODate) {
  let income = 0n, expense = 0n;
  for (const t of txns) {
    if (t.status !== 'posted' || t.date < from || t.date > to) continue;
    if (t.kind === 'income') income += BigInt(t.amountMinor);
    else if (t.kind === 'expense' || t.kind === 'interest') expense += BigInt(t.amountMinor);
    else if (t.kind === 'debt_payment') expense += BigInt(t.costMinor ?? 0);
  }
  return { incomeMinor: toMinor(income), expenseMinor: toMinor(expense), netMinor: toMinor(income - expense) };
}

export interface ProjectionItem { date: ISODate; label: string; deltaMinor: number; source: 'planned' | 'recurring' | 'overdue' }
export interface ProjectionMonth { month: string; inflowMinor: number; outflowMinor: number; endMinor: number; items: ProjectionItem[] }

export interface Dashboard {
  availableMinor: number;
  debtMinor: number;
  netMinor: number;
  liquidNowMinor: number;
  unusedLimitsMinor: number;
  projection: ProjectionMonth[];
  overdue: Txn[];
}

/**
 * Two kinds of accounts, never mixed:
 *  - ledger accounts (`accounts`): balance computed from `txns` — pass only accounts whose full history you own.
 *  - snapshot accounts (`snapshotAccounts`): other members' family-shared accounts; their balance is the owner's
 *    `balanceSnapshot`. Any individually shared transactions of theirs are NOT added again.
 * - available: positive balances of cash/bank accounts only. Unused card / KMH limits are excluded.
 * - debt: every negative balance (KMH usage, card debt, loan & installment principal).
 * - projection: liquid balance (signed) moved by scheduled items and future recurring occurrences
 *   that touch cash/bank accounts. Overdue scheduled items are assumed to happen in the first month.
 */
export function dashboard(ledgerAccounts: Account[], txns: Txn[], recurrences: Recurrence[], today: ISODate, months = 6, snapshotAccounts: Account[] = []): Dashboard {
  // Archived accounts are out of every figure, including projection deltas.
  snapshotAccounts = snapshotAccounts.filter((a) => !a.archived);
  const snapIds = new Set(snapshotAccounts.map((a) => a.id));
  const accounts = ledgerAccounts.filter((a) => !snapIds.has(a.id) && !a.archived);
  const ledgerIds = new Set(accounts.map((a) => a.id));
  // Only transactions that belong to ledger accounts move balances/projection.
  txns = txns.filter((t) => ledgerIds.has(t.accountId) || (t.toAccountId != null && ledgerIds.has(t.toAccountId)));
  const bal = balances(txns, today);
  for (const a of snapshotAccounts) bal.set(a.id, a.balanceSnapshot?.minor ?? 0);
  const liquidIds = new Set(accounts.filter((a) => LIQUID.includes(a.type)).map((a) => a.id));
  let available = 0n, debt = 0n, liquidNow = 0n, unused = 0n;
  for (const a of [...accounts, ...snapshotAccounts]) {
    if (a.archived) continue;
    const b = bal.get(a.id) ?? 0;
    if (snapIds.has(a.id)) {
      if (LIQUID.includes(a.type)) { available += BigInt(Math.max(0, b)); liquidNow += BigInt(b); }
      debt += BigInt(Math.max(0, -b));
      continue;
    }
    if (liquidIds.has(a.id)) { available += BigInt(Math.max(0, b)); liquidNow += BigInt(b); }
    debt += BigInt(Math.max(0, -b));
    if (a.limitMinor && (a.type === 'credit_card' || a.type === 'bank')) unused += BigInt(Math.max(0, a.limitMinor - Math.max(0, -b)));
  }

  const liquidDelta = (accId: string | null | undefined, v: number) => (accId && liquidIds.has(accId) ? v : 0);
  const accName = (id?: string | null) => accounts.find((a) => a.id === id)?.name ?? '?';
  const label = (t: Pick<Txn, 'kind' | 'note' | 'category' | 'toAccountId'>) =>
    t.note || (t.category && catLabel(t.category)) || (t.kind === 'debt_payment' ? tl(`${accName(t.toAccountId)} ödemesi`, `Pembayaran ${accName(t.toAccountId)}`)
      : t.kind === 'transfer' ? tl(`${accName(t.toAccountId)} hesabına transfer`, `Transfer ke ${accName(t.toAccountId)}`)
      : t.kind === 'income' ? tl('Gelir', 'Pemasukan') : t.kind === 'expense' ? tl('Gider', 'Pengeluaran') : t.kind);
  const deltaOf = (t: Txn) => effects(t).reduce((s, [acc, v]) => s + liquidDelta(acc, v), 0);

  const end = addMonths(today, months);
  const items: ProjectionItem[] = [];
  const overdue: Txn[] = [];
  const known = new Set(txns.map((t) => t.id));
  for (const t of txns) {
    // Future-dated POSTED items are not in today's balance; they belong in the projection.
    if (t.status === 'posted' && t.date > today && t.date <= end) {
      const d = deltaOf(t);
      if (d !== 0) items.push({ date: t.date, label: label(t), deltaMinor: d, source: 'planned' });
      continue;
    }
    if (t.status !== 'scheduled' || t.date > end) continue;
    const d = deltaOf(t);
    if (t.date < today) overdue.push(t);
    if (d !== 0) items.push({ date: t.date < today ? today : t.date, label: label(t), deltaMinor: d, source: t.date < today ? 'overdue' : 'planned' });
  }
  for (const r of recurrences) {
    if (!r.active) continue;
    // From the materialization cursor: occurrences that are due but not generated yet (offline, job not run)
    // count as overdue in the current month. Persisted ids are never counted twice.
    const from = r.generatedThrough ?? addDays(r.startDate, -1);
    for (const o of virtualOccurrences(r, from, end)) {
      if (known.has(o.id)) continue;
      const fake = { kind: r.kind, accountId: r.accountId, toAccountId: r.toAccountId, amountMinor: o.amountMinor } as Txn;
      const d = deltaOf(fake);
      if (d !== 0) items.push({ date: o.date < today ? today : o.date, label: label({ ...r, toAccountId: r.toAccountId }), deltaMinor: d, source: o.date < today ? 'overdue' : 'recurring' });
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date));

  const projection: ProjectionMonth[] = [];
  let running = toMinor(liquidNow);
  for (let i = 0; i < months; i++) {
    const mk = monthKey(addMonths(today, i));
    const mItems = items.filter((it) => monthKey(it.date) === mk);
    const inflow = sumMinor(mItems.filter((x) => x.deltaMinor > 0).map((x) => x.deltaMinor));
    const outflow = sumMinor(mItems.filter((x) => x.deltaMinor < 0).map((x) => -x.deltaMinor));
    running = addMinor(running, inflow - outflow);
    projection.push({ month: mk, inflowMinor: inflow, outflowMinor: outflow, endMinor: running, items: mItems });
  }
  return { availableMinor: toMinor(available), debtMinor: toMinor(debt), netMinor: toMinor(available - debt), liquidNowMinor: toMinor(liquidNow), unusedLimitsMinor: toMinor(unused), projection, overdue };
}

export interface DebtProgress {
  /** 0..1, 1 = all of the starting debt is paid */
  ratio: number;
  /** 0 = red, 130 = green */
  hue: number;
  state: 'no-debt' | 'progress' | 'new-debt' | 'increased';
  paidMinor: number;
  label: string;
}

/** Debt reduction against a starting balance. Handles a zero baseline and debt added after the baseline. */
export function debtProgress(baselineMinor: number, currentMinor: number): DebtProgress {
  if (baselineMinor <= 0) {
    if (currentMinor <= 0) return { ratio: 1, hue: 130, state: 'no-debt', paidMinor: 0, label: 'Borç yok' };
    return { ratio: 0, hue: 0, state: 'new-debt', paidMinor: 0, label: 'Başlangıçtan sonra yeni borç' };
  }
  if (currentMinor > baselineMinor) return { ratio: 0, hue: 0, state: 'increased', paidMinor: baselineMinor - currentMinor, label: 'Borç başlangıca göre arttı' };
  const ratio = (baselineMinor - currentMinor) / baselineMinor;
  return { ratio, hue: Math.round(130 * ratio), state: currentMinor === 0 ? 'no-debt' : 'progress', paidMinor: baselineMinor - currentMinor, label: `%${Math.floor(ratio * 100)} ödendi` };
}
