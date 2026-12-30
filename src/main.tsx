import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Analytics} from '@vercel/analytics/react';
import App from './App.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import './index.css';

// PWA da loja do cliente: service worker só aqui (nunca no /admin).
if ('serviceWorker' in navigator && window.location.hostname !== 'localhost') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary area="loja">
      <App />
      {/* Vercel Web Analytics (grátis): só na loja do cliente, nunca no /admin. */}
      <Analytics />
    </ErrorBoundary>
  </StrictMode>,
);
