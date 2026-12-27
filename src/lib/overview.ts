import type { ISODate } from './dates';
import { addMinor } from './money';
import { LIQUID, type Account, type Txn } from './types';

export interface OverviewRow {
  a: Account;
  /** Balance today; null when a family member's shared account has not reported one yet. */
  minor: number | null;
  /** Unused card / KMH limit; null when no limit is recorded. */
  freeLimitMinor: number | null;
  /** Earliest payment still planned for this debt. */
  next: { date: ISODate; amountMinor: number } | null;
  /** Planned payments left, 0 when the debt has no plan. */
  paymentsLeft: number;
}
export interface OverviewGroup { rows: OverviewRow[]; totalMinor: number }
export interface Overview { money: OverviewGroup; overdrawn: OverviewGroup; cards: OverviewGroup; loans: OverviewGroup; installments: OverviewGroup }

/**
 * The Özet tables: today's accounts by kind, adding up to the dashboard's figures. An overdrawn bank account is a
 * debt, so it is listed on its own: `money` totals to dashboard().availableMinor and the other four to −debtMinor.
 * `snapshotAccounts` are other members' shared accounts (balance = the one their owner reported).
 */
export function overview(accounts: Account[], bal: Map<string, number>, txns: Txn[], snapshotAccounts: Account[] = []): Overview {
  const g = (): OverviewGroup => ({ rows: [], totalMinor: 0 });
  const out: Overview = { money: g(), overdrawn: g(), cards: g(), loans: g(), installments: g() };
  const snap = new Set(snapshotAccounts.map((a) => a.id));
  for (const a of [...accounts.filter((x) => !snap.has(x.id)), ...snapshotAccounts]) {
    if (a.archived) continue;
    const minor = snap.has(a.id) ? a.balanceSnapshot?.minor ?? null : bal.get(a.id) ?? 0;
    const owed = Math.max(0, -(minor ?? 0));
    const liquid = LIQUID.includes(a.type);
    if (!liquid && a.type !== 'credit_card' && minor === 0) continue; // paid off
    const group = liquid ? (owed ? out.overdrawn : out.money) : a.type === 'credit_card' ? out.cards : a.type === 'loan' ? out.loans : out.installments;
    const planned = a.type === 'loan' || a.type === 'installment'
      ? txns.filter((t) => t.status === 'scheduled' && t.kind === 'debt_payment' && t.toAccountId === a.id).sort((x, y) => x.date.localeCompare(y.date)) : [];
    group.rows.push({
      a, minor,
      freeLimitMinor: a.limitMinor && minor !== null ? Math.max(0, a.limitMinor - owed) : null,
      next: planned[0] ? { date: planned[0].date, amountMinor: planned[0].amountMinor } : null,
      paymentsLeft: planned.length,
    });
    // an overpaid card is neither available money nor debt, as in dashboard()
    group.totalMinor = addMinor(group.totalMinor, liquid ? minor ?? 0 : -owed);
  }
  // largest first: a steady order that doesn't change when a record is edited
  for (const x of Object.values(out) as OverviewGroup[]) x.rows.sort((p, q) => Math.abs(q.minor ?? 0) - Math.abs(p.minor ?? 0) || p.a.name.localeCompare(q.a.name, 'tr'));
  return out;
}
