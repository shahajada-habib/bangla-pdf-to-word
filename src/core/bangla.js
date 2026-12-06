// Turns Bengali text that is in *visual* glyph order (as drawn in a PDF)
// back into logical Unicode order.
import { REPH } from './decoder.js';

const CONS = 'কখগঘঙচছজঝঞটঠডঢণতথদধনপফবভমযরলশষসহড়ঢ়য়ৎৱৰ';
const C = `[${CONS}]়?`;
const CL = `${C}(?:্‍?${C})*`;
const PRE_BASE = new RegExp(`([িেৈ])(${CL})`, 'g');
const REPH_RE = new RegExp(`(${CL})([া-ৄেৈোৌৗঁং]*)?র্${REPH}`, 'g');
const MARKS = 'াীুূৃৄৗঁংঃ়্';

export function isMarkStart(s) {
  return !!s && MARKS.includes(s[0]);
}

export function fixVisualOrder(t, { alreadyLogical = false } = {}) {
  if (!alreadyLogical) {
    t = t.replace(new RegExp(`\\s+(?=র্${REPH})`, 'g'), '');
    t = t.replace(PRE_BASE, '$2$1');
    t = t.replace(REPH_RE, 'র্$1$2');
  }
  t = t.replace(new RegExp(REPH, 'g'), '').replace(/\uE001/g, '');
  t = t.replace(/ো/g, 'ো').replace(/ৌ/g, 'ৌ');
  t = t.replace(/ু্য/g, '্যু'); // ু্য -> ্যু
  t = t.replace(/‌/g, '');
  return t;
}

// Fraction of Bengali vowel signs that sit in an impossible place.
// High values mean the text layer is garbage and OCR is the better route.
export function brokenScore(t) {
  const signs = t.match(/[া-ৌৗ]/g);
  if (!signs || signs.length < 10) return 0;
  const bad = t.match(/(^|[^ক-হড়-য়়্ঁংৎ‍ৰৱ])[া-ৌৗ]/g);
  return (bad ? bad.length : 0) / signs.length;
}

export function hasBengali(t) {
  return /[ঀ-৿]/.test(t);
}
