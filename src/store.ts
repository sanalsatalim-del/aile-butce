// The app's records: no server, no sign-in.
// Every record is on this phone, in the app's private file (android) or in localStorage (browser, for tests).
import { fromRow, type Db } from './fs';
import { LocalDb, openSaved, type Disk } from './phone/local-db';
import { native } from './phone/native';
import { autoBackup } from './phone/auto-backup';

const KEY = 'aile-butce:telefon';
/** Set when the newest file was damaged and the one before it was opened: the last change may be missing. */
export let recovered = false;
const disk: Disk = {
  load() {
    const r = openSaved((previous) => (native ? native.load(previous) : previous ? null : localStorage.getItem(KEY)));
    recovered = r.recovered;
    return r.saved;
  },
  save(s) {
    const json = JSON.stringify(s);
    if (!native) localStorage.setItem(KEY, json);
    else if (!native.save(json)) throw new Error('Kaydedilemedi: telefonda boş yer kalmamış olabilir. Kayıtlarınız değişmedi.');
  },
};
function open() {
  try { return new LocalDb(disk, () => crypto.randomUUID()); }
  catch (e) {
    document.body.textContent = 'Kayıt dosyası okunamadı. Hiçbir şey silinmedi. Uygulamayı kapatıp yeniden açın; yine olursa uygulamayı silmeden destek isteyin.';
    throw e;
  }
}
const local = open();
export const db: Db = local;
const backups = autoBackup(local);

const TABLES = ['profiles', 'accounts', 'transactions', 'recurrences', 'documents'];
class Store {
  synced = new Set(TABLES);
  errors = new Map<string, string>();
  version = 0;
  private listeners = new Set<() => void>();
  constructor() { local.onChange = () => { backups.changed(); this.version++; this.listeners.forEach((f) => f()); }; }
  subscribe = (f: () => void) => { this.listeners.add(f); return () => { this.listeners.delete(f); }; };
  view(t: string) { return local.rows(t); }
}
export const store = new Store();
export const objects = <T>(t: string) => store.view(t).map((r) => fromRow<T>(r));

export function wipeAll() {
  native?.backupForget(); // the backups stay, so a wipe by mistake can be undone from them
  local.wipe();
  location.hash = '';
  location.reload();
}

export const uid = local.uid;
export const exportBackup = () => local.exportBackup();
/** Without `confirm`: what a restore would do, writing nothing. With it: does exactly that, or nothing. */
export const restoreBackup = (backup: unknown, confirm: unknown = null) => local.restoreBackup(backup as never, confirm as never);
