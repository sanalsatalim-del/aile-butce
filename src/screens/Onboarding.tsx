import { useState } from 'react';
import { doc, serverTimestamp, setDoc, type WriteBatch } from '../fs';
import { db } from '../store';
import { BackupSection } from './Backup';
import { commitChunks, errorText, newId, ownerFields, stripId, useData } from '../data';
import { AmountInput, Field, Money, Notice } from '../ui';
import { formatDateTR, isValidDate, todayTR } from '../lib/dates';
import { installmentSchedule, validateInstallment } from '../lib/loan';
import { debtScheduleTxns } from '../lib/debts';
import type { Account, AccountType, Txn } from '../lib/types';
import { accountLabel, LangSwitch, t, tMsg } from '../i18n';

interface Row {
  key: string;
  /** Fixed per row so a retried save overwrites the same documents instead of duplicating them. */
  accountId: string;
  openingId: string;
  type: AccountType;
  name: string;
  /** cash/bank: signed balance; debts: positive amount owed */
  amount: number | null;
  limit: number | null;
  inst?: { firstPaymentDate: string; totalMinor: number | null; termCount: string; installmentMinor: number | null; paidCount: string; payFrom: string };
}

// Prefilled, editable suggestions in the current language; once saved the name is user data and never re-translated.
const defaultName = (type: AccountType) => ({ cash: t('Nakit', 'Tunai'), bank: t('Banka hesabı', 'Rekening bank'), credit_card: t('Kredi kartı', 'Kartu kredit'), loan: t('İhtiyaç kredisi', 'Pinjaman tanpa agunan'), installment: t('Taksitli alışveriş', 'Belanja cicilan') })[type];
const amountLabel = (type: AccountType) => ({ cash: t('Eldeki nakit', 'Uang tunai di tangan'), bank: t('Bakiye', 'Saldo'), credit_card: t('Güncel kart borcu', 'Utang kartu saat ini'), loan: t('Kalan anapara', 'Sisa pokok'), installment: '' })[type];

let k = 0;
const blank = (type: AccountType): Row => ({ key: `r${++k}`, accountId: newId('accounts'), openingId: newId('transactions'), type, name: defaultName(type), amount: null, limit: null,
  inst: type === 'installment' ? { firstPaymentDate: todayTR(), totalMinor: null, termCount: '', installmentMinor: null, paidCount: '0', payFrom: '' } : undefined });

/** Installment row → plan, or validation errors. */
function instPlan(r: Row) {
  const i = r.inst!;
  const plan = { firstPaymentDate: i.firstPaymentDate, totalMinor: i.totalMinor ?? 0, termCount: Number(i.termCount), installmentMinor: i.installmentMinor ?? 0, paidCount: Number(i.paidCount || 0) };
  const errs = validateInstallment(plan);
  if (!isValidDate(i.firstPaymentDate)) errs.push(t('İlk taksit tarihi geçersiz.', 'Tanggal cicilan pertama tidak valid.'));
  return { plan, errs };
}

