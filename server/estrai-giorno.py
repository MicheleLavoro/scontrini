#!/usr/bin/env python3
"""
Copia (in sola lettura) gli scontrini di un giorno, o tutti, e le loro foto in ~/scontrini-analisi,
per poterli esaminare senza toccare i dati veri.
    sudo python3 estrai-giorno.py 2026-12-16
    sudo python3 estrai-giorno.py tutti
"""
import json, os, pwd, shutil, sqlite3, sys

giorno = sys.argv[1] if len(sys.argv) > 1 else ''
if len(giorno) != 10 and giorno != 'tutti':
    sys.exit('Indica il giorno (AAAA-MM-GG) oppure tutti: sudo python3 estrai-giorno.py tutti')

utente = os.environ.get('SUDO_USER') or 'administrator'
pw = pwd.getpwnam(utente)
dest = os.path.join(pw.pw_dir, 'scontrini-analisi')
os.makedirs(dest, exist_ok=True)

# apertura in sola lettura del database
con = sqlite3.connect('file:/srv/scontrini/dati/scontrini.db?mode=ro', uri=True)
con.row_factory = sqlite3.Row
if giorno == 'tutti':
    righe = [dict(r) for r in con.execute('SELECT * FROM scontrini ORDER BY id')]
else:
    righe = [dict(r) for r in con.execute('SELECT * FROM scontrini WHERE date = ? ORDER BY id', (giorno,))]
con.close()

for r in righe:
    if r.get('foto'):
        src = os.path.join('/srv/scontrini/dati/foto', r['foto'])
        if os.path.exists(src):
            shutil.copy(src, os.path.join(dest, f"scontrino-{r['id']}.jpg"))
with open(os.path.join(dest, f'scontrini-{giorno}.json'), 'w') as f:
    json.dump(righe, f, ensure_ascii=False, indent=1)

for nome in os.listdir(dest):
    os.chown(os.path.join(dest, nome), pw.pw_uid, pw.pw_gid)
os.chown(dest, pw.pw_uid, pw.pw_gid)
print(f'{len(righe)} scontrini del {giorno} copiati in {dest}')
