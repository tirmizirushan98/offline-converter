// Catalogue of every conversion the app knows about.
//   from     : accepted input extensions
//   engine   : true if the desktop engine (Python + LibreOffice) implements it
//   browser  : 'good' | 'basic' | null  — quality of the in-browser fallback
//              (the in-browser version also works on phones / tablets)
//   browserFrom: optional narrower list of inputs the browser version can read
//   multi    : true if all selected files are combined into one output
//   options  : extra fields shown under "Options" (select choices: 'value' or ['value', 'label'])
const WORD = ['docx', 'doc', 'odt', 'rtf'];
const EXCEL = ['xlsx', 'xls', 'ods', 'csv'];
const PPT = ['pptx', 'ppt', 'odp'];
const IMG = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];
const IMG_EXTRA = ['heic', 'heif', 'tif', 'tiff'];
const VIDEO = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp', 'wmv', 'flv', 'mpg', 'mpeg', 'ogv', 'ts'];
const AUDIO = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff', 'aif', 'amr'];
const AUDIO_OUT = { id: 'format', label: 'Save as', type: 'select', choices: [['mp3', 'MP3, plays everywhere'], ['m4a', 'M4A (AAC), Apple devices'], ['wav', 'WAV, uncompressed'], ['flac', 'FLAC, lossless'], ['ogg', 'OGG Vorbis']] };
const BITRATE = { id: 'bitrate', label: 'Quality', type: 'select', choices: [['192', 'High, 192 kbps'], ['320', 'Best, 320 kbps'], ['128', 'Smaller, 128 kbps']] };
const MEDIA_NOTE = 'Runs on this device. The first use downloads the audio and video tools (about 31 MB) once. Long videos take a while, especially on phones.';

const PDF_PASSWORD = { id: 'password', label: 'Current PDF password (only if it has one)', type: 'password' };
const DPI = { id: 'dpi', label: 'Resolution', type: 'select',
  choices: [['150', '150 DPI, good for screens'], ['96', '96 DPI, smallest files'], ['200', '200 DPI'], ['300', '300 DPI, for printing']] };
// iPhone photos: the in-browser tools decode HEIC themselves (bundled decoder)
const IMG_BROWSER = [...IMG, 'heic', 'heif'];

