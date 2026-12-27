import { useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, type Timestamp, type WriteBatch } from '../fs';
import { db } from '../store';
import { sameRev, serverPlanDelta } from '../ops';
import { commitChunks, commitIfFresh, errorText, newId, ownerFields, patch, stripId, useData, writeTxn } from '../data';
import { AmountInput, Empty, Field, Money, Notice, Segmented, Sheet, useToast } from '../ui';
import { AccountRow } from './Dashboard';
import { formatDateTR, isValidDate, todayTR } from '../lib/dates';
import { formatRate, formatTRY, parseRatePercent, sumMinor } from '../lib/money';
import { installmentSchedule, loanSchedule, validateInstallment, validateLoan, type LoanTerms } from '../lib/loan';
import { debtScheduleTxns, planBalanceDelta, postedSchedulePrincipal, scheduleTxnId, stableJson } from '../lib/debts';
import { RATE_DEFAULTS } from '../lib/rates';
import { rateOn, withRateChange } from '../lib/kmh';
import { ACCOUNT_LABEL, LIQUID, type Account, type AccountType, type KmhTerms, type Txn } from '../lib/types';
import { accountLabel, t, tMsg } from '../i18n';

type Mine<T> = T & { mine: boolean };
// Input value for a rate field: stays in the "4,08" input convention (same in both languages).
const pct = (ppm: number) => (ppm / 10_000).toLocaleString('tr-TR', { maximumFractionDigits: 4 });

