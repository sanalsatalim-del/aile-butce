// The phone app's automatic backup: the same file as "JSON yedeğini indir", handed to Android (Backup.java) a minute after
// the last change and whenever the app leaves the screen. Nothing to do for the user.
import { todayTR } from '../lib/dates';
import type { LocalDb } from './local-db';
import { backupStatus, native } from './native';

const QUIET_MS = 60_000;

export function autoBackup(local: LocalDb) {
  let dirty = false, timer = 0;
  const run = () => {
    clearTimeout(timer);
    if (!native || !local.rows('accounts').length) return; // an empty app must not write over a real backup
    dirty = false;
    native.backup(todayTR(), JSON.stringify(local.exportBackup()));
  };
  if (native) {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && dirty) run(); });
    window.addEventListener('backup-now', run);
    const s = backupStatus();
    if (!s.at || s.failed || s.farFailed) timer = window.setTimeout(run, 3000); // first start with this version, or the last try failed
  }
  return { changed() { if (!native) return; dirty = true; clearTimeout(timer); timer = window.setTimeout(run, QUIET_MS); } };
}
