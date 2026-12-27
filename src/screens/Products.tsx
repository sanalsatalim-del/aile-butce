// Phone app: what was bought, how much, where and at what price, and shopping without a receipt typed in by hand.
import { useMemo, useState, useSyncExternalStore } from 'react';
import { doc, serverTimestamp, type WriteBatch } from '../fs';
import { db, objects, store } from '../store';
import { commitChunks, errorText, newId, ownerFields, useData } from '../data';
import { AmountInput, Empty, Field, Icon, Money, Notice, Segmented, Sheet, useToast } from '../ui';
import { LineFigure, percent } from '../figures';
import { formatDateTR, formatMonthTR, isValidDate, monthKey, todayTR } from '../lib/dates';
import { divRound, formatTRY, sumMinor } from '../lib/money';
import { receiptCurrency, sha256Hex, type ReceiptDraft } from '../lib/documents';
import { amountsOf, priceStory, sumMarkets, sumProducts, toMilli, toPurchase, type Amounts, type ProductSum, type Purchase, type StoredLine } from '../lib/consumption';
import { parseQuantity, suggestProductCategory, toPurchaseLine, type BaseUnit } from '../lib/products';
import { fold } from '../lib/text';
import { LIQUID, type Txn } from '../lib/types';
import { catLabel, locale, t as T } from '../i18n';

const unitName = (u: BaseUnit) => (u === 'kg' ? 'kg' : u === 'l' ? T('litre', 'liter') : T('adet', 'buah'));
/** 1324 g → "1,32 kg", 500 ml → "500 ml", 30 pieces → "30 adet" */
function amountText(unit: BaseUnit, milli: number) {
  if (unit !== 'adet' && milli < 1000) return `${milli} ${unit === 'kg' ? 'g' : 'ml'}`;
  return `${(milli / 1000).toLocaleString(locale(), { maximumFractionDigits: 2 })} ${unitName(unit)}`;
}
const amountsText = (a: Amounts) => (['kg', 'l', 'adet'] as const).filter((u) => a[u]).map((u) => amountText(u, a[u]!)).join(' + ');
const perUnit = (p: Purchase) => `${formatTRY(p.unitMinor!)}/${unitName(p.unit!)}`;
const shortDate = (d: string) => formatDateTR(d, { day: 'numeric', month: 'short' });
const noShop = () => T('Market yazılmamış', 'Tanpa nama toko');

