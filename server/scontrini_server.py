#!/usr/bin/env python3
"""
Server Scontrini: archivio condiviso degli scontrini per l'app.

Usa solo la libreria standard di Python 3 (nessun pacchetto da installare).
Dati: un database SQLite e una cartella con le foto, dentro SCONTRINI_DATI.
Accesso: ogni richiesta /api/ deve avere l'intestazione  X-Codice: <codice comune>.
Il codice non e' scritto qui: il server conosce solo la sua impronta SHA-256
(variabile d'ambiente SCONTRINI_CODICE_SHA256).

Variabili d'ambiente:
  SCONTRINI_DATI           cartella dei dati            (default ./dati)
  SCONTRINI_CODICE_SHA256  impronta sha256 del codice    (obbligatoria)
  SCONTRINI_PORTA          porta su 127.0.0.1            (default 8100)

API:
  GET    /api/ping                  verifica il codice
  GET    /api/scontrini             elenco (senza foto)
  POST   /api/scontrini             {date, time, amount, vat, number, user, category, image: dataURL jpeg}
  GET    /api/scontrini/<id>/foto   foto jpeg
  PUT    /api/scontrini/<id>        correzione dei dati (la foto resta)
  DELETE /api/scontrini/<id>        elimina scontrino e foto
"""
import base64
import hashlib
import hmac
import json
import os
import re
import sqlite3
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DATI = os.path.abspath(os.environ.get('SCONTRINI_DATI', 'dati'))
FOTO = os.path.join(DATI, 'foto')
DB = os.path.join(DATI, 'scontrini.db')
PORTA = int(os.environ.get('SCONTRINI_PORTA', '8100'))
CODICE_SHA = os.environ.get('SCONTRINI_CODICE_SHA256', '').strip().lower()

MAX_BODY = 12 * 1024 * 1024          # 12 MB per richiesta
MAX_FOTO = 8 * 1024 * 1024           # 8 MB per foto
CATEGORIE = ('Pranzi/Cene', 'Benzina', 'Materiali', 'Altro')   # deve coincidere con l'app (db.js)
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
ID_RE = re.compile(r'^/api/scontrini/(\d+)(/foto)?$')

# Blocco dopo troppi codici sbagliati dallo stesso indirizzo
FALLITI = {}                         # ip -> [timestamp, ...]
FALLITI_MAX, FALLITI_FINESTRA = 10, 15 * 60
lock_falliti = threading.Lock()


def db():
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    return con


def init():
    if not re.fullmatch(r'[0-9a-f]{64}', CODICE_SHA):
        sys.exit('SCONTRINI_CODICE_SHA256 mancante o non valida')
    os.makedirs(FOTO, exist_ok=True)
    with db() as con:
        con.execute('PRAGMA journal_mode=WAL')
        con.execute('''CREATE TABLE IF NOT EXISTS scontrini (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            amount REAL NOT NULL,
            shop TEXT NOT NULL DEFAULT '',
            foto TEXT,
            created_at INTEGER NOT NULL)''')
        con.execute('CREATE INDEX IF NOT EXISTS idx_date ON scontrini(date)')
        # campi aggiunti dopo la prima versione: P.IVA del negozio, numero documento, ora
        cols = {r[1] for r in con.execute('PRAGMA table_info(scontrini)')}
        for col in ('vat', 'number', 'time', 'user', 'category'):
            if col not in cols:
                con.execute(f"ALTER TABLE scontrini ADD COLUMN {col} TEXT NOT NULL DEFAULT ''")



def valida(d):
    """Controlla i dati di uno scontrino (nuovo o corretto); errore se qualcosa non va."""
    date = str(d.get('date', ''))
    time.strptime(date, '%Y-%m-%d')
    if not DATE_RE.match(date):
        raise ValueError
    amount = round(float(d.get('amount')), 2)
    if not (0 < amount < 1_000_000):
        raise ValueError
    shop = str(d.get('shop') or '').strip()[:120]
    vat = re.sub(r'\s', '', str(d.get('vat') or ''))
    if vat and not re.fullmatch(r'\d{11}', vat):
        raise ValueError
    number = str(d.get('number') or '').strip()[:30]
    if number and not re.fullmatch(r'[0-9A-Za-z][0-9A-Za-z\-/ .]*', number):
        raise ValueError
    user = re.sub(r'\s+', ' ', str(d.get('user') or '')).strip()[:60]
    if user and not re.fullmatch(r"[^\W\d_][\w '’.-]*", user):
        raise ValueError
    category = str(d.get('category') or '').strip()
    if category and category not in CATEGORIE:
        raise ValueError
    hhmm = str(d.get('time') or '').strip()
    if hhmm:
        time.strptime(hhmm, '%H:%M')
        if not re.fullmatch(r'\d{2}:\d{2}', hhmm):
            raise ValueError
    return date, hhmm, amount, vat, number, shop, user, category

