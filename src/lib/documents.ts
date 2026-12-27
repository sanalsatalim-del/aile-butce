import { diffDays, isValidDate, type ISODate } from './dates';
import { parseQuantity } from './products';
import { effects } from './ledger';
import type { Txn } from './types';
import { t as tl } from './lang';
import { parseTRY } from './money';
import { fold } from './text';

/** AI output is a draft. Every field may be null (unknown) and carries the model's own uncertainty flag. */
export interface ReceiptLine {
  rawName: string;
  quantity: string | null; // decimal as string ("1.25"), null = unknown
  unit: string | null; // as printed; null = unknown
  unitPriceMinor: number | null;
  discountMinor: number | null;
  lineTotalMinor: number | null;
  /** One of PRODUCT_CATEGORIES; null or absent = not classified yet (the review suggests one from the name). */
  category?: string | null;
  uncertain?: boolean;
}

export interface ReceiptDraft {
  type: 'receipt';
  merchant: string | null;
  date: ISODate | null;
  /** ISO 4217 code as read; null = not readable. Missing on receipts saved before currencies existed = TRY. */
  currency?: string | null;
  /** currency ≠ TRY only: what left the paying account, in kuruş (the ledger is in TRY). */
  chargedMinor?: number | null;
  totalMinor: number | null;
  discountTotalMinor: number | null;
  lines: ReceiptLine[];
  uncertainFields: string[];
}

export interface StatementLine {
  date: ISODate | null;
  description: string | null;
  amountMinor: number | null; // positive
  direction: 'debit' | 'credit' | null; // debit = money out / card spend
  uncertain?: boolean;
}

export interface StatementDraft {
  type: 'statement';
  institution: string | null;
  lines: StatementLine[];
  uncertainFields: string[];
}

export type DocDraft = ReceiptDraft | StatementDraft;

/** What the reading model returns for a receipt: every value exactly as printed, null when not readable. */
export interface AiReceipt {
  merchant: string | null; date: string | null; currency: string | null; total: string | null; discountTotal: string | null;
  lines: { name: string; quantity: string | null; unit: string | null; unitPrice: string | null; discount: string | null; lineTotal: string | null; uncertain: boolean }[];
  uncertainFields: string[];
}

/**
 * The model's receipt → a draft for review. Amounts are converted here (never by the model); a value that was printed
 * but cannot be parsed becomes empty and flagged, and a line whose quantity × unit price is neither its amount nor its
 * amount before the line discount is flagged. Nothing is computed to fill a gap.
 */
export function receiptFromAi(o: AiReceipt): ReceiptDraft {
  const uncertain = new Set(o.uncertainFields);
  const cur = o.currency?.trim().toUpperCase() ?? null;
  const currency = cur && /^[A-Z]{3}$/.test(cur) ? cur : null;
  const money = (s: string | null) => parseReceiptAmount(s, currency);
  const total = money(o.total);
  if (o.total !== null && total === null) uncertain.add('total');
  const discountTotal = money(o.discountTotal);
  if (o.discountTotal !== null && discountTotal === null) uncertain.add('discountTotal');
  const date = o.date && isValidDate(o.date) ? o.date : null;
  if (o.date && !date) uncertain.add('date');
  return {
    type: 'receipt', merchant: o.merchant?.trim() || null, date, currency, totalMinor: total,
    discountTotalMinor: discountTotal === null ? null : Math.abs(discountTotal), uncertainFields: [...uncertain],
    lines: o.lines.map((l) => {
      const lineTotal = money(l.lineTotal), unitPrice = money(l.unitPrice), d = money(l.discount);
      const discount = d === null ? null : Math.abs(d);
      const q = parseQuantity(l.quantity);
      const unparsable = (l.lineTotal !== null && lineTotal === null) || (l.unitPrice !== null && unitPrice === null)
        || (l.discount !== null && d === null) || (l.quantity !== null && q === null);
      const gross = q !== null && unitPrice !== null ? Math.round(Number(q) * unitPrice) : null;
      const off = gross !== null && lineTotal !== null && Math.abs(gross - lineTotal) > 1 && Math.abs(gross - (discount ?? 0) - lineTotal) > 1;
      return {
        rawName: l.name.trim(), quantity: q === null ? null : l.quantity!.trim(), unit: l.unit?.trim() || null,
        unitPriceMinor: unitPrice, discountMinor: discount, lineTotalMinor: lineTotal, uncertain: l.uncertain || unparsable || off,
      };
    }),
  };
}

export const receiptCurrency = (d: Pick<ReceiptDraft, 'currency'>) => (typeof d.currency === 'string' && /^[A-Z]{3}$/.test(d.currency) ? d.currency : 'TRY');

