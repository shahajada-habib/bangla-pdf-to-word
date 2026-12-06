// OCR for scanned / unreadable pages: render with pdf.js, read with Tesseract (ben+eng).
// All model files are served from this site (public/tess), nothing is uploaded.
import { createWorker, PSM } from 'tesseract.js';

const BASE = import.meta.env.BASE_URL || './';
let workerPromise = null;

function getWorker(onStatus) {
  if (!workerPromise) {
    workerPromise = createWorker(['ben', 'eng'], 1, {
      workerPath: `${BASE}tess/worker.min.js`,
      corePath: `${BASE}tess/core`,
      langPath: `${BASE}tess/lang`,
      gzip: true,
      logger: (m) => onStatus && onStatus(m),
    }).then(async (w) => {
      await w.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: '1' });
      return w;
    });
  }
  return workerPromise;
}

export async function terminateOcr() {
  if (workerPromise) { const w = await workerPromise; await w.terminate(); workerPromise = null; }
}

export function makeOcr(pdfjsDoc, { scale = 3, onStatus } = {}) {
  return async (pageIndex, pm) => {
    const page = await pdfjsDoc.getPage(pageIndex + 1);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const worker = await getWorker(onStatus);
    const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
    const items = [];
    const k = 1 / scale;
    let paraId = 0;
    for (const b of data.blocks || []) {
      for (const p of b.paragraphs || []) {
        paraId++;
        for (const l of p.lines || []) {
          let text = (l.words || []).map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
          text = fixOcrPunct(text);
          if (/^\[(?=[\u0980-\u09FF])/.test(text)) {
            text = text.slice(1);
            const prev = items[items.length - 1];
            if (prev && !/[।?.!:]$/.test(prev.text)) { prev.text += '।'; prev.runs[0].text += '।'; }
          }
          if (!text) continue;
          // drop noise read from pictures/ornaments: low confidence or tiny junk
          const conf = l.confidence ?? 100;
          if (conf < 45 || (text.replace(/\s/g, '').length < 4 && conf < 75)) continue;
          const h = (l.rowAttributes?.rowHeight || (l.bbox.y1 - l.bbox.y0)) * k;
          const size = Math.max(6, Math.round(h * 0.72 * 2) / 2);
          const bulletM = text.match(/^([•●▪■◦○►▶➢➤✓✔❖◆♦*«»])\s+/);
          items.push({
            kind: 'line', runs: [{ text: bulletM ? text.slice(bulletM[0].length) : text, bold: false }],
            text: bulletM ? text.slice(bulletM[0].length) : text, size, bullet: !!bulletM, bold: false,
            x0: l.bbox.x0 * k, x1: l.bbox.x1 * k, y: (l.baseline?.y0 ?? l.bbox.y1) * k, ocrPara: `${pageIndex}:${paraId}`,
          });
        }
      }
    }
    canvas.width = canvas.height = 0;
    page.cleanup();
    items.sort((a, b) => a.y - b.y);
    // normalise OCR sizes: snap to the most common size so body text is uniform
    const counts = new Map();
    for (const it of items) counts.set(it.size, (counts.get(it.size) || 0) + it.text.length);
    const body = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 12;
    for (const it of items) if (Math.abs(it.size - body) < body * 0.2) it.size = body;
    return items;
  };
}

// Tesseract often reads the Bengali full stop (দাঁড়ি) as ! | [ or '
export function fixOcrPunct(t) {
  return t
    .replace(/([\u0980-\u09FF])\s*[!|\]]\s*(?=[\u0980-\u09FF]|$)/g, '$1। ')
    .replace(/([\u0980-\u09FF])\s+\[(?=[\u0980-\u09FF])/g, '$1। ')
    .replace(/([\u0980-\u09FF])'(?=[\u0980-\u09FF])/g, '$1। ')
    .replace(/।(?=[\u0980-\u09FF])/g, '। ')
    .replace(/\s+$/, '');
}
