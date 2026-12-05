import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { AppNotificationHost } from './components/AppNotificationHost.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
      <AppNotificationHost />
    </ErrorBoundary>
  </StrictMode>,
)

// Register PWA Service Worker for Offline capability & caching
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        console.log('Ambition News PWA ServiceWorker active with scope:', reg.scope);
      })
      .catch((err) => {
        console.warn('PWA ServiceWorker registration error:', err);
      });
  });
}
