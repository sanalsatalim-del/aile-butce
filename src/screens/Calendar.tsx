import { useMemo, useState } from 'react';
import { useData, useMine } from '../data';
import { totals } from '../lib/ledger';
import { addDays, addMonths, diffDays, formatDateTR, formatMonthTR, monthKey, todayTR } from '../lib/dates';
import { monthItems, type CalItem } from '../lib/insights';
import { sumMinor } from '../lib/money';
import { Icon, Money } from '../ui';
import { TxnDetail, TxnForm } from './Transactions';
import { catLabel, t } from '../i18n';

// Takvim: a month at a glance (marks under the days that have records), the picked day in full, and the next three weeks.

type Sort = 'in' | 'out' | 'between';
const sortOf = (x: CalItem): Sort => (x.kind === 'income' ? 'in' : ['transfer', 'opening', 'adjustment'].includes(x.kind) ? 'between' : 'out');
const sortName = (s: Sort) => (s === 'in' ? t('Gelir', 'Pemasukan') : s === 'out' ? t('Gider ve ödeme', 'Pengeluaran dan pembayaran') : t('Transfer', 'Transfer'));
const SORTS: Sort[] = ['in', 'out', 'between'];
const AHEAD = 21; // days listed under "Yaklaşanlar"

function Entry({ x, withDate, onOpen }: { x: CalItem; withDate?: boolean; onOpen?: () => void }) {
  const inside = (
    <>
      <span className="title">{catLabel(x.label)}</span>
      <span className="meta">
        {withDate && formatDateTR(x.date, { day: 'numeric', month: 'long', weekday: 'short' })}
        {x.state === 'overdue' ? <span className="tag warn">{t('Gecikmiş', 'Terlambat')}</span> : x.state === 'posted' ? <span className="tag done">{t('Gerçekleşti', 'Terealisasi')}</span> : !withDate && <span className="tag">{t('Planlı', 'Terjadwal')}</span>}
        {!x.txn && !withDate && <span className="tag">{t('Tekrarlayan, henüz oluşmadı', 'Berulang, belum dibuat')}</span>}
      </span>
      <span className="amount"><Money minor={x.amountMinor} sign={x.kind === 'income' ? 'always' : undefined} /></span>
    </>
  );
  return onOpen ? <li><button type="button" className="row" onClick={onOpen}>{inside}</button></li> : <li className="row">{inside}</li>;
}

