// Compare two PDFs on the device. Words are matched line by line, then word by word inside
// the lines that changed, and the result is a report PDF: a summary page, then each pair of pages
// side by side with removed words marked red on the left and added words green on the right.
// Pages without text (scans) are compared by how they look instead.
/* exported PdfCompare */
/* global pdfjsLib, PDFLib */
const PdfCompare = (() => {
  const { PDFDocument, rgb, StandardFonts, BlendMode } = PDFLib;
  let ctx = null;
  const measure = (t, font) => { ctx = ctx || document.createElement('canvas').getContext('2d'); ctx.font = font; return ctx.measureText(t).width; };

  // ---- words with positions (view points: scale 1, top-left origin)
  async function readWords(pdf) {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const t = pdfjsLib.Util.transform(vp.transform, it.transform);
        const h = Math.hypot(t[2], t[3]);
        const sx = Math.hypot(t[0], t[1]) / (Math.hypot(it.transform[0], it.transform[1]) || 1);
        items.push({ str: it.str, x: t[4], base: t[5], h, w: it.width * sx, level: Math.abs(t[1]) < 0.01 * Math.abs(t[0]) });
      }
      // lines: items sharing a baseline, left to right
      items.sort((a, b) => Math.abs(a.base - b.base) < 0.35 * Math.min(a.h, b.h) ? a.x - b.x : a.base - b.base);
      const lines = [];
      for (const it of items) {
        const l = lines[lines.length - 1];
        if (l && Math.abs(l.base - it.base) < 0.35 * Math.min(l.h, it.h)) l.items.push(it);
        else lines.push({ base: it.base, h: it.h, items: [it] });
      }
      const words = [];
      lines.forEach((l, li) => {
        for (const it of l.items) {
          const font = `${Math.max(1, it.h)}px Helvetica, Arial, sans-serif`;
          const full = measure(it.str, font) || 1;
          const re = /\S+/g;
          let m;
          while ((m = re.exec(it.str))) {
            const a = it.level ? it.x + it.w * measure(it.str.slice(0, m.index), font) / full : it.x;
            const b = it.level ? it.x + it.w * measure(it.str.slice(0, m.index + m[0].length), font) / full : it.x + it.w;
            words.push({ t: m[0], page: n - 1, line: li, x: a, y: it.base - it.h * 0.9, w: Math.max(1, b - a), h: it.h * 1.15 });
          }
        }
      });
      pages.push({ w: vp.width, h: vp.height, rotate: page.rotate || 0, words, lineCount: lines.length });
    }
    return pages;
  }

  // ---- longest common subsequence on token arrays -> list of [op, aIndex, bIndex]
  function lcsOps(a, b, eq) {
    const n = a.length, m = b.length;
    let pre = 0;
    while (pre < n && pre < m && eq(a[pre], b[pre])) pre++;
    let suf = 0;
    while (suf < n - pre && suf < m - pre && eq(a[n - 1 - suf], b[m - 1 - suf])) suf++;
    const A = a.slice(pre, n - suf), B = b.slice(pre, m - suf);
    const ops = [];
    for (let i = 0; i < pre; i++) ops.push(['=', i, i]);
    const N = A.length, M = B.length;
    if (N * M > 2.5e7) { // too big to match exactly: everything in the middle counts as changed
      for (let i = 0; i < N; i++) ops.push(['-', pre + i, -1]);
      for (let j = 0; j < M; j++) ops.push(['+', -1, pre + j]);
    } else {
      const W = M + 1;
      const L = new Uint16Array((N + 1) * W);
      for (let i = N - 1; i >= 0; i--) for (let j = M - 1; j >= 0; j--)
        L[i * W + j] = eq(A[i], B[j]) ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
      let i = 0, j = 0;
      while (i < N || j < M) {
        if (i < N && j < M && eq(A[i], B[j])) { ops.push(['=', pre + i, pre + j]); i++; j++; }
        else if (j < M && (i >= N || L[i * W + j + 1] >= L[(i + 1) * W + j])) { ops.push(['+', -1, pre + j]); j++; }
        else { ops.push(['-', pre + i, -1]); i++; }
      }
    }
    for (let k = 0; k < suf; k++) ops.push(['=', n - suf + k, m - suf + k]);
    return ops;
  }

  function diffWords(pa, pb) {
    const linesOf = (pages) => {
      const out = [];
      pages.forEach((p) => {
        let cur = null;
        for (const w of p.words) {
          if (!cur || cur.page !== w.page || cur.line !== w.line) { cur = { page: w.page, line: w.line, words: [], key: '' }; out.push(cur); }
          cur.words.push(w);
        }
      });
      out.forEach(l => { l.key = l.words.map(w => w.t).join(' '); });
      return out;
    };
    const LA = linesOf(pa), LB = linesOf(pb);
    const ops = lcsOps(LA, LB, (x, y) => x.key === y.key);
    const removed = [], added = [], changes = [];
    // group runs of non-equal lines into hunks, then diff their words
    let k = 0;
    while (k < ops.length) {
      if (ops[k][0] === '=') { k++; continue; }
      const da = [], db = [];
      while (k < ops.length && ops[k][0] !== '=') { if (ops[k][0] === '-') da.push(LA[ops[k][1]]); else db.push(LB[ops[k][2]]); k++; }
      const wa = da.flatMap(l => l.words), wb = db.flatMap(l => l.words);
      const wops = lcsOps(wa, wb, (x, y) => x.t === y.t);
      let ra = [], rb = [];
      const flush = () => {
        if (ra.length || rb.length) changes.push({ pageA: ra[0] ? ra[0].page : null, pageB: rb[0] ? rb[0].page : null,
          before: ra.map(w => w.t).join(' '), after: rb.map(w => w.t).join(' ') });
        ra = []; rb = [];
      };
      for (const [op, i, j] of wops) {
        if (op === '=') { flush(); continue; }
        if (op === '-') { removed.push(wa[i]); ra.push(wa[i]); } else { added.push(wb[j]); rb.push(wb[j]); }
      }
      flush();
    }
    return { removed, added, changes };
  }

  // ---- scans: compare how two pages look; returns boxes (view points) where they differ
  async function pixelDiff(pdfA, pdfB, n, pa, pb) {
    const scale = 100 / 72;
    const draw = async (pdf, i) => {
      const page = await pdf.getPage(i + 1);
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      return c;
    };
    const ca = await draw(pdfA, n), cb = await draw(pdfB, n);
    const W = Math.min(ca.width, cb.width), H = Math.min(ca.height, cb.height);
    const da = ca.getContext('2d').getImageData(0, 0, W, H).data, db = cb.getContext('2d').getImageData(0, 0, W, H).data;
    const cell = 10, cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
    const hot = new Uint8Array(cols * rows);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const la = da[o] * 0.3 + da[o + 1] * 0.59 + da[o + 2] * 0.11, lb = db[o] * 0.3 + db[o + 1] * 0.59 + db[o + 2] * 0.11;
      if (Math.abs(la - lb) > 60) hot[((y / cell) | 0) * cols + ((x / cell) | 0)]++;
    }
    const boxes = [];
    for (let r = 0; r < rows; r++) {
      let start = -1;
      for (let c = 0; c <= cols; c++) {
        const on = c < cols && hot[r * cols + c] > 3;
        if (on && start < 0) start = c;
        if (!on && start >= 0) { boxes.push({ x: start * cell / scale, y: r * cell / scale, w: (c - start) * cell / scale, h: cell / scale }); start = -1; }
      }
    }
    // join boxes that touch vertically into blocks
    boxes.sort((a, b) => a.x - b.x || a.y - b.y);
    const merged = [];
    for (const b of boxes) {
      const m = merged.find(o => Math.abs(o.x - b.x) < 1 && Math.abs(o.w - b.w) < 1 && Math.abs(o.y + o.h - b.y) < 1);
      if (m) m.h += b.h; else merged.push({ ...b });
    }
    return merged;
  }

  // ---- report
  async function report(files, pdfA, pdfB, pa, pb, diff, opts, scans) {
    const out = await PDFDocument.create();
    out.setTitle(`Comparison of ${files[0].name} and ${files[1].name}`);
    const helv = await out.embedFont(StandardFonts.Helvetica), bold = await out.embedFont(StandardFonts.HelveticaBold);
    const safe = (f, t) => [...String(t)].map(ch => { try { f.encodeText(ch); return ch; } catch { return '?'; } }).join('');
    const RED = rgb(1, 0.23, 0.19), GREEN = rgb(0.2, 0.78, 0.35), GREY = rgb(0.43, 0.43, 0.45), INK = rgb(0.11, 0.11, 0.12);
    const pages = Math.max(pa.length, pb.length);
    const changedA = new Set(diff.removed.map(w => w.page)), changedB = new Set(diff.added.map(w => w.page));
    scans.forEach((boxes, i) => { if (boxes && boxes.length) { changedA.add(i); changedB.add(i); } });
    const changedPairs = [...Array(pages).keys()].filter(i => changedA.has(i) || changedB.has(i) || !pa[i] || !pb[i]);

    // summary page (A4)
    const W = 595.28, H = 841.89, M = 56;
    let sp = out.addPage([W, H]);
    let y = H - M;
    const text = (t, x, size, font = helv, color = INK) => { sp.drawText(safe(font, t), { x, y, size, font, color }); };
    const wrap = (t, size, font, maxW) => {
      const words = safe(font, t).split(/\s+/); const lines = []; let cur = '';
      for (const w of words) { const n = cur ? `${cur} ${w}` : w; if (font.widthOfTextAtSize(n, size) > maxW && cur) { lines.push(cur); cur = w; } else cur = n; }
      if (cur) lines.push(cur);
      return lines;
    };
    text('Comparison', M, 26, bold); y -= 30;
    text(`${files[0].name}  ->  ${files[1].name}`.slice(0, 110), M, 11, helv, GREY); y -= 34;
    const identical = !diff.removed.length && !diff.added.length && !changedPairs.length;
    const stats = identical ? ['No differences found. The text of both files is the same.']
      : [`${diff.removed.length} ${diff.removed.length === 1 ? 'word' : 'words'} removed, ${diff.added.length} added`,
        `${changedPairs.length} of ${pages} ${pages === 1 ? 'page' : 'pages'} changed${pa.length !== pb.length ? ` (the files have ${pa.length} and ${pb.length} pages)` : ''}`];
    if (scans.some(Boolean)) stats.push('Pages without text were compared by how they look, so moved or re-scanned content also shows as changed.');
    for (const st of stats) for (const l of wrap(st, 13, helv, W - 2 * M)) { text(l, M, 13); y -= 19; }
    y -= 10;
    sp.drawRectangle({ x: M, y: y - 2, width: 10, height: 10, color: RED, opacity: 0.45 }); text('Removed (left, original)', M + 16, 10, helv, GREY);
    sp.drawRectangle({ x: M + 170, y: y - 2, width: 10, height: 10, color: GREEN, opacity: 0.45 }); sp.drawText('Added (right, changed)', { x: M + 186, y, size: 10, font: helv, color: GREY });
    y -= 34;
    if (diff.changes.length) {
      text('Changes', M, 15, bold); y -= 22;
      const shown = diff.changes.slice(0, 150);
      if (diff.changes.length > shown.length) shown.push({ pageA: null, pageB: null, more: diff.changes.length - shown.length });
      for (const c of shown) {
        if (c.more) { text(`...and ${c.more} more changes, marked on the pages that follow.`, M, 10.5, helv, GREY); y -= 14; break; }
        const where = `Page ${(c.pageB ?? c.pageA) + 1}`;
        const desc = c.before && c.after ? `"${c.before}" became "${c.after}"` : c.before ? `Removed "${c.before}"` : `Added "${c.after}"`;
        const lines = wrap(desc.length > 400 ? desc.slice(0, 400) + '...' : desc, 10.5, helv, W - 2 * M - 60);
        if (y - lines.length * 14 < M) { sp = out.addPage([W, H]); y = H - M; }
        text(where, M, 10.5, bold, GREY);
        for (const l of lines) { text(l, M + 60, 10.5); y -= 14; }
        y -= 6;
      }
    }

    // side-by-side pages
    const srcA = await PDFDocument.load(await files[0].arrayBuffer(), { ignoreEncryption: true });
    const srcB = await PDFDocument.load(await files[1].arrayBuffer(), { ignoreEncryption: true });
    const list = opts.pages === 'changed' ? changedPairs : [...Array(pages).keys()];
    const GAP = 28, TOP = 34;
    const placePage = async (src, pdf, i, info) => {
      if (!info) return null;
      const p = src.getPage(i);
      if (info.rotate % 360 === 0) {
        const cb = p.getCropBox();
        const e = await out.embedPage(p, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height });
        return { draw: (page, x, y0) => page.drawPage(e, { x, y: y0, width: info.w, height: info.h }) };
      }
      const page = await pdf.getPage(i + 1); // rotated page: use a picture of it
      const vp = page.getViewport({ scale: 150 / 72 });
      const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      const img = await out.embedJpg(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85))).arrayBuffer());
      return { draw: (pg, x, y0) => pg.drawImage(img, { x, y: y0, width: info.w, height: info.h }) };
    };
    for (const i of list) {
      const A = pa[i], B = pb[i];
      const wA = A ? A.w : B.w, wB = B ? B.w : A.w, hh = Math.max(A ? A.h : 0, B ? B.h : 0);
      const pw = wA + wB + GAP * 3, ph = hh + TOP + GAP;
      const page = out.addPage([pw, ph]);
      page.drawRectangle({ x: 0, y: 0, width: pw, height: ph, color: rgb(0.95, 0.95, 0.97) });
      const ax = GAP, bx = GAP * 2 + wA;
      const label = (t, x, w, col) => page.drawText(safe(helv, t), { x: x + (w - helv.widthOfTextAtSize(safe(helv, t), 10)) / 2, y: ph - 22, size: 10, font: helv, color: col });
      label(A ? `Original, page ${i + 1}` : 'No page here in the original', ax, wA, GREY);
      label(B ? `Changed, page ${i + 1}` : 'No page here in the changed file', bx, wB, GREY);
      const yA = GAP + (hh - (A ? A.h : hh)), yB = GAP + (hh - (B ? B.h : hh));
      for (const [src, pdf, info, x, y0] of [[srcA, pdfA, A, ax, yA], [srcB, pdfB, B, bx, yB]]) {
        if (!info) { page.drawRectangle({ x, y: GAP, width: x === ax ? wA : wB, height: hh, borderColor: rgb(0.8, 0.8, 0.82), borderWidth: 1, borderDashArray: [4, 4] }); continue; }
        page.drawRectangle({ x, y: y0, width: info.w, height: info.h, color: rgb(1, 1, 1) });
        const placed = await placePage(src, pdf, i, info);
        placed.draw(page, x, y0);
      }
      const mark = (words, info, x, y0, color) => {
        const runs = [];
        for (const w of words) { // join neighbouring changed words on a line into one mark
          const r = runs[runs.length - 1];
          if (r && r.line !== undefined && r.line === w.line && w.x - (r.x + r.w) < w.h * 0.8 && w.x >= r.x) { r.w = w.x + w.w - r.x; r.h = Math.max(r.h, w.h); }
          else runs.push({ ...w });
        }
        for (const w of runs) page.drawRectangle({ x: x + w.x - 0.5, y: y0 + info.h - (w.y + w.h), width: w.w + 1, height: w.h, color, opacity: 0.38, blendMode: BlendMode.Multiply });
      };
      if (A) mark(diff.removed.filter(w => w.page === i), A, ax, yA, RED);
      if (B) mark(diff.added.filter(w => w.page === i), B, bx, yB, GREEN);
      if (scans[i] && A && B) { mark(scans[i], A, ax, yA, RED); mark(scans[i], B, bx, yB, GREEN); }
    }
    return out.save();
  }

  async function run(files, opts, helpers) {
    if (files.length !== 2) throw new Error('Add exactly 2 PDFs: the original first, then the changed one.');
    const pdfA = await helpers.loadPdfJs(files[0], opts), pdfB = await helpers.loadPdfJs(files[1], opts);
    const pa = await readWords(pdfA), pb = await readWords(pdfB);
    const diff = diffWords(pa, pb);
    // pages with no text on either side: compare the pictures
    const scans = [];
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      if (!pa[i].words.length || !pb[i].words.length) scans[i] = await pixelDiff(pdfA, pdfB, i, pa[i], pb[i]);
    }
    const bytes = await report(files, pdfA, pdfB, pa, pb, diff, opts, scans);
    const stemA = files[0].name.replace(/\.[^.]+$/, ''), stemB = files[1].name.replace(/\.[^.]+$/, '');
    const nChanges = diff.removed.length + diff.added.length;
    const anyScan = scans.some(b => b && b.length);
    return [{ name: `${stemA} vs ${stemB}.pdf`.replace(/[^\p{L}\p{N} ._-]/gu, '-'), blob: new Blob([bytes], { type: 'application/pdf' }),
      note: [nChanges ? `${diff.removed.length} ${diff.removed.length === 1 ? 'word' : 'words'} removed and ${diff.added.length} added.` : anyScan ? '' : 'No differences in the text.',
        anyScan ? `${scans.filter(b => b && b.length).length} scanned ${scans.filter(b => b && b.length).length === 1 ? 'page looks' : 'pages look'} different.` : ''].filter(Boolean).join(' ') }];
  }
  return { run, _diffWords: diffWords, _lcsOps: lcsOps };
})();
