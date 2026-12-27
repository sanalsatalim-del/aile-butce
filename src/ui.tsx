import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { formatIn, formatTRY, parseTRY, toInputTRY } from './lib/money';
import { altCur, getRates, loadRates, mainCur, setCurrency, withMain, type Cur } from './lib/currency';
import { formatDateTR } from './lib/dates';
import { t, tMsg } from './i18n';

/** Amount display. Debts are passed negative → "−₺1.234,56" in red; never relies on color alone (sign is always there). */
export function Money({ minor, sign, className = '' }: { minor: number; sign?: 'always'; className?: string }) {
  const tone = minor < 0 ? 'neg' : sign === 'always' && minor > 0 ? 'pos' : '';
  const alt = altCur();
  return <span className={`money ${tone} ${className}`}>{formatTRY(minor, { sign })}{alt && <small className="money-alt">{formatIn(minor, alt, { sign })}</small>}</span>;
}

/** Native modal dialog styled as a bottom sheet on phones. */
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId(); // unique: sheets can be nested
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className={`sheet${wide ? ' wide' : ''}`} onClose={onClose} onCancel={onClose} aria-labelledby={titleId}>
      <header className="sheet-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('Kapat', 'Tutup')}>✕</button>
      </header>
      <div className="sheet-body">{children}</div>
    </dialog>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`field${error ? ' has-error' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <p className="field-error" role="alert">{error}</p> : hint ? <p className="field-hint">{hint}</p> : null}
    </div>
  );
}

/** Turkish amount input. Keeps text while typing; reports kuruş or null. */
export function AmountInput({ id, value, onChange, allowNegative, required, autoFocus, unit = '₺', label }: { id: string; label?: string; value: number | null; onChange: (v: number | null) => void; allowNegative?: boolean; required?: boolean; autoFocus?: boolean; unit?: string }) {
  const [text, setText] = useState(value === null ? '' : toInputTRY(value));
  useEffect(() => {
    if (value !== parseTRY(text)) setText(value === null ? '' : toInputTRY(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div className="amount-input">
      <input id={id} aria-label={label} inputMode="decimal" autoComplete="off" placeholder="0,00" value={text} required={required} autoFocus={autoFocus}
        onChange={(e) => {
          setText(e.target.value);
          const v = parseTRY(e.target.value);
          onChange(v !== null && !allowNegative && v < 0 ? null : v);
        }} />
      <span aria-hidden="true">{unit}</span>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><p className="empty-title">{title}</p>{children}</div>;
}

export function Notice({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'error' | 'sim'; children: ReactNode }) {
  return <div className={`notice ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}

/** Toasts for async write errors (writes are not awaited, see data.tsx). */
const ToastCtx = createContext<(msg: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msgs, setMsgs] = useState<{ id: number; text: string }[]>([]);
  const show = (text: string) => {
    const id = Date.now() + Math.random();
    setMsgs((m) => [...m, { id, text }]);
    setTimeout(() => setMsgs((m) => m.filter((x) => x.id !== id)), 5000);
  };
  return (
    <ToastCtx.Provider value={show}>
      {children}
      <div className="toasts" aria-live="polite">{msgs.map((m) => <div key={m.id} className="toast">{tMsg(m.text)}</div>)}</div>
    </ToastCtx.Provider>
  );
}

/** Compact debt-reduction chip: the state in words; the bar under the figures repeats it visually. */
export function DebtChip({ ratio, state, label }: { ratio: number; state: 'no-debt' | 'new-debt' | 'increased' | 'progress'; label: string }) {
  const pct = Math.floor(Math.min(1, Math.max(0, ratio)) * 100);
  const tone = state === 'new-debt' || state === 'increased' ? 'bad' : pct > 0 || state === 'no-debt' ? 'good' : 'plain';
  return (
    <span className={`chip ${tone}`} role="progressbar" aria-label={t('Borç ödeme durumu', 'Status pelunasan utang')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-valuetext={label}>
      {label}
    </span>
  );
}

// Drawn for this app on a 24 × 24 grid.
const SHAPES = {
  chevronDown: 'M5.5 9.5 12 16l6.5-6.5',
  chevronLeft: 'M14.5 5.5 8 12l6.5 6.5',
  chevronRight: 'M9.5 5.5 16 12l-6.5 6.5',
  download: 'M12 5v9M8 10.5l4 4 4-4M6 19h12',
  wallet: 'M4 8h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 8l11-3v3M15.5 13.5h1',
  card: 'M4 7h16v11H4zM4 11h16M7 15h4',
  bank: 'M5 10h14l-7-5zM6 19h12M8 10v9M12 10v9M16 10v9',
  calendar: 'M5 7h14v12H5zM5 11h14M9 4.5V8M15 4.5V8',
};
export type IconName = keyof typeof SHAPES;
/** Line icon beside a label or inside a labelled button; always decorative. */
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true"><path d={SHAPES[name]} /></svg>;
}

/** Display currency and the optional approximate second currency under amounts (profile menu, beside the language). */
export function CurrencySwitch() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const rates = getRates();
  const names: Record<Cur, string> = { TRY: t('Türk lirası (₺)', 'Lira Turki (₺)'), IDR: t('Endonezya rupisi (Rp)', 'Rupiah (Rp)'), USD: t('ABD doları ($)', 'Dolar AS ($)') };
  const change = async (next: { main: Cur; alt: Cur | 'none' }) => {
    if (next.main === 'TRY' && next.alt === 'none') return setCurrency(next);
    setBusy(true);
    try {
      await loadRates();
      setCurrency(next);
    } catch {
      toast(t('Döviz kuru alınamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.', 'Kurs tidak dapat diambil. Periksa koneksi internet Anda lalu coba lagi.'));
    } finally { setBusy(false); }
  };
  const opts = (['TRY', 'IDR', 'USD'] as const).map((c) => <option key={c} value={c}>{names[c]}</option>);
  return (
    <div className="currency-switch">
      <label>
        <span className="small muted">{t('Tutarları göster', 'Tampilkan jumlah dalam')}</span>
        <select className="pill-select" disabled={busy} value={mainCur()} onChange={(e) => void change(withMain(e.target.value as Cur))}>{opts}</select>
      </label>
      <label>
        <span className="small muted">{t('Altında karşılığı', 'Padanan di bawahnya')}</span>
        <select className="pill-select" disabled={busy} value={altCur() ?? 'none'} onChange={(e) => void change({ main: mainCur(), alt: e.target.value as Cur | 'none' })}>
          <option value="none">{t('Gösterme', 'Jangan tampilkan')}</option>{opts.filter((o) => o.key !== mainCur())}
        </select>
      </label>
      {rates && (mainCur() !== 'TRY' || altCur()) && (
        <p className="small muted">{t(
          `Yaklaşık değer. Kayıtlar TL olarak tutulur ve TL girilir. Kur ${formatDateTR(rates.date)}: 100 ₺ = ${formatIn(10_000, 'IDR').slice(1)}, ${formatIn(10_000, 'USD').slice(1)} (Avrupa Merkez Bankası).`,
          `Nilai perkiraan. Catatan disimpan dan diisi dalam lira (TL). Kurs ${formatDateTR(rates.date)}: 100 ₺ = ${formatIn(10_000, 'IDR').slice(1)}, ${formatIn(10_000, 'USD').slice(1)} (Bank Sentral Eropa).`,
        )}</p>
      )}
    </div>
  );
}
