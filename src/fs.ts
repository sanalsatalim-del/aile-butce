// Firestore-shaped write API (doc / WriteBatch / runTransaction / serverTimestamp …) over a `Db`: the phone's own
// database (src/phone/local-db.ts). Every batch or transaction is ONE call of `apply`, all or nothing.
// Pure, so tests can run the same code on any Db.

/* eslint-disable @typescript-eslint/no-explicit-any */
export type DocumentData = Record<string, any>;
export type Row = Record<string, unknown>;
export interface Op { t: string; k: 'create' | 'set' | 'merge' | 'update' | 'delete'; id: string; v?: Row; u?: Record<string, unknown[]> }
export interface Expect { t: string; id: string; v: string | null }
export interface Db {
  /** One atomic write (apply_ops). */
  apply(ops: Op[], expect?: Expect[]): Promise<void>;
  /** Rows visible to the caller, by id. */
  getMany(t: string, ids: string[]): Promise<Row[]>;
  list(t: string, eq: Record<string, string>): Promise<Row[]>;
}

/** Collection names the screens use → tables. */
const TABLE: Record<string, string> = { users: 'profiles', purchaseLines: 'purchase_lines' };
export const table = (col: string) => TABLE[col] ?? col;

export class FieldValue { constructor(readonly kind: 'ts' | 'delete' | 'union', readonly values: unknown[] = []) {} }
export const serverTimestamp = () => new FieldValue('ts');
export const deleteField = () => new FieldValue('delete');
export const arrayUnion = (...values: unknown[]) => new FieldValue('union', values);

/** Postgres timestamptz with Firestore Timestamp's surface (seconds, nanoseconds, toMillis, isEqual). */
export class Timestamp {
  readonly seconds: number;
  readonly nanoseconds: number;
  constructor(readonly iso: string) {
    // PostgREST ("…T10:00:00.123456+00:00") and Realtime ("… 10:00:00.123456+00") spell it differently.
    const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d(?::?\d\d)?)?$/.exec(iso);
    let tz = m?.[4] ?? 'Z';
    if (/^[+-]\d\d$/.test(tz)) tz += ':00';
    else if (/^[+-]\d{4}$/.test(tz)) tz = `${tz.slice(0, 3)}:${tz.slice(3)}`;
    const ms = m ? Date.parse(`${m[1]}T${m[2]}${tz}`) : Date.parse(iso);
    this.seconds = Math.floor(ms / 1000);
    this.nanoseconds = m ? Number((m[3] ?? '').padEnd(9, '0').slice(0, 9)) : (ms % 1000) * 1e6;
  }
  toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
  isEqual(o: Timestamp) { return this.seconds === o.seconds && this.nanoseconds === o.nanoseconds; }
  toJSON() { return this.iso; }
  static fromMillis(ms: number) { return new Timestamp(new Date(ms).toISOString()); }
}

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** App object → row values. Server-owned timestamps are dropped; the database sets them. */
export function toRow(data: DocumentData): { v: Row; u?: Record<string, unknown[]> } {
  const v: Row = {};
  let u: Record<string, unknown[]> | undefined;
  for (const [k, val] of Object.entries(data)) {
    if (val === undefined || k === 'id' || k === 'mine' || k === 'createdAt' || k === 'updatedAt') continue;
    if (val instanceof FieldValue) {
      if (val.kind === 'ts') v[snake(k)] = 'now'; // evaluated by Postgres: server time
      else if (val.kind === 'delete') v[snake(k)] = null;
      else (u ??= {})[snake(k)] = val.values;
    } else v[snake(k)] = val instanceof Timestamp ? val.iso : val;
  }
  return { v, u };
}

/** Row → app object. Empty columns are absent (as Firestore fields were), except familyId, which is string | null. */
export function fromRow<T = DocumentData>(row: Row): T {
  const o: DocumentData = {};
  for (const [k, val] of Object.entries(row)) {
    if (val === null && k !== 'family_id') continue;
    o[camel(k)] = typeof val === 'string' && k.endsWith('_at') ? new Timestamp(val) : val;
  }
  return o as T;
}

export interface DocRef { db: Db; t: string; id: string; path: string }
export function doc(db: Db, col: string, id: string): DocRef {
  return { db, t: table(col), id, path: `${col}/${id}` };
}

export interface DocumentSnapshot {
  id: string;
  ref: DocRef;
  exists(): boolean;
  data(): DocumentData | undefined;
}
const snapshot = (ref: DocRef, row: Row | null): DocumentSnapshot => {
  const data = row ? fromRow(row) : undefined;
  return { id: ref.id, ref, exists: () => row !== null, data: () => data };
};

