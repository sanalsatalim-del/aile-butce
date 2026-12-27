import { useMemo, useState } from 'react';
import { doc, setDoc } from '../fs';
import { db } from '../store';
import { errorText, useData, useMine } from '../data';
import { balances, dashboard, debtProgress, totals, type Dashboard as DashData } from '../lib/ledger';
import { overview, type OverviewGroup, type OverviewRow } from '../lib/overview';
import { incomeBySource, weekSpend, windowStart } from '../lib/insights';
import { addDays, addMonths, formatDateTR, formatMonthTR, todayTR } from '../lib/dates';
import { BarFigure, Level, Shares, percent } from '../figures';
import { DebtChip, Empty, Icon, Money, Notice, useToast, type IconName } from '../ui';
import type { Account, Txn } from '../lib/types';
import { formatTRY, sumMinor } from '../lib/money';
import { accountLabel, catLabel, t } from '../i18n';

// Özet: the three key figures, then one plain table per kind of account (only the kinds the user has) and this month.
// More about the week, the income and the shares is folded under "Grafikler".

// debtProgress (lib) labels in Turkish; the display label is rebuilt from its state.
const progLabel = (p: ReturnType<typeof debtProgress>) => t(p.label,
  p.label === 'Borç yok' ? 'Tidak ada utang'
    : p.state === 'new-debt' ? 'Utang baru sejak titik awal'
      : p.state === 'increased' ? 'Utang bertambah sejak titik awal'
        : `${Math.floor(p.ratio * 100)}% terbayar`);

export function Dashboard() {
  const { user, profile, accounts, myBalances } = useData();
  const toast = useToast();
  const today = todayTR();

  const mine = useMine();
  const dd = useMemo(() => dashboard(mine.accounts, mine.txns, mine.recs, today, 6), [mine, today]);
  const baseline = profile?.debtBaselineMinor ?? 0;
  const prog = debtProgress(baseline, dd.debtMinor);
  const monthStart = today.slice(0, 8) + '01';
  const month = totals(mine.txns, monthStart, today);
  // Same accounts and day as `dd`, so every table adds up to the figures above it.
  const ov = useMemo(() => overview(mine.accounts, balances(mine.txns, today), mine.txns), [mine, today]);

  function rebase() {
    if (!user) return;
    setDoc(doc(db, 'users', user.uid), { debtBaselineMinor: dd.debtMinor, debtBaselineDate: today }, { merge: true }).catch((e) => toast(errorText(e)));
  }

  if (!accounts.synced && accounts.items.length === 0) return <div className="loading">{t('Yükleniyor…', 'Memuat…')}</div>;

  return (
    <div className="dash">
      <section className="card kpis" aria-label={t('Genel durum', 'Kondisi umum')}>
        <div className="kpi kpi-main">
          <p className="kpi-label">{t('Kullanılabilir para', 'Uang yang dapat digunakan')}</p>
          <p className="kpi-big"><Money minor={dd.availableMinor} /></p>
          <p className="kpi-note">{t('Nakit ve banka hesaplarındaki para', 'Uang tunai dan di rekening bank')}</p>
        </div>
        <div className="kpi">
          <p className="kpi-label">{t('Kalan borç', 'Sisa utang')}</p>
          <p className="kpi-value"><Money minor={-dd.debtMinor} /></p>
          <DebtChip ratio={prog.ratio} state={prog.state} label={progLabel(prog)} />
        </div>
        <div className="kpi">
          <p className="kpi-label">{t('Net durum', 'Posisi bersih')}</p>
          <p className="kpi-value"><Money minor={dd.netMinor} sign="always" /></p>
          <span className="chip plain">{t('Para − borç', 'Uang − utang')}</span>
        </div>
        {(prog.state === 'new-debt' || prog.state === 'increased') && (
          <p className="kpi-note kpi-debt-note">
            {prog.state === 'new-debt' ? t('Başlangıçta borç yoktu.', 'Awalnya tidak ada utang.') : <>{t('Borç başlangıçta', 'Utang awal')} <Money minor={-baseline} />.</>}
            {' '}<button className="link-btn" onClick={rebase}>{t('Başlangıcı bugünkü borca ayarla', 'Atur titik awal ke utang hari ini')}</button>
          </p>
        )}
      </section>

      {dd.overdue.length > 0 && (
        <Notice tone="warn">
          {t(`Tarihi geçmiş ${dd.overdue.length} planlı hareket var.`, `Ada ${dd.overdue.length} transaksi terjadwal yang lewat tanggal.`)} <a href="#/hareketler?f=planned">{t('Gerçekleşti olarak işaretleyin veya erteleyin', 'Tandai sebagai terealisasi atau tunda')}</a>.
        </Notice>
      )}

      <div className="now" role="group" aria-label={t('Güncel durum', 'Kondisi saat ini')}>
        {mine.accounts.length === 0 && ov.money.rows.length === 0 && (
          <section className="card"><Empty title={t('Henüz hesap yok', 'Belum ada akun')}><a className="btn" href="#/borclar">{t('Hesap ekle', 'Tambah akun')}</a></Empty></section>
        )}
        <AccountTable id="now-money" icon="wallet" title={t('Banka ve nakit', 'Bank dan tunai')} group={ov.money} />
        <AccountTable id="now-cards" icon="card" title={t('Kredi kartları', 'Kartu kredit')} group={ov.cards} mid="limit" />
        <AccountTable id="now-kmh" icon="wallet" title={t('Eksi hesap (KMH)', 'Cerukan (KMH)')} group={ov.overdrawn} mid="limit" />
        <AccountTable id="now-loans" icon="bank" title={t('Krediler', 'Pinjaman')} group={ov.loans} mid="next" />
        <AccountTable id="now-inst" icon="calendar" title={t('Taksitli borçlar', 'Utang cicilan')} group={ov.installments} mid="next" />
        <section className="card accent this-month" aria-labelledby="month-h">
          <header className="card-head">
            <h2 id="month-h">{t('Bu ay', 'Bulan ini')}</h2>
            <p>{formatDateTR(monthStart, { month: 'long' })} 1 – {formatDateTR(today, { day: 'numeric' })}</p>
          </header>
          <p className="month-net"><Money minor={month.netMinor} sign="always" /><span>{t('fark', 'selisih')}</span></p>
          <dl className="month-split">
            <div><dt>{t('Gelir', 'Pemasukan')}</dt><dd><Money minor={month.incomeMinor} sign="always" /></dd></div>
            <div><dt>{t('Gider', 'Pengeluaran')}</dt><dd><Money minor={-month.expenseMinor} /></dd></div>
          </dl>
        </section>
      </div>

      <details className="graphs">
        <summary className="btn secondary">{t('Grafikler', 'Grafik')}<Icon name="chevronDown" /></summary>
        <div className="now">
          <WeekCard txns={mine.txns} today={today} />
          <IncomeCard txns={mine.txns} today={today} />
          <LowestCard months={dd.projection} />
          <BalanceCard debt={prog} month={month} accounts={mine.accounts} held={myBalances} />
        </div>
      </details>
    </div>
  );
}

