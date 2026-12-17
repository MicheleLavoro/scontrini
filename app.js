// Versione dell'app: è l'unico punto da cambiare a ogni pubblicazione.
// La legge anche la compilazione dell'APK (.github/workflows/android.yml).
const APP_VERSION = '1.16';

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

// ---- Controllo aggiornamenti: all'apertura (e al ritorno nell'app), senza mostrare nulla se è tutto aggiornato ----
const APK_URL = 'https://github.com/MicheleLavoro/scontrini/releases/latest/download/Scontrini.apk';
const RELEASE_API = 'https://api.github.com/repos/MicheleLavoro/scontrini/releases/latest';
// App Android (APK): i file sono dentro l'APK, per aggiornare va scaricato quello nuovo
// (Capacitor serve i file da https://localhost e inserisce window.Capacitor)
const isApk = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform())
  || (location.protocol === 'https:' && location.hostname === 'localhost');

// "1.13" è più nuova di "1.9": confronto numero per numero
function newerThan(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

// Ultima versione pubblicata: per l'APK quella delle Release (così il file da scaricare esiste già),
// per la pagina web quella del sito da cui è aperta
async function latestVersion() {
  if (isApk()) {
    const res = await fetch(RELEASE_API, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return null;
    return ((await res.json()).tag_name || '').replace(/^v/, '') || null;
  }
  const res = await fetch(`app.js?controllo=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const m = /APP_VERSION = '([0-9.]+)'/.exec(await res.text());
  return m ? m[1] : null;
}

let updateChecked = 0;
async function checkForUpdate() {
  if (Date.now() - updateChecked < 10 * 60 * 1000) return;   // al massimo ogni 10 minuti
  updateChecked = Date.now();
  let latest = null;
  try { latest = await latestVersion(); } catch { return; }      // offline o rete assente: nessun avviso
  if (latest && newerThan(latest, APP_VERSION)) showUpdate(latest);
}

function showUpdate(latest) {
  if (document.getElementById('updateBar')) return;
  const bar = document.createElement('div');
  bar.id = 'updateBar';
  bar.className = 'update-bar card';
  bar.setAttribute('role', 'alert');
  bar.innerHTML = `
    <div><b>È disponibile la versione ${latest}</b><br><small>Tu hai la ${APP_VERSION}.${isApk() ? ' Scarica il nuovo file e aprilo per installarlo.' : ''}</small></div>
    <div class="update-actions">
      <button class="btn" id="updateNow">Aggiorna</button>
      <button class="btn secondary" id="updateLater">Più tardi</button>
    </div>`;
  document.body.appendChild(bar);
  bar.querySelector('#updateLater').onclick = () => bar.remove();
  bar.querySelector('#updateNow').onclick = async () => {
    if (isApk()) { window.location.href = APK_URL; return; }   // si apre il browser e scarica l'APK
    // pagina web: butta le copie salvate e ricarica i file nuovi
    bar.querySelector('#updateNow').textContent = 'Aggiornamento…';
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update();
      if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
    } catch (e) { console.warn(e); }
    window.location.reload();
  };
}

window.addEventListener('load', () => setTimeout(checkForUpdate, 1500));
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
