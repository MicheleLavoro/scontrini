// Archivio condiviso degli scontrini: i dati stanno sul server, non sul telefono.
// L'accesso richiede il codice comune, chiesto una volta e poi ricordato su questo dispositivo.
const SERVER = (localStorage.getItem('scontrini-server') || 'https://scontrini.startit.net').replace(/\/$/, '');
const CODE_KEY = 'scontrini-codice';

class ServerError extends Error {}

function askCode(message) {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'code-overlay';
    box.innerHTML = `
      <form class="card code-box">
        <h2>Codice di accesso</h2>
        <p>Inserisci il codice comune per vedere e salvare gli scontrini. Lo chiede solo la prima volta.</p>
        <input type="password" autocomplete="current-password" required placeholder="Codice">
        <div class="code-err"></div>
        <button class="btn" type="submit">Entra</button>
      </form>`;
    const input = box.querySelector('input');
    const err = box.querySelector('.code-err');
    if (message) err.textContent = message;
    box.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const code = input.value.trim();
      if (!code) return;
      err.textContent = 'Verifica…';
      try {
        const res = await fetch(`${SERVER}/api/ping`, { headers: { 'X-Codice': code } });
        if (res.status === 401) { err.textContent = 'Codice non valido.'; input.select(); return; }
        if (res.status === 429) { err.textContent = 'Troppi tentativi: riprova tra qualche minuto.'; return; }
        if (!res.ok) throw new Error();
        localStorage.setItem(CODE_KEY, code);
        box.remove();
        resolve(code);
      } catch {
        err.textContent = 'Server non raggiungibile: controlla la connessione.';
      }
    };
    document.body.appendChild(box);
    input.focus();
  });
}

let codePromise = null;
function getCode(message) {
  const saved = localStorage.getItem(CODE_KEY);
  if (saved && !message) return Promise.resolve(saved);
  if (!codePromise) codePromise = askCode(message).finally(() => { codePromise = null; });
  return codePromise;
}

async function api(path, options = {}) {
  let code = await getCode();
  for (let attempt = 0; attempt < 2; attempt++) {
    let res;
    try {
      res = await fetch(SERVER + path, { ...options, headers: { ...(options.headers || {}), 'X-Codice': code } });
    } catch {
      throw new ServerError('Server non raggiungibile: controlla la connessione.');
    }
    if (res.status === 401) {
      localStorage.removeItem(CODE_KEY);
      code = await getCode('Il codice è cambiato o non è più valido: inseriscilo di nuovo.');
      continue;
    }
    if (!res.ok) {
      let msg = `Errore del server (${res.status})`;
      try { msg = (await res.json()).errore || msg; } catch {}
      throw new ServerError(msg);
    }
    return res;
  }
}

// All'apertura di ogni pagina: senza codice valido non si vede nulla
document.addEventListener('DOMContentLoaded', async () => {
  const saved = localStorage.getItem(CODE_KEY);
  if (!saved) return getCode();
  try {
    const res = await fetch(`${SERVER}/api/ping`, { headers: { 'X-Codice': saved } });
    if (res.status === 401) {
      localStorage.removeItem(CODE_KEY);
      getCode('Il codice è cambiato o non è più valido: inseriscilo di nuovo.');
    }
  } catch { /* server non raggiungibile: lo segnala la pagina quando servono i dati */ }
});

const photoCache = new Map();

// receipt: { id, date: 'YYYY-MM-DD', time: 'HH:MM', amount: Number, vat: P.IVA negozio, number: n. documento, hasImage }
const ReceiptDB = {
  add: async (r) => (await api('/api/scontrini', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: r.date, time: r.time || '', amount: r.amount, vat: r.vat || '', number: r.number || '', image: r.image || '',
    }),
  })).json(),
  remove: async (id) => { await api(`/api/scontrini/${id}`, { method: 'DELETE' }); photoCache.delete(id); },
  all: async () => (await api('/api/scontrini')).json(),
  // Le foto si scaricano con il codice, quindi diventano indirizzi locali (blob:)
  photo: (id) => {
    if (!photoCache.has(id)) {
      photoCache.set(id, api(`/api/scontrini/${id}/foto`)
        .then((res) => res.blob()).then((b) => URL.createObjectURL(b))
        .catch((e) => { photoCache.delete(id); throw e; }));
    }
    return photoCache.get(id);
  },
};

const euro = (n) =>
  new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(n || 0);