function op(ref: DocRef, k: Op['k'], data?: DocumentData): Op {
  if (!data) return { t: ref.t, k, id: ref.id };
  const { v, u } = toRow(data);
  return u ? { t: ref.t, k, id: ref.id, v, u } : { t: ref.t, k, id: ref.id, v };
}

export interface WriteBatch {
  set(ref: DocRef, data: DocumentData, opts?: { merge?: boolean }): WriteBatch;
  update(ref: DocRef, data: DocumentData): WriteBatch;
  delete(ref: DocRef): WriteBatch;
}
class Batch implements WriteBatch {
  ops: Op[] = [];
  set(ref: DocRef, data: DocumentData, opts?: { merge?: boolean }) { this.ops.push(op(ref, opts?.merge ? 'merge' : 'set', data)); return this; }
  update(ref: DocRef, data: DocumentData) { this.ops.push(op(ref, 'update', data)); return this; }
  delete(ref: DocRef) { this.ops.push(op(ref, 'delete')); return this; }
  /** Generated records: write only if absent (Firestore create()). */
  create(ref: DocRef, data: DocumentData) { this.ops.push(op(ref, 'create', data)); return this; }
}

export function writeBatch(db: Db) {
  const b = new Batch();
  return Object.assign(b, { commit: () => db.apply(b.ops) });
}

export const setDoc = (ref: DocRef, data: DocumentData, opts?: { merge?: boolean }) => writeBatch(ref.db).set(ref, data, opts).commit();
export const updateDoc = (ref: DocRef, data: DocumentData) => writeBatch(ref.db).update(ref, data).commit();
export const deleteDoc = (ref: DocRef) => writeBatch(ref.db).delete(ref).commit();

/** Current server state (bypasses any local copy). */
export async function getDocFromServer(ref: DocRef): Promise<DocumentSnapshot> {
  const [row] = await ref.db.getMany(ref.t, [ref.id]);
  return snapshot(ref, row ?? null);
}

export interface Transaction extends WriteBatch {
  get(ref: DocRef): Promise<DocumentSnapshot>;
  create(ref: DocRef, data: DocumentData): Transaction;
}

/**
 * Optimistic transaction, like Firestore's: reads record each row's updated_at; the writes are applied in one
 * apply_ops call that first checks those are unchanged (absent rows must still be absent). If another writer got
 * in between, nothing is written and `fn` runs again on fresh reads (up to 5 times). Needs a connection.
 * Reads issued together (Promise.all) go out as one request per table.
 */
export async function runTransaction<T>(db: Db, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const reads = new Map<string, Expect>();
    const pending: { ref: DocRef; resolve: (s: DocumentSnapshot) => void; reject: (e: unknown) => void }[] = [];
    const flush = async () => {
      const batch = pending.splice(0);
      const byTable = new Map<string, string[]>();
      batch.forEach(({ ref }) => byTable.set(ref.t, [...(byTable.get(ref.t) ?? []), ref.id]));
      try {
        const rows = new Map<string, Row>();
        for (const [t, ids] of byTable) {
          const unique = [...new Set(ids)];
          for (let i = 0; i < unique.length; i += 100) {
            (await db.getMany(t, unique.slice(i, i + 100))).forEach((r) => rows.set(`${t}/${r.id}`, r));
          }
        }
        batch.forEach(({ ref, resolve }) => {
          const row = rows.get(`${ref.t}/${ref.id}`) ?? null;
          reads.set(`${ref.t}/${ref.id}`, { t: ref.t, id: ref.id, v: (row?.updated_at as string | undefined) ?? null });
          resolve(snapshot(ref, row));
        });
      } catch (e) { batch.forEach((p) => p.reject(e)); }
    };
    const b = new Batch();
    const tx: Transaction = {
      get: (ref) => new Promise<DocumentSnapshot>((resolve, reject) => {
        if (pending.push({ ref, resolve, reject }) === 1) queueMicrotask(() => void flush());
      }),
      set: (ref, data, opts) => { b.set(ref, data, opts); return tx; },
      update: (ref, data) => { b.update(ref, data); return tx; },
      delete: (ref) => { b.delete(ref); return tx; },
      create: (ref, data) => { b.create(ref, data); return tx; },
    };
    const out = await fn(tx);
    if (!b.ops.length) return out;
    try {
      await db.apply(b.ops, [...reads.values()]);
      return out;
    } catch (e) {
      if (errorCode(e) === '40001' && attempt < 4) continue;
      throw e;
    }
  }
}

export const errorCode = (e: unknown) => String((e as { code?: string })?.code ?? '');
