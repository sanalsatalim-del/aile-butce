# Calculation rules

All rules live in `src/lib` and are covered by `tests/unit/engine.test.ts`.

## Money, rates, rounding
- Amounts are integer **kuruş** (`amountMinor`). Rates are integer **ppm** (4,08 % = 40 800).
- Products with rates use BigInt; each component is rounded once, **half away from zero** (yarım yukarı), to kuruş.
- Input `"1.234,56"` is parsed from the digit string (no floats); 3+ decimals are rejected, not rounded.
- Aggregates use checked addition; a total outside the exact integer range is rejected.
- Display: `tr-TR` currency; debts and negative nets show a real minus sign (−), positives can show +.

## Dates
- Calendar days (`YYYY-MM-DD`) in Europe/Istanbul. Month arithmetic keeps the day and clamps to month end
  (31 Ocak + 1 ay = 28/29 Şubat; a 31st anchor returns to 31 in longer months).

## Totals
- Income/expense exclude: opening balances, adjustments, transfers (incl. card repayments), the principal part of
  debt payments, scheduled and cancelled items. Card purchases are expenses once, when made.
- Debt payment = principal (settles the debt account) + `costMinor` (interest + taxes, an expense).

## Dashboard
- **Kullanılabilir para**: positive balances of cash and bank accounts. Card/KMH limits are never included.
- **Kalan borç**: every negative balance (KMH usage, card debt, loan/installment principal), shown with −.
- **Net**: available − debt, signed.
- **Projection**: signed cash+bank balance today, moved by scheduled items, future-dated posted items and
  recurring occurrences that touch cash/bank. Overdue scheduled/unmaterialized items are assumed this month. The
  "Bu tahmin neye dayanıyor?" list shows every assumption.
- **Debt ring**: progress = (baseline − current) / baseline, hue red(0) → green(130), always with text and value.
  Zero baseline + no debt = "Borç yok"; zero baseline + new debt or debt above baseline = 0 % with an explanation and
  a button to reset the baseline. Family view adds other members' shared accounts via their snapshots only.

## Opening balance sheet
- One `opening` transaction per account at the chosen date; not income or expense.
- Debt plans added later only schedule payments that settle the existing balance. If the plan's remaining principal
  differs from the account balance, only the exact difference is offered (adjustment or a new-loan disbursement
  transfer); posted installments count as paid.

## Consumer loans (`loan.ts`)
- Periodic rate r = monthly rate × frequency months (1 or 3). Effective e = r × (1 + KKDF + BSMV).
- Installment A = P·e·(1+e)^n / ((1+e)^n − 1), exact BigInt rational, rounded half-up.
- Each period: interest = round(B·r); KKDF = round(interest·kkdf); BSMV = round(interest·bsmv);
  principal = A − interest − taxes; the last installment pays the exact remaining balance.
- Variable rate: from the change period, A is recomputed on the remaining balance and term.
- Fees are upfront and shown separately (total cost = interest + taxes + fees).
- Reference: 100.000 TL, %3/ay, 12 ay, KKDF+BSMV %15 → taksit **10.593,48 TL**, toplam faiz 20.862,94 TL, every row
  equal to an independent Python `Decimal` implementation.

## Installment debts
- Remaining = total − paid installments; the last installment absorbs `total − (n−1)·installment` (must be > 0).

## KMH (overdraft)
- Interest = Σ days (|interest-bearing principal| × that day's monthly rate) / 30; KKDF and BSMV on the interest.
- **No interest on interest** (6502 sayılı Kanun m.4/7): charged interest/taxes are tracked separately; inflows
  pay them first; they never bear interest.
- Day count: default **includes the repayment day** (the day a negative balance is repaid still bears interest);
  option "endOfDay". Weekend/holiday value-date shifts are not modelled.
- Rates: base rate plus dated changes, applied from their date only.
- Periods end on the statement day (clamped to month end); a new period starts the day after the last covered one,
  so changing the statement day never re-charges days. Charges are **estimates** until the user enters the bank's
  amount; unconfirmed estimates are recalculated after backdated entries.

## Rate defaults and sources (`rates.ts`) — verify before relying on them
| Rule | Default | Effective | Source / status |
|---|---|---|---|
| KMH maximum monthly rate | %4,08 | 2026-12-01 | TCMB announcement as reported by news sources; **not verified against TCMB's own table** |
| KKDF, consumer loans | %15 (konut %0) | approx. 2023 | secondary sources; confirm in Resmî Gazete |
| BSMV, consumer loans | %15 (konut exempt) | 2023 H2 (approx.) | secondary sources; confirm in Resmî Gazete |

Users can enter their bank's own terms; each account stores the rate's source label and effective date.

## Receipts and statements
- Receipt check: Σ line totals − document discount vs printed total; missing line totals are counted and shown.
- Duplicate photos: SHA-256 of the original file. Duplicate transactions: amount equal, date within ±4 days,
  description tokens (Turkish letters folded: "MIGROS" = "Migros"); more than one close candidate = ambiguous, the
  user picks. Statement matching uses the effect on the statement's account, per account side.
