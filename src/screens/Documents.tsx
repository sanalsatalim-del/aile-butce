import { useEffect, useMemo, useRef, useState } from 'react';
import { doc, fromRow, writeBatch, serverTimestamp, type DocumentSnapshot, type WriteBatch } from '../fs';
import { db, store } from '../store';
import { commitChunks, commitIfFresh, errorText, newId, ownerFields, useData, type DocRecord } from '../data';
import { AmountInput, Empty, Field, Money, Notice, Sheet, useToast } from '../ui';
import { PhoneAi } from './PhoneAi';
import { formatDateTR, isValidDate, todayTR } from '../lib/dates';
import { currencySymbol, formatMinorIn, formatTRY, formatTRYExact } from '../lib/money';
import { keepExplicit, matchChanged, missingFields, receiptCurrency, receiptDiscrepancy, suggestMatches, type ReceiptDraft, type ReceiptLine, type StatementDraft } from '../lib/documents';
import { downloadCsv, productCsvRows, type ProductRow, type ReceiptHead } from '../lib/csv';
import { PRODUCT_CATEGORIES, suggestProductCategory, toPurchaseLine } from '../lib/products';
import { LIQUID, type Txn } from '../lib/types';
import { catLabel, t as T } from '../i18n';

/** A receipt not saved yet, held in memory only; nothing is stored until approval. */
export interface PendingReceipt { id: string; sha256: string; draft: ReceiptDraft }

type Mine<T> = T & { mine: boolean };
/** Draft/reviewed data may come from another member's shared document: never render a non-string as text. */
const txt = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);

const snapTxn = (s: DocumentSnapshot): Txn | undefined => (s.exists() ? ({ ...s.data(), id: s.id } as Txn) : undefined);

// functions, not constants: the text follows the current language
const changed = () => T('Eşleşen kayıt siz incelerken değişti; listeyi kontrol edip yeniden seçin.', 'Catatan yang cocok berubah saat Anda meninjaunya; periksa daftar dan pilih ulang.');

const status = (s: DocRecord['status']) => ({
  uploaded: T('Okunmadı', 'Belum dibaca'), extracting: T('Okunuyor…', 'Sedang dibaca…'), extracted: T('Kontrol bekliyor', 'Menunggu pemeriksaan'),
  failed: T('Okunamadı', 'Tidak terbaca'), approved: T('Onaylandı', 'Dikonfirmasi'),
})[s];

/** The account a receipt was last paid from: preselected for the next one (this device only). */
const lastAccountKey = (uid: string) => `receipt-account:${uid}`;
const lastAccount = (uid?: string) => { try { return uid ? localStorage.getItem(lastAccountKey(uid)) : null; } catch { return null; } };
const rememberAccount = (uid: string, id: string) => { try { localStorage.setItem(lastAccountKey(uid), id); } catch { /* private mode: nothing remembered */ } };

/** One atomic batch is at most 500 writes; the rules allow 300 approved ids per document. */
const MAX_RECEIPT_LINES = 400;

const CURRENCIES = ['TRY', 'IDR', 'USD', 'EUR'];
/** Same shop text, date, currency and total as an approved receipt: most likely the same receipt photographed again. */
const sameReceipt = (a: ReceiptDraft, b: ReceiptDraft) => a.date === b.date && a.totalMinor === b.totalMinor && receiptCurrency(a) === receiptCurrency(b)
  && (a.merchant ?? '').trim().toLocaleLowerCase('tr-TR') === (b.merchant ?? '').trim().toLocaleLowerCase('tr-TR');
// A TRY receipt follows the display-currency setting; a foreign one is shown as printed, never converted again.
const ReceiptTotal = ({ r }: { r: ReceiptDraft }) => (receiptCurrency(r) === 'TRY'
  ? <Money minor={-(r.totalMinor as number)} /> : <>{formatMinorIn(-(r.totalMinor as number), receiptCurrency(r))}</>);

