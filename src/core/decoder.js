// Builds a glyph-id -> Unicode table for a font by reading the font itself:
// 1) its cmap (reversed), 2) its GSUB rules (reversed: ligature/half/reph/
// below-base glyphs back to the letters they came from), 3) glyph names.
// The PDF's own ToUnicode map is used only as a last resort by the caller.
import * as fontkit from 'fontkit';

export const REPH = ''; // marker: this glyph is a reph (র্ drawn after the cluster)

const FULL = { ka: 'ক', kha: 'খ', ga: 'গ', gha: 'ঘ', nga: 'ঙ', cha: 'চ', chha: 'ছ', ca: 'চ', ja: 'জ', jha: 'ঝ', nya: 'ঞ',
  Ta: 'ট', Tha: 'ঠ', Da: 'ড', Dha: 'ঢ', Na: 'ণ', tta: 'ট', ttha: 'ঠ', dda: 'ড', ddha: 'ঢ', nna: 'ণ',
  ta: 'ত', tha: 'থ', da: 'দ', dha: 'ধ', na: 'ন', pa: 'প', pha: 'ফ', ba: 'ব', bha: 'ভ', ma: 'ম', ya: 'য', ra: 'র',
  la: 'ল', sha: 'শ', Sha: 'ষ', ssa: 'ষ', sa: 'স', ha: 'হ', Ra: 'ড়', rra: 'ড়', Rha: 'ঢ়', rha: 'ঢ়', Ya: 'য়', yya: 'য়',
  khanda: 'ৎ', khandata: 'ৎ', asamiba: 'ৱ', asamira: 'ৰ' };
const SHORT = { k: 'ক', kh: 'খ', g: 'গ', gh: 'ঘ', ng: 'ঙ', ch: 'চ', chh: 'ছ', j: 'জ', jh: 'ঝ', ny: 'ঞ', T: 'ট', Th: 'ঠ',
  D: 'ড', Dh: 'ঢ', N: 'ণ', t: 'ত', th: 'থ', d: 'দ', dh: 'ধ', n: 'ন', p: 'প', ph: 'ফ', b: 'ব', bh: 'ভ', m: 'ম', y: 'য',
  r: 'র', l: 'ল', sh: 'শ', Sh: 'ষ', s: 'স', h: 'হ', R: 'ড়', Rh: 'ঢ়', Y: 'য়' };
const SIGNS = { aakaar: 'া', ikaar: 'ি', iikaar: 'ী', ukaar: 'ু', uukaar: 'ূ', rikaar: 'ৃ', ekaar: 'ে', aikaar: 'ৈ',
  okaar: 'ো', aukaar: 'ৌ', hasanta: '্', virama: '্', nukta: '়', auMark: 'ৗ', aulengthmark: 'ৗ',
  chandrabindu: 'ঁ', candrabindu: 'ঁ', anusvar: 'ং', anusvara: 'ং', bisarga: 'ঃ', visarga: 'ঃ',
  aavowel: 'া', ivowel: 'ি', iivowel: 'ী', uvowel: 'ু', uuvowel: 'ূ', rvocalicvowel: 'ৃ', evowel: 'ে', aivowel: 'ৈ',
  ovowel: 'ো', auvowel: 'ৌ', aa: 'া', i: 'ি', ii: 'ী', u: 'ু', uu: 'ূ', e: 'ে', ai: 'ৈ', o: 'ো', au: 'ৌ' };
const INDEP = { a: 'অ', aa: 'আ', i: 'ই', ii: 'ঈ', u: 'উ', uu: 'ঊ', ri: 'ঋ', rvocalic: 'ঋ', e: 'এ', ai: 'ঐ', o: 'ও', au: 'ঔ',
  shunya: '০', ek: '১', dui: '২', tin: '৩', chaar: '৪', paanch: '৫', chhoi: '৬', saat: '৭', aat: '৮', noi: '৯',
  zero: '০', one: '১', two: '২', three: '৩', four: '৪', five: '৫', six: '৬', seven: '৭', eight: '৮', nine: '৯',
  takasign: '৳', rupeesign: '৳', isshar: '৺', avagraha: 'ঽ', abagraha: 'ঽ', dottedcircle: '' };
