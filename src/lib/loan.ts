import { addMonths, type ISODate } from './dates';
import { applyRate, divRound, sumMinor } from './money';
import { t as tl } from './lang';

/**
 * Turkish consumer loan (eşit taksitli) schedule.
 * Conventions (docs/CALCULATIONS.md):
 *  - periodic rate r = monthly rate × frequencyMonths (simple, as banks quote monthly rates)
 *  - KKDF and BSMV are charged on each period's interest: e = r × (1 + kkdf + bsmv)
 *  - installment A = P·e / (1 − (1+e)^−n), rounded half-up to kuruş
 *  - each period: interest = round(B·r), kkdf = round(interest·kkdf), bsmv = round(interest·bsmv),
 *    principal = A − interest − taxes; the last period pays the exact remaining balance
 *  - variable rate: from a rate-change period the installment is recomputed on the remaining balance/term
 *  - fees (tahsis ücreti vb.) are paid upfront and listed separately
 */
export interface LoanTerms {
  principalMinor: number;
  monthlyRatePpm: number;
  termCount: number;
  frequencyMonths: 1 | 3;
  kkdfPpm: number;
  bsmvPpm: number;
  firstPaymentDate: ISODate;
  feeMinor?: number;
  rateType?: 'fixed' | 'variable';
  rateChanges?: { fromPeriod: number; monthlyRatePpm: number }[];
}

export interface LoanRow {
  n: number;
  date: ISODate;
  paymentMinor: number;
  interestMinor: number;
  kkdfMinor: number;
  bsmvMinor: number;
  principalMinor: number;
  balanceAfterMinor: number;
  ratePpm: number;
}

export interface LoanSchedule {
  rows: LoanRow[];
  installmentMinor: number;
  totalInterestMinor: number;
  totalTaxMinor: number;
  totalPaidMinor: number;
  feeMinor: number;
  totalCostMinor: number;
}

/**
 * A = P·e·(1+e)^n / ((1+e)^n − 1), e = r·(1 + kkdf + bsmv), computed as an exact rational with BigInt
 * and rounded half-up once (no float64).
 */
export function annuity(balanceMinor: number, periodicRatePpm: number, kkdfPpm: number, bsmvPpm: number, n: number): number {
  if (n <= 0) return balanceMinor;
  const eNum = BigInt(periodicRatePpm) * BigInt(1_000_000 + kkdfPpm + bsmvPpm); // e = eNum / 1e12
  if (eNum === 0n) return Number(divRound(BigInt(balanceMinor), BigInt(n)));
  const eDen = 1_000_000_000_000n;
  const x = (eDen + eNum) ** BigInt(n), y = eDen ** BigInt(n);
  return Number(divRound(BigInt(balanceMinor) * eNum * x, eDen * (x - y)));
}

/** A plan (re)save writes old + new installments in one atomic write (≤ 500): 1 + 240 + 240 + 2. */
export const MAX_TERMS = 240;

export function validateLoan(t: LoanTerms): string[] {
  const errs: string[] = [];
  if (!Number.isSafeInteger(t.principalMinor) || t.principalMinor <= 0) errs.push(tl('Anapara sıfırdan büyük olmalı.', 'Pokok harus lebih dari nol.'));
  if (!Number.isInteger(t.termCount) || t.termCount < 1 || t.termCount > MAX_TERMS) errs.push(tl(`Vade 1–${MAX_TERMS} arası olmalı.`, `Tenor harus antara 1–${MAX_TERMS}.`));
  if (!Number.isInteger(t.monthlyRatePpm) || t.monthlyRatePpm < 0 || t.monthlyRatePpm > 200_000) errs.push(tl('Aylık faiz %0–%20 arası olmalı.', 'Bunga bulanan harus antara 0%–20%.'));
  if (t.kkdfPpm < 0 || t.bsmvPpm < 0) errs.push(tl('Vergi oranları negatif olamaz.', 'Tarif pajak tidak boleh negatif.'));
  return errs;
}