function AddAccount({ onClose }: { onClose: () => void }) {
  const { user, profile } = useData();
  const toast = useToast();
  const [type, setType] = useState<AccountType>('bank');
  const [name, setName] = useState('');
  const [balance, setBalance] = useState<number | null>(0);
  const [limit, setLimit] = useState<number | null>(null);
  const [tried, setTried] = useState(false);
  const isDebt = type === 'credit_card' || type === 'loan' || type === 'installment';

  function save(e: React.FormEvent) {
    e.preventDefault(); setTried(true);
    if (!user || !name.trim() || balance === null) return;
    const own = ownerFields(user.uid, profile?.familyId);
    const id = newId('accounts');
    const opening = isDebt ? -Math.abs(balance) : balance;
    void commitChunks([(b: WriteBatch) => {
      b.set(doc(db, 'accounts', id), { ...own, name: name.trim(), type, limitMinor: limit, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }); // stamps the ledger (rules)
      if (opening !== 0) b.set(doc(db, 'transactions', newId('transactions')), { ...own, kind: 'opening', status: 'posted', date: todayTR(), accountId: id, amountMinor: opening, note: 'Açılış bakiyesi', createdAt: serverTimestamp() });
    }]).catch((err) => toast(errorText(err)));
    toast(t(`${name.trim()} eklendi.`, `${name.trim()} ditambahkan.`));
    onClose();
  }

  return (
    <Sheet title={t('Hesap veya borç ekle', 'Tambah akun atau utang')} onClose={onClose}>
      <form onSubmit={save} noValidate>
        <Field label={t('Tür', 'Jenis')}>{(id) => (
          <select id={id} value={type} onChange={(e) => setType(e.target.value as AccountType)}>
            {(Object.keys(ACCOUNT_LABEL) as AccountType[]).map((ty) => <option key={ty} value={ty}>{accountLabel(ty)}</option>)}
          </select>
        )}</Field>
        <Field label={t('Ad', 'Nama')} error={tried && !name.trim() ? t('Ad gerekli.', 'Nama wajib diisi.') : null}>{(id) => <input id={id} value={name} maxLength={60} placeholder={type === 'bank' ? t('Örn. Ziraat vadesiz', 'Mis. Ziraat giro') : ''} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label={isDebt ? t('Bugünkü borç', 'Utang hari ini') : t('Bugünkü bakiye', 'Saldo hari ini')} hint={type === 'loan' ? t('Var olan bir kredi için kalan anaparayı yazın. Yeni çektiğiniz kredide 0 bırakıp ödeme planında "yeni kredi" seçin.', 'Untuk pinjaman yang sudah ada, tulis sisa pokoknya. Untuk pinjaman yang baru Anda ambil, biarkan 0 lalu pilih "pinjaman baru" di rencana pembayaran.') : type === 'installment' ? t('Taksit planını sonra ekleyince kalan borç plana göre kontrol edilir.', 'Setelah rencana cicilan ditambahkan, sisa utang diperiksa sesuai rencana.') : type === 'bank' ? t('KMH kullanılıyorsa eksi yazın.', 'Jika KMH (cerukan) sedang dipakai, tulis nilai minus.') : undefined}>
          {(id) => <AmountInput id={id} value={balance} allowNegative={type === 'bank'} onChange={setBalance} />}
        </Field>
        {(type === 'credit_card' || type === 'bank') && <Field label={type === 'bank' ? t('KMH limiti (varsa)', 'Limit KMH (jika ada)') : t('Kart limiti', 'Limit kartu')} hint={t('Paranıza eklenmez.', 'Tidak ditambahkan ke uang Anda.')}>{(id) => <AmountInput id={id} value={limit} onChange={setLimit} />}</Field>}
        <p className="small muted">{t('Bakiye bugünün tarihiyle açılış kaydı olarak girilir; gelir veya gider sayılmaz.', 'Saldo dicatat sebagai saldo awal dengan tanggal hari ini; tidak dihitung sebagai pemasukan atau pengeluaran.')}</p>
        <button className="btn block">{t('Ekle', 'Tambah')}</button>
      </form>
    </Sheet>
  );
}

function KmhForm({ a, onDone }: { a: Account; onDone: () => void }) {
  const toast = useToast();
  const k = a.kmh;
  const d = RATE_DEFAULTS;
  const [rate, setRate] = useState(pct(k ? rateOn(k, todayTR()) : d.kmhMonthlyMax.ppm));
  const [kkdf, setKkdf] = useState(pct(k?.kkdfPpm ?? d.kkdfConsumer.ppm));
  const [bsmv, setBsmv] = useState(pct(k?.bsmvPpm ?? d.bsmvConsumer.ppm));
  const [day, setDay] = useState(String(k?.statementDay ?? 1));
  const [limit, setLimit] = useState<number | null>(a.limitMinor ?? null);
  const [label, setLabel] = useState(k?.source.label ?? d.kmhMonthlyMax.source.label);
  const [from, setFrom] = useState(k ? todayTR() : d.kmhMonthlyMax.source.effectiveFrom);
  const [dayCount, setDayCount] = useState<NonNullable<KmhTerms['dayCount']>>(k?.dayCount ?? 'includeRepaymentDay');
  const parsed = { r: parseRatePercent(rate), kk: parseRatePercent(kkdf), bs: parseRatePercent(bsmv), day: Number(day) };
  const ok = parsed.r !== null && parsed.r <= 200_000 && parsed.kk !== null && parsed.bs !== null && parsed.day >= 1 && parsed.day <= 31 && isValidDate(from);

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!ok) return;
    const source = { label: label.trim().slice(0, 80) || 'Kullanıcı girişi', effectiveFrom: from };
    const changes = k ? withRateChange(k, from, parsed.r!) : null;
    if (changes === 'full') { toast(t('En fazla 6 faiz değişikliği saklanabilir. Geçmişi korumak için yeni oran eklenmedi.', 'Maksimal 6 perubahan bunga dapat disimpan. Untuk menjaga riwayat, suku bunga baru tidak ditambahkan.')); return; }
    const kmh: KmhTerms = k && changes
      ? { ...k, kkdfPpm: parsed.kk!, bsmvPpm: parsed.bs!, statementDay: parsed.day, dayCount, source, rateChanges: changes }
      : { ...(k ?? {}), monthlyRatePpm: k ? k.monthlyRatePpm : parsed.r!, kkdfPpm: parsed.kk!, bsmvPpm: parsed.bs!, statementDay: parsed.day, dayBasis: 30, dayCount, source };
    patch('accounts', a.id, { kmh, limitMinor: limit }, toast);
    toast(t('KMH koşulları kaydedildi.', 'Ketentuan KMH disimpan.'));
    onDone();
  }
  return (
    <form onSubmit={save} noValidate>
      <Notice tone="warn">{d.kmhMonthlyMax.note} {t('Vergiler:', 'Pajak:')} {d.kkdfConsumer.note}</Notice>
      <div className="two">
        <Field label={t('Aylık faiz (%)', 'Bunga bulanan (%)')}>{(id) => <input id={id} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />}</Field>
        <Field label={t('Hesap kesim günü', 'Tanggal cetak tagihan')}>{(id) => <input id={id} inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value.replace(/\D/g, ''))} />}</Field>
      </div>
      <div className="two">
        <Field label="KKDF (%)">{(id) => <input id={id} inputMode="decimal" value={kkdf} onChange={(e) => setKkdf(e.target.value)} />}</Field>
        <Field label="BSMV (%)">{(id) => <input id={id} inputMode="decimal" value={bsmv} onChange={(e) => setBsmv(e.target.value)} />}</Field>
      </div>
      <Field label={t('KMH limiti', 'Limit KMH')} hint={t('Kullanılabilir paraya eklenmez.', 'Tidak ditambahkan ke uang yang tersedia.')}>{(id) => <AmountInput id={id} value={limit} onChange={setLimit} />}</Field>
      <div className="two">
        <Field label={t('Oranın kaynağı', 'Sumber suku bunga')}>{(id) => <input id={id} value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />}</Field>
        <Field label={t('Geçerlilik tarihi', 'Tanggal berlaku')} hint={k ? t('Faiz değişirse bu tarihten itibaren uygulanır.', 'Jika bunga berubah, berlaku mulai tanggal ini.') : undefined}>{(id) => <input id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
      </div>
      <Field label={t('Gün sayımı', 'Perhitungan hari')}>{(id) => (
        <select id={id} value={dayCount} onChange={(e) => setDayCount(e.target.value as typeof dayCount)}>
          <option value="includeRepaymentDay">{t('Ödeme günü de faize dahil (çoğu banka)', 'Hari pelunasan juga dikenai bunga (kebanyakan bank)')}</option>
          <option value="endOfDay">{t('Yalnızca gün sonu eksi olan günler', 'Hanya hari dengan saldo minus di akhir hari')}</option>
        </select>
      )}</Field>
      {k?.rateChanges?.length ? <p className="small muted">{t('Faiz geçmişi: başlangıç', 'Riwayat bunga: awal')} {formatRate(k.monthlyRatePpm)}{k.rateChanges.map((c) => { const on = formatDateTR(c.fromDate, { day: 'numeric', month: 'short', year: 'numeric' }), r = formatRate(c.monthlyRatePpm); return t(`, ${on} itibarıyla ${r}`, `, mulai ${on}: ${r}`); }).join('')}</p> : null}
      <p className="small muted">{t('Faiz = eksi bakiyeli her günün anapara tutarı × o günün aylık faizi ÷ 30. Daha önce tahsil edilen faiz ve vergiye faiz işletilmez; yatan para önce bunları kapatır. KKDF ve BSMV faiz tutarı üzerinden alınır. Kayıt hesap kesim gününde tahmini olarak oluşur; geçmişe dönük bir hareket girerseniz tahmin yeniden hesaplanır. Bankanın tahsil ettiği tutarı girerek kesinleştirebilirsiniz.', 'Bunga = pokok setiap hari bersaldo minus × bunga bulanan hari itu ÷ 30. Bunga dan pajak yang sudah ditagih tidak dikenai bunga lagi; uang yang masuk melunasinya terlebih dahulu. KKDF dan BSMV dihitung dari jumlah bunga. Catatan dibuat sebagai perkiraan pada tanggal cetak tagihan; jika Anda memasukkan transaksi dengan tanggal lampau, perkiraan dihitung ulang. Anda dapat memastikannya dengan memasukkan jumlah yang ditagih bank.')}</p>
      <button className="btn block" disabled={!ok}>{t('Kaydet', 'Simpan')}</button>
    </form>
  );
}

