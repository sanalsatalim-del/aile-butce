import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { addTxn, onboard } from './fixtures';

// The Android side (MainActivity.Bridge) replaced by one that keeps its file in localStorage.
const phone = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as Record<string, unknown>, L = localStorage;
  w.AileTelefon = {
    load: (prev: boolean) => L.getItem(prev ? 'f-prev' : 'f') ?? '',
    save: (s: string) => { if (L.getItem('disk-full')) return false; const o = L.getItem('f'); if (o) L.setItem('f-prev', o); L.setItem('f', s); return true; },
    receipt: (prompt: string, gallery: boolean) => { L.setItem('sent', JSON.stringify([prompt.slice(0, 20), gallery])); },
    clipboard: () => L.getItem('clip') ?? '', copy: (s: string) => L.setItem('clip', s),
    shared: () => { const s = L.getItem('shared') ?? ''; L.removeItem('shared'); return s; },
    download: (name: string, type: string, b64: string) => { L.setItem('dl', JSON.stringify([name, type, new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))])); return true; },
    ai: () => L.getItem('ai') ?? '{}', aiAnswer: () => { const s = L.getItem('ai-answer') ?? ''; L.removeItem('ai-answer'); L.setItem('ai', JSON.stringify({ connected: true, email: 'a@example.com' })); return s; },
    aiDone: () => L.setItem('did', 'done'), aiConnect: () => L.setItem('ai', JSON.stringify({ state: 'signing' })), aiDisconnect: () => L.setItem('ai', '{}'), aiAgain: () => L.setItem('did', 'again'), aiInApp: () => L.setItem('did', 'app'),
    backup: (day: string, json: string) => { L.setItem('yedek', json); L.setItem('yedek-gun', day); L.setItem('yedek-durum', JSON.stringify({ ...JSON.parse(L.getItem('yedek-durum') ?? '{}'), at: Date.now(), farAt: Date.now() })); setTimeout(() => window.dispatchEvent(new Event('backup-state')), 0); },
    backupStatus: () => L.getItem('yedek-durum') ?? '{}', backupElsewhere: () => { L.setItem('yedek-durum', JSON.stringify({ place: 'drive' })); window.dispatchEvent(new Event('backup-now')); },
    backupElsewhereOff: () => { L.setItem('yedek-durum', JSON.stringify({ at: Date.now() })); window.dispatchEvent(new Event('backup-state')); }, backupForget: () => L.setItem('unut', '1'),
    version: () => '1.0',
  };
});
const go = (page: Page, tab: string) => page.getByRole('navigation', { name: 'Ana menü' }).getByRole('link', { name: tab }).click();
const set = (page: Page, k: string, v: string) => page.evaluate(([a, b]) => localStorage.setItem(a, b), [k, v]);
const get = (page: Page, k: string) => page.evaluate((a) => localStorage.getItem(a), k);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Istanbul' });
const answer = (no: number, name: string) => `fis_no;tarih;market;para_birimi;fis_toplami;fis_indirimi;urun;miktar;birim;birim_fiyat;indirim;tutar;kategori;emin_degil
${no};${today()};${name};TRY;72,50;;SÜT;1;AD;;;42,50;Süt ve kahvaltılık;
${no};${today()};${name};TRY;72,50;;EKMEK;2;AD;15,00;;30,00;Ekmek ve unlu mamul;`;

