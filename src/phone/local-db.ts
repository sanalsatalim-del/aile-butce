// The whole database of the phone app: rows in memory, saved as one file after every write. It stands in for
// the writes, integrity checks and backup rules of the database the app once had on a server, for one user.
// Pure (no browser API), so the tests can run it (tests/unit/local-db.test.ts).
import type { Db, Expect, Op, Row } from '../fs';

export const TABLE_NAMES = ['profiles', 'accounts', 'recurrences', 'documents', 'transactions', 'purchase_lines'] as const;
type Tables = Map<string, Map<string, Row>>;
export interface Saved { format: 'aile-butce-telefon'; version: 1; uid: string; tables: Record<string, Row[]> }
export interface Disk { load(): Saved | null; save(s: Saved): void }

/**
 * The saved records out of the phone's two files: the newest, or the one before it when the newest is empty, cut off or
 * lacks a table. Null only when neither holds anything (first start). Throws when nothing whole is left, so that the app
 * stops instead of starting empty and writing over what might still be saved.
 */
export function openSaved(file: (previous: boolean) => string | null): { saved: Saved | null; recovered: boolean } {
  const parse = (s: string): Saved => {
    const x = JSON.parse(s) as Saved;
    if (x?.format !== 'aile-butce-telefon' || x.version !== 1 || !x.uid || TABLE_NAMES.some((t) => !Array.isArray(x.tables?.[t]))) throw new Error('damaged file');
    return x;
  };
  let why: unknown = null, newest = '';
  try { newest = file(false) ?? ''; if (newest) return { saved: parse(newest), recovered: false }; } catch (e) { why = e; }
  const before = file(true) ?? '';
  if (before) return { saved: parse(before), recovered: true };
  if (why) throw why;
  return { saved: null, recovered: false };
}

type Summary = Record<string, Record<string, number>>;

const fail = (code: string, message: string): never => { throw Object.assign(new Error(message), { code }); };
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const int = (v: unknown, lo: number, hi: number) => Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi;
const MAX = 1e14; // kuruş, as public.kurus
const DATE = /^\d{4}-\d\d-\d\d$/;

// Columns of the backup file (private.backup_spec): the same file moves between the web app and the phone app.
const SPEC: Record<string, string[]> = {
  accounts: ['id', 'name', 'type', 'archived', 'limit_minor', 'kmh', 'loan', 'installment', 'balance_snapshot'],
  recurrences: ['id', 'kind', 'account_id', 'to_account_id', 'category', 'note', 'amount_minor', 'amount_changes', 'frequency', 'start_date', 'end_date', 'active', 'generated_through'],
  documents: ['id', 'kind', 'sha256', 'file_name', 'reviewed', 'approved_txn_ids', 'approved_at'],
  transactions: ['id', 'kind', 'status', 'date', 'account_id', 'to_account_id', 'amount_minor', 'cost_minor', 'category', 'note', 'merchant', 'estimate', 'recurrence_id', 'occurrence_date', 'manual', 'schedule_ref', 'doc_id', 'statement_matches', 'details'],
  purchase_lines: ['id', 'txn_id', 'doc_id', 'line_index', 'merchant', 'purchase_date', 'raw_name', 'normalized_name', 'quantity', 'unit_raw', 'unit', 'base_unit', 'base_quantity', 'unit_price_minor', 'discount_minor', 'line_total_minor', 'product_key'],
};
const PROFILE = ['display_name', 'debt_baseline_minor', 'debt_baseline_date', 'opening_date'];
const LABEL: Record<string, string> = { accounts: 'Hesaplar', recurrences: 'Tekrarlayan kayıtlar', documents: 'Belgeler', transactions: 'Hareketler', purchase_lines: 'Ürün satırları' };

export class LocalDb implements Db {
  uid: string;
  private tables: Tables;
  private last = 0;
  onChange: () => void = () => undefined;

