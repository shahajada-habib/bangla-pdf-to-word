// Run: npm test
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, PDFName } from 'pdf-lib';
import { fixVisualOrder, brokenScore } from '../src/core/bangla.js';
import { decodeGlyphName, REPH } from '../src/core/decoder.js';
import { parseToUnicode } from '../src/core/pdfparse.js';
import { analyzePdf } from '../src/core/pipeline.js';
import { buildDocx } from '../src/core/docx.js';

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.log('  ✗', name, '\n    ', e.message); }
}
const textOf = (res) => res.blocks.map((b) => (b.runs || []).map((r) => r.text).join('')).join('\n');

console.log('visual order');
await t('pre-base i-kar', () => assert.equal(fixVisualOrder('িশক্ষা'), 'শিক্ষা'));
await t('pre-base e-kar + o-kar compose', () => assert.equal(fixVisualOrder('েকান'), 'কোন'));
await t('o-kar split around cluster', () => assert.equal(fixVisualOrder('েবাঝা'), 'বোঝা'));
await t('reph after cluster', () => assert.equal(fixVisualOrder('কম' + 'র্' + REPH), 'কর্ম'));
await t('reph + e-kar', () => assert.equal(fixVisualOrder('সম্পেক' + 'র্' + REPH), 'সম্পর্কে'));
await t('i-kar + ra-phala cluster', () => assert.equal(fixVisualOrder('িক্র'), 'ক্রি'));
await t('broken score low for good text', () => assert.ok(brokenScore('শিক্ষা মানুষের জ্ঞান চিন্তাশক্তি দক্ষতা নৈতিকতা ও মানবিক মূল্যবোধ') < 0.1));

console.log('glyph names');
await t('Likhan style conjunct', () => assert.equal(decodeGlyphName('bn_k_Sha'), 'ক্ষ'));
await t('Lohit style conjunct', () => assert.equal(decodeGlyphName('ka_virama_ssa'), 'ক্ষ'));
await t('uniXXXX', () => assert.equal(decodeGlyphName('uni0995'), 'ক'));
await t('ya-phala post-base', () => assert.equal(decodeGlyphName('yabeng_viramabeng.pstf'), '্য'));
await t('e-kar init form', () => assert.equal(decodeGlyphName('bn_ekaar_init'), 'ে'));
await t('reph', () => assert.equal(decodeGlyphName('bn_reph'), 'র্' + REPH));

console.log('ToUnicode');
await t('bfchar + bfrange', () => {
  const cm = new TextEncoder().encode('2 beginbfchar\n<01> <09950995>\n<02> <0020>\nendbfchar\n1 beginbfrange\n<10> <12> <0995>\nendbfrange');
  const m = parseToUnicode(cm);
  assert.equal(m.get(1), 'কক'); assert.equal(m.get(0x11), 'খ');
});

console.log('end to end');
await t('Bijoy (SutonnyMJ) PDF -> Unicode', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const f = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('Avgvi †mvbvi evsjv, Avwg †Zvgvi fv‡jvevwm|', { x: 60, y: 780, size: 12, font: f });
  let bytes = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1').replace('/BaseFont /Helvetica', '/BaseFont /SutonnyMJ');
  const res = await analyzePdf(new Uint8Array(Buffer.from(bytes, 'latin1')));
  assert.equal(textOf(res), 'আমার সোনার বাংলা, আমি তোমার ভালোবাসি।');
});
await t('ActualText spans win over glyph codes', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const f = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText('x', { x: 10, y: 10, size: 1, font: f }); // registers the font on the page
  const fontKey = [...page.node.Resources().lookup(PDFName.of('Font')).keys()][0].asString();
  const hex = (s) => '<FEFF' + [...s].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '>';
  const content = `BT ${fontKey} 14 Tf 50 300 Td /Span <</ActualText ${hex('শিক্ষা')}>> BDC (abc) Tj EMC ( ) Tj /Span <</ActualText ${hex('কর্ম')}>> BDC (de) Tj EMC ET`;
  const stream = doc.context.stream(content);
  page.node.set(PDFName.of('Contents'), doc.context.register(stream));
  const res = await analyzePdf(await doc.save());
  assert.equal(textOf(res), 'শিক্ষা কর্ম');
});
await t('table grid detection', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  const f = await doc.embedFont(StandardFonts.Helvetica);
  const xs = [50, 150, 300, 450], ys = [700, 680, 660, 640];
  for (const x of xs) page.drawLine({ start: { x, y: ys[0] }, end: { x, y: ys[3] }, thickness: 0.5 });
  for (const y of ys) page.drawLine({ start: { x: xs[0], y }, end: { x: xs[3], y }, thickness: 0.5 });
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) page.drawText(`r${r}c${c}`, { x: xs[c] + 4, y: ys[r] - 15, size: 10, font: f });
  const res = await analyzePdf(await doc.save());
  const tb = res.blocks.find((b) => b.type === 'table');
  assert.ok(tb, 'no table found');
  assert.equal(tb.rows.length, 3); assert.equal(tb.rows[0].length, 3);
  assert.equal(tb.rows[2][1].lines[0][0].text, 'r2c1');
  const buf = await buildDocx(res, {});
  assert.ok(buf.length > 2000);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
