import { useMemo, useState } from 'react';
import { doc, serverTimestamp, type WriteBatch } from '../fs';
import { db } from '../store';
import { ManualPurchase, manualRemoval } from './Products';
import { changeRecurrence } from '../ops';
import { commitChunks, debtStamps, errorText, newId, ownerFields, stripId, useData, writeTxn } from '../data';
import { AmountInput, Empty, Field, Money, Notice, Segmented, Sheet, useToast } from '../ui';
import { formatDateTR, formatMonthTR, isValidDate, monthKey, todayTR } from '../lib/dates';
import { formatTRY } from '../lib/money';
import { effects } from '../lib/ledger';
import { amountOn, occurrenceId, virtualOccurrences, withAmountChange } from '../lib/recurrence';
import { CATEGORIES_EXPENSE, CATEGORIES_INCOME, LIQUID, type Account, type Recurrence, type Txn, type TxnKind } from '../lib/types';
// `T` (not `t`): transactions are called `t` throughout this file.
import { catLabel, t as T, tMsg } from '../i18n';

type FormKind = 'expense' | 'income' | 'transfer' | 'debt_payment';
// Getters: labels follow the current language; still a plain Record for importers (Insights).
export const KIND_LABEL: Record<TxnKind, string> = {
  get expense() { return T('Gider', 'Pengeluaran'); },
  get income() { return T('Gelir', 'Pemasukan'); },
  get transfer() { return T('Transfer', 'Transfer'); },
  get debt_payment() { return T('Borç ödemesi', 'Pembayaran utang'); },
  get opening() { return T('Açılış bakiyesi', 'Saldo awal'); },
  get interest() { return T('Faiz ve vergi', 'Bunga dan pajak'); },
  get adjustment() { return T('Düzeltme', 'Penyesuaian'); },
};
const freqLabel = (f: Recurrence['frequency']) => ({ weekly: T('Her hafta', 'Setiap minggu'), monthly: T('Her ay', 'Setiap bulan'), yearly: T('Her yıl', 'Setiap tahun') })[f];
type Mine<T> = T & { mine: boolean };

/** Signed effect on MY money for list display: income +, expense −, transfers shown neutral. */
export function displayAmount(t: Txn): number {
  if (t.kind === 'income') return t.amountMinor;
  if (t.kind === 'transfer') return t.amountMinor;
  if (t.kind === 'opening' || t.kind === 'adjustment') return t.amountMinor;
  return -t.amountMinor;
}

