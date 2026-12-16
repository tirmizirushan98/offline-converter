# Offline Converter 2.0

Live at https://rushantirmizi.com/v2.0/ (landing page) and https://rushantirmizi.com/v2.0/app.html (the app).
The original app keeps running at the site root.

46 tools that run **entirely in your browser**, so files are never uploaded:

- Convert: PDF to and from Word, Excel, images and text; Markdown, web pages and photos to PDF
- OCR: scans and photos become searchable PDFs or text (Tesseract, 7 languages bundled)
- Organise: merge, split, reorder, delete and rotate pages; compare two PDFs word by word
- Edit and sign: sign with a drawn, typed or uploaded signature; edit text in place; watermarks; page numbers
- Privacy: redaction that really removes the text; remove hidden information
- Archive: PDF to PDF/A-2b
- E-books: make an EPUB from Word, Markdown, text, web pages or PDFs; EPUB to PDF or text
- Audio and video: video to MP4 or GIF, compress video, take the sound out, convert audio (ffmpeg.wasm)
- Translate Word, PDF, text and web pages with Chrome's on-device translator (Chrome 138+ on computers)
- Photos: exact-size visa and passport photos, HEIC to JPEG, compress and convert images

OCR (about 7 MB) and the audio and video tools (about 31 MB) download the first time they are used and are kept for offline use.

This repository holds the published web app only; it is deployed automatically by GitHub Pages.
Bundled libraries in `vendor/` keep their own licences: pdf-lib, pdf.js, SheetJS, mammoth, JSZip, html2pdf.js, heic2any (MIT/Apache-2.0);
tesseract.js and its language data (Apache-2.0); @ffmpeg/ffmpeg (MIT) and @ffmpeg/core (GPL-2.0-or-later, see `vendor/ffmpeg/NOTICE.txt`);
the sRGB colour profile in `pdfa.js` comes from pdfkit (MIT).
