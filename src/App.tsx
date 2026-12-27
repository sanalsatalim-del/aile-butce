import { Component, useEffect, useState, type ReactNode } from 'react';
import { recovered } from './store';
import { useData } from './data';
import { Money, Notice } from './ui';
import { Onboarding } from './screens/Onboarding';
import { Dashboard } from './screens/Dashboard';
import { Analysis } from './screens/Analysis';
import { Calendar } from './screens/Calendar';
import { CashForecast } from './screens/Forecast';
import { Transactions, TxnForm } from './screens/Transactions';
import { Debts } from './screens/Debts';
import { Documents } from './screens/Documents';
import { Products } from './screens/Products';
import { PhoneSettings } from './phone/Settings';
import { aiStatus, native } from './phone/native';
import { todayTR } from './lib/dates';
import { t, tMsg } from './i18n';

/** Phone app: a receipt read in the background brings the user to its confirmation, but never closes a window they are typing in. */
function useFinishedReading() {
  useEffect(() => {
    if (!native) return;
    let timer = 0;
    const look = () => {
      clearTimeout(timer);
      if (!aiStatus().answer || location.hash.slice(1) === '/belgeler') return;
      if (document.querySelector('dialog[open]')) timer = window.setTimeout(look, 1000);
      else location.hash = '/belgeler';
    };
    look();
    addEventListener('ai-state', look);
    return () => { clearTimeout(timer); removeEventListener('ai-state', look); };
  }, []);
}

export function useHash(): string {
  const [h, setH] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    const f = () => setH(location.hash.slice(1) || '/');
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return h;
}

const ICONS: Record<string, ReactNode> = {
  home: <path d="M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
  list: <path d="M4 6h16M4 12h16M4 18h10" />,
  debt: <path d="M12 3a9 9 0 1 0 9 9M12 3v9h9" />,
  doc: <path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6" />,
  chart: <path d="M4 4v16h16M7 15l4-5 3 2 5-6" />,
  calendar: <path d="M4 6h16v15H4zM4 10h16M8 3v5m8-5v5" />,
  settings: <><path d="m9 3-1 3-3 1-2 4 2 2v4l4 2 3-1 3 1 4-2v-4l2-2-2-4-3-1-1-3z" /><circle cx="12" cy="11" r="3" /></>,
  bell: <path d="M18 8a6 6 0 0 0-12 0c0 6-3 7-3 9h18c0-2-3-3-3-9M10 21h4" />,
};

function MenuIcon({ name }: { name: string }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>;
}
// Analiz, Nakit tahmini and Takvim live under the Özet tab as sub-tabs: the phone tab bar keeps five slots.
// Functions, not constants: labels follow the current language. Paths stay Turkish (stable routes).
const views = (): [string, string][] => [['/', t('Özet', 'Ringkasan')], ['/urunler', t('Ürünler', 'Produk')], ['/analiz', t('Analiz', 'Analisis')], ['/tahmin', t('Nakit tahmini', 'Prakiraan kas')], ['/takvim', t('Takvim', 'Kalender')]];
const tabs = (): [string, string, string][] => [['/', t('Özet', 'Ringkasan'), 'home'], ['/hareketler', t('Hareketler', 'Transaksi'), 'list'], ['/borclar', t('Borçlar', 'Utang'), 'debt'], ['/belgeler', t('Belgeler', 'Dokumen'), 'doc'], ['/aile', t('Ayarlar', 'Pengaturan'), 'settings']];

/** Wide screens: greeting and the user's own accounts beside the page (balances from this device's ledger). */
function Side({ route }: { route: string }) {
  const { profile, accounts, myBalances } = useData();
  const mine = accounts.items.filter((a) => a.mine && !a.archived);
  return (
    <aside className="side" aria-label={t('Hesap özeti', 'Ringkasan akun')}>
      <p className="side-hello">{t('Merhaba', 'Halo')}{profile?.displayName ? `, ${profile.displayName}` : ''}</p>
      <p className="side-sub">{t('Hesaplarınızın kısa özeti', 'Ringkasan singkat akun Anda')}</p>
      <nav className="side-nav" aria-label={t('Sol menü', 'Menu samping')}>
        <p className="side-label">{t('Genel', 'Umum')}</p>
        {views().map(([path, label], index) => (
          <a key={path} href={`#${path}`} aria-current={(path === '/' ? route === '/' : route.startsWith(path)) ? 'page' : undefined}><MenuIcon name={['home', 'list', 'chart', 'chart', 'calendar'][index]} />{label}</a>
        ))}
      </nav>
      <p className="side-label">{t('Hesaplarım', 'Akun saya')} <a href="#/borclar" aria-label={t('Hesap ekle veya düzenle', 'Tambah atau ubah akun')}>+</a></p>
      {mine.length === 0 ? <p className="side-sub">{t('Henüz hesap yok.', 'Belum ada akun.')}</p> : (
        <ul className="side-list">
          {mine.map((a) => <li key={a.id}><a href="#/borclar"><span>{a.name}</span><Money minor={myBalances.get(a.id) ?? 0} /></a></li>)}
        </ul>
      )}
    </aside>
  );
}

