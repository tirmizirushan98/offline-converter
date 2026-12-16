// PDF -> Word (.docx), entirely in the browser.
// Rebuilds the document's structure from what pdf.js can see on each page:
//   text runs with their font, size, bold and italic; lines -> paragraphs (alignment, indents, spacing);
//   headings (Word heading styles), bullet and numbered lists (real Word lists), tables (from aligned
//   columns, with borders when the PDF draws them), images (cropped from the rendered page, in place),
//   links, page size, margins and page breaks. Repeated headers / footers are dropped (page numbers
//   become a real page-number field). Scanned pages become a full-page picture.
// "Exact look" mode instead places each page as one picture.
/* global pdfjsLib, JSZip */
/* exported PdfToWord */
const PdfToWord = (() => {
  const { OPS, Util } = pdfjsLib;
  const TW = 20;      // twips per point
  const EMU = 12700;  // EMU per point

  const xml = (s) => String(s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]))
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
  const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const round = (v, step = 0.5) => Math.round(v / step) * step;

  // ---------- fonts ----------
  // metric-compatible stand-ins (LibreOffice, Linux) go back to the Office fonts they replace
  const FAMILY_MAP = { Helvetica: 'Arial', Arial: 'Arial', Times: 'Times New Roman', 'Times Roman': 'Times New Roman',
    Courier: 'Courier New', 'Segoe UI': 'Segoe UI', Symbol: 'Symbol', 'Zapf Dingbats': 'Wingdings',
    Carlito: 'Calibri', Caladea: 'Cambria', 'Liberation Sans': 'Arial', 'Liberation Serif': 'Times New Roman',
    'Liberation Mono': 'Courier New', Arimo: 'Arial', Tinos: 'Times New Roman', Cousine: 'Courier New' };
  function fontInfo(page, id, styles) {
    let f = null;
    try { if (page.commonObjs.has(id)) f = page.commonObjs.get(id); } catch { /* not loaded */ }
    const raw = (f && f.name) || '';
    const name = raw.replace(/^[A-Z]{6}\+/, '');
    const bold = !!(f && (f.bold || f.black)) || /bold|black|heavy|semibold|demi/i.test(name);
    const italic = !!(f && f.italic) || /italic|oblique/i.test(name);
    let fam = name.split(/[-,]/)[0].replace(/(PSMT|MT|PS|Std|LT|Pro)$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
    fam = FAMILY_MAP[fam] || fam;
    if (!fam || /^g_d\d|^f\d/i.test(fam)) {
      const generic = (styles[id] && styles[id].fontFamily) || '';
      fam = (f && f.isMonospace) || /mono/i.test(generic) ? 'Courier New' : (f && f.isSerifFont) || /^serif/i.test(generic) ? 'Times New Roman' : 'Arial';
    }
    return { family: fam, bold, italic };
  }

  // ---------- walk the drawing operators: text pieces, image boxes, drawn shapes ----------
  // Text positions are worked out here rather than taken from getTextContent, which joins whole
  // table rows (and sometimes several lines) into one item and so loses the column gaps.
  function scanOperators(page, opList, vt, styles) {
    const images = [], shapes = [], pieces = [];
    const I = [1, 0, 0, 1, 0, 0];
    let ctm = I, fill = '000000';
    const stack = [];
    const hex = (r, g, b) => [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
    const toBox = (m, pts) => {
      const full = Util.transform(vt, m);
      const p = pts.map(q => Util.applyTransform(q, full));
      const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
      return { x0: Math.min(...xs), x1: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    };
    // text state
    let tm = I, tlm = I, font = null, fontId = null, size = 0, charSp = 0, wordSp = 0, hScale = 1, leading = 0, rise = 0;
    const fonts = {};
    const fontOf = (id) => {
      if (!fonts[id]) {
        let f = null;
        try { if (page.commonObjs.has(id)) f = page.commonObjs.get(id); } catch { /* not loaded */ }
        fonts[id] = { obj: f, info: fontInfo(page, id, styles), fm: (f && f.fontMatrix && f.fontMatrix[0]) || 0.001, vertical: !!(f && f.vertical) };
      }
      return fonts[id];
    };
    const moveText = (tx, ty) => { tlm = Util.transform(tlm, [1, 0, 0, 1, tx, ty]); tm = tlm; };
    let piece = null;
    const flush = () => { if (piece && piece.str) pieces.push(piece); piece = null; };
    const glyphPos = () => {
      const m = Util.transform(vt, Util.transform(Util.transform(ctm, tm), [size * hScale, 0, 0, size, 0, rise]));
      return { x: m[4], y: m[5], h: Math.hypot(m[2], m[3]), sx: Math.hypot(m[0], m[1]) / (size * hScale || 1), flat: Math.abs(m[1]) <= Math.abs(m[0]) * 0.05 + 0.01 };
    };
    const showText = (glyphs) => {
      if (!font || font.vertical || !size) return;
      flush();
      for (const g of glyphs) {
        if (typeof g === 'number') {
          const adv = -g * size / 1000 * hScale;
          tm = Util.transform(tm, [1, 0, 0, 1, adv, 0]);
          if (Math.abs(adv) > size * 0.18) flush(); // a wide gap: let the line builder decide space or column
          continue;
        }
        if (!g) continue;
        const w = (g.width || 0) * font.fm * size;
        const adv = (w + charSp + (g.isSpace ? wordSp : 0)) * hScale;
        const pos = glyphPos();
        tm = Util.transform(tm, [1, 0, 0, 1, adv, 0]);
        if (pos.flat && pos.h > 0.5) {
          if (!piece) piece = { str: '', x: pos.x, y: pos.y, w: 0, size: round(pos.h), fontId, color: fill };
          piece.str += g.unicode || '';
          piece.w = glyphPos().x - piece.x;
        }
      }
      flush();
    };
    const { fnArray: fn, argsArray: args } = opList;
    for (let i = 0; i < fn.length; i++) {
      const op = fn[i], a = args[i];
      switch (op) {
        case OPS.save: stack.push([ctm, fill]); break;
        case OPS.restore: { const st = stack.pop(); if (st) { [ctm, fill] = st; } else ctm = I; break; }
        case OPS.setFillRGBColor: fill = typeof a[0] === 'string' ? a[0].replace('#', '').toUpperCase() : hex(a[0], a[1], a[2]); break;
        case OPS.setFillGray: fill = hex(a[0] * 255, a[0] * 255, a[0] * 255); break;
        case OPS.transform: ctm = Util.transform(ctm, a); break;
        case OPS.paintFormXObjectBegin: stack.push([ctm, fill]); if (a && a[0]) ctm = Util.transform(ctm, a[0]); break;
        case OPS.paintFormXObjectEnd: { const st = stack.pop(); if (st) { [ctm, fill] = st; } else ctm = I; break; }
        case OPS.paintImageXObject: case OPS.paintInlineImageXObject: case OPS.paintJpegXObject: case OPS.paintImageXObjectRepeat:
          images.push(toBox(ctm, [[0, 0], [1, 0], [0, 1], [1, 1]])); break;
        case OPS.constructPath: {
          // split into sub-paths so that, say, three bullet dots drawn as one path are three shapes
          const [ops, c] = a; let j = 0, cur = null;
          const start = () => { if (cur && cur.length) shapes.push(toBox(ctm, cur)); cur = []; };
          for (const o of ops) {
            if (o === OPS.moveTo) { start(); cur.push([c[j], c[j + 1]]); j += 2; }
            else if (o === OPS.lineTo) { (cur || (cur = [])).push([c[j], c[j + 1]]); j += 2; }
            else if (o === OPS.curveTo) { (cur || (cur = [])).push([c[j], c[j + 1]], [c[j + 2], c[j + 3]], [c[j + 4], c[j + 5]]); j += 6; }
            else if (o === OPS.curveTo2 || o === OPS.curveTo3) { (cur || (cur = [])).push([c[j], c[j + 1]], [c[j + 2], c[j + 3]]); j += 4; }
            else if (o === OPS.rectangle) { start(); const [x, y, w, h] = c.slice(j, j + 4); cur.push([x, y], [x + w, y + h]); start(); j += 4; }
          }
          start();
          break;
        }
        case OPS.beginText: tm = tlm = I; break;
        case OPS.setFont: fontId = a[0]; font = fontOf(a[0]); size = a[1]; if (size < 0) size = -size; break;
        case OPS.setTextMatrix: tm = tlm = a.slice(0, 6); break;
        case OPS.moveText: moveText(a[0], a[1]); break;
        case OPS.setLeadingMoveText: leading = -a[1]; moveText(a[0], a[1]); break;
        case OPS.nextLine: moveText(0, -leading); break;
        case OPS.setLeading: leading = a[0]; break;
        case OPS.setCharSpacing: charSp = a[0]; break;
        case OPS.setWordSpacing: wordSp = a[0]; break;
        case OPS.setHScale: hScale = a[0] / 100; break;
        case OPS.setTextRise: rise = a[0]; break;
        case OPS.showText: case OPS.showSpacedText: showText(a[0]); break;
        case OPS.nextLineShowText: moveText(0, -leading); showText(a[0]); break;
        case OPS.nextLineSetSpacingShowText: wordSp = a[0]; charSp = a[1]; moveText(0, -leading); showText(a[2]); break;
        default: break;
      }
    }
    return { images, shapes, pieces, fonts };
  }

  // ---------- one page -> positioned text lines ----------
  async function readPage(page) {
    const vp = page.getViewport({ scale: 1 });
    const opList = await page.getOperatorList(); // also loads the fonts into commonObjs
    const tc = await page.getTextContent();
    const { images, shapes, pieces, fonts } = scanOperators(page, opList, vp.transform, tc.styles);
    let links = [];
    try {
      links = (await page.getAnnotations()).filter(an => an.subtype === 'Link' && an.url).map(an => {
        const [x0, y0, x1, y1] = vp.convertToViewportRectangle(an.rect);
        return { url: an.url, x0: Math.min(x0, x1), x1: Math.max(x0, x1), top: Math.min(y0, y1), bottom: Math.max(y0, y1) };
      });
    } catch { /* no annotations */ }
    const linkAt = (x, y, w, size) => { const l = links.find(k => x + w / 2 >= k.x0 && x + w / 2 <= k.x1 && y - size / 3 >= k.top - 2 && y - size / 3 <= k.bottom + 2); return l ? l.url : null; };

    let items = pieces.map(pc => {
      const f = fonts[pc.fontId].info;
      return { str: pc.str, x: pc.x, y: pc.y, w: Math.max(0, pc.w), size: pc.size, font: f.family, bold: f.bold, italic: f.italic, color: pc.color, link: linkAt(pc.x, pc.y, pc.w, pc.size) };
    });
    // fall back to pdf.js's own text when the operator walk found none (unusual fonts)
    if (!items.some(it => it.str.trim()) && tc.items.some(it => it.str && it.str.trim())) {
      items = [];
      for (const it of tc.items) {
        if (!it.str) continue;
        const t = Util.transform(vp.transform, it.transform);
        const sz = Math.hypot(t[2], t[3]);
        if (!sz || Math.abs(t[1]) > Math.abs(t[0]) * 0.05 + 0.01) continue;
        const f = fontInfo(page, it.fontName, tc.styles);
        items.push({ str: it.str, x: t[4], y: t[5], w: it.width, size: round(sz), font: f.family, bold: f.bold, italic: f.italic, link: linkAt(t[4], t[5], it.width, sz) });
      }
    }

    // group into lines by baseline
    items.sort((a, b) => a.y - b.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      let line = null;
      for (let k = lines.length - 1; k >= 0 && k >= lines.length - 3; k--) {
        const l = lines[k];
        if (Math.abs(l.y - it.y) < Math.max(l.size, it.size) * 0.4) { line = l; break; }
      }
      if (!line) { line = { y: it.y, size: 0, items: [] }; lines.push(line); }
      line.items.push(it);
      if (it.str.trim()) line.size = Math.max(line.size, it.size);
    }
    for (const l of lines) buildCells(l);
    const textLines = lines.filter(l => l.cells && l.cells.length);
    // bullets drawn as small dots or squares just left of a line
    for (const l of textLines) {
      const dot = shapes.find(sh => {
        const w = sh.x1 - sh.x0, h = sh.bottom - sh.top, cy = (sh.top + sh.bottom) / 2;
        return w >= 1.2 && w <= 9 && h >= 1.2 && h <= 9 && Math.abs(w - h) < 2.5 && sh.x1 <= l.x0 - 1.5 && l.x0 - sh.x1 < 26 && cy > l.top && cy < l.bottom + 1;
      });
      if (dot) { l.dotBullet = true; l.markerX = dot.x0; }
    }
    return { width: vp.width, height: vp.height, lines: textLines, images, paths: shapes };
  }

  // split a line into cells at wide gaps; merge items into styled runs
  function buildCells(line) {
    line.items.sort((a, b) => a.x - b.x);
    const cells = [];
    let cell = null, prevEnd = -Infinity, prev = null;
    for (const it of line.items) {
      if (prev && it.str === prev.str && Math.abs(it.x - prev.x) < 1) continue; // faux-bold double printing
      const gap = it.x - prevEnd;
      const size = it.size || line.size;
      if (!it.str.trim()) { if (cell) cell.pendingSpace = true; prevEnd = Math.max(prevEnd, it.x + it.w); continue; }
      if (!cell || gap > Math.max(size * 1.6, 14)) {
        cell = { x0: it.x, x1: it.x + it.w, y: it.y, runs: [] }; cells.push(cell);
      } else if ((gap > size * 0.15 || cell.pendingSpace) && cell.runs.length) {
        const last = cell.runs[cell.runs.length - 1];
        if (!/\s$/.test(last.text) && !/^\s/.test(it.str)) last.text += ' ';
      }
      cell.pendingSpace = false;
      const last = cell.runs[cell.runs.length - 1];
      if (last && last.font === it.font && last.bold === it.bold && last.italic === it.italic && last.size === it.size && last.link === it.link && last.color === it.color) last.text += it.str;
      else cell.runs.push({ text: it.str, font: it.font, bold: it.bold, italic: it.italic, size: it.size, link: it.link, color: it.color });
      cell.x1 = Math.max(cell.x1, it.x + it.w);
      prevEnd = Math.max(prevEnd, it.x + it.w);
      prev = it;
    }
    for (const c of cells) {
      if (c.runs.length) { c.runs[0].text = c.runs[0].text.replace(/^\s+/, ''); const l = c.runs[c.runs.length - 1]; l.text = l.text.replace(/\s+$/, ''); }
      c.runs = c.runs.filter(r => r.text);
      c.text = c.runs.map(r => r.text).join('');
    }
    line.cells = cells.filter(c => c.text);
    if (!line.cells.length) return;
    line.x0 = line.cells[0].x0; line.x1 = line.cells[line.cells.length - 1].x1;
    line.top = line.y - line.size * 0.85; line.bottom = line.y + line.size * 0.25;
    line.text = line.cells.map(c => c.text).join(' ');
    line.allBold = line.cells.every(c => c.runs.every(r => r.bold));
  }

  // ---------- repeated headers / footers ----------
  function stripRepeats(pages) {
    let pageNumbers = false;
    if (pages.length < 2) {
      // single page: a lone page number at the very bottom
      for (const p of pages) p.lines = p.lines.filter(l => !(l.top > p.height * 0.92 && /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i.test(l.text.trim())));
      return pageNumbers;
    }
    const key = (l) => l.text.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
    const zone = (p, l) => l.bottom < p.height * 0.09 || l.top > p.height * 0.9;
    const counts = new Map();
    for (const p of pages) new Set(p.lines.filter(l => zone(p, l)).map(key)).forEach(k => counts.set(k, (counts.get(k) || 0) + 1));
    const need = Math.max(2, Math.ceil(pages.length * 0.5));
    for (const p of pages) {
      let numbersHere = false;
      const kept = p.lines.filter(l => {
        if (!zone(p, l)) return true;
        const k = key(l);
        const isNumber = /^(page\s*)?#(\s*(of|\/)\s*#)?$/.test(k) || /^[-–]\s*#\s*[-–]$/.test(k);
        if ((counts.get(k) || 0) >= need || isNumber) { if (isNumber && l.top > p.height * 0.9) numbersHere = true; return false; }
        return true;
      });
      // never empty a page this way: then those lines are its content, not a header
      if (kept.length || !p.lines.length) { p.lines = kept; pageNumbers = pageNumbers || numbersHere; }
    }
    return pageNumbers;
  }

  // ---------- newspaper-style columns ----------
  // Finds one vertical gutter that body text never crosses and splits the page into bands:
  // full-width lines, and runs of lines that sit in a left and a right column.
  function findColumns(page, col) {
    const L = page.lines;
    if (L.length < 8) return null;
    const w = col.right - col.left;
    const crosses = (l, gx) => l.cells.some(c => c.x0 < gx - 1 && c.x1 > gx + 1);
    let best = null;
    for (let gx = col.left + w * 0.3; gx <= col.left + w * 0.7; gx += 1) {
      const n = L.filter(l => crosses(l, gx)).length;
      if (!best || n < best.n) best = { gx, n };
    }
    if (!best || best.n > L.length * 0.5) return null;
    // centre the gutter in the empty strip
    const inCols = L.filter(l => !crosses(l, best.gx));
    let a = best.gx, b = best.gx;
    while (a > col.left + w * 0.2 && inCols.every(l => !crosses(l, a - 1))) a--;
    while (b < col.left + w * 0.8 && inCols.every(l => !crosses(l, b + 1))) b++;
    const gx = (a + b) / 2;
    const bands = [];
    let band = null;
    for (const l of L) {
      if (crosses(l, gx)) { band = null; bands.push({ type: 'single', lines: [l] }); continue; }
      if (!band) { band = { type: 'cols', left: [], right: [] }; bands.push(band); }
      // every piece of text goes to one side, by its centre, so nothing can fall between the columns
      const left = l.cells.filter(c => (c.x0 + c.x1) / 2 < gx), right = l.cells.filter(c => (c.x0 + c.x1) / 2 >= gx);
      // each side keeps its own baseline (the other column's text can sit a few points higher or lower)
      const part = (cells) => {
        const y = cells[0].y ?? l.y;
        return { ...l, cells, y, top: y - l.size * 0.85, bottom: y + l.size * 0.25, x0: cells[0].x0, x1: cells[cells.length - 1].x1, text: cells.map(c => c.text).join(' '), allBold: cells.every(c => c.runs.every(r => r.bold)) };
      };
      if (left.length) band.left.push(part(left));
      if (right.length) band.right.push(part(right));
    }
    // real columns hold running text: wide lines, one stretch of text each (table rows have several cells)
    const wide = (ls) => median(ls.map(l => l.x1 - l.x0)) > w * 0.28 && median(ls.map(l => l.text.length)) >= 25 && median(ls.map(l => l.cells.length)) <= 1;
    let found = false;
    for (const bd of bands) {
      if (bd.type !== 'cols') continue;
      if (bd.left.length >= 3 && bd.right.length >= 3 && wide(bd.left) && wide(bd.right)) {
        found = true;
        bd.leftCol = { left: col.left, right: median(bd.left.map(l => l.x1)) };
        bd.rightCol = { left: median(bd.right.map(l => l.x0)), right: col.right };
        bd.gutter = Math.max(6, bd.rightCol.left - bd.leftCol.right);
      } else { bd.type = 'single'; bd.lines = [...bd.left, ...bd.right].sort((x, y) => x.y - y.y || x.x0 - y.x0); }
    }
    if (!found) return null;
    // merge neighbouring single bands
    const out = [];
    for (const bd of bands) {
      const last = out[out.length - 1];
      if (bd.type === 'single' && last && last.type === 'single') last.lines.push(...bd.lines); else out.push(bd);
    }
    return out;
  }

  // ---------- tables ----------
  function findTables(page, col) {
    const L = page.lines;
    const used = new Set();
    const tables = [];
    const vRules = page.paths.filter(p => p.x1 - p.x0 < 2.5 && p.bottom - p.top > 4);
    const hRules = page.paths.filter(p => p.bottom - p.top < 2.5 && p.x1 - p.x0 > 10 && p.x1 - p.x0 < page.width * 0.98);
    const cluster = (xs, tol) => { const out = []; xs.sort((a, b) => a - b).forEach(x => { if (!out.length || x - out[out.length - 1].x > tol) out.push({ x, n: 1 }); else out[out.length - 1].n++; }); return out; };
    for (let i = 0; i < L.length; i++) {
      if (used.has(i) || L[i].cells.length < 2) continue;
      // the group: lines with several cells, plus wrapped lines in between
      let j = i + 1, last = L[i];
      const ruled = (l) => vRules.some(r => r.top <= l.bottom + 2 && r.bottom >= l.top - 2 && r.x0 > L[i].x0 - 20 && r.x0 < L[i].x1 + 20);
      while (j < L.length) {
        const l = L[j];
        if (l.y - last.y > Math.max(l.size, last.size) * 3.2) break;
        const cont = l.cells.length === 1 && l.y - last.y < Math.max(l.size, last.size) * 1.7 && l.cells[0].x0 > L[i].cells[0].x1;
        if (l.cells.length < 2 && !cont && !(ruled(l) && ruled(last))) break;
        last = l; j++;
      }
      const group = L.slice(i, j);
      const top = Math.min(...group.map(l => l.top)), bottom = Math.max(...group.map(l => l.bottom));
      const gx0 = Math.min(...group.map(l => l.x0));
      // the table's right edge: its text, or the horizontal rules drawn across it
      const gx1 = Math.max(...group.map(l => l.x1), ...hRules.filter(r => r.bottom > top - 8 && r.top < bottom + 8 && r.x0 < Math.max(...group.map(l => l.x1)) && r.x1 > gx0 - 12).map(r => r.x1));
      const near = (p) => p.x0 < gx1 + 12 && p.x1 > gx0 - 12 && p.bottom > top - 8 && p.top < bottom + 8;
      // column boundaries: drawn vertical rules if there are enough, else where cells start
      const vx = cluster(vRules.filter(near).map(p => (p.x0 + p.x1) / 2), 2).map(c => c.x);
      const multi = group.filter(l => l.cells.length >= 2);
      let bounds, edges = null;
      if (vx.length >= 3) { bounds = vx.slice(0, -1); edges = vx; }
      else bounds = cluster(multi.flatMap(l => l.cells.map(c => c.x0)), 6).filter(c => c.n >= Math.max(2, multi.length * 0.4)).map(c => c.x - 2);
      if (bounds.length < 2) continue;
      const colOf = (c) => { const x = edges ? (c.x0 + c.x1) / 2 : c.x0 + 1; let k = 0; while (k < bounds.length - 1 && x >= bounds[k + 1]) k++; return k; };
      const rows = [];
      let prevY = null, prevSize = 0;
      for (const l of group) {
        const cells = bounds.map(() => []);
        l.cells.forEach(c => cells[colOf(c)].push(c));
        const wraps = rows.length && cells[0].length === 0 && l.y - prevY < Math.max(l.size, prevSize) * 1.7;
        const ruledWrap = rows.length && edges && !hRules.some(r => r.top > prevY && r.bottom < l.top + 1 && r.x0 < bounds[1] && r.x1 > bounds[0]);
        if (wraps || ruledWrap) cells.forEach((cs, k) => rows[rows.length - 1].cells[k].push(...cs));
        else rows.push({ y: l.y, cells });
        prevY = l.y; prevSize = l.size;
      }
      const real = rows.filter(r => r.cells.filter(cs => cs.length).length >= 2).length;
      if (rows.length < 2 || real < 2) continue;
      const tx1 = Math.max(gx1, ...hRules.filter(near).map(p => p.x1));
      tables.push({ idx: group.map((_, k) => i + k), colX: edges ? edges.slice(0, -1).map((x, k) => Math.min(x + 6, ...rows.flatMap(r => r.cells[k].map(c => c.x0)))) : bounds.map(b => b + 2),
        x1: tx1, grid: rows.map(r => r.cells), rowY: rows.map(r => r.y), top, bottom: Math.max(bottom, ...hRules.filter(near).map(p => p.bottom)),
        bordered: page.paths.filter(near).length >= 2, edges });
      for (let k = i; k < j; k++) used.add(k);
      i = j - 1;
    }
    return tables;
  }

  // ---------- lines -> paragraphs ----------
  const BULLET = /^([•●▪■□◦○‣∙·➢►▶✓✔–—\-*])\s*/;
  const NUMBERED = /^((\d{1,3})|([a-z])|([ivxlc]{1,5}))[.)]\s+/i;

  function toParagraphs(lines, col, bodySize) {
    const paras = [];
    let cur = null;
    const startsList = (l) => {
      if (l.size >= bodySize * 1.18) return null; // "1. Summary" in a big size is a heading, not a list
      if (l.dotBullet) return { kind: 'bullet', marker: '', dot: true };
      const first = l.cells[0];
      const t = first.text;
      let m = t.match(BULLET);
      if (m && (t.length > m[0].length || l.cells.length > 1)) return { kind: 'bullet', marker: m[0] };
      m = t.match(NUMBERED);
      if (m) return { kind: 'number', marker: m[0], start: m[2] ? +m[2] : 1 };
      if (l.cells.length > 1 && BULLET.test(first.text + ' ') && first.text.length <= 2) return { kind: 'bullet', marker: first.text };
      if (l.cells.length > 1 && /^(\d{1,3})[.)]$/.test(first.text)) return { kind: 'number', marker: first.text, start: +first.text.replace(/\D/g, '') };
      return null;
    };
    for (const l of lines) {
      const list = startsList(l);
      let brk = !cur;
      if (cur) {
        const p = cur.lines[cur.lines.length - 1];
        const vgap = l.y - p.y;
        const size = Math.max(l.size, p.size);
        if (vgap > size * 1.75 || vgap < 0) brk = true;
        else if (Math.abs(l.size - p.size) > 0.75) brk = true;
        else if (list) brk = true;
        else if (p.allBold !== l.allBold && (p.allBold && p.text.length < 80)) brk = true;
        else if (cur.align === 'center' || isCentered(p, col)) brk = !isCentered(l, col);
        else if (p.x1 < col.right - Math.max(36, (col.right - col.left) * 0.15) && /[.!?:;]["')\]]?$/.test(p.text)) brk = true;
        else {
          const left = cur.list ? cur.textX : (cur.lines.length > 1 ? cur.lines[1].x0 : null);
          if (left !== null && Math.abs(l.x0 - left) > 4) brk = true;
          if (left === null && l.x0 > p.x0 + 4) brk = true; // second line further right than the first: a new block
        }
      }
      if (brk) {
        cur = { lines: [l], list };
        if (list && list.dot) { cur.markerX = l.markerX; cur.textX = l.x0; }
        else if (list) {
          const first = l.cells[0];
          cur.markerX = first.x0;
          cur.textX = l.cells.length > 1 && first.text.length <= 4 ? l.cells[1].x0 : first.x0 + (first.x1 - first.x0) * (list.marker.length / Math.max(1, first.text.length));
        }
        paras.push(cur);
      } else cur.lines.push(l);
    }
    for (const p of paras) finishParagraph(p, col, bodySize);
    return paras;
  }

  function isCentered(l, col) {
    const mid = (col.left + col.right) / 2;
    return Math.abs((l.x0 + l.x1) / 2 - mid) < 6 && (l.x1 - l.x0) < (col.right - col.left) * 0.88 && l.x0 > col.left + 12;
  }

  function finishParagraph(p, col, bodySize) {
    const L = p.lines;
    // runs, joining lines (and undoing end-of-line hyphenation)
    const runs = [];
    L.forEach((l, i) => {
      l.cells.forEach((c, ci) => {
        const rs = c.runs.map(r => ({ ...r }));
        if (ci > 0) { if (p.list && ci === 1 && i === 0) { /* marker cell */ } else runs.push({ ...rs[0], text: '', tab: true }); }
        rs.forEach(r => runs.push(r));
      });
      if (i < L.length - 1) {
        const last = runs[runs.length - 1];
        const next = L[i + 1].cells[0].text;
        if (last && /[A-Za-zÀ-ɏ]-$/.test(last.text) && /^[a-zß-ÿ]/.test(next)) last.text = last.text.slice(0, -1);
        else if (last && !/\s$/.test(last.text)) last.text += ' ';
      }
    });
    if (p.list) {
      // drop the marker
      let toDrop = p.list.marker.length;
      while (toDrop > 0 && runs.length) {
        const r = runs[0];
        if (r.tab) { runs.shift(); continue; }
        if (r.text.length <= toDrop) { toDrop -= r.text.length; runs.shift(); } else { r.text = r.text.slice(toDrop); toDrop = 0; }
      }
      while (runs.length && (runs[0].tab || !runs[0].text.trim())) runs.shift();
      if (runs.length) runs[0].text = runs[0].text.replace(/^\s+/, '');
    }
    // merge neighbouring runs with the same style
    p.runs = [];
    for (const r of runs) {
      const last = p.runs[p.runs.length - 1];
      if (last && !r.tab && !last.tab && last.font === r.font && last.bold === r.bold && last.italic === r.italic && last.size === r.size && last.link === r.link && last.color === r.color) last.text += r.text;
      else p.runs.push(r);
    }
    p.size = median(L.map(l => l.size));
    p.top = L[0].top; p.bottom = L[L.length - 1].bottom; p.y = L[0].y;
    p.text = L.map(l => l.text).join(' ');
    const x0 = Math.min(...L.map(l => l.x0)), x1 = Math.max(...L.map(l => l.x1));
    if (L.every(l => isCentered(l, col))) p.align = 'center';
    else if (Math.abs(x1 - col.right) < 5 && x0 > col.left + (col.right - col.left) * 0.4) p.align = 'right';
    else if (L.length > 2 && L.slice(0, -1).every(l => Math.abs(l.x1 - x1) < 3)) p.align = 'both';
    else p.align = 'left';
    if (p.align !== 'center' && p.align !== 'right') {
      if (p.list) { p.indLeft = Math.max(0, p.textX - col.left); p.hanging = Math.max(12, p.textX - p.markerX); }
      else {
        const rest = L.length > 1 ? Math.min(...L.slice(1).map(l => l.x0)) : L[0].x0;
        p.indLeft = Math.max(0, rest - col.left);
        p.firstLine = L.length > 1 ? L[0].x0 - rest : 0;
      }
    }
    if (L.length > 1) {
      const spacing = median(L.slice(1).map((l, i) => l.y - L[i].y));
      p.lineRatio = spacing / p.size;
    }
    p.isHeading = p.size >= bodySize * 1.18 && p.text.length < 200;
  }

  // ---------- docx writing ----------
  function runXml(r, ctx) {
    if (r.tab) return '<w:r><w:tab/></w:r>';
    const pr = [`<w:rFonts w:ascii="${xml(r.font)}" w:hAnsi="${xml(r.font)}" w:cs="${xml(r.font)}" w:eastAsia="${xml(r.font)}"/>`,
      r.bold ? '<w:b/><w:bCs/>' : '', r.italic ? '<w:i/><w:iCs/>' : '',
      r.link ? `<w:color w:val="${r.color && r.color !== '000000' ? r.color : '1155CC'}"/><w:u w:val="single"/>` : (r.color && !/^(0[0-9A-F]){3}$|^000000$/.test(r.color) ? `<w:color w:val="${r.color}"/>` : ''),
      `<w:sz w:val="${Math.round(r.size * 2)}"/><w:szCs w:val="${Math.round(r.size * 2)}"/>`].join('');
    const run = `<w:r><w:rPr>${pr}</w:rPr><w:t xml:space="preserve">${xml(r.text)}</w:t></w:r>`;
    if (!r.link) return run;
    return `<w:hyperlink r:id="${ctx.link(r.link)}">${run}</w:hyperlink>`;
  }

  function paragraphXml(p, ctx, opts = {}) {
    const pPr = [];
    if (p.isHeading && p.level) pPr.push(`<w:pStyle w:val="Heading${p.level}"/>`);
    if (opts.pageBreak) pPr.push('<w:pageBreakBefore/>');
    if (p.list) pPr.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${p.numId}"/></w:numPr>`);
    const before = Math.round(Math.max(0, Math.min(48, p.spaceBefore || 0)) * TW);
    const line = p.lineRatio ? Math.round(Math.max(240, Math.min(480, 240 * p.lineRatio / 1.15))) : ctx.bodyLine;
    pPr.push(`<w:spacing w:before="${before}" w:after="0" w:line="${line}" w:lineRule="auto"/>`);
    if (p.indLeft > 3 || p.firstLine || p.hanging) {
      const parts = [`w:left="${Math.round((p.indLeft || 0) * TW)}"`];
      if (p.hanging) parts.push(`w:hanging="${Math.round(p.hanging * TW)}"`);
      else if (p.firstLine > 3) parts.push(`w:firstLine="${Math.round(p.firstLine * TW)}"`);
      else if (p.firstLine < -3) parts.push(`w:hanging="${Math.round(-p.firstLine * TW)}"`);
      pPr.push(`<w:ind ${parts.join(' ')}/>`);
    }
    if (p.align && p.align !== 'left') pPr.push(`<w:jc w:val="${p.align}"/>`);
    return `<w:p><w:pPr>${pPr.join('')}</w:pPr>${(p.runs || []).map(r => runXml(r, ctx)).join('')}</w:p>`;
  }

  function tableXml(t, ctx, col, opts = {}) {
    // cell padding: from the gap between a drawn edge and the text, else Word's usual
    const pad = t.edges ? Math.max(2, Math.min(12, t.colX[0] - t.edges[0])) : 5.4;
    const xs = t.edges ? t.edges : [...t.colX.map(x => x - pad), t.x1 + pad];
    const widths = xs.slice(0, -1).map((x, i) => Math.max(24, xs[i + 1] - x)).slice(0, t.colX.length);
    const total = widths.reduce((a, b) => a + b, 0);
    const border = t.bordered ? 'single' : 'nil';
    const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(s => `<w:${s} w:val="${border}" w:sz="4" w:space="0" w:color="808080"/>`).join('');
    const indent = Math.max(0, xs[0] - col.left);
    let out = opts.pageBreak ? '<w:p><w:pPr><w:pageBreakBefore/><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>' : '';
    out += `<w:tbl><w:tblPr><w:tblW w:w="${Math.round(total * TW)}" w:type="dxa"/><w:tblInd w:w="${Math.round(indent * TW)}" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="${Math.round(pad * TW)}" w:type="dxa"/><w:right w:w="${Math.round(pad * TW)}" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
    out += `<w:tblGrid>${widths.map(w => `<w:gridCol w:w="${Math.round(w * TW)}"/>`).join('')}</w:tblGrid>`;
    t.grid.forEach((row, ri) => {
      const header = ri === 0 && row.flat().length && row.flat().every(c => c.runs.every(r => r.bold));
      // keep the original row height (as a minimum, so wrapped text still fits)
      const ys = t.rowY || [];
      const rh = ys.length > 1 ? (ri < ys.length - 1 ? ys[ri + 1] - ys[ri] : ys[ri] - ys[ri - 1]) : 0;
      const trPr = `${rh > 0 ? `<w:trHeight w:val="${Math.round(rh * TW)}" w:hRule="atLeast"/>` : ''}${header ? '<w:tblHeader/>' : ''}`;
      out += `<w:tr>${trPr ? `<w:trPr>${trPr}</w:trPr>` : ''}`;
      row.forEach((cells, ci) => {
        const runs = [];
        cells.forEach((c, k) => { if (k) runs.push({ ...c.runs[0], text: ' ' }); c.runs.forEach(r => runs.push({ ...r })); });
        let align = 'left';
        if (cells.length && xs[ci + 1] !== undefined) {
          const c0 = Math.min(...cells.map(c => c.x0)), c1 = Math.max(...cells.map(c => c.x1));
          const mid = (xs[ci] + xs[ci + 1]) / 2, span = xs[ci + 1] - xs[ci];
          if (Math.abs((c0 + c1) / 2 - mid) < 3 && c1 - c0 < span * 0.8 && c0 - xs[ci] > pad + 3) align = 'center';
          else if (Math.abs(xs[ci + 1] - pad - c1) < 3 && c0 - xs[ci] > span * 0.3) align = 'right';
        }
        const para = { runs, align };
        out += `<w:tc><w:tcPr><w:tcW w:w="${Math.round((widths[ci] || 40) * TW)}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${paragraphXml(para, ctx)}</w:tc>`;
      });
      out += '</w:tr>';
    });
    return out + '</w:tbl>';
  }

  function imageXml(img, ctx, col, opts = {}) {
    const id = ctx.image(img.blob, img.ext);
    const n = ctx.nextShapeId();
    let w = img.x1 - img.x0, h = img.bottom - img.top;
    const maxW = col.right - col.left;
    if (w > maxW) { h *= maxW / w; w = maxW; }
    const cx = Math.round(w * EMU), cy = Math.round(h * EMU);
    const centered = Math.abs((img.x0 + img.x1) / 2 - (col.left + col.right) / 2) < 12;
    const pPr = `${opts.pageBreak ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="${Math.round(Math.max(0, Math.min(48, img.spaceBefore || 0)) * TW)}" w:after="0"/>${centered ? '<w:jc w:val="center"/>' : `<w:ind w:left="${Math.round(Math.max(0, img.x0 - col.left) * TW)}"/>`}`;
    return `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }

  function stylesXml(bodyFont, bodySize, headingSizes) {
    const hs = (lvl) => Math.round((headingSizes[lvl - 1] || bodySize * (1.6 - lvl * 0.15)) * 2);
    const heading = (lvl) => `<w:style w:type="paragraph" w:styleId="Heading${lvl}"><w:name w:val="heading ${lvl}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:outlineLvl w:val="${lvl - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${hs(lvl)}"/></w:rPr></w:style>`;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${xml(bodyFont)}" w:hAnsi="${xml(bodyFont)}" w:cs="${xml(bodyFont)}" w:eastAsia="${xml(bodyFont)}"/><w:sz w:val="${Math.round(bodySize * 2)}"/><w:szCs w:val="${Math.round(bodySize * 2)}"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${heading(1)}${heading(2)}${heading(3)}<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1155CC"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
  }

  function numberingXml(numbered) {
    const lvl = (fmt, text, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 + i * 360}" w:hanging="360"/></w:pPr>${fmt === 'bullet' ? '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr>' : ''}</w:lvl>`;
    const bullet = `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${lvl('bullet', '', 0)}${lvl('bullet', 'o', 1)}</w:abstractNum>`;
    const decimal = `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${lvl('decimal', '%1.', 0)}${lvl('lowerLetter', '%2.', 1)}</w:abstractNum>`;
    const nums = ['<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
      ...numbered.map((start, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`)];
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${bullet}${decimal}${nums.join('')}</w:numbering>`;
  }

  async function pack({ body, sect, bodyFont, bodySize, headingSizes, numbered, media, links, footer }) {
    const zip = new JSZip();
    const rels = [
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
      '<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>',
      ...media.map(m => `<Relationship Id="${m.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`),
      ...links.map(l => `<Relationship Id="${l.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xml(l.url)}" TargetMode="External"/>`),
      footer ? '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : '',
    ].join('');
    zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>${footer ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}</Types>`);
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`);
    zip.file('word/styles.xml', stylesXml(bodyFont, bodySize, headingSizes));
    zip.file('word/numbering.xml', numberingXml(numbered));
    if (footer) zip.file('word/footer1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`);
    media.forEach(m => zip.file(`word/media/${m.name}`, m.blob));
    const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
    zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${ns}><w:body>${body}${sect}</w:body></w:document>`);
    return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
  }

  function makeCtx(media, links) {
    let shape = 1;
    return {
      bodyLine: 276,
      image(blob, ext) { const id = `rIdImg${media.length + 1}`; media.push({ id, name: `image${media.length + 1}.${ext}`, blob }); return id; },
      link(url) { let l = links.find(x => x.url === url); if (!l) { l = { id: `rIdLink${links.length + 1}`, url }; links.push(l); } return l.id; },
      nextShapeId() { return shape++; },
    };
  }
  const sectInner = ({ w, h, m, footer, type, cols, space }) => `${footer ? '<w:footerReference w:type="default" r:id="rIdFooter"/>' : ''}${type ? `<w:type w:val="${type}"/>` : ''}<w:pgSz w:w="${Math.round(w * TW)}" w:h="${Math.round(h * TW)}"${w > h ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${Math.round(m.top * TW)}" w:right="${Math.round(m.right * TW)}" w:bottom="${Math.round(m.bottom * TW)}" w:left="${Math.round(m.left * TW)}" w:header="360" w:footer="360" w:gutter="0"/>${cols > 1 ? `<w:cols w:num="${cols}" w:space="${Math.round(space * TW)}"/>` : ''}`;
  const sectXml = (w, h, m, footer) => `<w:sectPr>${footer ? '<w:footerReference w:type="default" r:id="rIdFooter"/>' : ''}<w:pgSz w:w="${Math.round(w * TW)}" w:h="${Math.round(h * TW)}"${w > h ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${Math.round(m.top * TW)}" w:right="${Math.round(m.right * TW)}" w:bottom="${Math.round(m.bottom * TW)}" w:left="${Math.round(m.left * TW)}" w:header="360" w:footer="360" w:gutter="0"/></w:sectPr>`;

  // ---------- exact look: one picture per page ----------
  async function convertAsPictures(pdf, h) {
    const media = [], links = [];
    const ctx = makeCtx(media, links);
    const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    let body = '';
    for (let n = 1; n <= pdf.numPages; n++) {
      const { canvas, width, height } = await h.renderPage(pdf, n, 150);
      const blob = await h.canvasToBlob(canvas, 'image/jpeg', 0.9);
      body += imageXml({ blob, ext: 'jpeg', x0: 0, x1: width, top: 0, bottom: height }, ctx, { left: 0, right: width }, { pageBreak: n > 1 });
    }
    return pack({ body, sect: sectXml(first.width, first.height, { top: 0, right: 0, bottom: 0, left: 0 }, false),
      bodyFont: 'Arial', bodySize: 11, headingSizes: [], numbered: [], media, links, footer: false });
  }

  // ---------- editable conversion ----------
  async function convertEditable(pdf, h) {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) pages.push(await readPage(await pdf.getPage(n)));
    const pageNumbers = stripRepeats(pages);

    // document-wide body text size and font: the most common, weighted by characters
    const sizeCount = new Map(), fontCount = new Map();
    for (const p of pages) for (const l of p.lines) for (const c of l.cells) for (const r of c.runs) {
      sizeCount.set(r.size, (sizeCount.get(r.size) || 0) + r.text.length);
      fontCount.set(r.font, (fontCount.get(r.font) || 0) + r.text.length);
    }
    const top = (m, d) => [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? d;
    const bodySize = top(sizeCount, 11), bodyFont = top(fontCount, 'Arial');

    // text column of each page: the left edge most lines start at, and the right edge
    const cols = pages.map(p => {
      const xs = p.lines.filter(l => l.size <= bodySize * 1.05).map(l => l.x0);
      const left = xs.length ? Math.min(median(xs), Math.min(...p.lines.map(l => l.x0))) : 72;
      const right = p.lines.length ? Math.max(...p.lines.map(l => l.x1)) : p.width - 72;
      return { left: Math.max(18, left), right: Math.min(p.width - 18, Math.max(right, left + 100)) };
    });
    const docLeft = median(cols.map(c => c.left)) || 72, docRight = median(cols.map(c => c.right)) || 540;

    const media = [], links = [], numbered = [];
    const ctx = makeCtx(media, links);
    const blocksAll = [];
    const allParas = [];
    const notes = [];
    for (let pi = 0; pi < pages.length; pi++) {
      const p = pages[pi];
      const col = { left: docLeft, right: Math.max(docRight, cols[pi].right) };
      const chars = p.lines.reduce((a, l) => a + l.text.length, 0);
      const bigImage = p.images.find(im => (im.x1 - im.x0) * (im.bottom - im.top) > p.width * p.height * 0.6);
      const blocks = [];
      if (chars < 20 && (bigImage || p.images.length)) {
        // a scan: keep the page as a picture
        const { canvas } = await h.renderPage(pdf, pi + 1, 150);
        blocks.push({ type: 'image', top: 0, img: { blob: await h.canvasToBlob(canvas, 'image/jpeg', 0.88), ext: 'jpeg', x0: col.left, x1: col.right, top: 0, bottom: (col.right - col.left) * p.height / p.width } });
        notes.push(pi + 1);
      } else {
        // images (not page-sized backgrounds, not tiny decorations), cropped from the rendered page
        const imgs = p.images.filter(im => im !== bigImage && (im.x1 - im.x0) > 16 && (im.bottom - im.top) > 16)
          .map(im => ({ x0: Math.max(0, im.x0), x1: Math.min(p.width, im.x1), top: Math.max(0, im.top), bottom: Math.min(p.height, im.bottom) }));
        if (imgs.length) {
          const scale = 2;
          const page = await pdf.getPage(pi + 1);
          const vp = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
          const g = canvas.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: g, viewport: vp }).promise;
          for (const im of imgs) {
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round((im.x1 - im.x0) * scale)); c.height = Math.max(1, Math.round((im.bottom - im.top) * scale));
            c.getContext('2d').drawImage(canvas, im.x0 * scale, im.top * scale, c.width, c.height, 0, 0, c.width, c.height);
            blocks.push({ type: 'image', top: im.top, img: { ...im, blob: await h.canvasToBlob(c, 'image/jpeg', 0.9), ext: 'jpeg' } });
          }
          // text drawn on top of a picture belongs to the picture
          p.lines = p.lines.filter(l => !imgs.some(im => l.x0 >= im.x0 - 1 && l.x1 <= im.x1 + 1 && l.top >= im.top - 1 && l.bottom <= im.bottom + 1));
        }
        // bands: full-width stretches, and stretches laid out in two columns
        const bands = findColumns(p, col) || [{ type: 'single', lines: p.lines }];
        const imageBlocks = blocks.splice(0);
        const bandTop = (bd) => Math.min(...(bd.type === 'single' ? bd.lines : [...bd.left, ...bd.right]).map(l => l.top));
        const tops = bands.map(bandTop);
        const bandOf = (y) => { let k = 0; while (k < tops.length - 1 && y >= tops[k + 1] - 2) k++; return k; };
        // a run of lines (with the pictures that fall among them) -> ordered blocks
        const flow = (lines, c, imgs, withTables) => {
          const out = [...imgs];
          let rest = lines;
          if (withTables) {
            const tables = findTables({ ...p, lines }, c);
            const inTable = new Set(tables.flatMap(t => t.idx));
            rest = lines.filter((_, i) => !inTable.has(i));
            tables.forEach(t => out.push({ type: 'table', top: t.top, table: t }));
          }
          rest = [...rest].sort((a, b) => a.y - b.y || a.x0 - b.x0);
          const anchors = out.map(b => b.top).sort((a, b) => a - b);
          let chunk = [], ai = 0;
          const flush = () => { toParagraphs(chunk, c, bodySize).forEach(para => { out.push({ type: 'para', top: para.top, para }); allParas.push(para); }); chunk = []; };
          for (const l of rest) { while (ai < anchors.length && anchors[ai] <= l.top) { flush(); ai++; } chunk.push(l); }
          flush();
          return out.sort((a, b) => a.top - b.top);
        };
        bands.forEach((bd, k) => {
          const imgs = imageBlocks.filter(b => bandOf(b.top) === k);
          if (bd.type === 'single') { blocks.push(...flow(bd.lines, col, imgs, true)); return; }
          const gx = (bd.leftCol.right + bd.rightCol.left) / 2;
          blocks.push({ type: 'colstart' });
          const lb = flow(bd.left, bd.leftCol, imgs.filter(b => (b.img.x0 + b.img.x1) / 2 < gx), false);
          const rb = flow(bd.right, bd.rightCol, imgs.filter(b => (b.img.x0 + b.img.x1) / 2 >= gx), false);
          // a paragraph that runs on from the foot of the left column to the top of the right is one paragraph
          const a = lb[lb.length - 1], z = rb[0];
          let joined = false;
          if (a && z && a.type === 'para' && z.type === 'para' && !a.para.isHeading && !z.para.list && Math.abs(a.para.size - z.para.size) < 0.6
            && !/[.!?:]["')\]]?$/.test(a.para.text) && /^[a-z\u00DF-\u00FF]/.test(z.para.text)) {
            const last = a.para.runs[a.para.runs.length - 1];
            if (last && /[A-Za-z]-$/.test(last.text)) last.text = last.text.slice(0, -1); else if (last && !/\s$/.test(last.text)) last.text += ' ';
            a.para.runs.push(...z.para.runs); a.para.text += ' ' + z.para.text;
            allParas.splice(allParas.indexOf(z.para), 1); rb.shift(); joined = true;
          }
          blocks.push(...lb);
          if (!joined) blocks.push({ type: 'colbreak' }); // otherwise Word balances the two columns itself
          blocks.push(...rb);
          blocks.push({ type: 'colend', gutter: bd.gutter, leftWidth: bd.leftCol.right - bd.leftCol.left });
        });
        // in a column, indents are measured from that column's own edge
      }
      // vertical space before each block, from the gap to the one above
      let prevBottom = null;
      for (const b of blocks) {
        if (b.type === 'colstart' || b.type === 'colbreak' || b.type === 'colend') { prevBottom = null; continue; }
        const t = b.type === 'para' ? b.para.top : b.type === 'image' ? b.img.top : b.table.top;
        const bottom = b.type === 'para' ? b.para.bottom : b.type === 'image' ? b.img.bottom : b.table.bottom;
        const gap = prevBottom === null ? 0 : t - prevBottom - (b.type === 'para' ? b.para.size * 0.2 : 0);
        if (b.type === 'para') b.para.spaceBefore = gap; else if (b.type === 'image') b.img.spaceBefore = gap;
        prevBottom = bottom;
      }
      blocksAll.push(blocks);
    }

    // a paragraph cut by a page break in the PDF is one paragraph in Word
    for (let pi = 1; pi < blocksAll.length; pi++) {
      const prevReal = blocksAll[pi - 1].filter(b => b.type === 'para' || b.type === 'image' || b.type === 'table');
      const a = prevReal[prevReal.length - 1];
      const zi = blocksAll[pi].findIndex(b => b.type !== 'colstart');
      const z = blocksAll[pi][zi];
      if (!a || !z || a.type !== 'para' || z.type !== 'para' || a.para.isHeading || z.para.list || Math.abs(a.para.size - z.para.size) > 0.6) continue;
      if (/[.!?:]["')\]]?$/.test(a.para.text) || !/^[a-z\u00DF-\u00FF]/.test(z.para.text)) continue;
      const last = a.para.runs[a.para.runs.length - 1];
      if (last && /[A-Za-z]-$/.test(last.text)) last.text = last.text.slice(0, -1); else if (last && !/\s$/.test(last.text)) last.text += ' ';
      a.para.runs.push(...z.para.runs); a.para.text += ' ' + z.para.text; a.para.bottom = z.para.bottom;
      allParas.splice(allParas.indexOf(z.para), 1);
      blocksAll[pi].splice(zi, 1);
    }

    // heading levels: distinct heading sizes, largest = level 1
    const hsizes = [...new Set(allParas.filter(p => p.isHeading).map(p => round(p.size, 1)))].sort((a, b) => b - a);
    allParas.forEach(p => { if (p.isHeading) p.level = Math.min(3, hsizes.indexOf(round(p.size, 1)) + 1); });

    // lists: bullets share list 1; each run of numbered items gets its own numbering
    let lastWasNumber = false, lastNum = 0;
    for (const blocks of blocksAll) for (const b of blocks) {
      if (b.type !== 'para') { lastWasNumber = false; continue; }
      const p = b.para;
      if (p.list && p.list.kind === 'bullet') { p.numId = 1; lastWasNumber = false; }
      else if (p.list && p.list.kind === 'number') {
        if (!lastWasNumber || p.list.start === 1) { numbered.push(p.list.start || 1); lastNum = numbered.length + 1; }
        p.numId = lastNum; lastWasNumber = true;
      } else lastWasNumber = false;
    }

    const bodyLines = allParas.filter(p => !p.isHeading && p.lineRatio && Math.abs(p.size - bodySize) < 0.6).map(p => p.lineRatio);
    ctx.bodyLine = bodyLines.length ? Math.round(Math.max(240, Math.min(480, 240 * median(bodyLines) / 1.15))) : 264;

    const p0 = pages[0] || { width: 612, height: 792, lines: [] };
    const firstTops = pages.filter(p => p.lines.length).map(p => p.lines[0].top);
    const marginTop = firstTops.length ? Math.max(18, Math.min(144, median(firstTops) - 4)) : 72;
    const margins = { left: Math.max(18, docLeft), right: Math.max(18, p0.width - docRight - 2), top: marginTop, bottom: Math.max(36, Math.min(108, marginTop)) };
    const sect = { w: p0.width, h: p0.height, m: margins, footer: pageNumbers };
    const tiny = '<w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/>';

    const real = (b) => b.type === 'para' || b.type === 'image' || b.type === 'table';
    const blockBottom = (b) => b.type === 'para' ? b.para.bottom : b.type === 'image' ? b.img.bottom : b.table.bottom;
    let body = '', curType = null, empty = true;
    blocksAll.forEach((blocks, pi) => {
      const col = { left: docLeft, right: Math.max(docRight, cols[pi].right) };
      const prev = pi > 0 ? blocksAll[pi - 1].filter(real) : null;
      const prevEnd = prev && prev.length ? Math.max(...prev.map(blockBottom)) : 0;
      const deliberate = pi > 0 && prevEnd < pages[pi - 1].height * 0.7; // the page before stopped well short of its end
      let first = true, inCols = false, colCol = col;
      for (const b of blocks) {
        if (b.type === 'colstart') {
          // close the full-width section that came before, then start a two-column one
          if (!empty) { body += `<w:p><w:pPr>${tiny}<w:sectPr>${sectInner({ ...sect, type: curType })}</w:sectPr></w:pPr></w:p>`; curType = 'continuous'; }
          inCols = true; continue;
        }
        if (b.type === 'colbreak') { body += `<w:p><w:pPr>${tiny}</w:pPr><w:r><w:br w:type="column"/></w:r></w:p>`; continue; }
        if (b.type === 'colend') {
          body += `<w:p><w:pPr>${tiny}<w:sectPr>${sectInner({ ...sect, type: curType, cols: 2, space: b.gutter })}</w:sectPr></w:pPr></w:p>`;
          curType = 'continuous'; inCols = false; continue;
        }
        const pageBreak = deliberate && first;
        first = false; empty = false;
        if (b.type === 'para') {
          body += paragraphXml(b.para, ctx, { pageBreak });
        } else if (b.type === 'image') body += imageXml(b.img, ctx, inCols ? { left: b.img.x0, right: b.img.x1 } : colCol, { pageBreak });
        else body += tableXml(b.table, ctx, col, { pageBreak });
      }
    });
    if (!body) body = '<w:p/>';
    const blob = await pack({ body, sect: `<w:sectPr>${sectInner({ ...sect, type: curType })}</w:sectPr>`, bodyFont, bodySize, headingSizes: hsizes, numbered, media, links, footer: pageNumbers });
    return { blob, scannedPages: notes };
  }

  async function convert(pdf, opts, helpers) {
    if (opts.layout === 'look') return { blob: await convertAsPictures(pdf, helpers), scannedPages: [] };
    return convertEditable(pdf, helpers);
  }

  return { convert };
})();