export function Calendar() {
  const { accounts } = useData();
  const { txns, recs } = useMine();
  const today = todayTR();
  const [day, setDay] = useState(today); // its month is the one shown
  const [only, setOnly] = useState<Sort | ''>('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const month = monthKey(day), start = `${month}-01`;
  const length = diffDays(start, addMonths(start, 1));
  const blank = (new Date(`${start}T12:00:00Z`).getUTCDay() || 7) - 1; // empty places before the 1st, weeks start on Monday
  const inMonth = useMemo(() => monthItems(txns, recs, month, today), [txns, recs, month, today]);
  const coming = useMemo(() => {
    const until = addDays(today, AHEAD);
    return [...new Set([monthKey(today), monthKey(until)])].flatMap((m) => monthItems(txns, recs, m, today)).filter((x) => x.state === 'planned' && x.date <= until);
  }, [txns, recs, today]);
  const wanted = (x: CalItem) => !only || sortOf(x) === only;

  const done = totals(txns, start, addDays(start, length - 1));
  const waiting = inMonth.filter((x) => x.state !== 'posted' && x.kind !== 'transfer').map((x) => x.amountMinor);
  const ofDay = inMonth.filter((x) => x.date === day && wanted(x));
  const next = coming.filter(wanted);
  const chosen = txns.find((x) => x.id === open);
  const turn = (by: number) => { const to = addMonths(start, by); setDay(monthKey(to) === monthKey(today) ? today : to); };
  const longDay = formatDateTR(day, { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div className="dash">
      <section className="card" aria-labelledby="month-name">
        <div className="month-turn">
          <button type="button" className="icon-btn" onClick={() => turn(-1)} aria-label={t('Önceki ay', 'Bulan sebelumnya')}><Icon name="chevronLeft" /></button>
          <h2 id="month-name" aria-live="polite">{formatMonthTR(month)}</h2>
          <button type="button" className="icon-btn" onClick={() => turn(1)} aria-label={t('Sonraki ay', 'Bulan berikutnya')}><Icon name="chevronRight" /></button>
        </div>
        <div className="month-days" role="group" aria-labelledby="month-name">
          {t('Pt Sa Ça Pe Cu Ct Pz', 'Sn Sl Rb Km Jm Sb Mg').split(' ').map((w) => <small key={w} aria-hidden="true">{w}</small>)}
          {Array.from({ length }, (_, n) => {
            const date = addDays(start, n);
            const here = inMonth.filter((x) => x.date === date && wanted(x));
            return (
              <button key={date} type="button" style={n === 0 ? { gridColumnStart: blank + 1 } : undefined} aria-pressed={date === day} aria-current={date === today ? 'date' : undefined} onClick={() => setDay(date)}
                aria-label={`${formatDateTR(date, { weekday: 'long', day: 'numeric', month: 'long' })}${here.length ? t(`, ${here.length} kayıt`, `, ${here.length} catatan`) : ''}${here.some((x) => x.state === 'overdue') ? t(', gecikmiş var', ', ada yang terlambat') : ''}`}>
                {n + 1}
                <span>{SORTS.filter((s) => here.some((x) => sortOf(x) === s)).map((s) => <i key={s} className={s} />)}</span>
              </button>
            );
          })}
        </div>
        <label className="marks-key">
          <span className="marks">{SORTS.map((s) => <span key={s}><i className={s} />{sortName(s)}</span>)}</span>
          <select className="pill-select" aria-label={t('Gösterilen türler', 'Jenis yang ditampilkan')} value={only} onChange={(e) => setOnly(e.target.value as Sort | '')}>
            <option value="">{t('Hepsi', 'Semua')}</option>
            {SORTS.map((s) => <option key={s} value={s}>{sortName(s)}</option>)}
          </select>
        </label>
        {month !== monthKey(today) && <button type="button" className="btn small secondary" onClick={() => setDay(today)}>{t('Bugüne dön', 'Kembali ke hari ini')}</button>}
      </section>

      <section className="card" aria-labelledby="day-name">
        <div className="card-head">
          <h2 id="day-name">{longDay}</h2>
          <button type="button" className="btn small" onClick={() => setAdding(true)} aria-label={t('Bu güne kayıt ekle', 'Tambah catatan ke hari ini')}>{t('Ekle', 'Tambah')}</button>
        </div>
        {ofDay.length ? <ul className="rows">{ofDay.map((x) => <Entry key={x.id} x={x} onOpen={x.txn && (() => setOpen(x.id))} />)}</ul> : <p className="small muted">{t('Bu gün için kayıt yok.', 'Tidak ada catatan untuk hari ini.')}</p>}
      </section>

      <section className="card" aria-labelledby="month-sum">
        <div className="card-head"><h2 id="month-sum">{t(`${formatMonthTR(month)} özeti`, `Ringkasan ${formatMonthTR(month)}`)}</h2></div>
        <dl className="kv">
          <dt>{t('Gerçekleşen gelir', 'Pemasukan terealisasi')}</dt><dd><Money minor={done.incomeMinor} sign="always" /></dd>
          <dt>{t('Gerçekleşen gider', 'Pengeluaran terealisasi')}</dt><dd><Money minor={-done.expenseMinor} /></dd>
          <dt>{t('Planlı giriş', 'Pemasukan terjadwal')}</dt><dd><Money minor={sumMinor(waiting.filter((v) => v > 0))} /></dd>
          <dt>{t('Planlı çıkış', 'Pengeluaran terjadwal')}</dt><dd><Money minor={sumMinor(waiting.filter((v) => v < 0))} /></dd>
        </dl>
        <p className="card-foot">{t('Planlı tutarlar transferler hariç, tam ödeme tutarıyla.', 'Jumlah terjadwal tanpa transfer, dengan jumlah pembayaran penuh.')}</p>
      </section>

      <section className="card" aria-labelledby="coming">
        <div className="card-head"><h2 id="coming">{t('Yaklaşanlar', 'Mendatang')}</h2><p>{t('3 hafta', '3 minggu')}</p></div>
        {next.length ? <ul className="rows">{next.map((x) => <Entry key={x.id} x={x} withDate onOpen={() => setDay(x.date)} />)}</ul> : <p className="small muted">{t('Önümüzdeki 3 haftada planlı kayıt yok.', 'Tidak ada catatan terjadwal dalam 3 minggu ke depan.')}</p>}
      </section>

      {chosen && <TxnDetail t={chosen} accounts={accounts.items} onClose={() => setOpen(null)} />}
      {adding && <TxnForm onDate={day} onClose={() => setAdding(false)} />}
    </div>
  );
}
