import { expect, type Page } from '@playwright/test';

/** Default rows are Nakit + Banka hesabı. */
export async function onboard(page: Page, cash: string, bank: string) {
  await expect(page.getByRole('heading', { name: 'Bugünkü durumunuz' })).toBeVisible();
  await page.getByLabel('Eldeki nakit').fill(cash);
  await page.getByLabel('Bakiye').fill(bank);
  await page.getByRole('button', { name: 'Açılış bilançosunu kaydet' }).click();
  await expect(page.getByRole('region', { name: 'Genel durum' })).toBeVisible({ timeout: 20_000 });
}

export async function addTxn(page: Page, o: { kind?: 'Gider' | 'Gelir' | 'Transfer'; amount: string; from?: string; to?: string; note: string; planned?: boolean; posted?: boolean; date?: string; repeat?: string; category?: string }) {
  await page.getByRole('button', { name: 'İşlem ekle' }).click();
  const sheet = page.getByRole('dialog');
  if (o.kind && o.kind !== 'Gider') await sheet.getByRole('radio', { name: o.kind }).click();
  await sheet.getByLabel('Tutar').fill(o.amount);
  if (o.from) await sheet.getByLabel(o.kind === 'Gelir' ? 'Yattığı hesap' : 'Çıktığı hesap').selectOption({ label: o.from });
  if (o.to) await sheet.getByLabel('Gittiği hesap').selectOption({ label: o.to });
  if (o.category) await sheet.getByLabel('Kategori').selectOption({ label: o.category });
  if (o.date) await sheet.getByLabel('Tarih').fill(o.date);
  if (o.planned) await sheet.getByLabel('Durum').selectOption('scheduled');
  if (o.posted) await sheet.getByLabel('Durum').selectOption('posted'); // a future date defaults to planned
  await sheet.getByLabel('Not (isteğe bağlı)').fill(o.note);
  if (o.repeat) await sheet.getByLabel('Tekrar').selectOption({ label: o.repeat });
  await sheet.getByRole('button', { name: 'Kaydet' }).click();
  await expect(sheet).toBeHidden();
}
