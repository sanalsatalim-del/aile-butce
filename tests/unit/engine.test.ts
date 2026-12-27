import { describe, expect, it } from 'vitest';
import { addMinor, applyRate, divRound, formatTRY, parseRatePercent, parseTRY, sumMinor } from '../../src/lib/money';
import { addMonths, diffDays } from '../../src/lib/dates';
import { annuity, installmentSchedule, loanSchedule, validateInstallment } from '../../src/lib/loan';
import { completedPeriods, dailyBalances, kmhAccrual, kmhPlan, pendingKmhAccruals, withRateChange } from '../../src/lib/kmh';
import { balances, dashboard, debtProgress, totals } from '../../src/lib/ledger';
import { amountOn, generatedOccurrenceIds, generationChunk, occurrenceFix, occurrencesToReprice, pendingOccurrences, repricedAmount, virtualOccurrences, withAmountChange } from '../../src/lib/recurrence';
import { debtScheduleTxns, planBalanceDelta, postedSchedulePrincipal } from '../../src/lib/debts';
import { keepExplicit, matchChanged, missingFields, receiptDiscrepancy, statementMatchFields, suggestMatches, type ReceiptDraft } from '../../src/lib/documents';
import { mulDecimal, toPurchaseLine } from '../../src/lib/products';
import type { Account, KmhTerms, Recurrence, Txn } from '../../src/lib/types';

const own = { ownerUid: 'u1', familyId: null, share: 'private' as const };
let seq = 0;
const tx = (p: Partial<Txn>): Txn => ({ id: `t${++seq}`, ...own, kind: 'expense', status: 'posted', date: '2026-01-01', accountId: 'bank', amountMinor: 0, ...p });
const acc = (p: Partial<Account>): Account => ({ id: 'a', ...own, name: 'A', type: 'bank', ...p });

describe('money', () => {
  it('parses Turkish amounts exactly', () => {
    expect(parseTRY('1.234,56')).toBe(123456);
    expect(parseTRY('1234,5')).toBe(123450);
    expect(parseTRY('0,1')).toBe(10);
    expect(parseTRY('1.234')).toBe(123400);
    expect(parseTRY('12.5')).toBe(1250);
    expect(parseTRY('-50')).toBe(-5000);
    expect(parseTRY('₺ 99,99')).toBe(9999);
    expect(parseTRY('abc')).toBeNull();
    expect(parseTRY('1,234')).toBeNull(); // 3 decimals rejected, not silently rounded
  });
  it('rounds half away from zero', () => {
    expect(divRound(5n, 2n)).toBe(3n);
    expect(divRound(-5n, 2n)).toBe(-3n);
    expect(divRound(4n, 3n)).toBe(1n);
    expect(applyRate(300000, 150000)).toBe(45000);
    expect(applyRate(1, 500000)).toBe(1); // 0.5 kuruş → 1
  });
  it('0.1 + 0.2 problem does not exist', () => {
    expect(parseTRY('0,10')! + parseTRY('0,20')!).toBe(parseTRY('0,30'));
  });
  it('rates and formatting', () => {
    expect(parseRatePercent('4,08')).toBe(40800);
    expect(parseRatePercent('15')).toBe(150000);
    expect(formatTRY(-123456)).toMatch(/^−₺1\.234,56$/);
    expect(formatTRY(5000, { sign: 'always' })).toMatch(/^\+₺50,00$/);
  });
});

describe('dates', () => {
  it('clamps to month end and keeps anchor day', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(diffDays('2026-02-27', '2026-03-01')).toBe(2);
  });
});

describe('loan schedule', () => {
  // Reference: independent Python Decimal implementation (docs/TEST_RESULTS.md):
  // 100.000 TL, %3 aylık, 12 ay, KKDF %15, BSMV %15
  const ref = [
    [1, 300000, 45000, 45000, 669348, 9330652, 1059348],
    [2, 279920, 41988, 41988, 695452, 8635200, 1059348],
    [6, 191455, 28718, 28718, 810457, 5571376, 1059348],
    [11, 60027, 9004, 9004, 981313, 1019588, 1059348],
    [12, 30588, 4588, 4588, 1019588, 0, 1059352],
  ];
  const s = loanSchedule({ principalMinor: 10_000_000, monthlyRatePpm: 30_000, termCount: 12, frequencyMonths: 1, kkdfPpm: 150_000, bsmvPpm: 150_000, firstPaymentDate: '2026-01-31' });
  it('matches the reference schedule', () => {
    expect(s.installmentMinor).toBe(1059348);
    for (const [n, i, k, b, p, bal, pay] of ref) {
      const r = s.rows[n - 1];
      expect([r.interestMinor, r.kkdfMinor, r.bsmvMinor, r.principalMinor, r.balanceAfterMinor, r.paymentMinor]).toEqual([i, k, b, p, bal, pay]);
    }
    expect(s.totalInterestMinor).toBe(2086294);
    expect(s.totalPaidMinor).toBe(12712180);
  });
  it('principal parts sum to the principal; dates clamp to month end', () => {
    expect(s.rows.reduce((a, r) => a + r.principalMinor, 0)).toBe(10_000_000);
    expect(s.rows[1].date).toBe('2026-02-28');
    expect(s.rows[2].date).toBe('2026-03-31');
  });
  it('zero interest splits evenly, last absorbs remainder', () => {
    const z = loanSchedule({ principalMinor: 100_000, monthlyRatePpm: 0, termCount: 3, frequencyMonths: 1, kkdfPpm: 0, bsmvPpm: 0, firstPaymentDate: '2026-01-10' });
    expect(z.rows.map((r) => r.paymentMinor)).toEqual([33333, 33333, 33334]);
  });
  it('quarterly payments use 3 × monthly rate', () => {
    const q = loanSchedule({ principalMinor: 1_000_000, monthlyRatePpm: 20_000, termCount: 4, frequencyMonths: 3, kkdfPpm: 0, bsmvPpm: 0, firstPaymentDate: '2026-03-01' });
    expect(q.rows[0].interestMinor).toBe(60_000);
    expect(q.rows[1].date).toBe('2026-06-01');
    expect(q.rows.at(-1)!.balanceAfterMinor).toBe(0);
  });
  it('variable rate recomputes the installment from the change period', () => {
    const v = loanSchedule({ principalMinor: 10_000_000, monthlyRatePpm: 30_000, termCount: 12, frequencyMonths: 1, kkdfPpm: 150_000, bsmvPpm: 150_000, firstPaymentDate: '2026-01-31', rateType: 'variable', rateChanges: [{ fromPeriod: 7, monthlyRatePpm: 20_000 }] });
    expect(v.rows[5].paymentMinor).toBe(1059348);
    expect(v.rows[6].paymentMinor).toBe(annuity(v.rows[5].balanceAfterMinor, 20_000, 150_000, 150_000, 6));
    expect(v.rows[6].paymentMinor).toBeLessThan(1059348);
    expect(v.rows.at(-1)!.balanceAfterMinor).toBe(0);
  });
  it('rejects invalid input', () => {
    expect(() => loanSchedule({ principalMinor: 0, monthlyRatePpm: 1, termCount: 1, frequencyMonths: 1, kkdfPpm: 0, bsmvPpm: 0, firstPaymentDate: '2026-01-01' })).toThrow();
  });
});