  constructor(private disk: Disk, newUid: () => string) {
    const s = disk.load();
    this.uid = s?.uid ?? newUid();
    this.tables = new Map(TABLE_NAMES.map((t) => [t, new Map((s?.tables[t] ?? []).map((r) => [String(r.id), r]))]));
    for (const m of this.tables.values()) for (const r of m.values()) this.last = Math.max(this.last, Date.parse(String(r.updated_at)) || 0);
    if (!this.tables.get('profiles')!.has(this.uid)) this.write((d) => this.put(d, 'profiles', { id: this.uid, display_name: '', family_id: null }, true));
  }

  rows(t: string): Row[] { return [...(this.tables.get(t)?.values() ?? [])]; }
  async getMany(t: string, ids: string[]): Promise<Row[]> { const m = this.table(this.tables, t); return ids.map((id) => m.get(id)).filter((r): r is Row => r !== undefined); }
  async list(t: string, eq: Record<string, string>) { return [...this.table(this.tables, t).values()].filter((r) => Object.entries(eq).every(([k, v]) => String(r[k]) === v)); }

  async apply(ops: Op[], expect: Expect[] = []) {
    this.write((d) => {
      for (const e of expect) if (((this.table(d, e.t).get(e.id)?.updated_at as string | undefined) ?? null) !== e.v) fail('40001', 'stale');
      for (const o of ops) this.op(d, o);
    });
  }

  /** All or nothing: `f` changes a copy, which replaces the data only once it is on disk. */
  private write<T>(f: (draft: Tables) => T): T {
    const draft: Tables = new Map([...this.tables].map(([t, m]) => [t, new Map(m)])); // rows themselves are never mutated
    const out = f(draft);
    this.disk.save({ format: 'aile-butce-telefon', version: 1, uid: this.uid, tables: Object.fromEntries([...draft].map(([t, m]) => [t, [...m.values()]])) });
    this.tables = draft;
    this.onChange();
    return out;
  }

  /** Strictly increasing, so that "unchanged since I read it" can rely on updated_at even within a millisecond. */
  private now() { this.last = Math.max(Date.now(), this.last + 1); return new Date(this.last).toISOString(); }
  private table(d: Tables, t: string) { return d.get(t) ?? fail('22023', `invalid table ${t}`); }

  private op(d: Tables, o: Op) {
    const m = this.table(d, o.t);
    if (!o.id) fail('22023', 'missing id');
    const cur = m.get(o.id);
    if (o.k === 'delete') { m.delete(o.id); if (cur && o.t === 'transactions') this.stampDebt(d, cur, null); return; }
    const v: Row = {};
    for (const [k, x] of Object.entries(o.v ?? {})) if (k !== 'created_at' && k !== 'updated_at') v[k] = x === 'now' && k.endsWith('_at') ? this.now() : x;
    if (o.k === 'create' && cur) return;
    if (o.k === 'update') {
      if (!cur) return fail('42501', 'Kayıt bulunamadı veya yetkiniz yok.');
      for (const [c, add] of Object.entries(o.u ?? {})) {
        const list = Array.isArray(cur[c]) ? [...(cur[c] as unknown[])] : [];
        for (const x of add) if (!list.some((y) => same(x, y))) list.push(x);
        v[c] = list;
      }
    }
    const base = o.k === 'update' || o.k === 'merge' ? cur : cur && { created_at: cur.created_at };
    this.put(d, o.t, { ...base, ...v, id: o.id });
  }

