// Translation with the translator built into Chrome (Translator and LanguageDetector APIs, Chrome 138+
// on computers). The model runs on the device and works offline once a language has been downloaded,
// so the text never leaves the computer. Word files keep their structure; PDFs are rebuilt as Word first.
/* exported Translate */
/* global JSZip, PdfToWord */
const Translate = (() => {
  const NAMES = new Intl.DisplayNames(['en'], { type: 'language' });
  const name = (code) => { try { return NAMES.of(code); } catch { return code; } };
  const stem = (n) => n.replace(/\.[^.]+$/, '');

  async function detect(sample) {
    if (!('LanguageDetector' in self)) throw new Error('Pick the language the document is in under "From" (this browser can\'t detect it).');
    const d = await self.LanguageDetector.create();
    const [best] = await d.detect(sample.slice(0, 4000));
    d.destroy && d.destroy();
    if (!best || best.detectedLanguage === 'und' || best.confidence < 0.4) throw new Error('The language of this document couldn\'t be worked out. Pick it under "From".');
    return best.detectedLanguage.split('-')[0];
  }

  async function translator(from, to, status) {
    if (!('Translator' in self)) throw new Error('Translation needs the translator built into Chrome on a computer (version 138 or newer). Open this page in Chrome on a Mac, Windows or Linux computer.');
    const pair = { sourceLanguage: from, targetLanguage: to };
    const a = await self.Translator.availability(pair);
    if (a === 'unavailable') throw new Error(`Chrome can't translate from ${name(from)} into ${name(to)} yet.`);
    if (a !== 'available' && status) status(`Downloading ${name(from)} to ${name(to)} (only the first time)…`);
    return self.Translator.create({ ...pair, monitor(m) {
      m.addEventListener('downloadprogress', (e) => status && status(`Downloading ${name(from)} to ${name(to)}… ${Math.round((e.loaded || 0) * 100)}%`));
    } });
  }

  // translate many strings, reusing repeats, with progress
  async function translateAll(t, texts, status) {
    const cache = new Map(), out = [];
    const total = texts.filter(x => x.trim()).length;
    let done = 0;
    for (const s of texts) {
      if (!s.trim() || !/\p{L}/u.test(s)) { out.push(s); continue; }
      if (!cache.has(s)) {
        const lead = s.match(/^\s*/)[0], tail = s.match(/\s*$/)[0];
        cache.set(s, lead + await t.translate(s.trim()) + tail);
      }
      out.push(cache.get(s));
      done++;
      if (status && done % 5 === 0) status(`Translating… ${Math.round((done / total) * 100)}%`);
    }
    return out;
  }

  // ---- Word: translate each paragraph as a whole, put the result in its first text run
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  async function docx(blob, to, from, status) {
    const zip = await JSZip.loadAsync(blob);
    const parts = Object.keys(zip.files).filter(n => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n));
    const docs = [];
    const paras = [];
    for (const p of parts) {
      const xml = new DOMParser().parseFromString(await zip.file(p).async('text'), 'application/xml');
      docs.push({ p, xml });
      for (const para of xml.getElementsByTagNameNS(W, 'p')) {
        const ts = [...para.getElementsByTagNameNS(W, 't')];
        const text = ts.map(t => t.textContent).join('');
        if (text.trim()) paras.push({ ts, text });
      }
    }
    if (!paras.length) throw new Error('This document has no text to translate.');
    if (from === 'auto') from = await detect(paras.map(x => x.text).join('\n'));
    if (from === to) throw new Error(`This document is already in ${name(to)}.`);
    const t = await translator(from, to, status);
    const result = await translateAll(t, paras.map(x => x.text), status);
    paras.forEach((x, i) => {
      x.ts[0].textContent = result[i];
      x.ts[0].setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      for (const e of x.ts.slice(1)) e.textContent = '';
    });
    const ser = new XMLSerializer();
    for (const d of docs) zip.file(d.p, ser.serializeToString(d.xml));
    // mark the document's language so spell check and screen readers follow
    const out = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    t.destroy && t.destroy();
    return { blob: out, from };
  }

  // ---- plain text and Markdown: paragraph by paragraph, keeping Markdown markers and code
  async function text(src, to, from, status, md) {
    const lines = src.replace(/\r\n?/g, '\n').split('\n');
    const keys = [];
    let code = false;
    const pieces = lines.map((l) => {
      if (md && /^\s*(```|~~~)/.test(l)) { code = !code; return { raw: l }; }
      if (code || !l.trim()) return { raw: l };
      const m = md ? l.match(/^(\s*(?:#{1,6}\s+|[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+|>\s*)*)(.*)$/) : [l, '', l];
      keys.push(m[2]);
      return { pre: m[1], text: m[2] };
    });
    if (!keys.length) throw new Error('This file has no text to translate.');
    if (from === 'auto') from = await detect(keys.join('\n'));
    if (from === to) throw new Error(`This file is already in ${name(to)}.`);
    const t = await translator(from, to, status);
    const res = await translateAll(t, keys, status);
    let k = 0;
    const outText = pieces.map(p => p.raw !== undefined ? p.raw : p.pre + res[k++]).join('\n');
    t.destroy && t.destroy();
    return { text: outText, from };
  }

  // ---- web page: translate text in each block element, keeping the page itself
  async function html(src, to, from, status) {
    const doc = new DOMParser().parseFromString(src, 'text/html');
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) =>
      n.nodeValue.trim() && !n.parentElement.closest('script,style,code,pre,noscript') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    if (!nodes.length) throw new Error('This page has no text to translate.');
    if (from === 'auto') from = await detect(nodes.map(n => n.nodeValue).join(' '));
    if (from === to) throw new Error(`This page is already in ${name(to)}.`);
    const t = await translator(from, to, status);
    const res = await translateAll(t, nodes.map(n => n.nodeValue), status);
    nodes.forEach((n, i) => { n.nodeValue = res[i]; });
    doc.documentElement.setAttribute('lang', to);
    if (['ar', 'ur', 'fa', 'he'].includes(to)) doc.documentElement.setAttribute('dir', 'rtl');
    t.destroy && t.destroy();
    return { text: '<!doctype html>\n' + doc.documentElement.outerHTML, from };
  }

  async function run(files, opts, h) {
    const to = opts.target || 'en', from0 = opts.source || 'auto';
    const out = [];
    for (const f of files) {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      const status = h.status;
      if (ext === 'docx' || ext === 'pdf') {
        let src = f;
        if (ext === 'pdf') {
          if (status) status('Reading the PDF…');
          const pdf = await h.loadPdfJs(f, opts);
          src = (await PdfToWord.convert(pdf, {}, { renderPage: h.renderPage, canvasToBlob: h.canvasToBlob })).blob;
        }
        const r = await docx(src, to, from0, status);
        out.push({ name: `${stem(f.name)} (${name(to)}).docx`, blob: r.blob, note: `Translated from ${name(r.from)}.` });
      } else if (ext === 'html' || ext === 'htm') {
        const r = await html(await f.text(), to, from0, status);
        out.push({ name: `${stem(f.name)} (${name(to)}).html`, blob: new Blob([r.text], { type: 'text/html' }), note: `Translated from ${name(r.from)}.` });
      } else {
        const r = await text((await f.text()).replace(/^\uFEFF/, ''), to, from0, status, ext !== 'txt');
        out.push({ name: `${stem(f.name)} (${name(to)}).${ext}`, blob: new Blob([r.text], { type: 'text/plain' }), note: `Translated from ${name(r.from)}.` });
      }
    }
    return out;
  }
  return { run };
})();
