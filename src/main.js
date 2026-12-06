import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { analyzePdf } from './core/pipeline.js';
import { buildDocx, blocksToText } from './core/docx.js';
import { makeOcr } from './browser/ocr.js';
import { makeImageAttacher } from './browser/images.js';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const $ = (id) => document.getElementById(id);
const bnNum = (n) => String(n).replace(/\d/g, (d) => '০১২৩৪৫৬৭৮৯'[d]);
let current = null; // { bytes, name, result, bijoyFonts, unicodeFonts }

const drop = $('drop'), fileInput = $('file');
$('pick').addEventListener('click', (e) => { e.stopPropagation(); fileInput.click(); });
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault(); drop.classList.remove('over');
  const f = [...e.dataTransfer.files].find((x) => /pdf$/i.test(x.name) || x.type === 'application/pdf');
  if (f) start(f);
});
fileInput.addEventListener('change', () => { if (fileInput.files[0]) start(fileInput.files[0]); fileInput.value = ''; });
$('again').addEventListener('click', () => { $('result').hidden = true; $('status').hidden = true; drop.hidden = false; current = null; });

const STAGES = { open: 'ফাইল খোলা হচ্ছে…', page: 'পৃষ্ঠা পড়া হচ্ছে', ocr: 'OCR চলছে (স্ক্যান করা পৃষ্ঠা)', layout: 'প্যারাগ্রাফ আর টেবিল সাজানো হচ্ছে…' };