  /** The row checks and triggers of the schema that a single user's own app can still trip over. */
  private put(d: Tables, t: string, n: Row, trusted = false) {
    const id = String(n.id), m = this.table(d, t), old = m.get(id);
    const own = (a: unknown) => d.get('accounts')!.has(String(a));
    const moved = (c: string) => !old || !same(old[c], n[c]);
    if (t !== 'profiles') { n.owner_uid = this.uid; n.family_id = null; n.share = 'private'; }
    const invalid = () => fail('23514', 'Kayıt geçersiz.');
    if (t === 'accounts') {
      if (!n.name || !['cash', 'bank', 'credit_card', 'loan', 'installment'].includes(String(n.type))) invalid();
      for (const p of ['loan', 'installment']) if (n[p] && moved(p) && !own((n[p] as Row).payFromAccountId)) fail('42501', 'Ödeme hesabı size ait değil.');
    }
    if (t === 'transactions' || t === 'recurrences') {
      const two = n.kind === 'transfer' || n.kind === 'debt_payment';
      if (!int(n.amount_minor, -MAX, MAX) || (!['opening', 'adjustment'].includes(String(n.kind)) && (n.amount_minor as number) <= 0)) invalid();
      if (two ? !n.to_account_id || n.to_account_id === n.account_id : n.to_account_id) invalid();
      if (!DATE.test(String(t === 'transactions' ? n.date : n.start_date))) invalid();
      if (moved('account_id') && !own(n.account_id)) fail('42501', 'Hesap size ait değil.');
      if (n.to_account_id && moved('to_account_id') && !own(n.to_account_id)) fail('42501', 'Hedef hesap size ait değil.');
      if (t === 'recurrences') n.amount_changes ??= [];
    }
    if (t === 'transactions') {
      if (n.kind === 'debt_payment' ? !int(n.cost_minor, 0, n.amount_minor as number) : (n.cost_minor ?? null) !== null) invalid();
      if (!old && id.includes('_') && !this.sourceOk(d, id)) fail('42501', 'Bu kayıt numarası kullanılamaz.');
      if (old?.doc_id && !same(old.doc_id, n.doc_id)) fail('42501', 'Fiş bağlantısı değiştirilemez.');
    }
    if (t === 'documents') {
      if (!/^[0-9a-f]{64}$/.test(String(n.sha256))) invalid();
      if (!trusted) {
        // approved exactly once: a second approval of the same receipt fails with its whole batch
        if (old?.status === 'approved' && ['status', 'reviewed', 'approved_txn_ids', 'approved_at'].some(moved)) fail('42501', 'Bu belge zaten onaylandı.');
        // the same receipt twice, as in 20261207000100_receipt_direct.sql
        if (n.status === 'approved' && old?.status !== 'approved' && [...m.values()].some((x) => x.id !== id && x.status === 'approved' && x.kind === n.kind && x.sha256 === n.sha256)) fail('23505', 'Bu fiş daha önce kaydedildi.');
      }
    }
    if (t === 'purchase_lines' && moved('doc_id') && !d.get('documents')!.has(String(n.doc_id))) fail('42501', 'Belge size ait değil.');
    n.created_at = old?.created_at ?? this.now();
    n.updated_at = this.now();
    m.set(id, n);
    if (t === 'transactions') this.stampDebt(d, old ?? null, n);
  }

  private sourceOk(d: Tables, id: string) {
    const p = id.split('_');
    if ((p[0] === 'sch' || p[0] === 'kmh') && p.length >= 3) return d.get('accounts')!.has(p[1]);
    if (p[0] === 'rec' && p.length >= 3) return d.get('recurrences')!.has(p[1]);
    return (p[0] === 'rcp' || p[0] === 'stl') && d.get('documents')!.has(p[1]);
  }

  /** A posted change on a loan or installment moves that account's updated_at (trigger stamp_debt). */
  private stampDebt(d: Tables, old: Row | null, n: Row | null) {
    if (old && n && ['kind', 'status', 'date', 'account_id', 'to_account_id', 'amount_minor', 'cost_minor'].every((c) => same(old[c], n[c]))) return;
    const m = d.get('accounts')!;
    for (const r of [old, n]) if (r?.status === 'posted') for (const id of [r.account_id, r.to_account_id]) {
      const a = m.get(String(id));
      if (a && (a.type === 'loan' || a.type === 'installment')) m.set(String(id), { ...a, updated_at: this.now() });
    }
  }

