// E-books (EPUB) on the device: read an EPUB into a book-like PDF or plain text, and make an EPUB
// from Word, Markdown, text, web pages or PDFs. EPUB is a zip of web pages, so JSZip does the heavy lifting.
/* exported Ebook */
/* global JSZip, PDFLib, mammoth, PdfToWord */
const Ebook = (() => {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const stem = (n) => n.replace(/\.[^.]+$/, '');
  const xmlEsc = (t) => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const dirOf = (p) => p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
  function resolve(base, rel) {
    const parts = (dirOf(base) + rel.split('#')[0]).split('/');
    const out = [];
    for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
    return out.join('/');
  }
  const parseXml = (t) => new DOMParser().parseFromString(t, 'application/xml');

  // ---------- reading ----------
  async function readEpub(file) {
    let zip;
    try { zip = await JSZip.loadAsync(file); } catch { throw new Error('This file is not a readable EPUB.'); }
    const container = zip.file('META-INF/container.xml');
    if (!container) throw new Error('This EPUB is missing its table of contents (META-INF/container.xml).');
    const opfPath = parseXml(await container.async('text')).querySelector('rootfile').getAttribute('full-path');
    if (zip.file('META-INF/encryption.xml') && /EncryptedData/.test(await zip.file('META-INF/encryption.xml').async('text')) &&
        !/obfuscation|font/i.test(await zip.file('META-INF/encryption.xml').async('text')))
      throw new Error('This e-book is copy-protected (DRM), so it can\'t be converted.');
    const opf = parseXml(await zip.file(opfPath).async('text'));
    const meta = (tag) => { const e = opf.getElementsByTagNameNS('*', tag)[0]; return e ? e.textContent.trim() : ''; };
    const manifest = {};
    for (const it of opf.getElementsByTagNameNS('*', 'item')) manifest[it.getAttribute('id')] = { href: resolve(opfPath, decodeURIComponent(it.getAttribute('href'))), type: it.getAttribute('media-type') };
    const spine = [...opf.getElementsByTagNameNS('*', 'itemref')].filter(i => i.getAttribute('linear') !== 'no').map(i => manifest[i.getAttribute('idref')]).filter(Boolean);
    const chapters = [];
    for (const item of spine) {
      const f = zip.file(item.href);
      if (!f) continue;
      const text = await f.async('text');
      let doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
      if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(text, 'text/html');
      const body = doc.body || doc.getElementsByTagName('body')[0];
      if (!body) continue;
      chapters.push({ href: item.href, body });
    }
    return { zip, title: meta('title'), author: meta('creator'), lang: meta('language'), chapters };
  }
  async function imageBytes(book, href, base) {
    const path = resolve(base, decodeURIComponent(href));
    const f = book.zip.file(path);
    if (!f) return null;
    return { bytes: await f.async('uint8array'), ext: (path.split('.').pop() || '').toLowerCase() };
  }

  // DOM -> blocks: { kind: 'h1'..'h6'|'p'|'li'|'quote'|'pre'|'hr'|'img', runs: [{ t, b, i, m }], src }
  const BLOCK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TR', 'DT', 'DD', 'FIGCAPTION', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'ASIDE', 'NAV', 'FIGURE', 'UL', 'OL', 'TABLE', 'TBODY', 'THEAD', 'DL', 'BODY', 'HR', 'CENTER', 'ADDRESS']);
  function toBlocks(body, base) {
    const blocks = [];
    let cur = null;
    const kindOf = (el) => {
      for (let e = el; e && e !== body.parentNode; e = e.parentElement) {
        const n = (e.localName || '').toUpperCase();
        if (/^H[1-6]$/.test(n)) return n.toLowerCase();
        if (n === 'LI') return 'li';
        if (n === 'BLOCKQUOTE') return 'quote';
        if (n === 'PRE') return 'pre';
      }
      return 'p';
    };
    const start = (el) => { cur = { kind: kindOf(el), runs: [] }; blocks.push(cur); };
    const end = () => { cur = null; };
    const walk = (node, st) => {
      for (const ch of node.childNodes) {
        if (ch.nodeType === 3) {
          const t = st.m ? ch.nodeValue : ch.nodeValue.replace(/\s+/g, ' ');
          if (!t.trim() && !(cur && cur.runs.length && t === ' ')) continue;
          if (!cur) start(ch.parentElement || node);
          cur.runs.push({ t, b: st.b, i: st.i, m: st.m });
          continue;
        }
        if (ch.nodeType !== 1) continue;
        const n = (ch.localName || '').toUpperCase();
        if (['SCRIPT', 'STYLE', 'HEAD', 'TITLE'].includes(n)) continue;
        if (n === 'BR') { if (cur) cur.runs.push({ t: '\n', b: st.b, i: st.i, m: st.m }); continue; }
        if (n === 'HR') { end(); blocks.push({ kind: 'hr' }); continue; }
        if (n === 'IMG' || n === 'IMAGE') {
          const src = ch.getAttribute('src') || ch.getAttribute('xlink:href') || ch.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || ch.getAttribute('href');
          if (src) { end(); blocks.push({ kind: 'img', src, base, alt: ch.getAttribute('alt') || '' }); }
          continue;
        }
        const ns = { b: st.b || ['B', 'STRONG', 'TH'].includes(n) || /^H[1-6]$/.test(n), i: st.i || ['I', 'EM', 'CITE'].includes(n), m: st.m || ['CODE', 'PRE', 'KBD', 'TT'].includes(n) };
        if (n === 'TABLE') { // one line per row, cells side by side
          end();
          for (const tr of ch.querySelectorAll('tr')) {
            const cells = [...tr.children].map(td => td.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
            if (cells.length) blocks.push({ kind: 'p', runs: [{ t: cells.join('   \u00b7   '), b: tr.querySelector('th') != null, i: false, m: false }] });
          }
          continue;
        }
        if (BLOCK.has(n)) { end(); walk(ch, ns); end(); }
        else if (n === 'TD' || n === 'TH') { if (cur && cur.runs.length) cur.runs.push({ t: '   ', b: false, i: false, m: false }); walk(ch, ns); }
        else walk(ch, ns);
      }
    };
    walk(body, { b: false, i: false, m: false });
    return blocks.filter(b => b.kind === 'hr' || b.kind === 'img' || b.runs.some(r => r.t.trim()));
  }

  // ---------- EPUB -> PDF (real text, book layout) ----------
  const PAGE = { a5: [419.53, 595.28], a4: [595.28, 841.89], letter: [612, 792] };
  async function toPdf(file, opts, h) {
    const book = await readEpub(file);
    const all = book.chapters.map(c => toBlocks(c.body, c.href));
    const doc = await PDFDocument.create();
    doc.setTitle(book.title || stem(file.name));
    if (book.author) doc.setAuthor(book.author);
    const F = {
      r: await doc.embedFont(StandardFonts.TimesRoman), b: await doc.embedFont(StandardFonts.TimesRomanBold),
      i: await doc.embedFont(StandardFonts.TimesRomanItalic), bi: await doc.embedFont(StandardFonts.TimesRomanBoldItalic),
      h: await doc.embedFont(StandardFonts.HelveticaBold), m: await doc.embedFont(StandardFonts.Courier),
    };
    const ok = (t) => { try { F.r.encodeText(t); return true; } catch { return false; } };
    const allText = all.flat().filter(b => b.runs).map(b => b.runs.map(r => r.t).join('')).join('');
    const clean = (t) => t.replace(/[\u2028\u2029\u00ad\u200b-\u200d\ufeff]/g, '').replace(/\u00a0/g, ' ').replace(/[\u2010\u2011]/g, '-');
    const bad = [...new Set([...clean(allText)].filter(ch => ch !== '\n' && !ok(ch)))];
    if (bad.length > 20) { // mostly non-Latin text: the built-in fonts can't show it, so lay out with the browser instead
      if (!h.htmlToPdfBlob) throw new Error('This book uses characters the PDF maker can\'t show.');
      const html = book.chapters.map((c, i) => `<section ${i ? 'style="page-break-before:always"' : ''}>${c.body.innerHTML}</section>`).join('');
      return [{ name: `${stem(file.name)}.pdf`, blob: await h.htmlToPdfBlob(html), note: 'This book\'s alphabet needs the browser to draw it, so its pages are pictures and the text can\'t be selected.' }];
    }
    const [W, H] = PAGE[opts.page] || PAGE.a5;
    const M = W < 500 ? 46 : 64, BODY = W < 500 ? 10.5 : 11.5;
    let page = null, y = 0, pageNo = 0;
    const newPage = () => {
      page = doc.addPage([W, H]); y = H - M; pageNo++;
      const n = String(pageNo);
      page.drawText(n, { x: (W - F.r.widthOfTextAtSize(n, 8.5)) / 2, y: M / 2 - 3, size: 8.5, font: F.r, color: rgb(0.45, 0.45, 0.45) });
    };
    const fontFor = (r, kind) => kind.startsWith('h') ? F.h : r.m || kind === 'pre' ? F.m : r.b && r.i ? F.bi : r.b ? F.b : r.i || kind === 'quote' ? F.i : F.r;
    const SIZE = { h1: 20, h2: 16, h3: 13.5, h4: 12, h5: 11, h6: 10.5, pre: 8.5 };
    // title page
    newPage();
    const title = book.title || stem(file.name);
    const wrapSimple = (t, font, size, maxW) => { const out = []; let line = ''; for (const w of t.split(/\s+/)) { const n = line ? `${line} ${w}` : w; if (font.widthOfTextAtSize(n, size) > maxW && line) { out.push(line); line = w; } else line = n; } if (line) out.push(line); return out; };
    let ty = H * 0.62;
    for (const l of wrapSimple(clean(title).split('').filter(ok).join(''), F.h, 24, W - 2 * M)) { page.drawText(l, { x: (W - F.h.widthOfTextAtSize(l, 24)) / 2, y: ty, size: 24, font: F.h }); ty -= 30; }
    if (book.author) { const a = clean(book.author).split('').filter(ok).join(''); page.drawText(a, { x: (W - F.i.widthOfTextAtSize(a, 13)) / 2, y: ty - 14, size: 13, font: F.i, color: rgb(0.3, 0.3, 0.3) }); }
    let skippedImages = 0;
    for (let c = 0; c < all.length; c++) {
      newPage();
      for (const b of all[c]) {
        if (b.kind === 'hr') { y -= 10; if (y < M) newPage(); page.drawLine({ start: { x: W / 2 - 30, y }, end: { x: W / 2 + 30, y }, thickness: 0.6, color: rgb(0.6, 0.6, 0.6) }); y -= 14; continue; }
        if (b.kind === 'img') {
          const im = await imageBytes(book, b.src, b.base).catch(() => null);
          let emb = null;
          try {
            if (im && /jpe?g/.test(im.ext)) emb = await doc.embedJpg(im.bytes);
            else if (im && im.ext === 'png') emb = await doc.embedPng(im.bytes);
            else if (im) { // gif, webp, svg: draw through a canvas
              const url = URL.createObjectURL(new Blob([im.bytes], { type: im.ext === 'svg' ? 'image/svg+xml' : `image/${im.ext}` }));
              const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
              const cv = document.createElement('canvas'); cv.width = img.naturalWidth || 600; cv.height = img.naturalHeight || 800;
              const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(img, 0, 0, cv.width, cv.height);
              URL.revokeObjectURL(url);
              emb = await doc.embedJpg(await (await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.88))).arrayBuffer());
            }
          } catch { emb = null; }
          if (!emb) { skippedImages++; continue; }
          const maxW = W - 2 * M, maxH = H - 2 * M;
          const k = Math.min(1, maxW / emb.width, maxH / emb.height, 1.5 * 72 / 96);
          const iw = emb.width * k, ih = emb.height * k;
          if (y - ih < M) newPage();
          page.drawImage(emb, { x: (W - iw) / 2, y: y - ih, width: iw, height: ih });
          y -= ih + 10;
          continue;
        }
        const size = SIZE[b.kind] || BODY;
        const lead = size * (b.kind.startsWith('h') ? 1.25 : 1.42);
        const indent = b.kind === 'li' ? 16 : b.kind === 'quote' ? 22 : 0;
        const maxW = W - 2 * M - indent - (b.kind === 'quote' ? 22 : 0);
        const before = b.kind === 'h1' ? 18 : b.kind.startsWith('h') ? 12 : 0;
        // break runs into words that keep their font
        const words = [];
        for (const r of b.runs) {
          const font = fontFor(r, b.kind);
          const t = clean(r.t);
          const parts = b.kind === 'pre' ? t.split(/(\n)/) : t.split(/(\s+)/);
          for (const p of parts) {
            if (p === '') continue;
            if (p.includes('\n')) { words.push({ br: true }); continue; }
            if (/^\s+$/.test(p)) { words.push({ sp: true, font }); continue; }
            words.push({ t: [...p].filter(ok).join(''), font });
          }
        }
        const lines = [];
        let line = [], lw = 0;
        for (const w of words) {
          if (w.br) { lines.push(line); line = []; lw = 0; continue; }
          if (w.sp) { if (line.length) { line.push({ t: ' ', font: w.font }); lw += w.font.widthOfTextAtSize(' ', size); } continue; }
          let ww = w.font.widthOfTextAtSize(w.t, size);
          if (lw + ww > maxW && line.length) { while (line.length && line[line.length - 1].t === ' ') line.pop(); lines.push(line); line = []; lw = 0; }
          if (ww > maxW) { // a very long word: split it
            let rest = w.t;
            while (w.font.widthOfTextAtSize(rest, size) > maxW) { let k = rest.length; while (k > 1 && w.font.widthOfTextAtSize(rest.slice(0, k), size) > maxW) k--; lines.push([{ t: rest.slice(0, k), font: w.font }]); rest = rest.slice(k); }
            line.push({ t: rest, font: w.font }); lw = w.font.widthOfTextAtSize(rest, size); continue;
          }
          line.push(w); lw += ww;
        }
        if (line.length) lines.push(line);
        y -= before;
        if (b.kind.startsWith('h') && y - lead * (lines.length + 2) < M) newPage(); // keep headings with their text
        lines.forEach((ln, i) => {
          if (y - lead < M) newPage();
          y -= lead;
          let x = M + indent;
          if (b.kind === 'h1' || b.kind === 'h2') x = M + (maxW - ln.reduce((s2, w) => s2 + w.font.widthOfTextAtSize(w.t, size), 0)) / 2;
          if (b.kind === 'li' && i === 0) page.drawText('•', { x: M + 5, y, size, font: F.r });
          for (const w of ln) { if (w.t) page.drawText(w.t, { x, y, size, font: w.font, color: b.kind.startsWith('h') ? rgb(0.1, 0.1, 0.12) : rgb(0, 0, 0) }); x += w.font.widthOfTextAtSize(w.t, size); }
        });
        y -= b.kind.startsWith('h') ? size * 0.6 : b.kind === 'li' ? 2 : size * 0.55;
      }
    }
    const notes = [];
    if (bad.length) notes.push(`${bad.length} unusual ${bad.length === 1 ? 'character was' : 'characters were'} left out.`);
    if (skippedImages) notes.push(`${skippedImages} ${skippedImages === 1 ? 'picture' : 'pictures'} couldn't be read.`);
    return [{ name: `${stem(file.name)}.pdf`, blob: new Blob([await doc.save()], { type: 'application/pdf' }), note: notes.join(' ') }];
  }

  async function toTxt(file) {
    const book = await readEpub(file);
    const text = book.chapters.map(c => toBlocks(c.body, c.href).filter(b => b.runs).map(b =>
      (b.kind === 'li' ? '• ' : '') + b.runs.map(r => r.t).join('').replace(/[ \t]+\n/g, '\n').trim()).join('\n\n')).join('\n\n\n');
    const head = [book.title, book.author].filter(Boolean).join('\n');
    return [{ name: `${stem(file.name)}.txt`, blob: new Blob([(head ? head + '\n\n\n' : '') + text], { type: 'text/plain' }) }];
  }

  // ---------- making an EPUB ----------
  async function sourceHtml(file, opts, h) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'docx') return (await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value;
    if (ext === 'md' || ext === 'markdown') return h.markdownToHtml(await file.text());
    if (ext === 'txt') return (await file.text()).replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
      .map(p => `<p>${xmlEsc(p).replace(/\n/g, '<br>')}</p>`).join('\n');
    if (ext === 'html' || ext === 'htm') { const d = new DOMParser().parseFromString(await file.text(), 'text/html'); return d.body.innerHTML; }
    if (ext === 'pdf') { // rebuild the PDF as Word first (headings, lists, pictures), then read that
      const pdf = await h.loadPdfJs(file, opts);
      const { blob } = await PdfToWord.convert(pdf, {}, { renderPage: h.renderPage, canvasToBlob: h.canvasToBlob });
      return (await mammoth.convertToHtml({ arrayBuffer: await blob.arrayBuffer() })).value;
    }
    throw new Error('This file type can\'t be turned into an e-book.');
  }
  function uuid() { return crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16)); }

  async function makeEpub(file, opts, h) {
    const html = await sourceHtml(file, opts, h);
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
    doc.querySelectorAll('script, style, iframe, object, embed, form, link, meta').forEach(e => e.remove());
    // pictures: data: URLs become files in the book; other outside links are dropped
    const images = [];
    for (const img of doc.querySelectorAll('img')) {
      const src = img.getAttribute('src') || '';
      const m = src.match(/^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,(.*)$/i);
      if (!m) { img.remove(); continue; }
      const ext = m[1].toLowerCase().replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const name = `images/img${images.length + 1}.${ext}`;
      images.push({ name, data: m[2], type: { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' }[ext] });
      img.setAttribute('src', name);
      if (!img.hasAttribute('alt')) img.setAttribute('alt', '');
    }
    // chapters: split at the top heading level used
    const top = ['h1', 'h2'].find(t => doc.body.querySelector(`:scope > ${t}`)) || null;
    const chapters = [];
    let cur = null;
    for (const node of [...doc.body.childNodes]) {
      const isHead = top && node.nodeType === 1 && node.localName === top;
      const big = cur && cur.size > 120000;
      if (!cur || isHead || (big && node.nodeType === 1 && node.localName === 'p')) {
        cur = { title: isHead ? node.textContent.trim() : '', nodes: [], size: 0 };
        chapters.push(cur);
      }
      cur.nodes.push(node);
      cur.size += (node.outerHTML || node.textContent || '').length;
    }
    if (!chapters.length) throw new Error('This file has no text to put in an e-book.');
    const firstHeading = doc.body.querySelector('h1, h2');
    const title = (opts.title || '').trim() || (firstHeading && firstHeading.textContent.trim()) || stem(file.name);
    const author = (opts.author || '').trim();
    const lang = (opts.lang || document.documentElement.lang || 'en').trim() || 'en';
    chapters.forEach((c, i) => { if (!c.title) c.title = i === 0 ? title : `Part ${i + 1}`; });

    const ser = new XMLSerializer();
    const xhtml = (t, body) => `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${xmlEsc(lang)}" lang="${xmlEsc(lang)}">\n<head><meta charset="utf-8"/><title>${xmlEsc(t)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>\n<body>\n${body}\n</body>\n</html>\n`;
    const bodyOf = (nodes) => nodes.map(n => n.nodeType === 1 ? ser.serializeToString(n).replace(/ xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, '') : n.nodeType === 3 ? xmlEsc(n.nodeValue) : '').join('');
    const id = `urn:uuid:${uuid()}`;
    const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    zip.file('META-INF/container.xml', '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>\n');
    zip.file('OEBPS/style.css', 'body{font-family:serif;line-height:1.5;margin:0 5%}h1,h2,h3{font-family:sans-serif;line-height:1.25}h1{text-align:center;margin:2em 0 1em}img{max-width:100%;height:auto}table{border-collapse:collapse}td,th{border:1px solid #999;padding:.2em .4em}blockquote{margin:1em 2em;font-style:italic}pre{white-space:pre-wrap;font-size:.85em}\n');
    chapters.forEach((c, i) => zip.file(`OEBPS/chapter${i + 1}.xhtml`, xhtml(c.title, bodyOf(c.nodes))));
    images.forEach(im => zip.file(`OEBPS/${im.name}`, im.data, { base64: true }));
    zip.file('OEBPS/nav.xhtml', xhtml(title, `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${chapters.map((c, i) => `<li><a href="chapter${i + 1}.xhtml">${xmlEsc(c.title)}</a></li>`).join('')}</ol></nav>`));
    zip.file('OEBPS/toc.ncx', `<?xml version="1.0" encoding="UTF-8"?>\n<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="${id}"/></head><docTitle><text>${xmlEsc(title)}</text></docTitle><navMap>${chapters.map((c, i) => `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${xmlEsc(c.title)}</text></navLabel><content src="chapter${i + 1}.xhtml"/></navPoint>`).join('')}</navMap></ncx>\n`);
    const hasSvg = (c) => c.nodes.some(n => n.nodeType === 1 && (n.localName === 'svg' || (n.querySelector && n.querySelector('svg'))));
    zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${xmlEsc(lang)}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${id}</dc:identifier>
    <dc:title>${xmlEsc(title)}</dc:title>
    <dc:language>${xmlEsc(lang)}</dc:language>
    ${author ? `<dc:creator>${xmlEsc(author)}</dc:creator>` : ''}
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="style.css" media-type="text/css"/>
    ${chapters.map((c, i) => `<item id="c${i + 1}" href="chapter${i + 1}.xhtml" media-type="application/xhtml+xml"${hasSvg(c) ? ' properties="svg"' : ''}/>`).join('\n    ')}
    ${images.map((im, i) => `<item id="img${i + 1}" href="${im.name}" media-type="${im.type}"/>`).join('\n    ')}
  </manifest>
  <spine toc="ncx">
    ${chapters.map((c, i) => `<itemref idref="c${i + 1}"/>`).join('\n    ')}
  </spine>
</package>
`);
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip', compression: 'DEFLATE' });
    return [{ name: `${stem(file.name)}.epub`, blob, note: `${chapters.length} ${chapters.length === 1 ? 'chapter' : 'chapters'}${images.length ? `, ${images.length} ${images.length === 1 ? 'picture' : 'pictures'}` : ''}. Opens in Apple Books, Google Play Books, Kobo, and on Kindle through Send to Kindle.` }];
  }

  return { toPdf, toTxt, makeEpub, _readEpub: readEpub };
})();
