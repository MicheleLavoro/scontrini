// Archivio locale degli scontrini (IndexedDB, resta nel browser del dispositivo)
const DB_NAME = 'scontrini';
const STORE = 'receipts';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const s = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        s.createIndex('date', 'date');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(result && 'result' in result ? result.result : result);
    tx.onerror = () => reject(tx.error);
  });
}

// receipt: { date: 'YYYY-MM-DD', amount: Number, shop: String, image: dataURL }
const ReceiptDB = {
  add: (r) => withStore('readwrite', (s) => s.add({ ...r, createdAt: Date.now() })),
  remove: (id) => withStore('readwrite', (s) => s.delete(id)),
  all: () => withStore('readonly', (s) => s.getAll()),
};

const euro = (n) =>
  new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(n || 0);
