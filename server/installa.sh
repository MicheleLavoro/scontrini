#!/bin/bash
# Installazione del server Scontrini su Ubuntu 24.04.
# Va eseguito con sudo dalla cartella che contiene scontrini_server.py:
#     sudo bash installa.sh
#
# Cosa fa (e nient'altro):
#   1. installa nginx dai repository di Ubuntu
#   2. crea l'utente di sistema "scontrini" (senza login)
#   3. copia il programma in /opt/scontrini e crea la cartella dati /srv/scontrini
#   4. chiede il codice comune (non viene mostrato ne' salvato in chiaro: solo la sua impronta)
#   5. crea e avvia il servizio "scontrini" (ascolta solo su 127.0.0.1:8100)
#      e, se c'e' la cartella app/ accanto allo script, copia l'app in /opt/scontrini/app
#   6. prepara il sito nginx per scontrini.startit.net sulla porta 443 (app + /api/)
#      (si attiva quando il certificato e' presente: vedi installa-certificato.sh)
#   7. apre la porta 443 nel firewall ufw
# Si puo' rieseguire: non cancella i dati esistenti.
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Eseguilo con: sudo bash installa.sh"; exit 1; }
cd "$(dirname "$0")"
[ -f scontrini_server.py ] || { echo "scontrini_server.py non trovato in $(pwd)"; exit 1; }

echo "== 1. nginx"
if ! command -v nginx >/dev/null; then
  apt-get update -q
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q nginx
fi
rm -f /etc/nginx/sites-enabled/default        # pagina di benvenuto di nginx: non serve

echo "== 2. utente di sistema"
id scontrini >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /srv/scontrini --shell /usr/sbin/nologin scontrini

echo "== 3. programma e dati"
install -d -o root -g root -m 755 /opt/scontrini
install -o root -g root -m 644 scontrini_server.py /opt/scontrini/scontrini_server.py
install -d -o scontrini -g scontrini -m 700 /srv/scontrini /srv/scontrini/dati
# L'app (pagine, script, icone) servita da nginx su https://scontrini.startit.net/
if [ -f app/index.html ]; then
  rm -rf /opt/scontrini/app.nuova
  cp -r app /opt/scontrini/app.nuova
  chown -R root:root /opt/scontrini/app.nuova
  find /opt/scontrini/app.nuova -type d -exec chmod 755 {} +
  find /opt/scontrini/app.nuova -type f -exec chmod 644 {} +
  rm -rf /opt/scontrini/app
  mv /opt/scontrini/app.nuova /opt/scontrini/app
  echo "App copiata in /opt/scontrini/app"
fi

echo "== 4. codice comune"
if [ -f /etc/scontrini.env ] && [ "${CAMBIA_CODICE:-}" != "1" ]; then
  echo "Codice gia' impostato (per cambiarlo: sudo CAMBIA_CODICE=1 bash installa.sh)"
else
  while true; do
    read -rsp "Scegli il codice comune (almeno 8 caratteri): " C1; echo
    read -rsp "Ripetilo: " C2; echo
    if [ "$C1" != "$C2" ]; then echo "Non coincidono, riprova."; continue; fi
    if [ ${#C1} -lt 8 ]; then echo "Troppo corto, riprova."; continue; fi
    break
  done
  umask 077
  printf 'SCONTRINI_CODICE_SHA256=%s\n' "$(printf '%s' "$C1" | sha256sum | cut -d' ' -f1)" > /etc/scontrini.env
  unset C1 C2
  chmod 600 /etc/scontrini.env
fi

echo "== 5. servizio"
cat > /etc/systemd/system/scontrini.service <<'EOF'
[Unit]
Description=Server Scontrini
After=network.target

[Service]
User=scontrini
Group=scontrini
EnvironmentFile=/etc/scontrini.env
Environment=SCONTRINI_DATI=/srv/scontrini/dati
Environment=SCONTRINI_PORTA=8100
ExecStart=/usr/bin/python3 /opt/scontrini/scontrini_server.py
Restart=on-failure
RestartSec=3
# Protezioni: il servizio puo' scrivere solo nella sua cartella dati
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ReadWritePaths=/srv/scontrini
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --quiet scontrini
# copia di sicurezza del database prima di riavviare con una versione nuova del programma
if [ -f /srv/scontrini/dati/scontrini.db ]; then
  install -d -o scontrini -g scontrini -m 700 /srv/scontrini/copie
  systemctl stop scontrini
  cp -p /srv/scontrini/dati/scontrini.db "/srv/scontrini/copie/scontrini-$(date +%Y%m%d-%H%M%S).db"
  ls -1t /srv/scontrini/copie/scontrini-*.db | tail -n +11 | xargs -r rm -f   # tiene le ultime 10
  echo "Copia del database salvata in /srv/scontrini/copie"
fi
systemctl restart scontrini

echo "== 6. sito nginx"
cat > /etc/nginx/sites-available/scontrini <<'EOF'
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name scontrini.startit.net;

    ssl_certificate     /etc/ssl/scontrini/fullchain.pem;
    ssl_certificate_key /etc/ssl/scontrini/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;

    client_max_body_size 15m;
    server_tokens off;
    add_header Strict-Transport-Security "max-age=31536000" always;

    location /api/ {
        proxy_pass http://127.0.0.1:8100;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 60s;
    }

    # L'app: pagine e file statici
    root /opt/scontrini/app;
    index index.html;
    location / {
        try_files $uri $uri/ =404;
        add_header Cache-Control "no-cache" always;
        add_header Strict-Transport-Security "max-age=31536000" always;
    }
    location = /manifest.webmanifest {
        default_type application/manifest+json;
        add_header Cache-Control "no-cache" always;
        add_header Strict-Transport-Security "max-age=31536000" always;
    }
}
EOF
if [ -f /etc/ssl/scontrini/fullchain.pem ] && [ -f /etc/ssl/scontrini/privkey.pem ]; then
  ln -sf /etc/nginx/sites-available/scontrini /etc/nginx/sites-enabled/scontrini
  if nginx -t; then
    systemctl reload nginx
    echo "Sito attivo su https://scontrini.startit.net"
  else
    rm -f /etc/nginx/sites-enabled/scontrini
    echo "ERRORE nella configurazione nginx: sito disattivato, nginx lasciato com'era."; exit 1
  fi
else
  rm -f /etc/nginx/sites-enabled/scontrini
  systemctl reload nginx || true
  echo "Certificato non ancora presente: il sito si attiva con installa-certificato.sh"
fi

echo "== 7. firewall"
ufw allow 443/tcp comment 'Scontrini HTTPS' >/dev/null
ufw status | grep -E '^(Status|443|22)' || true

echo
echo "== Verifica"
sleep 1
systemctl is-active scontrini && echo "Servizio scontrini: attivo"
curl -s -o /dev/null -w "Server interno risponde: HTTP %{http_code} (401 = corretto, serve il codice)\n" http://127.0.0.1:8100/api/ping
echo "Fatto."