export function TxnForm({ onClose, edit, onDate }: { onClose: () => void; edit?: Mine<Txn>; onDate?: string }) {
  const { user, profile, accounts } = useData();
  const toast = useToast();
  const mine = accounts.items.filter((a) => a.mine && !a.archived);
  const liquid = mine.filter((a) => LIQUID.includes(a.type));
  const debts = mine.filter((a) => a.type !== 'cash' && a.type !== 'bank');
  const today = todayTR();

  const [kind, setKind] = useState<FormKind>((edit?.kind as FormKind) ?? 'expense');
  const [amount, setAmount] = useState<number | null>(edit?.amountMinor ?? null);
  const [cost, setCost] = useState<number | null>(edit?.costMinor ?? 0);
  const [accountId, setAccountId] = useState(edit?.accountId ?? liquid[0]?.id ?? mine[0]?.id ?? '');
  const [toAccountId, setToAccountId] = useState(edit?.toAccountId ?? '');
  const [date, setDate] = useState(edit?.date ?? onDate ?? today);
  const [planned, setPlanned] = useState(edit ? edit.status === 'scheduled' : (onDate ?? today) > today);
  const [category, setCategory] = useState(edit?.category ?? '');
  const [note, setNote] = useState(edit?.note ?? '');
  const [merchant, setMerchant] = useState(edit?.merchant ?? '');
  const [repeat, setRepeat] = useState<'' | Recurrence['frequency']>('');
  const [tried, setTried] = useState(false);
  const [itemized, setItemized] = useState(false);

  const fromChoices = kind === 'expense' ? mine.filter((a) => a.type !== 'loan' && a.type !== 'installment') : kind === 'income' ? liquid : kind === 'debt_payment' ? liquid : mine;
  const toChoices = kind === 'debt_payment' ? debts : mine.filter((a) => a.id !== accountId);
  const cats = kind === 'income' ? CATEGORIES_INCOME : CATEGORIES_EXPENSE;
  const needsTo = kind === 'transfer' || kind === 'debt_payment';

  const errors = {
    amount: amount === null || amount <= 0 ? T('Sıfırdan büyük bir tutar girin.', 'Masukkan jumlah lebih dari nol.') : null,
    account: !fromChoices.some((a) => a.id === accountId) ? T('Hesap seçin.', 'Pilih akun.') : null,
    to: needsTo && !toChoices.some((a) => a.id === toAccountId) ? T('Hedef hesabı seçin.', 'Pilih akun tujuan.') : null,
    date: !isValidDate(date) ? T('Geçerli bir tarih seçin.', 'Pilih tanggal yang valid.') : null,
    cost: kind === 'debt_payment' && (cost === null || cost < 0 || (amount !== null && cost > amount)) ? T('Faiz/vergi kısmı 0 ile ödeme tutarı arasında olmalı.', 'Bagian bunga/pajak harus antara 0 dan jumlah pembayaran.') : null,
  };
  const invalid = Object.values(errors).some(Boolean);

  function save(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (invalid || !user) return;
    const own = ownerFields(user.uid, profile?.familyId);
    const status = planned ? 'scheduled' : 'posted';
    const data: Omit<Txn, 'id'> = {
      ...own, kind, status, date, accountId, amountMinor: amount!,
      toAccountId: needsTo ? toAccountId : null,
      costMinor: kind === 'debt_payment' ? cost! : undefined,
      category: kind === 'transfer' || kind === 'debt_payment' ? '' : category, note: note.trim(), merchant: kind === 'expense' ? merchant.trim() : '',
    };
    if (edit) {
      // A user-changed generated item is never overwritten by the generators again.
      const generated = Boolean(edit.recurrenceId || edit.scheduleRef);
      writeTxn(accounts.items, edit.id, 'set', { ...stripId(edit), ...data, ...(generated ? { manual: true } : {}), ...(edit.estimate ? { estimate: false } : {}) }, edit, toast);
    } else if (repeat && kind !== 'debt_payment') {
      const recId = newId('recurrences');
      const r: Omit<Recurrence, 'id'> = { ...own, kind, accountId, toAccountId: kind === 'transfer' ? toAccountId : null, category: data.category, note: data.note, amountMinor: amount!, amountChanges: [], frequency: repeat, startDate: date, endDate: null, active: true, generatedThrough: date };
      const firstId = occurrenceId(recId, date);
      void commitChunks([(b: WriteBatch) => {
        b.set(doc(db, 'recurrences', recId), { ...r, createdAt: serverTimestamp() });
        b.set(doc(db, 'transactions', firstId), { ...data, recurrenceId: recId, occurrenceDate: date, manual: false, createdAt: serverTimestamp() });
      }, ...debtStamps(accounts.items, data)]).catch((e) => toast(errorText(e)));
    } else {
      writeTxn(accounts.items, newId('transactions'), 'set', { ...data, createdAt: serverTimestamp() }, undefined, toast);
    }
    toast(edit ? T('Hareket güncellendi.', 'Transaksi diperbarui.') : planned ? T('Planlı hareket eklendi.', 'Transaksi terjadwal ditambahkan.') : T('Hareket eklendi.', 'Transaksi ditambahkan.'));
    onClose();
  }

  if (itemized) return <ManualPurchase onClose={onClose} />;
  if (mine.length === 0) {
    return <Sheet title={T('Hareket ekle', 'Tambah transaksi')} onClose={onClose}><Empty title={T('Önce bir hesap ekleyin', 'Tambahkan akun terlebih dahulu')}><a className="btn" href="#/borclar" onClick={onClose}>{T('Hesap ekle', 'Tambah akun')}</a></Empty></Sheet>;
  }

  return (
    <Sheet title={edit ? T('Hareketi düzenle', 'Ubah transaksi') : T('Hareket ekle', 'Tambah transaksi')} onClose={onClose}>
      <form onSubmit={save} noValidate>
        <Segmented label={T('Hareket türü', 'Jenis transaksi')} value={kind} onChange={(k) => { setKind(k); setTried(false); if (k === 'debt_payment' && !liquid.some((a) => a.id === accountId)) setAccountId(liquid[0]?.id ?? ''); }}
          options={[['expense', T('Gider', 'Pengeluaran')], ['income', T('Gelir', 'Pemasukan')], ['transfer', T('Transfer', 'Transfer')], ['debt_payment', T('Borç öde', 'Bayar utang')]]} />
        {!edit && kind === 'expense' && <button type="button" className="btn secondary" onClick={() => setItemized(true)}>{T('Pazar alışverişi: ürünleri yaz', 'Belanja pasar: tulis produk')}</button>}
        <Field label={T('Tutar', 'Jumlah')} error={tried ? errors.amount : null}>{(id) => <AmountInput id={id} value={amount} onChange={setAmount} autoFocus={!edit} />}</Field>
        <Field label={kind === 'income' ? T('Yattığı hesap', 'Akun penerima') : T('Çıktığı hesap', 'Akun sumber')} error={tried ? errors.account : null}
          hint={kind === 'expense' ? T('Kredi kartıyla harcama gider olarak bir kez sayılır; kart ödemesi transfer olarak girilir.', 'Belanja dengan kartu kredit dihitung sekali sebagai pengeluaran; pembayaran kartu dicatat sebagai transfer.') : undefined}>
          {(id) => (
            <select id={id} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">{T('Seçin', 'Pilih')}</option>
              {fromChoices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          )}
        </Field>
        {needsTo && (
          <Field label={kind === 'debt_payment' ? T('Ödenen borç', 'Utang yang dibayar') : T('Gittiği hesap', 'Akun tujuan')} error={tried ? errors.to : null}
            hint={kind === 'transfer' ? T('Kart borcu ödemesi de transferdir: gelir veya gider sayılmaz.', 'Pembayaran utang kartu juga transfer: tidak dihitung sebagai pemasukan atau pengeluaran.') : undefined}>
            {(id) => (
              <select id={id} value={toAccountId ?? ''} onChange={(e) => setToAccountId(e.target.value)}>
                <option value="">{T('Seçin', 'Pilih')}</option>
                {toChoices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            )}
          </Field>
        )}
        {kind === 'debt_payment' && (
          <Field label={T('Bunun faiz ve vergi kısmı', 'Bagian bunga dan pajaknya')} error={tried ? errors.cost : null} hint={T('Gider sayılan kısım. Kalanı borcu azaltır.', 'Bagian yang dihitung sebagai pengeluaran. Sisanya mengurangi utang.')}>
            {(id) => <AmountInput id={id} value={cost} onChange={setCost} />}
          </Field>
        )}
        <div className="two">
          <Field label={T('Tarih', 'Tanggal')} error={tried ? errors.date : null}>{(id) => <input id={id} type="date" value={date} onChange={(e) => { setDate(e.target.value); if (e.target.value > today) setPlanned(true); }} />}</Field>
          <Field label={T('Durum', 'Status')}>{(id) => (
            <select id={id} value={planned ? 'scheduled' : 'posted'} onChange={(e) => setPlanned(e.target.value === 'scheduled')}>
              <option value="posted">{T('Gerçekleşti', 'Terealisasi')}</option>
              <option value="scheduled">{T('Planlı (henüz olmadı)', 'Terjadwal (belum terjadi)')}</option>
            </select>
          )}</Field>
        </div>
        {(kind === 'expense' || kind === 'income') && (
          <Field label={T('Kategori', 'Kategori')}>{(id) => (
            <select id={id} value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">{T('Seçin', 'Pilih')}</option>
              {cats.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}
            </select>
          )}</Field>
        )}
        {kind === 'expense' && <Field label={T('İşyeri (isteğe bağlı)', 'Tempat usaha (opsional)')}>{(id) => <input id={id} value={merchant} maxLength={80} onChange={(e) => setMerchant(e.target.value)} />}</Field>}
        <Field label={T('Not (isteğe bağlı)', 'Catatan (opsional)')}>{(id) => <input id={id} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />}</Field>
        {!edit && kind !== 'debt_payment' && (
          <Field label={T('Tekrar', 'Pengulangan')}>{(id) => (
            <select id={id} value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)}>
              <option value="">{T('Tekrarlamasın', 'Tidak berulang')}</option>
              <option value="monthly">{freqLabel('monthly')}</option><option value="weekly">{freqLabel('weekly')}</option><option value="yearly">{freqLabel('yearly')}</option>
            </select>
          )}</Field>
        )}
        <button className="btn block" type="submit">{edit ? T('Değişiklikleri kaydet', 'Simpan perubahan') : T('Kaydet', 'Simpan')}</button>
      </form>
    </Sheet>
  );
}