function HeaderMenus() {
  const { txns } = useData();
  const today = todayTR();
  const overdue = txns.items.filter((item) => item.mine && item.status === 'scheduled' && item.date < today).length;
  if (!overdue) return null;
  return (
    <div className="header-menus" aria-label={t('Hesap araçları', 'Alat akun')}>
      <details className="header-menu">
        <summary className="header-icon" aria-label={overdue ? t(`Bildirimler, ${overdue} gecikmiş hareket`, `Notifikasi, ${overdue} transaksi terlambat`) : t('Bildirimler', 'Notifikasi')}><MenuIcon name="bell" />{overdue > 0 && <span className="header-badge" aria-hidden="true">{overdue}</span>}</summary>
        <div className="header-panel"><strong>{t('Bildirimler', 'Notifikasi')}</strong>{overdue ? <a href="#/hareketler?f=planned">{t(`${overdue} gecikmiş planlı hareket`, `${overdue} transaksi terjadwal terlambat`)}</a> : <p>{t('Gecikmiş planlı hareket yok.', 'Tidak ada transaksi terjadwal yang terlambat.')}</p>}</div>
      </details>
    </div>
  );
}

/** A total outside the exact-kuruş range (or any render error) shows a message instead of a blank app. */
class Guard extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? <Notice tone="error">{this.state.error instanceof RangeError ? tMsg(this.state.error.message) : t('Bu sayfa gösterilemedi.', 'Halaman ini tidak dapat ditampilkan.')} {t('Kayıtlarınız değişmedi.', 'Catatan Anda tidak berubah.')}</Notice> : this.props.children; }
}

export function App() {
  const { profile } = useData();
  useFinishedReading();
  const route = useHash();
  const [adding, setAdding] = useState(false);
  if (!profile?.onboardedAt) return <Onboarding />;

  const page = route.startsWith('/hareketler') ? <Transactions />
    : route.startsWith('/borclar') ? <Debts />
    : route.startsWith('/belgeler') ? <Documents />
    : route.startsWith('/aile') ? <PhoneSettings />
    : route.startsWith('/urunler') ? <Products />
    : route.startsWith('/analiz') ? <Analysis />
    : route.startsWith('/takvim') ? <Calendar />
    : route.startsWith('/tahmin') ? <CashForecast />
    : <Dashboard />;
  const VIEWS = views(), TABS = tabs();
  const view = VIEWS.find(([p]) => p !== '/' && route.startsWith(p));
  const title = view?.[1] ?? TABS.find(([p]) => p !== '/' && route.startsWith(p))?.[1] ?? VIEWS[0][1];
  const inOverview = Boolean(view) || !TABS.some(([p]) => p !== '/' && route.startsWith(p));

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand-pill" href="#/">
          <span className="brand-mark" aria-hidden="true">₺</span>
          Aile Bütçe
        </a>
        {/* phones: a floating bar at the bottom; wide screens: pill tabs in this header */}
        <nav className="tabbar" aria-label={t('Ana menü', 'Menu utama')}>
          {TABS.map(([path, label, icon]) => {
            const current = path === '/' ? inOverview : route.startsWith(path);
            return (
              <a key={path} href={`#${path}`} aria-current={current ? 'page' : undefined}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[icon]}</svg>
                {label}
              </a>
            );
          })}
        </nav>
        {/* in the header, not floating: it can never cover an amount */}
        <div className="topbar-actions"><button className="add-btn" type="button" onClick={() => setAdding(true)}>
          <span className="add-plus" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </span>
          <span className="add-label">{t('İşlem ekle', 'Tambah transaksi')}</span>
        </button><HeaderMenus key={route} /></div>
      </header>
      <Side route={route} />
      <main id="main">
        <div className="page-head">
          {/* overview pages: the row of views names the page, so the title is only read out */}
          <h1 className={inOverview ? 'visually-hidden' : undefined}>{title}</h1>
          {inOverview && (
            <nav className="views" aria-label={t('Özet görünümleri', 'Tampilan ringkasan')}>
              {VIEWS.map(([path, label]) => <a key={path} href={`#${path}`} aria-current={(path === '/' ? !view : route.startsWith(path)) ? 'page' : undefined}>{label}</a>)}
            </nav>
          )}
        </div>
        {recovered && <Notice tone="warn">{t('Son kayıt dosyası bozulmuştu, bir önceki açıldı. Son yaptığınız işlem eksik olabilir, kontrol edin.', 'Berkas catatan terakhir rusak; yang sebelumnya dibuka. Periksa apakah perubahan terakhir hilang.')}</Notice>}
        <Guard key={route}>{page}</Guard>
      </main>
      {adding && <TxnForm onClose={() => setAdding(false)} />}
    </div>
  );
}