describe('installment plan', () => {
  it('schedules only the remaining installments; last absorbs difference', () => {
    const r = installmentSchedule({ firstPaymentDate: '2026-01-15', totalMinor: 1_000_000, termCount: 6, installmentMinor: 166_667, paidCount: 2 });
    expect(r.rows.map((x) => x.n)).toEqual([3, 4, 5, 6]);
    expect(r.rows[0].date).toBe('2026-03-15');
    expect(r.lastInstallmentMinor).toBe(166_665);
    expect(r.remainingMinor).toBe(1_000_000 - 2 * 166_667);
    expect(r.rows.at(-1)!.balanceAfterMinor).toBe(0);
  });
  it('flags inconsistent plans', () => {
    expect(validateInstallment({ firstPaymentDate: '2026-01-01', totalMinor: 100, termCount: 3, installmentMinor: 60, paidCount: 0 }).length).toBeGreaterThan(0);
    expect(validateInstallment({ firstPaymentDate: '2026-01-01', totalMinor: 100, termCount: 3, installmentMinor: 34, paidCount: 4 }).length).toBeGreaterThan(0);
  });
});

describe('KMH', () => {
  const terms: KmhTerms = { monthlyRatePpm: 40_800, kkdfPpm: 150_000, bsmvPpm: 150_000, statementDay: 15, dayBasis: 30, source: { label: 'test', effectiveFrom: '2026-12-01' } };
  it('interest = Σ negative daily balance × rate / 30, taxes on interest', () => {
    // 10.000 TL negative for 10 days: 10.000 × 0.0408 × 10/30 = 136,00 TL
    const daily = Array.from({ length: 30 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, balanceMinor: i < 10 ? -1_000_000 : 5000 }));
    const a = kmhAccrual(daily, terms);
    expect(a.daysUsed).toBe(10);
    expect(a.interestMinor).toBe(13_600);
    expect(a.kkdfMinor).toBe(2_040);
    expect(a.bsmvMinor).toBe(2_040);
    expect(a.totalMinor).toBe(17_680);
  });
  it('no interest when never negative', () => {
    expect(kmhAccrual([{ date: '2026-01-01', balanceMinor: 0 }], terms).totalMinor).toBe(0);
  });
  it('periods run (prev statement, statement] and only completed ones', () => {
    expect(completedPeriods(15, '2026-01-10', '2026-03-16')).toEqual([['2026-01-10', '2026-01-15'], ['2026-01-16', '2026-02-15'], ['2026-02-16', '2026-03-15']]);
    expect(completedPeriods(31, '2026-02-01', '2026-03-01')).toEqual([['2026-02-01', '2026-02-28']]);
    expect(completedPeriods(15, '2026-01-10', '2026-01-15')).toEqual([]);
  });
  it('daily balances use posted transactions only', () => {
    const t = [tx({ kind: 'opening', amountMinor: 1000, date: '2026-01-01' }), tx({ amountMinor: 3000, date: '2026-01-03' }), tx({ amountMinor: 999, date: '2026-01-02', status: 'scheduled' })];
    expect(dailyBalances('bank', t, '2026-01-02', '2026-01-04').map((d) => d.balanceMinor)).toEqual([1000, -2000, -2000]);
  });
  it('accruals are deterministic, idempotent and never charge interest on interest', () => {
    const a = acc({ id: 'bank', kmh: terms, limitMinor: 2_000_000 });
    const t = [tx({ kind: 'opening', amountMinor: -1_000_000, date: '2026-01-15' })];
    const first = pendingKmhAccruals(a, t, '2026-03-20');
    expect(first.map((x) => x.id)).toEqual(['kmh_bank_2026-01-15', 'kmh_bank_2026-02-15', 'kmh_bank_2026-03-15']);
    expect(first[0].amountMinor).toBe(1_768); // 1 day
    // 16 Oca–15 Şub, 31 days on the unchanged principal −10.000: 421,60 + 2 × 63,24
    expect(first[1].amountMinor).toBe(54_808);
    // 16 Şub–15 Mar, 28 days: 380,80 + 2 × 57,12
    expect(first[2].amountMinor).toBe(49_504);
    // Running again with the created records produces nothing (retry-safe)
    expect(pendingKmhAccruals(a, [...t, ...first], '2026-03-20')).toEqual([]);
    expect(first.every((x) => x.estimate === true && x.status === 'posted')).toBe(true);
  });
});

describe('ledger totals and dashboard', () => {
  const accounts = [
    acc({ id: 'cash', type: 'cash', name: 'Cüzdan' }),
    acc({ id: 'bank', type: 'bank', name: 'Banka', limitMinor: 500_000 }),
    acc({ id: 'card', type: 'credit_card', name: 'Kart', limitMinor: 3_000_000 }),
    acc({ id: 'loan', type: 'loan', name: 'Kredi' }),
  ];
  const t: Txn[] = [
    tx({ kind: 'opening', accountId: 'cash', amountMinor: 50_000, date: '2026-01-01' }),
    tx({ kind: 'opening', accountId: 'bank', amountMinor: 1_000_000, date: '2026-01-01' }),
    tx({ kind: 'opening', accountId: 'card', amountMinor: -200_000, date: '2026-01-01' }),
    tx({ kind: 'opening', accountId: 'loan', amountMinor: -5_000_000, date: '2026-01-01' }),
    tx({ kind: 'income', accountId: 'bank', amountMinor: 3_000_000, date: '2026-01-05', category: 'Maaş' }),
    tx({ kind: 'expense', accountId: 'card', amountMinor: 100_000, date: '2026-01-06' }), // card purchase = expense
    tx({ kind: 'transfer', accountId: 'bank', toAccountId: 'card', amountMinor: 300_000, date: '2026-01-10' }), // card repayment
    tx({ kind: 'debt_payment', accountId: 'bank', toAccountId: 'loan', amountMinor: 500_000, costMinor: 150_000, date: '2026-01-20' }),
    tx({ kind: 'expense', accountId: 'cash', amountMinor: 999, date: '2026-01-21', status: 'cancelled' }),
    tx({ kind: 'income', accountId: 'bank', amountMinor: 3_000_000, date: '2026-02-05', status: 'scheduled', note: 'Maaş' }),
  ];
  it('excludes openings, transfers, debt principal, scheduled and cancelled from totals', () => {
    expect(totals(t, '2026-01-01', '2026-01-31')).toEqual({ incomeMinor: 3_000_000, expenseMinor: 250_000, netMinor: 2_750_000 });
  });
  it('balances: card purchase counted once, repayment settles it', () => {
    const b = balances(t);
    expect(b.get('card')).toBe(-200_000 - 100_000 + 300_000);
    expect(b.get('loan')).toBe(-5_000_000 + 350_000);
    expect(b.get('bank')).toBe(1_000_000 + 3_000_000 - 300_000 - 500_000);
  });
  it('dashboard: limits are not cash; debt is negative balances; projection explains itself', () => {
    const d = dashboard(accounts, t, [], '2026-01-25', 3);
    expect(d.availableMinor).toBe(50_000 + 3_200_000);
    expect(d.debtMinor).toBe(4_650_000);
    expect(d.netMinor).toBe(3_250_000 - 4_650_000);
    expect(d.unusedLimitsMinor).toBe(500_000 + 3_000_000);
    expect(d.projection[1].month).toBe('2026-02');
    expect(d.projection[1].inflowMinor).toBe(3_000_000);
    expect(d.projection[1].items[0].label).toBe('Maaş');
    expect(d.projection[2].endMinor).toBe(3_250_000 + 3_000_000);
  });
  it('overdraft use is debt, not negative cash', () => {
    const d = dashboard([acc({ id: 'bank' })], [tx({ kind: 'opening', amountMinor: -20_000 })], [], '2026-01-02');
    expect(d.availableMinor).toBe(0);
    expect(d.debtMinor).toBe(20_000);
    expect(d.liquidNowMinor).toBe(-20_000);
  });
  it('debt progress handles zero baseline and new debt', () => {
    expect(debtProgress(0, 0).state).toBe('no-debt');
    expect(debtProgress(0, 1000)).toMatchObject({ state: 'new-debt', ratio: 0, hue: 0 });
    expect(debtProgress(10_000, 2_500)).toMatchObject({ state: 'progress', ratio: 0.75, label: '%75 ödendi' });
    expect(debtProgress(10_000, 12_000)).toMatchObject({ state: 'increased', ratio: 0 });
    expect(debtProgress(10_000, 0)).toMatchObject({ state: 'no-debt', ratio: 1, hue: 130 });
  });
});

