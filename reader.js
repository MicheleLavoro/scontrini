// Lettura dello scontrino, tutta sul telefono e gratuita (Tesseract.js).
// Estrae P.IVA del negozio, numero del documento, data, ora e importo.
// Passi: 1) isola la carta dal tavolo  2) binarizzazione adattiva  3) raddrizza  4) OCR  5) regole sul testo

const ReceiptReader = (() => {
  // ---------- 1) Maschera della carta ----------
  // Lo scontrino è chiaro e poco saturo; tavolo, mani e sfondi sono più scuri o colorati.
  function paperMask(img) {
    const W = 400, scale = Math.min(1, W / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * scale));
    c.height = Math.max(1, Math.round(img.height * scale));
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const { width: w, height: h } = c;
    const p = ctx.getImageData(0, 0, w, h).data;
    const paper = new Uint8Array(w * h);
    // soglia di luminosità adattiva: la carta è nella parte alta dell'istogramma
    const lum = new Float32Array(w * h);
    for (let i = 0, j = 0; j < w * h; i += 4, j++) lum[j] = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2];
    const sorted = Array.from(lum).sort((a, b) => a - b);
    const bright = sorted[Math.floor(sorted.length * 0.95)];
    // bilanciamento del bianco: con luce calda o fredda la carta sembra "colorata".
    // Il colore medio delle parti più chiare (la carta) diventa il riferimento neutro.
    const ref = [0, 0, 0]; let nRef = 0;
    for (let i = 0, j = 0; j < w * h; i += 4, j++)
      if (lum[j] >= bright) { ref[0] += p[i]; ref[1] += p[i + 1]; ref[2] += p[i + 2]; nRef++; }
    const top = Math.max(...ref) || 1;
    const gain = ref.map((v) => (nRef && v > 0 ? top / v : 1));
    for (let i = 0, j = 0; j < w * h; i += 4, j++) {
      const r = p[i] * gain[0], g = p[i + 1] * gain[1], bl = p[i + 2] * gain[2];
      const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
      const sat = mx ? (mx - mn) / mx : 0;
      paper[j] = sat < 0.16 && lum[j] > Math.max(75, bright * 0.4) ? 1 : 0;
    }
    // componenti connesse della carta
    const label = new Int32Array(w * h).fill(-1);
    const comps = [];   // { id, size, x0, x1 }
    const stack = [];
    for (let s = 0; s < w * h; s++) {
      if (!paper[s] || label[s] !== -1) continue;
      let size = 0, x0 = w, x1 = 0; stack.push(s); label[s] = s;
      while (stack.length) {
        const k = stack.pop(); size++;
        const x = k % w, y = (k / w) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        for (const n of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, y > 0 ? k - w : -1, y < h - 1 ? k + w : -1])
          if (n >= 0 && paper[n] && label[n] === -1) { label[n] = s; stack.push(n); }
      }
      comps.push({ id: s, size, x0, x1 });
    }
    const mask = new Uint8Array(w * h);
    const best = comps.reduce((a, b) => (b.size > (a ? a.size : 0) ? b : a), null);
    // nessuna carta riconoscibile (es. foto molto ravvicinata): usa tutta l'immagine
    if (!best || best.size < w * h * 0.05) { mask.fill(1); return { mask, w, h }; }
    // una piega o un'ombra possono spezzare lo scontrino in più pezzi: tieni anche i pezzi
    // grandi che stanno nella stessa colonna del pezzo principale (le macchie sul tavolo no)
    const keep = new Set([best.id]);
    for (const c of comps) {
      if (c === best || c.size < best.size * 0.08) continue;
      const overlap = Math.min(c.x1, best.x1) - Math.max(c.x0, best.x0);
      if (overlap > 0.6 * Math.min(c.x1 - c.x0, best.x1 - best.x0)) keep.add(c.id);
    }
    const inPaper = (k) => keep.has(label[k]);
    // riempi i "buchi" (il testo) chiudendo righe e colonne della carta
    const rowFill = new Uint8Array(w * h), colFill = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      let a = -1, b = -1;
      for (let x = 0; x < w; x++) if (inPaper(y * w + x)) { if (a < 0) a = x; b = x; }
      for (let x = a; a >= 0 && x <= b; x++) rowFill[y * w + x] = 1;
    }
    for (let x = 0; x < w; x++) {
      let a = -1, b = -1;
      for (let y = 0; y < h; y++) if (inPaper(y * w + x)) { if (a < 0) a = y; b = y; }
      for (let y = a; a >= 0 && y <= b; y++) colFill[y * w + x] = 1;
    }
    for (let k = 0; k < w * h; k++) mask[k] = rowFill[k] & colFill[k];
    // restringi di qualche pixel: il bordo della carta (ombra, piega) non deve diventare "inchiostro"
    const R = 3;
    const eroded = new Uint8Array(w * h);
    for (let y = R; y < h - R; y++)
      for (let x = R; x < w - R; x++) {
        let all = 1;
        for (let dy = -R; dy <= R && all; dy += R) for (let dx = -R; dx <= R && all; dx += R) all = mask[(y + dy) * w + x + dx];
        eroded[y * w + x] = all;
      }
    return { mask: eroded, w, h };
  }

  // ---------- 2) Binarizzazione adattiva (Bradley) solo dentro la carta ----------
  function binarize(img, size = 2000) {
    const { mask, w: mw, h: mh } = paperMask(img);
    const scale = Math.min(2.5, size / Math.max(img.width, img.height));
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
    // fuori dalla carta = bianco (così il tavolo non genera "lettere")
    const inPaper = (x, y) => mask[Math.min(mh - 1, (y * mh / h) | 0) * mw + Math.min(mw - 1, (x * mw / w) | 0)];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!inPaper(x, y)) raw[y * w + x] = 255;
    // leggera sfocatura 3x3 contro il rumore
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
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - s), y2 = Math.min(h - 1, y + s);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - s), x2 = Math.min(w - 1, x + s);
        const count = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum = integral[(y2 + 1) * (w + 1) + (x2 + 1)] - integral[y1 * (w + 1) + (x2 + 1)]
                  - integral[(y2 + 1) * (w + 1) + x1] + integral[y1 * (w + 1) + x1];
        const mean = sum / count, g = gray[y * w + x];
        out[y * w + x] = mean > 90 && g < mean * (1 - T) && mean - g > 20 ? 1 : 0;   // 1 = inchiostro
      }
    }
    return { ink: out, w, h };
  }

  // ---------- 3) Raddrizzamento: angolo che rende più "nette" le righe di testo ----------
  function skewAngle(ink, w, h) {
    const pts = [];
    const step = Math.max(1, Math.round(Math.sqrt((w * h) / 400000)));
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (ink[y * w + x]) pts.push(x, y);
    if (pts.length < 200) return 0;
    const score = (deg) => {
      const a = deg * Math.PI / 180, sn = Math.sin(a), cs = Math.cos(a);
      const bins = new Map();
      for (let i = 0; i < pts.length; i += 2) {
        const r = Math.round((pts[i + 1] * cs - pts[i] * sn) / 3);
        bins.set(r, (bins.get(r) || 0) + 1);
      }
      let sq = 0; for (const v of bins.values()) sq += v * v;
      return sq;
    };
    let best = 0, bestS = -1;
    for (let a = -40; a <= 40; a += 1) { const sc = score(a); if (sc > bestS) { bestS = sc; best = a; } }
    let fine = best;
    for (let a = best - 1; a <= best + 1; a += 0.25) { const sc = score(a); if (sc > bestS) { bestS = sc; fine = a; } }
    return fine;
  }

  const inkOf = (canvas) => {
    const { width: w, height: h } = canvas;
    const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    const ink = new Uint8Array(w * h);
    for (let k = 0; k < w * h; k++) ink[k] = d[k * 4] < 128 ? 1 : 0;
    return { ink, w, h };
  };

  // Immagine finale per l'OCR: raddrizzata e ritagliata sul testo
  function prepare(img, size) {
    const { ink, w, h } = binarize(img, size);
    const src = document.createElement('canvas');
    src.width = w; src.height = h;
    const sctx = src.getContext('2d');
    const id = sctx.createImageData(w, h);
    for (let k = 0; k < w * h; k++) { const v = ink[k] ? 0 : 255; id.data[k * 4] = id.data[k * 4 + 1] = id.data[k * 4 + 2] = v; id.data[k * 4 + 3] = 255; }
    sctx.putImageData(id, 0, 0);
    return deskewAndCrop(src, skewAngle(ink, w, h));
  }

  // Lettura a parte di una fascia dello scontrino (da..a, in frazioni dell'altezza),
  // raddrizzata per conto suo: utile se lo scontrino è piegato o curvo
  const header = (c) => band(c, 0, 0.25);   // intestazione: P.IVA del negozio
  const footer = (c) => band(c, 0.6, 1);    // fondo: data, ora, numero documento
  function band(preparedCanvas, from, to) {
    const { width: w, height: h } = preparedCanvas;
    const y0 = Math.round(h * from);
    const top = document.createElement('canvas');
    top.width = w; top.height = Math.max(1, Math.round(h * to) - y0);
    top.getContext('2d').drawImage(preparedCanvas, 0, y0, w, top.height, 0, 0, w, top.height);
    const { ink } = inkOf(top);
    const r = deskewAndCrop(top, skewAngle(ink, top.width, top.height));
    // ingrandisci: aiuta con i caratteri piccoli o stretti
    const big = document.createElement('canvas');
    const k = Math.min(2, 1800 / r.canvas.width);
    big.width = Math.round(r.canvas.width * k); big.height = Math.round(r.canvas.height * k);
    const bctx = big.getContext('2d');
    bctx.imageSmoothingEnabled = true;
    bctx.drawImage(r.canvas, 0, 0, big.width, big.height);
    return big.toDataURL('image/png');
  }

  function deskewAndCrop(src, angle) {
    const { width: w, height: h } = src;
    const a = -angle * Math.PI / 180;
    const rw = Math.ceil(Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a)));
    const rh = Math.ceil(Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a)));
    const rot = document.createElement('canvas');
    rot.width = rw; rot.height = rh;
    const rctx = rot.getContext('2d');
    rctx.fillStyle = '#fff'; rctx.fillRect(0, 0, rw, rh);
    rctx.translate(rw / 2, rh / 2); rctx.rotate(a); rctx.drawImage(src, -w / 2, -h / 2);
    // ritaglia sul testo (con margine)
    const rd = rctx.getImageData(0, 0, rw, rh).data;
    let x0 = rw, y0 = rh, x1 = 0, y1 = 0;
    for (let y = 0; y < rh; y += 2) for (let x = 0; x < rw; x += 2) if (rd[(y * rw + x) * 4] < 128) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 <= x0) return { canvas: rot, dataUrl: rot.toDataURL('image/png'), angle };
    const m = 30;
    x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(rw, x1 + m); y1 = Math.min(rh, y1 + m);
    const out = document.createElement('canvas');
    out.width = x1 - x0; out.height = y1 - y0;
    out.getContext('2d').drawImage(rot, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return { canvas: out, dataUrl: out.toDataURL('image/png'), angle };
  }

  // ---------- 4) OCR ----------
  let workerPromise = null;
  const getWorker = () => (workerPromise ||= Tesseract.createWorker('ita'));

  // psm 3 = impaginazione automatica, psm 6 = blocco unico di testo
  async function ocr(worker, dataUrl, psm = '3') {
    await worker.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await worker.recognize(dataUrl, {}, { text: true, blocks: true });
    if (!data.lines && data.blocks) data.lines = data.blocks.flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
    return data;
  }

  async function read(img, onProgress, opts = {}) {
    const step = (v) => onProgress && onProgress(v);
    step(0.1);
    const prepared = prepare(img, opts.size);
    step(0.25);
    const worker = await getWorker();
    step(0.35);
    const main = await ocr(worker, prepared.dataUrl, opts.psm || '6');
    step(0.6);
    // seconda lettura dell'intestazione: la P.IVA del negozio è lì
    let headText = '';
    try { headText = (await ocr(worker, header(prepared.canvas))).text; }
    catch (e) { console.warn('Lettura intestazione non riuscita', e); }
    const result = parseReceipt(main.text, headText);
    step(0.8);
    // se manca qualcosa del fondo (data, ora, numero) rileggi la parte bassa a parte
    if (!result.date || !result.time || !result.number) {
      try {
        const foot = parseReceipt((await ocr(worker, footer(prepared.canvas))).text);
        for (const k of ['date', 'time', 'number']) if (!result[k] && foot[k]) result[k] = foot[k];
      } catch (e) { console.warn('Lettura del fondo non riuscita', e); }
    }
    step(1);
    return result;
  }

  // ---------- 5) Regole sul testo ----------
  // Corregge gli errori tipici dell'OCR dentro numeri e date (O->0, l->1, S->5, ...)
  function fixDigits(s) {
    return s.replace(/[0-9OoIlSBZ|]{1,}[,.][0-9OoIlSBZ|]{2}\b|\b[0-9OoIlSBZ|]{1,2}\s?[\/\-.]\s?[0-9OoIlSBZ|]{1,2}\s?[\/\-.]\s?[0-9OoIlSBZ|]{2,4}\b/g,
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
    line.toUpperCase().split(/[^A-Z0-9]+/).some((w) => w.length >= word.length - 2 && lev(w, word) <= maxErr);

  // importi: "12,00", "1.234,50"; non le percentuali IVA ("10,00%")
  const AMOUNT_RE = /(\d{1,3}(?:[.\s]\d{3})+|\d{1,5})\s?[,.]\s?(\d{2})(?!\d|\s?[%‰])/g;
  function amountsIn(line) {
    const out = [];
    for (const m of line.matchAll(AMOUNT_RE)) out.push(parseFloat(m[1].replace(/[.\s]/g, '') + '.' + m[2]));
    return out.filter((n) => n > 0 && n < 100000);
  }

  // Il totale riceve un punteggio: vicino a "TOTALE", ripetuto (totale e pagato/non riscosso), il più alto
  function findTotal(lines) {
    const bad = /(IVA|IMPONIBILE|RESTO|SCONTO|SUBTOT|SUB TOT|RISPARMI|PUNTI|BUONO|ARROTOND|%)/i;
    const isTotal = (l) => hasWord(l, 'TOTALE', 2) || hasWord(l, 'COMPLESSIVO', 3) || /\bTOT\b/i.test(l);
    const isPaid = (l) => /IMPORTO\s*PAGATO|NON\s*RISCOSS|PAGAMENTO|ELETTRONICO|BANCOMAT|CONTANT/i.test(l);
    // righe che, sommate, devono dare il totale (il contante no: può esserci il resto)
    const isSettled = (l) => /IMPORTO\s*PAGATO|NON\s*RISCOSS|ELETTRONICO|BANCOMAT|CARTA/i.test(l);
    const cands = new Map();   // valore -> punteggio
    const add = (v, s) => cands.set(v, (cands.get(v) || 0) + s);
    const totalLineValues = [];
    let settled = 0;
    lines.forEach((l, i) => {
      const nums = amountsIn(l);
      const lineBad = bad.test(l) && !isTotal(l);
      if (isSettled(l)) settled += nums.length ? nums[nums.length - 1] : 0;
      for (const v of nums) {
        add(v, 1);                                       // ogni comparsa conta (il totale di solito appare 2+ volte)
        if (lineBad) add(v, -2);
        if (isTotal(l) && !/IVA/i.test(l)) { add(v, 6); totalLineValues.push(v); }
        if (isPaid(l)) add(v, 2);
        if (i > 0 && isTotal(lines[i - 1]) && !bad.test(l)) add(v, 3);
      }
    });
    if (!cands.size) return null;
    settled = Math.round(settled * 100) / 100;
    // pagato + non riscosso = totale: conferma forte
    if (settled > 0 && cands.has(settled)) add(settled, 5);
    // cifra persa dall'OCR: "6,00" letto al posto di "26,00" -> vince il numero completo
    for (const v of totalLineValues)
      for (const u of cands.keys())
        if (u > v && u.toFixed(2).endsWith(v.toFixed(2))) add(u, 6);
    const max = Math.max(...cands.keys());
    add(max, 2);
    return [...cands.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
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
      // preferisci le date vicine a "DATA" o seguite da un orario (hh:mm)
      const ctx = text.slice(Math.max(0, m.index - 15), m.index + m[0].length + 10);
      const score = (/DATA/i.test(ctx) ? 2 : 0) + (/\d{1,2}[:.]\d{2}/.test(ctx.slice(15)) ? 1 : 0);
      candidates.push({ iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, score, idx: m.index });
    }
    candidates.sort((a, b) => b.score - a.score || b.idx - a.idx);
    return candidates.length ? candidates[0].iso : null;
  }

  // Lettere che l'OCR scambia per cifre dentro i numeri
  const toDigits = (s) => s.replace(/[OoUDQ]/g, '0').replace(/[Il|]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2');

  // Partita IVA italiana: 11 cifre con cifra di controllo
  function validVat(v) {
    if (!/^\d{11}$/.test(v) || /^0{11}$/.test(v)) return false;
    let s = 0;
    for (let i = 0; i < 10; i++) {
      let d = +v[i];
      if (i % 2) { d *= 2; if (d > 9) d -= 9; }
      s += d;
    }
    return (10 - (s % 10)) % 10 === +v[10];
  }

  // P.IVA del negozio: sta in cima. Più in basso può esserci quella del cliente
  // (scontrino intestato all'azienda), che va ignorata.
  function findVat(text, headText = '') {
    const vatsIn = (t) => {
      const out = [];
      // 11 cifre, anche spezzate da spazi ("03 707300160") o con lettere scambiate
      for (const m of t.matchAll(/(?<![0-9A-Z])[0-9OoIlSBZ|UDQ](?:\s?[0-9OoIlSBZ|UDQ]){10}(?![0-9])/g)) {
        const v = toDigits(m[0].replace(/\s/g, ''));
        if (validVat(v)) out.push({ v, idx: m.index });
      }
      return out;
    };
    // fine dell'intestazione: da qui in giù iniziano articoli e dati del cliente
    const endHead = (t) => {
      const m = t.match(/DOCUMENTO\s*COMMERCIALE|DESCRIZIONE|SCONTRINO|PREZZO/i);
      return m ? m.index : t.length;
    };
    const fromHead = vatsIn(headText.slice(0, endHead(headText)));
    if (fromHead.length) return fromHead[0].v;
    const fromMain = vatsIn(text).filter((x) => x.idx < endHead(text));
    return fromMain.length ? fromMain[0].v : '';
  }

  // Ora: quella scritta accanto alla data (es. "17-11-2026 13:15"), altrimenti la prima hh:mm
  function findTime(text) {
    const valid = (h, m) => +h < 24 && +m < 60;
    const nearDate = /\d{1,2}\s?[\/\-.]\s?\d{1,2}\s?[\/\-.]\s?\d{2,4}\D{1,6}(\d{1,2})\s?[:.]\s?(\d{2})(?!\d)/.exec(text);
    if (nearDate && valid(nearDate[1], nearDate[2])) return `${nearDate[1].padStart(2, '0')}:${nearDate[2]}`;
    for (const m of text.matchAll(/(?<![\d,.])(\d{1,2})\s?:\s?(\d{2})(?![\d,])/g))
      if (valid(m[1], m[2])) return `${m[1].padStart(2, '0')}:${m[2]}`;
    return '';
  }

  // Numero del documento: "DOCUMENTO N. 0230-0012", "DOC. N. 123", "SCONTRINO N. 45"
  function findNumber(text) {
    const m = /(?:DOC(?:UMENTO)?|SCONTRINO|DOC\.)\s*[.:]?\s*N\s*[.°º:o]?\s*[.:]?\s*([0-9OoIlSBZ|]{1,6}(?:\s?[-\/]\s?[0-9OoIlSBZ|]{1,6})?)/i.exec(text);
    if (m) return toDigits(m[1]).replace(/\s/g, '');
    // senza scritta davanti: il tipico formato "chiusura-numero" (0230-0012) su una riga a sé
    const n = /(?:^|\n)[^\n\d]{0,20}(\d{4})\s?-\s?(\d{4})\s*(?:\n|$)/.exec(text);
    return n ? `${n[1]}-${n[2]}` : '';
  }

  const cleanLines = (text) => fixDigits(text).split('\n').map((l) => l.trim()).filter(Boolean);

  function parseReceipt(text, headText = '') {
    const lines = cleanLines(text);
    const fixed = fixDigits(text);
    return {
      vat: findVat(text, headText),
      number: findNumber(text),
      date: findDate(fixed),
      time: findTime(fixed),
      amount: findTotal(lines),
    };
  }

  return { read, parseReceipt, prepare, header, footer, cleanLines, ocr, validVat };
})();
