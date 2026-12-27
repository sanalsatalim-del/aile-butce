import { StrictMode, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
// Poppins, bundled with the app (OFL): no request to a font CDN. latin-ext carries ş ğ ı İ ç ö ü.
import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-ext-400.css';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-ext-500.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-ext-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-ext-700.css';
import './styles.css';
import './pages.css';
import { DataProvider } from './data';
import { ToastProvider } from './ui';
import { App } from './App';
import { useLang } from './i18n';
import { currencyKey, getCurrency, loadRates, subscribeCurrency } from './lib/currency';

// A language or display-currency change remounts the screens (data stays loaded): every t()/formatTRY() call re-reads it.
function Root() {
  const cur = useSyncExternalStore(subscribeCurrency, currencyKey);
  return <App key={useLang() + cur} />;
}

// Refresh the cached rate once per load when another currency is shown (takes effect from the next change or load).
if (getCurrency().main !== 'TRY' || getCurrency().alt !== 'none') loadRates().catch(() => {});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ToastProvider>
      <DataProvider>
        <Root />
      </DataProvider>
    </ToastProvider>
  </StrictMode>,
);
