import { useId, useMemo, useState } from 'react';
import { useMine } from '../data';
import { dashboard } from '../lib/ledger';
import { formatDateTR, formatMonthTR, todayTR } from '../lib/dates';
import { scenario } from '../lib/insights';
import { formatTRY, sumMinor } from '../lib/money';
import { LineFigure, type Line } from '../figures';
import { Money, Segmented } from '../ui';
import { t } from '../i18n';

// Nakit tahmini: cash at each coming month end from what is planned, and a "what if" that is only worked out here.

const bareMonth = (m: string) => formatDateTR(`${m}-01`, { month: 'long' });

function Amount({ label, value, from, to, step, onChange }: { label: string; value: number; from: number; to: number; step: number; onChange: (v: number) => void }) {
  const id = useId();
  return (
    <div className="what-if">
      <label htmlFor={id}>{label}</label>
      <Money minor={value} sign={from < 0 ? 'always' : undefined} />
      <input id={id} type="range" min={from} max={to} step={step} value={value} aria-valuetext={formatTRY(value)} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

/** Month ends in a row that hold the same balance become one line. */
function steps(start: number, months: { month: string; endMinor: number }[]) {
  const out: { first: string; last: string; endMinor: number; by: number }[] = [];
  months.forEach((m, k) => {
    const by = m.endMinor - (k ? months[k - 1].endMinor : start);
    if (k && by === 0) out[out.length - 1].last = m.month;
    else out.push({ first: m.month, last: m.month, endMinor: m.endMinor, by });
  });
  return out;
}

export function CashForecast() {
  const mine = useMine();
  const today = todayTR();
  const [span, setSpan] = useState<'3' | '6' | '12'>('6');
  const [monthly, setMonthly] = useState(0);
  const [single, setSingle] = useState(0);
  const now = useMemo(() => dashboard(mine.accounts, mine.txns, mine.recs, today, Number(span)), [mine, today, span]);
  const start = now.liquidNowMinor, months = now.projection;
  const trying = monthly !== 0 || single !== 0;
  const planned = [start, ...months.map((m) => m.endMinor)];
  const tried = scenario(start, months, monthly, single);
  const ends = (trying ? tried : planned).slice(1);
  const final = ends[ends.length - 1];
  const least = Math.min(...ends);
  const below = ends.findIndex((v) => v < 0);

  const lines: Line[] = [{ name: t('Plan', 'Rencana'), color: 'var(--accent)', values: planned }];
  if (trying) lines.push({ name: t('Deneme', 'Simulasi'), color: 'var(--dark)', values: tried, dashed: true });

  return (
    <div className="dash">
      <Segmented label={t('Kaç ay', 'Berapa bulan')} value={span} onChange={setSpan} options={[['3', t('3 ay', '3 bulan')], ['6', t('6 ay', '6 bulan')], ['12', t('12 ay', '12 bulan')]]} />

      <section className="card" aria-labelledby="cash">
        <div className="card-head"><h2 id="cash">{t('Nakit tahmini', 'Prakiraan kas')}</h2></div>
        <div>
          <p className="kpi-label">{t(`${formatMonthTR(months[months.length - 1].month)} sonunda`, `Pada akhir ${formatMonthTR(months[months.length - 1].month)}`)}{trying && t(', denemeyle', ', dengan simulasi')}</p>
          <p className="kpi-big"><Money minor={final} /></p>
          <p className="kpi-note">{t('Bugüne göre', 'Dibanding hari ini')} <Money minor={final - start} sign="always" /></p>
        </div>
        <LineFigure key={span} title={t('Ay sonu nakit tahmini grafiği', 'Grafik prakiraan kas akhir bulan')} lines={lines}
          moments={[{ short: t('Bugün', 'Kini'), full: t('Bugün', 'Hari ini') }, ...months.map((m) => ({ short: formatDateTR(`${m.month}-01`, { month: 'short' }), full: t(`${formatMonthTR(m.month)} sonu`, `Akhir ${formatMonthTR(m.month)}`) }))]} />
        <dl className="kv">
          <dt>{t('Planlı giriş', 'Pemasukan terjadwal')}</dt><dd><Money minor={sumMinor(months.map((m) => m.inflowMinor))} /></dd>
          <dt>{t('Planlı çıkış', 'Pengeluaran terjadwal')}</dt><dd><Money minor={-sumMinor(months.map((m) => m.outflowMinor))} /></dd>
          <dt>{t('En düşük ay sonu', 'Akhir bulan terendah')}</dt><dd>{bareMonth(months[ends.indexOf(least)].month)}, <Money minor={least} /></dd>
          <dt>{t('Nakit eksiye düşer mi?', 'Apakah kas menjadi minus?')}</dt><dd>{below < 0 ? t('Hayır', 'Tidak') : t(`Evet, ${bareMonth(months[below].month)}`, `Ya, ${bareMonth(months[below].month)}`)}</dd>
          {now.overdue.length > 0 && <><dt>{t('Gecikmiş planlı kayıt', 'Catatan terjadwal terlambat')}</dt><dd>{now.overdue.length}</dd></>}
        </dl>
      </section>

      <section className="card" aria-labelledby="try">
        <div className="card-head">
          <h2 id="try">{t('Ya şöyle olursa?', 'Bagaimana jika?')}</h2>
          {trying && <button type="button" className="btn small secondary" onClick={() => { setMonthly(0); setSingle(0); }}>{t('Sıfırla', 'Atur ulang')}</button>}
        </div>
        <Amount label={t('Her ay fazladan (− harcama, + birikim)', 'Tambahan tiap bulan (− pengeluaran, + tabungan)')} value={monthly} from={-5_000_000} to={5_000_000} step={50_000} onChange={setMonthly} />
        <Amount label={t('Bu ay tek seferlik harcama', 'Pengeluaran sekali bulan ini')} value={single} from={0} to={20_000_000} step={100_000} onChange={setSingle} />
        <p className="card-foot">{t('Yalnızca bu ekranda hesaplanır, kayıtlarınız değişmez.', 'Hanya dihitung di layar ini, catatan Anda tidak berubah.')}</p>
      </section>

      <section className="card" aria-labelledby="by-month">
        <div className="card-head"><h2 id="by-month">{t('Ay ay plan', 'Rencana per bulan')}</h2></div>
        <ul className="rows">
          {steps(start, months).map((s) => (
            <li className="row" key={s.first}>
              <span className="title">{s.first === s.last ? bareMonth(s.first) : `${bareMonth(s.first)} – ${bareMonth(s.last)}`}</span>
              <span className="meta">{s.by === 0 ? t('Değişmiyor', 'Tidak berubah') : <Money minor={s.by} sign="always" />}</span>
              <span className="amount"><Money minor={s.endMinor} /></span>
            </li>
          ))}
        </ul>
        <details className="assume">
          <summary>{t('Bu tahmin neye dayanıyor?', 'Prakiraan ini berdasarkan apa?')}</summary>
          <p className="small muted">
            {t('Başlangıç: bugünkü nakit + banka bakiyeleri (', 'Titik awal: kas + saldo bank hari ini (')}<Money minor={start} />{t(', KMH kullanımı eksi olarak dahil).', ', penggunaan KMH termasuk sebagai minus).')}
            {' '}{t('Sonra yalnızca planladığınız gelir ve ödemeler ile tekrarlayan kayıtlar eklenir. Kart harcamaları, kart ödemesini planladığınızda nakitten düşer.', 'Lalu hanya pemasukan dan pembayaran yang Anda jadwalkan serta catatan berulang yang ditambahkan. Belanja kartu mengurangi kas saat Anda menjadwalkan pembayaran kartu.')}
            {' '}{t('Tarihi geçmiş planlı kayıtların bu ay gerçekleşeceği varsayılır.', 'Catatan terjadwal yang sudah lewat tanggalnya dianggap terealisasi bulan ini.')}
          </p>
          {months.filter((m) => m.items.length > 0).map((m) => (
            <section key={m.month} aria-label={formatMonthTR(m.month)}>
              <h3 className="month-label">{formatMonthTR(m.month)}</h3>
              <ul className="rows">
                {m.items.map((x, k) => (
                  <li className="row" key={k}>
                    <span className="title">{x.label}</span>
                    <span className="meta">{formatDateTR(x.date, { day: 'numeric', month: 'short' })} · {x.source === 'recurring' ? t('tekrarlayan', 'berulang') : x.source === 'overdue' ? t('gecikmiş', 'terlambat') : t('planlı', 'terjadwal')}</span>
                    <span className="amount"><Money minor={x.deltaMinor} sign="always" /></span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </details>
      </section>
    </div>
  );
}
