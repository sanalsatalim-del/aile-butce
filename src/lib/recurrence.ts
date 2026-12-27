import { addDays, addMonths, isValidDate, type ISODate } from './dates';
import type { Recurrence, Txn } from './types';

export const MATERIALIZE_DAYS = 35;
/** Same upper bound as firestore.rules isMoney() */
export const MAX_MINOR = 100_000_000_000_000;

export const occurrenceId = (recurrenceId: string, date: ISODate) => `rec_${recurrenceId}_${date}`;

/** Amount effective on a date. Malformed change entries (shared/legacy data) are ignored, never thrown on. */
export function amountOn(r: Pick<Recurrence, 'amountMinor' | 'amountChanges'>, date: ISODate): number {
  let amt = r.amountMinor;
  const changes = (Array.isArray(r.amountChanges) ? r.amountChanges : [])
    // same bounds as the transaction rules: valid ISO date, 1 kuruş … 1e14 kuruş
    .filter((c) => c && typeof c.fromDate === 'string' && isValidDate(c.fromDate) && Number.isSafeInteger(c.amountMinor) && c.amountMinor > 0 && c.amountMinor <= MAX_MINOR)
    .sort((a, b) => a.fromDate.localeCompare(b.fromDate));
  for (const c of changes) if (c.fromDate <= date) amt = c.amountMinor;
  return amt;
}

/** Occurrences with from < date <= to (from is exclusive so "generatedThrough" can be passed directly). */
export function virtualOccurrences(r: Recurrence, fromExclusive: ISODate, to: ISODate): { id: string; date: ISODate; amountMinor: number }[] {
  const out: { id: string; date: ISODate; amountMinor: number }[] = [];
  const anchor = Number(r.startDate.slice(8, 10));
  for (let i = 0; i < 5000; i++) {
    const date = r.frequency === 'weekly' ? addDays(r.startDate, 7 * i) : addMonths(r.startDate, r.frequency === 'yearly' ? 12 * i : i, anchor);
    if (date > to || (r.endDate && date > r.endDate)) break;
    if (date > fromExclusive) out.push({ id: occurrenceId(r.id, date), date, amountMinor: amountOn(r, date) });
  }
  return out;
}

/**
 * Scheduled transactions to create so that everything up to today + MATERIALIZE_DAYS exists as a document.
 * Ids are deterministic → creating the same occurrence twice (two devices, server + client, retries) can't duplicate.
 */
export function pendingOccurrences(r: Recurrence, today: ISODate, existingIds: Set<string>): { through: ISODate; txns: Txn[] } {
  const through = addDays(today, MATERIALIZE_DAYS);
  const from = r.generatedThrough ?? addDays(r.startDate, -1);
  if (!r.active) return { through: from, txns: [] };
  const txns = virtualOccurrences(r, from, through)
    .filter((o) => !existingIds.has(o.id))
    .map((o): Txn => ({
      id: o.id,
      ownerUid: r.ownerUid,
      familyId: r.familyId,
      share: r.share,
      kind: r.kind,
      status: 'scheduled',
      date: o.date,
      occurrenceDate: o.date,
      accountId: r.accountId,
      toAccountId: r.toAccountId ?? null,
      amountMinor: o.amountMinor,
      category: r.category ?? '',
      note: r.note ?? '',
      recurrenceId: r.id,
      manual: false,
    }));
  return { through: through > from ? through : from, txns };
}

/** After an amount change: scheduled, untouched occurrences on/after the date get the new amount. */
export function occurrencesToReprice(r: Recurrence, txns: Txn[]): { id: string; amountMinor: number }[] {
  return txns.filter((t) => t.recurrenceId === r.id).flatMap((t) => {
    const amountMinor = repricedAmount(r, t);
    return amountMinor === null ? [] : [{ id: t.id, amountMinor }];
  });
}

/** New amount for one occurrence after a price change, or null: only still-planned, user-untouched ones move. */
export function repricedAmount(r: Recurrence, t: Pick<Txn, 'status' | 'manual' | 'occurrenceDate' | 'amountMinor'>): number | null {
  if (t.status !== 'scheduled' || t.manual || !t.occurrenceDate) return null;
  const amountMinor = amountOn(r, t.occurrenceDate);
  return amountMinor !== t.amountMinor ? amountMinor : null;
}

/**
 * What an occurrence must change to agree with its recurrence: a still-planned, untouched one is
 * cancelled when the recurrence is stopped, otherwise priced from it; a private recurrence makes every occurrence
 * private. Sharing is widened only when the user shares the recurrence (`widen`, planned occurrences only) — a
 * repair never shares anything. Pure, so any device can apply it to the state it just read from the server.
 */
export function occurrenceFix(r: Recurrence, t: Pick<Txn, 'status' | 'manual' | 'occurrenceDate' | 'amountMinor' | 'share'>, widen = false): Partial<Txn> | null {
  const p: Partial<Txn> = {};
  if (t.status === 'scheduled' && !t.manual && !r.active) p.status = 'cancelled';
  else { const amountMinor = repricedAmount(r, t); if (amountMinor !== null) p.amountMinor = amountMinor; }
  if (r.share === 'private' && t.share !== 'private') p.share = 'private';
  else if (widen && r.share === 'family' && t.share !== 'family' && (p.status ?? t.status) === 'scheduled') p.share = 'family';
  return Object.keys(p).length ? p : null;
}

/**
 * Amount changes with this one in effect from its date: it replaces any entry for the same date (so 200 → 300 →
 * 200 ends at 200); unchanged if it is already exactly that (a repeated run); 'full' beyond 8 dates.
 */
export function withAmountChange(r: Recurrence, change: { fromDate: ISODate; amountMinor: number }): Recurrence['amountChanges'] | 'full' {
  const list = Array.isArray(r.amountChanges) ? r.amountChanges : [];
  const same = list.filter((c) => c.fromDate === change.fromDate);
  if (same.length === 1 && same[0].amountMinor === change.amountMinor) return list;
  const rest = list.filter((c) => c.fromDate !== change.fromDate);
  return rest.length >= 8 ? 'full' : [...rest, change];
}

/**
 * One bounded generation step from the recurrence as just read from the server: at most `max` occurrences and the
 * cursor to store with them, so a transaction stays under Firestore's 500 writes; `more` = call again
 *. An inactive recurrence yields nothing.
 */
export const GENERATION_CHUNK = 400;
export function generationChunk(r: Recurrence, today: ISODate, existingIds: Set<string>, max = GENERATION_CHUNK): { txns: Txn[]; through: ISODate; more: boolean } {
  const p = pendingOccurrences(r, today, existingIds);
  if (p.txns.length <= max) return { ...p, more: false };
  const txns = p.txns.slice(0, max);
  return { txns, through: txns[max - 1].date, more: true };
}

/**
 * Ids of every occurrence that may exist for a recurrence: generation only creates dates up to generatedThrough
 * (moving it in the same write), and stopping cancels later ones without deleting them — so endDate is ignored.
 */
export function generatedOccurrenceIds(r: Recurrence): string[] {
  return virtualOccurrences({ ...r, endDate: null }, addDays(r.startDate, -1), r.generatedThrough ?? r.startDate).map((o) => o.id);
}