function ScheduleTable({ terms, paidCount }: { terms: LoanTerms; paidCount: number }) {
  const s = loanSchedule(terms);
  return (
    <>
      <dl className="kv">
        <dt>{t('Taksit', 'Cicilan')}</dt><dd>{formatTRY(s.installmentMinor)}</dd>
        <dt>{t('Toplam faiz', 'Total bunga')}</dt><dd>{formatTRY(s.totalInterestMinor)}</dd>
        <dt>{t('Toplam KKDF + BSMV', 'Total KKDF + BSMV')}</dt><dd>{formatTRY(s.totalTaxMinor)}</dd>
        <dt>{t('Masraflar', 'Biaya')}</dt><dd>{formatTRY(s.feeMinor)}</dd>
        <dt><strong>{t('Toplam geri ödeme', 'Total pembayaran kembali')}</strong></dt><dd><strong>{formatTRY(s.totalPaidMinor)}</strong></dd>
      </dl>
      <details>
        <summary className="btn ghost small">{t(`Ödeme tablosunu göster (${s.rows.length} satır)`, `Tampilkan tabel pembayaran (${s.rows.length} baris)`)}</summary>
        <p className="small muted" style={{ margin: '8px 0' }}>{t('Her dönem: faiz = kalan anapara × dönem faizi; KKDF ve BSMV faizin üzerinden; anapara = taksit − faiz − vergiler. Son taksit kalan anaparayı tam kapatır. Tutarlar kuruşa yarım yukarı yuvarlanır.', 'Setiap periode: bunga = sisa pokok × bunga periode; KKDF dan BSMV dihitung dari bunga; pokok = cicilan − bunga − pajak. Cicilan terakhir melunasi sisa pokok sepenuhnya. Jumlah dibulatkan setengah ke atas ke kuruş.')}</p>
        <div className="table-scroll">
          <table className="schedule">
            <thead><tr><th>#</th><th>{t('Tarih', 'Tanggal')}</th><th>{t('Taksit', 'Cicilan')}</th><th>{t('Faiz', 'Bunga')}</th><th>KKDF</th><th>BSMV</th><th>{t('Anapara', 'Pokok')}</th><th>{t('Kalan', 'Sisa')}</th></tr></thead>
            <tbody>
              {s.rows.map((r) => (
                <tr key={r.n} style={r.n <= paidCount ? { opacity: 0.5 } : undefined}>
                  <td>{r.n}{r.n <= paidCount ? ' ✓' : ''}</td><td>{formatDateTR(r.date, { day: '2-digit', month: '2-digit', year: '2-digit' })}</td>
                  <td>{formatTRY(r.paymentMinor)}</td><td>{formatTRY(r.interestMinor)}</td><td>{formatTRY(r.kkdfMinor)}</td><td>{formatTRY(r.bsmvMinor)}</td><td>{formatTRY(r.principalMinor)}</td><td>{formatTRY(r.balanceAfterMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}

const planField = (a: Account) => (a.type === 'loan' ? 'loan' : 'installment');

/**
 * Saves a loan or installment plan: writes its schedule, cancels unpaid old-plan items, and books the difference to
 * the current debt (`disburse` replaces that correction for a freshly drawn loan). Returns the scheduled count.
 */
async function savePlan(a: Account, draft: Account, txns: Txn[], delta: number, seenPlan: string, seenRev: Timestamp | null, disburse?: ((b: WriteBatch) => void)[]): Promise<number> {
  const f = planField(a);
  const changedElsewhere = t('Bu borcun planı başka bir cihazda değişti; formu kapatıp yeniden açın.', 'Rencana utang ini berubah di perangkat lain; tutup lalu buka kembali formulir.');
  const posted = postedSchedulePrincipal(a.id, txns);
  const sched = debtScheduleTxns(draft);
  const keep = new Set(sched.map((t) => t.id));
  // Old plan items not in the new plan and not yet paid are cancelled, never silently deleted.
  const stale = txns.filter((t) => t.scheduleRef?.startsWith(`${a.id}#`) && t.status === 'scheduled' && !keep.has(t.id));
  // already-posted or user-edited installments are left untouched
  const writes = sched.filter((t) => { const ex = txns.find((x) => x.id === t.id); return !ex || (ex.status === 'scheduled' && !ex.manual); })
    .filter((t) => !posted.has(Number(t.id.split('_').pop())));
  const ops: ((b: WriteBatch) => void)[] = [
    (b) => b.update(doc(db, 'accounts', a.id), { [f]: draft[f], updatedAt: serverTimestamp() }),
    ...stale.map((t) => (b: WriteBatch) => b.update(doc(db, 'transactions', t.id), { status: 'cancelled', updatedAt: serverTimestamp() })),
    ...writes.map((t) => (b: WriteBatch) => b.set(doc(db, 'transactions', t.id), { ...stripId(t), createdAt: serverTimestamp() })),
  ];
  // Every installment this save cancels or writes, with how this device saw it (undefined = absent): one missing
  // from this cache but posted elsewhere is read too and never overwritten.
  // Old-plan installments missing from this cache are read too: if one exists, this device hasn't loaded the
  // plan fully and the save is refused instead of leaving it scheduled.
  const unseenOld = Array.from({ length: a[f]?.termCount ?? 0 }, (_, i) => scheduleTxnId(a.id, i + 1))
    .filter((id) => !keep.has(id) && !txns.some((x) => x.id === id));
  const touched: [string, Txn | undefined][] = [
    ...stale.map((t): [string, Txn] => [t.id, t]),
    ...writes.map((t): [string, Txn | undefined] => [t.id, txns.find((x) => x.id === t.id)]),
    ...unseenOld.map((id): [string, undefined] => [id, undefined]),
  ];
  if (delta !== 0) ops.push(...(disburse ?? [(b: WriteBatch) => b.set(doc(db, 'transactions', newId('transactions')), { ownerUid: a.ownerUid, familyId: a.familyId, share: 'private', kind: 'adjustment', status: 'posted', date: todayTR(), accountId: a.id, amountMinor: delta, note: 'Ödeme planına göre borç düzeltmesi', createdAt: serverTimestamp() })]));
  // A correction is recomputed from the server's ledger, at the revision this form was opened with: a cache
  // that hasn't caught up (e.g. right after reconnecting) can't produce a wrong one.
  if (delta !== 0) {
    const s = await serverPlanDelta(db, a, draft, todayTR());
    if (!sameRev(s.rev, seenRev)) throw new Error(changedElsewhere);
    if (s.delta !== delta) throw new Error(t('Bu borcun hareketleri bu cihazda henüz güncel değil; birkaç saniye sonra formu yeniden açın.', 'Transaksi utang ini belum terbaru di perangkat ini; buka kembali formulir beberapa detik lagi.'));
  }
  // One transaction: all or nothing (an offline or interrupted save writes nothing), and only if the plan and
  // every touched installment are still as this device saw them — a second disbursement or undoing a payment
  // made on another device is refused.
  await commitIfFresh([`accounts/${a.id}`, ...touched.map(([id]) => `transactions/${id}`)], ([acc, ...rest]) => {
    const rev = (acc.data()?.updatedAt as Timestamp | undefined) ?? null;
    if (stableJson(acc.data()?.[f]) !== seenPlan || !sameRev(rev, seenRev)) return changedElsewhere;
    const changed = rest.some((s, i) => {
      const seen = touched[i][1];
      return s.exists() !== Boolean(seen) || (seen && (s.data()?.status !== seen.status || Boolean(s.data()?.manual) !== Boolean(seen.manual)));
    });
    return changed ? t('Bazı taksitler siz düzenlerken ödendi veya değişti; formu kapatıp yeniden açın.', 'Beberapa cicilan dibayar atau berubah saat Anda mengedit; tutup lalu buka kembali formulir.') : null;
  }, ops);
  return sched.length;
}

function InstallmentForm({ a, balance, liquid, txns, onDone }: { a: Account; balance: number; liquid: Account[]; txns: Txn[]; onDone: () => void }) {
  const toast = useToast();
  const p = a.installment;
  const [total, setTotal] = useState<number | null>(p?.totalMinor ?? (balance < 0 ? -balance : null));
  const [amount, setAmount] = useState<number | null>(p?.installmentMinor ?? null);
  const [term, setTerm] = useState(String(p?.termCount ?? ''));
  const [paid, setPaid] = useState(String(p?.paidCount ?? 0));
  const [first, setFirst] = useState(p?.firstPaymentDate ?? todayTR());
  const [payFrom, setPayFrom] = useState(p?.payFromAccountId ?? liquid[0]?.id ?? '');
  const [seenPlan] = useState(() => stableJson(a.installment));
  const [seenRev] = useState(() => (a as Account & { updatedAt?: Timestamp | null }).updatedAt ?? null);
  const [busy, setBusy] = useState(false);

  const plan = { firstPaymentDate: first, totalMinor: total ?? 0, termCount: Number(term), installmentMinor: amount ?? 0, paidCount: Number(paid || 0) };
  const errs = validateInstallment(plan);
  if (!isValidDate(first)) errs.push(t('İlk taksit tarihi geçersiz.', 'Tanggal cicilan pertama tidak valid.'));
  // A paid installment must stay in the plan: dropping it would restore the debt it repaid (same rule as loans).
  const lastPaid = Math.max(0, ...postedSchedulePrincipal(a.id, txns).keys());
  if (lastPaid > plan.termCount) errs.push(t(`${lastPaid}. taksit ödendi; vade ${lastPaid} taksitten kısa olamaz.`, `Cicilan ke-${lastPaid} sudah dibayar; tenor tidak boleh kurang dari ${lastPaid} cicilan.`));
  if (!liquid.some((x) => x.id === payFrom)) errs.push(t('Taksitlerin ödeneceği hesabı seçin.', 'Pilih akun untuk membayar cicilan.'));
  const draft: Account | null = errs.length ? null : { ...a, installment: { ...plan, payFromAccountId: payFrom } };
  const delta = draft ? planBalanceDelta(balance, draft, postedSchedulePrincipal(a.id, txns, todayTR())) : 0;
  const rows = draft ? installmentSchedule(plan).rows : [];

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    try {
      const n = await savePlan(a, draft, txns, delta, seenPlan, seenRev);
      toast(t(`Taksit planı kaydedildi: ${n} taksit planlandı.`, `Rencana cicilan disimpan: ${n} cicilan dijadwalkan.`));
      onDone();
    } catch (err) { toast(errorText(err)); setBusy(false); }
  }

  return (
    <form onSubmit={save} noValidate>
      <div className="two">
        <Field label={t('Toplam borç', 'Total utang')} hint={t('Alışverişin taksitli toplamı.', 'Total belanja dengan cicilan.')}>{(id) => <AmountInput id={id} value={total} onChange={setTotal} />}</Field>
        <Field label={t('Aylık taksit tutarı', 'Nominal cicilan bulanan')} hint={t('Son taksit kalan kuruşları kapatır.', 'Cicilan terakhir menutup sisanya.')}>{(id) => <AmountInput id={id} value={amount} onChange={setAmount} />}</Field>
      </div>
      <div className="two">
        <Field label={t('Taksit sayısı', 'Jumlah cicilan')}>{(id) => <input id={id} inputMode="numeric" value={term} onChange={(e) => setTerm(e.target.value.replace(/\D/g, ''))} />}</Field>
        <Field label={t('Ödenmiş taksit', 'Cicilan terbayar')}>{(id) => <input id={id} inputMode="numeric" value={paid} onChange={(e) => setPaid(e.target.value.replace(/\D/g, ''))} />}</Field>
      </div>
      <div className="two">
        <Field label={t('İlk taksit tarihi', 'Tanggal cicilan pertama')}>{(id) => <input id={id} type="date" value={first} onChange={(e) => setFirst(e.target.value)} />}</Field>
        <Field label={t('Taksitler hangi hesaptan', 'Cicilan dibayar dari akun')}>{(id) => <select id={id} value={payFrom} onChange={(e) => setPayFrom(e.target.value)}><option value="">{t('Seçin', 'Pilih')}</option>{liquid.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>
      </div>
      {errs.length > 0 && term !== '' && amount !== null && <Notice tone="warn">{tMsg(errs[0])}</Notice>}
      {draft && <p className="small muted">{t(`Kalan ${rows.length} taksit her ay`, `Sisa ${rows.length} cicilan setiap bulan`)} {formatDateTR(rows[0]?.date ?? first, { day: 'numeric' })}. {t('günü planlanır; toplam', 'dijadwalkan; total')} <Money minor={-sumMinor(rows.map((r) => r.paymentMinor))} />.</p>}
      {draft && delta !== 0 && (
        <Notice tone="warn">
          <p>{t('Plana göre kalan borç', 'Sisa utang menurut rencana')} <Money minor={balance + delta} />, {t('hesapta görünen borç', 'utang yang tampak di akun')} <Money minor={balance} />. {t(`Kaydedince borcu ${formatTRY(Math.abs(delta))} ${delta < 0 ? 'artıran' : 'azaltan'} bir düzeltme kaydı eklenir (gelir/gider sayılmaz).`, `Saat disimpan, catatan koreksi yang ${delta < 0 ? 'menambah' : 'mengurangi'} utang sebesar ${formatTRY(Math.abs(delta))} ditambahkan (bukan pemasukan/pengeluaran).`)}</p>
        </Notice>
      )}
      <button className="btn block" disabled={!draft || busy}>{t('Taksit planını kaydet', 'Simpan rencana cicilan')}</button>
    </form>
  );
}

function LoanForm({ a, balance, liquid, txns, onDone }: { a: Account; balance: number; liquid: Account[]; txns: Txn[]; onDone: () => void }) {
  const toast = useToast();
  const l = a.loan;
  const d = RATE_DEFAULTS;
  const [principal, setPrincipal] = useState<number | null>(l?.principalMinor ?? (balance < 0 ? -balance : null));
  const [rate, setRate] = useState(l ? pct(l.monthlyRatePpm) : '');
  const [term, setTerm] = useState(String(l?.termCount ?? 12));
  const [freq, setFreq] = useState<1 | 3>(l?.frequencyMonths ?? 1);
  const [kkdf, setKkdf] = useState(pct(l?.kkdfPpm ?? d.kkdfConsumer.ppm));
  const [bsmv, setBsmv] = useState(pct(l?.bsmvPpm ?? d.bsmvConsumer.ppm));
  const [first, setFirst] = useState(l?.firstPaymentDate ?? todayTR());
  const [paid, setPaid] = useState(String(l?.paidCount ?? 0));
  const [fee, setFee] = useState<number | null>(l?.feeMinor ?? 0);
  const [payFrom, setPayFrom] = useState(l?.payFromAccountId ?? liquid[0]?.id ?? '');
  const [rateType, setRateType] = useState<'fixed' | 'variable'>(l?.rateType ?? 'fixed');
  const [chFrom, setChFrom] = useState(String(l?.rateChanges?.[0]?.fromPeriod ?? ''));
  const [chRate, setChRate] = useState(l?.rateChanges?.[0] ? pct(l.rateChanges[0].monthlyRatePpm) : '');
  const [fix, setFix] = useState<'adjust' | 'disburse'>(balance === 0 ? 'disburse' : 'adjust');
  // The plan this form was opened on: saving over a plan another device changed meanwhile is refused.
  const [seenLoan] = useState(() => stableJson(a.loan));
  // Every plan save stamps the account's updatedAt — also one with unchanged terms — so a second save from a form
  // opened before it (e.g. the same debt correction on two devices) is refused too.
  const [seenRev] = useState(() => (a as Account & { updatedAt?: Timestamp | null }).updatedAt ?? null);
  const [busy, setBusy] = useState(false);

  const r = parseRatePercent(rate), kk = parseRatePercent(kkdf), bs = parseRatePercent(bsmv), cr = parseRatePercent(chRate);
  const terms: LoanTerms | null = principal && r !== null && kk !== null && bs !== null && isValidDate(first) ? {
    principalMinor: principal, monthlyRatePpm: r, termCount: Number(term), frequencyMonths: freq, kkdfPpm: kk, bsmvPpm: bs, firstPaymentDate: first, feeMinor: fee ?? 0,
    rateType, rateChanges: rateType === 'variable' && Number(chFrom) >= 2 && cr !== null ? [{ fromPeriod: Number(chFrom), monthlyRatePpm: cr }] : [],
  } : null;
  const paidCount = Number(paid || 0);
  const errs = terms ? validateLoan(terms) : [t('Tüm alanları doldurun.', 'Isi semua kolom.')];
  if (terms && (paidCount < 0 || paidCount > terms.termCount)) errs.push(t('Ödenmiş taksit sayısı vadeyi aşamaz.', 'Jumlah cicilan yang sudah dibayar tidak boleh melebihi tenor.'));
  // A paid installment must stay in the plan: dropping it would restore the principal it repaid.
  const lastPaid = Math.max(0, ...postedSchedulePrincipal(a.id, txns).keys());
  if (terms && lastPaid > terms.termCount) errs.push(t(`${lastPaid}. taksit ödendi; vade ${lastPaid} taksitten kısa olamaz.`, `Cicilan ke-${lastPaid} sudah dibayar; tenor tidak boleh kurang dari ${lastPaid} cicilan.`));
  if (!liquid.some((x) => x.id === payFrom)) errs.push(t('Taksitlerin ödeneceği hesabı seçin.', 'Pilih akun untuk membayar cicilan.'));
  // A plan whose totals leave the exact-integer range is refused here, before anything is shown or saved.
  if (terms && !errs.length) { try { loanSchedule(terms); } catch (e) { errs.push((e as Error).message); } }
  const draft: Account | null = terms && !errs.length ? { ...a, loan: { ...terms, paidCount, payFromAccountId: payFrom } } : null;
  // Installments already posted from an earlier plan count as paid, so re-saving never restores repaid debt.
  // Posted installments are never regenerated, whatever their date; but only those dated up to today count as
  // paid against today's balance — a payment dated tomorrow is in neither yet.
  const posted = postedSchedulePrincipal(a.id, txns);
  const delta = draft ? planBalanceDelta(balance, draft, postedSchedulePrincipal(a.id, txns, todayTR())) : 0;
  const canDisburse = balance === 0 && paidCount === 0 && posted.size === 0;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    const own = { ownerUid: a.ownerUid, familyId: a.familyId };
    const disburse = delta !== 0 && fix === 'disburse' && canDisburse ? [
      (b: WriteBatch) => b.set(doc(db, 'transactions', newId('transactions')), { ...own, share: 'private', kind: 'transfer', status: 'posted', date: todayTR(), accountId: a.id, toAccountId: payFrom, amountMinor: principal!, note: 'Kredi kullanımı', createdAt: serverTimestamp() }),
      ...(fee ? [(b: WriteBatch) => b.set(doc(db, 'transactions', newId('transactions')), { ...own, share: 'private', kind: 'expense', status: 'posted', date: todayTR(), accountId: payFrom, amountMinor: fee, category: 'Faiz ve vergi', note: 'Kredi masrafı', createdAt: serverTimestamp() })] : []),
    ] : undefined;
    setBusy(true);
    try {
      const n = await savePlan(a, draft, txns, delta, seenLoan, seenRev, disburse);
      toast(t(`Ödeme planı kaydedildi: ${n} taksit planlandı.`, `Rencana pembayaran disimpan: ${n} cicilan dijadwalkan.`));
      onDone();
    } catch (err) { toast(errorText(err)); setBusy(false); }
  }

  return (
    <form onSubmit={save} noValidate>
      <div className="two">
        <Field label={t('Çekilen anapara', 'Pokok pinjaman')}>{(id) => <AmountInput id={id} value={principal} onChange={setPrincipal} />}</Field>
        <Field label={t('Aylık faiz (%)', 'Bunga bulanan (%)')} hint={t('Vergiler hariç akdi faiz.', 'Bunga kontrak tanpa pajak.')}>{(id) => <input id={id} inputMode="decimal" value={rate} placeholder="3,25" onChange={(e) => setRate(e.target.value)} />}</Field>
      </div>
      <div className="two">
        <Field label={t('Taksit sayısı', 'Jumlah cicilan')}>{(id) => <input id={id} inputMode="numeric" value={term} onChange={(e) => setTerm(e.target.value.replace(/\D/g, ''))} />}</Field>
        <Field label={t('Ödeme sıklığı', 'Frekuensi pembayaran')}>{(id) => <select id={id} value={freq} onChange={(e) => setFreq(Number(e.target.value) as 1 | 3)}><option value={1}>{t('Aylık', 'Bulanan')}</option><option value={3}>{t('3 ayda bir', 'Setiap 3 bulan')}</option></select>}</Field>
      </div>
      <div className="two">
        <Field label="KKDF (%)">{(id) => <input id={id} inputMode="decimal" value={kkdf} onChange={(e) => setKkdf(e.target.value)} />}</Field>
        <Field label="BSMV (%)">{(id) => <input id={id} inputMode="decimal" value={bsmv} onChange={(e) => setBsmv(e.target.value)} />}</Field>
      </div>
      <p className="small muted">{t('Varsayılan vergiler:', 'Pajak bawaan:')} {d.kkdfConsumer.note} {d.bsmvConsumer.note} {t('Konut kredisinde ikisini de 0 yapın.', 'Untuk KPR, isi keduanya dengan 0.')}</p>
      <div className="two">
        <Field label={t('İlk taksit tarihi', 'Tanggal cicilan pertama')}>{(id) => <input id={id} type="date" value={first} onChange={(e) => setFirst(e.target.value)} />}</Field>
        <Field label={t('Ödenmiş taksit', 'Cicilan yang sudah dibayar')}>{(id) => <input id={id} inputMode="numeric" value={paid} onChange={(e) => setPaid(e.target.value.replace(/\D/g, ''))} />}</Field>
      </div>
      <div className="two">
        <Field label={t('Masraf (tahsis ücreti vb.)', 'Biaya (biaya provisi dll.)')}>{(id) => <AmountInput id={id} value={fee} onChange={setFee} />}</Field>
        <Field label={t('Taksitler hangi hesaptan', 'Cicilan dibayar dari akun')}>{(id) => <select id={id} value={payFrom} onChange={(e) => setPayFrom(e.target.value)}><option value="">{t('Seçin', 'Pilih')}</option>{liquid.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</Field>
      </div>
      <Segmented label={t('Faiz türü', 'Jenis bunga')} value={rateType} onChange={setRateType} options={[['fixed', t('Sabit faiz', 'Bunga tetap')], ['variable', t('Değişken faiz', 'Bunga mengambang')]]} />
      {rateType === 'variable' && (
        <div className="two">
          <Field label={t('Faizin değiştiği taksit no', 'No. cicilan saat bunga berubah')}>{(id) => <input id={id} inputMode="numeric" value={chFrom} onChange={(e) => setChFrom(e.target.value.replace(/\D/g, ''))} />}</Field>
          <Field label={t('Yeni aylık faiz (%)', 'Bunga bulanan baru (%)')}>{(id) => <input id={id} inputMode="decimal" value={chRate} onChange={(e) => setChRate(e.target.value)} />}</Field>
        </div>
      )}
      {errs.length > 0 && terms && <Notice tone="warn">{tMsg(errs[0])}</Notice>}
      {draft && <ScheduleTable terms={draft.loan!} paidCount={paidCount} />}
      {draft && delta !== 0 && (
        <Notice tone="warn">
          <p>{t('Plana göre kalan borç', 'Sisa utang menurut rencana')} <Money minor={balance + delta} />, {t('hesapta görünen borç', 'utang yang tampak di akun')} <Money minor={balance} />. {t('Aynı borç iki kez sayılmaz; yalnızca fark işlenir:', 'Utang yang sama tidak dihitung dua kali; hanya selisihnya yang dicatat:')}</p>
          {canDisburse && <label className="check"><input type="radio" name="fix" checked={fix === 'disburse'} onChange={() => setFix('disburse')} /><span>{t(`Kredi yeni çekildi; ${formatTRY(principal ?? 0)} ${liquid.find((x) => x.id === payFrom)?.name ?? 'seçilen hesaba'} yattı (transfer, gelir sayılmaz)`, `Pinjaman baru diambil; ${formatTRY(principal ?? 0)} masuk ke ${liquid.find((x) => x.id === payFrom)?.name ?? 'akun yang dipilih'} (transfer, bukan pemasukan)`)}</span></label>}
          <label className="check"><input type="radio" name="fix" checked={fix === 'adjust' || !canDisburse} onChange={() => setFix('adjust')} /><span>{t(`Borcu plana göre ${formatTRY(Math.abs(delta))} ${delta < 0 ? 'artıran' : 'azaltan'} düzeltme kaydı ekle (gelir/gider sayılmaz)`, `Tambahkan catatan koreksi yang ${delta < 0 ? 'menambah' : 'mengurangi'} utang sebesar ${formatTRY(Math.abs(delta))} sesuai rencana (bukan pemasukan/pengeluaran)`)}</span></label>
        </Notice>
      )}
      <button className="btn block" disabled={!draft || busy}>{t('Ödeme planını kaydet', 'Simpan rencana pembayaran')}</button>
    </form>
  );
}

function AccountDetail({ a, onClose }: { a: Mine<Account>; onClose: () => void }) {
  const { myBalances, accounts, txns, profile, user } = useData();
  const toast = useToast();
  const [mode, setMode] = useState<'view' | 'kmh' | 'loan' | 'opening'>('view');
  const bal = myBalances.get(a.id) ?? 0;
  const liquid = accounts.items.filter((x) => x.mine && LIQUID.includes(x.type) && !x.archived);
  const myTxns = txns.items.filter((t) => t.mine);
  const used = myTxns.some((t) => t.accountId === a.id || t.toAccountId === a.id);
  const upcoming = myTxns.filter((t) => t.toAccountId === a.id && t.kind === 'debt_payment' && t.status === 'scheduled').sort((x, y) => x.date.localeCompare(y.date));
  // A payment plan sets a loan's balance itself, so only plain accounts get a hand-editable opening.
  const canFixOpening = !a.loan && !a.installment;
  const isDebt = !LIQUID.includes(a.type);
  const opening = myTxns.find((t) => t.kind === 'opening' && t.accountId === a.id);
  const [openingInput, setOpeningInput] = useState<number | null>(opening ? (isDebt ? -opening.amountMinor : opening.amountMinor) : 0);

  function saveOpening(e: React.FormEvent) {
    e.preventDefault();
    if (openingInput === null || !user) return;
    const amountMinor = isDebt ? -Math.abs(openingInput) : openingInput;
    if (opening) writeTxn(accounts.items, opening.id, 'update', { amountMinor }, opening, toast);
    else if (amountMinor !== 0) {
      // no opening yet (it was entered as 0): date it before the account's first movement so history stays in order
      const first = myTxns.filter((t) => t.accountId === a.id || t.toAccountId === a.id).map((t) => t.date).sort()[0];
      const date = first && first < todayTR() ? first : todayTR();
      writeTxn(accounts.items, newId('transactions'), 'set', { ...ownerFields(user.uid, profile?.familyId), kind: 'opening', status: 'posted', date, accountId: a.id, amountMinor, note: 'Açılış bakiyesi', createdAt: serverTimestamp() }, undefined, toast);
    }
    toast(t('Açılış bakiyesi düzeltildi.', 'Saldo awal diperbaiki.'));
    setMode('view');
  }

  return (
    <Sheet title={a.name} onClose={onClose} wide={mode === 'loan'}>
      {mode === 'view' && (
        <>
          <p style={{ fontSize: '2rem', fontWeight: 700 }}><Money minor={bal} /></p>
          <dl className="kv">
            <dt>{t('Tür', 'Jenis')}</dt><dd>{accountLabel(a.type)}</dd>
            {a.limitMinor ? <><dt>{t('Limit (paraya eklenmez)', 'Limit (tidak ditambahkan ke uang)')}</dt><dd>{formatTRY(a.limitMinor)}</dd></> : null}
            {a.kmh && <><dt>{t('KMH faizi', 'Bunga KMH')}</dt><dd>{formatRate(a.kmh.monthlyRatePpm)} {t('/ ay · kesim', '/ bulan · cetak tagihan')} {a.kmh.statementDay}</dd><dt>{t('Oran kaynağı', 'Sumber suku bunga')}</dt><dd className="small">{a.kmh.source.label}, {formatDateTR(a.kmh.source.effectiveFrom)}</dd></>}
            {a.loan && <><dt>{t('Kredi faizi', 'Bunga pinjaman')}</dt><dd>{t(`${formatRate(a.loan.monthlyRatePpm)} / ay, ${a.loan.termCount} taksit`, `${formatRate(a.loan.monthlyRatePpm)} / bulan, ${a.loan.termCount} cicilan`)}</dd></>}
            {a.installment && <><dt>{t('Taksit', 'Cicilan')}</dt><dd>{formatTRY(a.installment.installmentMinor)} × {a.installment.termCount}</dd></>}
            {upcoming[0] && <><dt>{t('Sıradaki ödeme', 'Pembayaran berikutnya')}</dt><dd>{formatDateTR(upcoming[0].date, { day: 'numeric', month: 'short' })} · {formatTRY(upcoming[0].amountMinor)}</dd><dt>{t('Kalan planlı ödeme', 'Sisa pembayaran terjadwal')}</dt><dd>{upcoming.length}</dd></>}
          </dl>
          {a.loan && <ScheduleTable terms={a.loan} paidCount={a.loan.paidCount} />}
          <div className="btn-row">
            {canFixOpening && <button className="btn secondary" onClick={() => setMode('opening')}>{t('Açılış bakiyesini düzelt', 'Perbaiki saldo awal')}</button>}
            {a.type === 'bank' && <button className="btn secondary" onClick={() => setMode('kmh')}>{a.kmh ? t('KMH koşullarını düzenle', 'Ubah ketentuan KMH') : t('KMH (ek hesap) ekle', 'Tambah KMH (cerukan)')}</button>}
            {(a.type === 'loan' || a.type === 'installment') && <button className="btn secondary" onClick={() => setMode('loan')}>{a.loan || a.installment ? t('Ödeme planını düzenle', 'Ubah rencana pembayaran') : t('Ödeme planı ekle', 'Tambah rencana pembayaran')}</button>}
            {used
              ? <button className="btn danger" onClick={() => { patch('accounts', a.id, { archived: !a.archived }, toast); onClose(); }}>{a.archived ? t('Arşivden çıkar', 'Keluarkan dari arsip') : t('Arşivle', 'Arsipkan')}</button>
              : <button className="btn danger" onClick={() => { if (confirm(t(`${a.name} silinsin mi?`, `Hapus ${a.name}?`))) { deleteDoc(doc(db, 'accounts', a.id)).catch((e) => toast(errorText(e))); onClose(); } }}>{t('Sil', 'Hapus')}</button>}
          </div>
        </>
      )}
      {mode === 'opening' && (
        <form onSubmit={saveOpening}>
          <Field label={isDebt ? t('Hesabı eklediğiniz günkü borç', 'Utang pada hari akun ditambahkan') : t('Hesabı eklediğiniz günkü bakiye', 'Saldo pada hari akun ditambahkan')}
            hint={a.type === 'bank' ? t('KMH kullanılıyorsa eksi yazın.', 'Jika KMH (cerukan) sedang dipakai, tulis nilai minus.') : undefined}>
            {(id) => <AmountInput id={id} value={openingInput} onChange={setOpeningInput} allowNegative={!isDebt} required autoFocus />}
          </Field>
          <p className="small muted">{t('Yalnızca açılış kaydı değişir; sonradan girdiğiniz hareketler aynen kalır ve bakiye ona göre yeniden hesaplanır.', 'Hanya catatan saldo awal yang berubah; transaksi yang Anda masukkan kemudian tetap sama dan saldo dihitung ulang.')}</p>
          <div className="btn-row">
            <button className="btn">{t('Kaydet', 'Simpan')}</button>
            <button type="button" className="btn secondary" onClick={() => setMode('view')}>{t('Vazgeç', 'Batal')}</button>
          </div>
        </form>
      )}
      {mode === 'kmh' && <KmhForm a={a} onDone={onClose} />}
      {mode === 'loan' && (a.type === 'installment'
        ? <InstallmentForm a={a} balance={bal} liquid={liquid} txns={myTxns} onDone={onClose} />
        : <LoanForm a={a} balance={bal} liquid={liquid} txns={myTxns} onDone={onClose} />)}
    </Sheet>
  );
}

export function Debts() {
  const { accounts, myBalances } = useData();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Mine<Account> | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const mine = useMemo(() => accounts.items.filter((a) => a.mine && (showArchived || !a.archived)), [accounts.items, showArchived]);
  const groups: [string, AccountType[]][] = [[t('Nakit ve banka', 'Tunai dan bank'), ['cash', 'bank']], [t('Kredi kartları', 'Kartu kredit'), ['credit_card']], [t('Krediler ve taksitler', 'Pinjaman dan cicilan'), ['loan', 'installment']]];
  const totalDebt = sumMinor(mine.map((a) => Math.max(0, -(myBalances.get(a.id) ?? 0)))); // exact or rejected

  return (
    <>
      <div className="group-head" style={{ padding: 0 }}>
        <p className="muted">{t('Toplam borç', 'Total utang')} <Money minor={-totalDebt} /></p>
        <button className="btn small" onClick={() => setAdding(true)}>{t('Hesap ekle', 'Tambah akun')}</button>
      </div>
      {mine.length === 0 && <Empty title={t('Henüz hesap yok', 'Belum ada akun')}><button className="btn" onClick={() => setAdding(true)}>{t('Hesap ekle', 'Tambah akun')}</button></Empty>}
      {groups.map(([title, types]) => {
        const items = mine.filter((a) => types.includes(a.type));
        if (!items.length) return null;
        return (
          <section key={title} aria-label={title}>
            <p className="month-label">{title}</p>
            <ul className="rows">{items.map((a) => <AccountRow key={a.id} a={a} minor={myBalances.get(a.id) ?? 0} onClick={() => setOpen(a)} />)}</ul>
          </section>
        );
      })}
      <button className="btn ghost small" onClick={() => setShowArchived((v) => !v)}>{showArchived ? t('Arşivlenenleri gizle', 'Sembunyikan yang diarsipkan') : t('Arşivlenenleri göster', 'Tampilkan yang diarsipkan')}</button>
      {adding && <AddAccount onClose={() => setAdding(false)} />}
      {/* the live record, not the one clicked: a just-added account gets its server revision once saved */}
      {open && <AccountDetail a={accounts.items.find((x) => x.id === open.id) ?? open} onClose={() => setOpen(null)} />}
    </>
  );
}
