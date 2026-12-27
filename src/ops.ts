// Operations that must work from the server's state, kept apart from the React screens so they can be tested
// against the real schema and row-level security with any Db (tests/db/ops.test.ts runs them on PGlite).
import { doc, fromRow, getDocFromServer, runTransaction, type Db, type DocumentData, type Timestamp } from './fs';
import { generatedOccurrenceIds, occurrenceFix } from './lib/recurrence';
import { planBalanceDelta, postedSchedulePrincipal } from './lib/debts';
import { balances } from './lib/ledger';
import type { Account, Recurrence, Txn } from './lib/types';
import type { ISODate } from './lib/dates';

/**
 * Changes a recurrence (`patch` computed from its server state, in one transaction) and then brings every
 * occurrence that may exist into agreement with it. Occurrences are always
 * DERIVED from the recurrence as read in each step (occurrenceFix), never from what this pass intended: competing
 * or interrupted passes, a change and revert, generation in between — all converge on the recurrence's final state,
 * and an interrupted propagation is completed by the owner's next maintenance run (useMaintenance).
 * `widen` = this is the user sharing the recurrence. `afterStep` lets a test interleave another writer.
 */
export async function changeRecurrence(db: Db, rid: string, patch: (fresh: Recurrence) => DocumentData, widen = false, afterStep?: () => Promise<void>) {
  await runTransaction(db, async (tx) => {
    const rRef = doc(db, 'recurrences', rid);
    const cur = await tx.get(rRef);
    if (!cur.exists()) throw new Error('Bu tekrar artık yok.');
    tx.update(rRef, patch({ ...cur.data(), id: rid } as Recurrence)); // may throw first (full list); updated_at moves on the server
  });
  await afterStep?.();
  await propagateRecurrence(db, rid, widen, afterStep);
}

/**
 * Every occurrence that may exist, ≤ 400 per transaction, each step against the recurrence it just read. If the
 * recurrence is written meanwhile (its server-set updatedAt moves — even a change and revert), the pass starts
 * over, so when it returns every occurrence agrees with the recurrence as it then is.
 */
export async function propagateRecurrence(db: Db, rid: string, widen = false, afterStep?: () => Promise<void>) {
  const done = new Set<string>();
  let seen: string | null = null;
  for (;;) {
    const step = await runTransaction(db, async (tx) => {
      const cur = await tx.get(doc(db, 'recurrences', rid));
      if (!cur.exists()) return { ids: [] as string[], last: true, version: '', restart: false };
      const fresh = { ...cur.data(), id: rid } as Recurrence;
      const at = cur.data()!.updatedAt as Timestamp | undefined;
      const version = at ? `${at.seconds}.${at.nanoseconds}` : '-';
      const restart = seen !== null && version !== seen;
      const todo = generatedOccurrenceIds(fresh).filter((id) => restart || !done.has(id));
      const ids = todo.slice(0, 400);
      const snaps = await Promise.all(ids.map((id) => tx.get(doc(db, 'transactions', id))));
      snaps.forEach((s) => {
        const fix = s.exists() ? occurrenceFix(fresh, s.data() as Txn, widen) : null;
        if (fix) tx.update(s.ref, fix);
      });
      return { ids, last: todo.length <= 400, version, restart };
    });
    if (step.restart) done.clear();
    seen = step.version;
    step.ids.forEach((id) => done.add(id));
    if (step.last) return;
    await afterStep?.();
  }
}

/**
 * The account's revision and the debt correction a plan implies, both read from the SERVER: the account first,
 * then every transaction on it. Every write that moves a debt balance stamps the account's updatedAt (enforced by
 * the rules), so if the revision is still the same when the plan is committed, this ledger was complete and current
 * — whatever this device's cache held.
 */
export async function serverPlanDelta(db: Db, a: Account, plan: Account, asOf: ISODate): Promise<{ rev: Timestamp | null; delta: number }> {
  const acc = await getDocFromServer(doc(db, 'accounts', a.id));
  const rev = (acc.data()?.updatedAt as Timestamp | undefined) ?? null;
  // ponytail: two unpaged reads of one account's ledger; page them past PostgREST's 1000-row cap per account
  const [from, to] = await Promise.all([
    db.list('transactions', { owner_uid: a.ownerUid, account_id: a.id }),
    db.list('transactions', { owner_uid: a.ownerUid, to_account_id: a.id }),
  ]);
  const ledger = new Map<string, Txn>();
  [...from, ...to].forEach((r) => ledger.set(String(r.id), fromRow<Txn>(r)));
  const txns = [...ledger.values()];
  return { rev, delta: planBalanceDelta(balances(txns, asOf).get(a.id) ?? 0, plan, postedSchedulePrincipal(a.id, txns, asOf)) };
}

export const sameRev = (x: Timestamp | null, y: Timestamp | null) => (x && y ? x.isEqual(y) : x === y);
