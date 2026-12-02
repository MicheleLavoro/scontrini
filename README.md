# Scontrini

App per telefono (PWA) per fotografare gli scontrini e vedere le spese in un calendario, con il totale di ogni mese.

- **Scatta**: fotografa lo scontrino, data e totale vengono letti in automatico (Tesseract.js) e si possono correggere.
- **Calendario**: spesa per giorno, totale del mese e riepilogo dei mesi chiusi.

I dati restano solo nel browser del telefono (IndexedDB): nulla viene caricato online.

Per installarla:
- **Android**: scarica [Scontrini.apk](https://github.com/MicheleLavoro/scontrini/releases/latest/download/Scontrini.apk) dal telefono e aprilo.
- **iPhone / altri**: apri https://michelelavoro.github.io/scontrini/ e scegli "Aggiungi a schermata Home".

Prova in locale sul PC: `powershell -ExecutionPolicy Bypass -File serve.ps1` e apri http://localhost:8080
