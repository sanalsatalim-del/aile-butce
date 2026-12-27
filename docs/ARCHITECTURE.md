# Architecture

One Android app: a Java WebView shell around a React page. No server.

- `android/java/…`: `MainActivity` (page, file, camera, clipboard, downloads), `ChatGpt` and `Reader` (receipts read with the user's own ChatGPT plan), `Backup` (daily file, optional Google Drive file).
- `src/phone/native.ts`: what the page can ask of the Android side. In a plain browser it is absent and records go to localStorage.
- `src/phone/local-db.ts`: the whole database, in memory, written as one file after every change; checks that used to be database triggers; backup and restore. `src/store.ts` opens it; `src/phone/auto-backup.ts` hands out the backups.
- `src/fs.ts`: the write API of the screens (batches, transactions). Row columns are snake_case; an empty column is absent in the app object.
- `src/lib`: pure calculations. `src/screens`: pages. `src/figures.tsx`: charts and bars. `src/data.tsx`: records for the screens, recurring items and KMH interest.
- Receipt: photo → ChatGPT → CSV (`lib/receipt-import.ts`) → confirmation (`screens/Documents.tsx`) → document, expense and product rows in one batch.
- `ownerUid`, `familyId` and `share` in the records come from the old web version. They stay, so the backup file and old records keep their shape.
