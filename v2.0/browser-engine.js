// In-browser converters. Everything here runs on the device itself (desktop
// browser, phone or tablet) using bundled JavaScript libraries - no network.
// Each converter: async (files: File[], opts) => [{ name, blob }]
/* global PDFLib, pdfjsLib, XLSX, mammoth, JSZip, html2pdf, PdfToWord, PdfCompare, Ocr, Ebook, Media, PdfA, Translate */

pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

const BrowserEngine = (() => {
  const HEIC_SRC = (typeof window !== 'undefined' && window.HEIC_SRC) || 'vendor/heic2any.min.js';
  const { PDFDocument, degrees, rgb, StandardFonts } = PDFLib;

  const stem = (name) => name.replace(/\.[^.]+$/, '');
  const extOf = (name) => (name.split('.').pop() || '').toLowerCase();
  const out = (name, blob) => ({ name, blob });
  const pdfBlob = (bytes) => new Blob([bytes], { type: 'application/pdf' });
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  async function loadPdfJs(file, opts) {
    const data = new Uint8Array(await file.arrayBuffer());
    try {
      // isEvalSupported:false blocks the font-code-injection flaw in older pdf.js (CVE-2024-4367)
      return await pdfjsLib.getDocument({ data, password: opts.password || undefined, isEvalSupported: false }).promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('This PDF is password-protected. Enter its password in Options.');
      throw e;
    }
  }
  async function loadPdfLib(file) {
    try {
      return await PDFDocument.load(await file.arrayBuffer());
    } catch (e) {
      if (/encrypt/i.test(String(e))) throw new Error('This PDF is locked (it has a password or editing restrictions), so it can\'t be changed here. The desktop app can remove the lock if you know the password.');
      throw e;
    }
  }

  // "1-3, 5" -> [[1,2,3],[5]] (1-based). Validates against pageCount.
  function parseRanges(text, pageCount) {
    const groups = [];
    for (const part of String(text || '').split(',').map(s => s.trim()).filter(Boolean)) {
      const m = part.match(/^(\d+)\s*(?:-\s*(\d+))?$/);
      if (!m) throw new Error(`"${part}" is not a valid page range.`);
      const a = +m[1], b = m[2] ? +m[2] : a;
      if (a < 1 || b > pageCount || a > b) throw new Error(`Range "${part}" is outside 1-${pageCount}.`);
      const g = [];
      for (let i = a; i <= b; i++) g.push(i);
      groups.push(g);
    }
    return groups;
  }

  async function zipIfMany(items, zipName) {
    if (items.length <= 1) return items;
    const zip = new JSZip();
    items.forEach(i => zip.file(i.name, i.blob));
    return [out(zipName, await zip.generateAsync({ type: 'blob' }))];
  }

  const canvasToBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q));

  async function renderPage(pdf, n, dpi) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: dpi / 72 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    return { canvas, width: page.view[2] - page.view[0], height: page.view[3] - page.view[1] };
  }

  // iPhone HEIC photos: decode with the bundled heic2any (loaded only when needed) where the browser can't
  let heicLib = null;
  function loadHeicLib() {
    if (window.heic2any) return Promise.resolve(window.heic2any);
    if (!heicLib) heicLib = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = HEIC_SRC;
      s.onload = () => res(window.heic2any);
      s.onerror = () => { heicLib = null; rej(new Error('The HEIC reader could not load. Open the app once with a connection, then it works offline.')); };
      document.head.appendChild(s);
    });
    return heicLib;
  }
  async function heicToPng(file) {
    const heic2any = await loadHeicLib();
    let res;
    try { res = await heic2any({ blob: file, toType: 'image/png' }); } catch { throw new Error(`${file.name} could not be read as a HEIC photo.`); }
    return Array.isArray(res) ? res[0] : res; // live photos / bursts: use the first frame
  }
  const isHeic = (f) => ['heic', 'heif'].includes(extOf(f.name));

  async function loadImage(file) {
    if (isHeic(file)) {
      try { return await loadImageRaw(file); } catch { return loadImageRaw(await heicToPng(file), file.name); } // Safari decodes HEIC itself
    }
    return loadImageRaw(file);
  }
  async function loadImageRaw(file, name = file.name) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('decode failed')); img.src = url; });
      return img;
    } catch {
      throw new Error(`This browser can't read ${name}. TIFF images need the desktop app.`);
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  // Text lines of a page, with x positions, from pdf.js
  async function pageLines(page) {
    const tc = await page.getTextContent();
    const items = tc.items.filter(i => i.str && i.str.trim());
    const lines = [];
    for (const it of items) {
      const y = it.transform[5], x = it.transform[4];
      let line = lines.find(l => Math.abs(l.y - y) < Math.max(2, (it.height || 10) * 0.4));
      if (!line) lines.push(line = { y, items: [] });
      line.items.push({ x, w: it.width, str: it.str });
    }
    lines.sort((a, b) => b.y - a.y);
    lines.forEach(l => l.items.sort((a, b) => a.x - b.x));
    return lines;
  }

  // ---------- minimal .docx writer (paragraphs only) ----------
  const xmlEsc = s => s.replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  async function makeDocx(paragraphs) {
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    const body = paragraphs.map(p => p === '\f'
      ? '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
      : `<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`).join('');
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`);
    return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  // ---------- HTML -> PDF via html2pdf (image-based pages) ----------
  async function htmlToPdfBlob(html) {
    // html2pdf clones the element it is given, so the element itself must not be
    // positioned off-screen (the clone would render blank). Hide a holder instead.
    const box = document.createElement('div');
    box.className = 'render-holder';
    const page = document.createElement('div');
    page.className = 'render-page';
    page.innerHTML = html;
    box.appendChild(page);
    document.body.appendChild(box);
    try {
      return await html2pdf().set({
        // scrollX/Y 0: without them html2canvas offsets by the page scroll and renders a blank page
        // whenever the user has scrolled (which is always the case when pressing Convert)
        margin: 12, image: { type: 'jpeg', quality: 0.95 }, html2canvas: { scale: 2, useCORS: true, scrollX: 0, scrollY: 0, backgroundColor: '#ffffff' },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css', 'legacy'] },
      }).from(page).outputPdf('blob');
    } finally {
      box.remove();
    }
  }

  // the 14 standard PDF fonts only cover Western European characters
  const canEncode = (font, text) => { try { font.widthOfTextAtSize(text, 10); return true; } catch { return false; } };
  const escHtml = (t) => t.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

  // text drawn as a picture, for watermarks in any language
  function textImage(text, px) {
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    const font = `bold ${px}px system-ui, -apple-system, "Segoe UI", "Noto Sans", "Noto Sans CJK SC", sans-serif`;
    g.font = font;
    c.width = Math.ceil(g.measureText(text).width) + 8; c.height = Math.ceil(px * 1.3);
    g.font = font; g.fillStyle = 'rgb(217, 26, 26)'; g.textBaseline = 'middle';
    g.fillText(text, 4, c.height / 2);
    return c;
  }

  // a tiny Markdown renderer: headings, lists, quotes, code, rules, bold/italic/code/links
  function markdownToHtml(md) {
    const inline = (t) => escHtml(t)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>').replace(/(^|\W)_([^_\s][^_]*)_(?=\W|$)/g, '$1<i>$2</i>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
    const lines = md.replace(/\r\n?/g, '\n').split('\n');
    const html = [];
    let para = [], list = null, code = null;
    const flushPara = () => { if (para.length) html.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
    const flushList = () => { if (list) html.push(`<${list.tag}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; };
    for (const line of lines) {
      if (code !== null) {
        if (/^\s*```/.test(line)) { html.push(`<pre><code>${escHtml(code.join('\n'))}</code></pre>`); code = null; } else code.push(line);
        continue;
      }
      let m;
      if (/^\s*```/.test(line)) { flushPara(); flushList(); code = []; }
      else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flushPara(); flushList(); html.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); }
      else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); flushList(); html.push('<hr>'); }
      else if ((m = line.match(/^\s*>\s?(.*)$/))) { flushPara(); flushList(); html.push(`<blockquote>${inline(m[1])}</blockquote>`); }
      else if ((m = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/))) {
        flushPara();
        const tag = /\d/.test(m[1]) ? 'ol' : 'ul';
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
        list.items.push(m[2]);
      } else if (!line.trim()) { flushPara(); flushList(); }
      else { flushList(); para.push(line.trim()); }
    }
    if (code !== null) html.push(`<pre><code>${escHtml(code.join('\n'))}</code></pre>`);
    flushPara(); flushList();
    return `<style>.md h1,.md h2,.md h3{font-family:Arial,sans-serif;margin:14px 0 6px}.md pre{background:#f3f3f3;padding:8px;white-space:pre-wrap;font:9pt/1.4 Consolas,monospace}.md code{font-family:Consolas,monospace;font-size:.92em}.md blockquote{border-left:3px solid #bbb;margin:8px 0;padding-left:10px;color:#444}.md a{color:#1a4fd6}</style><div class="md">${html.join('')}</div>`;
  }

  const each = (fn) => async (files, opts) => (await Promise.all(files.map(f => fn(f, opts)))).flat();

  const T = {};

  // ---- PDF organise
  T['merge-pdf'] = async (files) => {
    const merged = await PDFDocument.create();
    for (const f of files) {
      const src = await loadPdfLib(f);
      (await merged.copyPages(src, src.getPageIndices())).forEach(p => merged.addPage(p));
    }
    return [out('merged.pdf', pdfBlob(await merged.save()))];
  };

  T['split-pdf'] = each(async (f, opts) => {
    const src = await loadPdfLib(f);
    const n = src.getPageCount();
    const groups = opts.ranges && opts.ranges.trim()
      ? parseRanges(opts.ranges, n)
      : src.getPageIndices().map(i => [i + 1]);
    const parts = [];
    for (const g of groups) {
      const doc = await PDFDocument.create();
      (await doc.copyPages(src, g.map(i => i - 1))).forEach(p => doc.addPage(p));
      const label = g.length > 1 ? `${g[0]}-${g[g.length - 1]}` : `${g[0]}`;
      parts.push(out(`${stem(f.name)}-p${label}.pdf`, pdfBlob(await doc.save())));
    }
    return zipIfMany(parts, `${stem(f.name)}-split.zip`);
  });

  T['extract-pages'] = each(async (f, opts) => {
    const src = await loadPdfLib(f);
    if (!opts.pages || !opts.pages.trim()) throw new Error('Type the pages to keep in Options, e.g. 1-3, 5.');
    const order = parseRanges(opts.pages, src.getPageCount()).flat();
    const doc = await PDFDocument.create();
    (await doc.copyPages(src, order.map(i => i - 1))).forEach(p => doc.addPage(p));
    return [out(`${stem(f.name)}-pages.pdf`, pdfBlob(await doc.save()))];
  });

  T['rotate-pdf'] = each(async (f, opts) => {
    const doc = await loadPdfLib(f);
    const by = +(opts.angle || 90);
    doc.getPages().forEach(p => p.setRotation(degrees((p.getRotation().angle + by) % 360)));
    return [out(`${stem(f.name)}-rotated.pdf`, pdfBlob(await doc.save()))];
  });

  T['delete-pages'] = each(async (f, opts) => {
    const src = await loadPdfLib(f);
    const n = src.getPageCount();
    if (!opts.pages || !opts.pages.trim()) throw new Error('Type the pages to delete in Options, e.g. 2, 5-7.');
    const drop = new Set(parseRanges(opts.pages, n).flat());
    if (drop.size >= n) throw new Error('That would delete every page. Leave at least one.');
    const doc = await PDFDocument.create();
    const keep = src.getPageIndices().filter(i => !drop.has(i + 1));
    (await doc.copyPages(src, keep)).forEach(p => doc.addPage(p));
    return [out(`${stem(f.name)}-${keep.length}-pages.pdf`, pdfBlob(await doc.save()))];
  });

  T['remove-metadata'] = each(async (f) => {
    const doc = await loadPdfLib(f);
    // empty the Info dictionary and drop the XMP metadata stream
    const infoRef = doc.context.trailerInfo.Info;
    const info = infoRef && doc.context.lookup(infoRef);
    if (info && info.keys) info.keys().forEach(k => info.delete(k));
    doc.catalog.delete(PDFLib.PDFName.of('Metadata'));
    return [out(`${stem(f.name)}-clean.pdf`, pdfBlob(await doc.save({ updateFieldAppearances: false })))];
  });

  T['watermark-pdf'] = each(async (f, opts) => {
    const doc = await loadPdfLib(f);
    const text = String(opts.text || '').trim();
    if (!text) throw new Error('Type the watermark text in Options.');
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const vector = canEncode(font, text);
    const img = vector ? null : await doc.embedPng(await (await canvasToBlob(textImage(text, 160), 'image/png')).arrayBuffer());
    const a = Math.PI / 4;
    for (const p of doc.getPages()) {
      const { width, height } = p.getSize();
      if (vector) {
        const size = Math.min(width, height) / Math.max(6, text.length * 0.6);
        const tw = font.widthOfTextAtSize(text, size);
        p.drawText(text, {
          x: width / 2 - (tw / 2) * Math.cos(a), y: height / 2 - (tw / 2) * Math.sin(a), size, font,
          color: rgb(0.85, 0.1, 0.1), opacity: 0.25, rotate: degrees(45),
        });
      } else {
        // the text as a picture, centred and turned 45 degrees
        const tw = Math.min(width, height) * 1.1, th = tw * img.height / img.width;
        const cx = width / 2, cy = height / 2;
        p.drawImage(img, {
          x: cx - (tw / 2) * Math.cos(a) + (th / 2) * Math.sin(a), y: cy - (tw / 2) * Math.sin(a) - (th / 2) * Math.cos(a),
          width: tw, height: th, rotate: degrees(45), opacity: 0.25,
        });
      }
    }
    return [out(`${stem(f.name)}-watermarked.pdf`, pdfBlob(await doc.save()))];
  });

  T['page-numbers'] = each(async (f, opts) => {
    const doc = await loadPdfLib(f);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    const fmt = { n: (i) => `${i}`, 'page-n': (i, n) => `Page ${i} of ${n}` }[opts.style] || ((i, n) => `${i} / ${n}`);
    const pos = opts.position || 'bottom-center';
    pages.forEach((p, i) => {
      const { width, height } = p.getSize();
      const label = fmt(i + 1, pages.length), w = font.widthOfTextAtSize(label, 10);
      const x = pos === 'bottom-center' ? width / 2 - w / 2 : width - 36 - w;
      const y = pos === 'top-right' ? height - 30 : 20;
      p.drawText(label, { x, y, size: 10, font, color: rgb(0.3, 0.3, 0.3) });
    });
    return [out(`${stem(f.name)}-numbered.pdf`, pdfBlob(await doc.save()))];
  });

  T['compress-pdf'] = each(async (f, opts) => {
    const { dpi, q } = { low: { dpi: 150, q: 0.8 }, medium: { dpi: 110, q: 0.65 }, high: { dpi: 72, q: 0.45 } }[opts.level || 'medium'];
    const pdf = await loadPdfJs(f, opts);
    const doc = await PDFDocument.create();
    for (let n = 1; n <= pdf.numPages; n++) {
      const { canvas, width, height } = await renderPage(pdf, n, dpi);
      const jpg = await doc.embedJpg(await (await canvasToBlob(canvas, 'image/jpeg', q)).arrayBuffer());
      doc.addPage([width, height]).drawImage(jpg, { x: 0, y: 0, width, height });
    }
    const bytes = await doc.save();
    // never hand back something bigger than the original
    if (bytes.length >= f.size) {
      return [{ ...out(f.name, f), note: `${f.name} is already as small as this can make it, so it was kept as it is.` }];
    }
    return [out(`${stem(f.name)}-compressed.pdf`, pdfBlob(bytes))];
  });

  // ---- PDF -> other
  const pdfToImages = (mime, ext) => each(async (f, opts) => {
    const pdf = await loadPdfJs(f, opts);
    const dpi = +(opts.dpi || 150);
    const imgs = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const { canvas } = await renderPage(pdf, n, dpi);
      imgs.push(out(`${stem(f.name)}${pdf.numPages > 1 ? `-page${n}` : ''}.${ext}`, await canvasToBlob(canvas, mime, 0.92)));
    }
    return zipIfMany(imgs, `${stem(f.name)}-${ext}.zip`);
  });
  T['pdf-to-jpg'] = pdfToImages('image/jpeg', 'jpg');
  T['pdf-to-png'] = pdfToImages('image/png', 'png');
  T['pdf-to-webp'] = pdfToImages('image/webp', 'webp');

  T['pdf-to-text'] = each(async (f, opts) => {
    const pdf = await loadPdfJs(f, opts);
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const lines = await pageLines(await pdf.getPage(n));
      pages.push(lines.map(l => l.items.map(i => i.str).join(' ')).join('\n'));
    }
    return [out(`${stem(f.name)}.txt`, new Blob([pages.join('\n\n')], { type: 'text/plain' }))];
  });

  T['pdf-to-word'] = each(async (f, opts) => {
    const pdf = await loadPdfJs(f, opts);
    const { blob, scannedPages } = await PdfToWord.convert(pdf, opts, { renderPage, canvasToBlob });
    const res = out(`${stem(f.name)}.docx`, blob);
    if (scannedPages.length) res.note = `${scannedPages.length === pdf.numPages ? 'This PDF is a scan, so its pages came through as pictures' : `Page${scannedPages.length > 1 ? 's' : ''} ${scannedPages.join(', ')} ${scannedPages.length > 1 ? 'are scans' : 'is a scan'}, so ${scannedPages.length > 1 ? 'they' : 'it'} came through as a picture`}. Run OCR on the PDF first to get editable text from scans.`;
    return [res];
  });

  T['pdf-to-excel'] = each(async (f, opts) => {
    const pdf = await loadPdfJs(f, opts);
    const wb = XLSX.utils.book_new();
    for (let n = 1; n <= pdf.numPages; n++) {
      const lines = await pageLines(await pdf.getPage(n));
      // a new cell starts wherever there is a wide horizontal gap
      const rows = lines.map(l => {
        const cells = [];
        let prevEnd = null;
        for (const it of l.items) {
          if (prevEnd === null || it.x - prevEnd > 12) cells.push(it.str.trim());
          else cells[cells.length - 1] += (it.x - prevEnd > 1 ? ' ' : '') + it.str.trim();
          prevEnd = it.x + it.w;
        }
        return cells.map(c => (/^-?[\d,]+(\.\d+)?$/.test(c) ? +c.replace(/,/g, '') : c));
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), `Page ${n}`);
    }
    return [out(`${stem(f.name)}.xlsx`, new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: XLSX_MIME }))];
  });

  // ---- To PDF
  const PAGE = { a4: [595.28, 841.89], letter: [612, 792] };
  T['images-to-pdf'] = async (files, opts) => {
    const doc = await PDFDocument.create();
    const margin = +(opts.margin || 0);
    for (const f of files) {
      const e = extOf(f.name);
      const buf = await f.arrayBuffer();
      let img = null;
      // a renamed or unusual file falls back to the browser's decoder
      if (e === 'jpg' || e === 'jpeg') img = await doc.embedJpg(buf).catch(() => null);
      else if (e === 'png') img = await doc.embedPng(buf).catch(() => null);
      if (!img) {
        const el = await loadImage(f);
        const c = document.createElement('canvas');
        c.width = el.naturalWidth; c.height = el.naturalHeight;
        c.getContext('2d').drawImage(el, 0, 0);
        img = await doc.embedPng(await (await canvasToBlob(c, 'image/png')).arrayBuffer());
      }
      const w = img.width * 0.75, h = img.height * 0.75; // 96 dpi -> points
      const size = PAGE[opts.page];
      if (!size) { doc.addPage([w + 2 * margin, h + 2 * margin]).drawImage(img, { x: margin, y: margin, width: w, height: h }); continue; }
      // fixed paper: turn the page to match the photo, fit inside the margins, centre
      const [pw, ph] = w > h ? [size[1], size[0]] : size;
      const k = Math.min((pw - 2 * margin) / w, (ph - 2 * margin) / h, 1);
      const dw = w * k, dh = h * k;
      doc.addPage([pw, ph]).drawImage(img, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
    }
    const name = files.length > 1 ? 'images.pdf' : `${stem(files[0].name)}.pdf`;
    return [out(name, pdfBlob(await doc.save()))];
  };

  T['txt-to-pdf'] = each(async (f) => {
    const text = (await f.text()).replace(/^\uFEFF/, '').replace(/\t/g, '    ');
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    if (!canEncode(font, text.replace(/[\r\n]/g, ''))) {
      // characters outside Western European: render with the browser's own fonts instead of showing "?"
      const html = `<pre style="white-space:pre-wrap;overflow-wrap:anywhere;font:10.5pt/1.45 system-ui,'Segoe UI','Noto Sans','Noto Sans CJK SC',sans-serif;margin:0">${escHtml(text)}</pre>`;
      return [{ ...out(`${stem(f.name)}.pdf`, await htmlToPdfBlob(html)), note: 'This text uses characters the standard PDF fonts can\'t show, so the pages are pictures of the text.' }];
    }
    const size = 11, lh = 15, margin = 56, W = 595, H = 842, maxW = W - margin * 2;
    let page = doc.addPage([W, H]), y = H - margin;
    const newLine = () => { y -= lh; if (y < margin) { page = doc.addPage([W, H]); y = H - margin; } };
    for (const raw of text.split(/\r?\n/)) {
      let line = '';
      for (let word of raw.split(' ')) {
        // a word wider than the page (a long link): break it across lines
        while (font.widthOfTextAtSize(word, size) > maxW) {
          let cut = word.length - 1;
          while (cut > 1 && font.widthOfTextAtSize(word.slice(0, cut), size) > maxW) cut--;
          if (line) { page.drawText(line, { x: margin, y, size, font }); newLine(); line = ''; }
          page.drawText(word.slice(0, cut), { x: margin, y, size, font }); newLine();
          word = word.slice(cut);
        }
        const tryLine = line ? line + ' ' + word : word;
        if (font.widthOfTextAtSize(tryLine, size) > maxW && line) {
          page.drawText(line, { x: margin, y, size, font }); newLine(); line = word;
        } else line = tryLine;
      }
      page.drawText(line, { x: margin, y, size, font }); newLine();
    }
    return [out(`${stem(f.name)}.pdf`, pdfBlob(await doc.save()))];
  });

  T['md-to-pdf'] = each(async (f) => [out(`${stem(f.name)}.pdf`, await htmlToPdfBlob(markdownToHtml((await f.text()).replace(/^\uFEFF/, ''))))]);

  T['word-to-pdf'] = each(async (f) => {
    if (extOf(f.name) === 'txt') return T['txt-to-pdf']([f]);
    const { value } = await mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() });
    return [out(`${stem(f.name)}.pdf`, await htmlToPdfBlob(value))];
  });

  T['html-to-pdf'] = each(async (f) => {
    const doc = new DOMParser().parseFromString(await f.text(), 'text/html');
    doc.querySelectorAll('script').forEach(s => s.remove());
    const styles = [...doc.querySelectorAll('style')].map(s => s.outerHTML).join('');
    return [out(`${stem(f.name)}.pdf`, await htmlToPdfBlob(styles + doc.body.innerHTML))];
  });

  async function readWorkbook(f) {
    const e = extOf(f.name);
    return e === 'csv' ? XLSX.read(await f.text(), { type: 'string' }) : XLSX.read(await f.arrayBuffer(), { type: 'array' });
  }

  T['excel-to-pdf'] = each(async (f) => {
    const wb = await readWorkbook(f);
    const html = wb.SheetNames.map((n, i) =>
      `<h3 ${i ? 'style="page-break-before:always"' : ''}>${xmlEsc(n)}</h3>` +
      XLSX.utils.sheet_to_html(wb.Sheets[n], { header: '', footer: '' })).join('');
    return [out(`${stem(f.name)}.pdf`, await htmlToPdfBlob(html))];
  });

  // ---- Office formats
  T['to-xlsx'] = each(async (f) => {
    const wb = await readWorkbook(f);
    return [out(`${stem(f.name)}.xlsx`, new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: XLSX_MIME }))];
  });

  T['excel-to-csv'] = each(async (f) => {
    const wb = await readWorkbook(f);
    const items = wb.SheetNames.map(n => out(
      wb.SheetNames.length > 1 ? `${stem(f.name)}-${n}.csv` : `${stem(f.name)}.csv`,
      new Blob(['﻿' + XLSX.utils.sheet_to_csv(wb.Sheets[n])], { type: 'text/csv' })));
    return zipIfMany(items, `${stem(f.name)}-csv.zip`);
  });

  T['word-to-html'] = each(async (f) => {
    const { value } = await mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() });
    const html = `<!doctype html><meta charset="utf-8"><title>${xmlEsc(stem(f.name))}</title><body style="font-family:sans-serif;max-width:800px;margin:auto">${value}</body>`;
    return [out(`${stem(f.name)}.html`, new Blob([html], { type: 'text/html' }))];
  });

  T['word-to-txt'] = each(async (f) => {
    const { value } = await mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() });
    return [out(`${stem(f.name)}.txt`, new Blob([value], { type: 'text/plain' }))];
  });

  T['word-to-excel'] = each(async (f) => {
    const { value } = await mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() });
    const dom = new DOMParser().parseFromString(value, 'text/html');
    const wb = XLSX.utils.book_new();
    const tables = [...dom.querySelectorAll('table')];
    tables.forEach((t, i) => XLSX.utils.book_append_sheet(wb, XLSX.utils.table_to_sheet(t), `Table ${i + 1}`));
    if (!tables.length) {
      const rows = [...dom.body.children].map(e => [e.textContent.trim()]).filter(r => r[0]);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Text');
    }
    return [out(`${stem(f.name)}.xlsx`, new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })], { type: XLSX_MIME }))];
  });

  // ---- Images
  const imageTo = (mime, ext) => each(async (f) => {
    const img = await loadImage(f);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    if (ext === 'jpg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.drawImage(img, 0, 0);
    const blob = await canvasToBlob(c, mime, 0.92);
    if (!blob || blob.type !== mime) throw new Error(`This browser can't create ${ext.toUpperCase()} images.`);
    return [out(`${stem(f.name)}.${ext}`, blob)];
  });
  T['compress-images'] = async (files, opts) => {
    const q = +(opts.quality || 0.8), maxSide = +(opts.maxside || 0);
    const items = [];
    let kept = 0;
    for (const f of files) {
      const img = await loadImage(f);
      const k = maxSide ? Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight)) : 1;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = c.getContext('2d');
      const e = extOf(f.name);
      const fmt = opts.format === 'webp' ? 'webp' : opts.format === 'jpg' ? 'jpg' : e === 'webp' ? 'webp' : 'jpg';
      if (fmt === 'jpg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, c.width, c.height);
      const blob = await canvasToBlob(c, fmt === 'webp' ? 'image/webp' : 'image/jpeg', q);
      const sameType = fmt === e || (fmt === 'jpg' && e === 'jpeg');
      if (blob && blob.size < f.size) items.push(out(`${stem(f.name)}-compressed.${fmt}`, blob));
      else if (sameType || !blob) { items.push(out(f.name, f)); kept++; }
      else items.push(out(`${stem(f.name)}.${fmt}`, blob)); // a format change the person asked for
    }
    const result = await zipIfMany(items, 'compressed-images.zip');
    if (kept) result[0] = { ...result[0], note: files.length === 1
      ? `${files[0].name} is already as small as these settings allow, so it was kept as it is.`
      : `${kept} of the ${files.length} images are already as small as these settings allow, so they were kept as they are.` };
    return result;
  };

  T['to-jpg'] = imageTo('image/jpeg', 'jpg');
  T['to-png'] = imageTo('image/png', 'png');
  T['to-webp'] = imageTo('image/webp', 'webp');

  // ---- audio and video (media.js, ffmpeg.wasm loaded on first use)
  for (const id of ['video-to-mp4', 'compress-video', 'video-to-gif', 'extract-audio', 'convert-audio'])
    T[id] = (files, opts) => Media.run(id, files, opts, opts.onStatus);

  // ---- e-books (ebook.js)
  const bookHelpers = { loadPdfJs, renderPage, canvasToBlob, htmlToPdfBlob, markdownToHtml };
  T['epub-to-pdf'] = each((f, opts) => Ebook.toPdf(f, opts, bookHelpers));
  T['epub-to-txt'] = each((f) => Ebook.toTxt(f));
  T['to-epub'] = each((f, opts) => Ebook.makeEpub(f, opts, bookHelpers));

  // ---- translation (translate.js, Chrome's on-device translator)
  T['translate'] = (files, opts) => Translate.run(files, opts, { loadPdfJs, renderPage, canvasToBlob, status: opts.onStatus });

  // ---- PDF/A archive (pdfa.js)
  T['pdf-to-pdfa'] = (files, opts) => PdfA.run(files, opts, { loadPdfJs, canvasToBlob, status: opts.onStatus });

  // ---- OCR (ocr.js, Tesseract loaded on first use)
  T['ocr-pdf'] = (files, opts) => Ocr.run(files, opts, { loadPdfJs, loadImage, canvasToBlob, status: opts.onStatus });

  // ---- compare two PDFs (pdf-compare.js)
  T['compare-pdf'] = (files, opts) => PdfCompare.run(files, opts, { loadPdfJs });

  return { run: (id, files, opts) => T[id](files, opts || {}), has: (id) => id in T, parseRanges, heicToPng };
})();
