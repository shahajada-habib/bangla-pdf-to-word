// End-to-end: PDF bytes -> document blocks.
// Text comes from our own content-stream interpreter (pdfparse.js).
// pdf.js (optional) is used only to render pages for OCR and to pull images.
import { openPdf, interpretPage } from './pdfparse.js';
import { pageToItems, buildBlocks } from './layout.js';
import { brokenScore, hasBengali } from './bangla.js';

export async function analyzePdf(bytes, { onProgress = () => {}, ocr = null, ocrMode = 'auto', images = null, bijoyFonts = null, unicodeFonts = null } = {}) {
  onProgress({ stage: 'open', done: 0, total: 1 });
  const pdfDoc = await openPdf(bytes.slice(0));
  const n = pdfDoc.getPageCount();
  const pages = [];
  const report = { pages: n, ocrPages: [], ocrWanted: [], fonts: new Set(), bijoyFontNames: new Set(), bijoy: false, warnings: [] };
  for (let i = 0; i < n; i++) {
    onProgress({ stage: 'page', done: i, total: n });
    let pm;
    try { pm = interpretPage(pdfDoc, i, { bijoyFonts, unicodeFonts }); }
    catch (e) { report.warnings.push(`পৃষ্ঠা ${i + 1}: ${e.message}`); pm = { width: 612, height: 792, glyphs: [], segs: [], images: [] }; }
    pm.pageNo = i + 1;
    for (const g of pm.glyphs) { report.fonts.add(g.font.replace(/^[A-Z]{6}\+/, '')); if (g.bijoy) { report.bijoy = true; report.bijoyFontNames.add(g.font.replace(/^[A-Z]{6}\+/, '')); } }
    if (images) { try { await images.attach(pm, i); } catch (e) { pm.images = []; } }
    pm.items = pageToItems(pm);
    const text = pm.items.filter((x) => x.kind === 'line').map((x) => x.text).join('\n');
    const visible = pm.glyphs.filter((g) => g.t.trim()).length;
    const bigImage = pm.images.some((im) => (im.x1 - im.x0) * (im.y1 - im.y0) > pm.width * pm.height * 0.25);
    const looksScanned = visible < 20 && (bigImage || pm.glyphs.length === 0);
    const bnGlyphs = pm.glyphs.filter((g) => !g.logical && /[\u0980-\u09FF\uFFFD]/.test(g.t));
    const unreliable = !pm.glyphs.some((g) => g.logical) && bnGlyphs.length > 20 && bnGlyphs.filter((g) => g.unreliable).length / bnGlyphs.length > 0.3;
    const bnCount = (text.match(/[\u0980-\u09FF]/g) || []).length;
    const fffd = (text.match(/\uFFFD/g) || []).length;
    const looksBroken = unreliable || (bnCount > 30 && fffd / bnCount > 0.004) || (hasBengali(text) && brokenScore(text) > 0.2);
    const wanted = looksScanned || looksBroken;
    if (wanted) report.ocrWanted.push(i + 1);
    const needOcr = ocrMode === 'force' || (ocrMode === 'auto' && wanted);
    if (needOcr) {
      if (ocr) {
        onProgress({ stage: 'ocr', done: i, total: n });
        try {
          const items = await ocr(i, pm);
          pm = { ...pm, items, ocr: true, images: [] };
          report.ocrPages.push(i + 1);
        } catch (e) { report.warnings.push(`পৃষ্ঠা ${i + 1}: OCR ব্যর্থ (${e.message})`); }
      }
    }
    pages.push(pm);
    if (i % 3 === 2) await new Promise((r) => setTimeout(r, 0)); // keep the UI responsive
  }
  onProgress({ stage: 'layout', done: n, total: n });
  const { blocks, body, left, right } = buildBlocks(pages);
  const first = pages[0] || { width: 612, height: 792 };
  const page = { width: first.width, height: first.height, left, right: first.width - right };
  return { pages, blocks, body, page, report };
}