const SPECIAL = { reph: 'র্' + REPH, ra_phala: '্র', ya_phala: '্য', ba_phala: '্ব', rphf: 'র্' + REPH };

// Decode a glyph name like "bn_k_Sha", "ka_virama_ta", "kabeng", "uni0995", "rabeng_viramabeng"
export function decodeGlyphName(name) {
  if (!name || name === '.notdef') return null;
  if (name === 'space' || name === 'uni0020') return ' ';
  let m = name.match(/^uni([0-9A-F]{4})((?:_?[0-9A-F]{4})*)(\..*)?$/i);
  if (m) {
    const hex = (m[1] + m[2].replace(/_/g, '')).match(/.{4}/g);
    return hex.map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  }
  m = name.match(/^u([0-9A-F]{4,5})(\..*)?$/i);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  const postBase = /\.(pstf|blwf|vatu)$/.test(name);
  let n = name.replace(/\.(init|pstf|blwf|half|alt\d*|ss\d+|\w+)$/, '').replace(/^bn_|^bng_|^beng_/, '').replace(/beng/g, '');
  if (/reph/i.test(n) && n.split('_').length <= 2) return 'র্' + REPH;
  if (SPECIAL[n]) return SPECIAL[n];
  if (n === 'rabeng_viramabeng' || n === 'ra_virama') return 'র্' + REPH;
  if (n === 'virama_ra' || n === 'viramabeng_rabeng') return '্র';
  const toks = n.split(/[_\-]/).filter(Boolean);
  if (toks.length === 1 && INDEP[toks[0]] !== undefined && !/kaar|vowel/.test(toks[0])) return INDEP[toks[0]];
  let out = '';
  let prevCons = false;
  const explicitVirama = toks.includes('virama') || toks.includes('hasanta');
  for (const t of toks) {
    if (['half', 'haln', 'zwnj', 'zerowidthnonjoiner', 'zwj', 'init', 'pref', 'alt', 'pstf', 'blwf', 'new', 'old', 'loclBNG'].includes(t) || /^(alt|ss)\d+$/.test(t)) continue;
    if (t === 'phala' && out) continue;
    const c = FULL[t] || SHORT[t];
    if (c) {
      if (prevCons && !explicitVirama) out += '্';
      out += c; prevCons = true; continue;
    }
    if (t === 'virama' || t === 'hasanta') { out += '্'; prevCons = false; continue; }
    if (SIGNS[t] !== undefined) { out += SIGNS[t]; prevCons = false; continue; }
    return null;
  }
  if (!out) return null;
  if (postBase && /^[\u0995-\u09B9\u09DC-\u09DF]\u09CD$/.test(out)) out = '\u09CD' + out[0];
  if (/^half_|_half$|_hasanta$|\.half$/.test(name.replace(/^bn_/, '')) && !out.endsWith('্')) out += '্';
  return out;
}

function arr(x) {
  if (!x) return [];
  if (Array.isArray(x)) return x;
  if (x.toArray) return x.toArray();
  return Array.from(x);
}

function coverageGlyphs(cov) {
  if (!cov) return [];
  if (cov.version === 1 || cov.glyphs) return arr(cov.glyphs);
  const out = [];
  for (const r of arr(cov.rangeRecords)) for (let g = r.start; g <= r.end; g++) out.push(g);
  return out;
}