/**
 * An amount exactly as printed on a receipt → hundredths of the receipt's currency. Symbols and letters are dropped.
 * Dollar receipts write "1,234.56", so the separators are swapped; TRY, IDR and euro receipts use "1.234,56".
 * Anything ambiguous returns null (flagged for the user), never a guess.
 */
export function parseReceiptAmount(printed: string | null, currency: string | null | undefined): number | null {
  if (printed === null) return null;
  // currency signs and a leading "*" go; any other letter ("1O,0O") means a misread, not a number to guess from
  let s = printed.replace(/\s|[*₺$€]|TL|TRY|RP|IDR|USD|EUR/gi, '');
  if (/[^\d.,\-−]/.test(s)) return null;
  // "1,887.44" has only one reading in any currency (some tills print it so, and ChatGPT sometimes writes it so)
  if (currency === 'USD' || /^[-−]?\d{1,3}(,\d{3})+\.\d{1,2}$/.test(s)) s = s.replace(/[.,]/g, (c) => (c === '.' ? ',' : '.'));
  return parseTRY(s);
}

export interface Discrepancy { linesSumMinor: number; documentTotalMinor: number | null; diffMinor: number | null; ok: boolean; missingLineTotals: number }

/** Σ line totals − document-level discount vs printed total. Line totals are assumed to be after line discounts. */
export function receiptDiscrepancy(d: ReceiptDraft): Discrepancy {
  const known = d.lines.filter((l) => l.lineTotalMinor !== null);
  // A discount printed as "-10,00" and one printed as "10,00" both reduce the total.
  const sum = known.reduce((s, l) => s + l.lineTotalMinor!, 0) - Math.abs(d.discountTotalMinor ?? 0);
  const missing = d.lines.length - known.length;
  if (d.totalMinor === null) return { linesSumMinor: sum, documentTotalMinor: null, diffMinor: null, ok: false, missingLineTotals: missing };
  const diff = d.totalMinor - sum;
  return { linesSumMinor: sum, documentTotalMinor: d.totalMinor, diffMinor: diff, ok: diff === 0 && missing === 0, missingLineTotals: missing };
}

/** Fields the user must look at before approving. */
export function missingFields(d: DocDraft): string[] {
  const out = new Set(d.uncertainFields);
  if (d.type === 'receipt') {
    if (!d.date) out.add('date');
    if (!d.merchant) out.add('merchant');
    if (d.totalMinor === null) out.add('total');
    if (d.currency === null) out.add('currency');
    // quantity/unit/unit price may stay unknown, but the user is shown that they are
    d.lines.forEach((l, i) => { if (l.lineTotalMinor === null || l.uncertain || !l.rawName || !l.quantity || !l.unit || l.unitPriceMinor === null) out.add(`lines.${i}`); });
  } else {
    d.lines.forEach((l, i) => { if (!l.date || l.amountMinor === null || !l.direction || l.uncertain) out.add(`lines.${i}`); });
  }
  return [...out];
}

/** Statements print "MIGROS" (dotted/dotless I ambiguity) — fold Turkish letters before comparing. */
export { fold };
const tokens = (s: string) => new Set(fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w.length > 2));

export interface MatchCandidate { txn: Txn; score: number; reasons: string[]; alreadyMatched?: boolean }

/**
 * Candidate existing transactions for a statement line: same amount (exact), date within ±maxDays, same direction.
 * Merchant/description token overlap raises the score. Already-matched transactions are skipped.
 * `ambiguous` = more than one candidate with the top score → the user must pick.
 */
/**
 * With `accountId` (statements): direction and amount come from the transaction's effect on THAT account, so a
 * bank-to-card repayment matches as a debit on the bank statement and as a credit on the card statement, and each
 * side is matched separately (refs are "accountId:docId#line"). Without it (receipts): outgoing items by amount.
 */
