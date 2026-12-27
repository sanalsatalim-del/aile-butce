import { useMemo, useState } from 'react';
import { useData, useMine } from '../data';
import { totals } from '../lib/ledger';
import { formatDateTR, formatMonthTR, todayTR } from '../lib/dates';
import { expenseByCategory, monthlyFlow, windowStart } from '../lib/insights';
import { sumMinor, toInputTRY } from '../lib/money';
import { downloadCsv } from '../lib/csv';
import type { Txn } from '../lib/types';
import { BarFigure, Shares, percent } from '../figures';
import { Empty, Icon, Money, Segmented } from '../ui';
import { KIND_LABEL, TxnDetail, TxnForm, displayAmount } from './Transactions';
import { catLabel, locale, t } from '../i18n';

// Analiz: income and spending of the last months, where the money went, and the records behind it.
// Counted as in totals(): transfers, openings, adjustments and debt principal are neither income nor spending.

const FIRST_ROWS = 7, TOP_CATEGORIES = 6;
const categoryOf = (x: Txn) => x.category || (x.kind === 'interest' ? 'Faiz ve vergi' : 'Diğer');

/** How the last complete month compares with the one before it; the running month would always look low. */
function change(values: number[]) {
  const [before, after] = values.slice(-3, -1);
  return values.length < 3 || before === 0 ? null : ((after - before) / Math.abs(before)) * 100;
}

function Total({ name, minor, months, sign, riseIsBad }: { name: string; minor: number; months: number[]; sign?: 'always'; riseIsBad?: boolean }) {
  const c = change(months);
  return (
    <div>
      <dt>{name}</dt>
      <dd><Money minor={minor} sign={sign} /></dd>
      {c !== null && c !== 0 && <dd className={(c > 0) === Boolean(riseIsBad) ? 'worse' : 'better'}>{c > 0 ? t(`${percent(c)} arttı`, `naik ${percent(c)}`) : t(`${percent(-c)} azaldı`, `turun ${percent(-c)}`)}</dd>}
    </div>
  );
}