// Returns Map(outputGid -> {from:[inputGids], feature})
function reverseGsub(font) {
  const rev = new Map();
  const gsub = font.GSUB;
  if (!gsub) return rev;
  const lookups = arr(gsub.lookupList);
  const featOf = new Map();
  for (const f of arr(gsub.featureList)) {
    for (const li of arr(f.feature.lookupListIndexes)) if (!featOf.has(li)) featOf.set(li, f.tag);
  }
  const add = (out, from, feat) => {
    if (out == null || from.includes(out)) return;
    const prev = rev.get(out);
    // prefer the shortest / first source, but a reph feature always wins
    if (!prev || feat === 'rphf' || (prev.feature !== 'rphf' && from.length < prev.from.length)) rev.set(out, { from, feature: feat });
  };
  lookups.forEach((lk, li) => {
    const feat = featOf.get(li) || '';
    for (let st of arr(lk.subTables)) {
      let type = lk.lookupType;
      if (type === 7) { type = st.lookupType; st = st.extension; }
      if (!st) continue;
      const cov = coverageGlyphs(st.coverage);
      if (type === 1) {
        if (st.deltaGlyphID !== undefined) cov.forEach((g) => add((g + st.deltaGlyphID) & 0xffff, [g], feat));
        else { const sub = arr(st.substitute); cov.forEach((g, i) => add(sub[i], [g], feat)); }
      } else if (type === 2) {
        const seqs = arr(st.sequences);
        cov.forEach((g, i) => { const s = arr(seqs[i]); if (s.length === 1) add(s[0], [g], feat); });
      } else if (type === 4) {
        const sets = arr(st.ligatureSets);
        cov.forEach((g, i) => {
          for (const lig of arr(sets[i])) add(lig.glyph, [g, ...arr(lig.components)], feat);
        });
      }
    }
  });
  return rev;
}

export function buildGlyphDecoder(fontBytes) {
  let font;
  try { font = fontkit.create(toBuf(fontBytes)); }
  catch (e) { return null; }
  if (font.fonts) font = font.fonts[0];
  const direct = new Map();
  let unicodeCmap = false;
  try {
    unicodeCmap = arr(font.cmap ? font['cmap'].tables : []).some((t) => t.platformID === 0 || (t.platformID === 3 && (t.encodingID === 1 || t.encodingID === 10)));
  } catch (e) { unicodeCmap = false; }
  try {
    if (unicodeCmap) for (const cp of font.characterSet) {
      const g = font.glyphForCodePoint(cp);
      if (g && g.id && !direct.has(g.id)) direct.set(g.id, String.fromCodePoint(cp));
    }
  } catch (e) { /* no usable cmap */ }
  let rev = new Map();
  try { rev = reverseGsub(font); } catch (e) { rev = new Map(); }
  const cache = new Map();
  const nameOf = (gid) => { try { return font.getGlyph(gid).name; } catch (e) { return null; } };
  function resolve(gid, depth = 0) {
    if (cache.has(gid)) return cache.get(gid);
    let res = null;
    if (depth > 8) return null;
    const nm = decodeGlyphName(nameOf(gid));
    if (nm != null && /[\u0980-\u09FF]/.test(nm)) res = nm;
    if (res == null && direct.has(gid)) res = direct.get(gid);
    if (res == null && rev.has(gid)) {
      const r = rev.get(gid);
      const parts = r.from.map((g) => resolve(g, depth + 1));
      if (parts.every((p) => p != null)) {
        res = parts.join('').replace(new RegExp(REPH, 'g'), '');
        if (r.feature === 'rphf') res = 'র্' + REPH;
      }
    }
    if (res == null) res = nm;
    cache.set(gid, res);
    return res;
  }
  // Fonts without GSUB that name their reph glyph
  return {
    postscriptName: font.postscriptName,
    hasGsub: rev.size > 0,
    hasBengali: [...direct.values()].some((s) => /[ঀ-৿]/.test(s)) ||
      (font.numGlyphs < 3000 && sampleNames(font).some((n) => /^bn_|beng|bengali/i.test(n))),
    decode: resolve,
  };
}

function toBuf(u8) {
  return typeof Buffer !== 'undefined' ? Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength) : u8;
}

function sampleNames(font) {
  const out = [];
  const n = Math.min(font.numGlyphs, 600);
  for (let i = 1; i < n; i += 3) { try { out.push(font.getGlyph(i).name || ''); } catch (e) { /* ignore */ } }
  return out;
}
