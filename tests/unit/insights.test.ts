import { describe, expect, it } from 'vitest';
import { expenseByCategory, incomeBySource, monthItems, monthlyFlow, scenario, weekSpend, windowStart } from '../../src/lib/insights';
import type { Recurrence, Txn } from '../../src/lib/types';

const own = { ownerUid: 'u1', familyId: null, share: 'private' as const };
let seq = 0;
const tx = (p: Partial<Txn>): Txn => ({ id: `t${++seq}`, ...own, kind: 'expense', status: 'posted', date: '2026-12-01', accountId: 'bank', amountMinor: 0, ...p });

describe('insights', () => {
  // 2026-12-05 is a Saturday; its week starts Monday 2026-11-30
  const today = '2026-12-05';
  const txns = [
    tx({ date: '2026-11-30', category: 'Market', amountMinor: 1000 }),
    tx({ date: '2026-12-02', category: 'Market', amountMinor: 500 }),
    tx({ date: '2026-12-03', kind: 'debt_payment', toAccountId: 'loan', category: 'Kredi taksiti', amountMinor: 9000, costMinor: 700 }),
    tx({ date: '2026-12-04', kind: 'transfer', toAccountId: 'cash', amountMinor: 4000 }),
    tx({ date: '2026-12-04', status: 'scheduled', category: 'Fatura', amountMinor: 300 }),
    tx({ date: '2026-12-06', category: 'Market', amountMinor: 999 }), // after today
    tx({ date: '2026-11-29', category: 'Market', amountMinor: 50 }), // previous week
    tx({ date: '2026-12-01', kind: 'income', category: 'Maaş', amountMinor: 50000 }),
    tx({ date: '2026-10-15', kind: 'income', amountMinor: 2000 }),
  ];

  it('week spend: Monday-first, spending only, cost part of debt payments', () => {
    const w = weekSpend(txns, today);
    expect(w.days[0]).toBe('2026-11-30');
    expect(w.days[6]).toBe('2026-12-06');
    expect(w.rows).toEqual([
      { category: 'Market', days: [1000, 0, 500, 0, 0, 0, 0], totalMinor: 1500 },
      { category: 'Kredi taksiti', days: [0, 0, 0, 700, 0, 0, 0], totalMinor: 700 },
    ]);
  });

  it('week spend: a past week stops at its Sunday', () => {
    const w = weekSpend(txns, '2026-11-29', today);
    expect(w.days[0]).toBe('2026-11-23');
    expect(w.rows).toEqual([{ category: 'Market', days: [0, 0, 0, 0, 0, 0, 50], totalMinor: 50 }]);
  });

  it('scenario: monthly extra accumulates, one-off spend lowers every month', () => {
    expect(scenario(1000, [{ endMinor: 1000 }, { endMinor: 400 }], 200, 300)).toEqual([1000, 900, 500]);
    expect(scenario(0, [{ endMinor: 0 }], -100, 0)).toEqual([0, -100]);
    expect(() => scenario(0, [{ endMinor: Number.MAX_SAFE_INTEGER }], 1, 0)).toThrow(RangeError);
  });

  it('categories, sources and monthly flow follow totals()', () => {
    expect(windowStart(today, 3)).toBe('2026-10-01');
    expect(expenseByCategory(txns, '2026-12-01', today)).toEqual([{ category: 'Kredi taksiti', minor: 700 }, { category: 'Market', minor: 500 }]);
    expect(incomeBySource(txns, windowStart(today, 3), today)).toEqual([{ category: 'Maaş', minor: 50000 }, { category: 'Diğer', minor: 2000 }]);
    const f = monthlyFlow(txns, today, 3);
    expect(f.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(f[2]).toMatchObject({ incomeMinor: 50000, expenseMinor: 1200 });
    expect(f[1].expenseMinor).toBe(1050);
  });

  it('calendar: stored items with state, cancelled hidden, ungenerated recurring added once', () => {
    const rec: Recurrence = { id: 'r1', ...own, kind: 'income', accountId: 'bank', category: 'Maaş', amountMinor: 7000, amountChanges: [], frequency: 'monthly', startDate: '2026-11-15', active: true, generatedThrough: '2026-12-10' };
    const items = monthItems([...txns, tx({ date: '2026-12-09', status: 'cancelled', amountMinor: 1 }), tx({ id: 'rec_r1_2026-12-15', date: '2026-12-15', status: 'scheduled', kind: 'income', amountMinor: 7000 })], [rec], '2026-12', today);
    expect(items.some((i) => i.amountMinor === -1)).toBe(false);
    expect(items.find((i) => i.date === '2026-12-04' && i.state !== 'posted')?.state).toBe('overdue');
    expect(items.filter((i) => i.date === '2026-12-15')).toHaveLength(1); // stored occurrence, not counted twice
    const jan = monthItems([], [rec], '2027-01', today);
    expect(jan).toEqual([{ id: 'rec_r1_2027-01-15', date: '2027-01-15', kind: 'income', label: 'Maaş', amountMinor: 7000, state: 'planned' }]);
  });
});
