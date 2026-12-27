// The phone app's own database (src/phone/local-db.ts): writes, triggers it stands in for, backup and restore.
import { beforeEach, describe, expect, it } from 'vitest';
import { LocalDb, openSaved, type Saved } from '../../src/phone/local-db';
import { doc, runTransaction, setDoc, updateDoc, writeBatch, serverTimestamp } from '../../src/fs';
import { changeRecurrence, serverPlanDelta } from '../../src/ops';
import { withAmountChange } from '../../src/lib/recurrence';
import type { Account } from '../../src/lib/types';

const DOC = 'docABCDEFGH1';
const SHA = 'a'.repeat(64);
const code = async (p: Promise<unknown> | (() => unknown)) => { try { await (typeof p === 'function' ? p() : p); return 'ok'; } catch (e) { return String((e as { code?: string }).code); } };
let file: string | null, full: boolean, db: LocalDb;
const disk = { load: () => (file ? (JSON.parse(file) as Saved) : null), save: (s: Saved) => { if (full) throw new Error('full'); file = JSON.stringify(s); } };
const open = () => new LocalDb(disk, () => 'u1');
const txn = (o = {}) => ({ kind: 'expense', status: 'posted', date: '2026-12-01', accountId: 'bank', amountMinor: 100, ...o });
const get = async (t: string, id: string) => (await db.getMany(t, [id]))[0];

beforeEach(async () => {
  file = null; full = false; db = open();
  await setDoc(doc(db, 'accounts', 'bank'), { name: 'Banka', type: 'bank' });
  await setDoc(doc(db, 'accounts', 'loan'), { name: 'Kredi', type: 'loan', loan: { payFromAccountId: 'bank' } });
});

const receipt = (id = DOC) => writeBatch(db)
  .set(doc(db, 'documents', id), { kind: 'receipt', status: 'uploaded', storagePath: `u1/${id}`, sha256: SHA })
  .set(doc(db, 'transactions', `rcp_${id}`), txn({ docId: id }))
  .set(doc(db, 'purchaseLines', `${id}_0`), { docId: id, lineIndex: 0, rawName: 'Süt', purchaseDate: '2026-12-01', txnId: `rcp_${id}` })
  .update(doc(db, 'documents', id), { status: 'approved', reviewed: { type: 'receipt' }, approvedTxnIds: [`rcp_${id}`], approvedAt: serverTimestamp() }) as ReturnType<typeof writeBatch>;