const TOOLS = [
  // ---- Office -> PDF
  { id: 'word-to-pdf', group: 'Convert to PDF', label: 'Word → PDF', to: 'pdf', from: [...WORD, 'txt'], engine: true, browser: 'basic', browserFrom: ['docx', 'txt'],
    note: 'In-browser version keeps text, headings, lists, tables and images but not exact page layout.' },
  { id: 'excel-to-pdf', group: 'Convert to PDF', label: 'Excel → PDF', to: 'pdf', from: EXCEL, engine: true, browser: 'basic',
    note: 'In-browser version prints cell values as plain tables (no colours/charts).' },
  { id: 'ppt-to-pdf', group: 'Convert to PDF', label: 'PowerPoint → PDF', to: 'pdf', from: PPT, engine: true, browser: null },
  { id: 'html-to-pdf', group: 'Convert to PDF', label: 'Web page (HTML) → PDF', to: 'pdf', from: ['html', 'htm'], engine: true, browser: 'basic' },
  { id: 'txt-to-pdf', group: 'Convert to PDF', label: 'Text → PDF', to: 'pdf', from: ['txt'], engine: false, browser: 'good' },
  { id: 'md-to-pdf', group: 'Convert to PDF', label: 'Markdown → PDF', to: 'pdf', from: ['md', 'markdown'], engine: false, browser: 'good',
    note: 'Headings, lists, bold, italics, links, quotes and code blocks are formatted. Pages are pictures, so the text can\'t be selected.' },
  { id: 'images-to-pdf', group: 'Convert to PDF', label: 'Images → PDF', to: 'pdf', from: [...IMG, ...IMG_EXTRA], engine: true, browser: 'good', browserFrom: IMG_BROWSER, multi: true,
    options: [{ id: 'page', label: 'Page size', type: 'select', choices: [['fit', 'Same size as each image'], ['a4', 'A4'], ['letter', 'US Letter']] },
      { id: 'margin', label: 'Margin', type: 'select', choices: [['0', 'None'], ['18', 'Small'], ['36', 'Medium'], ['72', 'Large']] }],
    note: 'All selected images become pages of one PDF, in the order shown.' },

  // ---- PDF -> other
  { id: 'pdf-to-word', group: 'Convert from PDF', label: 'PDF → Word', to: 'docx', from: ['pdf'], engine: true, browser: 'good',
    options: [{ id: 'layout', label: 'What matters most', type: 'select', choices: [['edit', 'Editable text, tables and pictures'], ['look', 'Exact look (each page is a picture)']] }, PDF_PASSWORD],
    note: 'Fonts, sizes, bold and italic, headings, lists, tables, pictures and page breaks are rebuilt as real Word content. Text colours and complex layouts may need a touch-up. Scanned pages come through as pictures.' },
  { id: 'pdf-to-excel', group: 'Convert from PDF', label: 'PDF → Excel', to: 'xlsx', from: ['pdf'], engine: true, browser: 'basic', options: [PDF_PASSWORD],
    note: 'Works best on PDFs with real (not scanned) tables. In-browser version guesses columns from text positions.' },
  { id: 'pdf-to-ppt', group: 'Convert from PDF', label: 'PDF → PowerPoint', to: 'pptx', from: ['pdf'], engine: true, browser: null, options: [PDF_PASSWORD],
    note: 'Each page becomes a slide (as a picture), like most online converters do.' },
  { id: 'pdf-to-jpg', group: 'Convert from PDF', label: 'PDF → JPG images', to: 'jpg', from: ['pdf'], engine: true, browser: 'good',
    options: [DPI, PDF_PASSWORD] },
  { id: 'pdf-to-png', group: 'Convert from PDF', label: 'PDF → PNG images', to: 'png', from: ['pdf'], engine: true, browser: 'good',
    options: [DPI, PDF_PASSWORD] },
  { id: 'pdf-to-webp', group: 'Convert from PDF', label: 'PDF → WebP images', to: 'webp', from: ['pdf'], engine: false, browser: 'good', options: [DPI, PDF_PASSWORD],
    note: 'WebP files are smaller than JPG at the same quality and open in every current browser.' },
  { id: 'ocr-pdf', group: 'Convert from PDF', notCopy: true, label: 'OCR: make scans searchable', to: 'pdf', from: ['pdf', ...IMG, ...IMG_EXTRA], engine: false, browser: 'good', browserFrom: ['pdf', ...IMG_BROWSER],
    options: [{ id: 'lang', label: 'Language of the text', type: 'select', choices: [['eng', 'English'], ['fra', 'French'], ['deu', 'German'], ['spa', 'Spanish'], ['ita', 'Italian'], ['por', 'Portuguese'], ['nld', 'Dutch']] },
      { id: 'output', label: 'Save as', type: 'select', choices: [['pdf', 'Searchable PDF'], ['txt', 'Text file']] },
      { id: 'redo', label: 'Pages that already have text', type: 'select', choices: [['skip', 'Leave as they are'], ['all', 'Read them again']] }, PDF_PASSWORD],
    note: 'Reads the words in scans and photos and adds them as invisible text, so you can search, select and copy. The pages look exactly the same. The first use downloads the text reader (about 7 MB) once.' },
  { id: 'pdf-to-text', group: 'Convert from PDF', label: 'PDF → Text', to: 'txt', from: ['pdf'], engine: true, browser: 'good', options: [PDF_PASSWORD] },

  // ---- Organise / optimise PDF
  { id: 'merge-pdf', group: 'Organise PDF', label: 'Merge PDFs into one', to: 'pdf', from: ['pdf'], engine: false, browser: 'good', multi: true, minFiles: 2,
    note: 'Pages are joined in the order the files are listed. Drag files to reorder them.' },
  { id: 'split-pdf', group: 'Organise PDF', label: 'Split PDF', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    options: [{ id: 'ranges', label: 'Page ranges, e.g. 1-3, 5, 8-10 (blank = every page separately)', type: 'text' }] },
  { id: 'extract-pages', group: 'Organise PDF', label: 'Extract / reorder pages', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    options: [{ id: 'pages', label: 'Pages to keep, in order, e.g. 3, 1-2, 5', type: 'text' }] },
  { id: 'delete-pages', group: 'Organise PDF', label: 'Delete pages', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    options: [{ id: 'pages', label: 'Pages to delete, e.g. 2, 5-7', type: 'text' }] },
  { id: 'compare-pdf', group: 'Organise PDF', label: 'Compare PDFs', to: 'pdf', from: ['pdf'], engine: false, browser: 'good', multi: true, minFiles: 2, maxFiles: 2, needText: 'Add the changed version as a second PDF.',
    options: [{ id: 'pages', label: 'Pages in the report', type: 'select', choices: [['all', 'Every page'], ['changed', 'Only pages with changes']] }, PDF_PASSWORD],
    note: 'Add the original first, then the changed version. You get a report with every change listed, and the pages side by side with removed words in red and added words in green.' },
  { id: 'rotate-pdf', group: 'Organise PDF', label: 'Rotate PDF', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    options: [{ id: 'angle', label: 'Rotate every page', type: 'select', choices: [['90', '90° clockwise'], ['180', '180° (upside down)'], ['270', '90° anticlockwise']] }] },
  { id: 'pdf-to-pdfa', group: 'Optimise PDF', label: 'PDF → PDF/A (archive)', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    options: [{ id: 'dpi', label: 'Picture quality', type: 'select', choices: [['200', '200 DPI, balanced'], ['300', '300 DPI, for printing'], ['150', '150 DPI, smaller file']] }, PDF_PASSWORD],
    note: 'Makes a PDF/A-2b file, the format courts, governments and libraries ask for when keeping documents for years. Each page is stored as a picture in a fixed colour space, and the text stays searchable.' },
  { id: 'compress-pdf', group: 'Optimise PDF', label: 'Compress PDF', to: 'pdf', from: ['pdf'], engine: true, browser: 'basic',
    options: [{ id: 'level', label: 'How much to shrink', type: 'select', choices: [['medium', 'Medium, balanced'], ['low', 'A little, best quality'], ['high', 'As much as possible']] }, PDF_PASSWORD],
    note: 'In-browser version turns every page into a picture (text no longer selectable). The desktop engine keeps text and only shrinks images.' },
  { id: 'watermark-pdf', group: 'Edit PDF', label: 'Add watermark', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    options: [{ id: 'text', label: 'Watermark text', type: 'text', value: 'CONFIDENTIAL' }] },
  { id: 'page-numbers', group: 'Edit PDF', label: 'Add page numbers', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    options: [{ id: 'style', label: 'Format', type: 'select', choices: [['n-of', '1 / 10'], ['n', '1'], ['page-n', 'Page 1 of 10']] },
      { id: 'position', label: 'Position', type: 'select', choices: [['bottom-center', 'Bottom centre'], ['bottom-right', 'Bottom right'], ['top-right', 'Top right']] }] },
  { id: 'edit-pdf', group: 'Edit PDF', label: 'Edit PDF text', to: 'pdf', from: ['pdf'], engine: false, browser: 'good', editor: 'edit', maxFiles: 1,
    note: 'Click a line to change it; it keeps its size, style and colour. Best for small fixes like names, dates and numbers. For scans, run OCR first.' },
  { id: 'sign-pdf', group: 'Edit PDF', label: 'Sign PDF', to: 'pdf', from: ['pdf'], engine: false, browser: 'good', editor: 'sign', maxFiles: 1, featured: true,
    note: 'Adds a picture of your signature, like signing on paper. It is not a certificate-based digital signature.' },
  { id: 'redact-pdf', group: 'PDF security', label: 'Redact PDF', to: 'pdf', from: ['pdf'], engine: false, browser: 'good', editor: 'redact', maxFiles: 1,
    note: 'Pages you mark are rebuilt as pictures with the hidden parts gone for good. The other words on those pages stay searchable.' },
  { id: 'remove-metadata', group: 'PDF security', label: 'Remove hidden info', to: 'pdf', from: ['pdf'], engine: false, browser: 'good',
    note: 'Clears the author, title, subject, keywords, creating app and dates stored inside the PDF. The pages are not changed.' },
  { id: 'protect-pdf', group: 'PDF security', label: 'Protect PDF with password', to: 'pdf', from: ['pdf'], engine: true, browser: null,
    options: [{ id: 'new_password', label: 'New password', type: 'password' }] },
  { id: 'unlock-pdf', group: 'PDF security', label: 'Remove PDF password', to: 'pdf', from: ['pdf'], engine: true, browser: null,
    options: [PDF_PASSWORD], note: 'You must know the current password.' },

  // ---- Office <-> Office
  { id: 'word-to-excel', group: 'Office formats', label: 'Word → Excel (tables)', to: 'xlsx', from: WORD, engine: true, browser: 'basic', browserFrom: ['docx'],
    note: 'Each table in the document becomes a sheet. Without tables, each paragraph becomes a row.' },
  { id: 'word-to-txt', group: 'Office formats', label: 'Word → Text', to: 'txt', from: WORD, engine: true, browser: 'good', browserFrom: ['docx'] },
  { id: 'word-to-html', group: 'Office formats', label: 'Word → Web page (HTML)', to: 'html', from: ['docx'], engine: false, browser: 'good' },
  { id: 'to-docx', group: 'Office formats', label: 'Convert to Word (.docx)', to: 'docx', from: ['doc', 'odt', 'rtf', 'txt', 'html', 'htm'], engine: true, browser: null },
  { id: 'to-odt', group: 'Office formats', label: 'Convert to OpenDocument Text (.odt)', to: 'odt', from: ['docx', 'doc', 'rtf'], engine: true, browser: null },
  { id: 'to-xlsx', group: 'Office formats', label: 'Convert to Excel (.xlsx)', to: 'xlsx', from: ['xls', 'ods', 'csv'], engine: true, browser: 'good',
    note: 'In-browser version keeps values and formulas but not cell styling.' },
  { id: 'excel-to-csv', group: 'Office formats', label: 'Excel → CSV', to: 'csv', from: ['xlsx', 'xls', 'ods'], engine: false, browser: 'good',
    note: 'One CSV per sheet (zipped if there are several sheets).' },
  { id: 'to-ods', group: 'Office formats', label: 'Convert to OpenDocument Sheet (.ods)', to: 'ods', from: ['xlsx', 'xls', 'csv'], engine: true, browser: null },
  { id: 'to-pptx', group: 'Office formats', label: 'Convert to PowerPoint (.pptx)', to: 'pptx', from: ['ppt', 'odp'], engine: true, browser: null },
  { id: 'to-odp', group: 'Office formats', label: 'Convert to OpenDocument Slides (.odp)', to: 'odp', from: ['pptx', 'ppt'], engine: true, browser: null },
  { id: 'office-to-jpg', group: 'Office formats', label: 'Slides / pages → JPG images', to: 'jpg', from: [...PPT, ...WORD], engine: true, browser: null },

  // ---- Translation (Chrome's built-in, on-device translator)
  { id: 'translate', group: 'Office formats', notCopy: true, label: 'Translate a document', to: 'docx', from: ['docx', 'pdf', 'txt', 'md', 'markdown', 'html', 'htm'], engine: false, browser: 'good',
    needsApi: 'Translator', needsReason: 'Needs the translator built into Chrome on a computer (version 138 or newer)',
    options: [{ id: 'target', label: 'Translate into', type: 'select', choices: [['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['pl', 'Polish'], ['tr', 'Turkish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['bn', 'Bengali'], ['ur', 'Urdu'], ['zh', 'Chinese (Simplified)'], ['ja', 'Japanese'], ['ko', 'Korean'], ['vi', 'Vietnamese'], ['th', 'Thai'], ['id', 'Indonesian']] },
      { id: 'source', label: 'From', type: 'select', choices: [['auto', 'Detect the language'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['pl', 'Polish'], ['tr', 'Turkish'], ['ru', 'Russian'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['ur', 'Urdu'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean']] }],
    note: 'Uses the translator built into Chrome, which runs on this computer: your text is not sent anywhere. Chrome downloads each language once, then it works offline. Word files keep their headings, lists and tables; PDFs come back as Word files.' },

  // ---- Audio and video
  { id: 'video-to-mp4', group: 'Audio & video', label: 'Convert video to MP4', to: 'mp4', from: VIDEO, engine: false, browser: 'good',
    options: [{ id: 'quality', label: 'Quality', type: 'select', choices: [['medium', 'Balanced'], ['high', 'High (bigger file)'], ['small', 'Smaller file']] }], note: MEDIA_NOTE },
  { id: 'compress-video', group: 'Audio & video', label: 'Compress video', to: 'mp4', from: VIDEO, engine: false, browser: 'good',
    options: [{ id: 'size', label: 'Largest size', type: 'select', choices: [['720', '720p, good for sharing'], ['1080', '1080p, keeps detail'], ['480', '480p, smallest']] },
      { id: 'level', label: 'How much to shrink', type: 'select', choices: [['medium', 'Medium, balanced'], ['low', 'A little, best quality'], ['high', 'As much as possible']] }], note: MEDIA_NOTE },
  { id: 'video-to-gif', group: 'Audio & video', label: 'Video → GIF', to: 'gif', from: VIDEO, engine: false, browser: 'good',
    options: [{ id: 'length', label: 'Length', type: 'select', choices: [['10', 'First 10 seconds'], ['5', 'First 5 seconds'], ['30', 'First 30 seconds'], ['all', 'Whole video']] },
      { id: 'width', label: 'Width', type: 'select', choices: [['480', '480 px'], ['320', '320 px, smaller'], ['720', '720 px, sharper']] },
      { id: 'fps', label: 'Smoothness', type: 'select', choices: [['12', '12 frames a second'], ['15', '15 frames a second'], ['8', '8 frames a second, smaller']] }], note: MEDIA_NOTE },
  { id: 'extract-audio', group: 'Audio & video', label: 'Take sound out of a video', to: 'mp3', from: VIDEO, engine: false, browser: 'good', options: [AUDIO_OUT, BITRATE], note: MEDIA_NOTE },
  { id: 'convert-audio', group: 'Audio & video', label: 'Convert audio', to: 'mp3', from: AUDIO, engine: false, browser: 'good', options: [AUDIO_OUT, BITRATE], note: MEDIA_NOTE },

  // ---- E-books
  { id: 'to-epub', group: 'E-books', label: 'Make an e-book (EPUB)', to: 'epub', from: ['docx', 'md', 'markdown', 'txt', 'html', 'htm', 'pdf'], engine: false, browser: 'good',
    options: [{ id: 'title', label: 'Title (blank = from the document)', type: 'text' }, { id: 'author', label: 'Author', type: 'text' }],
    note: 'Chapters are made from the main headings. Works in Apple Books, Google Play Books, Kobo, and on Kindle through Send to Kindle.' },
  { id: 'epub-to-pdf', group: 'E-books', label: 'EPUB → PDF', to: 'pdf', from: ['epub'], engine: false, browser: 'good',
    options: [{ id: 'page', label: 'Page size', type: 'select', choices: [['a5', 'A5, like a paperback'], ['a4', 'A4'], ['letter', 'US Letter']] }],
    note: 'Laid out like a book, with real, selectable text and pictures. Copy-protected (DRM) books can\'t be converted.' },
  { id: 'epub-to-txt', group: 'E-books', label: 'EPUB → Text', to: 'txt', from: ['epub'], engine: false, browser: 'good' },

  // ---- Images
  { id: 'photo-resize', group: 'Image tools', label: 'Visa & passport photo', to: 'jpg', from: [...IMG, ...IMG_EXTRA], engine: false, browser: 'good',
    browserFrom: IMG_BROWSER, editor: 'photo', maxFiles: 1, featured: true,
    note: 'Presets follow commonly published rules. Always double-check the official website. The app can\'t judge background, lighting or expression.' },
  { id: 'compress-images', group: 'Image tools', label: 'Compress images', to: 'jpg', from: [...IMG, ...IMG_EXTRA], engine: false, browser: 'good', browserFrom: IMG_BROWSER,
    options: [{ id: 'quality', label: 'Quality', type: 'select', choices: [['0.8', 'High (smaller file)'], ['0.65', 'Medium (much smaller)'], ['0.5', 'Low (smallest)']] },
      { id: 'maxside', label: 'Longest side', type: 'select', choices: [['0', 'Keep the size'], ['2560', 'At most 2560 px'], ['1920', 'At most 1920 px'], ['1280', 'At most 1280 px']] },
      { id: 'format', label: 'Save as', type: 'select', choices: [['same', 'Same type as each file'], ['jpg', 'JPG'], ['webp', 'WebP']] }],
    note: 'PNG and GIF files are saved as JPG unless you pick WebP. A file that would come out bigger is kept as it is.' },
  { id: 'to-jpg', group: 'Images', label: 'Convert to JPG', to: 'jpg', from: [...IMG, ...IMG_EXTRA].filter(e => e !== 'jpg' && e !== 'jpeg'), engine: true, browser: 'good', browserFrom: IMG_BROWSER },
  { id: 'to-png', group: 'Images', label: 'Convert to PNG', to: 'png', from: [...IMG, ...IMG_EXTRA].filter(e => e !== 'png'), engine: true, browser: 'good', browserFrom: IMG_BROWSER },
  { id: 'to-webp', group: 'Images', label: 'Convert to WebP', to: 'webp', from: [...IMG, ...IMG_EXTRA].filter(e => e !== 'webp'), engine: true, browser: 'good', browserFrom: IMG_BROWSER },
  { id: 'to-tiff', group: 'Images', label: 'Convert to TIFF', to: 'tiff', from: [...IMG, 'heic', 'heif'], engine: true, browser: null },
  { id: 'to-bmp', group: 'Images', label: 'Convert to BMP', to: 'bmp', from: [...IMG, ...IMG_EXTRA].filter(e => e !== 'bmp'), engine: true, browser: null },
  { id: 'to-gif', group: 'Images', label: 'Convert to GIF', to: 'gif', from: [...IMG, ...IMG_EXTRA].filter(e => e !== 'gif'), engine: true, browser: null },
];

// Things online converters offer that this app deliberately does NOT fake.
const NOT_SUPPORTED = [
  'Certificate-based digital signatures (Sign PDF adds a picture of your signature)',
  'Kindle-only formats such as MOBI and AZW3. Send an EPUB to your Kindle instead',
  'Copy-protected (DRM) e-books, audio or video',
  'PowerPoint conversion and PDF passwords in the browser. The desktop app does these',
];

if (typeof module !== 'undefined') module.exports = { TOOLS, NOT_SUPPORTED };
