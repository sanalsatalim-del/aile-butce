import { defineConfig, devices } from '@playwright/test';

// The server-free phone build in a browser, with a stand-in for the Android side (e2e-phone/native.ts). No server at all.
export default defineConfig({
  testDir: 'e2e-phone',
  timeout: 60_000,
  workers: 1,
  reporter: [['list']],
  use: { actionTimeout: 8_000, ...devices['Pixel 7'], launchOptions: { executablePath: process.env.CHROMIUM || undefined }, baseURL: 'http://localhost:4174', locale: 'tr-TR', timezoneId: 'Europe/Istanbul' },
  webServer: { command: 'npx vite build && npx vite preview --outDir dist-phone --port 4174 --strictPort', url: 'http://localhost:4174', reuseExistingServer: true, timeout: 60_000 },
});