export function suggestMatches(line: StatementLine, txns: Txn[], lineRef: string, maxDays = 4, accountId?: string): { candidates: MatchCandidate[]; ambiguous: boolean } {
  if (line.amountMinor === null || !line.date) return { candidates: [], ambiguous: false };
  const want = tokens(line.description ?? '');
  const candidates: MatchCandidate[] = [];
  for (const t of txns) {
    if (t.status === 'cancelled' || t.kind === 'opening' || t.kind === 'adjustment') continue; // balances, not bank movements
    // Statements: a transaction already matched on this account side (or by an older unprefixed reference) is
    // still offered — flagged — so a re-photographed page is recognised instead of defaulting to "new".
    // Receipts link through docId and ignore statement matches.
    // Receipts (no accountId): an expense already linked to ANOTHER receipt is offered too, flagged — a second
    // photo of the same receipt has different bytes, so this is the only duplicate signal.
    const alreadyMatched = accountId
      ? Boolean(t.statementMatches?.some((m) => m !== lineRef && (m.startsWith(`${accountId}:`) || !m.includes(':'))))
      : Boolean(t.docId) && `${t.docId}#receipt` !== lineRef;
    let amount = t.amountMinor, out: boolean;
    if (accountId) {
      const e = effects(t).filter(([a]) => a === accountId).reduce((s, [, v]) => s + v, 0);
      if (e === 0) continue;
      amount = Math.abs(e); out = e < 0;
    } else {
      // Receipts are purchases: only expenses qualify — a same-amount transfer must not swallow the spending
      //.
      if (t.kind !== 'expense') continue;
      out = true;
    }
    if (line.direction !== null && (line.direction === 'debit') !== out) continue;
    if (amount !== line.amountMinor) continue;
    const dd = Math.abs(diffDays(t.date, line.date));
    if (dd > maxDays) continue;
    const have = tokens(`${t.merchant ?? ''} ${t.note ?? ''}`);
    const overlap = [...want].filter((w) => have.has(w)).length;
    const reasons = [tl('Tutar aynı', 'Jumlah sama'), dd === 0 ? tl('Tarih aynı', 'Tanggal sama') : tl(`Tarih ${dd} gün farklı`, `Tanggal berbeda ${dd} hari`)];
    if (overlap) reasons.push(tl('Açıklama benzer', 'Keterangan mirip'));
    if (t.status === 'scheduled') reasons.push(tl('Planlı kayıt; onaylayınca gerçekleşti olur', 'Catatan terjadwal; menjadi terealisasi setelah dikonfirmasi'));
    if (alreadyMatched) reasons.push(accountId ? tl('Başka bir ekstre satırıyla zaten eşleşmiş', 'Sudah dicocokkan dengan baris rekening koran lain') : tl('Başka bir fişe zaten bağlı', 'Sudah tertaut ke struk lain'));
    candidates.push({ txn: t, score: 10 - dd + overlap * 3 - (alreadyMatched ? 20 : 0), reasons, alreadyMatched });
  }
  candidates.sort((a, b) => b.score - a.score);
  const fresh = candidates.filter((c) => !c.alreadyMatched);
  const ambiguous = fresh.length > 1 && fresh[0].score - fresh[1].score < 3;
  return { candidates, ambiguous };
}

/**
 * Fields written to a transaction matched by a statement line (besides the statement reference): a scheduled item
 * happened on the line date; a KMH estimate becomes final at the BANK's amount, even if maintenance changed the
 * estimate while the review was open.
 */
export function statementMatchFields(t: Txn, line: StatementLine): Partial<Txn> {
  return {
    ...(t.status === 'scheduled' && line.date ? { status: 'posted' as const, date: line.date, manual: true } : {}),
    ...(t.estimate && line.amountMinor ? { estimate: false, status: 'posted' as const, amountMinor: line.amountMinor } : {}),
  };
}

/**
 * A matched transaction read again at approval time: true if it is no longer the one the user reviewed (gone, or
 * its kind, status, date, receipt link, merchant (a receipt may fill it, r9 #26) or effect on any account — amount, cost part, accounts — changed on another
 * device). A KMH estimate that was
 * re-estimated meanwhile still counts as unchanged: the bank amount replaces it anyway.
 */
export function matchChanged(seen: Txn, now: Txn | undefined): boolean {
  if (!now) return true;
  if ((['kind', 'status', 'date', 'docId', 'merchant'] as const).some((k) => (now[k] ?? null) !== (seen[k] ?? null))) return true;
  if (seen.estimate && now.estimate) return now.accountId !== seen.accountId;
  // What matching compared: the effect on each account (amount, cost part, accounts).
  return JSON.stringify(effects(now)) !== JSON.stringify(effects(seen));
}

/**
 * Review choice after the candidates changed: the current value is kept only if it is exactly what the user
 * explicitly picked and is still valid (a fixed option or a listed candidate); otherwise the default, and the
 * pick is forgotten — an automatic fallback never inherits it, even if it later equals the old pick
 *.
 */
export function keepExplicit(current: string | undefined, picked: string | undefined, fixed: string[], candidates: MatchCandidate[], fallback: string): { value: string; picked: string | undefined } {
  const valid = (c: string) => fixed.includes(c) || candidates.some((x) => x.txn.id === c);
  return current !== undefined && current === picked && valid(current) ? { value: current, picked } : { value: fallback, picked: undefined };
}

/** SHA-256 of the original file bytes (hex). Same image uploaded twice ⇒ same hash. */
export async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
