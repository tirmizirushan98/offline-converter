// OCR on the device with Tesseract (tesseract.js, bundled under vendor/tesseract, loaded only when used).
// Scanned PDFs and photos become searchable PDFs: the page stays exactly as it was and the words
// Tesseract reads are laid over it as invisible, selectable text.
/* exported Ocr */
/* global PDFLib */
const Ocr = (() => {
  const { PDFDocument, StandardFonts, PDFName } = PDFLib;
  const BASE = (typeof window !== 'undefined' && window.TESS_BASE) || new URL('vendor/tesseract/', document.baseURI).href;
  const LANGS = { eng: 'English', fra: 'French', deu: 'German', spa: 'Spanish', ita: 'Italian', por: 'Portuguese', nld: 'Dutch' };
  let lib = null, worker = null, workerLang = null, reporter = null;

  function loadLib() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (!lib) lib = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = BASE + 'tesseract.min.js';
      s.onload = () => res(window.Tesseract);
      s.onerror = () => { lib = null; rej(new Error('The text reader could not be loaded. Open the app once while online so it can be saved for offline use.')); };
      document.head.append(s);
    });
    return lib;
  }
  async function getWorker(lang) {
    if (worker && workerLang === lang) return worker;
    if (worker) { await worker.terminate(); worker = null; }
    const T = await loadLib();
    // a worker that fails to start (files missing while offline, out of memory) reports through
    // errorHandler instead of rejecting, so race it against that
    failed = new Promise((_, rej) => { failWith = rej; });
    failed.catch(() => {});
    worker = await Promise.race([T.createWorker(lang, 1, {
      workerPath: BASE + 'worker.min.js', corePath: BASE, langPath: BASE + 'lang',
      logger: (m) => { if (reporter && m && typeof m.progress === 'number') reporter(m); },
      errorHandler: (e) => { const w = worker; worker = null; workerLang = null; if (w) w.terminate().catch(() => {});
        failWith(new Error(/fetch|load|network/i.test(String(e)) ? 'The text reader could not be loaded. Open the app once while online so it can be saved for offline use.' : `The text reader stopped: ${e && e.message || e}`)); },
    }), failed]);
    workerLang = lang;
    return worker;
  }
  let failed = null, failWith = null;

  // words with positions in image pixels, and a font size and baseline for each
  async function read(canvas, lang) {
    const w = await getWorker(lang);
    const { data } = await Promise.race([w.recognize(canvas, {}, { blocks: true, text: true }), failed]);
    const words = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
      const lb = l.baseline && l.baseline.has_baseline !== false ? l.baseline : null;
      const rowH = (l.rowAttributes && l.rowAttributes.row_height) || (l.bbox.y1 - l.bbox.y0);
      for (const wd of l.words || []) {
        const t = (wd.text || '').trim();
        if (!t || wd.confidence < 15) continue;
        const cx = (wd.bbox.x0 + wd.bbox.x1) / 2;
        const base = lb && lb.x1 !== lb.x0 ? lb.y0 + (lb.y1 - lb.y0) * (cx - lb.x0) / (lb.x1 - lb.x0) : wd.bbox.y1;
        words.push({ t, x: wd.bbox.x0, w: wd.bbox.x1 - wd.bbox.x0, base, size: rowH });
      }
    }
    return { words, text: data.text || '' };
  }

  // invisible text over a page; toUser maps image pixels -> PDF user space
  function overlay(doc, page, font, words, toUser, angle, fontName) {
    page.node.setFontDictionary(PDFName.of(fontName), font.ref);
    const ops = [PDFLib.pushGraphicsState()];
    const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
    for (const wd of words) {
      const t = [...wd.t].filter(ch => { try { font.encodeText(ch); return true; } catch { return false; } }).join('');
      if (!t) continue;
      const [x, y] = toUser(wd.x, wd.base);
      const size = Math.max(1, wd.size * toUser.k);
      const natural = font.widthOfTextAtSize(t, size) || 1;
      ops.push(PDFLib.beginText(), PDFLib.setFontAndSize(fontName, size), PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.Invisible),
        PDFLib.setCharacterSqueeze(Math.max(10, Math.min(400, Math.round((wd.w * toUser.k / natural) * 100)))),
        PDFLib.setTextMatrix(c, s, -s, c, x, y), PDFLib.showText(font.encodeText(t)), PDFLib.endText());
    }
    ops.push(PDFLib.popGraphicsState());
    page.pushOperators(...ops);
  }

  // pdf: original pages kept as they are; pages that already have text are left alone
  async function pdfToSearchable(file, opts, h) {
    const lang = LANGS[opts.lang] ? opts.lang : 'eng';
    const pdf = await h.loadPdfJs(file, opts);
    const doc = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false }).catch((e) => {
      if (/encrypt/i.test(String(e))) throw new Error('This PDF is locked. Remove its password first, then try again.');
      throw e;
    });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    let done = 0, skipped = 0, found = 0;
    const texts = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const tc = await page.getTextContent();
      const existing = tc.items.map(i => i.str).join('').replace(/\s/g, '');
      if (existing.length > 30 && opts.redo !== 'all') { skipped++; texts.push(tc.items.map(i => i.str + (i.hasEOL ? '\n' : '')).join('')); continue; }
      const vp1 = page.getViewport({ scale: 1 });
      const scale = Math.min(300 / 72, 4200 / Math.max(vp1.width, vp1.height));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      reporter = (m) => h.status && m.status === 'recognizing text' && h.status(`Reading page ${n} of ${pdf.numPages}… ${Math.round(m.progress * 100)}%`);
      if (h.status) h.status(`Reading page ${n} of ${pdf.numPages}…`);
      const { words, text } = await read(c, lang);
      texts.push(text);
      found += words.length;
      const toUser = (x, y) => vp.convertToPdfPoint(x, y);
      toUser.k = 1 / scale;
      overlay(doc, pages[n - 1], font, words, toUser, page.rotate || 0, 'OcrF1');
      done++;
    }
    reporter = null;
    const stem = file.name.replace(/\.[^.]+$/, '');
    if (opts.output === 'txt') return [{ name: `${stem}.txt`, blob: new Blob([texts.join('\n\f\n')], { type: 'text/plain' }), note: noteFor(done, skipped, found) }];
    return [{ name: `${stem}-searchable.pdf`, blob: new Blob([await doc.save()], { type: 'application/pdf' }), note: noteFor(done, skipped, found) }];
  }
  function noteFor(done, skipped, found) {
    const parts = [];
    if (done) parts.push(`Read ${done} ${done === 1 ? 'page' : 'pages'} (${found} words).`);
    if (skipped) parts.push(`${skipped} ${skipped === 1 ? 'page already had' : 'pages already had'} text and ${skipped === 1 ? 'was' : 'were'} kept as ${skipped === 1 ? 'it was' : 'they were'}.`);
    if (done && !found) parts.push('No words were found. Check the language, and that the scan is sharp and the right way up.');
    return parts.join(' ');
  }

  // photos / scanned images -> one searchable PDF (or text)
  async function imagesToSearchable(files, opts, h) {
    const lang = LANGS[opts.lang] ? opts.lang : 'eng';
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const texts = [];
    let found = 0;
    for (let i = 0; i < files.length; i++) {
      const img = await h.loadImage(files[i]);
      const k0 = Math.min(1, 4200 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k0); c.height = Math.round(img.naturalHeight * k0);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      reporter = (m) => h.status && m.status === 'recognizing text' && h.status(`Reading image ${i + 1} of ${files.length}… ${Math.round(m.progress * 100)}%`);
      if (h.status) h.status(`Reading image ${i + 1} of ${files.length}…`);
      const { words, text } = await read(c, lang);
      texts.push(text);
      found += words.length;
      const k = Math.min(1, 842 / Math.max(c.width, c.height)); // long side at most A4 height
      const W = c.width * k, H = c.height * k;
      const jpg = await doc.embedJpg(await (await h.canvasToBlob(c, 'image/jpeg', 0.88)).arrayBuffer());
      const page = doc.addPage([W, H]);
      page.drawImage(jpg, { x: 0, y: 0, width: W, height: H });
      const toUser = (x, y) => [x * k, H - y * k];
      toUser.k = k;
      overlay(doc, page, font, words, toUser, 0, 'OcrF1');
    }
    reporter = null;
    const stem = files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '') : 'scanned-images';
    const note = found ? `Read ${files.length} ${files.length === 1 ? 'image' : 'images'} (${found} words).` : 'No words were found. Check the language, and that the photo is sharp and the right way up.';
    if (opts.output === 'txt') return [{ name: `${stem}.txt`, blob: new Blob([texts.join('\n\f\n')], { type: 'text/plain' }), note }];
    return [{ name: `${stem}-searchable.pdf`, blob: new Blob([await doc.save()], { type: 'application/pdf' }), note }];
  }

  async function run(files, opts, h) {
    const isPdf = (f) => /\.pdf$/i.test(f.name);
    if (files.some(isPdf) && !files.every(isPdf)) throw new Error('Add either PDFs or images, not both at once.');
    try {
      if (files.every(isPdf)) {
        const out = [];
        for (const f of files) out.push(...await pdfToSearchable(f, opts, h));
        return out;
      }
      return await imagesToSearchable(files, opts, h);
    } catch (e) {
      if (worker && /memory|abort/i.test(String(e))) { await worker.terminate().catch(() => {}); worker = null; }
      throw e;
    }
  }
  return { run, LANGS };
})();