  // ---------- backup file ----------
  exportBackup() {
    const pick = (r: Row, cols: string[]) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]));
    const profile = this.tables.get('profiles')!.get(this.uid)!;
    return {
      format: 'aile-butce-yedek', version: 1, exportedAt: new Date().toISOString(), owner: this.uid, profile: pick(profile, PROFILE),
      data: Object.fromEntries(Object.keys(SPEC).map((t) => [t, this.rows(t).filter((r) => t !== 'documents' || r.status === 'approved')
        .map((r) => pick(r, SPEC[t])).sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1))])),
    };
  }

  /**
   * restore_backup: `confirm` null counts what would be added and writes nothing; with the counts the preview gave,
   * adds exactly that. Rows already here stay as they are. Any account's file is accepted: this phone has one user,
   * and the file is how the records of the web app get here.
   */
  restoreBackup(b: { format?: unknown; version?: unknown; profile?: Row | null; data?: Record<string, Row[]> }, confirm: Summary | null): Summary {
    if (b?.format !== 'aile-butce-yedek' || !b.data) fail('22023', 'Bu dosya bir Aile Bütçe yedeği değil.');
    if (b.version !== 1) fail('22023', `Bu yedek sürümü (${String(b.version)}) desteklenmiyor.`);
    const data = b.data!;
    if (Object.keys(data).some((t) => !SPEC[t])) fail('22023', 'Yedek dosyasının yapısı geçersiz.');
    const run = (d: Tables): Summary => {
      const sum: Summary = {};
      for (const t of Object.keys(SPEC)) {
        const recs = data[t] ?? [], m = d.get(t)!;
        const bad = () => fail('22023', `Yedekte geçersiz kayıt var (${LABEL[t]}).`);
        if (!Array.isArray(recs) || recs.some((r) => !r || typeof r.id !== 'string' || !r.id || Object.keys(r).some((c) => !SPEC[t].includes(c))) || new Set(recs.map((r) => r.id)).size !== recs.length) bad();
        const has = (table: string, id: unknown) => d.get(table)!.has(String(id));
        const ok = (r: Row) => (t === 'accounts' ? [r.loan, r.installment].every((p) => !p || has('accounts', (p as Row).payFromAccountId))
          : t === 'purchase_lines' ? has('documents', r.doc_id)
          : t === 'documents' ? true
          : has('accounts', r.account_id) && (!r.to_account_id || has('accounts', r.to_account_id)) && (t === 'recurrences' || !String(r.id).includes('_') || this.sourceOk(d, String(r.id))));
        let existing = 0, added = 0;
        // plain accounts first: a loan's payer must be there before the loan
        const list = t === 'accounts' ? [...recs].sort((x, y) => Number(Boolean(x.loan || x.installment)) - Number(Boolean(y.loan || y.installment))) : recs;
        for (const r of list) {
          if (m.has(String(r.id))) { existing++; continue; }
          if (!ok(r)) continue;
          try { this.put(d, t, t === 'documents' ? { ...r, status: 'approved', storage_path: `${this.uid}/${r.id}` } : { ...r }, true); added++; }
          catch { fail('23514', `Geri yükleme yapılmadı: yedekte geçersiz bir kayıt var (${LABEL[t]}). Hiçbir şey değiştirilmedi.`); }
        }
        sum[t] = { total: recs.length, existing, new: added, skipped: recs.length - existing - added };
      }
      const p = { ...d.get('profiles')!.get(this.uid)! };
      let filled = 0;
      for (const c of PROFILE) if ((p[c] ?? '') === '' && (b.profile?.[c] ?? '') !== '') { p[c] = b.profile![c]; filled++; }
      // records are here now: the opening balance sheet must not be asked for again
      if (!p.onboarded_at && sum.accounts.new) p.onboarded_at = this.now();
      this.put(d, 'profiles', p);
      sum.profile = { filled };
      return sum;
    };
    if (!confirm) return run(new Map([...this.tables].map(([t, m]) => [t, new Map(m)])));
    return this.write((d) => {
      const s = run(d);
      const flat = (x: Summary) => JSON.stringify(Object.entries(x).sort().map(([k, v]) => [k, Object.entries(v).sort()]));
      if (flat(s) !== flat(confirm)) fail('40001', 'Önizlemeden sonra kayıtlarınız değişti. Hiçbir şey geri yüklenmedi; dosyayı yeniden seçip önizleyin.');
      return s;
    });
  }

  /** Deletes every record on this phone. */
  wipe() {
    this.write((d) => { d.forEach((m) => m.clear()); this.put(d, 'profiles', { id: this.uid, display_name: '', family_id: null }, true); });
  }
}
