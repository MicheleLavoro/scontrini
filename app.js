// Versione dell'app: è l'unico punto da cambiare a ogni pubblicazione.
// La legge anche la compilazione dell'APK (.github/workflows/android.yml).
const APP_VERSION = '1.10';

// Registrazione del service worker (app installabile / offline)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(console.error));
}

// Chiede al browser di non cancellare i dati dell'app in automatico
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

// Numero di versione in fondo a ogni pagina
document.addEventListener('DOMContentLoaded', () => {
  const main = document.querySelector('main');
  if (!main) return;
  const v = document.createElement('div');
  v.className = 'app-version';
  v.textContent = `Scontrini versione ${APP_VERSION}`;
  main.appendChild(v);
});
