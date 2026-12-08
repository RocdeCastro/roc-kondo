// Text extraction for the confidential-data scan. Text files are read directly;
// PDFs go through pdfjs; images and scanned PDF pages go through local OCR
// (tesseract.js with the bundled Portuguese model: nothing leaves the machine).
import { open, readFile, lstat } from 'node:fs/promises';
import { extname, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';

const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.html', '.htm', '.log', '.ini',
  '.cfg', '.conf', '.yaml', '.yml', '.env', '.key', '.pem', '.sql', '.rtf', '.ics', '.vcf', '.eml']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff']);
const MAX_TEXT = 2 * 1024 * 1024;   // scan the first 2 MiB of text files
const MAX_PDF = 30 * 1024 * 1024;   // skip PDFs larger than 30 MiB
const MAX_PAGES = 15;
const PDF_TIMEOUT = 15000;
const MAX_IMAGE = 15 * 1024 * 1024; // skip images larger than 15 MiB
const OCR_PDF_PAGES = 3;            // OCR only the first pages of a scanned PDF
const OCR_TIMEOUT = 45000;
const OCR_WORKERS = Math.max(1, Math.min(4, availableParallelism() - 1));
const OCR_MAX_SIDE = 2000;           // big photos are shrunk first: enough to read a document, much faster
// OCR=off in .env turns it off (for example on a very large photo folder).
export const OCR_ENABLED = !/^(off|0|false|no)$/i.test(process.env.OCR || '');

let pdfjs;
async function loadPdfjs() {
  pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs;
}

function withTimeout(promise, ms, message, onTimeout = () => {}) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { onTimeout(); reject(Error(message)); }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------- OCR ----------
let scheduler;
async function getScheduler() {
  scheduler ??= (async () => {
    const { createWorker, createScheduler } = await import('tesseract.js');
    const require = createRequire(import.meta.url);
    const langPath = dirname(require.resolve('@tesseract.js-data/por/4.0.0_best_int/por.traineddata.gz'));
    const s = createScheduler();
    for (let i = 0; i < OCR_WORKERS; i++)
      s.addWorker(await createWorker('por', 1, { langPath, gzip: true, cacheMethod: 'none' }));
    return s;
  })();
  try { return await scheduler; } catch (e) { scheduler = undefined; throw e; }
}

async function resetScheduler() {
  const s = scheduler; scheduler = undefined;
  try { await (await s)?.terminate(); } catch {}
}

// Shrinks large images before OCR (decode and resize with @napi-rs/canvas, which
// pdfjs already brings). Falls back to the original bytes if decoding fails.
async function shrink(buffer) {
  try {
    const { loadImage, createCanvas } = createRequire(import.meta.url)('@napi-rs/canvas');
    const img = await loadImage(buffer);
    const longest = Math.max(img.width, img.height);
    if (longest <= OCR_MAX_SIDE) return buffer;
    const k = OCR_MAX_SIDE / longest;
    const c = createCanvas(Math.round(img.width * k), Math.round(img.height * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toBuffer('image/png');
  } catch { return buffer; }
}

// OCR noise often doubles separators inside numbers ("111.444./777-35"). Collapse
// two or more separators between digits into the first real one, so the checks in
// sensitive.mjs still see the number (and mask it). Single separators are left alone.
export function cleanOcr(text) {
  return text.replace(/(?<=\d)[.\-\/|, ]{2,}(?=\d)/g, m => m.replace(/[ |]/g, '')[0] || ' ');
}

export async function ocrImage(image) {
  if (Buffer.isBuffer(image)) image = await shrink(image);
  const s = await getScheduler();
  const { data } = await withTimeout(s.addJob('recognize', image), OCR_TIMEOUT, 'OCR timeout', resetScheduler);
  return cleanOcr(data.text || '');
}

export async function shutdownOcr() { await resetScheduler(); }

// ---------- PDF ----------
async function pdfText(path) {
  const { getDocument } = await loadPdfjs();
  const data = new Uint8Array(await readFile(path));
  const task = getDocument({ data, isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await withTimeout(task.promise, PDF_TIMEOUT, 'PDF timeout');
    const parts = await withTimeout((async () => {
      const out = [];
      for (let p = 1; p <= Math.min(doc.numPages, MAX_PAGES); p++) {
        const content = await (await doc.getPage(p)).getTextContent();
        out.push(content.items.map(i => i.str ?? '').join(' '));
      }
      return out;
    })(), PDF_TIMEOUT, 'PDF timeout');
    const text = parts.join('\n');
    // Little or no text layer: a scanned PDF. Render the first pages and OCR them.
    if (OCR_ENABLED && text.replace(/\s/g, '').length < 40 * parts.length) {
      const ocr = [];
      for (let p = 1; p <= Math.min(doc.numPages, OCR_PDF_PAGES); p++) ocr.push(await ocrPdfPage(doc, p));
      return [text, ...ocr].join('\n');
    }
    return text;
  } finally { task.destroy().catch(() => {}); }
}

async function ocrPdfPage(doc, number) {
  const page = await doc.getPage(number);
  let viewport = page.getViewport({ scale: 2 });
  const longest = Math.max(viewport.width, viewport.height);
  if (longest > OCR_MAX_SIDE) viewport = page.getViewport({ scale: 2 * OCR_MAX_SIDE / longest });
  const { canvas, context } = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  try {
    await withTimeout(page.render({ canvasContext: context, canvas, viewport }).promise, PDF_TIMEOUT, 'PDF render timeout');
    return await ocrImage(canvas.toBuffer('image/png'));
  } finally { doc.canvasFactory.destroy({ canvas, context }); page.cleanup(); }
}

// ---------- entry points ----------
export function isScannable(name) {
  const ext = extname(name).toLowerCase();
  return ext === '.pdf' || TEXT_EXT.has(ext) || (OCR_ENABLED && IMAGE_EXT.has(ext));
}

export function isImage(name) { return IMAGE_EXT.has(extname(name).toLowerCase()); }

// Returns extracted text, or null when the file type is not scanned.
export async function extractText(path) {
  const ext = extname(path).toLowerCase();
  const stat = await lstat(path);
  if (!stat.isFile()) return null;
  if (ext === '.pdf') return stat.size > MAX_PDF ? null : await pdfText(path);
  if (IMAGE_EXT.has(ext)) {
    if (!OCR_ENABLED || stat.size > MAX_IMAGE || stat.size < 100) return null;
    return await ocrImage(await readFile(path));
  }
  if (!TEXT_EXT.has(ext)) return null;
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(MAX_TEXT, stat.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const chunk = buffer.subarray(0, bytesRead);
    if (chunk.includes(0)) return null;
    return chunk.toString('utf8');
  } finally { await handle.close(); }
}
