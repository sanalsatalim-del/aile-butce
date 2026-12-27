import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { doc, runTransaction, serverTimestamp, writeBatch, type DocumentData, type DocumentSnapshot, type WriteBatch } from './fs';
import { db, objects, store, uid } from './store';
import type { Account, Owned, Recurrence, Share, Txn } from './lib/types';
import { balances } from './lib/ledger';
import { generationChunk, occurrenceFix, pendingOccurrences } from './lib/recurrence';
import { kmhPlan, type KmhPlan } from './lib/kmh';
import { todayTR } from './lib/dates';
import { propagateRecurrence } from './ops';

export interface Profile {
  displayName?: string;
  familyId?: string | null;
  debtBaselineMinor?: number;
  debtBaselineDate?: string;
  openingDate?: string;
  onboardedAt?: unknown;
}
/** The phone's one user, in the shape the screens use. */
export interface User { uid: string }
const USER: User = { uid };
export interface DocRecord extends Owned {
  kind: 'receipt' | 'statement';
  status: 'uploaded' | 'extracting' | 'extracted' | 'failed' | 'approved';
  storagePath: string;
  sha256: string;
  fileName?: string;
  createdAt?: { toMillis(): number } | null;
  draft?: import('./lib/documents').DocDraft | null;
  simulated?: boolean;
  error?: string | null;
  approvedTxnIds?: string[];
  reviewed?: import('./lib/documents').DocDraft | null;
}

type Mine<T> = T & { mine: boolean };

interface Coll<T> { items: Mine<T>[]; synced: boolean; error: string | null }

/** The records of one table, as app objects. */
function useRecords<T extends Owned>(t: string, version: number): Coll<T> {
  return useMemo(() => ({ items: objects<T>(t).map((x) => ({ ...x, mine: true })), synced: store.synced.has(t), error: store.errors.get(t) ?? null }), [t, version]);
}

interface Data {
  user: User;
  profile: Profile | null;
  accounts: Coll<Account>;
  txns: Coll<Txn>;
  recurrences: Coll<Recurrence>;
  documents: Coll<DocRecord>;
  /** Posted balances of MY accounts, computed from my transactions. */
  myBalances: Map<string, number>;
}

const Ctx = createContext<Data | null>(null);
export const useData = () => useContext(Ctx)!;

/** The records every figure is worked out from: my accounts, transactions and recurring items. */
export function useMine() {
  const { accounts, txns, recurrences } = useData();
  return useMemo(() => {
    const own = <T,>(c: Coll<T>) => c.items.filter((x) => x.mine);
    return { accounts: own(accounts), txns: own(txns), recs: own(recurrences) };
  }, [accounts, txns, recurrences]);
}

