#!/bin/bash
# Installa il certificato jolly *.startit.net per il sito Scontrini.
# Serve il file .pfx esportato da IIS (con la sua chiave privata e la password di esportazione):
#     sudo bash installa-certificato.sh /percorso/certificato.pfx
# La password del .pfx la chiede openssl e non viene salvata.
# Dopo, il file .pfx viene cancellato da dove l'hai copiato (la copia resta solo in /etc/ssl/scontrini).
set -euo pipefail

[ "$(id -u)" -eq 0 ] || { echo "Eseguilo con: sudo bash installa-certificato.sh file.pfx"; exit 1; }
PFX="${1:-}"
[ -f "$PFX" ] || { echo "Indica il file .pfx: sudo bash installa-certificato.sh file.pfx"; exit 1; }

D=/etc/ssl/scontrini
install -d -o root -g root -m 700 "$D"
read -rsp "Password del file .pfx: " PASS; echo
export PASS

# -legacy serve per i .pfx esportati da Windows con cifratura vecchia; se fallisce si riprova senza
conv() { openssl pkcs12 "$@" -in "$PFX" -passin env:PASS 2>/dev/null; }
LEG=-legacy; conv $LEG -nokeys >/dev/null || LEG=""
conv $LEG -nokeys >/dev/null || { echo "Password errata o file .pfx non valido: niente modificato."; exit 1; }
conv $LEG -nokeys -clcerts > "$D/cert.pem"
conv $LEG -nokeys -cacerts > "$D/chain.pem" || true
conv $LEG -nocerts -nodes  > "$D/privkey.pem"
unset PASS
cat "$D/cert.pem" "$D/chain.pem" > "$D/fullchain.pem"
chmod 600 "$D"/*.pem

echo "Certificato:"
openssl x509 -in "$D/cert.pem" -noout -subject -enddate
openssl x509 -in "$D/cert.pem" -noout -ext subjectAltName 2>/dev/null | tail -n +2

shred -u "$PFX" 2>/dev/null || rm -f "$PFX"
echo "File .pfx copiato cancellato."
ln -sf /etc/nginx/sites-available/scontrini /etc/nginx/sites-enabled/scontrini
if nginx -t; then
  systemctl reload nginx
  echo "Sito attivo su https://scontrini.startit.net"
else
  rm -f /etc/nginx/sites-enabled/scontrini
  echo "ERRORE nella configurazione nginx: sito disattivato, nginx lasciato com'era."; exit 1
fi