describe('phone database', () => {
  it('is on disk after every write and comes back the same after a restart', async () => {
    await setDoc(doc(db, 'transactions', 't1'), txn({ note: 'ğüş' }));
    const before = await get('transactions', 't1');
    db = open();
    expect(await get('transactions', 't1')).toEqual(before);
    expect(db.uid).toBe('u1');
  });

  it('a batch is all or nothing, also when the phone cannot write', async () => {
    const bad = writeBatch(db).set(doc(db, 'transactions', 'a'), txn()).set(doc(db, 'transactions', 'b'), txn({ accountId: 'nope' })) as ReturnType<typeof writeBatch>;
    expect(await code(bad.commit())).toBe('42501');
    expect(db.rows('transactions')).toEqual([]);
    full = true;
    await expect(setDoc(doc(db, 'transactions', 'a'), txn())).rejects.toThrow('full');
    expect(db.rows('transactions')).toEqual([]);
  });

  it('refuses what the database refused: amounts, transfers, unknown ids, missing rows', async () => {
    const t = (id: string, o: object) => code(setDoc(doc(db, 'transactions', id), txn(o)));
    expect(await t('a', { amountMinor: 0 })).toBe('23514');
    expect(await t('a', { amountMinor: 1.5 })).toBe('23514');
    expect(await t('a', { kind: 'transfer' })).toBe('23514');
    expect(await t('a', { kind: 'transfer', toAccountId: 'bank' })).toBe('23514');
    expect(await t('rec_yok_2026-01-01', {})).toBe('42501');
    expect(await code(updateDoc(doc(db, 'transactions', 'yok'), { note: 'x' }))).toBe('42501');
    expect(await t('a', { kind: 'opening', amountMinor: -5 })).toBe('ok');
  });

  it('set replaces the row, merge keeps it, created_at stays', async () => {
    await setDoc(doc(db, 'transactions', 'a'), txn({ note: 'x' }));
    const { created_at } = await get('transactions', 'a');
    await setDoc(doc(db, 'transactions', 'a'), { merchant: 'M' }, { merge: true });
    expect(await get('transactions', 'a')).toMatchObject({ note: 'x', merchant: 'M', created_at });
    await setDoc(doc(db, 'transactions', 'a'), txn());
    expect((await get('transactions', 'a')).note).toBeUndefined();
    expect((await get('transactions', 'a')).created_at).toBe(created_at);
  });

  it('a transaction that lost the race runs again on fresh data', async () => {
    await setDoc(doc(db, 'transactions', 'a'), txn());
    let n = 0;
    await runTransaction(db, async (tx) => {
      const s = await tx.get(doc(db, 'transactions', 'a'));
      if (!n++) await updateDoc(doc(db, 'transactions', 'a'), { amountMinor: 500 });
      tx.update(doc(db, 'transactions', 'a'), { amountMinor: s.data()!.amountMinor + 1 });
    });
    expect(n).toBe(2);
    expect((await get('transactions', 'a')).amount_minor).toBe(501);
  });

  it('a posted payment moves the revision of the loan it pays', async () => {
    const rev = async () => (await get('accounts', 'loan')).updated_at;
    const r0 = await rev();
    await setDoc(doc(db, 'transactions', 'p'), txn({ kind: 'debt_payment', toAccountId: 'loan', costMinor: 10, status: 'scheduled' }));
    expect(await rev()).toBe(r0);
    await updateDoc(doc(db, 'transactions', 'p'), { status: 'posted' });
    const r1 = await rev();
    expect(r1).not.toBe(r0);
    await updateDoc(doc(db, 'transactions', 'p'), { note: 'only a note' });
    expect(await rev()).toBe(r1);
    const plan = { id: 'loan', ownerUid: 'u1', share: 'private', name: 'Kredi', type: 'loan' } as unknown as Account;
    expect((await serverPlanDelta(db, plan, plan, '2026-12-27')).rev!.iso).toBe(r1);
  });

  it('repricing a recurrence reaches its occurrences', async () => {
    const days = ['2026-12-03', '2026-12-10', '2026-12-17', '2026-12-24'];
    await setDoc(doc(db, 'recurrences', 'r'), { kind: 'expense', accountId: 'bank', amountMinor: 100, amountChanges: [], frequency: 'weekly', startDate: days[0], active: true, generatedThrough: days[3] });
    for (const d of days) await setDoc(doc(db, 'transactions', `rec_r_${d}`), txn({ status: 'scheduled', date: d, occurrenceDate: d, recurrenceId: 'r', manual: false }));
    await changeRecurrence(db, 'r', (f) => ({ amountChanges: withAmountChange(f, { fromDate: days[2], amountMinor: 900 }) }));
    expect(db.rows('transactions').map((x) => x.amount_minor)).toEqual([100, 100, 900, 900]);
  });

  it('a receipt is approved once, and the same receipt is not saved twice', async () => {
    await receipt().commit();
    expect(db.rows('purchase_lines')).toHaveLength(1);
    expect(await code(updateDoc(doc(db, 'documents', DOC), { approvedTxnIds: ['x'] }))).toBe('42501');
    expect(await code(receipt('docABCDEFGH2').commit())).toBe('23505');
    expect(db.rows('transactions')).toHaveLength(1);
  });

  it('backup → another phone: preview writes nothing, restore gives the same export, a second one adds nothing', async () => {
    await receipt().commit();
    await setDoc(doc(db, 'users', 'u1'), { displayName: 'Deniz', openingDate: '2026-12-01', debtBaselineMinor: 0 }, { merge: true });
    const b = JSON.parse(JSON.stringify(db.exportBackup()));
    file = null; db = new LocalDb(disk, () => 'u2');
    const saved = file;
    const p = db.restoreBackup(b, null);
    expect(file).toBe(saved);
    expect(p.accounts).toEqual({ total: 2, existing: 0, new: 2, skipped: 0 });
    expect(await code(() => db.restoreBackup(b, { ...p, profile: { filled: 0 } }))).toBe('40001');
    db.restoreBackup(b, p);
    const again = JSON.parse(JSON.stringify(db.exportBackup()));
    expect(again.data).toEqual(b.data);
    expect(again.profile).toEqual(b.profile);
    expect((await get('profiles', 'u2')).onboarded_at).toBeTruthy();
    expect((await get('transactions', `rcp_${DOC}`)).owner_uid).toBe('u2');
    expect(Object.values(db.restoreBackup(b, null)).every((x) => !x.new && !x.filled)).toBe(true);
  });

  it('a wrong or damaged backup file writes nothing', async () => {
    await setDoc(doc(db, 'transactions', 'a'), txn());
    const b = JSON.parse(JSON.stringify(db.exportBackup()));
    file = null; db = new LocalDb(disk, () => 'u2');
    const saved = file;
    expect(await code(() => db.restoreBackup({ ...b, format: 'x' }, null))).toBe('22023');
    expect(await code(() => db.restoreBackup({ ...b, version: 2 }, null))).toBe('22023');
    expect(await code(() => db.restoreBackup({ ...b, data: { ...b.data, transactions: [{ ...b.data.transactions[0], owner_uid: 'x' }] } }, null))).toBe('22023');
    expect(await code(() => db.restoreBackup({ ...b, data: { ...b.data, transactions: [{ ...b.data.transactions[0], amount_minor: 'abc' }] } }, null))).toBe('23514');
    expect(db.restoreBackup({ ...b, data: { transactions: b.data.transactions } }, null).transactions).toMatchObject({ new: 0, skipped: 1 });
    expect(file).toBe(saved);
  });

  it('stays quick with years of records', async () => {
    const batch = writeBatch(db);
    for (let i = 0; i < 20_000; i++) batch.set(doc(db, 'transactions', `t${i}`), txn({ note: 'market alışverişi' }));
    await batch.commit();
    const t0 = performance.now();
    await updateDoc(doc(db, 'transactions', 't5'), { note: 'y' });
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('opening the saved records', () => {
  const pair = (newest: string | null, before: string | null) => openSaved((previous) => (previous ? before : newest));
  const good = () => file!;
  it('uses the newest file, and starts empty only when there is nothing at all', () => {
    expect(pair(good(), 'x')).toMatchObject({ recovered: false, saved: { uid: 'u1' } });
    for (const none of ['', null]) expect(pair(none, none)).toEqual({ saved: null, recovered: false });
  });
  it('opens the one before when the newest is empty, cut off, of another kind or lacks a table', () => {
    const lacking = JSON.parse(good()); delete lacking.tables.transactions;
    for (const bad of ['', good().slice(0, -20), '{}', 'null', JSON.stringify(lacking)]) expect(pair(bad, good())).toMatchObject({ recovered: true, saved: { uid: 'u1' } });
    expect(openSaved((p) => { if (!p) throw new Error('unreadable'); return good(); }).recovered).toBe(true);
  });
  it('stops when the newest is damaged and nothing whole is left', () => {
    expect(() => pair('{', '')).toThrow();
    expect(() => pair('{', '{')).toThrow();
    expect(() => pair('', '{')).toThrow();
  });
});