export function DataProvider({ children }: { children: ReactNode }) {
  const version = useSyncExternalStore(store.subscribe, () => store.version);

  const profile = useMemo<Profile | null>(() => objects<Profile & { id: string }>('profiles').find((x) => x.id === uid) ?? {}, [version]);
  const accounts = useRecords<Account>('accounts', version);
  const txns = useRecords<Txn>('transactions', version);
  const recurrences = useRecords<Recurrence>('recurrences', version);
  const documents = useRecords<DocRecord>('documents', version);

  const myTxns = useMemo(() => txns.items.filter((t) => t.mine), [txns.items]);
  // As of today, like the dashboard: a future-dated posted item is in the projection, not today's balance —
  // account lists, debts and shared snapshots all use this. `today` changes at midnight, which also
  // re-renders every screen.
  const today = useToday();
  const myBalances = useMemo(() => balances(myTxns, today), [myTxns, today]);

  useMaintenance(today, accounts, txns, recurrences);

  const value: Data = { user: USER, profile, accounts, txns, recurrences, documents, myBalances };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Today's date in Türkiye, refreshed every minute and when the app returns to the foreground. */
function useToday() {
  const [today, setToday] = useState(todayTR);
  useEffect(() => {
    const tick = () => setToday(todayTR());
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  return today;
}

/**
 * Materializes recurring items and KMH interest.
 * Generated records are written create-if-absent inside a transaction: a record another
 * device already created — and maybe posted or edited — is never overwritten. KMH estimates are corrected only
 * while they are still unconfirmed estimates.
 */
function useMaintenance(today: string, accounts: Coll<Account>, txns: Coll<Txn>, recurrences: Coll<Recurrence>) {
  const ran = useRef('');
  // A run that failed (e.g. the phone was full) is retried after 30 s, not only when the data changes.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!accounts.synced || !txns.synced || !recurrences.synced) return;
    // Any change to my records re-runs it (a date-only edit can change KMH interest). The plan is
    // idempotent: once generated/corrected it yields no writes, so extra runs cost only the local computation.
    const key = JSON.stringify([today, txns.items, recurrences.items, accounts.items].map((x) => (Array.isArray(x) ? x.filter((y: { mine?: boolean }) => y.mine) : x)));
    if (ran.current === key) return;
    ran.current = key;
    const mine = txns.items.filter((t) => t.mine);
    const existing = new Set(mine.map((t) => t.id));
    const creates: Txn[] = [];
    const corrections: KmhPlan['updates'] = [];
    // Recurrences with something to generate, judged from this cache; the work itself is decided from the server.
    const recWork = recurrences.items.filter((r) => {
      if (!r.mine) return false;
      const p = pendingOccurrences(r, today, existing);
      return p.txns.length > 0 || (p.through !== r.generatedThrough && r.active);
    }).map((r) => r.id);
    for (const a of accounts.items.filter((x) => x.mine)) {
      const plan = kmhPlan(a, mine, today);
      creates.push(...plan.creates);
      corrections.push(...plan.updates);
    }
    void (async () => {
      // Generated from the recurrence as read in the same transaction, in bounded steps that each move the cursor:
      // one stopped, changed or unshared on another device meanwhile makes the transaction retry with the new
      // state, so nothing comes from an old version.
      for (const rid of recWork) {
        for (let more = true; more;) {
          more = await runTransaction(db, async (tx) => {
            const rRef = doc(db, 'recurrences', rid);
            const cur = await tx.get(rRef);
            if (!cur.exists()) return false;
            const r = { ...cur.data(), id: rid } as Recurrence;
            const c = generationChunk(r, today, existing);
            c.txns.forEach((t) => tx.create(doc(db, 'transactions', t.id), stripId(t)));
            if (c.through !== r.generatedThrough && r.active) tx.update(rRef, { generatedThrough: c.through });
            return c.more;
          });
        }
      }
      // Repair: occurrences that disagree with their recurrence here (an interrupted stop/reprice/unshare on some
      // device) are brought into line from the server's state — narrowing sharing only.
      for (const r of recurrences.items.filter((x) => x.mine)) {
        if (mine.some((t) => t.recurrenceId === r.id && occurrenceFix(r, t) !== null)) await propagateRecurrence(db, r.id);
      }
      // create-if-absent (apply_ops "create"): another device's version of a generated record is never replaced
      for (let i = 0; i < creates.length; i += 400) {
        await runTransaction(db, async (tx) => { creates.slice(i, i + 400).forEach((t) => tx.create(doc(db, 'transactions', t.id), stripId(t))); });
      }
      for (const u of corrections) {
        await runTransaction(db, async (tx) => {
          const ref = doc(db, 'transactions', u.id);
          const cur = await tx.get(ref);
          if (cur.exists() && cur.data()!.estimate === true && !cur.data()!.manual) tx.update(ref, { amountMinor: u.amountMinor, status: u.status, details: u.details });
        });
      }
    })().catch((e) => {
      console.error(e);
      ran.current = ''; // not done: the same data must run again
      setTimeout(() => setAttempt((n) => n + 1), 30_000);
    });
  }, [today, accounts, txns, recurrences, attempt]);
}

export function stripId<T extends { id: string; mine?: boolean }>(x: T): Omit<T, 'id' | 'mine'> {
  const { id: _id, mine: _m, ...rest } = x;
  return rest as Omit<T, 'id' | 'mine'>;
}

/**
 * Batched writes, each batch atomic. Max 500 writes per batch.
 */
export async function commitChunks(ops: ((b: WriteBatch) => void)[], size = 500) {
  for (let i = 0; i < ops.length; i += size) {
    const b = writeBatch(db);
    ops.slice(i, i + size).forEach((op) => op(b));
    await b.commit();
  }
}

/**
 * One atomic write that first re-reads `reads` and aborts with the message `stale` returns if they changed since
 * the user reviewed them. Transactions don't queue offline, so this needs a connection —
 * and an interrupted save leaves nothing half-written (M4 #2). Max 500 writes.
 */
export async function commitIfFresh(reads: string[], stale: (snaps: DocumentSnapshot[]) => string | null, ops: ((b: WriteBatch) => void)[]) {
  try {
    await runTransaction(db, async (tx) => {
      const snaps = await Promise.all(reads.map((p) => { const [c, id] = p.split('/'); return tx.get(doc(db, c, id)); }));
      const why = stale(snaps);
      if (why) throw new Error(why);
      ops.forEach((op) => op(tx));
    });
  } catch (e) {
    throw e;
  }
}

/** 20 random letters/digits, like Firestore auto ids: never contains "_" (reserved for generated ids). */
export function newId(_col?: string) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => abc[b % 62]).join('');
}