export function Onboarding() {
  const { user, profile } = useData();
  const [date, setDate] = useState(todayTR());
  const [rows, setRows] = useState<Row[]>([blank('cash'), blank('bank')]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);

  const set = (key: string, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const setInst = (key: string, p: Partial<NonNullable<Row['inst']>>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, inst: { ...r.inst!, ...p } } : r)));
  const liquid = rows.filter((r) => r.type === 'cash' || r.type === 'bank');

  const debtOf = (r: Row) => {
    if (r.type === 'installment') { const { plan, errs } = instPlan(r); return errs.length ? 0 : installmentSchedule(plan).remainingMinor; }
    if (r.type === 'cash' || r.type === 'bank') return Math.max(0, -(r.amount ?? 0));
    return r.amount ?? 0;
  };
  const assets = liquid.reduce((s, r) => s + Math.max(0, r.amount ?? 0), 0);
  const debts = rows.reduce((s, r) => s + debtOf(r), 0);

  const rowError = (r: Row): string | null => {
    if (!r.name.trim()) return t('Ad gerekli.', 'Nama wajib diisi.');
    if (r.type === 'installment') {
      const { errs } = instPlan(r);
      if (!r.inst!.payFrom) errs.push(t('Taksitin ödeneceği hesabı seçin.', 'Pilih akun untuk membayar cicilan.'));
      return errs[0] ?? null;
    }
    if (r.amount === null) return t('Tutar girin (yoksa 0).', 'Masukkan jumlah (0 jika tidak ada).');
    return null;
  };

  async function save() {
    setTried(true);
    if (!isValidDate(date) || date > todayTR()) { setError(t('Bilanço tarihi bugün veya geçmiş bir gün olmalı.', 'Tanggal neraca harus hari ini atau hari yang sudah lewat.')); return; }
    if (rows.some(rowError)) { setError(t('İşaretli satırları düzeltin.', 'Perbaiki baris yang ditandai.')); return; }
    if (!user) return;
    setBusy(true); setError(null);
    try {
      const own = ownerFields(user.uid, profile?.familyId);
      const ids = new Map(rows.map((r) => [r.key, r.accountId]));
      const ops: ((b: WriteBatch) => void)[] = [];
      // Liquid accounts first: installment schedules reference them.
      const ordered = [...rows].sort((a, b) => Number(b.type === 'cash' || b.type === 'bank') - Number(a.type === 'cash' || a.type === 'bank'));
      for (const r of ordered) {
        const id = ids.get(r.key)!;
        const acc: Account = { id, ...own, name: r.name.trim(), type: r.type, limitMinor: r.limit ?? null };
        let openingMinor = r.type === 'cash' || r.type === 'bank' ? r.amount! : -(r.amount ?? 0);
        const extra: Txn[] = [];
        if (r.type === 'installment') {
          const { plan } = instPlan(r);
          acc.installment = { ...plan, payFromAccountId: ids.get(r.inst!.payFrom)! };
          openingMinor = -installmentSchedule(plan).remainingMinor;
          extra.push(...debtScheduleTxns(acc));
        }
        const opening: Txn = { id: r.openingId, ...own, kind: 'opening', status: 'posted', date, accountId: id, amountMinor: openingMinor, note: 'Açılış bakiyesi' };
        // account + its opening in one batch (the rules check the account exists via getAfter)
        ops.push((b) => { b.set(doc(db, 'accounts', id), { ...stripId(acc), createdAt: serverTimestamp(), updatedAt: serverTimestamp() }); b.set(doc(db, 'transactions', opening.id), { ...stripId(opening), createdAt: serverTimestamp() }); });
        for (const x of extra) ops.push((b) => b.set(doc(db, 'transactions', x.id), { ...stripId(x), createdAt: serverTimestamp() }));
      }
      await commitChunks(ops, 8);
      await setDoc(doc(db, 'users', user.uid), { onboardedAt: serverTimestamp(), openingDate: date, debtBaselineMinor: debts, debtBaselineDate: date }, { merge: true });
    } catch (e) {
      setError(tMsg(errorText(e)));
      setBusy(false);
    }
  }

  async function skip() {
    if (!user) return;
    setBusy(true);
    try { await setDoc(doc(db, 'users', user.uid), { onboardedAt: serverTimestamp(), openingDate: todayTR(), debtBaselineMinor: 0, debtBaselineDate: todayTR() }, { merge: true }); }
    catch (e) { setError(tMsg(errorText(e))); setBusy(false); }
  }

  return (
    <div className="auth" style={{ placeItems: 'start center' }}>
      <div className="auth-box" style={{ width: 'min(640px, 100%)' }}>
        <div>
          <p className="brand auth-brand">Aile Bütçe <LangSwitch /></p>
          <h1 style={{ marginTop: 8 }}>{t('Bugünkü durumunuz', 'Kondisi Anda hari ini')}</h1>
          <p className="muted" style={{ marginTop: 6 }}>{t('Geçmiş hareketleri girmeniz gerekmez. Paranızı ve borçlarınızı bir tarih itibarıyla yazın; uygulama bu açılış bilançosundan başlar. Açılış tutarları gelir veya gider sayılmaz.', 'Anda tidak perlu memasukkan transaksi lama. Tuliskan uang dan utang Anda per tanggal tertentu; aplikasi dimulai dari neraca awal ini. Jumlah awal tidak dihitung sebagai pemasukan atau pengeluaran.')}</p>
        </div>

        <div className="group" style={{ padding: 16, display: 'grid', gap: 8 }}><p className="small muted">{t('Daha önce Aile Bütçe kullandıysanız yedek dosyanızı seçin, kayıtlarınız buraya gelsin.', 'Jika pernah memakai Aile Bütçe, pilih berkas cadangan Anda.')}</p><BackupSection restoreOnly /></div>

        <Field label={t('Bilanço tarihi', 'Tanggal neraca')}>{(id) => <input id={id} type="date" value={date} max={todayTR()} onChange={(e) => setDate(e.target.value)} />}</Field>

        {rows.length === 0 && <Notice>{t('Hesap eklemeden de başlayabilirsiniz.', 'Anda juga dapat memulai tanpa menambahkan akun.')}</Notice>}
        <ul className="rows">
          {rows.map((r) => {
            const err = tried ? rowError(r) : null;
            return (
              <li key={r.key} className="row" style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12, padding: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span className="tag">{accountLabel(r.type)}</span>
                  <button type="button" className="btn ghost small" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>{t('Kaldır', 'Hapus')}</button>
                </div>
                <Field label={t('Ad', 'Nama')}>{(id) => <input id={id} value={r.name} maxLength={60} onChange={(e) => set(r.key, { name: e.target.value })} />}</Field>
                {r.type !== 'installment' && (
                  <div className="two">
                    <Field label={amountLabel(r.type)} hint={r.type === 'bank' ? t('Ek hesap (KMH) kullanılıyorsa eksi yazın: -2.500', 'Jika memakai rekening cerukan (KMH), tulis minus: -2.500') : undefined}>
                      {(id) => <AmountInput id={id} value={r.amount} allowNegative={r.type === 'bank'} onChange={(v) => set(r.key, { amount: v })} />}
                    </Field>
                    {(r.type === 'bank' || r.type === 'credit_card') && (
                      <Field label={r.type === 'bank' ? t('KMH limiti', 'Limit KMH') : t('Kart limiti', 'Limit kartu')} hint={t('Bilgi amaçlı, paranıza eklenmez.', 'Hanya informasi, tidak ditambahkan ke uang Anda.')}>
                        {(id) => <AmountInput id={id} value={r.limit} onChange={(v) => set(r.key, { limit: v })} />}
                      </Field>
                    )}
                  </div>
                )}
                {r.type === 'installment' && r.inst && (
                  <>
                    <div className="two">
                      <Field label={t('Toplam borç', 'Total utang')}>{(id) => <AmountInput id={id} value={r.inst!.totalMinor} onChange={(v) => setInst(r.key, { totalMinor: v })} />}</Field>
                      <Field label={t('Taksit tutarı', 'Nominal cicilan')}>{(id) => <AmountInput id={id} value={r.inst!.installmentMinor} onChange={(v) => setInst(r.key, { installmentMinor: v })} />}</Field>
                    </div>
                    <div className="two">
                      <Field label={t('Taksit sayısı', 'Jumlah cicilan')}>{(id) => <input id={id} inputMode="numeric" value={r.inst!.termCount} onChange={(e) => setInst(r.key, { termCount: e.target.value.replace(/\D/g, '') })} />}</Field>
                      <Field label={t('Ödenmiş taksit', 'Cicilan terbayar')}>{(id) => <input id={id} inputMode="numeric" value={r.inst!.paidCount} onChange={(e) => setInst(r.key, { paidCount: e.target.value.replace(/\D/g, '') })} />}</Field>
                    </div>
                    <div className="two">
                      <Field label={t('İlk taksit tarihi', 'Tanggal cicilan pertama')}>{(id) => <input id={id} type="date" value={r.inst!.firstPaymentDate} onChange={(e) => setInst(r.key, { firstPaymentDate: e.target.value })} />}</Field>
                      <Field label={t('Ödeneceği hesap', 'Akun pembayar')}>{(id) => (
                        <select id={id} value={r.inst!.payFrom} onChange={(e) => setInst(r.key, { payFrom: e.target.value })}>
                          <option value="">{t('Seçin', 'Pilih')}</option>
                          {liquid.map((l) => <option key={l.key} value={l.key}>{l.name}</option>)}
                        </select>
                      )}</Field>
                    </div>
                    {!instPlan(r).errs.length && (
                      <p className="small muted">{t('Kalan borç', 'Sisa utang')} <Money minor={-installmentSchedule(instPlan(r).plan).remainingMinor} /> · {t(`kalan ${installmentSchedule(instPlan(r).plan).rows.length} taksit planlanacak.`, `${installmentSchedule(instPlan(r).plan).rows.length} sisa cicilan akan dijadwalkan.`)}</p>
                    )}
                  </>
                )}
                {err && <p className="field-error" role="alert">{err}</p>}
              </li>
            );
          })}
        </ul>

        <div className="btn-row">
          {(['cash', 'bank', 'credit_card', 'loan', 'installment'] as AccountType[]).map((type) => (
            <button key={type} type="button" className="btn secondary small" onClick={() => setRows((rs) => [...rs, blank(type)])}>+ {accountLabel(type)}</button>
          ))}
        </div>

        <dl className="kv group" style={{ padding: 16 }}>
          <dt>{t('Kullanılabilir para', 'Uang yang tersedia')}</dt><dd><Money minor={assets} /></dd>
          <dt>{t('Toplam borç', 'Total utang')}</dt><dd><Money minor={-debts} /></dd>
          <dt><strong>{t('Net durum', 'Posisi bersih')}, {formatDateTR(isValidDate(date) ? date : todayTR())}</strong></dt><dd><strong><Money minor={assets - debts} sign="always" /></strong></dd>
        </dl>
        <p className="small muted">{t('Kredilerin ödeme planını sonra Borçlar ekranından ekleyebilirsiniz; plan bu borcu ikinci kez saymaz.', 'Jadwal pembayaran pinjaman dapat Anda tambahkan nanti di layar Utang; jadwal tersebut tidak menghitung utang ini dua kali.')}</p>

        {error && <Notice tone="error">{error}</Notice>}
        <button className="btn block" onClick={save} disabled={busy}>{busy ? t('Kaydediliyor…', 'Menyimpan…') : t('Açılış bilançosunu kaydet', 'Simpan neraca awal')}</button>
        <button className="btn ghost" onClick={skip} disabled={busy}>{t('Boş başla', 'Mulai kosong')}</button>
      </div>
    </div>
  );
}
