// The Android app's own functions (android/…/MainActivity.java, Bridge), when the page runs inside it.
// In a browser (development, tests) there is none and `native` is null.
export interface Native {
  /** The saved records, or '' when nothing was saved yet. `previous`: the file as it was before the last save. */
  load(previous: boolean): string;
  /** Replaces the saved records; false when the phone could not write them (the old file is then intact). */
  save(json: string): boolean;
  /** Camera (or gallery, up to 5 photos) → the photos and the instruction open in the ChatGPT app. */
  receipt(prompt: string, gallery: boolean): void;
  /** ChatGPT connected to the user's own plan: {@link AiStatus} as JSON. The window gets 'ai-state' when it changes. */
  ai(): string;
  /** The answer of a finished reading; handed out once. */
  aiAnswer(): string;
  /** The answer could be used: deletes the photos kept for another try. */
  aiDone(): void;
  /** Opens OpenAI's sign-in page in the browser. */
  aiConnect(): void;
  aiDisconnect(): void;
  /** Reads the same photos again, or opens them in the ChatGPT app. */
  aiAgain(): void;
  aiInApp(): void;
  clipboard(): string;
  copy(text: string): void;
  /** Text shared to this app from another one; handed out once. */
  shared(): string;
  /** Saves a file into the phone's Downloads folder; false when it could not. */
  download(name: string, type: string, base64: string): boolean;
  version(): string;
  /** Writes the automatic backup in the background; 'backup-state' follows. */
  backup(day: string, json: string): void;
  /** {@link BackupStatus} as JSON. */
  backupStatus(): string;
  /** Android's window for choosing a second place (Google Drive); 'backup-now' follows once chosen. */
  backupElsewhere(): void;
  backupElsewhereOff(): void;
  /** Leaves the backups made so far alone from now on. */
  backupForget(): void;
}
export interface AiStatus { connected: boolean; email: string; state: 'idle' | 'signing' | 'reading'; error: '' | 'signin' | 'limit' | 'plan' | 'net' | 'revoke' | 'other'; photos: number; answer: boolean }
const NO_AI: AiStatus = { connected: false, email: '', state: 'idle', error: '', photos: 0, answer: false };
export const aiStatus = (): AiStatus => (native ? { ...NO_AI, ...JSON.parse(native.ai()) as Partial<AiStatus> } : NO_AI);

export const native: Native | null = (globalThis as { AileTelefon?: Native }).AileTelefon ?? null;

export interface BackupStatus { at: number; failed: boolean; place: '' | 'drive' | 'other'; farName: string; farAt: number; farFailed: boolean }
export const backupStatus = (): BackupStatus => ({ at: 0, failed: false, place: '', farName: '', farAt: 0, farFailed: false, ...(native ? JSON.parse(native.backupStatus()) as Partial<BackupStatus> : {}) });

const base64 = (b: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1));
  r.onerror = () => rej(r.error);
  r.readAsDataURL(b);
});

/** Offers a file to the user: Downloads folder in the Android app, an ordinary download in a browser. */
export async function saveFile(name: string, blob: Blob) {
  if (native) {
    if (!native.download(name, blob.type.split(';')[0], await base64(blob))) throw new Error('Dosya kaydedilemedi. Telefonda boş yer olup olmadığına bakın.');
    return;
  }
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(URL.revokeObjectURL, 60_000, link.href);
}

export const SOURCE = 'https://github.com/sanalsatalim-del/aile-butce';
export const PRIVACY = `${SOURCE}/blob/main/GIZLILIK.md`;