export function TxnDetail({ t, onClose, accounts }: { t: Mine<Txn>; onClose: () => void; accounts: Account[] }) {
  const { accounts: allAccounts, documents } = useData();
  const toast = useToast();
  const [mode, setMode] = useState<'view' | 'post' | 'postpone' | 'edit' | 'final'>('view');
  const [date, setDate] = useState(t.status === 'scheduled' && t.date > todayTR() ? todayTR() : t.date);
  const [amount, setAmount] = useState<number | null>(t.amountMinor);
  const name = (id?: string | null) => accounts.find((a) => a.id === id)?.name ?? T('Gizli hesap', 'Akun tersembunyi');
  const generated = Boolean(t.recurrenceId || t.scheduleRef);
  if (mode === 'edit') return <TxnForm edit={t} onClose={onClose} />;

  const upd = (data: Partial<Txn>, msg: string) => { writeTxn(allAccounts.items, t.id, 'update', { ...data, ...(generated ? { manual: true } : {}) }, t, toast); toast(msg); onClose(); };

  return (
    <Sheet title={(t.note && tMsg(t.note)) || (t.category && catLabel(t.category)) || KIND_LABEL[t.kind]} onClose={onClose}>
      <p style={{ fontSize: '2rem', fontWeight: 700 }}><Money minor={displayAmount(t)} sign={t.kind === 'income' ? 'always' : undefined} /></p>
      <dl className="kv">
        <dt>{T('Tür', 'Jenis')}</dt><dd>{KIND_LABEL[t.kind]}</dd>
        <dt>{T('Durum', 'Status')}</dt><dd>{t.status === 'scheduled' ? T('Planlı', 'Terjadwal') : t.status === 'cancelled' ? T('İptal edildi', 'Dibatalkan') : T('Gerçekleşti', 'Terealisasi')}</dd>
        <dt>{T('Tarih', 'Tanggal')}</dt><dd>{formatDateTR(t.date)}{t.occurrenceDate && t.occurrenceDate !== t.date ? T(` (asıl: ${formatDateTR(t.occurrenceDate)})`, ` (semula: ${formatDateTR(t.occurrenceDate)})`) : ''}</dd>
        <dt>{T('Hesap', 'Akun')}</dt><dd>{name(t.accountId)}{t.toAccountId ? ` → ${name(t.toAccountId)}` : ''}</dd>
        {t.kind === 'debt_payment' && <><dt>{T('Faiz ve vergi (gider)', 'Bunga dan pajak (pengeluaran)')}</dt><dd><Money minor={-(t.costMinor ?? 0)} /></dd><dt>{T('Anapara (borçtan düşer)', 'Pokok (mengurangi utang)')}</dt><dd><Money minor={t.amountMinor - (t.costMinor ?? 0)} /></dd></>}
        {t.details && t.kind === 'interest' && (
          <>
            <dt>{T('Dönem', 'Periode')}</dt><dd>{formatDateTR(String(t.details.periodStart), { day: 'numeric', month: 'short' })} – {formatDateTR(String(t.details.periodEnd), { day: 'numeric', month: 'short' })}</dd>
            <dt>{T('Eksi bakiyeli gün', 'Hari bersaldo negatif')}</dt><dd>{t.details.daysUsed}</dd>
            <dt>{T('Faiz', 'Bunga')}</dt><dd>{formatTRY(Number(t.details.interestMinor))}</dd>
            <dt>KKDF</dt><dd>{formatTRY(Number(t.details.kkdfMinor))}</dd>
            <dt>BSMV</dt><dd>{formatTRY(Number(t.details.bsmvMinor))}</dd>
          </>
        )}
      </dl>
      {t.estimate && <Notice tone="warn">{T('Bu tutar uygulamanın tahmini. Banka ekstresindeki kesin tutarı girerek onaylayın.', 'Jumlah ini adalah perkiraan aplikasi. Konfirmasi dengan memasukkan jumlah pasti dari rekening koran bank.')}</Notice>}
      {t.mine && t.kind === 'opening' && <p className="small muted">{T('Açılış tutarını düzeltmek için Borçlar sayfasında hesabın üzerine dokunun.', 'Untuk memperbaiki saldo awal, ketuk akunnya di halaman Utang.')}</p>}
      {t.mine && mode === 'view' && (
        <div className="btn-row">
          {t.status === 'scheduled' && <button className="btn" onClick={() => setMode('post')}>{T('Gerçekleşti', 'Terealisasi')}</button>}
          {t.status === 'scheduled' && <button className="btn secondary" onClick={() => setMode('postpone')}>{T('Ertele', 'Tunda')}</button>}
          {t.estimate && <button className="btn" onClick={() => setMode('final')}>{T('Kesin tutarı gir', 'Masukkan jumlah pasti')}</button>}
          {/* opening/interest/adjustment are signed system entries the form (positive amounts only) can't represent */}
          {!['opening', 'interest', 'adjustment'].includes(t.kind) && t.status !== 'cancelled' && <button className="btn secondary" onClick={() => setMode('edit')}>{T('Düzenle', 'Ubah')}</button>}
          {t.status === 'scheduled' && <button className="btn danger" onClick={() => upd({ status: 'cancelled' }, T('Planlı hareket iptal edildi.', 'Transaksi terjadwal dibatalkan.'))}>{T('İptal et', 'Batalkan')}</button>}
          {t.status === 'cancelled' && <button className="btn secondary" onClick={() => upd({ status: 'scheduled' }, T('Yeniden planlandı.', 'Dijadwalkan ulang.'))}>{T('Geri al', 'Urungkan')}</button>}
          {!generated && t.kind !== 'opening' && t.status !== 'scheduled' && (
            <button className="btn danger" onClick={() => { if (confirm(T('Bu hareket kalıcı olarak silinsin mi? Bu işlem geri alınamaz.', 'Hapus transaksi ini secara permanen? Tindakan ini tidak dapat dibatalkan.'))) { const whole = manualRemoval(t, documents.items); if (whole) void commitChunks(whole).catch((e) => toast(errorText(e))); else writeTxn(allAccounts.items, t.id, 'delete', null, t, toast); toast(T('Hareket silindi.', 'Transaksi dihapus.')); onClose(); } }}>{T('Sil', 'Hapus')}</button>
          )}
        </div>
      )}
      {mode === 'post' && (
        <form onSubmit={(e) => { e.preventDefault(); if (amount && amount > 0 && isValidDate(date)) upd({ status: 'posted', date, amountMinor: amount }, T('Gerçekleşti olarak işaretlendi.', 'Ditandai sebagai terealisasi.')); }}>
          <div className="two">
            <Field label={T('Gerçekleştiği tarih', 'Tanggal realisasi')}>{(id) => <input id={id} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
            <Field label={T('Gerçek tutar', 'Jumlah sebenarnya')}>{(id) => <AmountInput id={id} value={amount} onChange={setAmount} />}</Field>
          </div>
          <button className="btn block">{T('Onayla', 'Konfirmasi')}</button>
        </form>
      )}
      {mode === 'postpone' && (
        <form onSubmit={(e) => { e.preventDefault(); if (isValidDate(date) && date >= todayTR()) upd({ date }, T(`${formatDateTR(date)} tarihine ertelendi.`, `Ditunda ke ${formatDateTR(date)}.`)); }}>
          <Field label={T('Yeni tarih', 'Tanggal baru')} hint={T('Tekrarlayan kayıtlarda yalnızca bu tekrar ertelenir.', 'Pada catatan berulang, hanya kejadian ini yang ditunda.')}>{(id) => <input id={id} type="date" min={todayTR()} value={date} onChange={(e) => setDate(e.target.value)} />}</Field>
          <button className="btn block">{T('Ertele', 'Tunda')}</button>
        </form>
      )}
      {mode === 'final' && (
        <form onSubmit={(e) => { e.preventDefault(); if (amount && amount > 0) { writeTxn(allAccounts.items, t.id, 'update', { amountMinor: amount, estimate: false }, t, toast); toast(T('Kesin tutar kaydedildi.', 'Jumlah pasti disimpan.')); onClose(); } }}>
          <Field label={T('Bankanın tahsil ettiği tutar', 'Jumlah yang ditagih bank')}>{(id) => <AmountInput id={id} value={amount} onChange={setAmount} />}</Field>
          <button className="btn block">{T('Kaydet', 'Simpan')}</button>
        </form>
      )}
    </Sheet>
  );
}

function RecurrenceRow({ r, txns }: { r: Mine<Recurrence>; txns: Txn[] }) {
  const toast = useToast();
  const [changing, setChanging] = useState(false);
  const [amount, setAmount] = useState<number | null>(null);
  const [from, setFrom] = useState(todayTR());
  const next = virtualOccurrences(r, todayTR(), '2999-12-31').slice(0, 1)[0];

  // From the server's state, like stop: only occurrences that are still planned and untouched there get the new
  // amount — one another device has just posted with its real amount keeps it.
  async function changeAmount(e: React.FormEvent) {
    e.preventDefault();
    if (!amount || amount <= 0 || !isValidDate(from)) return;
    const change = { fromDate: from, amountMinor: amount };
    const priced = (fresh: Recurrence) => {
      const list = withAmountChange(fresh, change);
      if (list === 'full') throw new Error(T('En fazla 8 tutar değişikliği kaydedilebilir. Yeni bir tekrar oluşturun.', 'Maksimal 8 perubahan jumlah dapat disimpan. Buat pengulangan baru.'));
      return { ...fresh, amountChanges: list };
    };
    try {
      await changeRecurrence(db, r.id, (fresh) => ({ amountChanges: priced(fresh).amountChanges }));
      toast(T(`${formatDateTR(from)} itibarıyla yeni tutar ${formatTRY(amount)}.`, `Jumlah baru ${formatTRY(amount)} mulai ${formatDateTR(from)}.`));
      setChanging(false);
    } catch (err) { toast(errorText(err)); }
  }
  // From the server's state: an occurrence another device generated a moment ago is cancelled too.
  async function stop() {
    if (!confirm(T('Tekrar durdurulsun mu? Henüz gerçekleşmemiş planlı tekrarlar iptal edilir (elle düzenlediğiniz planlı kayıtlar kalır).', 'Hentikan pengulangan? Kejadian terjadwal yang belum terealisasi akan dibatalkan (catatan terjadwal yang Anda ubah manual tetap ada).'))) return;
    try {
      await changeRecurrence(db, r.id, () => ({ active: false, endDate: todayTR() < r.startDate ? r.startDate : todayTR() }));
      toast(T('Tekrar durduruldu.', 'Pengulangan dihentikan.'));
    } catch (err) { toast(errorText(err)); }
  }

  return (
    <li className="row">
      <span className="title">{r.note || (r.category && catLabel(r.category)) || KIND_LABEL[r.kind]}</span>
      <span className="meta">{freqLabel(r.frequency)}{r.active && next ? T(` · sonraki ${formatDateTR(next.date, { day: 'numeric', month: 'short' })}`, ` · berikutnya ${formatDateTR(next.date, { day: 'numeric', month: 'short' })}`) : T(' · durduruldu', ' · dihentikan')}</span>
      <span className="amount"><Money minor={r.kind === 'income' ? amountOn(r, todayTR()) : -amountOn(r, todayTR())} sign={r.kind === 'income' ? 'always' : undefined} /></span>
      {r.mine && r.active && (
        <div className="actions">
          {!changing && <button className="btn secondary small" onClick={() => { setChanging(true); setAmount(amountOn(r, todayTR())); }}>{T('Tutarı değiştir', 'Ubah jumlah')}</button>}
          {!changing && <button className="btn danger small" onClick={() => void stop()}>{T('Durdur', 'Hentikan')}</button>}
          {changing && (
            <form onSubmit={(e) => void changeAmount(e)} style={{ width: '100%' }}>
              <div className="two">
                <Field label={T('Yeni tutar', 'Jumlah baru')}>{(id) => <AmountInput id={id} value={amount} onChange={setAmount} />}</Field>
                <Field label={T('Geçerli olduğu tarih', 'Berlaku mulai tanggal')}>{(id) => <input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
              </div>
              <div className="btn-row"><button className="btn small">{T('Kaydet', 'Simpan')}</button><button type="button" className="btn ghost small" onClick={() => setChanging(false)}>{T('Vazgeç', 'Batal')}</button></div>
            </form>
          )}
        </div>
      )}
    </li>
  );
}

export function Transactions() {
  const { txns, accounts, recurrences } = useData();
  const initial = location.hash.includes('f=planned') ? 'scheduled' : 'all';
  const [filter, setFilter] = useState<'all' | 'scheduled' | 'posted'>(initial);
  const [open, setOpen] = useState<Mine<Txn> | null>(null);
  const today = todayTR();

  const list = useMemo(() => {
    const items = txns.items.filter((t) => (filter === 'all' ? t.status !== 'cancelled' || t.date >= today : t.status === filter));
    return filter === 'scheduled' ? items.sort((a, b) => a.date.localeCompare(b.date)) : items.sort((a, b) => b.date.localeCompare(a.date));
  }, [txns.items, filter, today]);
  const groups = useMemo(() => {
    const g = new Map<string, Mine<Txn>[]>();
    for (const t of list) { const k = monthKey(t.date); g.set(k, [...(g.get(k) ?? []), t]); }
    return [...g.entries()];
  }, [list]);
  const accName = (id: string) => accounts.items.find((a) => a.id === id)?.name ?? '';
  const myTxns = txns.items.filter((t) => t.mine);

  return (
    <>
      <Segmented label={T('Filtre', 'Filter')} value={filter} onChange={setFilter} options={[['all', T('Tümü', 'Semua')], ['scheduled', T('Planlı', 'Terjadwal')], ['posted', T('Gerçekleşen', 'Terealisasi')]]} />
      {txns.error && <Notice tone="error">{T('Hareketler yüklenemedi:', 'Transaksi tidak dapat dimuat:')} {tMsg(txns.error)}</Notice>}
      {list.length === 0 ? (
        <Empty title={filter === 'scheduled' ? T('Planlı hareket yok', 'Tidak ada transaksi terjadwal') : T('Henüz hareket yok', 'Belum ada transaksi')}><p className="muted small">{T('Sağ alttaki + ile gelir, gider veya transfer ekleyin.', 'Tambahkan pemasukan, pengeluaran, atau transfer dengan tombol +.')}</p></Empty>
      ) : groups.map(([m, items]) => (
        <section key={m} aria-label={formatMonthTR(m)}>
          <p className="month-label">{formatMonthTR(m)}</p>
          <ul className="rows">
            {items.map((t) => {
              const affectsMe = effects(t).some(([acc]) => accounts.items.some((a) => a.id === acc));
              return (
                <li key={t.id}>
                  <button type="button" className="row" onClick={() => setOpen(t)} style={t.status === 'cancelled' ? { opacity: 0.55 } : undefined}>
                    <span className="title">{(t.note && tMsg(t.note)) || t.merchant || (t.category && catLabel(t.category)) || KIND_LABEL[t.kind]}</span>
                    <span className="meta">
                      {formatDateTR(t.date, { day: 'numeric', month: 'short' })} · {accName(t.accountId)}{t.toAccountId && affectsMe ? ` → ${accName(t.toAccountId)}` : ''}
                      {t.status === 'scheduled' && <span className={`tag${t.date < today ? ' warn' : ''}`}>{t.date < today ? T('Gecikmiş', 'Terlambat') : T('Planlı', 'Terjadwal')}</span>}
                      {t.status === 'cancelled' && <span className="tag">{T('İptal', 'Batal')}</span>}
                      {t.estimate && <span className="tag warn">{T('Tahmini', 'Perkiraan')}</span>}
                      {t.kind === 'transfer' && <span className="tag">{T('Transfer', 'Transfer')}</span>}
                      {t.kind === 'opening' && <span className="tag">{T('Açılış', 'Saldo awal')}</span>}
                    </span>
                    <span className="amount"><Money minor={displayAmount(t)} sign={t.kind === 'income' ? 'always' : undefined} /></span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <section aria-labelledby="rec-h">
        <div className="group-head"><h2 id="rec-h">{T('Tekrarlayan kayıtlar', 'Catatan berulang')}</h2></div>
        {recurrences.items.length === 0 ? <p className="small muted" style={{ padding: '0 4px' }}>{T('Maaş, kira, fatura gibi düzenli kalemleri eklerken "Tekrar" seçin.', 'Saat menambahkan pos rutin seperti gaji, sewa, atau tagihan, pilih "Pengulangan".')}</p> : (
          <ul className="rows">{recurrences.items.map((r) => <RecurrenceRow key={r.id} r={r} txns={myTxns} />)}</ul>
        )}
      </section>
      {open && <TxnDetail t={open} accounts={accounts.items} onClose={() => setOpen(null)} />}
    </>
  );
}
