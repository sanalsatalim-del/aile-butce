import { describe, expect, it } from 'vitest';
import { balances, dashboard } from '../../src/lib/ledger';
import { overview, type OverviewGroup } from '../../src/lib/overview';
import type { Account, AccountType, Txn } from '../../src/lib/types';

const own = { ownerUid: 'u', familyId: null, share: 'private' as const };
const acc = (id: string, type: AccountType, x: Partial<Account> = {}): Account => ({ ...own, id, name: id, type, ...x });
const open = (accountId: string, amountMinor: number): Txn => ({ ...own, id: `o_${accountId}`, kind: 'opening', status: 'posted', date: '2026-12-01', accountId, amountMinor });
const due = (toAccountId: string, n: number, date: string, amountMinor: number): Txn => ({ ...own, id: `sch_${toAccountId}_${n}`, kind: 'debt_payment', status: 'scheduled', date, accountId: 'bank', toAccountId, amountMinor });
const today = '2026-12-27';

describe('overview', () => {
  const accounts = [
    acc('cash', 'cash'), acc('bank', 'bank'), acc('kmh', 'bank', { limitMinor: 1_000_000 }),
    acc('card', 'credit_card', { limitMinor: 500_000 }), acc('overpaid', 'credit_card'),
    acc('loan', 'loan'), acc('paidoff', 'loan'), acc('phone', 'installment'), acc('old', 'bank', { archived: true }),
  ];
  const txns = [
    open('cash', 10_000), open('bank', 200_000), open('kmh', -250_000), open('card', -120_000), open('overpaid', 5_000),
    open('loan', -900_000), open('phone', -60_000), open('old', 99_000),
    due('loan', 2, '2027-02-10', 31_000), due('loan', 1, '2027-01-10', 30_000),
  ];
  const o = overview(accounts, balances(txns, today), txns);

  it('groups accounts by kind; an overdrawn bank account is a debt; archived and paid-off debts are left out', () => {
    const ids = Object.fromEntries((Object.entries(o) as [string, OverviewGroup][]).map(([k, g]) => [k, g.rows.map((r) => r.a.id)]));
    expect(ids).toEqual({ money: ['bank', 'cash'], overdrawn: ['kmh'], cards: ['card', 'overpaid'], loans: ['loan'], installments: ['phone'] });
  });

  it('adds up to the dashboard figures', () => {
    const d = dashboard(accounts, txns, [], today, 1);
    expect(o.money.totalMinor).toBe(d.availableMinor);
    expect(o.overdrawn.totalMinor + o.cards.totalMinor + o.loans.totalMinor + o.installments.totalMinor).toBe(-d.debtMinor);
  });

  it('shows the limit left and the earliest planned payment', () => {
    expect(o.cards.rows[0].freeLimitMinor).toBe(380_000);
    expect(o.cards.rows[1].freeLimitMinor).toBeNull();
    expect(o.overdrawn.rows[0].freeLimitMinor).toBe(750_000);
    expect(o.loans.rows[0]).toMatchObject({ next: { date: '2027-01-10', amountMinor: 30_000 }, paymentsLeft: 2 });
    expect(o.installments.rows[0]).toMatchObject({ next: null, paymentsLeft: 0 });
  });

  it('uses the reported balance of shared accounts, and says so when there is none yet', () => {
    const shared = [acc('hers', 'bank', { ownerUid: 'w', balanceSnapshot: { minor: 70_000, asOf: today } }), acc('new', 'bank', { ownerUid: 'w' })];
    const f = overview(accounts, balances(txns, today), txns, shared);
    expect(f.money.totalMinor).toBe(dashboard(accounts, txns, [], today, 1, shared).availableMinor);
    expect(f.money.rows.at(-1)).toMatchObject({ minor: null });
  });
});
