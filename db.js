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

// ---- Categorie degli scontrini (devono coincidere con CATEGORIE nel server) ----
const CATEGORIE = ['Pranzi/Cene', 'Benzina', 'Materiali', 'Altro'];

// ---- Utenti: chi usa questo telefono (non è una password, solo il nome sugli scontrini) ----
const UTENTI = ['Michele Angelini', 'Marco Dorini', 'Gianfranco Angelini'];
const USER_KEY = 'scontrini-utente';
const currentUser = () => (UTENTI.includes(localStorage.getItem(USER_KEY)) ? localStorage.getItem(USER_KEY) : '');

function chooseUser() {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'code-overlay';
    box.innerHTML = `
      <div class="card code-box">
        <h2>Chi sei?</h2>
        <p>Il tuo nome viene salvato sugli scontrini che carichi da questo telefono. Puoi cambiarlo quando vuoi in fondo alla pagina.</p>
        <div class="user-list"></div>
      </div>`;
    for (const name of UTENTI) {
      const b = document.createElement('button');
      b.className = 'btn' + (name === currentUser() ? '' : ' secondary');
      b.textContent = name;
      b.onclick = () => {
        localStorage.setItem(USER_KEY, name);
        box.remove();
        document.dispatchEvent(new CustomEvent('utente', { detail: name }));
        resolve(name);
      };
      box.querySelector('.user-list').appendChild(b);
    }
    document.body.appendChild(box);
  });
}
const ensureUser = () => (currentUser() ? Promise.resolve(currentUser()) : chooseUser());

// Riga in fondo alla pagina: "Utente: … · cambia"
function showUserLine() {
  const main = document.querySelector('main');
  if (!main) return;
  let line = document.getElementById('userLine');
  if (!line) {
    line = document.createElement('div');
    line.id = 'userLine';
    line.className = 'app-version';
    main.appendChild(line);
  }
  line.innerHTML = '';
  line.append(`Utente: ${currentUser() || 'non scelto'} · `);
  const a = document.createElement('a');
  a.href = '#'; a.textContent = 'cambia';
  a.onclick = (e) => { e.preventDefault(); chooseUser(); };
  line.appendChild(a);
}
document.addEventListener('utente', showUserLine);

// All'apertura di ogni pagina: senza codice valido non si vede nulla; poi "chi sei?"
document.addEventListener('DOMContentLoaded', async () => {
  showUserLine();
  const saved = localStorage.getItem(CODE_KEY);
  if (!saved) { await getCode(); return ensureUser(); }
  try {
    const res = await fetch(`${SERVER}/api/ping`, { headers: { 'X-Codice': saved } });
    if (res.status === 401) {
      localStorage.removeItem(CODE_KEY);
      await getCode('Il codice è cambiato o non è più valido: inseriscilo di nuovo.');
    }
  } catch { /* server non raggiungibile: lo segnala la pagina quando servono i dati */ }
  ensureUser();
});

const photoCache = new Map();

// receipt: { id, date: 'YYYY-MM-DD', time: 'HH:MM', amount: Number, vat: P.IVA negozio, number: n. documento, hasImage }
const ReceiptDB = {
  add: async (r) => (await api('/api/scontrini', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: r.date, time: r.time || '', amount: r.amount, vat: r.vat || '', number: r.number || '',
      user: r.user || '', category: r.category || '', image: r.image || '',
    }),
  })).json(),
  // Correzione dei dati di uno scontrino già salvato (la foto resta quella)
  update: async (id, r) => (await api(`/api/scontrini/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: r.date, time: r.time || '', amount: r.amount, vat: r.vat || '', number: r.number || '',
      user: r.user || '', category: r.category || '',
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
