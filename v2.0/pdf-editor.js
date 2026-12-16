// Page editor for PDFs: sign, redact and edit text, all on the device.
// One viewer (pages drawn with pdf.js, an overlay layer per page) with three modes.
// Positions are kept in "view points": pdf.js viewport at scale 1 (top-left origin,
// page rotation applied), so the overlay can use percentages and stays sharp at any size.
/* exported PdfEditor */
/* global pdfjsLib, PDFLib */
const PdfEditor = (() => {
  const { PDFDocument, rgb, degrees, StandardFonts } = PDFLib;
  const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
  let s = null; // current editor state
  let uid = 0;

  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const coarse = () => matchMedia('(pointer: coarse)').matches;
  const stem = (n) => n.replace(/\.[^.]+$/, '');
  const dataUrlBytes = (u) => Uint8Array.from(atob(u.split(',')[1]), c => c.charCodeAt(0));
  const canvasToBlob = (c, type, q) => new Promise(r => c.toBlob(r, type, q));

  async function openPdf(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let pdf;
    try {
      pdf = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('This PDF has a password. Remove it first with "Remove PDF password", then try again.');
      throw e;
    }
    return { bytes, pdf };
  }

  // ---------- text on a page (used by redact search and text editing) ----------
  function fontInfo(page, fontName, styles, styleKey) {
    let name = '', obj = null;
    try { obj = page.commonObjs.get(fontName); name = (obj && typeof obj === 'object' && obj.name) || ''; } catch { /* not loaded */ }
    const st = styles[fontName] || styles[styleKey];
    const fam = (st && st.fontFamily) || '';
    const n = name.replace(/^[A-Z]{6}\+/, '');
    const bold = /bold|black|heavy|semibold|demi/i.test(n) || !!(obj && obj.bold === true);
    const italic = /italic|oblique/i.test(n) || !!(obj && obj.italic === true);
    const kind = /courier|mono|consol/i.test(n) || fam === 'monospace' ? 'mono'
      : /times|georgia|garamond|cambria|book|serif|minion|palat|baskerv/i.test(n.replace(/sans/i, '')) || (fam === 'serif' && !/sans|arial|helv|calibri/i.test(n)) ? 'serif' : 'sans';
    return { bold, italic, kind, name: n };
  }

  async function textRuns(p) {
    if (p.runs) return p.runs;
    const page = await s.pdf.getPage(p.n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    if (!p.fontsReady) { // make sure the page's fonts are known (names, bold/italic)
      const c = document.createElement('canvas'); c.width = 2; c.height = 2;
      await page.render({ canvasContext: c.getContext('2d'), viewport: page.getViewport({ scale: 2 / vp.width }) }).promise.catch(() => {});
      p.fontsReady = true;
    }
    // textContent can name the same font for a regular and a bold face, so find each item's real font
    // by walking the drawing operators in the same order: one entry per visible character
    const ol = await page.getOperatorList();
    const OPS = pdfjsLib.OPS, seq = [];
    let curFont = null;
    for (let i = 0; i < ol.fnArray.length; i++) {
      const fn = ol.fnArray[i];
      if (fn === OPS.setFont) curFont = ol.argsArray[i][0];
      else if (fn === OPS.showText || fn === OPS.showSpacedText || fn === OPS.nextLineShowText || fn === OPS.nextLineSetSpacingShowText) {
        const glyphs = ol.argsArray[i][fn === OPS.nextLineSetSpacingShowText ? 2 : 0] || [];
        for (const g of glyphs) if (g && typeof g === 'object' && g.unicode && g.unicode.trim()) for (const ch of g.unicode) if (ch.trim()) seq.push(curFont);
      }
    }
    let pos = 0;
    const pieces = [];
    for (const it of tc.items) {
      const visible = [...(it.str || '')].filter(ch => ch.trim()).length;
      const realFont = seq[pos] || it.fontName;
      pos += visible;
      if (!it.str || !it.str.trim()) continue;
      const t = pdfjsLib.Util.transform(vp.transform, it.transform);
      if (Math.abs(t[1]) > 0.01 * Math.abs(t[0]) || t[0] <= 0) continue; // only level, left-to-right text
      const h = Math.hypot(t[2], t[3]);
      const w = it.width * (Math.hypot(t[0], t[1]) / Math.hypot(it.transform[0], it.transform[1]) || 1);
      pieces.push({ str: it.str, x: t[4], base: t[5], h, w, font: realFont, styleKey: it.fontName });
    }
    pieces.sort((a, b) => Math.abs(a.base - b.base) < 0.3 * Math.min(a.h, b.h) ? a.x - b.x : a.base - b.base);
    const runs = [];
    for (const q of pieces) {
      const r = runs[runs.length - 1];
      if (r && r.font === q.font && Math.abs(r.base - q.base) < 0.25 * q.h && Math.abs(r.h - q.h) < 0.15 * q.h &&
          q.x - (r.x + r.w) < 0.6 * q.h && q.x - (r.x + r.w) > -0.5 * q.h) {
        const gap = q.x - (r.x + r.w);
        r.str += (gap > 0.15 * q.h && !/\s$/.test(r.str) && !/^\s/.test(q.str) ? ' ' : '') + q.str;
        r.w = q.x + q.w - r.x;
      } else runs.push({ ...q });
    }
    runs.forEach(r => { r.style = fontInfo(page, r.font, tc.styles, r.styleKey); r.top = r.base - r.h * 0.86; r.bh = r.h * 1.1; r.str = r.str.replace(/\s+$/, ''); });
    p.runs = runs;
    return runs;
  }

  // ---------- building the viewer ----------
  const MODES = {
    sign: { hint: 'Make your signature, then tap where it goes. Drag to move it, and use the corner to resize.' },
    redact: { hint: 'Drag over anything to hide it, or search for words. Covered parts are removed from the file, not just painted over.' },
    edit: { hint: 'Click any line of text to change it, or add new text. Changed lines keep their size, style and colour.' },
  };

  function build() {
    const root = s.root;
    root.innerHTML = '';
    const wrap = el('div', 'pe');
    const bar = el('div', 'pe-bar');
    const hint = el('p', 'ph-hint pe-hint', esc(MODES[s.mode].hint));
    if (s.mode === 'sign') buildSignBar(bar);
    if (s.mode === 'redact') buildRedactBar(bar);
    if (s.mode === 'edit') buildEditBar(bar);
    const pages = el('div', 'pe-pages');
    s.pagesEl = pages;
    wrap.append(bar, hint, pages);
    if (s.mode === 'sign') wrap.insertBefore(buildSigMaker(), hint);
    root.append(wrap);
    s.io = new IntersectionObserver((ents) => ents.forEach(e => { if (e.isIntersecting) draw(s.pages[+e.target.dataset.i]); }), { rootMargin: '600px 0px' });
    s.pages.forEach((p, i) => {
      const box = el('div', 'pe-page');
      box.dataset.i = i;
      box.style.aspectRatio = `${p.w} / ${p.h}`;
      const cv = el('canvas');
      const layer = el('div', 'pe-layer');
      const label = el('span', 'pe-num', `${i + 1}`);
      box.append(cv, layer, label);
      pages.append(box);
      Object.assign(p, { box, cv, layer });
      layer.addEventListener('pointerdown', (e) => onLayerDown(e, p));
      s.io.observe(box);
    });
    s.ro = new ResizeObserver(() => { s.pages.forEach(p => { if (p.drawnW && Math.abs(p.box.clientWidth - p.drawnW) > 40) { p.drawnW = 0; if (isVisible(p.box)) draw(p); } }); });
    s.ro.observe(pages);
    if (s.mode === 'edit') s.pages.forEach(p => { p.editReady = false; });
    s.items.forEach(renderItem);
    refreshBar();
  }
  const isVisible = (e) => { const r = e.getBoundingClientRect(); return r.bottom > -600 && r.top < innerHeight + 600; };

  async function draw(p) {
    const W = p.box.clientWidth;
    if (!W || p.drawing || p.drawnW === W) return;
    p.drawing = true;
    try {
      const page = await s.pdf.getPage(p.n);
      const dpr = Math.min(2, devicePixelRatio || 1);
      const vp = page.getViewport({ scale: (W / p.w) * dpr });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      c.className = p.cv.className;
      p.cv.replaceWith(c);
      p.cv = c;
      p.drawnW = W;
      p.fontsReady = true;
      if (s.mode === 'edit' && !p.editReady) { p.editReady = true; await showRuns(p); }
    } finally { p.drawing = false; }
  }

  // ---------- items (signatures, text, boxes, edits) ----------
  // item: { id, page, kind: 'image'|'text'|'box'|'edit', x, y, w, h (view points) , ... }
  function pct(it, p) {
    return { left: `${(it.x / p.w) * 100}%`, top: `${(it.y / p.h) * 100}%`, width: `${(it.w / p.w) * 100}%`, height: `${(it.h / p.h) * 100}%` };
  }
  function renderItem(it) {
    const p = s.pages[it.page];
    if (it.node) it.node.remove();
    if (it.kind === 'edit') return renderEdit(it);
    const n = el('div', `pe-item pe-${it.kind}`);
    n.tabIndex = 0;
    n.setAttribute('role', 'group');
    n.setAttribute('aria-label', it.kind === 'box' ? 'Hidden area' : it.kind === 'text' ? `Text: ${it.text}` : it.label || 'Signature');
    Object.assign(n.style, pct(it, p));
    if (it.kind === 'image') n.append(Object.assign(el('img'), { src: it.src, alt: '', draggable: false }));
    if (it.kind === 'text') {
      const t = el('div', 'pe-text-in');
      t.textContent = it.text;
      t.style.fontSize = `${(it.size / p.w) * 100}cqw`;
      n.append(t);
    }
    const del = el('button', 'pe-del', '<svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>');
    del.type = 'button';
    del.setAttribute('aria-label', 'Remove');
    del.addEventListener('pointerdown', (e) => e.stopPropagation());
    del.addEventListener('click', () => removeItem(it));
    n.append(del);
    if (it.kind !== 'text') {
      const h = el('span', 'pe-handle');
      h.addEventListener('pointerdown', (e) => startDrag(e, it, 'resize'));
      n.append(h);
    }
    n.addEventListener('pointerdown', (e) => startDrag(e, it, 'move'));
    n.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); removeItem(it); return; }
      const step = e.shiftKey ? 10 : 1;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (d) { e.preventDefault(); it.x = clamp(it.x + d[0], 0, p.w - it.w); it.y = clamp(it.y + d[1], 0, p.h - it.h); Object.assign(n.style, pct(it, p)); }
    });
    p.layer.append(n);
    it.node = n;
  }
  function addItem(it, animate = true) {
    it.id = ++uid;
    s.items.push(it);
    renderItem(it);
    if (animate && it.node && !matchMedia('(prefers-reduced-motion: reduce)').matches)
      it.node.animate([{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE_OUT });
    refreshBar();
    return it;
  }
  function removeItem(it) {
    s.items = s.items.filter(x => x !== it);
    if (it.node) it.node.remove();
    if (it.kind === 'edit' && it.run) { it.run.edit = null; it.run.node && it.run.node.classList.remove('changed'); }
    refreshBar();
  }

  function startDrag(e, it, how) {
    if (e.button > 0) return;
    e.stopPropagation();
    e.preventDefault();
    const p = s.pages[it.page];
    const k = p.w / p.layer.clientWidth; // view points per CSS px
    const start = { x: e.clientX, y: e.clientY, ix: it.x, iy: it.y, iw: it.w, ih: it.h };
    const node = it.node;
    node.setPointerCapture(e.pointerId);
    node.classList.add('dragging');
    node.focus({ preventScroll: true });
    const move = (ev) => {
      const dx = (ev.clientX - start.x) * k, dy = (ev.clientY - start.y) * k;
      if (how === 'move') { it.x = clamp(start.ix + dx, 0, p.w - it.w); it.y = clamp(start.iy + dy, 0, p.h - it.h); }
      else if (it.kind === 'box') { it.w = clamp(start.iw + dx, 4, p.w - it.x); it.h = clamp(start.ih + dy, 4, p.h - it.y); }
      else { const w = clamp(start.iw + dx, 20, p.w - it.x); it.w = w; it.h = w * (start.ih / start.iw); }
      Object.assign(node.style, pct(it, p));
    };
    const up = () => { node.classList.remove('dragging'); node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up); };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
  }

  function pointOf(e, p) {
    const r = p.layer.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * p.w, y: ((e.clientY - r.top) / r.height) * p.h };
  }

  function onLayerDown(e, p) {
    if (e.target !== p.layer || e.button > 0) return;
    if (s.mode === 'sign' && s.pending) { placePending(e, p); return; }
    if (s.mode === 'edit' && s.pending) { placePending(e, p); return; }
    if (s.mode === 'redact' && s.drawBoxes) drawBox(e, p);
  }

  // ---------- sign mode ----------
  function buildSignBar(bar) {
    bar.innerHTML = `<div class="pe-tools" role="toolbar" aria-label="Add to the document">
      <button type="button" class="btn small" data-add="signature">Signature</button>
      <button type="button" class="btn small" data-add="initials">Initials</button>
      <button type="button" class="btn small" data-add="date">Date</button>
      </div>
      <form class="pe-addform"><input type="text" placeholder="Type text to add, like your name" aria-label="Text to add" enterkeyhint="done" autocomplete="off"><button type="submit" class="btn small">Add Text</button></form>
      <p class="pe-status" aria-live="polite"></p>`;
    wireAddForm(bar);
    bar.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.add;
      if (k === 'signature' || k === 'initials') {
        if (s.sigs[k]) arm({ kind: 'image', src: s.sigs[k].src, ratio: s.sigs[k].ratio, label: k === 'initials' ? 'Initials' : 'Signature', width: k === 'initials' ? 70 : 150 });
        else openMaker(k);
      } else arm({ kind: 'text', text: new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }), size: 11 });
    }));
  }
  function wireAddForm(bar) {
    const f = bar.querySelector('.pe-addform');
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const i = f.querySelector('input'), t = i.value.trim();
      if (!t) { i.focus(); return; }
      i.value = '';
      i.blur();
      arm({ kind: 'text', text: t, size: 11 });
    });
  }

  function arm(what) {
    s.pending = what;
    s.root.querySelector('.pe').classList.add('placing');
    refreshBar();
  }
  function placePending(e, p) {
    const w = s.pending;
    const pt = pointOf(e, p);
    let it;
    if (w.kind === 'image') {
      const width = Math.min(w.width, p.w * 0.6), height = width / w.ratio;
      it = { page: p.i, kind: 'image', src: w.src, label: w.label, x: clamp(pt.x - width / 2, 0, p.w - width), y: clamp(pt.y - height / 2, 0, p.h - height), w: width, h: height };
    } else {
      const m = measureText(w.text, w.size);
      it = { page: p.i, kind: 'text', text: w.text, size: w.size, x: clamp(pt.x - m / 2, 0, Math.max(0, p.w - m)), y: clamp(pt.y - w.size * 0.7, 0, p.h - w.size * 1.4), w: m, h: w.size * 1.4 };
    }
    s.pending = null;
    s.root.querySelector('.pe').classList.remove('placing');
    addItem(it);
    if (it.node) it.node.focus({ preventScroll: true });
  }
  let measureCtx = null;
  function measureText(t, size) {
    measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
    measureCtx.font = `${size}px Helvetica, Arial, sans-serif`;
    return measureCtx.measureText(t).width + 2;
  }

  const SCRIPT_FONTS = [
    ['script', 'Script', '"Snell Roundhand", "Segoe Script", "Brush Script MT", "Apple Chancery", cursive', 'italic 400'],
    ['hand', 'Handwritten', '"Bradley Hand", "Segoe Print", "Ink Free", "Chalkboard SE", "Comic Sans MS", cursive', '400'],
    ['formal', 'Formal', 'Baskerville, "Baskerville Old Face", "Times New Roman", serif', 'italic 400'],
  ];

  function buildSigMaker() {
    const m = el('div', 'pe-maker');
    m.hidden = true;
    m.innerHTML = `
      <div class="pe-maker-head"><b class="pe-maker-title">Your signature</b>
        <div class="seg" role="tablist" aria-label="How to make it">
          <button type="button" role="tab" data-tab="draw" aria-selected="true">Draw</button>
          <button type="button" role="tab" data-tab="type" aria-selected="false">Type</button>
          <button type="button" role="tab" data-tab="image" aria-selected="false">Image</button></div></div>
      <div class="pe-tab" data-pane="draw">
        <canvas class="pe-pad" width="900" height="300" aria-label="Signature pad. Draw with your finger, pen or mouse."></canvas>
        <div class="pe-row"><div class="pe-inks" role="radiogroup" aria-label="Ink">
          <button type="button" class="pe-ink" role="radio" aria-checked="true" data-ink="#111111" aria-label="Black" style="--ink:#111"></button>
          <button type="button" class="pe-ink" role="radio" aria-checked="false" data-ink="#1f3fa6" aria-label="Blue" style="--ink:#1f3fa6"></button></div>
          <button type="button" class="btn small pe-clear">Clear</button></div></div>
      <div class="pe-tab" data-pane="type" hidden>
        <input class="pe-name" type="text" placeholder="Your name" autocomplete="name" enterkeyhint="done">
        <div class="pe-styles" role="radiogroup" aria-label="Style">${SCRIPT_FONTS.map(([id, label, fam, w], i) =>
          `<button type="button" role="radio" aria-checked="${i === 0}" data-style="${id}" style="font:${w} 26px/1.2 ${esc(fam)}"><span>Your name</span><small>${label}</small></button>`).join('')}</div></div>
      <div class="pe-tab" data-pane="image" hidden>
        <label class="btn small pe-upload">Choose image<input type="file" accept="image/png,image/jpeg,image/webp" hidden></label>
        <p class="ph-hint">A photo of your signature on white paper works best. The white background is removed for you.</p>
        <img class="pe-upimg" alt="" hidden></div>
      <div class="pe-row pe-maker-actions"><button type="button" class="btn small pe-cancel">Cancel</button>
        <button type="button" class="btn small primary pe-use" disabled>Use signature</button></div>`;
    s.maker = m;
    const pad = m.querySelector('.pe-pad');
    const g = pad.getContext('2d');
    let ink = '#111111', drawing = false, last = null, mid = null, used = false;
    g.lineCap = 'round'; g.lineJoin = 'round';
    const pos = (e) => { const r = pad.getBoundingClientRect(); return { x: (e.clientX - r.left) * pad.width / r.width, y: (e.clientY - r.top) * pad.height / r.height }; };
    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault(); pad.setPointerCapture(e.pointerId); drawing = true; last = pos(e); mid = last;
      g.fillStyle = ink; g.beginPath(); g.arc(last.x, last.y, 2.6, 0, Math.PI * 2); g.fill();
    });
    pad.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      for (const ev of (e.getCoalescedEvents ? e.getCoalescedEvents() : [e])) {
        const q = pos(ev);
        const m2 = { x: (last.x + q.x) / 2, y: (last.y + q.y) / 2 };
        const speed = Math.hypot(q.x - last.x, q.y - last.y);
        g.strokeStyle = ink; g.lineWidth = clamp(7 - speed * 0.12, 3.2, 6.5) * (ev.pressure && ev.pointerType === 'pen' ? 0.6 + ev.pressure : 1);
        g.beginPath(); g.moveTo(mid.x, mid.y); g.quadraticCurveTo(last.x, last.y, m2.x, m2.y); g.stroke();
        last = q; mid = m2;
      }
      used = true; check();
    });
    const end = () => { drawing = false; };
    pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
    m.querySelector('.pe-clear').addEventListener('click', () => { g.clearRect(0, 0, pad.width, pad.height); used = false; check(); });
    m.querySelectorAll('.pe-ink').forEach(b => b.addEventListener('click', () => {
      ink = b.dataset.ink; m.querySelectorAll('.pe-ink').forEach(x => x.setAttribute('aria-checked', x === b));
      if (used) recolor(pad, ink);
      s.ink = ink; typed();
    }));
    let tab = 'draw', style = 'script', upload = null;
    m.querySelectorAll('[role=tab]').forEach(b => b.addEventListener('click', () => {
      tab = b.dataset.tab;
      m.querySelectorAll('[role=tab]').forEach(x => x.setAttribute('aria-selected', x === b));
      m.querySelectorAll('[data-pane]').forEach(x => { x.hidden = x.dataset.pane !== tab; });
      check();
    }));
    const name = m.querySelector('.pe-name');
    const typed = () => m.querySelectorAll('.pe-styles span').forEach(sp => { sp.textContent = name.value.trim() || 'Your name'; sp.style.color = ink; });
    name.addEventListener('input', () => { typed(); check(); });
    m.querySelectorAll('[data-style]').forEach(b => b.addEventListener('click', () => {
      style = b.dataset.style; m.querySelectorAll('[data-style]').forEach(x => x.setAttribute('aria-checked', x === b));
    }));
    m.querySelector('.pe-upload input').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      upload = await knockOutWhite(f);
      const im = m.querySelector('.pe-upimg'); im.src = upload.src; im.hidden = false;
      check();
    });
    function check() {
      m.querySelector('.pe-use').disabled = !(tab === 'draw' ? used : tab === 'type' ? name.value.trim() : upload);
    }
    m.querySelector('.pe-cancel').addEventListener('click', () => { m.hidden = true; });
    m.querySelector('.pe-use').addEventListener('click', () => {
      let sig;
      if (tab === 'draw') sig = trimCanvas(pad);
      else if (tab === 'type') sig = typeSignature(name.value.trim(), SCRIPT_FONTS.find(f => f[0] === style), ink);
      else sig = upload;
      if (!sig) return;
      s.sigs[s.making] = sig;
      m.hidden = true;
      arm({ kind: 'image', src: sig.src, ratio: sig.ratio, label: s.making === 'initials' ? 'Initials' : 'Signature', width: s.making === 'initials' ? 70 : 150 });
    });
    m.reset = (what) => {
      s.making = what;
      m.querySelector('.pe-maker-title').textContent = what === 'initials' ? 'Your initials' : 'Your signature';
      m.querySelector('.pe-use').textContent = what === 'initials' ? 'Use initials' : 'Use signature';
      g.clearRect(0, 0, pad.width, pad.height); used = false; name.value = ''; typed(); upload = null;
      const im = m.querySelector('.pe-upimg'); im.hidden = true; im.removeAttribute('src');
      check();
    };
    return m;
  }
  function openMaker(what) {
    s.maker.reset(what);
    s.maker.hidden = false;
    s.maker.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  function recolor(c, hex) {
    const g = c.getContext('2d');
    g.save(); g.globalCompositeOperation = 'source-in'; g.fillStyle = hex; g.fillRect(0, 0, c.width, c.height); g.restore();
  }
  // crop a transparent canvas to its ink
  function trimCanvas(c) {
    const g = c.getContext('2d');
    const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 8) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0) return null;
    const pad = 6;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
    const o = document.createElement('canvas');
    o.width = x1 - x0 + 1; o.height = y1 - y0 + 1;
    o.getContext('2d').drawImage(c, x0, y0, o.width, o.height, 0, 0, o.width, o.height);
    return { src: o.toDataURL('image/png'), ratio: o.width / o.height };
  }
  function typeSignature(text, font, ink) {
    const c = document.createElement('canvas');
    const g = c.getContext('2d');
    const size = 120;
    g.font = `${font[3]} ${size}px ${font[2]}`;
    const w = Math.ceil(g.measureText(text).width) + size;
    c.width = w; c.height = size * 2;
    g.font = `${font[3]} ${size}px ${font[2]}`;
    g.fillStyle = ink; g.textBaseline = 'middle';
    g.fillText(text, size / 2, size);
    return trimCanvas(c);
  }
  async function knockOutWhite(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That image could not be opened.')); i.src = url; });
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height);
      // paper -> transparent, ink keeps its colour; soft edge between the two
      for (let i = 0; i < d.data.length; i += 4) {
        const l = 0.299 * d.data[i] + 0.587 * d.data[i + 1] + 0.114 * d.data[i + 2];
        d.data[i + 3] = Math.round(clamp((215 - l) / 70, 0, 1) * d.data[i + 3]);
      }
      g.putImageData(d, 0, 0);
      return trimCanvas(c) || { src: c.toDataURL('image/png'), ratio: c.width / c.height };
    } finally { URL.revokeObjectURL(url); }
  }

  // ---------- redact mode ----------
  function buildRedactBar(bar) {
    s.drawBoxes = !coarse();
    bar.innerHTML = `<div class="pe-tools">
      <button type="button" class="btn small pe-drawtoggle" aria-pressed="${s.drawBoxes}">Draw boxes</button>
      <form class="pe-find" role="search"><input type="search" placeholder="Find words to hide" aria-label="Find words to hide" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false">
      <button type="submit" class="btn small">Hide All</button></form></div>
      <label class="ph-check"><input type="checkbox" class="pe-meta" checked> Also remove hidden info (author, dates, app)</label>
      <p class="pe-status" aria-live="polite"></p>`;
    const t = bar.querySelector('.pe-drawtoggle');
    t.addEventListener('click', () => { s.drawBoxes = !s.drawBoxes; t.setAttribute('aria-pressed', s.drawBoxes); refreshBar(); });
    bar.querySelector('.pe-find').addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = e.target.querySelector('input').value.trim();
      if (!q) return;
      const n = await findAndBox(q);
      status(n ? `Hid ${n} ${n === 1 ? 'match' : 'matches'} for “${q}”.` : `No text matching “${q}”. Scanned pages have no text to search, so draw boxes there.`);
    });
  }
  function drawBox(e, p) {
    e.preventDefault();
    const a = pointOf(e, p);
    const it = { page: p.i, kind: 'box', x: a.x, y: a.y, w: 0, h: 0, id: ++uid };
    const n = el('div', 'pe-item pe-box drawing');
    p.layer.append(n);
    p.layer.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const b = pointOf(ev, p);
      it.x = clamp(Math.min(a.x, b.x), 0, p.w); it.y = clamp(Math.min(a.y, b.y), 0, p.h);
      it.w = Math.min(Math.abs(b.x - a.x), p.w - it.x); it.h = Math.min(Math.abs(b.y - a.y), p.h - it.y);
      Object.assign(n.style, pct(it, p));
    };
    const up = () => {
      p.layer.removeEventListener('pointermove', move); p.layer.removeEventListener('pointerup', up); p.layer.removeEventListener('pointercancel', up);
      n.remove();
      if (it.w > 3 && it.h > 3) { s.items.push(it); renderItem(it); refreshBar(); }
    };
    p.layer.addEventListener('pointermove', move);
    p.layer.addEventListener('pointerup', up);
    p.layer.addEventListener('pointercancel', up);
  }
  async function findAndBox(q) {
    const needle = q.toLocaleLowerCase();
    let count = 0;
    measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
    for (const p of s.pages) {
      const runs = await textRuns(p);
      for (const r of runs) {
        const hay = r.str.toLocaleLowerCase();
        let i = hay.indexOf(needle);
        while (i >= 0) {
          measureCtx.font = `${r.style.bold ? 'bold ' : ''}100px ${r.style.kind === 'serif' ? 'Times New Roman, serif' : r.style.kind === 'mono' ? 'Courier New, monospace' : 'Helvetica, Arial, sans-serif'}`;
          const full = measureCtx.measureText(r.str).width || 1;
          const x0 = r.x + r.w * measureCtx.measureText(r.str.slice(0, i)).width / full;
          const x1 = r.x + r.w * measureCtx.measureText(r.str.slice(0, i + q.length)).width / full;
          const it = { page: p.i, kind: 'box', x: x0 - 1.5, y: r.top - r.h * 0.08, w: x1 - x0 + 3, h: r.bh + r.h * 0.12 };
          if (!s.items.some(o => o.kind === 'box' && o.page === p.i && Math.abs(o.x - it.x) < 1 && Math.abs(o.y - it.y) < 1)) { addItem(it, false); count++; }
          i = hay.indexOf(needle, i + needle.length);
        }
      }
    }
    return count;
  }

  // ---------- edit mode ----------
  function buildEditBar(bar) {
    bar.innerHTML = `<form class="pe-addform"><input type="text" placeholder="Type new text to add" aria-label="New text to add" enterkeyhint="done" autocomplete="off"><button type="submit" class="btn small">Add Text</button></form>
      <p class="pe-status" aria-live="polite"></p>`;
    wireAddForm(bar);
  }
  async function showRuns(p) {
    const runs = await textRuns(p);
    if (!runs.length) { p.box.classList.add('no-text'); return; }
    sampleColors(p, runs);
    for (const r of runs) {
      const n = el('button', 'pe-run');
      n.type = 'button';
      n.setAttribute('aria-label', `Edit: ${r.str}`);
      Object.assign(n.style, pct({ x: r.x - 1, y: r.top - 1, w: r.w + 2, h: r.bh + 2 }, p));
      n.addEventListener('click', () => editRun(p, r));
      p.layer.append(n);
      r.node = n;
      if (r.edit) { n.classList.add('changed'); renderItem(r.edit); }
    }
  }
  // colour of the paper behind a line, and of its ink, read from the drawn page
  function sampleColors(p, runs) {
    const c = p.cv, k = c.width / p.w;
    const g = c.getContext('2d', { willReadFrequently: true });
    for (const r of runs) {
      const x = Math.max(0, Math.floor((r.x - 2) * k)), y = Math.max(0, Math.floor((r.top - 2) * k));
      const w = Math.min(c.width - x, Math.ceil((r.w + 4) * k)), h = Math.min(c.height - y, Math.ceil((r.bh + 4) * k));
      if (w < 2 || h < 2) { r.bg = [255, 255, 255]; r.ink = [0, 0, 0]; continue; }
      const d = g.getImageData(x, y, w, h).data;
      const edge = [];
      for (let i = 0; i < w; i++) { edge.push(i * 4, ((h - 1) * w + i) * 4); }
      for (let j = 0; j < h; j++) { edge.push(j * w * 4, (j * w + w - 1) * 4); }
      const med = (ch) => { const v = edge.map(o => d[o + ch]).sort((a, b) => a - b); return v[v.length >> 1]; };
      r.bg = [med(0), med(1), med(2)];
      let best = 0, ink = [0, 0, 0];
      for (let o = 0; o < d.length; o += 4) {
        const dist = Math.abs(d[o] - r.bg[0]) + Math.abs(d[o + 1] - r.bg[1]) + Math.abs(d[o + 2] - r.bg[2]);
        if (dist > best) { best = dist; ink = [d[o], d[o + 1], d[o + 2]]; }
      }
      r.ink = ink;
    }
  }
  const css = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
  const FAMILY_CSS = { sans: 'Helvetica, Arial, sans-serif', serif: '"Times New Roman", Times, serif', mono: '"Courier New", Courier, monospace' };
  function editRun(p, r) {
    if (r.edit) { focusEdit(r.edit); return; }
    const it = { page: p.i, kind: 'edit', run: r, text: r.str, x: r.x, y: r.top, w: r.w, h: r.bh };
    r.edit = it;
    r.node.classList.add('changed');
    addItem(it, false);
    focusEdit(it);
  }
  function renderEdit(it) {
    const p = s.pages[it.page], r = it.run;
    const n = el('div', 'pe-edit');
    n.contentEditable = 'plaintext-only';
    if (n.contentEditable !== 'plaintext-only') n.contentEditable = 'true';
    n.spellcheck = true;
    n.setAttribute('role', 'textbox');
    n.setAttribute('aria-label', 'Edit text');
    n.textContent = it.text;
    Object.assign(n.style, pct({ x: it.x - 1, y: it.y - 1, w: it.w + 2, h: it.h + 2 }, p));
    n.style.width = 'auto';
    n.style.minWidth = `${((it.w + 2) / p.w) * 100}%`;
    n.style.background = css(r.bg || [255, 255, 255]);
    n.style.color = css(r.ink || [0, 0, 0]);
    n.style.fontFamily = FAMILY_CSS[r.style.kind];
    n.style.fontWeight = r.style.bold ? '700' : '400';
    n.style.fontStyle = r.style.italic ? 'italic' : 'normal';
    n.style.fontSize = `${(r.h / p.w) * 100}cqw`;
    n.addEventListener('input', () => { it.text = n.textContent.replace(/\n/g, ' '); });
    n.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); n.blur(); } });
    n.addEventListener('blur', () => { if (it.text === r.str) removeItem(it); });
    p.layer.append(n);
    it.node = n;
  }
  function focusEdit(it) {
    const n = it.node;
    n.focus();
    const sel = getSelection(), rg = document.createRange();
    rg.selectNodeContents(n); sel.removeAllRanges(); sel.addRange(rg);
  }

  // ---------- toolbar state ----------
  function status(t) { const e = s.root.querySelector('.pe-status'); if (e) e.textContent = t; }
  function refreshBar() {
    if (!s || !s.root.querySelector('.pe')) return;
    const pe = s.root.querySelector('.pe');
    pe.classList.toggle('draw-on', s.mode === 'redact' && s.drawBoxes);
    const n = s.items.length;
    if (s.pending) status(`Tap the page where the ${s.pending.kind === 'text' ? 'text' : (s.pending.label || 'signature').toLowerCase()} goes.`);
    else if (s.mode === 'sign') status(n ? `${n} ${n === 1 ? 'item' : 'items'} placed.` : '');
    else if (s.mode === 'redact') status(n ? `${n} ${n === 1 ? 'area' : 'areas'} will be hidden.` : (s.drawBoxes ? '' : 'Turn on Draw boxes to mark areas with your finger.'));
    else status(n ? `${n} ${n === 1 ? 'change' : 'changes'}.` : '');
    if (s.onChange) s.onChange(n);
  }

  // ---------- export ----------
  // view points (top-left, rotated view) -> PDF user space for a pdf-lib page
  function placeOnPage(pageInfo, it) {
    const { vp } = pageInfo;
    const [ax, ay] = vp.convertToPdfPoint(it.x, it.y + it.h); // bottom-left of the item as seen
    return { x: ax, y: ay, rotate: degrees(pageInfo.rotate) };
  }
  async function pageInfos() {
    const out = [];
    for (const p of s.pages) {
      const page = await s.pdf.getPage(p.n);
      out.push({ vp: page.getViewport({ scale: 1 }), rotate: page.rotate || 0 });
    }
    return out;
  }
  async function textImage(text, sizePt, color = '#000', family = FAMILY_CSS.sans, weight = '400', style = 'normal') {
    const k = 6;
    const c = document.createElement('canvas'), g = c.getContext('2d');
    const font = `${style} ${weight} ${sizePt * k}px ${family}`;
    g.font = font;
    c.width = Math.ceil(g.measureText(text).width + sizePt * k * 0.2); c.height = Math.ceil(sizePt * k * 1.35);
    g.font = font; g.fillStyle = color; g.textBaseline = 'alphabetic';
    g.fillText(text, sizePt * k * 0.05, sizePt * k * 1.05);
    return { bytes: new Uint8Array(await (await canvasToBlob(c, 'image/png')).arrayBuffer()), w: c.width / k, h: c.height / k };
  }
  const encodable = (font, t) => { try { font.encodeText(t); return true; } catch { return false; } };
  const STD = {
    sans: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'],
    serif: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'],
    mono: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'],
  };

  async function exportSignOrEdit() {
    const doc = await PDFDocument.load(s.bytes, { updateMetadata: false });
    const pages = doc.getPages();
    const infos = await pageInfos();
    const fonts = {};
    const font = async (kind, bold, italic) => {
      const name = STD[kind][(bold ? 1 : 0) + (italic ? 2 : 0)];
      return fonts[name] || (fonts[name] = await doc.embedFont(StandardFonts[name]));
    };
    const images = new Map();
    for (const it of s.items) {
      const page = pages[it.page], info = infos[it.page];
      if (it.kind === 'image') {
        let img = images.get(it.src);
        if (!img) { img = await doc.embedPng(dataUrlBytes(it.src)); images.set(it.src, img); }
        page.drawImage(img, { ...placeOnPage(info, it), width: it.w, height: it.h });
      } else if (it.kind === 'text') {
        const f = await font('sans', false, false);
        const baseline = it.y + it.h * 0.5 + it.size * 0.35;
        if (encodable(f, it.text)) page.drawText(it.text, { ...placeOnPage(info, { x: it.x + 1, y: baseline, w: 0, h: 0 }), size: it.size, font: f, color: rgb(0, 0, 0) });
        else { const im = await textImage(it.text, it.size); const e = await doc.embedPng(im.bytes); page.drawImage(e, { ...placeOnPage(info, { x: it.x, y: it.y, w: im.w, h: im.h }), width: im.w, height: im.h }); }
      } else if (it.kind === 'edit') {
        const r = it.run;
        const bg = r.bg || [255, 255, 255], ink = r.ink || [0, 0, 0];
        const cover = { x: r.x - 0.8, y: r.top - r.h * 0.04, w: r.w + 1.6, h: r.bh + r.h * 0.12 };
        page.drawRectangle({ ...placeOnPage(info, cover), width: cover.w, height: cover.h, color: rgb(bg[0] / 255, bg[1] / 255, bg[2] / 255) });
        const text = it.text.trim();
        if (!text) continue;
        const f = await font(r.style.kind, r.style.bold, r.style.italic);
        const col = rgb(ink[0] / 255, ink[1] / 255, ink[2] / 255);
        if (encodable(f, text)) page.drawText(text, { ...placeOnPage(info, { x: r.x, y: r.base, w: 0, h: 0 }), size: r.h, font: f, color: col });
        else {
          const im = await textImage(text, r.h, css(ink), FAMILY_CSS[r.style.kind], r.style.bold ? '700' : '400', r.style.italic ? 'italic' : 'normal');
          const e = await doc.embedPng(im.bytes);
          page.drawImage(e, { ...placeOnPage(info, { x: r.x - r.h * 0.05, y: r.base - r.h * 1.05, w: im.w, h: im.h }), width: im.w, height: im.h });
        }
      }
    }
    const suffix = s.mode === 'sign' ? 'signed' : 'edited';
    return [{ name: `${stem(s.file.name)}-${suffix}.pdf`, blob: new Blob([await doc.save()], { type: 'application/pdf' }),
      note: s.mode === 'edit' ? 'Changed lines are covered and rewritten; the old words are still inside the file underneath. To remove words for good, use Redact.' : '' }];
  }

  async function exportRedact() {
    const src = await PDFDocument.load(s.bytes, { updateMetadata: false });
    // a brand-new file: only what is copied in survives, so nothing hidden can leak through unused objects
    const doc = await PDFDocument.create({ updateMetadata: false });
    const helv = await doc.embedFont(StandardFonts.Helvetica);
    const boxesOn = (i) => s.items.filter(it => it.kind === 'box' && it.page === i);
    const dpi = 200;
    let hiddenPages = 0;
    for (const p of s.pages) {
      const boxes = boxesOn(p.i);
      if (!boxes.length) { const [cp] = await doc.copyPages(src, [p.i]); doc.addPage(cp); continue; }
      hiddenPages++;
      const page = await s.pdf.getPage(p.n);
      const vp = page.getViewport({ scale: dpi / 72 });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp, annotationMode: pdfjsLib.AnnotationMode ? pdfjsLib.AnnotationMode.ENABLE : undefined }).promise;
      const k = dpi / 72;
      g.fillStyle = '#000';
      for (const b of boxes) g.fillRect(Math.floor(b.x * k), Math.floor(b.y * k), Math.ceil(b.w * k) + 1, Math.ceil(b.h * k) + 1);
      const jpg = await doc.embedJpg(await (await canvasToBlob(c, 'image/jpeg', 0.9)).arrayBuffer());
      const np = doc.addPage([p.w, p.h]);
      np.drawImage(jpg, { x: 0, y: 0, width: p.w, height: p.h });
      // keep the words that were not hidden selectable and searchable (invisible text)
      const runs = await textRuns(p);
      const hit = (x, w, r) => boxes.some(b => x < b.x + b.w && x + w > b.x && r.top < b.y + b.h && r.top + r.bh > b.y);
      const ops = [];
      measureCtx = measureCtx || document.createElement('canvas').getContext('2d');
      for (const r of runs) {
        measureCtx.font = `100px ${FAMILY_CSS[r.style.kind]}`;
        const full = measureCtx.measureText(r.str).width || 1;
        const re = /\S+/g;
        let m;
        while ((m = re.exec(r.str))) { // word by word, so only the hidden words are dropped
          const x = r.x + r.w * measureCtx.measureText(r.str.slice(0, m.index)).width / full;
          const w = r.w * measureCtx.measureText(m[0]).width / full;
          if (hit(x, w, r)) continue;
          const t = [...m[0]].filter(ch => encodable(helv, ch)).join('');
          if (!t) continue;
          const natural = helv.widthOfTextAtSize(t + ' ', r.h) || 1;
          const space = r.w * measureCtx.measureText(' ').width / full;
          ops.push(PDFLib.beginText(), PDFLib.setFontAndSize('F0', r.h), PDFLib.setTextRenderingMode(PDFLib.TextRenderingMode.Invisible),
            PDFLib.setCharacterSqueeze(Math.max(10, Math.round(((w + space) / natural) * 100))),
            PDFLib.moveText(x, p.h - r.base), PDFLib.showText(helv.encodeText(t + ' ')), PDFLib.endText());
        }
      }
      if (ops.length) {
        np.node.setFontDictionary(PDFLib.PDFName.of('F0'), helv.ref);
        np.pushOperators(...ops);
      }
    }
    if (!s.root.querySelector('.pe-meta') || s.root.querySelector('.pe-meta').checked) {
      doc.setProducer(''); doc.setCreator('');
    } else {
      const t = src.getTitle(); if (t) doc.setTitle(t);
      const a = src.getAuthor(); if (a) doc.setAuthor(a);
    }
    return [{ name: `${stem(s.file.name)}-redacted.pdf`, blob: new Blob([await doc.save()], { type: 'application/pdf' }),
      note: `${hiddenPages} ${hiddenPages === 1 ? 'page was' : 'pages were'} rebuilt with the hidden parts removed. Links and form fields on those pages are gone.` }];
  }

  // ---------- public ----------
  async function mount(root, file, mode, onChange) {
    if (s && s.io) s.io.disconnect();
    if (s && s.ro) s.ro.disconnect();
    root.innerHTML = '<p class="ph-hint">Opening PDF…</p>';
    const keepSigs = s && s.sigs;
    const { bytes, pdf } = await openPdf(file);
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const vp = (await pdf.getPage(n)).getViewport({ scale: 1 });
      pages.push({ i: n - 1, n, w: vp.width, h: vp.height });
    }
    s = { root, file, mode, bytes, pdf, pages, items: [], sigs: keepSigs || {}, pending: null, onChange };
    build();
  }
  async function exportFiles() {
    if (!s) throw new Error('Open a PDF first.');
    if (document.activeElement && document.activeElement.classList.contains('pe-edit')) document.activeElement.blur();
    if (!s.items.length) throw new Error(s.mode === 'sign' ? 'Add your signature to a page first.' : s.mode === 'redact' ? 'Mark at least one area to hide first.' : 'Change some text first.');
    return s.mode === 'redact' ? exportRedact() : exportSignOrEdit();
  }
  return { mount, exportFiles, _state: () => s };
})();