export function Analysis() {
  const today = todayTR();
  const { txns } = useMine();
  const [span, setSpan] = useState<'3' | '6' | '12'>('6');
  const count = Number(span), from = windowStart(today, count);

  const flow = useMemo(() => monthlyFlow(txns, today, count), [txns, today, count]);
  const sum = useMemo(() => totals(txns, from, today), [txns, from, today]);
  const spending = useMemo(() => expenseByCategory(txns, from, today), [txns, from, today]);
  const parts = spending.slice(0, TOP_CATEGORIES).map((c) => ({ name: catLabel(c.category), minor: c.minor }));
  if (spending.length > TOP_CATEGORIES) parts.push({ name: t('Diğer kategoriler', 'Kategori lainnya'), minor: sumMinor(spending.slice(TOP_CATEGORIES).map((c) => c.minor)) });

  const save = () => downloadCsv(t(`gelir-gider-${count}-ay.csv`, `pemasukan-pengeluaran-${count}-bulan.csv`), [
    [t('Ay', 'Bulan'), t('Gelir (TL)', 'Pemasukan (TL)'), t('Gider (TL)', 'Pengeluaran (TL)'), t('Fark (TL)', 'Selisih (TL)')],
    ...flow.map((m) => [formatMonthTR(m.month), toInputTRY(m.incomeMinor), toInputTRY(m.expenseMinor), toInputTRY(m.netMinor)]),
  ]);

  return (
    <div className="dash">
      <Segmented label={t('Dönem', 'Periode')} value={span} onChange={setSpan} options={[['3', t('3 ay', '3 bulan')], ['6', t('6 ay', '6 bulan')], ['12', t('12 ay', '12 bulan')]]} />

      <section className="card" aria-labelledby="flow">
        <div className="card-head"><h2 id="flow">{t('Gelir ve gider', 'Pemasukan dan pengeluaran')}</h2></div>
        <dl className="totals">
          <Total name={t('Gelir', 'Pemasukan')} minor={sum.incomeMinor} months={flow.map((m) => m.incomeMinor)} />
          <Total name={t('Gider', 'Pengeluaran')} minor={-sum.expenseMinor} months={flow.map((m) => m.expenseMinor)} riseIsBad />
          <Total name={t('Fark', 'Selisih')} minor={sum.netMinor} sign="always" months={flow.map((m) => m.netMinor)} />
          <div>
            <dt>{t('Tasarruf oranı', 'Rasio tabungan')}</dt>
            <dd>{sum.incomeMinor > 0 ? percent((sum.netMinor / sum.incomeMinor) * 100) : '—'}</dd>
          </div>
        </dl>
        {flow.length >= 3 && <p className="card-foot">{t('Artış ve azalış, son tam ayı bir önceki ayla karşılaştırır.', 'Kenaikan dan penurunan membandingkan bulan penuh terakhir dengan bulan sebelumnya.')}</p>}
        <BarFigure key={span} title={t('Aylık gelir ve gider grafiği', 'Grafik pemasukan dan pengeluaran bulanan')}
          moments={flow.map((m) => ({ short: formatDateTR(`${m.month}-01`, { month: 'short' }), full: formatMonthTR(m.month) }))}
          lines={[{ name: t('Gelir', 'Pemasukan'), color: 'var(--accent)', values: flow.map((m) => m.incomeMinor) }, { name: t('Gider', 'Pengeluaran'), color: 'var(--dark)', values: flow.map((m) => m.expenseMinor) }]} />
        <details className="assume">
          <summary>{t('Tablo olarak göster', 'Tampilkan sebagai tabel')}</summary>
          <div className="table-scroll">
            <table className="schedule">
              <thead><tr>{[t('Ay', 'Bulan'), t('Gelir', 'Pemasukan'), t('Gider', 'Pengeluaran'), t('Fark', 'Selisih')].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
              <tbody>{flow.map((m) => (
                <tr key={m.month}><th scope="row">{formatMonthTR(m.month)}</th><td><Money minor={m.incomeMinor} /></td><td><Money minor={-m.expenseMinor} /></td><td><Money minor={m.netMinor} sign="always" /></td></tr>
              ))}</tbody>
            </table>
          </div>
          <button type="button" className="btn small secondary" onClick={save}><Icon name="download" size={16} /> {t('CSV indir', 'Unduh CSV')}</button>
        </details>
      </section>

      <section className="card" aria-labelledby="where">
        <div className="card-head"><h2 id="where">{t('Harcama kategorileri', 'Kategori pengeluaran')}</h2></div>
        {parts.length ? <Shares parts={parts} negative label={t('Harcama kategorileri', 'Kategori pengeluaran')} /> : <Empty title={t('Bu dönemde harcama yok', 'Tidak ada pengeluaran pada periode ini')} />}
        <p className="card-foot">{t('Kredi ve kart ödemelerinin yalnızca faiz ve vergi kısmı harcama sayılır.', 'Dari pembayaran pinjaman dan kartu, hanya bagian bunga dan pajak yang dihitung sebagai pengeluaran.')}</p>
      </section>

      <Records key={from} list={txns} from={from} to={today} />
    </div>
  );
}

/** The records of the period, newest first, narrowed by words or by category. */
function Records({ list, from, to }: { list: ReturnType<typeof useMine>['txns']; from: string; to: string }) {
  const { accounts } = useData();
  const [words, setWords] = useState('');
  const [category, setCategory] = useState('');
  const [all, setAll] = useState(false);
  const [sheet, setSheet] = useState<{ id: string } | 'new' | null>(null);

  const period = useMemo(() => list.filter((x) => x.kind !== 'opening' && x.status === 'posted' && from <= x.date && x.date <= to).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)), [list, from, to]);
  const lower = (s: string) => s.toLocaleLowerCase(locale());
  const wanted = lower(words.trim());
  const hits = period.filter((x) => (!category || categoryOf(x) === category) && lower([x.note, x.merchant, catLabel(categoryOf(x))].join(' ')).includes(wanted));
  const names = [...new Set(period.map(categoryOf))].map((c) => [c, catLabel(c)]).sort((a, b) => a[1].localeCompare(b[1], locale()));
  const chosen = sheet && sheet !== 'new' ? list.find((x) => x.id === sheet.id) : undefined;

  return (
    <section className="card" aria-labelledby="records">
      <div className="card-head">
        <h2 id="records">{t('Hareketler', 'Transaksi')}</h2>
        <button type="button" className="btn small" onClick={() => setSheet('new')}>{t('Ekle', 'Tambah')}</button>
      </div>
      <input type="search" className="find" aria-label={t('Hareketlerde ara', 'Cari transaksi')} placeholder={t('Not, satıcı, kategori…', 'Catatan, penjual, kategori…')} value={words} onChange={(e) => setWords(e.target.value)} />
      <select className="pill-select" aria-label={t('Kategori', 'Kategori')} value={category} onChange={(e) => setCategory(e.target.value)}>
        <option value="">{t('Tüm kategoriler', 'Semua kategori')}</option>
        {names.map(([c, name]) => <option key={c} value={c}>{name}</option>)}
      </select>
      <p className="card-foot">{t(`${hits.length} hareket`, `${hits.length} transaksi`)}</p>
      {hits.length === 0 && <Empty title={t('Hareket bulunamadı', 'Transaksi tidak ditemukan')} />}
      <ul className="rows">
        {(all ? hits : hits.slice(0, FIRST_ROWS)).map((x) => (
          <li key={x.id}>
            <button type="button" className="row" onClick={() => setSheet({ id: x.id })}>
              <span className="title">{x.note || x.merchant || catLabel(categoryOf(x))}</span>
              <span className="meta">{formatDateTR(x.date, { day: 'numeric', month: 'short' })} · {catLabel(categoryOf(x))}{(x.kind === 'transfer' || x.kind === 'debt_payment') && <span className="tag">{KIND_LABEL[x.kind]}</span>}</span>
              <span className="amount"><Money minor={displayAmount(x)} sign={x.kind === 'income' ? 'always' : undefined} /></span>
            </button>
          </li>
        ))}
      </ul>
      {hits.length > FIRST_ROWS && <button type="button" className="btn small secondary" onClick={() => setAll(!all)}>{all ? t('Daha az göster', 'Tampilkan lebih sedikit') : t(`Tümünü göster (${hits.length})`, `Tampilkan semua (${hits.length})`)}</button>}
      {chosen && <TxnDetail t={chosen} accounts={accounts.items} onClose={() => setSheet(null)} />}
      {sheet === 'new' && <TxnForm onClose={() => setSheet(null)} />}
    </section>
  );
}
