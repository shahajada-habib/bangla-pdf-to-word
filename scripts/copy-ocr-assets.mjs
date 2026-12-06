// Copies the Tesseract worker, WASM core and Bengali/English models into public/tess
// so OCR works without any CDN (fully offline once the site is loaded).
import fs from 'fs';
import path from 'path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'public', 'tess');
const nm = (...p) => path.join(root, 'node_modules', ...p);
fs.mkdirSync(path.join(out, 'core'), { recursive: true });
fs.mkdirSync(path.join(out, 'lang'), { recursive: true });
fs.copyFileSync(nm('tesseract.js', 'dist', 'worker.min.js'), path.join(out, 'worker.min.js'));
for (const f of fs.readdirSync(nm('tesseract.js-core'))) {
  if (/lstm\.wasm\.js$/.test(f)) fs.copyFileSync(nm('tesseract.js-core', f), path.join(out, 'core', f));
}
for (const l of ['ben', 'eng']) {
  fs.copyFileSync(nm('@tesseract.js-data', l, '4.0.0_best_int', `${l}.traineddata.gz`), path.join(out, 'lang', `${l}.traineddata.gz`));
}
console.log('OCR assets copied to public/tess');
