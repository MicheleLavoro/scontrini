// Registrazione del service worker (app installabile / offline)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(console.error));
}

// Chiede al browser di non cancellare i dati dell'app in automatico
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
