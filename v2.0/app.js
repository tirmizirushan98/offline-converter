/* global TOOLS, NOT_SUPPORTED, BrowserEngine, PhotoTool, PdfEditor, pdfjsLib, JSZip */
(() => {
  const $ = (id) => document.getElementById(id);
  const state = { files: [], engine: null, toolId: null, results: [], inputs: [], cat: 'all', view: 'list', from: 'list' };
  const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
  const EASE_IOS = 'cubic-bezier(0.32, 0.72, 0, 1)';
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const phone = () => matchMedia('(max-width: 760px)').matches;
  const touch = () => matchMedia('(pointer: coarse)').matches;
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  const extOf = (name) => (name.split('.').pop() || '').toLowerCase();
  const fmtSize = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
  const esc = (s) => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
  const pr = new Intl.PluralRules('en');
  const plural = (n, one, many = one + 's') => `${n} ${pr.select(n) === 'one' ? one : many}`;
  const midTrunc = (s, max) => { if (s.length <= max) return s; const keep = max - 1, tail = Math.min(12, Math.floor(keep / 2)); return s.slice(0, keep - tail) + '…' + s.slice(-tail); };

  // ---------- file types ----------
  const FAMILY = { pdf: 'pdf', doc: 'doc', docx: 'doc', odt: 'doc', rtf: 'doc', xls: 'xls', xlsx: 'xls', ods: 'xls', csv: 'xls',
    ppt: 'ppt', pptx: 'ppt', odp: 'ppt', jpg: 'img', jpeg: 'img', png: 'img', webp: 'img', gif: 'img', bmp: 'img', heic: 'img', heif: 'img', tif: 'img', tiff: 'img',
    txt: 'txt', md: 'txt', markdown: 'txt', html: 'web', htm: 'web', zip: 'zip', epub: 'book',
    mp4: 'video', mov: 'video', m4v: 'video', webm: 'video', mkv: 'video', avi: 'video', '3gp': 'video', wmv: 'video', flv: 'video', mpg: 'video', mpeg: 'video', ogv: 'video', ts: 'video',
    mp3: 'audio', wav: 'audio', m4a: 'audio', aac: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', flac: 'audio', wma: 'audio', aiff: 'audio', aif: 'audio', amr: 'audio' };
  const fam = (ext) => FAMILY[ext] || 'txt';
  const FAMILY_LABEL = { pdf: 'PDF', doc: 'Word', xls: 'Excel', ppt: 'PowerPoint', img: 'image', txt: 'text', web: 'HTML', zip: 'ZIP', book: 'EPUB', video: 'video', audio: 'audio' };
  const FAMILY_COLOR = { pdf: 'var(--c-red)', doc: 'var(--c-word)', xls: 'var(--c-excel)', ppt: 'var(--c-orange)', img: 'var(--c-purple)', txt: 'var(--c-gray)', web: 'var(--c-teal)', zip: 'var(--c-yellow)', book: 'var(--c-orange)', video: 'var(--c-pink)', audio: 'var(--c-red)' };
  const FORMAT_NAMES = {
    mp4: 'MP4 Video', mp3: 'Audio', epub: 'EPUB E-book', pdf: 'PDF Document', docx: 'Word Document', xlsx: 'Excel Workbook', pptx: 'PowerPoint Presentation', jpg: 'JPEG Images', png: 'PNG Images', webp: 'WebP Images',
    tiff: 'TIFF Image', bmp: 'BMP Image', gif: 'GIF Image', txt: 'Plain Text', html: 'Web Page', csv: 'CSV Table', odt: 'OpenDocument Text', ods: 'OpenDocument Spreadsheet', odp: 'OpenDocument Presentation',
  };

  // ---------- catalogue ----------
  const CATS = [['all', 'All Tools', 'grid', 'var(--c-gray)'], ['convert', 'Convert', 'arrows', 'var(--c-blue)'], ['organise', 'Organise', 'pages', 'var(--c-indigo)'],
    ['optimise', 'Compress', 'compress', 'var(--c-teal)'], ['edit', 'Edit', 'pencil', 'var(--c-orange)'], ['security', 'Security', 'lock', 'var(--c-gray)'], ['images', 'Images', 'photo', 'var(--c-purple)'], ['media', 'Audio & Video', 'film', 'var(--c-pink)']];
  const META = {
    'word-to-pdf': ['convert', 'Turn Word documents into PDFs'], 'excel-to-pdf': ['convert', 'Turn spreadsheets into PDF tables'],
    'ppt-to-pdf': ['convert', 'Turn slides into a PDF'], 'html-to-pdf': ['convert', 'Save a web page file as a PDF'],
    'txt-to-pdf': ['convert', 'Plain text to a clean PDF'], 'md-to-pdf': ['convert', 'Formatted Markdown to PDF'],
    'images-to-pdf': ['convert', 'Photos and scans into one PDF'],
    'pdf-to-word': ['convert', 'Editable, with headings, lists, tables and pictures'], 'pdf-to-excel': ['convert', 'Pull tables out of a PDF'],
    'pdf-to-ppt': ['convert', 'One slide per page'], 'pdf-to-jpg': ['convert', 'Every page as a JPEG'], 'pdf-to-png': ['convert', 'Every page as a sharp PNG'],
    'pdf-to-webp': ['convert', 'Every page as a small WebP'], 'pdf-to-text': ['convert', 'Just the text, ready to paste'],
    'merge-pdf': ['organise', 'Combine PDFs into one, in your order'], 'split-pdf': ['organise', 'Single pages or ranges'],
    'extract-pages': ['organise', 'Keep and reorder only the pages you need'], 'delete-pages': ['organise', 'Remove the pages you don’t want'],
    'rotate-pdf': ['organise', 'Turn pages the right way up'],
    'compress-pdf': ['optimise', 'Small enough to email'], 'compress-images': ['optimise', 'Choose the quality and size'],
    'watermark-pdf': ['edit', 'Stamp text across every page'], 'page-numbers': ['edit', 'In the style and position you pick'],
    'protect-pdf': ['security', 'Lock a PDF with a password'], 'unlock-pdf': ['security', 'Remove a password you know'],
    'remove-metadata': ['security', 'Strip the author, app and dates inside'],
    'word-to-excel': ['convert', 'Tables from Word into a spreadsheet'], 'word-to-txt': ['convert', 'The text of a Word file'],
    'word-to-html': ['convert', 'A Word file as a web page'], 'to-docx': ['convert', 'Older formats to modern Word'],
    'to-odt': ['convert', 'Word to OpenDocument'], 'to-xlsx': ['convert', 'CSV and older sheets to Excel'], 'excel-to-csv': ['convert', 'Each sheet as a CSV file'],
    'to-ods': ['convert', 'Spreadsheets to OpenDocument'], 'to-pptx': ['convert', 'Older slides to PowerPoint'], 'to-odp': ['convert', 'Slides to OpenDocument'],
    'office-to-jpg': ['convert', 'Slides or pages as images'],
    'photo-resize': ['images', 'Visa, passport and exact-size photos'],
    'translate': ['convert', 'Word, PDF, text and web pages in another language'],
    'pdf-to-pdfa': ['optimise', 'The archive format courts and records offices ask for'],
    'edit-pdf': ['edit', 'Fix names, dates and numbers in place'],
    'sign-pdf': ['edit', 'Draw, type or upload your signature'],
    'video-to-mp4': ['media', 'MOV, WebM, MKV, AVI and more to MP4'], 'compress-video': ['media', 'Smaller videos for sharing'],
    'video-to-gif': ['media', 'A short clip as an animated GIF'], 'extract-audio': ['media', 'Save a video’s sound as MP3 and more'],
    'convert-audio': ['media', 'WAV, M4A, FLAC, OGG and more'],
    'to-epub': ['convert', 'Word, Markdown, text or PDF as an e-book'], 'epub-to-pdf': ['convert', 'Read an e-book anywhere, as a PDF'],
    'epub-to-txt': ['convert', 'Just the words of an e-book'],
    'ocr-pdf': ['convert', 'Find, select and copy the words in scans and photos'],
    'redact-pdf': ['security', 'Black out text and areas for good'],
    'compare-pdf': ['organise', 'See every word that changed between two versions'],
    'to-jpg': ['images', 'Any image, iPhone HEIC included'], 'to-png': ['images', 'Any image to PNG'], 'to-webp': ['images', 'Any image to WebP'],
    'to-tiff': ['images', 'Images to TIFF'], 'to-bmp': ['images', 'Images to BMP'], 'to-gif': ['images', 'Images to GIF'],
  };
  const meta = (t) => ({ cat: (META[t.id] || ['convert'])[0], desc: (META[t.id] || [null, ''])[1] });
  const POPULAR = ['pdf-to-word', 'merge-pdf', 'compress-pdf', 'images-to-pdf', 'word-to-pdf', 'photo-resize', 'pdf-to-jpg', 'split-pdf', 'compress-images', 'to-jpg', 'excel-to-pdf', 'pdf-to-excel'];
  const VERB = { 'merge-pdf': 'Merge', 'split-pdf': 'Split', 'extract-pages': 'Extract Pages', 'delete-pages': 'Delete Pages', 'rotate-pdf': 'Rotate',
    'compress-pdf': 'Compress', 'compress-images': 'Compress', 'watermark-pdf': 'Add Watermark', 'page-numbers': 'Add Page Numbers', 'remove-metadata': 'Remove Info',
    'protect-pdf': 'Protect', 'unlock-pdf': 'Unlock', 'photo-resize': 'Create Photo',
    'sign-pdf': 'Save Signed PDF', 'pdf-to-pdfa': 'Make PDF/A', 'translate': 'Translate', 'edit-pdf': 'Save Edited PDF', 'compare-pdf': 'Compare', 'compress-video': 'Compress', 'video-to-gif': 'Make GIF', 'extract-audio': 'Save Sound', 'redact-pdf': 'Save Redacted PDF', 'ocr-pdf': 'Read Text' };

  // glyphs: drawn for 20x20, white on a coloured square
  const G = {
    grid: '<path d="M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z" fill="currentColor"/>',
    arrows: '<path d="M4 7.5h10.5M11.5 4.5l3 3-3 3M16 12.5H5.5M8.5 9.5l-3 3 3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    pages: '<path d="M7 3.5h6.5l2.5 2.5v8.5H7z" fill="currentColor" opacity=".55"/><path d="M4 6.5h6.5l2.5 2.5v8.5H4z" fill="currentColor"/>',
    compress: '<path d="M8 3.5v4.5H3.5M12 3.5v4.5h4.5M8 16.5V12H3.5M12 16.5V12h4.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    pencil: '<path d="M4 16l1-3.6L13.2 4.2a1.4 1.4 0 0 1 2 0l.6.6a1.4 1.4 0 0 1 0 2L7.6 15z" fill="currentColor"/>',
    lock: '<path d="M5.5 9h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" fill="currentColor"/><path d="M7 9V6.8a3 3 0 0 1 6 0V9" fill="none" stroke="currentColor" stroke-width="1.8"/>',
    unlock: '<path d="M5.5 9h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1z" fill="currentColor"/><path d="M7 9V6.8a3 3 0 0 1 5.8-1.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    photo: '<rect x="3" y="4.5" width="14" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="7.3" cy="8.3" r="1.3" fill="currentColor"/><path d="M3.5 14l4-3.6 3 2.6 2.5-2 3.5 3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
    doc: '<path d="M5.5 2.5h6l3.5 3.5v11.5h-9.5z" fill="currentColor"/><path d="M11.5 2.5V6H15" fill="none" stroke="var(--c)" stroke-width="1.2" opacity=".5"/>',
    text: '<path d="M5.5 2.5h6l3.5 3.5v11.5h-9.5z" fill="currentColor"/><path d="M7.5 9.5h5M7.5 12h5M7.5 14.5h3.2" stroke="var(--c)" stroke-width="1.3" stroke-linecap="round"/>',
    table: '<rect x="3.5" y="4" width="13" height="12" rx="1.6" fill="currentColor"/><path d="M3.5 8h13M3.5 12h13M8.3 4v12M12.7 4v12" stroke="var(--c)" stroke-width="1.1"/>',
    slides: '<rect x="3" y="4" width="14" height="10" rx="1.5" fill="currentColor"/><path d="M10 14v2.5M7 16.5h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><rect x="6" y="6.8" width="5" height="1.4" rx=".7" fill="var(--c)"/>',
    globe: '<circle cx="10" cy="10" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 10h13M10 3.5c2 2 2.8 4.2 2.8 6.5S12 14.5 10 16.5C8 14.5 7.2 12.3 7.2 10S8 5.5 10 3.5z" fill="none" stroke="currentColor" stroke-width="1.4"/>',
    merge: '<path d="M4 4h5v5H4zM11 11h5v5h-5z" fill="currentColor"/><path d="M9.5 6.5h3V10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
    split: '<path d="M3.5 4h5.5v12H3.5zM11 4h5.5v12H11z" fill="currentColor"/>',
    trash: '<path d="M4.5 6h11M8 6V4.3h4V6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 7.5h8l-.7 8.5H6.7z" fill="currentColor"/>',
    rotate: '<path d="M15.5 10.5a5.5 5.5 0 1 1-1.7-4.3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M15 3v4h-4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    stamp: '<path d="M8 10.5L8.3 4.8a1.7 1.7 0 0 1 3.4 0L12 10.5z" fill="currentColor"/><rect x="4" y="11" width="12" height="3" rx="1" fill="currentColor"/><path d="M5 16.5h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    hash: '<path d="M8 3.5L6.6 16.5M13.4 3.5L12 16.5M4 7.5h12.5M3.5 12.5H16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    sparkle: '<path d="M9 3l1.7 4.3L15 9l-4.3 1.7L9 15l-1.7-4.3L3 9l4.3-1.7z" fill="currentColor"/><path d="M15 12.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" fill="currentColor"/>',
    translate: '<path d="M3 5h8M7 3.5V5M9.4 5c-.6 2.7-2.6 5-5.4 6.4M5.6 7.6c.9 1.6 2.3 2.9 4 3.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><path d="M10.5 17l3-7.5 3 7.5M11.6 14.5h3.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
    archive: '<rect x="3" y="3.5" width="14" height="4" rx="1" fill="currentColor"/><path d="M4.2 8.5h11.6v7a1.5 1.5 0 0 1-1.5 1.5H5.7a1.5 1.5 0 0 1-1.5-1.5z" fill="currentColor" opacity=".7"/><path d="M8 11h4" stroke="var(--c)" stroke-width="1.6" stroke-linecap="round"/>',
    film: '<rect x="2.5" y="4.5" width="15" height="11" rx="2" fill="currentColor"/><path d="M8.3 7.6v4.8l4.2-2.4z" fill="var(--c)"/>',
    music: '<path d="M7.5 14.5V5l8-1.6v9.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="5.6" cy="14.6" r="2.2" fill="currentColor"/><circle cx="13.6" cy="12.9" r="2.2" fill="currentColor"/>',
    book: '<path d="M10 5.2C8.4 4 6.2 3.5 3.5 3.6v11.3c2.7-.1 4.9.4 6.5 1.6 1.6-1.2 3.8-1.7 6.5-1.6V3.6c-2.7-.1-4.9.4-6.5 1.6z" fill="currentColor"/><path d="M10 5.2v11.3" stroke="var(--c)" stroke-width="1.1"/>',
    ocr: '<path d="M3 7V4.5A1.5 1.5 0 0 1 4.5 3H7M13 3h2.5A1.5 1.5 0 0 1 17 4.5V7M17 13v2.5a1.5 1.5 0 0 1-1.5 1.5H13M7 17H4.5A1.5 1.5 0 0 1 3 15.5V13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M6.5 8h7M6.5 10.5h7M6.5 13h4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
    redact: '<path d="M5.5 2.5h6l3.5 3.5v11.5h-9.5z" fill="currentColor" opacity=".55"/><rect x="3" y="8" width="14" height="3.4" rx=".8" fill="currentColor"/><rect x="3" y="12.6" width="9" height="3.4" rx=".8" fill="currentColor"/>',
    compare: '<rect x="2.5" y="4" width="6.5" height="12" rx="1.2" fill="currentColor"/><rect x="11" y="4" width="6.5" height="12" rx="1.2" fill="currentColor" opacity=".55"/><path d="M4.3 8h3M4.3 10.5h3M12.8 8h3M12.8 10.5h3" stroke="var(--c)" stroke-width="1.2" stroke-linecap="round"/>',
    sign: '<path d="M3 13.5c2.2-4.5 3.6-7.8 4.6-7.8 1.6 0-1.4 9.3.4 9.3 1.4 0 2.3-4.3 3.4-4.3.9 0 .6 2.9 1.6 2.9.8 0 1.4-1.1 2.2-1.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.5 17h13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".7"/>',
    person: '<rect x="4" y="2.5" width="12" height="15" rx="2" fill="currentColor"/><circle cx="10" cy="8.5" r="2.4" fill="var(--c)"/><path d="M6.3 14.8c.6-2 2-3 3.7-3s3.1 1 3.7 3z" fill="var(--c)"/>',
  };
  const TOOL_GLYPH = { 'merge-pdf': ['merge', 'var(--c-indigo)'], 'split-pdf': ['split', 'var(--c-indigo)'], 'extract-pages': ['pages', 'var(--c-indigo)'], 'delete-pages': ['trash', 'var(--c-indigo)'],
    'rotate-pdf': ['rotate', 'var(--c-indigo)'], 'compress-pdf': ['compress', 'var(--c-teal)'], 'compress-images': ['compress', 'var(--c-teal)'], 'watermark-pdf': ['stamp', 'var(--c-orange)'],
    'page-numbers': ['hash', 'var(--c-orange)'], 'protect-pdf': ['lock', 'var(--c-gray)'], 'unlock-pdf': ['unlock', 'var(--c-gray)'], 'remove-metadata': ['sparkle', 'var(--c-gray)'],
    'photo-resize': ['person', 'var(--c-pink)'], 'sign-pdf': ['sign', 'var(--c-orange)'], 'edit-pdf': ['pencil', 'var(--c-orange)'], 'pdf-to-pdfa': ['archive', 'var(--c-teal)'], 'translate': ['translate', 'var(--c-blue)'], 'compare-pdf': ['compare', 'var(--c-indigo)'], 'redact-pdf': ['redact', 'var(--c-gray)'], 'ocr-pdf': ['ocr', 'var(--c-red)'] };
  const TARGET_GLYPH = { mp4: 'film', mp3: 'music', epub: 'book', pdf: 'doc', docx: 'text', odt: 'text', txt: 'text', xlsx: 'table', csv: 'table', ods: 'table', pptx: 'slides', odp: 'slides', html: 'globe' };
  function iconFor(t) {
    const [g, c] = TOOL_GLYPH[t.id] || [TARGET_GLYPH[t.to] || 'photo', FAMILY_COLOR[fam(t.to)]];
    return { g, c };
  }
  const icon = (g, c, cls = '') => `<span class="app-icon ${cls}" style="--c:${c}" aria-hidden="true"><svg viewBox="0 0 20 20">${G[g]}</svg></span>`;
  const toolIcon = (t, cls) => { const { g, c } = iconFor(t); return icon(g, c, cls); };
  const CHEV = '<svg class="chev" width="8" height="13" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const fromLabel = (t) => [...new Set(t.from.map(fam))].map(f => FAMILY_LABEL[f]).join(' or ');

  // ---------- desktop engine ----------
  async function detectEngine() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      try {
        const r = await fetch('api/info', { cache: 'no-store' });
        if (r.ok && (r.headers.get('content-type') || '').includes('json')) state.engine = await r.json();
      } catch { /* browser-only */ }
    }
    updateStatus();
  }
  let offlineReady = false;
  function updateStatus() {
    const m = $('mode');
    if (state.engine) { m.className = 'status engine'; $('mode-text').textContent = state.engine.libreoffice ? 'Desktop engine' : 'Desktop engine, no LibreOffice'; }
    else { m.className = 'status on'; $('mode-text').textContent = offlineReady ? 'Works offline, on this device' : 'Runs on this device'; }
  }

  function plan(tool, files) {
    const exts = files.map(f => extOf(f.name));
    const engineOK = !!(state.engine && state.engine.tools.includes(tool.id) &&
      !(tool.id === 'word-to-excel' && !state.engine.libreoffice && exts.some(e => e !== 'docx')));
    const editorFrom = tool.editor === 'photo' ? [...tool.browserFrom, 'heic', 'heif', ...(state.engine ? ['tif', 'tiff'] : [])] : null;
    const browserOK = !!(tool.browser && (tool.editor || BrowserEngine.has(tool.id)) &&
      exts.every(e => (editorFrom || tool.browserFrom || tool.from).includes(e)));
    if (engineOK) return { how: 'engine', quality: 'best' };
    if (browserOK && tool.needsApi && !(tool.needsApi in window)) return { how: null, reason: tool.needsReason };
    if (browserOK) return { how: 'browser', quality: tool.browser };
    let reason;
    if (state.engine && tool.engine && !state.engine.libreoffice) reason = 'Needs LibreOffice on this computer';
    else if (tool.engine) reason = 'Needs the desktop app for Mac or Windows';
    else reason = 'Not possible for this file type here';
    return { how: null, reason };
  }
  const typeFits = (t, files) => files.every(f => t.from.includes(extOf(f.name)));
  const fits = (t, files) => files.length && typeFits(t, files) && !(t.minFiles && files.length < t.minFiles) && !(t.maxFiles && files.length > t.maxFiles);
  const COPY_GROUPS = ['Convert to PDF', 'Convert from PDF', 'Office formats', 'Images'];
  const popularity = (id) => POPULAR.indexOf(id) + 1 || 99;
  function suggestions(files) {
    const copies = new Map(), tools = [], blocked = [];
    for (const t of TOOLS) {
      if (!fits(t, files)) continue;
      const p = plan(t, files);
      if (!p.how) blocked.push({ t, p });
      if (COPY_GROUPS.includes(t.group) && !t.notCopy) { // a plain format change, not a tool like OCR or translation
        const prev = copies.get(t.to);
        const rank = (x) => !x.p.how ? 0 : { basic: 1, good: 2, best: 3 }[x.p.quality] || 1;
        if (!prev || rank({ p }) > rank(prev)) copies.set(t.to, { t, p });
      } else tools.push({ t, p });
    }
    const order = (a, b) => (b.p.how ? 1 : 0) - (a.p.how ? 1 : 0) || popularity(a.t.id) - popularity(b.t.id);
    return { copies: [...copies.values()].sort(order), tools: tools.sort(order), blocked };
  }

  // ---------- search ----------
  const KEYWORDS = { 'compress-pdf': 'smaller shrink reduce size email optimise optimize', 'compress-images': 'smaller shrink reduce size resize optimise optimize',
    'merge-pdf': 'combine join append', 'split-pdf': 'separate divide cut', 'extract-pages': 'reorder select pages', 'delete-pages': 'remove pages',
    'rotate-pdf': 'turn flip orientation', 'watermark-pdf': 'stamp draft confidential', 'page-numbers': 'paginate numbering',
    'protect-pdf': 'password encrypt secure', 'unlock-pdf': 'decrypt password remove', 'remove-metadata': 'privacy clean author exif hidden metadata',
    'photo-resize': 'visa passport id crop resize dimensions', 'pdf-to-text': 'copy extract text', 'images-to-pdf': 'scan photos combine jpg png',
    'translate': 'translate translation language french spanish german arabic urdu chinese english foreign',
    'pdf-to-pdfa': 'pdfa pdf/a archive archival long term court records iso 19005',
    'edit-pdf': 'edit change fix typo modify text word replace',
    'sign-pdf': 'signature e-sign esign fill initials date docusign',
    'video-to-mp4': 'video movie mov convert iphone', 'compress-video': 'video smaller shrink reduce size whatsapp email', 'video-to-gif': 'gif animation animated clip',
    'extract-audio': 'audio sound music mp3 from video rip', 'convert-audio': 'audio music sound mp3 wav m4a flac voice memo',
    'to-epub': 'ebook e-book epub kindle kobo apple books publish', 'epub-to-pdf': 'ebook e-book epub book print', 'epub-to-txt': 'ebook e-book epub',
    'ocr-pdf': 'ocr scan scanned searchable recognise recognize text extract copy tesseract photo image to text',
    'redact-pdf': 'redaction black out hide censor remove private personal confidential',
    'compare-pdf': 'diff difference versions changes track compare redline' };
  const ALIAS = { word: 'docx', doc: 'docx', excel: 'xlsx', xls: 'xlsx', powerpoint: 'pptx', ppt: 'pptx', jpeg: 'jpg', image: 'jpg', images: 'jpg', picture: 'jpg', photo: 'jpg', text: 'txt', markdown: 'md', web: 'html' };
  function search(q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = (t) => `${t.label} ${meta(t).desc} ${t.from.join(' ')} ${t.to} ${meta(t).cat} ${t.group} ${KEYWORDS[t.id] || ''}`.toLowerCase().replace(/→/g, ' to ');
    // "heic jpg" / "jpg to pdf": the last format named is the one you want
    const fmts = words.map(w => ALIAS[w] || w).filter(w => FAMILY[w] || ['docx', 'xlsx', 'pptx'].includes(w));
    const target = fmts.length ? fmts[fmts.length - 1] : null, sources = fmts.slice(0, -1);
    const score = (t) => (target && t.to === target ? 8 : 0) + sources.filter(x => t.from.includes(x)).length * 3 + (fmts.length === 1 && t.from.includes(target) ? 1 : 0)
      + words.filter(w => t.label.toLowerCase().includes(w)).length * 1.5 + (t.label.toLowerCase().startsWith(q.toLowerCase()) ? 3 : 0)
      + (plan(t, []).how ? 4 : 0) + Math.max(0, 12 - popularity(t.id)) / 10;
    return TOOLS.filter(t => words.every(w => hay(t).includes(w))).sort((a, b) => score(b) - score(a));
  }

  // ---------- rows ----------
  function toolRow(t, { showDesc = true } = {}) {
    const p = plan(t, []);
    return `<button type="button" class="row${p.how ? '' : ' dim'}" data-tool="${t.id}">${toolIcon(t)}
      <span class="txt"><b>${esc(t.label)}</b>${showDesc ? `<small>${esc(meta(t).desc)}</small>` : ''}</span>
      ${p.how ? '' : '<span class="tag">Desktop app</span>'}${CHEV}</button>`;
  }
  const sortTools = (list) => [...list].sort((a, b) => (plan(a, []).how ? 0 : 1) - (plan(b, []).how ? 0 : 1) || popularity(a.id) - popularity(b.id));

  // ---------- sidebar + list ----------
  function renderSidebar() {
    $('cats').innerHTML = CATS.map(([id, label, g, c]) => {
      const n = id === 'all' ? TOOLS.length : TOOLS.filter(t => meta(t).cat === id).length;
      return `<button type="button" class="sb-item" data-cat="${id}" aria-current="${state.view === 'list' && state.cat === id && !$('q').value}">${icon(g, c)}<span>${label}</span><span class="count">${n}</span></button>`;
    }).join('');
  }
  function renderList() {
    const q = $('q').value.trim();
    let html = '';
    if (q) {
      const found = search(q);
      $('list-title').textContent = 'Search';
      html = found.length ? `<div class="rows tools">${found.map(t => toolRow(t)).join('')}</div>` : '';
      $('no-match').hidden = !!found.length;
    } else {
      $('no-match').hidden = true;
      const cats = state.cat === 'all' ? CATS.slice(1) : CATS.filter(c => c[0] === state.cat);
      $('list-title').textContent = CATS.find(c => c[0] === state.cat)[1];
      html = cats.map(([id, label]) => {
        const tools = sortTools(TOOLS.filter(t => meta(t).cat === id));
        return `<section class="group">${state.cat === 'all' ? `<h2 class="group-head">${label}</h2>` : ''}<div class="rows tools">${tools.map(t => toolRow(t)).join('')}</div></section>`;
      }).join('');
    }
    $('list').innerHTML = html;
    $('bar-title').textContent = $('list-title').textContent;
    renderSidebar();
  }

  // ---------- navigation ----------
  const DEPTH = { list: 0, files: 1, tool: 2 };
  function go(view, { push = true, hash } = {}) {
    const prev = state.view;
    state.view = view;
    const el = { list: $('v-list'), files: $('v-files'), tool: $('v-tool') };
    Object.entries(el).forEach(([k, v]) => { v.hidden = k !== view; });
    document.body.classList.toggle('in-detail', view !== 'list');
    const h = hash ?? (view === 'tool' ? '#' + state.toolId : view === 'files' ? '#files' : '');
    if (push && location.hash !== h) history.pushState({ view }, '', h || location.pathname + location.search);
    // back button: where it goes, and what it says
    $('back').hidden = view === 'list';
    $('back-label').textContent = view === 'tool' && state.from === 'files' && state.files.length ? 'Files' : CATS.find(c => c[0] === state.cat)[1];
    if (view !== prev) {
      window.scrollTo({ top: 0 });
      const v = el[view];
      if (reducedMotion() || prev === undefined) v.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
      else if (phone()) {
        // a navigation stack: deeper screens arrive from the right, going back reveals from the left
        const deeper = DEPTH[view] > DEPTH[prev];
        v.animate(deeper ? [{ transform: 'translateX(100%)' }, { transform: 'none' }] : [{ transform: 'translateX(-28%)', opacity: 0.6 }, { transform: 'none', opacity: 1 }],
          { duration: 380, easing: EASE_IOS });
      } else v.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease' });
    }
    renderSidebar();
    onScroll();
  }
  function openTool(id, { push = true, from } = {}) {
    if (!TOOLS.some(t => t.id === id)) return;
    if (state.toolId !== id) clearResults();
    state.toolId = id;
    state.from = from || (state.view === 'files' ? 'files' : 'list');
    renderTool();
    go('tool', { push });
  }
  function goBack() {
    if (state.view === 'tool' && state.from === 'files' && state.files.length) { state.toolId = null; clearResults(); renderFiles(); go('files'); return; }
    state.toolId = null;
    go('list');
  }

  // ---------- thumbnails ----------
  const thumbCache = new WeakMap();
  async function makeThumb(file) {
    const e = extOf(file.name);
    try {
      if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].includes(e)) return URL.createObjectURL(file);
      if (e === 'pdf') {
        const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
        const page = await pdf.getPage(1);
        const v1 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 96 / v1.width });
        const c = document.createElement('canvas');
        c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: g, viewport: vp }).promise;
        pdf.destroy();
        return c.toDataURL('image/jpeg', 0.82);
      }
    } catch { /* locked or unreadable: keep the document label */ }
    return null;
  }
  function fillThumb(file, el) {
    if (!el) return;
    let p = thumbCache.get(file);
    if (!p) { p = makeThumb(file); thumbCache.set(file, p); }
    p.then(src => {
      if (!src || !el.isConnected) return;
      el.classList.remove('ph');
      const img = new Image(); img.alt = ''; img.src = src; el.appendChild(img);
    });
  }
  const thumbHtml = (name, attr) => { const e = extOf(name); return `<span class="thumb ph" ${attr} data-ext="${esc((e || 'file').toUpperCase().slice(0, 4))}" style="--c:${FAMILY_COLOR[fam(e)]}"></span>`; };
  function fileRows(container) {
    const n = state.files.length;
    container.innerHTML = state.files.map((f, i) => `<li class="file" draggable="true" data-index="${i}" title="${esc(f.name)}">
      ${thumbHtml(f.name, `data-thumb="${i}"`)}
      <span class="txt"><span class="name">${esc(midTrunc(f.name, 44))}</span><span class="size">${fmtSize(f.size)}</span></span>
      <span class="ctl">${n > 1 ? `<button type="button" class="icon-btn" data-up="${i}" aria-label="Move ${esc(f.name)} up" ${i === 0 ? 'disabled' : ''}><svg width="14" height="14" viewBox="0 0 14 14"><path d="M7 11.5V2.5M3 6.5l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : ''}
        <button type="button" class="icon-btn" data-remove="${i}" aria-label="Remove ${esc(f.name)}"><svg width="18" height="18" viewBox="0 0 18 18"><circle cx="9" cy="9" r="8" fill="currentColor" opacity=".22"/><path d="M6.2 6.2l5.6 5.6M11.8 6.2l-5.6 5.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></span>
    </li>`).join('');
    state.files.forEach((f, i) => fillThumb(f, container.querySelector(`[data-thumb="${i}"]`)));
  }

  // ---------- files view ----------
  function renderFiles() {
    const n = state.files.length;
    $('files-title').textContent = n === 1 ? '1 File' : `${n} Files`;
    fileRows($('files-a'));
    const { copies, tools, blocked } = suggestions(state.files);
    const usable = copies.filter(c => c.p.how);
    $('targets').innerHTML = usable.map(({ t, p }) => {
      const name = FORMAT_NAMES[t.to] || t.to.toUpperCase();
      const sub = p.quality === 'best' ? 'Best quality' : p.quality === 'basic' ? 'Basic copy' : 'Made on this device';
      return `<button type="button" class="row" data-tool="${t.id}">${toolIcon(t)}<span class="txt"><b>${esc(name)}</b><small>${esc(sub)}</small></span>${CHEV}</button>`;
    }).join('');
    const avail = tools.filter(x => x.p.how);
    $('actions').innerHTML = avail.map(({ t }) => toolRow(t)).join('');
    $('make-group').hidden = !usable.length;
    $('more-group').hidden = !avail.length;
    const none = !usable.length && !avail.length;
    $('pick-empty').hidden = !none;
    const exts = [...new Set(state.files.map(f => extOf(f.name)))];
    if (none) $('pick-empty').textContent = n ? `Nothing here works with ${exts.map(e => '.' + e).join(' and ')} files${n > 1 ? ' together. Try one type at a time' : ''}.` : 'Add files to see what you can make.';
    $('unavailable').hidden = !blocked.length;
    $('unavailable-list').innerHTML = blocked.map(({ t, p }) => `<li><b>${esc(t.label)}</b>: ${esc(p.reason)}</li>`).join('');
    $('bar-title').textContent = $('files-title').textContent;
  }

  // ---------- tool view ----------
  function renderTool() {
    const tool = TOOLS.find(t => t.id === state.toolId);
    if (!tool) return;
    const n = state.files.length;
    $('tool-icon').outerHTML = toolIcon(tool, 'big').replace('class="app-icon big"', 'id="tool-icon" class="app-icon big"');
    $('tool-title').textContent = tool.label;
    $('bar-title').textContent = tool.label;
    $('tool-desc').textContent = meta(tool).desc;
    const ok = n && fits(tool, state.files);
    const p = plan(tool, ok ? state.files : []);

    // files
    $('drop').hidden = !!n;
    $('drop-title').textContent = `Add ${fromLabel(tool)} files`;
    $('drop-sub').textContent = touch() ? 'Tap to choose. They stay on this device.' : 'Drop them here, or click to choose. They stay on this device.';
    $('add-more').hidden = !n;
    $('clear').hidden = n < 2;
    fileRows($('files'));
    $('file').accept = tool.from.map(e => '.' + e).join(',');

    const need = $('need');
    if (!n) need.hidden = true;
    else if (!ok) {
      need.hidden = false;
      const wrong = state.files.filter(f => !tool.from.includes(extOf(f.name)));
      need.textContent = tool.minFiles && n < tool.minFiles ? (tool.needText || `Add at least ${tool.minFiles} files.`)
        : tool.maxFiles && n > tool.maxFiles ? (tool.maxFiles === 1 ? 'This tool works on one file at a time.' : `This tool works on exactly ${tool.maxFiles} files. Remove ${n - tool.maxFiles} to continue.`)
          : `This tool works with ${fromLabel(tool)} files. ${wrong.length === 1 ? `Remove ${wrong[0].name} to continue.` : `Remove the ${wrong.length} other files to continue.`}`;
    } else if (!p.how) { need.hidden = false; need.textContent = `${p.reason}.`; }
    else need.hidden = true;

    const notes = [];
    if (tool.note && (p.how === 'browser' || !p.how || tool.multi || /You must/.test(tool.note))) notes.push(tool.note);
    if (ok && tool.multi) notes.push(`${plural(n, 'file')} ${n === 1 ? 'becomes' : 'become'} 1 ${tool.to.toUpperCase()}.`);
    else if (ok && n > 1) notes.push(`Each of the ${n} files is done separately.`);
    if (p.quality === 'basic') notes.push('This is a basic version; the desktop app does it in full quality.');
    $('tool-note').textContent = notes.join(' ');

    // options
    const box = $('options');
    if (tool.editor) {
      box.className = `options rows freeform${tool.editor === 'photo' ? '' : ' wide'}`;
      $('options-group').hidden = !(ok && p.how);
      const key = ok && p.how;
      if (key && (state.editorFor !== state.files[0] || state.editorKey !== tool.id)) {
        state.editorFor = state.files[0];
        state.editorKey = tool.id;
        const opening = tool.editor === 'photo' ? PhotoTool.mount(box, state.files[0], state.engine) : PdfEditor.mount(box, state.files[0], tool.editor);
        opening.catch(e => { state.editorFor = null; box.innerHTML = ''; setStatus(e.message || String(e), true); });
      }
      if (!key) { state.editorFor = null; box.innerHTML = ''; }
    } else {
      state.editorFor = null;
      box.className = 'options rows';
      const prev = {};
      box.querySelectorAll('[data-opt]').forEach(e => { prev[e.dataset.opt] = e.value; });
      box.innerHTML = (tool.options || []).map(o => {
        const id = `opt-${o.id}`;
        const control = o.type === 'select'
          ? `<select id="${id}" data-opt="${o.id}">${o.choices.map(c => { const [v, l] = Array.isArray(c) ? c : [c, c]; return `<option value="${esc(v)}">${esc(l)}</option>`; }).join('')}</select>`
          : `<input id="${id}" data-opt="${o.id}" type="${o.type}" value="${esc(o.value || '')}" placeholder="${o.type === 'password' ? 'Optional' : o.id === 'ranges' ? 'Every page' : 'Required'}" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="go">`;
        return `<label class="opt" for="${id}"><span>${esc(shortLabel(o))}</span>${control}</label>`;
      }).join('');
      box.querySelectorAll('[data-opt]').forEach(e => { if (prev[e.dataset.opt] !== undefined && state.lastTool === tool.id) e.value = prev[e.dataset.opt]; });
      $('options-group').hidden = !(tool.options || []).length;
    }
    state.lastTool = tool.id;
    setConvertLabel();
    $('convert').disabled = !(ok && p.how);
  }
  // the option names in tools.js are written as sentences; in a settings row, a short label reads better
  function shortLabel(o) {
    const map = { password: 'PDF password', dpi: 'Resolution', ranges: 'Page ranges', pages: o.label.startsWith('Pages to delete') ? 'Pages to delete' : 'Pages to keep',
      angle: 'Rotate by', level: 'Compression', text: 'Watermark text', new_password: 'New password', layout: 'Keep', page: 'Page size', margin: 'Margin',
      quality: 'Quality', maxside: 'Longest side', format: 'Save as', style: 'Format', position: 'Position' };
    return map[o.id] || o.label;
  }
  function setConvertLabel(busy) {
    const tool = TOOLS.find(t => t.id === state.toolId);
    const n = state.files.length;
    const verb = tool ? (VERB[tool.id] || 'Convert') : 'Convert';
    $('convert').textContent = busy ? 'Working…' : `${verb}${n > 1 && tool && !tool.multi ? ` ${n} Files` : ''}`;
  }
  function setStatus(msg, isError) { $('status').textContent = msg; $('status').className = 'footnote status-line' + (isError ? ' error' : ''); }

  // ---------- results ----------
  const android = window.AndroidBridge || null;
  let platformSaves = null; // claude.ai previews save through the platform
  try { window.claude?.use?.('downloads').then(d => { platformSaves = d; }).catch(() => {}); } catch { /* not hosted there */ }
  async function saveBlob(name, blob) {
    if (platformSaves) {
      try { await platformSaves.save({ filename: name, data: blob }); setStatus(`Saved ${name}.`); }
      catch (err) { if (err && err.code !== 'declined') setStatus('This preview can’t save that file type. The full app can.', true); }
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  function renderResults() {
    const has = !!state.results.length;
    $('done').hidden = !has;
    $('chain-group').hidden = true;
    if (!has) { $('results').innerHTML = ''; return; }
    const canShare = !!android || !!(navigator.canShare && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
    const inSize = state.inputs.reduce((a, f) => a + f.size, 0);
    const oneToOne = state.results.length === 1 && state.inputs.length === 1;
    $('results').innerHTML = state.results.map((r, i) => {
      const e = extOf(r.name);
      const saved = oneToOne && r.blob.size < inSize * 0.97 && fam(e) === fam(extOf(state.inputs[0].name)) ? Math.round((1 - r.blob.size / inSize) * 100) : 0;
      return `<li class="file">${thumbHtml(r.name, `data-rthumb="${i}"`)}
        <span class="txt"><span class="name">${esc(r.name)}</span><span class="size">${fmtSize(r.blob.size)}${saved ? `, <span class="saved">${saved}% smaller</span>` : ''}</span></span>
        <span class="acts">${canShare ? `<button type="button" class="icon-btn" data-share="${i}" aria-label="Share ${esc(r.name)}"><svg width="18" height="20" viewBox="0 0 18 20"><path d="M9 12.5V2.5M5.5 5.5L9 2l3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 8H4.5A1.5 1.5 0 0 0 3 9.5v7A1.5 1.5 0 0 0 4.5 18h9a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 13.5 8H12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></button>` : ''}
          ${android ? `<button type="button" class="btn small" data-save="${i}">${r.savedUri ? 'Open' : 'Save'}</button>`
            : `<a class="btn small" href="${r.url}" download="${esc(r.name)}" data-dl="${i}">Save</a>`}</span></li>`;
    }).join('');
    state.results.forEach((r, i) => fillThumb(r.file, $('results').querySelector(`[data-rthumb="${i}"]`)));
    $('save-all').hidden = state.results.length < 2 || !!android;
    const { copies, tools } = suggestions(state.results.map(r => r.file));
    const next = [...tools, ...copies].filter(x => x.p.how && x.t.id !== state.toolId).slice(0, 6);
    $('chain').innerHTML = next.map(({ t }) => toolRow(t, { showDesc: false })).join('');
    $('chain-group').hidden = !next.length;
    if (!reducedMotion()) {
      [$('done'), $('chain-group')].forEach((el, i) => el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, delay: i * 60, easing: EASE_OUT, fill: 'backwards' }));
    }
  }
  function clearResults() {
    state.results.forEach(r => URL.revokeObjectURL(r.url));
    state.results = [];
    renderResults();
    setStatus('');
  }

  // ---------- Android app bridge (only present inside the Android app) ----------
  const blobToB64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  const b64ToFile = (b64, name, type) => { const bin = atob(b64), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); return new File([bytes], name, { type }); };
  async function normaliseForAndroid(files) {
    if (!android) return files;
    return Promise.all(files.map(async (f) => {
      if (!['heic', 'heif'].includes(extOf(f.name))) return f;
      const jpg = android.heicToJpeg(await blobToB64(f));
      return jpg ? b64ToFile(jpg, f.name.replace(/\.[^.]+$/, '') + '.jpg', 'image/jpeg') : f;
    }));
  }
  window.receiveSharedFiles = (items) => addFiles(items.map(i => b64ToFile(i.b64, i.name, i.type)));

  function addFiles(list) {
    const incoming = [...list].filter(f => f.size > 0);
    if (!incoming.length) return undefined;
    if (android && incoming.some(f => ['heic', 'heif'].includes(extOf(f.name)))) return normaliseForAndroid(incoming).then(addConverted);
    return addConverted(incoming);
  }
  function addConverted(incoming) {
    state.files.push(...incoming);
    clearResults();
    const tool = TOOLS.find(t => t.id === state.toolId);
    if (state.view === 'tool' && tool && !(state.files.length === incoming.length && !typeFits(tool, state.files))) { renderTool(); return; }
    // from the list, or the chosen tool can't read these files at all: show what fits them
    state.toolId = null;
    renderFiles();
    go('files');
  }

  async function runEngine(tool, files, opts) {
    const fd = new FormData();
    files.forEach(f => fd.append('files', f, f.name));
    Object.entries(opts).forEach(([k, v]) => fd.append(k, v));
    const r = await fetch(`api/convert/${tool.id}`, { method: 'POST', body: fd });
    if (!r.ok) { let msg = `Conversion failed (${r.status}).`; try { msg = (await r.json()).error || msg; } catch { /* ignore */ } throw new Error(msg); }
    const name = decodeURIComponent(r.headers.get('X-Filename') || `converted.${tool.to}`);
    return [{ name, blob: await r.blob() }];
  }

  async function convert() {
    const tool = TOOLS.find(t => t.id === state.toolId);
    if (!tool || $('convert').disabled || !fits(tool, state.files)) return;
    const p = plan(tool, state.files);
    if (!p.how) return;
    const opts = {};
    document.querySelectorAll('[data-opt]').forEach(e => { if (e.value !== '') opts[e.dataset.opt] = e.value; });
    $('convert').disabled = true;
    setConvertLabel(true);
    $('progress').hidden = false;
    clearResults();
    const started = performance.now();
    try {
      let results = [];
      const run = (files) => p.how === 'engine' ? runEngine(tool, files, opts) : BrowserEngine.run(tool.id, files, { ...opts, onStatus: (t) => setStatus(t) });
      if (tool.editor === 'photo') { setStatus('Creating photo…'); results = await PhotoTool.exportFiles(); }
      else if (tool.editor) { setStatus('Saving…'); results = await PdfEditor.exportFiles(); }
      else if (tool.multi) { setStatus(`Working on ${plural(state.files.length, 'file')}…`); results = await run(state.files); }
      else {
        for (let i = 0; i < state.files.length; i++) {
          const f = state.files[i];
          setStatus(state.files.length > 1 ? `File ${i + 1} of ${state.files.length}: ${midTrunc(f.name, 40)}` : `Working on ${midTrunc(f.name, 48)}…`);
          results.push(...await run([f]));
        }
      }
      state.inputs = [...state.files];
      state.results = results.map(r => ({ ...r, url: URL.createObjectURL(r.blob), file: new File([r.blob], r.name, { type: r.blob.type }) }));
      const secs = (performance.now() - started) / 1000;
      const notes = results.map(r => r.note).filter(Boolean);
      setStatus(`Done in ${secs < 0.1 ? 'under 0.1' : secs.toFixed(1)} seconds, on this device. ${notes.join(' ')}`.trim());
      renderResults();
      if (phone()) $('done').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    } catch (e) {
      console.error(e);
      setStatus(e.message || String(e), true);
    } finally {
      $('progress').hidden = true;
      setConvertLabel(false);
      $('convert').disabled = false;
    }
  }

  // ---------- wiring ----------
  const input = $('file');
  const browse = (accept = '') => { input.accept = accept; input.click(); };
  $('well').addEventListener('click', () => browse(''));
  $('drop').addEventListener('click', () => { const t = TOOLS.find(x => x.id === state.toolId); browse(t ? t.from.map(e => '.' + e).join(',') : ''); });
  document.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => {
    const t = state.view === 'tool' ? TOOLS.find(x => x.id === state.toolId) : null;
    browse(t ? t.from.map(e => '.' + e).join(',') : '');
  }));
  input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });

  // drag files onto the page
  let dragDepth = 0, reordering = false;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  document.addEventListener('dragenter', (e) => { if (reordering || !hasFiles(e)) return; dragDepth++; document.body.classList.add('dragging'); });
  document.addEventListener('dragleave', () => { if (reordering) return; if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    if (!reordering && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  // file rows: reorder by dragging, move up, remove
  for (const list of [$('files'), $('files-a')]) {
    let from = null;
    list.addEventListener('dragstart', (e) => { const li = e.target.closest('.file'); if (!li) return; reordering = true; from = +li.dataset.index; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'reorder'); });
    list.addEventListener('dragover', (e) => { if (reordering) e.preventDefault(); });
    list.addEventListener('drop', (e) => {
      const li = e.target.closest('.file');
      if (!reordering || !li || from === null) return;
      e.preventDefault(); e.stopPropagation();
      const to = +li.dataset.index;
      if (to !== from) { const [f] = state.files.splice(from, 1); state.files.splice(to, 0, f); clearResults(); refresh(); }
    });
    list.addEventListener('dragend', () => { reordering = false; from = null; });
    list.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const f = state.files;
      if (b.dataset.remove) f.splice(+b.dataset.remove, 1);
      if (b.dataset.up) { const i = +b.dataset.up; [f[i - 1], f[i]] = [f[i], f[i - 1]]; }
      clearResults();
      if (state.view === 'files' && !f.length) { go('list'); return; }
      refresh();
      const again = b.dataset.up ? list.querySelector(`[data-up="${+b.dataset.up - 1}"]:not(:disabled)`) : null;
      if (again) again.focus({ preventScroll: true });
    });
  }
  const refresh = () => { if (state.view === 'tool') renderTool(); else if (state.view === 'files') renderFiles(); };
  $('clear').addEventListener('click', () => { state.files = []; clearResults(); renderTool(); });

  // choosing
  $('cats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    state.cat = b.dataset.cat; $('q').value = ''; state.toolId = null;
    renderList(); go('list');
  });
  for (const zone of [$('list'), $('targets'), $('actions'), $('chain')]) {
    zone.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tool]'); if (!b) return;
      if (zone === $('chain')) { state.files = state.results.map(r => r.file); clearResults(); openTool(b.dataset.tool, { from: 'files' }); return; }
      openTool(b.dataset.tool);
    });
  }
  $('back').addEventListener('click', goBack);
  $('convert').addEventListener('click', convert);
  $('options').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input')) return;
    if (e.target.closest('.ph-custom')) { e.target.blur(); return; }
    convert();
  });

  // results
  $('results').addEventListener('click', async (e) => {
    const dl = e.target.closest('[data-dl]');
    if (dl && platformSaves) { e.preventDefault(); const r = state.results[+dl.dataset.dl]; saveBlob(r.name, r.blob); return; }
    const sv = e.target.closest('[data-save]');
    if (sv && android) {
      const r = state.results[+sv.dataset.save];
      const mime = r.blob.type || 'application/octet-stream';
      if (r.savedUri) { android.openFile(r.savedUri, mime); return; }
      sv.disabled = true;
      r.savedUri = android.saveFile(r.name, mime, await blobToB64(r.blob)) || null;
      sv.disabled = false;
      if (r.savedUri) { sv.textContent = 'Open'; setStatus('Saved to Downloads › Offline Converter.'); }
      return;
    }
    const b = e.target.closest('[data-share]'); if (!b) return;
    const r = state.results[+b.dataset.share];
    if (android) {
      const mime = r.blob.type || 'application/octet-stream';
      if (r.savedUri) android.shareUri(r.savedUri, mime, r.name);
      else r.savedUri = android.shareFile(r.name, mime, await blobToB64(r.blob)) || null;
      renderResults(); return;
    }
    try { await navigator.share({ files: [r.file] }); } catch { /* cancelled */ }
  });
  $('save-all').addEventListener('click', async () => {
    const zip = new JSZip();
    const used = new Set();
    state.results.forEach(r => { let n = r.name, k = 1; while (used.has(n)) n = r.name.replace(/(\.[^.]+)?$/, ` (${++k})$1`); used.add(n); zip.file(n, r.blob); });
    saveBlob('Converted Files.zip', await zip.generateAsync({ type: 'blob' }));
  });

  // search: filters as you type; ⌘K or / jumps to it; Return opens the top result
  $('q').addEventListener('input', () => { if (state.view !== 'list') { state.toolId = null; go('list'); } renderList(); });
  $('q').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('list').querySelector('[data-tool]'); if (first) { e.preventDefault(); $('q').blur(); openTool(first.dataset.tool); } }
    else if (e.key === 'Escape') { $('q').value = ''; renderList(); $('q').blur(); }
  });
  $('q-kbd').textContent = isMac ? '⌘K' : 'Ctrl K';
  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
    if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (phone() && state.view !== 'list') { state.toolId = null; go('list'); } $('q').focus(); $('q').select(); }
    else if (e.key === '/' && !typing) { e.preventDefault(); $('q').focus(); }
    else if (e.key === 'Escape' && !typing && state.view !== 'list') goBack();
  });

  // iPhone: the search field sits under the large title, as in iOS; on a Mac it lives in the toolbar
  const searchEl = document.querySelector('.search');
  function placeSearch() {
    if (phone()) $('list-title').after(searchEl); else document.querySelector('.toolbar').appendChild(searchEl);
  }
  matchMedia('(max-width: 760px)').addEventListener('change', placeSearch);
  placeSearch();

  // the toolbar shows the title once the large title scrolls away
  function onScroll() { const y = window.scrollY; document.querySelector('.toolbar').classList.toggle('scrolled', y > 36); }
  window.addEventListener('scroll', onScroll, { passive: true });

  // history
  window.addEventListener('popstate', route);
  function route() {
    const id = location.hash.slice(1);
    if (TOOLS.some(t => t.id === id)) { openTool(id, { push: false, from: state.files.length ? 'files' : 'list' }); return; }
    if (id === 'files' && state.files.length) { state.toolId = null; clearResults(); renderFiles(); go('files', { push: false }); return; }
    state.toolId = null; renderList(); go('list', { push: false });
  }

  // install as an app
  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; $('install').hidden = false; });
  $('install').addEventListener('click', async () => { if (!installEvent) return; installEvent.prompt(); await installEvent.userChoice.catch(() => {}); installEvent = null; $('install').hidden = true; });
  window.addEventListener('appinstalled', () => { $('install').hidden = true; });

  if (touch()) { $('well-title').textContent = 'Choose Files'; $('well-sub').textContent = 'From Files, Photos or iCloud Drive. Nothing is uploaded.'; }
  $('not-supported').innerHTML = NOT_SUPPORTED.map(s => `<li>${esc(s)}</li>`).join('');

  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !android) {
    navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => { offlineReady = true; updateStatus(); }).catch(() => {});
  }

  window.ConverterApp = { state, plan, suggestions, addFiles, openTool, convert, search }; // for testing
  updateStatus();
  renderList();
  route();
  detectEngine().then(() => { renderList(); refresh(); });
})();