class Handler(BaseHTTPRequestHandler):
    server_version = 'Scontrini'
    sys_version = ''

    # ---------------------------------------------------------------- utilita'
    def ip(self):
        return self.headers.get('X-Real-IP') or self.client_address[0]

    def cors(self):
        # L'app gira su GitHub Pages e nell'APK: l'accesso e' protetto dal codice, non dall'origine
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-Codice')
        self.send_header('Access-Control-Max-Age', '86400')

    def reply(self, code, obj=None, body=None, ctype='application/json'):
        if obj is not None:
            body = json.dumps(obj, ensure_ascii=False).encode()
        body = body or b''
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def autorizzato(self):
        ip, ora = self.ip(), time.time()
        with lock_falliti:
            recenti = [t for t in FALLITI.get(ip, []) if ora - t < FALLITI_FINESTRA]
            FALLITI[ip] = recenti
            if len(recenti) >= FALLITI_MAX:
                self.reply(429, {'errore': 'Troppi tentativi, riprova piu tardi'})
                return False
        dato = self.headers.get('X-Codice', '')
        sha = hashlib.sha256(dato.encode('utf-8')).hexdigest()
        if dato and hmac.compare_digest(sha, CODICE_SHA):
            return True
        with lock_falliti:
            FALLITI.setdefault(ip, []).append(ora)
        self.reply(401, {'errore': 'Codice non valido'})
        return False

    def leggi_json(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > MAX_BODY:
            raise ValueError('Richiesta vuota o troppo grande')
        return json.loads(self.rfile.read(n))

    def log_message(self, fmt, *args):
        sys.stderr.write('%s %s\n' % (self.ip(), fmt % args))

    # ---------------------------------------------------------------- metodi
    def do_OPTIONS(self):
        self.reply(204)

    def do_GET(self):
        if not self.path.startswith('/api/'):
            return self.reply(404, {'errore': 'Non trovato'})
        if not self.autorizzato():
            return
        path = self.path.split('?')[0]
        if path == '/api/ping':
            return self.reply(200, {'ok': True})
        if path == '/api/scontrini':
            with db() as con:
                rows = con.execute('SELECT id, date, time, amount, vat, number, shop, user, category, '
                                   'foto IS NOT NULL AS has_foto, created_at FROM scontrini '
                                   'ORDER BY date, time, id').fetchall()
            return self.reply(200, [{'id': r['id'], 'date': r['date'], 'time': r['time'], 'amount': r['amount'],
                                     'vat': r['vat'], 'number': r['number'], 'shop': r['shop'], 'user': r['user'], 'category': r['category'],
                                     'hasImage': bool(r['has_foto']), 'createdAt': r['created_at']} for r in rows])
        m = ID_RE.match(path)
        if m and m.group(2):
            with db() as con:
                r = con.execute('SELECT foto FROM scontrini WHERE id=?', (int(m.group(1)),)).fetchone()
            if not r or not r['foto']:
                return self.reply(404, {'errore': 'Foto non trovata'})
            try:
                with open(os.path.join(FOTO, r['foto']), 'rb') as f:
                    return self.reply(200, body=f.read(), ctype='image/jpeg')
            except OSError:
                return self.reply(404, {'errore': 'Foto non trovata'})
        self.reply(404, {'errore': 'Non trovato'})

    def do_POST(self):
        if self.path.split('?')[0] != '/api/scontrini':
            return self.reply(404, {'errore': 'Non trovato'})
        if not self.autorizzato():
            return
        try:
            d = self.leggi_json()
            date, hhmm, amount, vat, number, shop, user, category = valida(d)
        except Exception:
            return self.reply(400, {'errore': 'Dati non validi (data, ora, importo, P.IVA o numero)'})

        nome_foto = None
        image = d.get('image') or ''
        if image:
            m = re.match(r'^data:image/jpe?g;base64,(.+)$', image, re.S)
            try:
                dati = base64.b64decode(m.group(1), validate=True) if m else b''
            except Exception:
                dati = b''
            if not dati.startswith(b'\xff\xd8') or len(dati) > MAX_FOTO:
                return self.reply(400, {'errore': 'Foto non valida (serve un JPEG fino a 8 MB)'})
            nome_foto = uuid.uuid4().hex + '.jpg'
            with open(os.path.join(FOTO, nome_foto), 'wb') as f:
                f.write(dati)

        with db() as con:
            cur = con.execute('INSERT INTO scontrini(date, time, amount, vat, number, shop, user, category, foto, created_at) '
                              'VALUES (?,?,?,?,?,?,?,?,?,?)',
                              (date, hhmm, amount, vat, number, shop, user, category, nome_foto, int(time.time() * 1000)))
        self.reply(201, {'id': cur.lastrowid})

    def do_PUT(self):
        m = ID_RE.match(self.path.split('?')[0])
        if not m or m.group(2):
            return self.reply(404, {'errore': 'Non trovato'})
        if not self.autorizzato():
            return
        try:
            d = self.leggi_json()
            date, hhmm, amount, vat, number, shop, user, category = valida(d)
        except Exception:
            return self.reply(400, {'errore': 'Dati non validi (data, ora, importo, P.IVA o numero)'})
        with db() as con:
            r = con.execute('SELECT shop FROM scontrini WHERE id=?', (int(m.group(1)),)).fetchone()
            if not r:
                return self.reply(404, {'errore': 'Scontrino non trovato'})
            con.execute('UPDATE scontrini SET date=?, time=?, amount=?, vat=?, number=?, user=?, category=? WHERE id=?',
                        (date, hhmm, amount, vat, number, user, category, int(m.group(1))))
        self.reply(200, {'ok': True})

    def do_DELETE(self):
        m = ID_RE.match(self.path.split('?')[0])
        if not m or m.group(2):
            return self.reply(404, {'errore': 'Non trovato'})
        if not self.autorizzato():
            return
        with db() as con:
            r = con.execute('SELECT foto FROM scontrini WHERE id=?', (int(m.group(1)),)).fetchone()
            if not r:
                return self.reply(404, {'errore': 'Scontrino non trovato'})
            con.execute('DELETE FROM scontrini WHERE id=?', (int(m.group(1)),))
        if r['foto']:
            try:
                os.remove(os.path.join(FOTO, r['foto']))
            except OSError:
                pass
        self.reply(200, {'ok': True})


if __name__ == '__main__':
    init()
    srv = ThreadingHTTPServer(('127.0.0.1', PORTA), Handler)
    print(f'Server Scontrini su 127.0.0.1:{PORTA}, dati in {DATI}', flush=True)
    srv.serve_forever()