/**
 * One kind of account as a table: name, one helpful figure (limit left, or the next payment) and today's balance.
 * Renders nothing when the user has no such account. The total sits in the heading.
 */
function AccountTable({ id, icon, title, group, mid }: { id: string; icon: IconName; title: string; group: OverviewGroup; mid?: 'limit' | 'next' }) {
  if (group.rows.length === 0) return null;
  // the middle column only appears when at least one account has something to say in it
  const showMid = group.rows.some((r) => (mid === 'limit' ? r.freeLimitMinor !== null : mid === 'next' && r.next !== null));
  const day = (iso: string) => formatDateTR(iso, { day: 'numeric', month: 'short' });
  const middle = (r: OverviewRow) => (mid === 'limit'
    ? r.freeLimitMinor === null ? '—' : <Money minor={r.freeLimitMinor} />
    : r.next ? <>{day(r.next.date)}<small><Money minor={r.next.amountMinor} /></small></> : '—');
  return (
    <section className="card" aria-labelledby={id}>
      <header className="card-head now-head">
        <span className="now-icon"><Icon name={icon} size={19} /></span>
        <h2 id={id}>{title}</h2>
        <strong><span className="visually-hidden">{t('Toplam ', 'Total ')}</span><Money minor={group.totalMinor} /></strong>
      </header>
      <table className="now-table" aria-labelledby={id}>
        <thead>
          <tr>
            <th scope="col">{t('Hesap', 'Akun')}</th>
            {showMid && <th scope="col">{mid === 'limit' ? t('Kalan limit', 'Sisa limit') : t('Sıradaki ödeme', 'Pembayaran berikutnya')}</th>}
            <th scope="col">{mid ? t('Borç', 'Utang') : t('Bakiye', 'Saldo')}</th>
          </tr>
        </thead>
        <tbody>
          {group.rows.map((r) => {
            const meta = r.paymentsLeft ? t(`${r.paymentsLeft} taksit kaldı`, `${r.paymentsLeft} cicilan lagi`) : '';
            return (
              <tr key={r.a.id}>
                <th scope="row"><a href="#/borclar">{r.a.name}</a>{meta && <small>{meta}</small>}</th>
                {showMid && <td>{middle(r)}</td>}
                <td>{r.minor === null ? <span className="muted small">{t('Bakiye bekleniyor', 'Menunggu saldo')}</span> : <Money minor={r.minor} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** One week of spending: a bar per day and the categories below. */
function WeekCard({ txns, today }: { txns: Txn[]; today: string }) {
  const [ago, setAgo] = useState('0');
  const week = useMemo(() => weekSpend(txns, addDays(today, -7 * Number(ago)), today), [txns, today, ago]);
  const perDay = week.days.map((_, n) => sumMinor(week.rows.map((r) => r.days[n])));
  return (
    <section className="card" aria-labelledby="week">
      <div className="card-head">
        <h2 id="week">{t('Harcama dağılımı', 'Rincian pengeluaran')}</h2>
        <select className="pill-select" aria-label={t('Hafta', 'Minggu')} value={ago} onChange={(e) => setAgo(e.target.value)}>
          <option value="0">{t('Bu hafta', 'Minggu ini')}</option><option value="1">{t('Geçen hafta', 'Minggu lalu')}</option><option value="2">{t('2 hafta önce', '2 minggu lalu')}</option>
        </select>
      </div>
      <p className="kpi-value"><Money minor={-sumMinor(perDay)} /></p>
      {week.rows.length === 0 ? <p className="small muted">{t('Bu haftada harcama kaydı yok.', 'Tidak ada catatan pengeluaran pada minggu ini.')}</p> : (
        <>
          <BarFigure key={ago} title={t('Günlere göre harcama', 'Pengeluaran per hari')} start={ago === '0' ? week.days.indexOf(today) : 6}
            moments={week.days.map((d) => ({ short: formatDateTR(d, { weekday: 'short' }), full: formatDateTR(d, { weekday: 'long', day: 'numeric', month: 'long' }) }))}
            lines={[{ name: t('Gider', 'Pengeluaran'), color: 'var(--accent)', values: perDay }]} />
          <Shares negative label={t('Kategoriler', 'Kategori')} parts={week.rows.slice(0, 6).map((r) => ({ name: catLabel(r.category), minor: r.totalMinor }))} />
        </>
      )}
    </section>
  );
}

type Period = 'day' | 'yesterday' | 'week' | 'month' | 'quarter' | 'year';
/** First and last day of a period, followed by the same for the one it is compared with. */
function periodDays(p: Period, today: string): [string, string, string, string] {
  if (p === 'day') return [today, today, addDays(today, -1), addDays(today, -1)];
  if (p === 'yesterday') return periodDays('day', addDays(today, -1));
  if (p === 'week') { const { days } = weekSpend([], today); return [days[0], today, addDays(days[0], -7), addDays(today, -7)]; }
  const months = p === 'month' ? 1 : p === 'quarter' ? 3 : 12, before = addMonths(today, -months);
  return [windowStart(today, months), today, windowStart(before, months), before];
}

/** Money that came in during a period, by source, and how it compares with the period before. */
function IncomeCard({ txns, today }: { txns: Txn[]; today: string }) {
  const [period, setPeriod] = useState<Period>('month');
  const [from, to, fromBefore, toBefore] = periodDays(period, today);
  const sources = useMemo(() => incomeBySource(txns, from, to), [txns, from, to]);
  const total = sumMinor(sources.map((s) => s.minor));
  const before = useMemo(() => totals(txns, fromBefore, toBefore).incomeMinor, [txns, fromBefore, toBefore]);
  const change = before > 0 ? ((total - before) / before) * 100 : null;
  return (
    <section className="card" aria-labelledby="income">
      <div className="card-head">
        <h2 id="income">{t('Gelen para', 'Uang masuk')}</h2>
        <select className="pill-select" aria-label={t('Dönem', 'Periode')} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          <option value="day">{t('Bugün', 'Hari ini')}</option><option value="yesterday">{t('Dün', 'Kemarin')}</option><option value="week">{t('Bu hafta', 'Minggu ini')}</option>
          <option value="month">{t('Bu ay', 'Bulan ini')}</option><option value="quarter">{t('Son 3 ay', '3 bulan terakhir')}</option><option value="year">{t('Son 12 ay', '12 bulan terakhir')}</option>
        </select>
      </div>
      <p className="kpi-value"><Money minor={total} /></p>
      <p className="small muted">{change === null ? t('Önceki dönemde gelir yok.', 'Tidak ada pemasukan pada periode sebelumnya.')
        : change < 0 ? t(`Önceki döneme göre ${percent(-change)} az.`, `${percent(-change)} lebih sedikit dari periode sebelumnya.`)
          : t(`Önceki döneme göre ${percent(change)} fazla.`, `${percent(change)} lebih banyak dari periode sebelumnya.`)}</p>
      {sources.length > 0 && <Shares label={t('Gelir kaynakları', 'Sumber pemasukan')} parts={sources.map((s) => ({ name: catLabel(s.category), minor: s.minor }))} />}
    </section>
  );
}

/** The month end with the least cash in the next half year; the page behind it has the whole forecast. */
function LowestCard({ months }: { months: DashData['projection'] }) {
  if (!months.length) return null;
  const least = Math.min(...months.map((m) => m.endMinor));
  const when = months.find((m) => m.endMinor === least)!;
  return (
    <section className="card" aria-labelledby="lowest">
      <div className="card-head"><h2 id="lowest">{t('Nakit tahmini', 'Prakiraan kas')}</h2><p>{t('6 ay', '6 bulan')}</p></div>
      <p className="kpi-value"><Money minor={least} /></p>
      <p className="small muted">{t(`En düşük ay sonu: ${formatMonthTR(when.month)}.`, `Akhir bulan terendah: ${formatMonthTR(when.month)}.`)} <a href="#/tahmin">{t('Tahmini aç', 'Buka prakiraan')}</a></p>
    </section>
  );
}

/** Three shares worth watching: debt paid off, income kept this month, card and overdraft limit in use. */
function BalanceCard({ debt, month, accounts, held }: { debt: ReturnType<typeof debtProgress>; month: ReturnType<typeof totals>; accounts: Account[]; held: Map<string, number> }) {
  const withLimit = accounts.filter((a) => a.limitMinor && !a.archived && ['credit_card', 'bank'].includes(a.type));
  const limit = sumMinor(withLimit.map((a) => a.limitMinor!));
  const inUse = sumMinor(withLimit.map((a) => Math.min(a.limitMinor!, Math.max(0, -(held.get(a.id) ?? 0)))));
  const known = debt.state === 'progress' || debt.state === 'no-debt';
  const kept = month.incomeMinor > 0 ? month.netMinor / month.incomeMinor : null;
  const whole = (share: number) => percent(Math.round(share * 100));
  return (
    <section className="card" aria-labelledby="balance">
      <div className="card-head"><h2 id="balance">{t('Finansal denge', 'Keseimbangan keuangan')}</h2></div>
      <Level name={t('Ödenen borç', 'Utang terbayar')} share={known ? debt.ratio : 0} value={known ? whole(debt.ratio) : '—'} note={debt.state === 'progress' ? t('Başlangıçtaki borca göre', 'Dibanding utang awal') : progLabel(debt)} />
      <Level name={t('Tasarruf', 'Tabungan')} share={kept ?? 0} value={kept === null ? '—' : whole(kept)} note={kept === null ? t('Bu ay gelir yok', 'Tidak ada pemasukan bulan ini') : t('Bu ayın gelirinden kalan', 'Sisa pemasukan bulan ini')} />
      <Level name={t('Limit kullanımı', 'Pemakaian limit')} share={limit ? inUse / limit : 0} value={limit ? whole(inUse / limit) : '—'} note={limit ? t(`Kart ve KMH, toplam limit ${formatTRY(limit)}`, `Kartu dan KMH, total limit ${formatTRY(limit)}`) : t('Limitli hesap yok', 'Tidak ada akun berlimit')} />
    </section>
  );
}

export function AccountRow({ a, minor, onClick }: { a: Account; minor: number; onClick?: () => void }) {
  const inner = (
    <>
      <span className="title">{a.name}</span>
      <span className="meta">
        {accountLabel(a.type)}
        {a.kmh && <span className="tag">KMH</span>}
        {a.limitMinor ? <span>Limit {formatTRY(a.limitMinor)}</span> : null}
      </span>
      <span className="amount"><Money minor={minor} /></span>
    </>
  );
  return onClick ? <li><button type="button" className="row" onClick={onClick}>{inner}</button></li> : <li className="row">{inner}</li>;
}