describe('recurrence', () => {
  const r: Recurrence = { id: 'r1', ...own, kind: 'income', accountId: 'bank', amountMinor: 3_000_000, amountChanges: [{ fromDate: '2026-03-01', amountMinor: 3_500_000 }], frequency: 'monthly', startDate: '2026-01-31', active: true, category: 'Maaş' };
  it('monthly occurrences keep the 31st anchor and apply raises', () => {
    const o = virtualOccurrences(r, '2026-01-01', '2026-04-30');
    expect(o.map((x) => x.date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(o.map((x) => x.amountMinor)).toEqual([3_000_000, 3_000_000, 3_500_000, 3_500_000]);
  });
  it('materialization is idempotent by id', () => {
    const a = pendingOccurrences(r, '2026-02-10', new Set());
    expect(a.txns.map((x) => x.id)).toEqual(['rec_r1_2026-01-31', 'rec_r1_2026-02-28']);
    const b = pendingOccurrences({ ...r, generatedThrough: null }, '2026-02-10', new Set(a.txns.map((x) => x.id)));
    expect(b.txns).toEqual([]);
    expect(pendingOccurrences({ ...r, generatedThrough: a.through }, '2026-02-10', new Set()).txns).toEqual([]);
  });
  it('postponed occurrence is not regenerated and keeps its id', () => {
    const t = tx({ id: 'rec_r1_2026-02-28', date: '2026-03-05', occurrenceDate: '2026-02-28', status: 'scheduled', recurrenceId: 'r1', manual: true, amountMinor: 3_000_000 });
    expect(pendingOccurrences(r, '2026-02-10', new Set([t.id])).txns.map((x) => x.id)).toEqual(['rec_r1_2026-01-31']);
  });
  it('amount change reprices only untouched scheduled items', () => {
    const items = [
      tx({ id: 'x1', recurrenceId: 'r1', status: 'scheduled', occurrenceDate: '2026-03-31', amountMinor: 3_000_000 }),
      tx({ id: 'x2', recurrenceId: 'r1', status: 'scheduled', occurrenceDate: '2026-04-30', amountMinor: 3_000_000, manual: true }),
      tx({ id: 'x3', recurrenceId: 'r1', status: 'posted', occurrenceDate: '2026-03-31', amountMinor: 3_000_000 }),
    ];
    expect(occurrencesToReprice(r, items)).toEqual([{ id: 'x1', amountMinor: 3_500_000 }]);
  });
  it('dashboard projection includes not-yet-materialized occurrences once', () => {
    const d = dashboard([acc({ id: 'bank' })], [], [{ ...r, amountChanges: [] }], '2026-02-10', 3);
    // Jan 31 was never materialized (no cursor): it is overdue and counted in the current month
    expect(d.projection.map((m) => m.inflowMinor)).toEqual([6_000_000, 3_000_000, 3_000_000]);
  });
});

describe('debt plans never double count', () => {
  it('existing loan: schedule principal == remaining balance', () => {
    const loan = acc({ id: 'L', type: 'loan', name: 'İhtiyaç', loan: { principalMinor: 10_000_000, monthlyRatePpm: 30_000, termCount: 12, frequencyMonths: 1, kkdfPpm: 150_000, bsmvPpm: 150_000, firstPaymentDate: '2026-01-31', paidCount: 4, payFromAccountId: 'bank' } });
    const sched = debtScheduleTxns(loan);
    expect(sched).toHaveLength(8);
    const remaining = 7_161_869;
    expect(sched.reduce((s, x) => s + x.amountMinor - x.costMinor!, 0)).toBe(remaining);
    // Opening sheet already holds −remaining → plan adds no new debt
    expect(planBalanceDelta(-remaining, loan)).toBe(0);
    // If the opening sheet said 70.000 TL, the only correction offered is the exact difference
    expect(planBalanceDelta(-7_000_000, loan)).toBe(-161_869);
    const all = [tx({ kind: 'opening', accountId: 'L', amountMinor: -remaining }), ...sched.map((s) => ({ ...s, status: 'posted' as const }))];
    expect(balances(all).get('L')).toBe(0);
    expect(totals(all, '2026-01-01', '2027-12-31').expenseMinor).toBe(sched.reduce((s, x) => s + x.costMinor!, 0));
  });
});

describe('documents', () => {
  const d: ReceiptDraft = { type: 'receipt', merchant: 'Market', date: '2026-01-05', totalMinor: 9_000, discountTotalMinor: 500, uncertainFields: [], lines: [
    { rawName: 'DOMATES', quantity: '1.250', unit: 'KG', unitPriceMinor: 4_000, discountMinor: null, lineTotalMinor: 5_000 },
    { rawName: 'EKMEK', quantity: '2', unit: 'AD', unitPriceMinor: 1_500, discountMinor: null, lineTotalMinor: 3_000 },
  ] };
  it('compares line totals with the document total', () => {
    expect(receiptDiscrepancy(d)).toMatchObject({ linesSumMinor: 7_500, diffMinor: 1_500, ok: false });
    expect(receiptDiscrepancy({ ...d, totalMinor: 7_500 }).ok).toBe(true);
  });
  it('suggests matches by amount/date/description and flags ambiguity', () => {
    const txns = [
      tx({ id: 'm1', amountMinor: 7_500, date: '2026-01-05', merchant: 'Migros' }),
      tx({ id: 'm2', amountMinor: 7_500, date: '2026-01-06' }),
      tx({ id: 'm3', amountMinor: 7_501, date: '2026-01-05' }),
      tx({ id: 'm4', amountMinor: 7_500, date: '2026-01-05', statementMatches: ['other#1'] }),
    ];
    const s = suggestMatches({ date: '2026-01-05', description: 'MIGROS KADIKOY', amountMinor: 7_500, direction: 'debit' }, txns, 'doc#0');
    // receipts link through docId; a statement match does not hide m4 from receipt linking
    expect(s.candidates.map((c) => c.txn.id)).toEqual(['m1', 'm4', 'm2']);
    expect(s.ambiguous).toBe(false);
    const s2 = suggestMatches({ date: '2026-01-05', description: 'POS', amountMinor: 7_500, direction: 'debit' }, txns.slice(0, 2), 'doc#0');
    expect(s2.ambiguous).toBe(true);
  });
  it('purchase lines keep unknowns unknown and convert units exactly', () => {
    expect(toPurchaseLine({ ...d.lines[0], discountMinor: null })).toMatchObject({ normalizedName: 'domates', unit: 'kg', baseQuantity: '1.25' });
    expect(toPurchaseLine({ rawName: 'Üre Gübre', quantity: '500', unit: 'gr', unitPriceMinor: null, discountMinor: null, lineTotalMinor: 100 })).toMatchObject({ normalizedName: 'üre gübre', baseUnit: 'kg', baseQuantity: '0.5' });
    expect(toPurchaseLine({ rawName: 'X', quantity: null, unit: 'çuval', unitPriceMinor: null, discountMinor: null, lineTotalMinor: 100 })).toMatchObject({ quantity: null, unit: null, baseQuantity: null, unitRaw: 'çuval' });
    expect(mulDecimal('1.5', '0.001')).toBe('0.0015');
  });
});

describe('regressions 1', () => {
  it('generated debt payments and KMH accruals are private even for shared accounts', () => {
    const shared = { ...own, familyId: 'f', share: 'family' as const };
    const loan = acc({ ...shared, id: 'L', type: 'loan', loan: { principalMinor: 1_000_000, monthlyRatePpm: 30_000, termCount: 3, frequencyMonths: 1, kkdfPpm: 0, bsmvPpm: 0, firstPaymentDate: '2026-01-31', paidCount: 0, payFromAccountId: 'bank' } });
    expect(debtScheduleTxns(loan).every((t) => t.share === 'private')).toBe(true);
    const bank = acc({ ...shared, id: 'bank', kmh: { monthlyRatePpm: 40_800, kkdfPpm: 0, bsmvPpm: 0, statementDay: 15, dayBasis: 30, source: { label: 't', effectiveFrom: '2026-01-01' } } });
    const accr = pendingKmhAccruals(bank, [tx({ kind: 'opening', amountMinor: -100_000, date: '2026-01-01' })], '2026-02-01');
    expect(accr.length).toBe(1);
    expect(accr[0].share).toBe('private');
  });
  it('out-of-range paidCount does not throw', () => {
    const loan = acc({ id: 'L', type: 'loan', loan: { principalMinor: 1_000_000, monthlyRatePpm: 0, termCount: 3, frequencyMonths: 1, kkdfPpm: 0, bsmvPpm: 0, firstPaymentDate: '2026-01-31', paidCount: 9, payFromAccountId: 'bank' } });
    expect(planBalanceDelta(0, loan)).toBe(0);
    expect(planBalanceDelta(0, { ...loan, loan: { ...loan.loan!, paidCount: -1 } })).toBe(-1_000_000);
  });
  it('malformed recurrence amount changes are ignored, not thrown', () => {
    const r = { id: 'r', ...own, kind: 'expense', accountId: 'bank', amountMinor: 100, frequency: 'monthly', startDate: '2026-01-01', active: true } as unknown as Recurrence;
    expect(virtualOccurrences(r, '2025-12-31', '2026-01-01')[0].amountMinor).toBe(100);
    expect(virtualOccurrences({ ...r, amountChanges: [{ fromDate: 5, amountMinor: 'x' }] as never }, '2025-12-31', '2026-01-01')[0].amountMinor).toBe(100);
  });
  it('malformed variable-rate changes are dropped', () => {
    const s = loanSchedule({ principalMinor: 100_000, monthlyRatePpm: 10_000, termCount: 3, frequencyMonths: 1, kkdfPpm: 0, bsmvPpm: 0, firstPaymentDate: '2026-01-01', rateType: 'variable', rateChanges: [{ fromPeriod: 99, monthlyRatePpm: 1 }, { fromPeriod: 2, monthlyRatePpm: -5 }] });
    expect(s.rows.every((r) => r.ratePpm === 10_000)).toBe(true);
  });
  it('shared snapshot accounts count once via the snapshot, never via partial transactions', () => {
    const mineAcc = acc({ id: 'bank' });
    const theirs = acc({ id: 'sp', ownerUid: 'u2', familyId: 'f', share: 'family', balanceSnapshot: { minor: 70_000, asOf: '2026-01-02' } });
    const theirsDebt = acc({ id: 'spc', ownerUid: 'u2', type: 'credit_card', familyId: 'f', share: 'family', balanceSnapshot: { minor: -20_000, asOf: '2026-01-02' } });
    const t = [
      tx({ kind: 'opening', accountId: 'bank', amountMinor: 10_000 }),
      tx({ ownerUid: 'u2', kind: 'income', accountId: 'sp', amountMinor: 5_000, share: 'family' }), // individually shared, partial history
    ];
    const personal = dashboard([mineAcc], t, [], '2026-01-03', 1);
    expect(personal.availableMinor).toBe(10_000);
    const family = dashboard([mineAcc], t, [], '2026-01-03', 1, [theirs, theirsDebt]);
    expect(family.availableMinor).toBe(80_000);
    expect(family.debtMinor).toBe(20_000);
    expect(family.liquidNowMinor).toBe(80_000);
    // Even if a caller passes the shared account as a ledger account too, the snapshot wins.
    expect(dashboard([mineAcc, theirs], t, [], '2026-01-03', 1, [theirs]).availableMinor).toBe(80_000);
  });
});

describe('recurrence change bounds', () => {
  it('ignores changes with invalid dates or amounts above the money bound', () => {
    const r = { id: 'r', ...own, kind: 'expense', accountId: 'bank', amountMinor: 100, frequency: 'monthly', startDate: '2026-01-01', active: true,
      amountChanges: [{ fromDate: '', amountMinor: 5 }, { fromDate: '2026-01-01', amountMinor: 100_000_000_000_001 }, { fromDate: '2026-13-01', amountMinor: 7 }] } as unknown as Recurrence;
    expect(virtualOccurrences(r, '2025-12-31', '2026-01-01')[0].amountMinor).toBe(100);
  });
});

describe('regressions 2 (calculation engine)', () => {
  const kmh = (p: Partial<KmhTerms> = {}): KmhTerms => ({ monthlyRatePpm: 40_800, kkdfPpm: 150_000, bsmvPpm: 150_000, statementDay: 15, dayBasis: 30, source: { label: 't', effectiveFrom: '2026-01-01' }, ...p });
  const bank = (k: KmhTerms) => acc({ id: 'bank', kmh: k });

  it('#2 posting an installment then re-saving the unchanged plan does not restore repaid debt', () => {
    const loan = acc({ id: 'L', type: 'loan', loan: { principalMinor: 100_000, monthlyRatePpm: 0, termCount: 2, frequencyMonths: 1, kkdfPpm: 0, bsmvPpm: 0, firstPaymentDate: '2026-01-31', paidCount: 0, payFromAccountId: 'bank' } });
    const sched = debtScheduleTxns(loan);
    const t = [tx({ kind: 'opening', accountId: 'L', amountMinor: -100_000 }), { ...sched[0], status: 'posted' as const }];
    const posted = postedSchedulePrincipal('L', t);
    expect([...posted]).toEqual([[1, 50_000]]);
    expect(planBalanceDelta(balances(t).get('L')!, loan, posted)).toBe(0);
    // re-review: the user posted the real amount (400 TL instead of 500 TL) -> 600 TL owed, no adjustment offered
    const edited = [tx({ kind: 'opening', accountId: 'L', amountMinor: -100_000 }), { ...sched[0], status: 'posted' as const, amountMinor: 40_000 }];
    expect(balances(edited).get('L')).toBe(-60_000);
    expect(planBalanceDelta(-60_000, loan, postedSchedulePrincipal('L', edited))).toBe(0);
  });
  it('#3 changing the statement day does not charge already covered days', () => {
    const k = kmh({ monthlyRatePpm: 30_000, kkdfPpm: 0, bsmvPpm: 0 });
    const t = [tx({ kind: 'opening', amountMinor: -100_000, date: '2026-01-01' })];
    const p1 = kmhPlan(bank(k), t, '2026-01-16').creates;
    expect(p1.map((x) => x.amountMinor)).toEqual([1_500]); // 1–15 Jan: 15 TL
    const p2 = kmhPlan(bank({ ...k, statementDay: 20 }), [...t, ...p1], '2026-01-21').creates;
    expect(p2.map((x) => [x.details!.periodStart, x.amountMinor])).toEqual([['2026-01-16', 500]]); // 16–20 Jan: 5 TL
  });
  it('#5 a new rate applies only from its effective date', () => {
    const k = kmh({ monthlyRatePpm: 30_000, rateChanges: [{ fromDate: '2026-01-16', monthlyRatePpm: 40_000 }] });
    const t = [tx({ kind: 'opening', amountMinor: -1_000_000, date: '2026-01-01' })];
    expect(kmhPlan(bank(k), t, '2026-01-17').creates[0].amountMinor).toBe(19_500); // 195 TL, not 260 TL
    const feb = kmhPlan(bank(k), t, '2026-02-16').creates[1];
    expect(feb.details!.monthlyRatePpm).toBe(40_000);
  });
  it('#6 a backdated entry corrects an unconfirmed estimate; a confirmed one is kept', () => {
    const k = kmh({ statementDay: 31 });
    const t = [tx({ kind: 'opening', amountMinor: -1_000_000, date: '2026-03-01' })];
    const est = kmhPlan(bank(k), t, '2026-04-01').creates;
    expect(est[0].amountMinor).toBe(54_808);
    const fixed = [...t, ...est, tx({ kind: 'income', amountMinor: 1_000_000, date: '2026-03-01' })];
    // default convention: the repayment day (1 Mar) still bears interest -> corrected to 1 day (17,68 TL)
    const plan = kmhPlan(bank(k), fixed, '2026-04-01');
    expect(plan.updates).toEqual([expect.objectContaining({ id: est[0].id, status: 'posted', amountMinor: 1_768 })]);
    expect(plan.creates).toEqual([]);
    // endOfDay convention: no negative day-end at all -> the estimate is cancelled
    expect(kmhPlan(bank({ ...k, dayCount: 'endOfDay' }), fixed, '2026-04-01').updates).toEqual([expect.objectContaining({ id: est[0].id, status: 'cancelled' })]);
    const confirmed = [...t, { ...est[0], estimate: false }, tx({ kind: 'income', amountMinor: 1_000_000, date: '2026-03-01' })];
    expect(kmhPlan(bank(k), confirmed, '2026-04-01').updates).toEqual([]);
  });
  it('#7 repayment day counts by default; endOfDay is available', () => {
    const t = [tx({ kind: 'opening', amountMinor: 0, date: '2026-03-01' }), tx({ amountMinor: 100_000, date: '2026-03-24' }), tx({ kind: 'income', amountMinor: 100_000, date: '2026-03-26' })];
    expect(kmhPlan(bank(kmh({ statementDay: 31 })), t, '2026-04-01').creates[0].amountMinor).toBe(530); // 3 days: 5,30 TL
    expect(kmhPlan(bank(kmh({ statementDay: 31, dayCount: 'endOfDay' })), t, '2026-04-01').creates[0].amountMinor).toBe(354); // 2 days
  });
  it('#1 payments settle charged interest first; interest never bears interest', () => {
    const k = kmh({ kkdfPpm: 0, bsmvPpm: 0, monthlyRatePpm: 30_000 });
    const t = [tx({ kind: 'opening', amountMinor: -100_000, date: '2026-01-01' })];
    const jan = kmhPlan(bank(k), t, '2026-01-16').creates; // 15 TL charged
    // pay exactly the charge: principal unchanged → next period still on 1.000 TL
    const t2 = [...t, ...jan, tx({ kind: 'income', amountMinor: jan[0].amountMinor, date: '2026-01-16' })];
    const feb = kmhPlan(bank(k), t2, '2026-02-16').creates[0];
    expect(feb.details!.sumNegativeMinorDays).toBe(100_000 * 31);
  });
  it('#8 annuity is exact: the half-kuruş case rounds up', () => {
    expect(annuity(253_250, 20_000, 150_000, 150_000, 2)).toBe(131_585);
    const s = loanSchedule({ principalMinor: 253_250, monthlyRatePpm: 20_000, termCount: 2, frequencyMonths: 1, kkdfPpm: 150_000, bsmvPpm: 150_000, firstPaymentDate: '2026-01-01' });
    expect(s.rows.map((r) => r.paymentMinor)).toEqual([131_585, 131_585]);
  });
  it('#9 unmaterialized overdue recurrences stay in the projection', () => {
    const r: Recurrence = { id: 'r9', ...own, kind: 'expense', accountId: 'bank', amountMinor: 1_000, amountChanges: [], frequency: 'monthly', startDate: '2026-01-05', active: true, generatedThrough: '2026-02-09' };
    const d = dashboard([acc({ id: 'bank' })], [tx({ kind: 'opening', amountMinor: 10_000 })], [r], '2026-03-10', 1);
    expect(d.projection[0].outflowMinor).toBe(1_000);
    expect(d.projection[0].items[0].source).toBe('overdue');
  });
  it('#10 future-dated posted items are projected', () => {
    const d = dashboard([acc({ id: 'bank' })], [tx({ kind: 'opening', amountMinor: 10_000, date: '2026-01-01' }), tx({ kind: 'income', amountMinor: 5_000, date: '2026-02-01' })], [], '2026-01-15', 2);
    expect(d.availableMinor).toBe(10_000);
    expect(d.projection[1].endMinor).toBe(15_000);
  });
  it('#11 archived accounts do not cancel projected outflows', () => {
    const d = dashboard([acc({ id: 'bank' }), acc({ id: 'old', archived: true })], [tx({ kind: 'opening', amountMinor: 10_000, date: '2026-01-01' }), tx({ kind: 'transfer', toAccountId: 'old', amountMinor: 5_000, date: '2026-01-20', status: 'scheduled' })], [], '2026-01-15', 1);
    expect(d.projection[0].endMinor).toBe(5_000);
  });
  it('#12 a bank-to-card repayment matches on both statements, each side once', () => {
    const pay = tx({ id: 'pay', kind: 'transfer', accountId: 'bank', toAccountId: 'card', amountMinor: 10_000, date: '2026-01-10' });
    const cardLine = { date: '2026-01-10', description: 'ODEME', amountMinor: 10_000, direction: 'credit' as const };
    const bankLine = { ...cardLine, direction: 'debit' as const };
    expect(suggestMatches(cardLine, [pay], 'card:d1#0', 4, 'card').candidates.map((c) => c.txn.id)).toEqual(['pay']);
    const matchedOnBank = { ...pay, statementMatches: ['bank:d2#3'] };
    expect(suggestMatches(cardLine, [matchedOnBank], 'card:d1#0', 4, 'card').candidates[0].alreadyMatched).toBe(false); // other side free
    expect(suggestMatches(bankLine, [matchedOnBank], 'bank:d9#0', 4, 'bank').candidates[0].alreadyMatched).toBe(true); // bank side taken, flagged
  });
  it('#13 aggregates outside the exact range are rejected, not rounded', () => {
    expect(() => addMinor(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
    const many = Array.from({ length: 92 }, () => tx({ kind: 'income', amountMinor: 100_000_000_000_000 }));
    expect(() => totals([...many, tx({ kind: 'income', amountMinor: 1 })], '2026-01-01', '2026-01-01')).toThrow(RangeError);
  });
});

describe('regressions 2 again', () => {
  const kmh = (p: Partial<KmhTerms> = {}): KmhTerms => ({ monthlyRatePpm: 30_000, kkdfPpm: 0, bsmvPpm: 0, statementDay: 15, dayBasis: 30, source: { label: 't', effectiveFrom: '2026-01-01' }, ...p });
  const bank = (k: KmhTerms) => acc({ id: 'bank', kmh: k });

  it('N3 a backdated entry before the covered history creates the missing period and corrects the next', () => {
    const t = [tx({ kind: 'opening', amountMinor: 0, date: '2026-01-01' }), tx({ amountMinor: 100_000, date: '2026-02-01' })];
    const feb = kmhPlan(bank(kmh()), t, '2026-02-16').creates;
    expect(feb.map((x) => [x.details!.periodStart, x.details!.periodEnd, x.amountMinor])).toEqual([['2026-01-16', '2026-02-15', 1_500]]);
    const back = [...t, ...feb, tx({ amountMinor: 100_000, date: '2026-01-01' })];
    const plan = kmhPlan(bank(kmh()), back, '2026-02-16');
    expect(plan.creates.map((x) => [x.details!.periodStart, x.details!.periodEnd, x.amountMinor])).toEqual([['2026-01-01', '2026-01-15', 1_500]]);
    expect(plan.updates).toEqual([expect.objectContaining({ id: feb[0].id, amountMinor: 4_600, status: 'posted' })]);
  });
  it('#7 same-day borrow and repay bears one day', () => {
    const t = [tx({ kind: 'opening', amountMinor: 0, date: '2026-03-01' }), tx({ amountMinor: 100_000, date: '2026-03-24' }), tx({ kind: 'income', amountMinor: 100_000, date: '2026-03-24' })];
    expect(kmhPlan(bank(kmh({ statementDay: 31 })), t, '2026-04-01').creates[0].details!.daysUsed).toBe(1);
  });
  it('N4 an old unprefixed statement reference reserves every side', () => {
    const t = tx({ id: 'e', amountMinor: 5_000, date: '2026-01-05', statementMatches: ['oldDoc#0'] });
    expect(suggestMatches({ date: '2026-01-05', description: 'X', amountMinor: 5_000, direction: 'debit' }, [t], 'bank:new#0', 4, 'bank').candidates[0].alreadyMatched).toBe(true);
  });
  it('N5 balances are exact regardless of entry order', () => {
    const big = 100_000_000_000_000;
    const inc = Array.from({ length: 92 }, () => tx({ kind: 'income', amountMinor: big }));
    const exp = [tx({ amountMinor: big }), tx({ amountMinor: big })];
    expect(balances([...inc, ...exp]).get('bank')).toBe(9_000_000_000_000_000);
    expect(balances([...exp, ...inc]).get('bank')).toBe(9_000_000_000_000_000);
  });
  it('#13 snapshot aggregates are range-checked too', () => {
    const snaps = Array.from({ length: 93 }, (_, i) => acc({ id: `s${i}`, ownerUid: 'u2', type: 'credit_card', familyId: 'f', share: 'family', balanceSnapshot: { minor: i === 92 ? -1 : -100_000_000_000_000, asOf: '2026-01-01' } }));
    expect(() => dashboard([], [], [], '2026-01-02', 1, snaps)).toThrow(RangeError);
  });
});

describe('regressions 3 (documents)', () => {
  it('a document discount printed as negative still reduces the total', () => {
    const d: ReceiptDraft = { type: 'receipt', merchant: 'M', date: '2026-01-01', totalMinor: 9_000, discountTotalMinor: -1_000, uncertainFields: [], lines: [{ rawName: 'A', quantity: null, unit: null, unitPriceMinor: null, discountMinor: null, lineTotalMinor: 10_000 }] };
    expect(receiptDiscrepancy(d)).toMatchObject({ linesSumMinor: 9_000, ok: true });
  });
  it('already-matched lookalikes are offered but flagged and not counted as ambiguity', () => {
    const a = tx({ id: 'a', amountMinor: 5_000, date: '2026-01-05', statementMatches: ['bank:old#1'] });
    const s = suggestMatches({ date: '2026-01-05', description: 'X', amountMinor: 5_000, direction: 'debit' }, [a], 'bank:new#0', 4, 'bank');
    expect(s.candidates.map((c) => [c.txn.id, c.alreadyMatched])).toEqual([['a', true]]);
    expect(s.ambiguous).toBe(false);
  });
  it('scheduled items are offered with a note', () => {
    const p = tx({ id: 'p', amountMinor: 5_000, date: '2026-01-05', status: 'scheduled' });
    const s = suggestMatches({ date: '2026-01-05', description: 'X', amountMinor: 5_000, direction: 'debit' }, [p], 'bank:new#0', 4, 'bank');
    expect(s.candidates[0].reasons.join(' ')).toMatch(/Planlı/);
  });
});

describe('regressions 2 again', () => {
  const kmh = (p: Partial<KmhTerms> = {}): KmhTerms => ({ monthlyRatePpm: 30_000, kkdfPpm: 0, bsmvPpm: 0, statementDay: 15, dayBasis: 30, source: { label: 't', effectiveFrom: '2026-01-01' }, ...p });
  it('R1 a schedule item redirected to another debt settles nothing on the original loan', () => {
    const moved = tx({ id: 'sch_L_1', kind: 'debt_payment', accountId: 'bank', toAccountId: 'L2', amountMinor: 40_000, costMinor: 0 });
    const paid = tx({ id: 'sch_L_2', kind: 'debt_payment', accountId: 'bank', toAccountId: 'L', amountMinor: 40_000, costMinor: 5_000 });
    expect([...postedSchedulePrincipal('L', [moved, paid])]).toEqual([[2, 35_000]]);
  });
  it('R2 a same-date rate entry is replaced even by the current rate; equal-on-date rates change nothing', () => {
    const k = kmh({ rateChanges: [{ fromDate: '2027-01-01', monthlyRatePpm: 40_000 }] });
    expect(withRateChange(k, '2027-01-01', 30_000)).toEqual([{ fromDate: '2027-01-01', monthlyRatePpm: 30_000 }]);
    expect(withRateChange(k, '2027-02-01', 40_000)).toBeNull(); // already 4% on that date
    expect(withRateChange(k, '2026-12-01', 30_000)).toBeNull();
    const full = kmh({ rateChanges: Array.from({ length: 6 }, (_, i) => ({ fromDate: `2027-0${i + 1}-01`, monthlyRatePpm: 31_000 + i })) });
    expect(withRateChange(full, '2027-08-01', 50_000)).toBe('full');
    expect(withRateChange(full, '2027-03-01', 50_000)).toHaveLength(6); // replacing never needs a 7th slot
  });
  it('R4 the debt total is exact or rejected', () => {
    expect(() => sumMinor([...Array.from({ length: 92 }, () => 100_000_000_000_000), 1])).toThrow(RangeError);
  });
  it('M3 #6 a bank-confirmed KMH charge (estimate cleared) is never rewritten by later corrections', () => {
    const base = [tx({ kind: 'opening', amountMinor: -100_000, date: '2026-01-01' })];
    const first = kmhPlan(acc({ id: 'bank', kmh: kmh() }), base, '2026-01-20').creates;
    expect(first).toHaveLength(1);
    const confirmed = { ...first[0], estimate: false, statementMatches: ['bank:doc#0'] };
    const backdated = tx({ kind: 'income', amountMinor: 100_000, date: '2026-01-02' });
    expect(kmhPlan(acc({ id: 'bank', kmh: kmh() }), [...base, confirmed, backdated], '2026-01-20').updates).toEqual([]);
  });
  it('M3 #9 malformed grouping is rejected, valid Turkish forms still parse', () => {
    expect(parseTRY('1.2,34')).toBeNull();
    expect(parseTRY('1,2,3')).toBeNull();
    expect(parseTRY('12.34,5')).toBeNull();
    expect(parseTRY('1,234')).toBeNull();
    expect(parseTRY('1.234.567,89')).toBe(123_456_789);
    expect(parseTRY('1234,5')).toBe(123_450);
    expect(parseTRY('0,')).toBe(0);
  });
  it('M3 #2 an expense linked to another receipt is offered for a re-photographed receipt, flagged', () => {
    const e = tx({ id: 'rcp_old', amountMinor: 18_750, date: '2026-01-05', docId: 'old' });
    const s = suggestMatches({ date: '2026-01-05', description: 'Market', amountMinor: 18_750, direction: 'debit' }, [e], 'new#receipt', 4);
    expect(s.candidates.map((c) => [c.txn.id, c.alreadyMatched])).toEqual([['rcp_old', true]]);
    expect(suggestMatches({ date: '2026-01-05', description: 'Market', amountMinor: 18_750, direction: 'debit' }, [e], 'old#receipt', 4).candidates[0].alreadyMatched).toBe(false);
  });
  it('M3 r3 #14 a receipt never matches a same-amount transfer (it would record no spending)', () => {
    const tr = tx({ id: 'tr', kind: 'transfer', toAccountId: 'cash', amountMinor: 18_750, date: '2026-01-05' });
    expect(suggestMatches({ date: '2026-01-05', description: 'Market', amountMinor: 18_750, direction: 'debit' }, [tr], 'r#receipt', 4).candidates).toEqual([]);
  });
  it('M3 r5 #21 / r6: an automatic fallback never inherits the pick (A -> B -> A -> A/C clears; receipt and statement)', () => {
    const line = { date: '2026-01-05', description: 'Market', amountMinor: 5_000, direction: 'debit' as const };
    const t = (id: string, cancelled = false) => tx({ id, amountMinor: 5_000, date: '2026-01-05', status: cancelled ? 'cancelled' : 'posted' });
    const dflt = (s: ReturnType<typeof suggestMatches>) => (s.ambiguous ? '' : s.candidates[0]?.txn.id ?? 'new');
    for (const [ref, acct, fixed] of [['r#receipt', undefined, ['new']], ['bank:st#0', 'bank', ['new', 'skip']]] as const) {
      let st: { value: string; picked: string | undefined } = { value: 'A', picked: 'A' }; // user picks A among A/B
      const step = (txns: Txn[]) => { const s = suggestMatches(line, txns, ref, 4, acct); st = keepExplicit(st.value, st.picked, [...fixed], s.candidates, dflt(s)); return st.value; };
      expect(step([t('A', true), t('B')])).toBe('B');          // A cancelled: automatic B, pick forgotten
      expect(step([t('A', true), t('B'), t('C')])).toBe('');   // B/C ambiguous: must choose
      st = { value: 'A', picked: 'A' };
      step([t('A', true), t('B')]);
      expect(step([t('A'), t('B', true)])).toBe('A');          // A back, automatically
      expect(step([t('A'), t('B', true), t('C')])).toBe('');   // A/C ambiguous: not treated as the old pick
      st = { value: fixed.at(-1)!, picked: fixed.at(-1) };
      expect(step([t('A'), t('B'), t('C')])).toBe(fixed.at(-1)); // explicit new / skip survives
    }
  });
  it('M3 r6 statements never match opening balances or adjustments', () => {
    const o = tx({ id: 'o', kind: 'opening', amountMinor: -5_000, date: '2026-01-05' });
    expect(suggestMatches({ date: '2026-01-05', description: 'X', amountMinor: 5_000, direction: 'debit' }, [o], 'bank:st#0', 4, 'bank').candidates).toEqual([]);
  });
  it('M3 r3 #17 a stale statement match confirms the bank amount, not the estimate maintenance left', () => {
    const est = tx({ id: 'kmh_bank_2026-01-15', kind: 'interest', amountMinor: 1_768, estimate: true }); // was 54.808 when matched
    expect(statementMatchFields(est, { date: '2026-01-15', description: 'KMH FAIZ', amountMinor: 54_808, direction: 'debit' }))
      .toEqual({ estimate: false, status: 'posted', amountMinor: 54_808 });
    expect(statementMatchFields(tx({ status: 'scheduled' }), { date: '2026-01-09', description: null, amountMinor: 5, direction: 'debit' }))
      .toEqual({ status: 'posted', date: '2026-01-09', manual: true });
    expect(statementMatchFields(tx({}), { date: '2026-01-09', description: null, amountMinor: 5, direction: 'debit' })).toEqual({});
  });
  it('generation is bounded per transaction and nothing comes from a stopped recurrence', () => {
    const r = { id: 'w', ...own, kind: 'expense', accountId: 'bank', amountMinor: 5, amountChanges: [], frequency: 'weekly', startDate: '2017-03-06', active: true, generatedThrough: '2017-03-06' } as unknown as Recurrence;
    const today = '2026-12-03';
    const total = pendingOccurrences(r, today, new Set()).txns.length;
    expect(total).toBeGreaterThan(500);
    const first = generationChunk(r, today, new Set());
    expect(first.txns).toHaveLength(400);
    expect(first.more).toBe(true);
    expect(first.through).toBe(first.txns[399].date); // cursor stops where this step stopped
    const second = generationChunk({ ...r, generatedThrough: first.through }, today, new Set());
    expect(first.txns.length + second.txns.length).toBe(total);
    expect(second.more).toBe(false);
    expect(generationChunk({ ...r, active: false }, today, new Set()).txns).toEqual([]);
  });
  it('M4 #6 a sharing change reaches every occurrence that may exist, stopped ones included', () => {
    const r = { id: 'r', ...own, kind: 'expense', accountId: 'bank', amountMinor: 5, amountChanges: [], frequency: 'monthly', startDate: '2026-11-03', endDate: '2026-11-30', active: false, generatedThrough: '2027-01-07' } as unknown as Recurrence;
    expect(generatedOccurrenceIds(r)).toEqual(['rec_r_2026-11-03', 'rec_r_2026-12-03', 'rec_r_2027-01-03']); // cancelled after stop, not deleted
    expect(generatedOccurrenceIds({ ...r, generatedThrough: undefined })).toEqual(['rec_r_2026-11-03']); // first one, written with the template
  });
  it('M4 #7 loan totals beyond the exact-integer range are refused, never rounded', () => {
    const huge = { principalMinor: 99_999_999_999_999, monthlyRatePpm: 199_999, termCount: 240, frequencyMonths: 3 as const, kkdfPpm: 150_000, bsmvPpm: 150_000, firstPaymentDate: '2026-01-15', feeMinor: 0, rateType: 'fixed' as const };
    expect(() => loanSchedule(huge)).toThrow(RangeError);
    const ok = loanSchedule({ ...huge, principalMinor: 10_000_000, termCount: 12, frequencyMonths: 1 });
    expect(ok.totalPaidMinor).toBe(ok.rows.reduce((s, r) => s + r.paymentMinor, 0));
  });
  it('M4 r3 R2 repricing moves only still-planned, untouched occurrences and is safe to repeat', () => {
    const r = { id: 'r', ...own, kind: 'expense', accountId: 'bank', amountMinor: 10_000, amountChanges: [], frequency: 'monthly', startDate: '2026-01-01', active: true } as unknown as Recurrence;
    const change = { fromDate: '2026-03-01', amountMinor: 20_000 };
    const list = withAmountChange(r, change);
    expect(list).toEqual([change]);
    const priced = { ...r, amountChanges: list as Recurrence['amountChanges'] };
    expect(withAmountChange(priced, change)).toEqual([change]); // a repeated run doesn't add it twice
    expect(repricedAmount(priced, { status: 'scheduled', manual: false, occurrenceDate: '2026-03-01', amountMinor: 10_000 })).toBe(20_000);
    expect(repricedAmount(priced, { status: 'posted', manual: true, occurrenceDate: '2026-03-01', amountMinor: 12_000 })).toBeNull(); // posted elsewhere at 120
    expect(repricedAmount(priced, { status: 'scheduled', manual: false, occurrenceDate: '2026-02-01', amountMinor: 10_000 })).toBeNull();
    const eight = { ...r, amountChanges: Array.from({ length: 8 }, (_, i) => ({ fromDate: `2026-0${i + 1}-15`, amountMinor: 1 })) };
    expect(withAmountChange(eight, change)).toBe('full');
    // r4: the same date again replaces, so going back to an earlier amount takes effect
    const r300 = { ...priced, amountChanges: withAmountChange(priced, { ...change, amountMinor: 30_000 }) as Recurrence['amountChanges'] };
    const back = { ...r300, amountChanges: withAmountChange(r300, change) as Recurrence['amountChanges'] };
    expect(back.amountChanges).toEqual([change]);
    expect(amountOn(back, '2026-03-01')).toBe(20_000);
    expect(withAmountChange(eight, { fromDate: '2026-01-15', amountMinor: 9 })).toHaveLength(8); // replacing fits
  });
  it('M4 r3 R3 a loan installment posted with a future date is not yet paid against today', () => {
    const pay = tx({ id: 'sch_loan_1', kind: 'debt_payment', accountId: 'bank', toAccountId: 'loan', amountMinor: 100_000, costMinor: 0, date: '2026-12-04' });
    expect(postedSchedulePrincipal('loan', [pay]).get(1)).toBe(100_000); // protected from regeneration
    expect(postedSchedulePrincipal('loan', [pay], '2026-12-03').has(1)).toBe(false); // not in today's balance
    expect(postedSchedulePrincipal('loan', [pay], '2026-12-04').get(1)).toBe(100_000);
  });
  it('M4 r5 occurrences derive from their recurrence; a repair only narrows sharing', () => {
    const r = { id: 'r', ...own, share: 'private', kind: 'expense', accountId: 'bank', amountMinor: 10_000, amountChanges: [], frequency: 'monthly', startDate: '2026-01-01', active: true } as unknown as Recurrence;
    const planned = { status: 'scheduled' as const, manual: false, occurrenceDate: '2026-03-01', amountMinor: 10_000, share: 'private' as const };
    expect(occurrenceFix(r, planned)).toBeNull();
    expect(occurrenceFix({ ...r, amountMinor: 12_000 }, planned)).toEqual({ amountMinor: 12_000 });
    expect(occurrenceFix({ ...r, active: false }, planned)).toEqual({ status: 'cancelled' });
    expect(occurrenceFix({ ...r, active: false }, { ...planned, manual: true })).toBeNull(); // edited by the user: kept
    expect(occurrenceFix(r, { ...planned, status: 'posted', share: 'family' })).toEqual({ share: 'private' }); // private: everything private
    const fam = { ...r, share: 'family' } as Recurrence;
    expect(occurrenceFix(fam, planned)).toBeNull(); // a repair never shares
    expect(occurrenceFix(fam, planned, true)).toEqual({ share: 'family' }); // the user sharing it
    expect(occurrenceFix(fam, { ...planned, status: 'posted' }, true)).toBeNull(); // past records stay as they are
  });
  it('M3 r7 #22 approval rejects a match another device moved, cancelled, re-priced or receipted', () => {
    const e = tx({ id: 'e', amountMinor: 5_000, date: '2026-01-09' });
    expect(matchChanged(e, { ...e })).toBe(false);
    expect(matchChanged(e, { ...e, statementMatches: ['bank:x#0'] })).toBe(false); // a statement mark is not a change
    expect(matchChanged(e, undefined)).toBe(true);
    expect(matchChanged(e, { ...e, accountId: 'card' })).toBe(true);
    expect(matchChanged(e, { ...e, status: 'cancelled' })).toBe(true);
    expect(matchChanged(e, { ...e, amountMinor: 7_000 })).toBe(true);
    expect(matchChanged(e, { ...e, docId: 'otherReceipt' })).toBe(true);
    expect(matchChanged(e, { ...e, merchant: 'Corrected Store' })).toBe(true); // never overwrite a correction (r9 #26)
    const pay = tx({ id: 'p', kind: 'debt_payment', accountId: 'bank', toAccountId: 'card', amountMinor: 10_000, costMinor: 0 });
    expect(matchChanged(pay, { ...pay, costMinor: 2_000 })).toBe(true); // card now credited 80, not 100 (r8 #24)
    expect(matchChanged(pay, { ...pay, toAccountId: 'loan' })).toBe(true);
    expect(matchChanged(pay, { ...pay, costMinor: undefined })).toBe(false); // missing cost = 0
    const est = tx({ id: 'kmh_bank_2026-01-15', kind: 'interest', amountMinor: 54_808, estimate: true });
    expect(matchChanged(est, { ...est, amountMinor: 1_768 })).toBe(false); // re-estimated: the bank amount wins anyway
    expect(matchChanged(est, { ...est, amountMinor: 1_768, estimate: false })).toBe(true); // confirmed elsewhere
  });
  it('M3 #10 lines with unknown quantity, unit or unit price are shown for review', () => {
    const d: ReceiptDraft = { type: 'receipt', merchant: 'M', date: '2026-01-01', totalMinor: 100, discountTotalMinor: null, uncertainFields: ['discountTotal'], lines: [
      { rawName: 'A', quantity: '1', unit: 'AD', unitPriceMinor: 100, discountMinor: null, lineTotalMinor: 100 },
      { rawName: 'B', quantity: null, unit: 'AD', unitPriceMinor: 100, discountMinor: null, lineTotalMinor: 100 },
    ] };
    expect(missingFields(d).sort()).toEqual(['discountTotal', 'lines.1']);
  });
});
