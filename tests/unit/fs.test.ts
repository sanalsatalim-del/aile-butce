import { describe, expect, it } from 'vitest';
import { arrayUnion, deleteField, fromRow, serverTimestamp, Timestamp, toRow } from '../../src/fs';

describe('Firestore-shaped facade over rows', () => {
  it('maps app objects to rows: snake_case, server time, deletes, unions; server timestamps dropped', () => {
    expect(toRow({ id: 'x', mine: true, ownerUid: 'u', toAccountId: undefined, balanceSnapshot: { minor: 1, asOf: '2026-12-01' },
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(), approvedAt: serverTimestamp(), note: deleteField(), statementMatches: arrayUnion('d#1') }))
      .toEqual({ v: { owner_uid: 'u', balance_snapshot: { minor: 1, asOf: '2026-12-01' }, approved_at: 'now', note: null }, u: { statement_matches: ['d#1'] } });
  });

  it('maps rows back: camelCase, timestamps, empty columns absent except familyId', () => {
    const o = fromRow<Record<string, unknown>>({ id: 'x', owner_uid: 'u', family_id: null, cost_minor: null, updated_at: '2026-12-06T10:00:00.123456+00:00' });
    expect(o).toMatchObject({ id: 'x', ownerUid: 'u', familyId: null });
    expect('costMinor' in o).toBe(false);
    expect((o.updatedAt as Timestamp).toMillis()).toBe(Date.parse('2026-12-06T10:00:00.123Z'));
  });

  it('one instant is equal however PostgREST or Realtime spells it, to the microsecond', () => {
    const a = new Timestamp('2026-12-06T13:00:00.123456+03:00');
    expect(a.isEqual(new Timestamp('2026-12-06 10:00:00.123456+00'))).toBe(true);
    expect(a.isEqual(new Timestamp('2026-12-06T10:00:00.123457+00:00'))).toBe(false);
    expect(a.nanoseconds).toBe(123_456_000);
  });
});