test('the whole phone app, without a server', async ({ page, context }) => {
  const outside: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith('http://localhost:4174') && !/^(data|blob):/.test(r.url())) outside.push(r.url()); });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await phone(page);
  await page.goto('/');
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results/tel-1-ilk.png' });
  await onboard(page, '500', '10.000');
  await context.setOffline(false);
  await addTxn(page, { amount: '250', note: 'Pazar', from: 'Nakit' });
  await page.screenshot({ path: 'test-results/tel-2-ozet.png', fullPage: true });

  // camera → ChatGPT; back with the instruction still on the clipboard: nothing; with the answer: the confirmation opens
  await go(page, 'Belgeler');
  await page.screenshot({ path: 'test-results/tel-3-belgeler.png' });
  await page.getByRole('button', { name: 'Fişi çek' }).click();
  expect(JSON.parse((await get(page, 'sent'))!)).toEqual(['Ekteki fiş fotoğrafı', false]);
  const back = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const sheet = page.getByRole('dialog', { name: 'Fiş' });
  await back(); await page.waitForTimeout(300);
  await expect(sheet).toBeHidden();
  await set(page, 'clip', answer(1, 'Köy Market'));
  await back();
  await expect(sheet.getByText('₺72,50').first()).toBeVisible();
  await page.screenshot({ path: 'test-results/tel-4-onay.png' });
  await sheet.getByLabel('Ödendiği hesap').selectOption({ label: 'Banka hesabı' });
  { const b = sheet.getByRole('button', { name: 'Onayla', exact: true }); await b.focus(); await page.keyboard.press('Enter'); }
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('list', { name: 'Belgeler' }).getByText('Onaylandı', { exact: true })).toHaveCount(1);

  // an answer shared from ChatGPT while the app is open
  await set(page, 'shared', answer(1, 'Şok'));
  await page.evaluate(() => window.dispatchEvent(new Event('app-shared')));
  await expect(sheet.getByText(/Şok/)).toBeVisible();
  await sheet.getByRole('button', { name: 'Kapat' }).click();

  // closed and opened again: everything is still there
  await page.reload();
  await go(page, 'Hareketler');
  await expect(page.getByRole('button', { name: /Köy Market/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Pazar/ })).toHaveCount(1);

  // a full phone: told, and nothing half-saved
  await set(page, 'disk-full', '1');
  await addTxn(page, { amount: '99', note: 'Sığmaz', from: 'Nakit' });
  await expect(page.getByText(/telefonda boş yer/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Sığmaz/ })).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem('disk-full'));

  // product list and backup into Downloads, everything deleted, backup brought back
  await go(page, 'Belgeler');
  await page.getByText('Kayıtlı ürünleri indir').click();
  await page.getByRole('region', { name: 'Ürünleri CSV indir' }).getByRole('button').click();
  await expect.poll(async () => (await get(page, 'dl')) ?? '').toContain('SÜT');
  await go(page, 'Ayarlar');
  await page.screenshot({ path: 'test-results/tel-5-ayarlar.png', fullPage: true });
  await page.getByRole('button', { name: 'JSON yedeğini indir' }).click();
  await expect.poll(async () => (await get(page, 'dl')) ?? '').toContain('aile-butce-yedek');
  const [name, , body] = JSON.parse((await get(page, 'dl'))!) as string[];
  await page.getByRole('button', { name: 'Tüm kayıtları sil' }).click();
  await page.getByRole('button', { name: 'Evet, hepsini sil' }).click();
  await expect(page.getByRole('heading', { name: 'Bugünkü durumunuz' })).toBeVisible();
  await page.locator('input[type=file][accept*=json]').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(body) });
  await page.getByRole('dialog').getByRole('checkbox').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Geri yükle' }).click();
  await go(page, 'Hareketler');
  await expect(page.getByRole('button', { name: /Köy Market/ })).toHaveCount(1);
  for (const [tab, id] of [['Borçlar', 6], ['Özet', 7]] as const) { await go(page, tab); await page.screenshot({ path: `test-results/tel-${id}.png`, fullPage: true }); }

  // a damaged file: the one before it is used (as it was before the last save)
  await addTxn(page, { amount: '5', note: 'Son kayıt', from: 'Nakit' });
  await set(page, 'f', '{"format":"aile-');
  await page.reload();
  await go(page, 'Hareketler');
  await expect(page.getByRole('button', { name: /Köy Market/ })).toHaveCount(1);
  // both damaged: says so and overwrites nothing
  await set(page, 'f', 'x'); await set(page, 'f-prev', 'y');
  await page.reload();
  await expect(page.getByText(/Hiçbir şey silinmedi/)).toBeVisible();
  expect(await get(page, 'f')).toBe('x');

  expect(outside).toEqual([]);
  expect(errors.filter((e) => !/JSON|Unexpected/.test(e))).toEqual([]);
});

