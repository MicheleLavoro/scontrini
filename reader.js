// Lettura dello scontrino: estrae SOLO negozio, data e totale.
// 1) Se è impostata una chiave API Anthropic -> Claude legge la foto (molto più affidabile).
// 2) Altrimenti (o se Claude non risponde) -> OCR locale Tesseract con pulizia dell'immagine.

const ReceiptReader = (() => {
  const KEY_STORAGE = 'scontrini.anthropicKey';
  const SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.8.0/+esm';

  const getKey = () => { try { return localStorage.getItem(KEY_STORAGE) || ''; } catch { return ''; } };
  const setKey = (k) => { try { k ? localStorage.setItem(KEY_STORAGE, k) : localStorage.removeItem(KEY_STORAGE); } catch {} };

  // ---------- Utility immagine ----------
  function drawScaled(img, max) {
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  // Binarizzazione adattiva (Bradley): regge ombre, luce irregolare e carta termica sbiadita
  function binarize(img) {
    // L'OCR lavora meglio con testo alto ~30px: porta il lato lungo a ~2000px
    const scale = Math.min(2.5, 2000 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const { width: w, height: h } = c;
    const d = ctx.getImageData(0, 0, w, h);
    const p = d.data;
    const raw = new Float32Array(w * h);
    for (let i = 0, j = 0; i < p.length; i += 4, j++) raw[j] = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    // Leggera sfocatura 3x3 contro il rumore del sensore
    const gray = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let sum = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy; if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx; if (xx < 0 || xx >= w) continue;
            sum += raw[yy * w + xx]; n++;
          }
        }
        gray[y * w + x] = sum / n;
      }
    const integral = new Float64Array((w + 1) * (h + 1));
    for (let y = 1; y <= h; y++) {
      let row = 0;
      for (let x = 1; x <= w; x++) {
        row += gray[(y - 1) * w + (x - 1)];
        integral[y * (w + 1) + x] = integral[(y - 1) * (w + 1) + x] + row;
      }
    }
    const s = Math.max(15, Math.round(w / 16)) >> 1;
    const T = 0.15;
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - s), y2 = Math.min(h - 1, y + s);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - s), x2 = Math.min(w - 1, x + s);
        const count = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum = integral[(y2 + 1) * (w + 1) + (x2 + 1)] - integral[y1 * (w + 1) + (x2 + 1)]
                  - integral[(y2 + 1) * (w + 1) + x1] + integral[y1 * (w + 1) + x1];
        const mean = sum / count, g = gray[y * w + x];
        // Inchiostro = più scuro della carta intorno, con contrasto vero; le zone scure (tavolo, ombre nette) restano bianche
        const v = mean > 90 && g < mean * (1 - T) && mean - g > 20 ? 0 : 255;
        const k = (y * w + x) * 4;
        p[k] = p[k + 1] = p[k + 2] = v;
      }
    }
    ctx.putImageData(d, 0, 0);
    return c.toDataURL('image/png');
  }

  // ---------- 1) Lettura con Claude ----------
  const PROMPT = `Questa è la foto di uno scontrino o documento commerciale italiano.
Estrai solo questi tre dati:
- negozio: il nome dell'attività che ha emesso lo scontrino (insegna o ragione sociale, di solito in cima). Non l'indirizzo, non la partita IVA.
- data: la data di emissione, nel formato AAAA-MM-GG.
- totale: l'importo totale effettivamente pagato in euro (righe tipo "TOTALE COMPLESSIVO", "TOTALE EURO", "IMPORTO PAGATO"). Non usare subtotale, IVA, contanti ricevuti, resto o sconti.
Se un dato non è leggibile, usa una stringa vuota per testo/data e 0 per il totale.`;

  async function readWithClaude(img, apiKey) {
    const { default: Anthropic } = await import(SDK_URL);
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, timeout: 60_000, maxRetries: 1 });
    const jpeg = drawScaled(img, 1568).toDataURL('image/jpeg', 0.85).split(',')[1];
    const response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: {
              negozio: { type: 'string' },
              data: { type: 'string' },
              totale: { type: 'number' },
            },
            required: ['negozio', 'data', 'totale'],
            additionalProperties: false,
          },
        },
      },
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg } },
          { type: 'text', text: PROMPT },
        ],
      }],
    });
    if (response.stop_reason === 'refusal') throw new Error('Richiesta rifiutata');
    const text = response.content.find((b) => b.type === 'text')?.text;
    if (!text) throw new Error('Risposta vuota');
    const out = JSON.parse(text);
    return {
      shop: (out.negozio || '').trim(),
      date: /^\d{4}-\d{2}-\d{2}$/.test(out.data) ? out.data : null,
      amount: out.totale > 0 ? Math.round(out.totale * 100) / 100 : null,
    };
  }

  // ---------- 2) OCR locale ----------
  async function readWithTesseract(img, onProgress) {
    const { data } = await Tesseract.recognize(binarize(img), 'ita', {
      logger: (m) => { if (m.status === 'recognizing text' && onProgress) onProgress(m.progress); },
    });
    return parseReceipt(data.text);
  }

  // ---------- Estrazione dal testo OCR ----------
  // Corregge gli errori tipici dell'OCR dentro le cifre (O->0, l->1, S->5, ...)
  function fixDigits(s) {
    return s.replace(/[0-9OoIlSBZ|]{1,}[,.][0-9OoIlSBZ|]{2}\b|\b[0-9OoIlSBZ|]{1,2}[\/\-.][0-9OoIlSBZ|]{1,2}[\/\-.][0-9OoIlSBZ|]{2,4}\b/g,
      (m) => m.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2'));
  }

  function lev(a, b) {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return dp[a.length][b.length];
  }
  // La riga contiene una parola "simile" a word? (TOTALE letto come T0TALE, TOTAIE, ...)
  const hasWord = (line, word, maxErr) =>
    line.toUpperCase().split(/[^A-Z0-9]+/).some((w) => w.length >= word.length - 1 && lev(w, word) <= maxErr);

  const AMOUNT_RE = /(\d{1,3}(?:[.\s]\d{3})+|\d{1,5})\s?[,.]\s?(\d{2})(?!\d)/g;
  function amountsIn(line) {
    const out = [];
    for (const m of line.matchAll(AMOUNT_RE)) out.push(parseFloat(m[1].replace(/[.\s]/g, '') + '.' + m[2]));
    return out.filter((n) => n > 0 && n < 100000);
  }

  function findTotal(lines) {
    const bad = /(IVA|IMPONIBILE|RESTO|SCONTO|SUBTOT|SUB TOT|RISPARMI|PUNTI|CONTANT|RICEVUT|NON RISCOSS|BUONO|ARROTOND)/i;
    const rules = [
      (l) => /IMPORTO\s*PAGATO/i.test(l),
      (l) => hasWord(l, 'TOTALE', 2) && /COMPLESS|EURO|EUR|€/i.test(l),
      (l) => hasWord(l, 'TOTALE', 2),
      (l) => /\bTOT\b/i.test(l),
      (l) => hasWord(l, 'PAGAMENTO', 2) || /ELETTRONICO|BANCOMAT|CARTA/i.test(l),
    ];
    for (const rule of rules) {
      for (let i = 0; i < lines.length; i++) {
        if (!rule(lines[i]) || bad.test(lines[i])) continue;
        let nums = amountsIn(lines[i]);
        if (!nums.length && lines[i + 1] && !bad.test(lines[i + 1])) nums = amountsIn(lines[i + 1]);
        if (nums.length) return nums[nums.length - 1];
      }
    }
    const all = lines.filter((l) => !bad.test(l)).flatMap(amountsIn);
    return all.length ? Math.max(...all) : null;
  }

  function findDate(text) {
    const now = new Date();
    const candidates = [];
    const re = /(\d{1,2})\s?[\/\-.]\s?(\d{1,2})\s?[\/\-.]\s?(\d{4}|\d{2})(?!\d)/g;
    for (const m of text.matchAll(re)) {
      let [d, mo, y] = [+m[1], +m[2], +m[3]];
      if (y < 100) y += 2000;
      const dt = new Date(y, mo - 1, d);
      if (dt.getMonth() !== mo - 1 || dt > new Date(now.getTime() + 86400000) || y < now.getFullYear() - 3) continue;
      // Preferisci le date vicine a "DATA" o a un orario (hh:mm)
      const ctx = text.slice(Math.max(0, m.index - 15), m.index + m[0].length + 10);
      const score = (/DATA/i.test(ctx) ? 2 : 0) + (/\d{1,2}[:.]\d{2}/.test(ctx.slice(m[0].length)) ? 1 : 0);
      candidates.push({ iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, score, idx: m.index });
    }
    candidates.sort((a, b) => b.score - a.score || b.idx - a.idx);
    return candidates.length ? candidates[0].iso : null;
  }

  function findShop(lines) {
    const skip = /(DOCUMENTO|COMMERCIALE|SCONTRINO|FISCALE|VENDITA|PRESTAZIONE|BENVENUT|GRAZIE|^\W*$)/i;
    const address = /\b(VIA|V\.LE|VIALE|PIAZZA|P\.ZZA|CORSO|C\.SO|LARGO|STRADA|LOC\.|P\.?\s?IVA|PARTITA|C\.F\.|COD\.|TEL|CAP\b|\d{5})/i;
    const top = lines.slice(0, 8);
    // Il nome del negozio sta di solito sopra l'indirizzo / la partita IVA
    const addrIdx = top.findIndex((l) => address.test(l));
    const pool = (addrIdx > 0 ? top.slice(0, addrIdx) : top).filter((l) => !skip.test(l) && !address.test(l));
    const scoreOf = (l) => {
      const letters = (l.match(/[A-Za-zÀ-ÿ]/g) || []).length;
      return letters >= 3 ? letters / l.length + (l === l.toUpperCase() ? 0.2 : 0) : 0;
    };
    const best = pool.map((l) => ({ l, s: scoreOf(l) })).filter((x) => x.s > 0.5).sort((a, b) => b.s - a.s)[0];
    if (!best) return '';
    return best.l.replace(/[^\p{L}\p{N}\s.&'’-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  }

  function parseReceipt(text) {
    const fixed = fixDigits(text);
    const lines = fixed.split('\n').map((l) => l.trim()).filter(Boolean);
    return { shop: findShop(lines), date: findDate(fixed), amount: findTotal(lines) };
  }

  // ---------- Punto d'ingresso ----------
  async function read(img, onProgress) {
    const key = getKey();
    if (key) {
      try {
        return { ...(await readWithClaude(img, key)), source: 'claude' };
      } catch (err) {
        console.error('Lettura con Claude non riuscita, uso OCR locale', err);
        const local = await readWithTesseract(img, onProgress);
        return { ...local, source: 'locale', error: err };
      }
    }
    return { ...(await readWithTesseract(img, onProgress)), source: 'locale' };
  }

  return { read, parseReceipt, getKey, setKey, binarize };
})();