export function loanSchedule(t: LoanTerms): LoanSchedule {
  const errs = validateLoan(t);
  if (errs.length) throw new Error(errs.join(' '));
  // Rules can't validate list elements; drop malformed rate changes here.
  const changes = (Array.isArray(t.rateChanges) ? t.rateChanges : [])
    .filter((c) => c && Number.isInteger(c.fromPeriod) && c.fromPeriod >= 2 && c.fromPeriod <= t.termCount && Number.isInteger(c.monthlyRatePpm) && c.monthlyRatePpm >= 0 && c.monthlyRatePpm <= 200_000)
    .sort((a, b) => a.fromPeriod - b.fromPeriod);
  let rate = t.monthlyRatePpm;
  let periodic = rate * t.frequencyMonths;
  let balance = t.principalMinor;
  let A = annuity(balance, periodic, t.kkdfPpm, t.bsmvPpm, t.termCount);
  const firstA = A;
  const rows: LoanRow[] = [];
  const anchor = Number(t.firstPaymentDate.slice(8, 10));
  for (let n = 1; n <= t.termCount; n++) {
    const change = t.rateType === 'variable' ? changes.find((c) => c.fromPeriod === n) : undefined;
    if (change) {
      rate = change.monthlyRatePpm;
      periodic = rate * t.frequencyMonths;
      A = annuity(balance, periodic, t.kkdfPpm, t.bsmvPpm, t.termCount - n + 1);
    }
    const interest = applyRate(balance, periodic);
    const kkdf = applyRate(interest, t.kkdfPpm);
    const bsmv = applyRate(interest, t.bsmvPpm);
    const last = n === t.termCount;
    let principal = last ? balance : A - interest - kkdf - bsmv;
    if (principal > balance) principal = balance; // rounding can't overpay
    if (principal < 0) principal = 0; // payment below interest (shouldn't happen with annuity)
    balance -= principal;
    rows.push({
      n,
      date: addMonths(t.firstPaymentDate, (n - 1) * t.frequencyMonths, anchor),
      paymentMinor: principal + interest + kkdf + bsmv,
      interestMinor: interest,
      kkdfMinor: kkdf,
      bsmvMinor: bsmv,
      principalMinor: principal,
      balanceAfterMinor: balance,
      ratePpm: rate,
    });
  }
  // Exact, range-checked totals: an out-of-range plan throws instead of being rounded.
  const sum = (f: (r: LoanRow) => number) => sumMinor(rows.map(f));
  const fee = t.feeMinor ?? 0;
  const totalInterest = sum((r) => r.interestMinor);
  const totalTax = sumMinor(rows.flatMap((r) => [r.kkdfMinor, r.bsmvMinor]));
  return {
    rows,
    installmentMinor: firstA,
    totalInterestMinor: totalInterest,
    totalTaxMinor: totalTax,
    totalPaidMinor: sum((r) => r.paymentMinor),
    feeMinor: fee,
    totalCostMinor: sumMinor([totalInterest, totalTax, fee]),
  };
}

/** Remaining rows after `paidCount` installments (for existing loans entered mid-term). */
export function remainingLoanRows(s: LoanSchedule, paidCount: number): LoanRow[] {
  return s.rows.slice(Math.max(0, paidCount));
}

/**
 * Installment debt (taksitli borç): no interest split — just the remaining payments.
 * The last installment absorbs any difference between total and n × installment.
 */
export interface InstallmentPlan {
  firstPaymentDate: ISODate;
  totalMinor: number;
  termCount: number;
  installmentMinor: number;
  paidCount: number;
}

export interface InstallmentRow { n: number; date: ISODate; paymentMinor: number; balanceAfterMinor: number }

export function validateInstallment(p: InstallmentPlan): string[] {
  const errs: string[] = [];
  if (!(p.totalMinor > 0)) errs.push(tl('Toplam borç sıfırdan büyük olmalı.', 'Total utang harus lebih dari nol.'));
  if (!Number.isInteger(p.termCount) || p.termCount < 1 || p.termCount > MAX_TERMS) errs.push(tl(`Taksit sayısı 1–${MAX_TERMS} arası olmalı.`, `Jumlah cicilan harus antara 1–${MAX_TERMS}.`));
  if (!(p.installmentMinor > 0)) errs.push(tl('Taksit tutarı sıfırdan büyük olmalı.', 'Jumlah cicilan harus lebih dari nol.'));
  if (!Number.isInteger(p.paidCount) || p.paidCount < 0 || p.paidCount > p.termCount) errs.push(tl('Ödenen taksit sayısı 0 ile vade arasında olmalı.', 'Jumlah cicilan terbayar harus antara 0 dan tenor.'));
  if (p.installmentMinor * (p.termCount - 1) >= p.totalMinor && p.termCount > 1) errs.push(tl('Taksit × (vade − 1) toplam borcu aşıyor; tutarları kontrol edin.', 'Cicilan × (tenor − 1) melebihi total utang; periksa jumlahnya.'));
  return errs;
}

export function installmentSchedule(p: InstallmentPlan): { rows: InstallmentRow[]; remainingMinor: number; lastInstallmentMinor: number } {
  const errs = validateInstallment(p);
  if (errs.length) throw new Error(errs.join(' '));
  const lastAmount = p.totalMinor - p.installmentMinor * (p.termCount - 1);
  const rows: InstallmentRow[] = [];
  let balance = p.totalMinor;
  const anchor = Number(p.firstPaymentDate.slice(8, 10));
  for (let n = 1; n <= p.termCount; n++) {
    const pay = n === p.termCount ? lastAmount : p.installmentMinor;
    balance -= pay;
    if (n > p.paidCount) rows.push({ n, date: addMonths(p.firstPaymentDate, n - 1, anchor), paymentMinor: pay, balanceAfterMinor: balance });
  }
  const remainingMinor = rows.reduce((s, r) => s + r.paymentMinor, 0);
  return { rows, remainingMinor, lastInstallmentMinor: lastAmount };
}
