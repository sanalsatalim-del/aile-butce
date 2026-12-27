import type { ISODate } from './dates';
import type { InstallmentPlan, LoanTerms } from './loan';

/** private: only the owner. family: every member of owner's family can READ. Only the owner can edit. */
export type Share = 'private' | 'family';

export interface Owned {
  id: string;
  ownerUid: string;
  familyId: string | null;
  share: Share;
}

export type AccountType = 'cash' | 'bank' | 'credit_card' | 'loan' | 'installment';
export const LIQUID: AccountType[] = ['cash', 'bank'];

export interface RateSource {
  /** e.g. "TCMB azami KMH faizi" or "Bankamın sözleşmesi" */
  label: string;
  url?: string;
  effectiveFrom: ISODate;
}

export interface KmhTerms {
  monthlyRatePpm: number;
  kkdfPpm: number;
  bsmvPpm: number;
  /** Day of month interest is charged (hesap kesim günü), 1–31 (clamped to month end) */
  statementDay: number;
  /** Interest = Σ daily interest-bearing principal × monthly rate / dayBasis */
  dayBasis: 30;
  source: RateSource;
  /** Rate changes effective from a date (never applied retroactively). Base monthlyRatePpm applies before the first. */
  rateChanges?: { fromDate: ISODate; monthlyRatePpm: number }[];
  /** Default 'includeRepaymentDay': the day a negative balance is repaid still bears interest. */
  dayCount?: 'includeRepaymentDay' | 'endOfDay';
}

export interface Account extends Owned {
  name: string;
  type: AccountType;
  archived?: boolean;
  /** Credit card or overdraft limit. Information only — never counted as available money. */
  limitMinor?: number | null;
  kmh?: KmhTerms | null;
  loan?: (LoanTerms & { paidCount: number; payFromAccountId: string; source?: RateSource }) | null;
  installment?: (InstallmentPlan & { payFromAccountId: string }) | null;
  /** Written by the owner's device so family members can see a shared account's balance without its transactions. */
  balanceSnapshot?: { minor: number; asOf: ISODate } | null;
}

export type TxnKind = 'opening' | 'income' | 'expense' | 'transfer' | 'debt_payment' | 'interest' | 'adjustment';
export type TxnStatus = 'scheduled' | 'posted' | 'cancelled';
export interface Txn extends Owned {
  kind: TxnKind;
  status: TxnStatus;
  date: ISODate;
  /** Money leaves (expense/transfer/debt_payment/interest) or arrives (income) here. opening/adjustment: signed amount. */
  accountId: string;
  /** transfer target, or the debt account a debt_payment settles */
  toAccountId?: string | null;
  /** Positive kuruş. Only opening/adjustment may be negative. */
  amountMinor: number;
  /** debt_payment only: interest + taxes part (counted as expense); the rest settles principal */
  costMinor?: number;
  category?: string;
  note?: string;
  merchant?: string;
  /** Amount is the app's estimate, not yet confirmed by the bank */
  estimate?: boolean;
  recurrenceId?: string | null;
  /** Original due date for generated items (kept when postponed) */
  occurrenceDate?: ISODate | null;
  /** True once the user changed a generated item — generators never overwrite it */
  manual?: boolean;
  scheduleRef?: string | null;
  docId?: string | null;
  /** Statement lines ("docId#index") confirmed to be this same transaction */
  statementMatches?: string[];
  details?: Record<string, number | string>;
}

export interface Recurrence extends Owned {
  kind: 'income' | 'expense' | 'transfer';
  accountId: string;
  toAccountId?: string | null;
  category?: string;
  note?: string;
  amountMinor: number;
  /** Amount changes effective from a date (zam, fiyat değişikliği) */
  amountChanges: { fromDate: ISODate; amountMinor: number }[];
  frequency: 'weekly' | 'monthly' | 'yearly';
  startDate: ISODate;
  endDate?: ISODate | null;
  active: boolean;
  /** Occurrences up to this date have been materialized as Txn documents */
  generatedThrough?: ISODate | null;
}

export const CATEGORIES_EXPENSE = ['Market', 'Fatura', 'Kira', 'Ulaşım', 'Sağlık', 'Eğitim', 'Giyim', 'Yeme-içme', 'Tarım girdisi', 'Faiz ve vergi', 'Diğer'];
export const CATEGORIES_INCOME = ['Maaş', 'Ek gelir', 'Satış', 'Kira geliri', 'Diğer'];

export const ACCOUNT_LABEL: Record<AccountType, string> = {
  cash: 'Nakit',
  bank: 'Banka hesabı',
  credit_card: 'Kredi kartı',
  loan: 'Kredi',
  installment: 'Taksitli borç',
};