function ReceiptReview({ d, draft, setDraft, onDone }: { d: Mine<DocRecord>; draft: ReceiptDraft; setDraft: (x: ReceiptDraft) => void; onDone: () => void }) {
  const { user, accounts, txns, documents } = useData();
  const toast = useToast();
  const payable = accounts.items.filter((a) => a.mine && !a.archived && (LIQUID.includes(a.type) || a.type === 'credit_card'));
  const [accountId, setAccountId] = useState(() => (payable.find((a) => a.id === lastAccount(user?.uid)) ?? payable[0])?.id ?? '');
  // No account yet (the opening balance sheet was skipped): the chosen kind is opened together with the expense.
  const firstAccounts = payable.length ? [] : [['cash', T('Nakit', 'Tunai')], ['bank', T('Banka hesabı', 'Rekening bank')], ['credit_card', T('Kredi kartı', 'Kartu kredit')]] as const;
  const payingAccount = (
    <Field label={T('Ödendiği hesap', 'Akun pembayar')} hint={payable.length ? undefined : T('Henüz hesabınız yok; seçtiğiniz hesap açılır. Bakiyesini sonra girebilirsiniz.', 'Belum ada akun; akun yang dipilih akan dibuat. Saldonya dapat diisi nanti.')}>
      {(id) => <select id={id} value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">{T('Seçin', 'Pilih')}</option>{payable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}{firstAccounts.map(([type, name]) => <option key={type} value={type}>{name}</option>)}</select>}
    </Field>
  );
  const [category, setCategory] = useState('Market');
  const flags = new Set(missingFields(draft));
  const disc = receiptDiscrepancy(draft);
  const cur = receiptCurrency(draft);
  const fmt = (m: number) => formatMinorIn(m, cur);
  const sym = currencySymbol(cur);
  const receiptTotal = draft.totalMinor ?? (disc.missingLineTotals === 0 ? disc.linesSumMinor : null);
  // The ledger is in TRY: a foreign receipt is recorded at what left the account, typed by the user.
  const total = cur === 'TRY' ? receiptTotal : draft.chargedMinor ?? null;
  const twin = documents.items.find((x) => x.mine && x.id !== d.id && x.status === 'approved' && x.reviewed?.type === 'receipt' && sameReceipt(x.reviewed, draft));
  const myTxns = useMemo(() => txns.items.filter((t) => t.mine), [txns.items]);
  // Expenses linked to another receipt are offered too, flagged (a re-photographed receipt has new bytes).
  const matches = useMemo(() => (total && draft.date
    ? suggestMatches({ date: draft.date, description: draft.merchant, amountMinor: total, direction: 'debit' }, myTxns.filter((t) => t.accountId === accountId), `${d.id}#receipt`, 4)
    : { candidates: [], ambiguous: false }), [total, draft.date, draft.merchant, myTxns, d.id, accountId]); // same paying account only
  // Same defaults as statements: one clear match -> it; ambiguous or only already-linked lookalikes -> the user
  // must choose; no lookalike -> new expense. Recomputed whenever the candidates change.
  const fresh = matches.candidates.filter((c) => !c.alreadyMatched);
  const defaultLink = matches.ambiguous ? '' : fresh.length ? fresh[0].txn.id : matches.candidates.length ? '' : 'new';
  const [link, setLinkState] = useState<string>(defaultLink);
  // The value the user explicitly picked: it survives live candidate changes while still valid; anything else
  // (including an automatic fallback after the pick became invalid) is recomputed.
  const [explicit, setExplicit] = useState<string | undefined>();
  const setLink = (v: string) => { setExplicit(v); setLinkState(v); };
  // identity, rank and flags of every candidate: any change re-applies the default
  const matchKey = JSON.stringify([matches.ambiguous, matches.candidates.map((c) => [c.txn.id, c.score, c.alreadyMatched])]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const r = keepExplicit(link, explicit, ['new'], matches.candidates, defaultLink);
    setExplicit(r.picked);
    setLinkState(r.value);
  }, [matchKey]);
  /** The category shown and saved: the reader's or the user's, else a suggestion from the name ('' = the user cleared it). */
  const categoryOf = (l: ReceiptLine) => l.category ?? suggestProductCategory(l.rawName) ?? '';
  const setLine = (i: number, p: Partial<ReceiptLine>) => setDraft({ ...draft, lines: draft.lines.map((l, j) => (j === i ? { ...l, ...p, uncertain: false } : l)) });
  const tooMany = draft.lines.length > MAX_RECEIPT_LINES;
  const canApprove = Boolean(total && total > 0 && draft.currency !== null && draft.date && isValidDate(draft.date) && accountId && link && !tooMany);

  // A receipt just read opens as one short confirmation; the full form only on request, or when a value the expense
  // needs was not read (or is doubtful), so that nothing doubtful is approved at a glance.
  const [editing, setEditing] = useState(() => !total || cur !== 'TRY' || ['date', 'currency', 'total'].some((f) => flags.has(f)));
  const doubtful = draft.lines.filter((_, i) => flags.has(`lines.${i}`)).length;

  const [busy, setBusy] = useState(false);
  const running = useRef(false); // a double tap arrives before `busy` re-renders
  async function approve() {
    if (!user || !canApprove || running.current) return;
    if (link === 'new' && twin && !confirm(T('Aynı işyeri, tarih ve toplamla onaylanmış bir fiş var. Yine de yeni gider olarak eklensin mi?', 'Sudah ada struk terkonfirmasi dengan toko, tanggal, dan total yang sama. Tetap tambahkan sebagai pengeluaran baru?'))) return;
    const own = ownerFields(user.uid, d.familyId, 'private');
    // Deterministic id + one atomic batch: a retry or double tap can't create a second expense.
    const txnId = link === 'new' ? `rcp_${d.id}` : link;
    const matched = matches.candidates.find((c) => c.txn.id === link)?.txn;
    if (link !== 'new' && !matched) { toast(T('Seçilen kayıt artık bu fişle eşleşmiyor; yeniden seçin.', 'Catatan yang dipilih tidak lagi cocok dengan struk ini; pilih ulang.')); return; }
    const ops: ((b: WriteBatch) => void)[] = [];
    const first = firstAccounts.find(([type]) => type === accountId);
    const payId = first ? newId('accounts') : accountId;
    if (first) ops.push((b) => b.set(doc(db, 'accounts', payId), { ...own, name: first[1], type: first[0], limitMinor: null, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
    // The receipt has no record yet: it is created in the same batch, first (the expense and product rows check that
    // their document exists).
    ops.push((b) => b.set(doc(db, 'documents', d.id), { ...own, kind: 'receipt', status: 'uploaded', storagePath: d.storagePath, sha256: d.sha256, contentType: 'text/csv', createdAt: serverTimestamp() }));
    const merchant = (draft.merchant ?? '').slice(0, 80);
    if (!matched) {
      ops.push((b) => b.set(doc(db, 'transactions', txnId), { ...own, kind: 'expense', status: 'posted', date: draft.date!, accountId: payId, amountMinor: total!, category, merchant, note: '', docId: d.id, createdAt: serverTimestamp() }));
    } else {
      // Same purchase already recorded: link the receipt instead of adding a second expense. An existing receipt
      // link is kept; a scheduled item is now known to have happened.
      ops.push((b) => b.update(doc(db, 'transactions', txnId), {
        ...(matched.docId ? {} : { docId: d.id }), ...(matched.merchant ? {} : { merchant }),
        ...(matched.status === 'scheduled' ? { status: 'posted', date: draft.date!, manual: true } : {}),
        updatedAt: serverTimestamp(),
      }));
    }
    // A second photo of an already-receipted purchase keeps that receipt's product rows.
    const keepsRows = Boolean(matched?.docId && matched.docId !== d.id);
    if (!keepsRows) draft.lines.forEach((l, i) => {
      const pl = toPurchaseLine({ ...l, category: categoryOf(l) });
      ops.push((b) => b.set(doc(db, 'purchaseLines', `${d.id}_${i}`), { ...own, ...pl, txnId, docId: d.id, lineIndex: i, merchant: (draft.merchant ?? '').slice(0, 80), purchaseDate: draft.date!, createdAt: serverTimestamp() }));
    });
    ops.push((b) => b.update(doc(db, 'documents', d.id), { status: 'approved', reviewed: { ...draft, lines: draft.lines.map((l) => ({ ...l, category: categoryOf(l) || null })), totalMinor: receiptTotal }, approvedTxnIds: [txnId], approvedAt: serverTimestamp(), updatedAt: serverTimestamp() }));
    const done = link === 'new' ? T('Fiş onaylandı, gider eklendi.', 'Struk dikonfirmasi, pengeluaran ditambahkan.') : T('Fiş mevcut harekete bağlandı.', 'Struk ditautkan ke transaksi yang ada.');
    setBusy(true); running.current = true;
    try {
      if (matched) await commitIfFresh([`transactions/${txnId}`], ([s]) => (matchChanged(matched, snapTxn(s)) ? changed() : null), ops);
      else await commitChunks(ops, 500);
      rememberAccount(user.uid, payId);
      toast(done); onDone();
    } catch (e) { toast(errorText(e)); setBusy(false); running.current = false; }
  }

  return (
    <>
      {twin && <Notice tone="warn">{T('Bu fiş daha önce kaydedilmiş görünüyor (aynı işyeri, tarih ve toplam). Aynı fişse mevcut gidere bağlayın; yeni gider eklemek harcamayı iki kez sayar.', 'Struk ini tampaknya sudah pernah disimpan (toko, tanggal, dan total sama). Jika struknya sama, tautkan ke pengeluaran yang ada; menambah pengeluaran baru akan menghitungnya dua kali.')}</Notice>}
      {!editing && (
        <>
          <div className="receipt-sum">
            <span className="muted">{draft.merchant || T('İşyeri okunamadı', 'Toko tidak terbaca')}{draft.date ? ` · ${formatDateTR(draft.date)}` : ''}</span>
            <strong>{fmt(receiptTotal!)}</strong>
          </div>
          {draft.lines.length > 0 && !disc.ok && <Notice tone="warn">{T(`Ürünlerin toplamı ${fmt(disc.linesSumMinor)}, fişin toplamından farklı. Gider olarak fişin toplamı kaydedilir.`, `Total produk ${fmt(disc.linesSumMinor)}, berbeda dari total struk. Total struk yang dicatat sebagai pengeluaran.`)}</Notice>}
          {payingAccount}
          <details className="more">
            <summary>{T(`${draft.lines.length} ürün`, `${draft.lines.length} produk`)}{doubtful ? T(` · ${doubtful} tanesi net okunamadı`, ` · ${doubtful} kurang jelas`) : ''}</summary>
            <ul className="receipt-items" aria-label={T('Okunan ürünler', 'Produk terbaca')}>
              {draft.lines.map((l, i) => (
                <li key={i} className={flags.has(`lines.${i}`) ? 'check-me' : undefined}>
                  <span>{l.rawName}<br /><span className="small muted">{[[l.quantity, l.unit].filter(Boolean).join(' '), categoryOf(l) && catLabel(categoryOf(l))].filter(Boolean).join(' · ')}</span></span>
                  <span>{l.lineTotalMinor === null ? '—' : fmt(l.lineTotalMinor)}</span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      {editing && <>
      <div className="two">
        <Field label={T('İşyeri', 'Toko')} error={flags.has('merchant') ? T('Kontrol edin', 'Periksa') : null}>{(id) => <input id={id} value={draft.merchant ?? ''} onChange={(e) => setDraft({ ...draft, merchant: e.target.value || null, uncertainFields: draft.uncertainFields.filter((f) => f !== 'merchant') })} />}</Field>
        <Field label={T('Tarih', 'Tanggal')} error={flags.has('date') ? T('Kontrol edin', 'Periksa') : null}>{(id) => <input id={id} type="date" value={draft.date ?? ''} onChange={(e) => setDraft({ ...draft, date: e.target.value || null, uncertainFields: draft.uncertainFields.filter((f) => f !== 'date') })} />}</Field>
      </div>
      <Field label={T('Belge toplamı', 'Total dokumen')} error={flags.has('total') ? T('Kontrol edin', 'Periksa') : null}>{(id) => <AmountInput id={id} unit={sym} value={draft.totalMinor} onChange={(v) => setDraft({ ...draft, totalMinor: v, uncertainFields: draft.uncertainFields.filter((f) => f !== 'total') })} />}</Field>
      {cur !== 'TRY' && <Field label={T('Hesaptan çıkan tutar (₺)', 'Jumlah yang keluar dari akun (₺)')} hint={T('Kayıtlar TL tutulur; banka veya kart ekstresindeki TL tutarını yazın.', 'Catatan disimpan dalam TL; tulis jumlah TL dari rekening koran atau tagihan kartu.')}>{(id) => <AmountInput id={id} value={draft.chargedMinor ?? null} onChange={(v) => setDraft({ ...draft, chargedMinor: v })} />}</Field>}
      {/* one product per block: name, amount and category; the rarely needed figures stay folded */}
      <ul className="product-lines" aria-label={T('Ürün satırları', 'Baris produk')}>
        {draft.lines.map((l, i) => (
          <li key={i} className={flags.has(`lines.${i}`) ? 'check-me' : undefined}>
            <input aria-label={T(`Satır ${i + 1} ürün`, `Baris ${i + 1} produk`)} value={l.rawName} onChange={(e) => setLine(i, { rawName: e.target.value })} />
            <AmountInput id={`lt${i}`} label={T(`Satır ${i + 1} tutar`, `Baris ${i + 1} jumlah`)} unit={sym} value={l.lineTotalMinor} onChange={(v) => setLine(i, { lineTotalMinor: v })} />
            <select aria-label={T(`Satır ${i + 1} kategori`, `Baris ${i + 1} kategori`)} value={categoryOf(l)} onChange={(e) => setDraft({ ...draft, lines: draft.lines.map((x, j) => (j === i ? { ...x, category: e.target.value } : x)) })}>
              <option value="">{T('Kategori seçin', 'Pilih kategori')}</option>
              {PRODUCT_CATEGORIES.map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}
            </select>
            <button type="button" className="btn ghost small" aria-label={T(`Satır ${i + 1} sil`, `Hapus baris ${i + 1}`)} onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, j) => j !== i) })}>✕</button>
            <details>
              <summary>{[l.quantity, l.unit].filter(Boolean).join(' ') || T('Miktar yok', 'Tanpa kuantitas')}{l.discountMinor ? ` · ${T('indirim', 'diskon')} ${fmt(l.discountMinor)}` : ''}</summary>
              <div className="two">
                <Field label={T('Miktar', 'Kuantitas')}>{(id) => <input id={id} aria-label={T(`Satır ${i + 1} miktar`, `Baris ${i + 1} kuantitas`)} value={l.quantity ?? ''} onChange={(e) => setLine(i, { quantity: e.target.value || null })} />}</Field>
                <Field label={T('Birim', 'Satuan')}>{(id) => <input id={id} aria-label={T(`Satır ${i + 1} birim`, `Baris ${i + 1} satuan`)} value={l.unit ?? ''} onChange={(e) => setLine(i, { unit: e.target.value || null })} />}</Field>
                <Field label={T('Birim fiyat', 'Harga satuan')}>{() => <AmountInput id={`up${i}`} label={T(`Satır ${i + 1} fiyat`, `Baris ${i + 1} harga`)} unit={sym} value={l.unitPriceMinor} onChange={(v) => setLine(i, { unitPriceMinor: v })} />}</Field>
                <Field label={T('İndirim', 'Diskon')}>{() => <AmountInput id={`dc${i}`} label={T(`Satır ${i + 1} indirim`, `Baris ${i + 1} diskon`)} unit={sym} value={l.discountMinor} onChange={(v) => setLine(i, { discountMinor: v === null ? null : Math.abs(v) })} />}</Field>
              </div>
            </details>
          </li>
        ))}
      </ul>
      <button className="btn ghost small" onClick={() => setDraft({ ...draft, lines: [...draft.lines, { rawName: '', quantity: null, unit: null, unitPriceMinor: null, discountMinor: null, lineTotalMinor: null }] })}>{T('+ Satır ekle', '+ Tambah baris')}</button>
      <details className="more" open={flags.has('currency') || flags.has('discountTotal') || undefined}>
        <summary>{T('Para birimi ve genel indirim', 'Mata uang dan diskon keseluruhan')}: {cur}{draft.discountTotalMinor ? ` · ${fmt(draft.discountTotalMinor)}` : ''}</summary>
        <div className="two">
          <Field label={T('Para birimi', 'Mata uang')} error={flags.has('currency') ? T('Kontrol edin', 'Periksa') : null}>{(id) => (
            <select id={id} value={draft.currency ?? ''} onChange={(e) => setDraft({ ...draft, currency: e.target.value || null, uncertainFields: draft.uncertainFields.filter((f) => f !== 'currency') })}>
              {draft.currency === null && <option value="">{T('Seçin', 'Pilih')}</option>}
              {[...new Set([...CURRENCIES, cur])].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>)}
          </Field>
          <Field label={T('Genel indirim', 'Diskon keseluruhan')} error={flags.has('discountTotal') ? T('Kontrol edin', 'Periksa') : null}>{(id) => <AmountInput id={id} unit={sym} value={draft.discountTotalMinor} onChange={(v) => setDraft({ ...draft, discountTotalMinor: v === null ? null : Math.abs(v), uncertainFields: draft.uncertainFields.filter((f) => f !== 'discountTotal') })} />}</Field>
        </div>
      </details>
      {draft.lines.length > 0 && (disc.ok
        ? <Notice>{T('Satırların toplamı belge toplamıyla aynı:', 'Total baris sama dengan total dokumen:')} {fmt(disc.linesSumMinor)}.</Notice>
        : <Notice tone="warn">{T('Satırların toplamı', 'Total baris')} {fmt(disc.linesSumMinor)}{disc.documentTotalMinor !== null ? T(`, belge toplamı ${fmt(disc.documentTotalMinor)} (fark ${fmt(disc.diffMinor!)})`, `, total dokumen ${fmt(disc.documentTotalMinor)} (selisih ${fmt(disc.diffMinor!)})`) : T(', belge toplamı okunamadı', ', total dokumen tidak terbaca')}{disc.missingLineTotals ? T(`; ${disc.missingLineTotals} satırın tutarı eksik`, `; jumlah ${disc.missingLineTotals} baris tidak ada`) : ''}{T('. Gider olarak belge toplamı kaydedilir; satırları kontrol edin.', '. Total dokumen dicatat sebagai pengeluaran; periksa baris-barisnya.')}</Notice>)}
      <div className="two">
        {payingAccount}
        <Field label={T('Kategori', 'Kategori')}>{(id) => <select id={id} value={category} onChange={(e) => setCategory(e.target.value)}>{['Market', 'Tarım girdisi', 'Yeme-içme', 'Giyim', 'Sağlık', 'Diğer'].map((c) => <option key={c} value={c}>{catLabel(c)}</option>)}</select>}</Field>
      </div>
      </>}
      {matches.candidates.length > 0 && (
        <fieldset className="notice warn" style={{ border: 0, display: 'grid', gap: 4 }}>
          <legend style={{ fontWeight: 600, padding: 0 }}>{T('Bu alışveriş zaten kayıtlı olabilir', 'Pembelian ini mungkin sudah tercatat')}{matches.ambiguous ? T(' (birden fazla benzer kayıt)', ' (lebih dari satu catatan serupa)') : ''}</legend>
          {fresh.length === 0 && <span className="small">{T('Benzer gider başka bir fişe bağlı: aynı fişin ikinci fotoğrafıysa ona bağlayın; yeni gider eklemek harcamayı iki kez sayar.', 'Pengeluaran serupa sudah tertaut ke struk lain: jika ini foto kedua dari struk yang sama, tautkan ke sana; menambah pengeluaran baru akan menghitungnya dua kali.')}</span>}
          {matches.candidates.map((c) => ( // all of them: the right one may be the fifth
            <label key={c.txn.id} className="check" style={{ paddingTop: 4 }}>
              <input type="radio" name="link" checked={link === c.txn.id} onChange={() => setLink(c.txn.id)} />
              <span>{c.txn.merchant || c.txn.note || (c.txn.category && catLabel(c.txn.category)) || T('Gider', 'Pengeluaran')} · {formatDateTR(c.txn.date, { day: 'numeric', month: 'short' })} · {formatTRY(c.txn.amountMinor)}<br /><span className="small">{c.reasons.join(', ')} — {T('bu harekete bağla', 'tautkan ke transaksi ini')}</span></span>
            </label>
          ))}
          <label className="check" style={{ paddingTop: 4 }}><input type="radio" name="link" checked={link === 'new'} onChange={() => setLink('new')} /><span>{T('Hiçbiri; yeni gider oluştur', 'Tidak ada; buat pengeluaran baru')}</span></label>
        </fieldset>
      )}
      {tooMany && <Notice tone="error">{T(`Bir fişte en fazla ${MAX_RECEIPT_LINES} ürün satırı onaylanabilir.`, `Maksimal ${MAX_RECEIPT_LINES} baris produk dapat dikonfirmasi per struk.`)}</Notice>}
      <button className="btn block" disabled={!canApprove || busy} onClick={() => void approve()}>{!link ? T('Önce eşleşme seçin', 'Pilih kecocokan terlebih dahulu') : link === 'new' && !editing ? T('Onayla', 'Konfirmasi') : link === 'new' ? T(`Onayla ve ${total ? formatTRYExact(total) : ''} gider ekle`, `Konfirmasi dan tambah pengeluaran ${total ? formatTRYExact(total) : ''}`) : T('Onayla ve mevcut harekete bağla', 'Konfirmasi dan tautkan ke transaksi yang ada')}</button>
      {!canApprove && <p className="small muted">{total && draft.date && link && !tooMany && !accountId ? T('Önce ödendiği hesabı seçin.', 'Pilih dulu akun pembayar.') : T('Onaylamak için tarih, para birimi, toplam (TL dışı fişte hesaptan çıkan TL tutarı), hesap ve (benzer kayıt varsa) bir seçim gerekli.', 'Untuk mengonfirmasi, diperlukan tanggal, mata uang, total (untuk struk non-TL: jumlah TL yang keluar dari akun), akun, dan (jika ada catatan serupa) satu pilihan.')}</p>}
      {!editing && (
        <div className="btn-row">
          <button type="button" className="btn secondary" disabled={busy} onClick={() => setEditing(true)}>{T('Düzelt', 'Perbaiki')}</button>
        </div>
      )}
    </>
  );
}

/** Product rows the signed-in user may read (row-level security), with the receipt fields from its document. */
async function exportProducts(filter: { docId: string } | { from: string; to: string }, docs: DocRecord[]): Promise<number> {
  const lines = store.view('purchase_lines').map((r) => fromRow<Partial<ProductRow> & { docId: string; productKey?: string }>(r))
    .filter((l) => ('docId' in filter ? l.docId === filter.docId : l.purchaseDate! >= filter.from && l.purchaseDate! <= filter.to))
    .map((l): ProductRow => ({ docId: l.docId, lineIndex: l.lineIndex!, merchant: l.merchant ?? null, purchaseDate: l.purchaseDate!, rawName: l.rawName!, quantity: l.quantity ?? null, unitRaw: l.unitRaw ?? null,
      unitPriceMinor: l.unitPriceMinor ?? null, discountMinor: l.discountMinor ?? null, lineTotalMinor: l.lineTotalMinor ?? null, category: l.productKey ?? null })) // an empty column is absent in the row
    .sort((a, b) => (a.purchaseDate < b.purchaseDate ? -1 : a.purchaseDate > b.purchaseDate ? 1 : a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : a.lineIndex - b.lineIndex));
  const heads = new Map<string, ReceiptHead>();
  for (const x of docs) if (x.status === 'approved' && x.reviewed?.type === 'receipt') heads.set(x.id, { currency: receiptCurrency(x.reviewed), totalMinor: Number.isSafeInteger(x.reviewed.totalMinor) ? x.reviewed.totalMinor : null });
  const kept = lines.filter((l) => heads.has(l.docId)); // rows left behind by a receipt deleted in an older version
  if (!kept.length) return 0;
  const title = 'docId' in filter
    ? T(`Aile Bütçe — fiş ürünleri (${filter.docId})`, `Aile Bütçe — produk struk (${filter.docId})`)
    : T(`Aile Bütçe — fiş ürünleri, ${formatDateTR(filter.from)} – ${formatDateTR(filter.to)}`, `Aile Bütçe — produk struk, ${formatDateTR(filter.from)} – ${formatDateTR(filter.to)}`);
  const name = 'docId' in filter ? `${T('urunler', 'produk')}-${filter.docId}.csv` : `${T('urunler', 'produk')}-${filter.from}-${filter.to}.csv`;
  await downloadCsv(name, productCsvRows(kept, heads, title));
  return kept.length;
}

function ProductCsvButton({ docId }: { docId: string }) {
  const { documents } = useData();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn secondary" disabled={busy} onClick={async () => {
      setBusy(true);
      try { if (!(await exportProducts({ docId }, documents.items))) toast(T('Bu fişe ait ürün satırı yok (fiş başka bir fişin giderine bağlanmış olabilir).', 'Tidak ada baris produk untuk struk ini (struk mungkin ditautkan ke pengeluaran struk lain).')); }
      catch (e) { toast(errorText(e)); }
      setBusy(false);
    }}>{T('Ürünleri CSV indir', 'Unduh produk (CSV)')}</button>
  );
}

function ProductCsvRange() {
  const { documents } = useData();
  const toast = useToast();
  const [from, setFrom] = useState(todayTR().slice(0, 8) + '01');
  const [to, setTo] = useState(todayTR());
  const [busy, setBusy] = useState(false);
  const ok = isValidDate(from) && isValidDate(to) && from <= to;
  return (
    <section className="group" style={{ padding: 16, display: 'grid', gap: 12 }} aria-labelledby="csv-h">
      <h2 id="csv-h">{T('Ürünleri CSV indir', 'Unduh produk (CSV)')}</h2>
      <div className="two">
        <Field label={T('Başlangıç', 'Dari tanggal')}>{(id) => <input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label={T('Bitiş', 'Sampai tanggal')}>{(id) => <input id={id} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>
      </div>
      <button className="btn secondary" disabled={!ok || busy} onClick={async () => {
        setBusy(true);
        try { if (!(await exportProducts({ from, to }, documents.items))) toast(T('Bu tarih aralığında onaylanmış fiş ürünü yok.', 'Tidak ada produk struk terkonfirmasi pada rentang tanggal ini.')); }
        catch (e) { toast(errorText(e)); }
        setBusy(false);
      }}>{T('Ürünleri CSV indir', 'Unduh produk (CSV)')}</button>
      <p className="small muted">{T('Her ürün bir satırdır; yalnızca görmeye yetkili olduğunuz onaylı fişler. Dosya bu cihaza iner, bir yere gönderilmez.', 'Setiap produk satu baris; hanya struk terkonfirmasi yang boleh Anda lihat. Berkas diunduh ke perangkat ini, tidak dikirim ke mana pun.')}</p>
    </section>
  );
}

/** One saved document. */
function DocDetail({ d, onClose }: { d: Mine<DocRecord>; onClose: () => void }) {
  const toast = useToast();
  const shown = d.reviewed as ReceiptDraft | StatementDraft | null | undefined;
  async function remove() {
    if (!confirm(T('Belge kalıcı olarak silinsin mi? Onaylanmış giderler silinmez.', 'Hapus dokumen secara permanen? Pengeluaran yang sudah dikonfirmasi tidak dihapus.'))) return;
    // The receipt's product rows go with it, in the same batch (ids are `${docId}_${i}`; a missing id is a no-op).
    const b = writeBatch(db);
    const n = shown?.type === 'receipt' && Array.isArray(shown.lines) ? shown.lines.length : 0;
    for (let i = 0; i < n; i++) b.delete(doc(db, 'purchaseLines', `${d.id}_${i}`));
    await b.delete(doc(db, 'documents', d.id)).commit().catch((e) => toast(errorText(e)));
    onClose();
  }
  return (
    <Sheet title={d.kind === 'receipt' ? T('Fiş', 'Struk') : T('Ekstre', 'Rekening koran')} onClose={onClose} wide>
      <p className="small muted">{status(d.status)}{d.createdAt ? ` · ${formatDateTR(new Date(d.createdAt.toMillis()).toISOString().slice(0, 10))}` : ''}</p>
      {shown?.type === 'receipt' && <>
        <dl className="kv"><dt>{T('İşyeri', 'Toko')}</dt><dd>{txt(shown.merchant)}</dd><dt>{T('Tarih', 'Tanggal')}</dt><dd>{typeof shown.date === 'string' && isValidDate(shown.date) ? formatDateTR(shown.date) : ''}</dd><dt>{T('Toplam', 'Total')}</dt><dd>{Number.isSafeInteger(shown.totalMinor) ? <ReceiptTotal r={shown} /> : '—'}</dd><dt>{T('Ürün satırı', 'Baris produk')}</dt><dd>{Array.isArray(shown.lines) ? shown.lines.length : 0}</dd></dl>
        <ProductCsvButton docId={d.id} />
      </>}
      {shown?.type === 'statement' && <p>{T(`${Array.isArray(shown.lines) ? shown.lines.length : 0} satır işlendi.`, `${Array.isArray(shown.lines) ? shown.lines.length : 0} baris diproses.`)}</p>}
      <button className="btn danger" onClick={() => void remove()}>{T('Belgeyi sil', 'Hapus dokumen')}</button>
    </Sheet>
  );
}

/** A receipt just read: checked and approved by the user, or closed and forgotten. */
function NewReceipt({ pending, onClose }: { pending: PendingReceipt; onClose: () => void }) {
  const { user, profile } = useData();
  const [draft, setDraft] = useState(pending.draft);
  return (
    <Sheet title={T('Fiş', 'Struk')} onClose={onClose} wide>
      {!draft.lines.length && <Notice>{T('Ürün satırları okunamadı; fişle karşılaştırıp “+ Satır ekle” ile girebilirsiniz.', 'Baris produk tidak terbaca; bandingkan dengan struk lalu isi lewat “+ Tambah baris”.')}</Notice>}
      <ReceiptReview draft={draft} setDraft={setDraft} onDone={onClose}
        d={{ id: pending.id, ownerUid: user.uid, familyId: profile?.familyId ?? null, share: 'private', kind: 'receipt', status: 'uploaded', storagePath: `${user.uid}/${pending.id}`, sha256: pending.sha256, mine: true }} />
    </Sheet>
  );
}

export function Documents() {
  const { documents } = useData();
  const [openId, setOpenId] = useState<string | null>(null);
  // One at a time: a CSV can hold several receipts, each reviewed and approved on its own.
  const [queue, setQueue] = useState<PendingReceipt[]>([]);
  const pending = queue[0];
  const list = [...documents.items].sort((a, b) => (b.createdAt?.toMillis() ?? Date.now()) - (a.createdAt?.toMillis() ?? Date.now()));
  const open = list.find((x) => x.id === openId);
  const receipt = T('Fiş', 'Struk'), statement = T('Ekstre', 'Rekening koran');
  return (
    <>
      <PhoneAi onReceipts={(r) => setQueue((q) => [...q, ...r])} onExisting={setOpenId} />
      <details className="more">
        <summary>{T('Kayıtlı ürünleri indir', 'Unduh produk tersimpan')}</summary>
        <ProductCsvRange />
      </details>
      {list.length === 0 ? <Empty title={T('Henüz belge yok', 'Belum ada dokumen')}><p className="small muted">{T('“Fişi çek”e basın; okunan bilgileri kontrol edip onaylayın.', 'Tekan “Foto struk”; periksa data yang terbaca lalu konfirmasi.')}</p></Empty> : (
        <ul className="rows" aria-label={T('Belgeler', 'Dokumen')}>
          {list.map((x) => {
            const dr = x.reviewed as ReceiptDraft | StatementDraft | null | undefined;
            return (
              <li key={x.id}>
                <button type="button" className="row" onClick={() => setOpenId(x.id)}>
                  <span className="title">{dr?.type === 'receipt' ? txt(dr.merchant, receipt) || receipt : dr?.type === 'statement' ? txt(dr.institution, statement) || statement : x.kind === 'receipt' ? receipt : statement}</span>
                  <span className="meta"><span className="tag">{status(x.status)}</span></span>
                  <span className="amount">{dr?.type === 'receipt' && Number.isSafeInteger(dr.totalMinor) ? <ReceiptTotal r={dr} /> : null}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {open && <DocDetail key={open.id} d={open} onClose={() => setOpenId(null)} />}
      {pending && <NewReceipt key={pending.id} pending={pending} onClose={() => setQueue((q) => q.slice(1))} />}
    </>
  );
}