async function start(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  current = { bytes, name: file.name.replace(/\.pdf$/i, ''), bijoyFonts: new Set(), unicodeFonts: new Set() };
  drop.hidden = true;
  $('fname').textContent = file.name;
  $('fmeta').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB`;
  await run();
}

async function run() {
  $('status').hidden = false; $('result').hidden = true;
  setProgress(0, 'open');
  const ocrMode = $('ocr').value;
  let pdfjsDoc = null;
  try {
    pdfjsDoc = await pdfjs.getDocument({ data: current.bytes.slice(0), isEvalSupported: false }).promise;
  } catch (e) {
    if (/password/i.test(e.name + e.message)) return fail('PDF-টা পাসওয়ার্ড দিয়ে লক করা। আগে লক খুলে নিন।');
    pdfjsDoc = null;
  }
  try {
    const result = await analyzePdf(current.bytes, {
      ocrMode: ocrMode === 'off' ? 'never' : ocrMode,
      ocr: pdfjsDoc && ocrMode !== 'off' ? makeOcr(pdfjsDoc, { onStatus: ocrStatus }) : null,
      images: pdfjsDoc && $('images').checked ? makeImageAttacher(pdfjsDoc, pdfjs) : null,
      bijoyFonts: current.bijoyFonts, unicodeFonts: current.unicodeFonts,
      onProgress: (p) => setProgress(p.total ? p.done / p.total : 0, p.stage, p),
    });
    current.result = result;
    setProgress(1, 'layout');
    showResult(result);
  } catch (e) {
    console.error(e);
    fail('কনভার্ট করতে সমস্যা হয়েছে: ' + (e.message || e));
  } finally {
    if (pdfjsDoc) pdfjsDoc.destroy();
  }
}

let lastP = null;
function setProgress(frac, stage, p) {
  lastP = p || lastP;
  $('barfill').style.width = `${Math.round(frac * 100)}%`;
  let s = STAGES[stage] || '';
  if ((stage === 'page' || stage === 'ocr') && p) s += ` — ${bnNum(p.done + 1)} / ${bnNum(p.total)}`;
  $('stage').textContent = s;
}
function ocrStatus(m) {
  if (m.status === 'loading language traineddata' || m.status === 'initializing tesseract') $('stage').textContent = 'OCR মডেল লোড হচ্ছে (প্রথমবার একটু সময় লাগে)…';
  else if (m.status === 'recognizing text' && lastP) $('stage').textContent = `OCR চলছে — পৃষ্ঠা ${bnNum(lastP.done + 1)} / ${bnNum(lastP.total)} (${bnNum(Math.round(m.progress * 100))}%)`;
}
function fail(msg) {
  $('stage').innerHTML = `<span style="color:var(--bad)">${msg}</span>`;
  drop.hidden = false;
}

function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function runsHtml(rs) { return rs.map((r) => (r.bold ? `<b>${esc(r.text)}</b>` : esc(r.text))).join(''); }

function showResult(res) {
  $('result').hidden = false;
  $('status').hidden = true;
  const r = res.report;
  const fonts = [...r.fonts].filter(Boolean);
  let html = `<div>${bnNum(r.pages)} পৃষ্ঠা · ${bnNum(res.blocks.length)} অংশ</div>`;
  if (fonts.length) html += `<div>ফন্ট: ${fonts.map((f) => `<span class="pill">${esc(f)}</span>`).join('')}</div>`;
  if (r.bijoy) html += `<div>বিজয় (ANSI) লেখা ইউনিকোডে রূপান্তর করা হয়েছে।</div>`;
  if (r.ocrPages.length) html += `<div>OCR করা পৃষ্ঠা: ${r.ocrPages.map(bnNum).join(', ')} — এখানে কিছু বানান ভুল থাকতে পারে, একবার দেখে নিন।</div>`;
  const missed = r.ocrWanted.filter((p) => !r.ocrPages.includes(p));
  if (missed.length) html += `<div class="warn">এই পৃষ্ঠাগুলোর লেখা ঠিকমতো পড়া যায়নি, OCR চালু করলে ভালো ফল পাবেন: ${missed.map(bnNum).join(', ')}</div>`;
  for (const w of r.warnings) html += `<div class="warn">${esc(w)}</div>`;
  $('report').innerHTML = html;

  // let the user flip a font between Bijoy and Unicode if detection guessed wrong
  const latinish = fonts.filter((f) => !/symbol|wingding|opensymbol/i.test(f));
  if (latinish.length) {
    const box = $('fontfix');
    box.hidden = false;
    box.innerHTML = `<details${missed.length ? ' open' : ''}><summary>লেখা কি এখনো ভাঙা দেখাচ্ছে?</summary><div>যে ফন্টগুলো বিজয় (SutonnyMJ ধরনের), সেগুলোতে টিক দিয়ে আবার চালান:</div>` +
      latinish.map((f) => `<label><input type="checkbox" data-font="${esc(f)}" ${r.bijoyFontNames.has(f) ? 'checked' : ''}/> ${esc(f)}</label>`).join('') +
      `<div><button class="ghost" id="rerun">আবার কনভার্ট করুন</button></div></details>`;
    $('rerun').onclick = () => {
      current.bijoyFonts = new Set(); current.unicodeFonts = new Set();
      box.querySelectorAll('input[data-font]').forEach((c) => (c.checked ? current.bijoyFonts : current.unicodeFonts).add(c.dataset.font));
      run();
    };
  }

  const out = [];
  let shown = 0;
  for (const b of res.blocks) {
    if (shown++ > 400) { out.push('<p class="more">… বাকি অংশ Word ফাইলে আছে</p>'); break; }
    const c = b.align === 'center' ? ' class="c"' : '';
    if (b.type === 'heading') out.push(`<h${b.level}${c}>${runsHtml(b.runs)}</h${b.level}>`);
    else if (b.type === 'para') out.push(`<p${c}>${runsHtml(b.runs)}</p>`);
    else if (b.type === 'bullet') out.push(`<ul><li>${runsHtml(b.runs)}</li></ul>`);
    else if (b.type === 'table') out.push('<table>' + b.rows.map((row) => '<tr>' + row.map((cell) => `<td${cell.span > 1 ? ` colspan="${cell.span}"` : ''}>${cell.lines.map(runsHtml).join('<br>')}</td>`).join('') + '</tr>').join('') + '</table>');
    else if (b.type === 'image' && b.ref?.data) out.push(`<img alt="" src="${URL.createObjectURL(new Blob([b.ref.data], { type: 'image/jpeg' }))}">`);
  }
  $('preview').innerHTML = out.join('').replace(/<\/ul><ul>/g, '');
}

$('download').addEventListener('click', async () => {
  if (!current?.result) return;
  const btn = $('download'); const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'ফাইল তৈরি হচ্ছে…';
  try {
    const blob = await buildDocx(current.result, { font: $('font').value, lineSpacing: parseFloat($('spacing').value),
      pageNumbers: $('pagenum').checked, asBlob: true, title: current.name });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${current.name}.docx`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } finally { btn.disabled = false; btn.textContent = label; }
});
$('copy').addEventListener('click', async () => {
  if (!current?.result) return;
  await navigator.clipboard.writeText(blocksToText(current.result.blocks));
  $('copy').textContent = 'কপি হয়েছে ✓'; setTimeout(() => ($('copy').textContent = 'লেখা কপি করুন'), 1800);
});