/** Product rows that belong to an expense still in the records, in lira. A deleted expense takes its products out of the sums. */
function usePurchases() {
  const { txns, documents } = useData();
  const version = useSyncExternalStore(store.subscribe, () => store.version);
  return useMemo(() => {
    const posted = new Set(txns.items.filter((t) => t.mine && t.status === 'posted').map((t) => t.id));
    const foreign = new Set(documents.items.filter((d) => d.reviewed?.type === 'receipt' && receiptCurrency(d.reviewed) !== 'TRY').map((d) => d.id));
    const mine = objects<StoredLine>('purchase_lines').filter((l) => l.txnId && posted.has(l.txnId));
    return { list: mine.filter((l) => !foreign.has(l.docId)).map(toPurchase), foreign: mine.filter((l) => foreign.has(l.docId)).length };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [txns.items, documents.items, version]);
}

function ProductRow({ p, onOpen }: { p: ProductSum; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className="row" onClick={onOpen}>
        <span className="title">{p.product}</span>
        <span className="meta">{[amountsText(p.amounts) || T('Miktar yazmıyor', 'Tanpa jumlah'), T(`${p.times} alış`, `${p.times} kali`)].join(' · ')}</span>
        <span className="amount">{formatTRY(p.totalMinor)}</span>
      </button>
    </li>
  );
}

export function Products() {
  const { txns } = useData();
  const { list, foreign } = usePurchases();
  const [view, setView] = useState<'products' | 'markets'>('products');
  const [picked, setMonth] = useState<string | null>(null); // null: not chosen yet, '': all time
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [shop, setShop] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const today = todayTR();
  const spent = useMemo(() => txns.items.filter((t) => t.mine && t.status === 'posted' && t.kind === 'expense' && t.date <= today && t.merchant?.trim()), [txns.items, today]);
  const months = useMemo(() => [...new Set([...list.map((p) => monthKey(p.date)), ...spent.map((t) => monthKey(t.date))])].sort().reverse(), [list, spent]);
  const month = picked ?? months[0] ?? '';
  const inMonth = (d: string) => !month || monthKey(d) === month;
  const shown = useMemo(() => list.filter((p) => inMonth(p.date)), [list, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const products = useMemo(() => sumProducts(shown), [shown]);
  const markets = useMemo(() => sumMarkets(spent.filter((t) => inMonth(t.date))), [spent, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = useMemo(() => {
    const g = new Map<string, ProductSum[]>();
    for (const p of products) { const c = p.category || 'Diğer'; g.set(c, [...(g.get(c) ?? []), p]); }
    return [...g].map(([name, items]) => ({ name, items, total: sumMinor(items.map((p) => p.totalMinor)) }))
      .sort((a, b) => Number(a.name === 'Diğer') - Number(b.name === 'Diğer') || b.total - a.total);
  }, [products]);
  const q = fold(find.trim());
  const found = q ? products.filter((p) => fold(p.product).includes(q) || shown.some((x) => x.key === p.key && fold(x.raw).includes(q))) : [];
  const marketTotal = sumMinor(markets.map((m) => m.totalMinor));

  return (
    <>
      <button className="btn secondary block" type="button" onClick={() => setAdding(true)}>{T('Pazar alışverişi ekle', 'Tambah belanja pasar')}</button>
      {months.length === 0 ? (
        <Empty title={T('Henüz ürün yok', 'Belum ada produk')}><p className="small muted">{T('Fiş okuttuğunuzda veya pazar alışverişi eklediğinizde ürünler burada görünür.', 'Produk muncul di sini setelah Anda membaca struk atau menambah belanja pasar.')}</p></Empty>
      ) : (
        <>
          <div className="products-tools">
            <Segmented label={T('Görünüm', 'Tampilan')} value={view} onChange={setView} options={[['products', T('Ürünler', 'Produk')], ['markets', T('Marketler', 'Toko')]]} />
            <select className="pill-select" aria-label={T('Dönem', 'Periode')} value={month} onChange={(e) => setMonth(e.target.value)}>
              {months.map((m) => <option key={m} value={m}>{formatMonthTR(m)}</option>)}
              <option value="">{T('Tüm zamanlar', 'Semua waktu')}</option>
            </select>
          </div>
          {view === 'products' ? (
            <>
              <input className="find" type="search" aria-label={T('Ürün ara', 'Cari produk')} placeholder={T('Ürün ara', 'Cari produk')} value={find} onChange={(e) => setFind(e.target.value)} />
              {q ? (found.length ? <ul className="rows" aria-label={T('Bulunan ürünler', 'Produk ditemukan')}>{found.map((p) => <ProductRow key={p.key} p={p} onOpen={() => setOpen(p.key)} />)}</ul>
                : <p className="small muted" style={{ padding: '0 4px' }}>{T('Bu dönemde böyle bir ürün yok.', 'Tidak ada produk seperti itu di periode ini.')}</p>)
                : products.length === 0 ? <p className="small muted" style={{ padding: '0 4px' }}>{T('Bu dönemde ürün yok.', 'Tidak ada produk di periode ini.')}</p>
                : groups.map((g, i) => (
                  <details key={month + g.name} className="group product-group" open={i === 0}>
                    <summary><span>{catLabel(g.name)}<small className="muted">{T(`${g.items.length} ürün`, `${g.items.length} produk`)}</small></span><strong>{formatTRY(g.total)}</strong><Icon name="chevronDown" size={16} /></summary>
                    <ul className="rows" aria-label={catLabel(g.name)}>{g.items.map((p) => <ProductRow key={p.key} p={p} onOpen={() => setOpen(p.key)} />)}</ul>
                  </details>
                ))}
              {foreign > 0 && <p className="small muted" style={{ padding: '0 4px' }}>{T(`Yabancı para birimindeki fişlerin ${foreign} ürünü burada yok.`, `${foreign} produk dari struk mata uang asing tidak ditampilkan.`)}</p>}
            </>
          ) : markets.length === 0 ? <p className="small muted" style={{ padding: '0 4px' }}>{T('Bu dönemde market adı yazılı gider yok.', 'Tidak ada pengeluaran dengan nama toko di periode ini.')}</p> : (
            <ul className="rows" aria-label={T('Marketler', 'Toko')}>
              {markets.map((m) => (
                <li key={m.key}>
                  <button type="button" className="row" onClick={() => setShop(m.key)}>
                    <span className="title">{m.market}</span>
                    <span className="meta">{T(`${m.times} alışveriş`, `${m.times} kali belanja`)} · {percent(Math.round((m.totalMinor / marketTotal) * 100))}</span>
                    <span className="amount">{formatTRY(m.totalMinor)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {shop !== null && <ShopSheet name={markets.find((m) => m.key === shop)?.market ?? ''} month={month} list={shown.filter((p) => p.marketKey === shop)} onOpen={setOpen} onClose={() => setShop(null)} />}
      {open !== null && <ProductSheet list={list.filter((p) => p.key === open)} month={month} onClose={() => setOpen(null)} />}
      {adding && <ManualPurchase onClose={() => setAdding(false)} />}
    </>
  );
}

const periodName = (month: string) => (month ? formatMonthTR(month) : T('Tüm zamanlar', 'Semua waktu'));

function ShopSheet({ name, month, list, onOpen, onClose }: { name: string; month: string; list: Purchase[]; onOpen: (key: string) => void; onClose: () => void }) {
  const items = sumProducts(list);
  return (
    <Sheet title={name} onClose={onClose}>
      <p className="small muted">{T(`${periodName(month)}, buradan alınanlar`, `${periodName(month)}, dibeli di sini`)}</p>
      {items.length === 0 ? <p>{T('Bu alışverişlerin ürünleri kayıtlı değil.', 'Produk dari belanja ini tidak tercatat.')}</p>
        : <ul className="rows" aria-label={T('Buradan alınan ürünler', 'Produk dari toko ini')}>{items.map((p) => <ProductRow key={p.key} p={p} onOpen={() => onOpen(p.key)} />)}</ul>}
    </Sheet>
  );
}

function ProductSheet({ list, month, onClose }: { list: Purchase[]; month: string; onClose: () => void }) {
  const story = useMemo(() => priceStory(list), [list]);
  const period = list.filter((p) => !month || monthKey(p.date) === month);
  const rows = [...list].reverse().sort((a, b) => b.date.localeCompare(a.date));
  const [sum] = sumProducts(period);
  if (!list.length) return null;
  return (
    <Sheet title={list[0].product} onClose={onClose}>
      {sum && (
        <div className="receipt-sum">
          <span className="muted">{periodName(month)} · {T(`${sum.times} alış`, `${sum.times} kali`)}</span>
          <strong>{amountsText(amountsOf(period)) || formatTRY(sum.totalMinor)}</strong>
          {amountsText(sum.amounts) && <span>{formatTRY(sum.totalMinor)}</span>}
          {sum.unknown > 0 && <span className="small muted">{T(`${sum.unknown} alışın miktarı yazmıyor, toplama girmedi.`, `${sum.unknown} pembelian tanpa jumlah, tidak dihitung.`)}</span>}
        </div>
      )}
      {story && (
        <>
          <dl className="kv">
            <dt>{T('Son fiyat', 'Harga terakhir')}</dt><dd>{perUnit(story.last)}<br /><span className="small muted">{story.last.market || noShop()}, {shortDate(story.last.date)}{story.points.length > 1 && story.cheapest === story.last ? T(', en ucuzu bu', ', ini termurah') : ''}</span></dd>
            {story.before && <><dt>{T('Aynı yerde önceki', 'Sebelumnya di toko sama')}</dt><dd>{perUnit(story.before)}<br /><span className="small muted">{shortDate(story.before.date)}{story.change ? `, ${story.change > 0 ? T(`${percent(story.change / 10)} arttı`, `naik ${percent(story.change / 10)}`) : T(`${percent(-story.change / 10)} düştü`, `turun ${percent(-story.change / 10)}`)}` : T(', aynı fiyat', ', harga sama')}</span></dd></>}
            {story.cheapest !== story.last && <><dt>{T('En ucuz', 'Termurah')}</dt><dd>{perUnit(story.cheapest)}<br /><span className="small muted">{story.cheapest.market || noShop()}, {shortDate(story.cheapest.date)}</span></dd></>}
          </dl>
          {story.points.length > 1 && (
            <section aria-label={T('Fiyat grafiği', 'Grafik harga')}>
              <p className="small muted">{T(`1 ${unitName(story.unit)} fiyatı, alış sırasıyla. Marketi görmek için dokunun.`, `Harga per ${unitName(story.unit)}, urut pembelian. Ketuk untuk melihat toko.`)}</p>
              <LineFigure title={T('Birim fiyat', 'Harga satuan')} moments={story.points.map((p) => ({ short: shortDate(p.date), full: `${shortDate(p.date)}, ${p.market || noShop()}` }))}
                lines={[{ name: `1 ${unitName(story.unit)}`, color: 'var(--accent)', values: story.points.map((p) => p.unitMinor!) }]} />
            </section>
          )}
        </>
      )}
      <ul className="receipt-items" aria-label={T('Alışlar', 'Pembelian')}>
        {rows.map((p) => (
          <li key={p.id}>
            <span>{p.raw}<br /><span className="small muted">{[formatDateTR(p.date, { day: 'numeric', month: 'short', ...(p.date.slice(0, 4) === todayTR().slice(0, 4) ? {} : { year: 'numeric' }) }), p.market || noShop(), p.unit && p.milli ? amountText(p.unit, p.milli) : ''].filter(Boolean).join(' · ')}</span></span>
            <span style={{ textAlign: 'right' }}>{p.totalMinor === null ? '—' : formatTRY(p.totalMinor)}{p.unitMinor && p.milli !== 1000 ? <><br /><span className="small muted">{perUnit(p)}</span></> : null}</span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

// ---------- shopping without a receipt ----------
/** Kept as an approved receipt that was typed instead of photographed, so the backup, the CSV and every sum already know it. */
type ManualDraft = ReceiptDraft & { manual: true };
interface Item { id: number; name: string; quantity: string; unit: string; total: number | null }
const blank = (unit = 'KG'): Item => ({ id: Math.random(), name: '', quantity: '', unit, total: null });

export function ManualPurchase({ onClose }: { onClose: () => void }) {
  const { user, profile, accounts } = useData();
  const { list } = usePurchases();
  const toast = useToast();
  const payable = accounts.items.filter((a) => a.mine && !a.archived && (LIQUID.includes(a.type) || a.type === 'credit_card'));
  const [market, setMarket] = useState(T('Pazar', 'Pasar'));
  const [date, setDate] = useState(todayTR());
  const [accountId, setAccountId] = useState((payable.find((a) => a.type === 'cash') ?? payable[0])?.id ?? '');
  const [items, setItems] = useState<Item[]>([blank()]);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const names = useMemo(() => [...new Set(list.map((p) => p.product))].sort((a, b) => a.localeCompare(b, 'tr')), [list]);

  const used = items.filter((x) => x.name.trim() || x.quantity.trim() || x.total !== null);
  const bad = (x: Item) => (!x.name.trim() ? T('Ürünün adını yazın.', 'Tulis nama produk.') : !x.total || x.total <= 0 ? T('Ödediğiniz tutarı yazın.', 'Tulis jumlah yang dibayar.')
    : x.quantity.trim() && !toMilli(parseQuantity(x.quantity)) ? T('Miktarı sayıyla yazın, örneğin 1,5.', 'Tulis jumlah dengan angka, misalnya 1,5.') : null);
  const total = sumMinor(used.map((x) => x.total ?? 0));
  const dateError = !isValidDate(date) || date > todayTR() ? T('Bugün veya daha önceki bir tarih seçin.', 'Pilih hari ini atau tanggal sebelumnya.') : null;
  const set = (id: number, p: Partial<Item>) => setItems((all) => all.map((x) => (x.id === id ? { ...x, ...p } : x)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (!user || busy || !used.length || used.some(bad) || dateError || !payable.some((a) => a.id === accountId)) return;
    setBusy(true);
    const own = ownerFields(user.uid, profile?.familyId), id = newId('documents'), txnId = `rcp_${id}`, merchant = market.trim().slice(0, 80);
    const lines = used.map((x) => {
      const quantity = parseQuantity(x.quantity.trim() || null), milli = toMilli(quantity);
      return { rawName: x.name.trim().slice(0, 200), quantity, unit: quantity ? x.unit : null, unitPriceMinor: milli ? Number(divRound(BigInt(x.total!) * 1000n, BigInt(milli))) : null, discountMinor: null, lineTotalMinor: x.total!, category: suggestProductCategory(x.name) };
    });
    const reviewed: ManualDraft = { type: 'receipt', manual: true, merchant: merchant || null, date, currency: 'TRY', totalMinor: total, discountTotalMinor: null, lines, uncertainFields: [] };
    try {
      const sha256 = await sha256Hex(new TextEncoder().encode(`manual:${id}`).buffer as ArrayBuffer); // unique: two equal market days are two purchases
      await commitChunks([
        (b: WriteBatch) => b.set(doc(db, 'documents', id), { ...own, kind: 'receipt', status: 'uploaded', storagePath: `${user.uid}/${id}`, sha256, contentType: 'text/csv', createdAt: serverTimestamp() }),
        (b) => b.set(doc(db, 'transactions', txnId), { ...own, kind: 'expense', status: 'posted', date, accountId, amountMinor: total, category: 'Market', merchant, note: '', docId: id, createdAt: serverTimestamp() }),
        ...lines.map((l, i) => (b: WriteBatch) => b.set(doc(db, 'purchaseLines', `${id}_${i}`), { ...own, ...toPurchaseLine(l), txnId, docId: id, lineIndex: i, merchant, purchaseDate: date, createdAt: serverTimestamp() })),
        (b) => b.update(doc(db, 'documents', id), { status: 'approved', reviewed, approvedTxnIds: [txnId], approvedAt: serverTimestamp(), updatedAt: serverTimestamp() }),
      ]);
      toast(T('Alışveriş kaydedildi.', 'Belanja disimpan.'));
      onClose();
    } catch (err) { toast(errorText(err)); setBusy(false); }
  }

  const title = T('Pazar alışverişi', 'Belanja pasar');
  if (!payable.length) return <Sheet title={title} onClose={onClose}><Empty title={T('Önce bir hesap ekleyin', 'Tambahkan akun terlebih dahulu')}><a className="btn" href="#/borclar" onClick={onClose}>{T('Hesap ekle', 'Tambah akun')}</a></Empty></Sheet>;
  return (
    <Sheet title={title} onClose={onClose}>
      <form onSubmit={(e) => void save(e)} noValidate>
        <div className="two">
          <Field label={T('Nereden', 'Di mana')}>{(id) => <input id={id} value={market} maxLength={80} onChange={(e) => setMarket(e.target.value)} />}</Field>
          <Field label={T('Tarih', 'Tanggal')} error={tried ? dateError : null}>{(id) => <input id={id} type="date" value={date} max={todayTR()} onChange={(e) => setDate(e.target.value)} />}</Field>
        </div>
        <Field label={T('Ödendiği hesap', 'Akun pembayar')}>{(id) => <select id={id} value={accountId} onChange={(e) => setAccountId(e.target.value)}>{payable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}</Field>
        <datalist id="known-products">{names.map((n) => <option key={n} value={n} />)}</datalist>
        <ul className="product-lines manual-lines" aria-label={T('Ürünler', 'Produk')}>
          {items.map((x, i) => {
            const n = i + 1, error = tried && (used.includes(x) || !used.length) ? bad(x) : null, milli = toMilli(parseQuantity(x.quantity));
            return (
              <li key={x.id} className={error ? 'check-me' : undefined}>
                <input aria-label={T(`${n}. ürün`, `Produk ${n}`)} placeholder={T('Ürün, örneğin domates', 'Produk, misalnya tomat')} list="known-products" value={x.name} maxLength={200} onChange={(e) => set(x.id, { name: e.target.value })} />
                {items.length > 1 && <button type="button" className="btn ghost small" aria-label={T(`${n}. ürünü sil`, `Hapus produk ${n}`)} onClick={() => setItems((all) => all.filter((y) => y.id !== x.id))}>✕</button>}
                <div className="manual-figures">
                  <input aria-label={T(`${n}. ürün miktarı`, `Jumlah produk ${n}`)} placeholder={T('Miktar', 'Jumlah')} inputMode="decimal" autoComplete="off" value={x.quantity} onChange={(e) => set(x.id, { quantity: e.target.value })} />
                  <select aria-label={T(`${n}. ürün birimi`, `Satuan produk ${n}`)} value={x.unit} onChange={(e) => set(x.id, { unit: e.target.value })}><option value="KG">kg</option><option value="ADET">{unitName('adet')}</option><option value="L">{unitName('l')}</option></select>
                  <AmountInput id={`mt${x.id}`} label={T(`${n}. ürün tutarı`, `Harga produk ${n}`)} value={x.total} onChange={(v) => set(x.id, { total: v })} />
                </div>
                {error ? <p className="field-error" role="alert">{error}</p> : milli && x.total && milli !== 1000 ? <p className="small muted">{formatTRY(Number(divRound(BigInt(x.total) * 1000n, BigInt(milli))))}/{x.unit === 'KG' ? 'kg' : unitName(x.unit === 'L' ? 'l' : 'adet')}</p> : null}
              </li>
            );
          })}
        </ul>
        {/* at most 400 rows, as for a receipt: one save is one batch of 500 writes */}
        {items.length < 400 && <button type="button" className="btn secondary" onClick={() => setItems((all) => [...all, blank(all[all.length - 1]?.unit)])}>{T('Ürün ekle', 'Tambah produk')}</button>}
        <div className="receipt-sum"><span className="muted">{T('Toplam', 'Total')}</span><strong><Money minor={total} /></strong></div>
        {tried && !used.length && <Notice tone="warn">{T('En az bir ürün yazın.', 'Tulis minimal satu produk.')}</Notice>}
        <button className="btn block" type="submit" disabled={busy}>{T('Kaydet', 'Simpan')}</button>
      </form>
    </Sheet>
  );
}

/** Writes that take a hand-typed purchase away as a whole; null when `t` is anything else (a photographed receipt stays). */
export function manualRemoval(t: Txn, documents: { id: string; reviewed?: unknown }[]): ((b: WriteBatch) => void)[] | null {
  const d = t.docId && t.id === `rcp_${t.docId}` ? documents.find((x) => x.id === t.docId) : undefined;
  const r = d?.reviewed as Partial<ManualDraft> | undefined;
  if (!d || r?.manual !== true) return null;
  return [
    ...(r.lines ?? []).map((_, i) => (b: WriteBatch) => b.delete(doc(db, 'purchaseLines', `${d.id}_${i}`))),
    (b) => b.delete(doc(db, 'transactions', t.id)), (b) => b.delete(doc(db, 'documents', d.id)),
  ];
}