test('a receipt before any account exists: the chosen account is opened with the expense', async ({ page }) => {
  await phone(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Boş başla' }).click();
  await go(page, 'Belgeler');
  await page.getByRole('button', { name: 'Fişi çek' }).click();
  await set(page, 'clip', answer(5, 'Köy Market'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const sheet = page.getByRole('dialog', { name: 'Fiş' });
  await expect(sheet.getByText('Önce ödendiği hesabı seçin.')).toBeVisible();
  await page.screenshot({ path: 'test-results/tel-hesapsiz.png' });
  await sheet.getByLabel('Ödendiği hesap').selectOption({ label: 'Kredi kartı' });
  await sheet.getByRole('button', { name: 'Onayla' }).click();
  await expect(sheet).toBeHidden();
  await go(page, 'Borçlar');
  await expect(page.getByText('Kredi kartı').filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/72,50/).filter({ visible: true }).first()).toBeVisible();
  await page.screenshot({ path: 'test-results/tel-hesapsiz-2.png' });
  await page.reload();
  await go(page, 'Hareketler');
  await expect(page.getByText('Köy Market').filter({ visible: true }).first()).toBeVisible();
});

test('an older answer on the clipboard does not open as the new receipt', async ({ page }) => {
  await phone(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Boş başla' }).click();
  await go(page, 'Belgeler');
  await set(page, 'clip', answer(7, 'Eski Market'));
  await page.getByRole('button', { name: 'Fişi çek' }).click();
  const back = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await back(); await page.waitForTimeout(500); // between the camera and ChatGPT
  const sheet = page.getByRole('dialog', { name: 'Fiş' });
  await expect(sheet).toBeHidden();
  await set(page, 'clip', answer(8, 'Yeni Market'));
  await back();
  await expect(sheet.getByText('Yeni Market')).toBeVisible();
});

test('several receipts from the gallery: each gets its own confirmation, one after the other', async ({ page }) => {
  await phone(page);
  await page.goto('/');
  await onboard(page, '500', '10.000');
  await go(page, 'Belgeler');
  await page.getByRole('button', { name: 'Galeriden seç' }).click();
  expect(JSON.parse((await get(page, 'sent'))!)[1]).toBe(true);
  await page.screenshot({ path: 'test-results/tel-galeri.png' });
  const [head, ...one] = answer(1, 'Birinci Market').split('\n'), two = answer(2, 'İkinci Market').replaceAll('72,50', '95,00').split('\n').slice(1);
  await set(page, 'clip', [head, ...one, ...two].join('\n'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const sheet = page.getByRole('dialog', { name: 'Fiş' });
  for (const shop of ['Birinci Market', 'İkinci Market']) {
    await expect(sheet.getByText(shop)).toBeVisible();
    await sheet.getByRole('button', { name: 'Onayla' }).click();
  }
  await expect(sheet).toBeHidden();
  await go(page, 'Hareketler');
  for (const shop of ['Birinci Market', 'İkinci Market']) await expect(page.getByText(shop).filter({ visible: true }).first()).toBeVisible();
});

test('automatic backup: made by itself, brings everything back, a damaged file does not lose the records', async ({ page }) => {
  await phone(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Boş başla' }).click();
  const leave = () => page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); });
  await leave();
  expect(await get(page, 'yedek')).toBeNull(); // nothing recorded yet: no empty backup
  await go(page, 'Belgeler');
  await set(page, 'shared', answer(3, 'Yedek Market'));
  await page.evaluate(() => window.dispatchEvent(new Event('app-shared')));
  const sheet = page.getByRole('dialog', { name: 'Fiş' });
  await sheet.getByRole('combobox').selectOption({ label: 'Nakit' });
  await sheet.getByRole('button', { name: 'Onayla' }).click();
  await expect(sheet).toBeHidden();
  await leave();
  await expect.poll(async () => (await get(page, 'yedek')) ?? '').toContain('Yedek Market');
  expect(await get(page, 'yedek-gun')).toBe(today());

  await go(page, 'Ayarlar');
  await expect(page.getByText(/^Telefonda: \d/)).toBeVisible();
  await page.screenshot({ path: 'test-results/tel-yedek.png' });
  await page.getByRole('button', { name: 'Google Drive’a da yedekle' }).click();
  await expect(page.getByText(/^Google Drive: \d/)).toBeVisible();
  await page.screenshot({ path: 'test-results/tel-yedek-drive.png' });

  // the newest file empty: the one before opens, and says so
  await page.evaluate(() => localStorage.setItem('f', ''));
  await page.reload();
  await expect(page.getByText('bir önceki açıldı')).toBeVisible();
  await go(page, 'Hareketler');

  // a new phone: the automatic backup is enough
  const backup = (await get(page, 'yedek'))!;
  await page.evaluate(() => localStorage.clear());
  await page.goto('/'); await page.reload();
  await page.locator('input[type=file][accept*=json]').setInputFiles({ name: 'aile-butce-yedek.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Geri yükle', exact: true }).click();
  await go(page, 'Hareketler');
  await expect(page.getByRole('button', { name: /Yedek Market/ })).toHaveCount(1);
});

test('products: how much, where, at what price; market shopping typed in by hand', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await phone(page);
  await page.goto('/');
  await onboard(page, '5.000', '20.000');
  const views = page.getByRole('navigation', { name: 'Özet görünümleri' });
  await views.getByRole('link', { name: 'Ürünler' }).click();
  await expect(page.getByText('Henüz ürün yok')).toBeVisible();
  await go(page, 'Belgeler');
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Istanbul' }), month = day.slice(0, 8);
  const head = 'fis_no;tarih;market;para_birimi;fis_toplami;fis_indirimi;urun;miktar;birim;birim_fiyat;indirim;tutar;kategori;emin_degil\n';
  const receipts = [
    ['01', 'Şirin', '340,00', [['Salkım domates', '2', 'KG', '80,00', '160,00', 'Meyve ve sebze'], ['Baldo pirinç 2,5 kg', '1', 'AD', '140,00', '140,00', 'Temel gıda'], ['Ekmek', '', '', '', '40,00', 'Ekmek ve unlu mamul', 'evet']]],
    ['01', 'ŞİRİN', '220,00', [['SALKIM DOMATES', '2,5', 'KG', '88,00', '220,00', 'Meyve ve sebze']]],
  ] as const;
  for (const [i, [, market, total, lines]] of receipts.entries()) {
    await page.getByRole('button', { name: 'Fişi çek' }).click();
    await set(page, 'clip', head + lines.map(([n, q, u, p, t, c, unsure = '']) => `1;${i ? day : `${month}01`};${market};TRY;${total};;${n};${q};${u};${p};;${t};${c};${unsure}`).join('\n'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const sheet = page.getByRole('dialog', { name: 'Fiş' });
    await sheet.getByRole('button', { name: 'Onayla' }).click();
    await expect(sheet).toBeHidden();
  }

  await page.goto('/#/urunler');
  await expect(page.getByRole('heading', { name: 'Ürünler' })).toBeVisible();
  const veg = page.getByRole('list', { name: 'Meyve ve sebze' });
  await expect(veg.getByRole('button', { name: /Domates/ })).toContainText('4,5 kg · 2 alış');
  await expect(veg.getByRole('button', { name: /Domates/ })).toContainText('₺380,00');
  await expect(page.getByText('Pirinç')).toBeHidden();
  await page.getByText('Ekmek ve unlu mamul').click();
  await expect(page.getByRole('button', { name: /^Ekmek/ })).toContainText('Miktar yazmıyor · 1 alış');
  await page.getByText('Temel gıda').click();
  await expect(page.getByRole('button', { name: /Pirinç/ })).toContainText('2,5 kg');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0); // nothing sticks out sideways
  await page.waitForTimeout(500);
  await page.screenshot({ path: 'test-results/tel-urunler.png' });

  // by hand: errors first, then a purchase without a readable quantity too
  await page.getByRole('button', { name: 'Pazar alışverişi ekle' }).click();
  const form = page.getByRole('dialog', { name: 'Pazar alışverişi' });
  await form.getByRole('button', { name: 'Kaydet' }).click();
  await expect(form.getByText('En az bir ürün yazın.')).toBeVisible();
  await form.getByLabel('1. ürün', { exact: true }).fill('Domates');
  await form.getByLabel('1. ürün miktarı').fill('1,5');
  await form.getByLabel('1. ürün tutarı').fill('90');
  await expect(form.getByText('₺60,00/kg')).toBeVisible();
  await form.getByRole('button', { name: 'Ürün ekle' }).click();
  await form.getByLabel('2. ürün', { exact: true }).fill('Maydanoz');
  await form.getByLabel('2. ürün miktarı').fill('iki');
  await form.getByLabel('2. ürün birimi').selectOption('ADET');
  await form.getByRole('button', { name: 'Kaydet' }).click();
  await expect(form.getByText('Ödediğiniz tutarı yazın.')).toBeVisible();
  await form.getByLabel('2. ürün tutarı').fill('20');
  await expect(form.getByText('Miktarı sayıyla yazın, örneğin 1,5.')).toBeVisible();
  await form.getByLabel('2. ürün miktarı').fill('2');
  await expect(form.getByText('₺110,00')).toBeVisible();
  await page.screenshot({ path: 'test-results/tel-pazar.png' });
  await form.getByRole('button', { name: 'Kaydet' }).click();
  await expect(form).toBeHidden();
  await expect(veg.getByRole('button', { name: /Domates/ })).toContainText('6 kg · 3 alış');
  await expect(veg.getByRole('button', { name: /Maydanoz/ })).toContainText('2 adet · 1 alış');

  await veg.getByRole('button', { name: /Domates/ }).click();
  const tomato = page.getByRole('dialog', { name: 'Domates' });
  await expect(tomato.getByText('Son fiyat')).toBeVisible();
  await expect(tomato.getByRole('region', { name: 'Fiyat grafiği' }).locator('svg')).toBeVisible();
  await expect(tomato.getByRole('list', { name: 'Alışlar' }).getByRole('listitem')).toHaveCount(3);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: 'test-results/tel-urun.png' });
  await tomato.getByRole('button', { name: 'Kapat' }).click();

  await page.getByRole('radio', { name: 'Marketler' }).click();
  const shops = page.getByRole('list', { name: 'Marketler' });
  await expect(shops.getByRole('listitem')).toHaveCount(2);
  await expect(shops.getByRole('button', { name: /Ş.R.N/i })).toContainText('₺560,00');
  await page.screenshot({ path: 'test-results/tel-marketler.png' });
  await shops.getByRole('button', { name: /Ş.R.N/i }).click();
  await expect(page.getByRole('list', { name: 'Buradan alınan ürünler' }).getByRole('listitem')).toHaveCount(3);
  await page.getByRole('dialog').getByRole('button', { name: 'Kapat' }).click();
  await page.getByRole('radio', { name: 'Ürünler' }).click();
  await page.getByLabel('Ürün ara').fill('salkim');
  await expect(page.getByRole('list', { name: 'Bulunan ürünler' }).getByRole('listitem')).toHaveCount(1);

  // the hand-typed purchase is an ordinary expense, and deleting it takes its products and its record away
  await go(page, 'Hareketler');
  await page.getByRole('button', { name: /^Pazar/ }).click();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('dialog').getByRole('button', { name: 'Sil' }).click();
  await expect(page.getByRole('button', { name: /^Pazar/ })).toHaveCount(0);
  await page.reload();
  const left = await page.evaluate(() => { const t = JSON.parse(localStorage.getItem('f')!).tables; return [t.documents.length, t.purchase_lines.length]; });
  expect(left).toEqual([2, 4]);
  await page.goto('/#/urunler');
  await expect(page.getByRole('list', { name: 'Meyve ve sebze' }).getByRole('button', { name: /Domates/ })).toContainText('4,5 kg · 2 alış');

  // also from the + button
  await page.getByRole('button', { name: 'İşlem ekle' }).click();
  await page.getByRole('button', { name: 'Pazar alışverişi: ürünleri yaz' }).click();
  await expect(page.getByRole('dialog', { name: 'Pazar alışverişi' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('connected ChatGPT: read in the background, only the confirmation comes', async ({ page }) => {
  await phone(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Boş başla' }).click();
  await go(page, 'Belgeler');
  const ai = async (s: object) => { await set(page, 'ai', JSON.stringify(s)); await page.evaluate(() => window.dispatchEvent(new Event('ai-state'))); };
  await page.screenshot({ path: 'test-results/tel-bagla.png' });
  await page.getByRole('button', { name: 'ChatGPT ile devam et' }).click();
  await ai({ state: 'signing' });
  await expect(page.getByText('Tarayıcıda ChatGPT’ye giriş yapıp')).toBeVisible();
  await ai({ connected: true, email: 'a@example.com' });
  await expect(page.getByText('ChatGPT üyeliğiniz kullanılıyor')).toBeVisible();
  await page.screenshot({ path: 'test-results/tel-bagli.png' });
  await page.getByRole('button', { name: 'Fişi çek' }).click();
  expect(await get(page, 'clip')).toBeNull(); // nothing to copy
  await ai({ connected: true, state: 'reading', photos: 1 });
  await expect(page.getByRole('button', { name: 'Fişi çek' })).toBeDisabled();
  await page.screenshot({ path: 'test-results/tel-okunuyor.png' });
  // on another screen with a window open: not interrupted, then brought to the confirmation
  await go(page, 'Özet');
  await page.getByRole('button', { name: /ekle/i }).first().click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await set(page, 'ai-answer', answer(9, 'Arka Market'));
  await ai({ connected: true, answer: true });
  await page.waitForTimeout(1500);
  await expect(page.locator('dialog[open]')).toHaveCount(1);
  expect(new URL(page.url()).hash).not.toBe('#/belgeler');
  await page.locator('dialog[open]').getByRole('button', { name: 'Kapat' }).click();
  await expect(page.getByRole('dialog', { name: 'Fiş' }).getByText('Arka Market')).toBeVisible();
  await page.getByRole('dialog', { name: 'Fiş' }).getByRole('button', { name: 'Kapat' }).click();
  expect(await get(page, 'did')).toBe('done');
  // an answer without products: the same photo can be read again
  await set(page, 'ai-answer', answer(9, 'X').split('\n')[0]);
  await ai({ connected: true, answer: true, photos: 1 });
  await expect(page.getByText('Tabloda ürün satırı yok.')).toBeVisible();
  await ai({ connected: true, photos: 1 });
  await page.getByRole('button', { name: 'Yeniden dene' }).click();
  expect(await get(page, 'did')).toBe('again');
  // the limit is used up: the same photo can go to the ChatGPT app
  await ai({ connected: true, error: 'limit', photos: 1 });
  await expect(page.getByText('kullanım hakkı şimdilik doldu')).toBeVisible();
  await page.getByRole('button', { name: 'ChatGPT uygulamasında aç' }).click();
  expect(await get(page, 'did')).toBe('app');
});

test('no server address in the packed files', () => {
  const js = readFileSync('dist-phone/index.html', 'utf8').match(/assets\/index-[^"]+\.js/)![0];
  expect(readFileSync(`dist-phone/${js}`, 'utf8')).not.toMatch(/supabase\.co|createClient/);
});

test('overview pages: figures, forecast with a what-if, calendar', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await phone(page);
  await page.goto('/');
  await onboard(page, '5.000', '20.000');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Istanbul' });
  await addTxn(page, { amount: '1.500', note: 'Haftalık alışveriş', category: 'Market' });
  await addTxn(page, { kind: 'Gelir', amount: '4.000', note: 'Ek iş' });
  await addTxn(page, { amount: '700', note: 'İnternet faturası', planned: true });
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

  await page.goto('/#/');
  await page.getByText('Grafikler').click();
  await expect(page.getByRole('region', { name: 'Harcama dağılımı' })).toContainText('−₺1.500,00');
  const income = page.getByRole('region', { name: 'Gelen para' });
  await expect(income).toContainText('₺4.000,00');
  await income.getByLabel('Dönem').selectOption('yesterday');
  await expect(income).toContainText('₺0,00');
  await expect(page.getByRole('region', { name: 'Finansal denge' })).toContainText('%63'); // 2.500 of 4.000 kept
  await fits();
  await page.screenshot({ path: 'test-results/tel-ozet.png', fullPage: true });

  const views = page.getByRole('navigation', { name: 'Özet görünümleri' });
  await views.getByRole('link', { name: 'Analiz' }).click();
  await expect(page.getByRole('region', { name: 'Gelir ve gider' })).toContainText('+₺2.500,00');
  await page.getByRole('group', { name: 'Aylık gelir ve gider grafiği' }).getByRole('button').first().click();
  await expect(page.getByRole('list', { name: 'Harcama kategorileri' })).toContainText('Market');
  await page.getByLabel('Hareketlerde ara').fill('ek iş');
  await expect(page.getByText('1 hareket', { exact: true })).toBeVisible();
  await page.getByLabel('Hareketlerde ara').fill('');
  await fits();
  await page.screenshot({ path: 'test-results/tel-analiz.png', fullPage: true });

  await views.getByRole('link', { name: /tahmin/i }).click();
  const cash = page.getByRole('region', { name: 'Nakit tahmini' });
  await expect(cash).toContainText('₺26.800,00'); // 27.500 now, 700 planned
  await page.getByLabel(/^Her ay fazladan/).fill('-50000');
  await expect(cash).toContainText('₺23.800,00'); // 500 less in each of six months
  const chart = cash.getByRole('slider');
  await chart.focus();
  await chart.press('Home');
  await expect(cash).toContainText('Bugün');
  await fits();
  await page.screenshot({ path: 'test-results/tel-tahmin.png', fullPage: true });
  await page.getByRole('button', { name: 'Sıfırla' }).click();
  await expect(cash).not.toContainText('₺23.800,00');

  await views.getByRole('link', { name: 'Takvim' }).click();
  const grid = page.locator('.month-days');
  await expect(grid.locator('[aria-current=date]')).toHaveAttribute('aria-label', /5 kayıt/); // with the two opening balances
  await expect(page.getByRole('button', { name: /İnternet faturası/ })).toHaveCount(2); // the day and "Yaklaşanlar"
  await page.getByLabel('Gösterilen türler').selectOption('in');
  await expect(page.getByRole('button', { name: /İnternet faturası/ })).toHaveCount(0);
  await page.getByLabel('Gösterilen türler').selectOption('');
  await fits();
  await page.screenshot({ path: 'test-results/tel-takvim.png', fullPage: true });
  await page.getByRole('button', { name: 'Sonraki ay' }).click();
  await page.getByRole('button', { name: 'Bugüne dön' }).click();
  await expect(grid.locator('[aria-pressed=true]')).toHaveText(String(Number(today.slice(8))));
  await page.getByRole('button', { name: 'Bu güne kayıt ekle' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(errors).toEqual([]);
});
