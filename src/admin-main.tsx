import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import AdminApp from './AdminApp.tsx';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import './index.css';

// PWA da administração: service worker próprio, escopo /admin,
// separado do aplicativo da loja do cliente.
if ('serviceWorker' in navigator && window.location.hostname !== 'localhost') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/admin-sw.js', {scope: '/admin'}).catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary area="administração">
      <AdminApp />
    </ErrorBoundary>
  </StrictMode>,
);