/** Owner fields for a new record. Shared records need a family. */
export function ownerFields(uid: string, familyId: string | null | undefined, share: Share = 'private') {
  return { ownerUid: uid, familyId: familyId ?? null, share: familyId ? share : 'private' };
}

/**
 * Loan/installment accounts that a write of these transaction versions (before/after) can move. The database
 * stamps their updated_at itself (trigger stamp_debt), so a loan plan prepared before the write is refused
 *; stamping here as well keeps the optimistic copy in step.
 */
export function debtStamps(accounts: (Account & { mine?: boolean })[], ...versions: (Partial<Txn> | null | undefined)[]): ((b: WriteBatch) => void)[] {
  const debt = new Set(accounts.filter((a) => a.mine && (a.type === 'loan' || a.type === 'installment')).map((a) => a.id));
  const ids = new Set(versions.flatMap((t) => (t ? [t.accountId, t.toAccountId] : [])).filter((x): x is string => typeof x === 'string' && debt.has(x)));
  return [...ids].map((id) => (b: WriteBatch) => b.update(doc(db, 'accounts', id), { updatedAt: serverTimestamp() }));
}

/** Writes one transaction together with its debt-account stamps (one batch, works offline). */
export function writeTxn(accounts: (Account & { mine?: boolean })[], id: string, op: 'set' | 'update' | 'delete', data: DocumentData | null, before: Txn | undefined, onError: (m: string) => void) {
  const ref = doc(db, 'transactions', id);
  const after = op === 'delete' ? undefined : ({ ...before, ...data } as Partial<Txn>);
  void commitChunks([
    (b) => { if (op === 'set') b.set(ref, data!); else if (op === 'update') b.update(ref, data!); else b.delete(ref); },
    ...debtStamps(accounts, before, after),
  ]).catch((e) => onError(errorText(e)));
}

export function put(col: string, id: string, data: DocumentData, onError: (m: string) => void) {
  writeBatch(db).set(doc(db, col, id), data).commit().catch((e) => onError(errorText(e)));
}
export function patch(col: string, id: string, data: DocumentData, onError: (m: string) => void) {
  writeBatch(db).update(doc(db, col, id), data).commit().catch((e) => onError(errorText(e)));
}
export { deleteField } from './fs';

export function errorText(e: unknown): string {
  const code = String((e as { code?: string }).code ?? '');
  const msg = (e as Error).message ?? '';
  // Postgres: RLS / guard triggers (42501), constraint and type checks (23…, 22…)
  // our own refusals (guard triggers, family functions) carry a Turkish message; Postgres' own ones don't
  if (code === '42501') return /row-level security|permission denied/i.test(msg) || !msg ? 'Bu işlem için yetkiniz yok.' : msg;
  if (/^2[23]/.test(code)) return 'Bu işlem için yetkiniz yok.';
  return msg || 'Beklenmeyen bir hata oluştu.';
}
