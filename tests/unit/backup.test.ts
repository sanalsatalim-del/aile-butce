import { describe, expect, it } from 'vitest';
import { afterEach } from 'vitest';
import { backupMsg, checkBackup, excluded, reportHtml, type Backup } from '../../src/lib/backup';
import { setLang } from '../../src/lib/lang';

const U = '00000000-0000-4000-8000-00000000000a';
const b: Backup = {
  format: 'aile-butce-yedek', version: 1, exportedAt: '2026-12-06T10:00:00+00:00', owner: U,
  profile: { display_name: 'Ayşe <b>', debt_baseline_minor: 0, debt_baseline_date: null, opening_date: '2026-01-01' },
  data: {
    accounts: [
      { id: 'a1', name: 'Ziraat & Co', type: 'bank' },
      { id: 'a2', name: 'Telefon', type: 'installment', installment: { firstPaymentDate: '2026-02-15', totalMinor: 1200000, termCount: 12, installmentMinor: 100000, paidCount: 2, payFromAccountId: 'a1' } },
    ],
    transactions: [
      { id: 't1', kind: 'income', status: 'posted', date: '2026-01-02', account_id: 'a1', amount_minor: 99999999999999, note: '<script>alert(1)</script>' },
      { id: 't2', kind: 'opening', status: 'posted', date: '2026-01-01', account_id: 'a1', amount_minor: -100000000000000 },
      { id: 't3', kind: 'expense', status: 'posted', date: '2026-01-03', account_id: 'a1', amount_minor: 1 },
    ],
    documents: [{ id: 'd1', file_name: 'x"><img src=x onerror=alert(1)>', approved_at: '2026-01-03T00:00:00Z', reviewed: { type: 'receipt', merchant: 'Koop', date: '2026-01-03', totalMinor: 1, lines: [{ rawName: 'Gübre', quantity: '1.25', unit: 'kg', lineTotalMinor: 1 }] } }],
    purchase_lines: [{ id: 'd1_0', purchase_date: '2026-01-03', raw_name: 'Gübre', quantity: '1.25', line_total_minor: 1 }],
    recurrences: [],
  },
};

describe('backup file', () => {
  afterEach(() => setLang('tr'));

  it('report: every value escaped, no script can run, exact amounts, exclusions disclosed', () => {
    const html = reportHtml(b);
    expect(html).not.toMatch(/<script|<img|<b>/i);
    expect(html).toContain('&#60;script&#62;');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('999.999.999.999,99');
    expect(html).toContain('1.000.000.000.000,00');
    expect(html).toContain('0,01');
    expect(html).toContain('Ziraat &#38; Co'); // transaction account shown by name
    expect(html).toContain('Gübre');
    for (const x of excluded()) expect(html).toContain(x);
    // installment plan: terms, paying account and all 12 rows, the first two marked paid
    expect(html).toContain('Telefon — Taksitli borç');
    expect(html.match(/<td>Ödendi<\/td>/g)).toHaveLength(2);
    expect(html.match(/<td>Kalan<\/td>/g)).toHaveLength(10);
  });

  it('checks format and version, takes a backup of another installation', () => {
    expect(checkBackup(b)).toBeNull();
    expect(checkBackup({ ...b, owner: 'other' })).toBeNull(); // a reinstalled app has a new owner id
    expect(checkBackup({ ...b, version: 2 })).toMatch(/sürümü \(2\)/);
    expect(checkBackup({ foo: 1 })).toMatch(/yedeği değil/);
    expect(checkBackup(null)).toMatch(/yedeği değil/);
  });

  it('Indonesian: report, checks and server refusals', () => {
    setLang('id');
    const html = reportHtml(b);
    expect(html).toContain('lang="id"');
    expect(html).toContain('Jadwal utang dan cicilan');
    expect(html).toContain('Telefon — Utang cicilan');
    for (const x of excluded()) expect(html).toContain(x);
    expect(checkBackup({ ...b, version: 2 })).toMatch(/tidak didukung/);
    expect(backupMsg('Yedekte geçersiz kayıt var (Hareketler).')).toBe('Ada catatan tidak valid dalam cadangan (Transaksi).');
    expect(backupMsg('Önizlemeden sonra kayıtlarınız değişti. Hiçbir şey geri yüklenmedi; dosyayı yeniden seçip önizleyin.')).toMatch(/berubah setelah pratinjau/);
    expect(backupMsg('başka mesaj')).toBe('başka mesaj');
  });
});
