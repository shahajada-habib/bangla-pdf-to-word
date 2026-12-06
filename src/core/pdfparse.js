// Minimal PDF content-stream interpreter built on pdf-lib objects.
// We parse text ourselves (instead of using pdf.js text) because we need
// the raw glyph codes, the font program and /ActualText spans.
import {
  PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFStream, PDFRef, PDFNumber,
  PDFString, PDFHexString, decodePDFRawStream,
} from 'pdf-lib';
import { buildGlyphDecoder, REPH } from './decoder.js';

// ---------- helpers ---------------------------------------------------------
const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

const CP1252 = { 0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š',
  0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜',
  0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ' };
const cp1252 = (c) => CP1252[c] || String.fromCharCode(c);

export const isBijoyFontName = (name) => /(MJ|OMJ|EMJ|Bijoy|ANSI)$/i.test(
  String(name || '').replace(/^[A-Z]{6}\+/, '').replace(/[-,]?(Bold|Italic|BoldItalic|Regular|Normal)$/i, ''));

function look(ctx, o) { return o instanceof PDFRef ? ctx.lookup(o) : o; }
function num(o) { return o instanceof PDFNumber ? o.asNumber() : typeof o === 'number' ? o : 0; }
function nameStr(o) {
  if (!o) return '';
  const s = o.asString ? o.asString() : String(o);
  return s.replace(/^\//, '').replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
function streamBytes(s) {
  try {
    if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
    if (s instanceof PDFStream && s.getContents) return s.getContents();
  } catch (e) { /* unsupported filter */ }
  return null;
}
function pdfStringBytes(o) {
  if (o instanceof PDFHexString) { const h = o.asString().replace(/\s/g, ''); const b = new Uint8Array(h.length >> 1); for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(2 * i, 2), 16); return b; }
  if (o instanceof PDFString) return o.asBytes ? o.asBytes() : new TextEncoder().encode(o.asString());
  return null;
}
function textString(bytes) {
  if (!bytes) return null;
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let s = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return s;
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes.subarray(3));
  return Array.from(bytes, (b) => String.fromCharCode(b)).join('');
}

// ---------- ToUnicode CMap ----------------------------------------------------
function parseHex(h) { return parseInt(h, 16); }
function hexToStr(h) {
  let s = '';
  for (let i = 0; i + 3 < h.length + 0; i += 4) s += String.fromCharCode(parseInt(h.substr(i, 4), 16));
  if (h.length === 2) s = String.fromCharCode(parseInt(h, 16));
  return s;
}
export function parseToUnicode(bytes) {
  const map = new Map();
  if (!bytes) return map;
  const txt = Array.from(bytes, (b) => String.fromCharCode(b)).join('');
  for (const block of txt.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) map.set(parseHex(m[1]), hexToStr(m[2]));
  }
  for (const block of txt.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<[0-9A-Fa-f]*>|\[[^\]]*\])/g)) {
      const lo = parseHex(m[1]), hi = parseHex(m[2]);
      if (hi - lo > 65535) continue;
      if (m[3][0] === '[') {
        const items = [...m[3].matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => hexToStr(x[1]));
        for (let c = lo; c <= hi; c++) if (items[c - lo] !== undefined) map.set(c, items[c - lo]);
      } else {
        const base = m[3].slice(1, -1);
        const prefix = hexToStr(base.slice(0, -4));
        const last = parseHex(base.slice(-4) || base);
        for (let c = lo; c <= hi; c++) map.set(c, prefix + String.fromCharCode(last + (c - lo)));
      }
    }
  }
  return map;
}

// ---------- fonts -------------------------------------------------------------
const fontCache = new WeakMap();
function loadFont(ctx, ref, opts = {}) {
  const dict = look(ctx, ref);
  if (!(dict instanceof PDFDict)) return null;
  if (!fontCache.has(ctx)) fontCache.set(ctx, new Map());
  const cache = fontCache.get(ctx);
  const cacheObj = dict; // dict objects are unique per document (PDFRef instances are pooled globally)
  if (cache.has(cacheObj)) return cache.get(cacheObj);
  const subtype = nameStr(dict.get(PDFName.of('Subtype')));
  const name = nameStr(dict.get(PDFName.of('BaseFont'))) || nameStr(dict.get(PDFName.of('Name'))) || 'Type3';
  const f = { name, subtype, type0: subtype === 'Type0', widths: new Map(), dw: 1000, fm: [0.001, 0, 0, 0.001, 0, 0],
    toUnicode: null, cidToGid: null, program: null, flags: 0, weight: 400, decoder: undefined, simpleCmap: null };
  f.toUnicode = parseToUnicode(streamBytes(look(ctx, dict.get(PDFName.of('ToUnicode')))));
  let fdHost = dict;
  if (f.type0) {
    const desc = look(ctx, dict.get(PDFName.of('DescendantFonts')));
    const d0 = desc instanceof PDFArray ? look(ctx, desc.get(0)) : null;
    if (d0 instanceof PDFDict) {
      fdHost = d0;
      f.dw = d0.get(PDFName.of('DW')) ? num(look(ctx, d0.get(PDFName.of('DW')))) : 1000;
      const W = look(ctx, d0.get(PDFName.of('W')));
      if (W instanceof PDFArray) {
        const a = W.asArray().map((x) => look(ctx, x));
        for (let i = 0; i < a.length;) {
          const c = num(a[i]);
          if (a[i + 1] instanceof PDFArray) {
            a[i + 1].asArray().forEach((w, k) => f.widths.set(c + k, num(look(ctx, w))));
            i += 2;
          } else { const c2 = num(a[i + 1]), w = num(a[i + 2]); for (let k = c; k <= c2 && k - c < 65536; k++) f.widths.set(k, w); i += 3; }
        }
      }
      const map = look(ctx, d0.get(PDFName.of('CIDToGIDMap')));
      if (map && !(map instanceof PDFName)) {
        const raw = streamBytes(map);
        if (raw) { f.cidToGid = new Uint16Array(raw.length >> 1); for (let i = 0; i < f.cidToGid.length; i++) f.cidToGid[i] = (raw[2 * i] << 8) | raw[2 * i + 1]; }
      }
    }
  } else {
    const first = num(look(ctx, dict.get(PDFName.of('FirstChar'))));
    const W = look(ctx, dict.get(PDFName.of('Widths')));
    if (W instanceof PDFArray) W.asArray().forEach((w, k) => f.widths.set(first + k, num(look(ctx, w))));
    if (subtype === 'Type3') {
      const fm = look(ctx, dict.get(PDFName.of('FontMatrix')));
      if (fm instanceof PDFArray) f.fm = fm.asArray().map((x) => num(look(ctx, x)));
    }
    f.dw = 0;
  }
  const fd = look(ctx, fdHost.get(PDFName.of('FontDescriptor')));
  if (fd instanceof PDFDict) {
    f.flags = num(look(ctx, fd.get(PDFName.of('Flags'))));
    f.weight = num(look(ctx, fd.get(PDFName.of('FontWeight')))) || 400;
    const mw = look(ctx, fd.get(PDFName.of('MissingWidth')));
    if (mw && !f.type0) f.dw = num(mw);
    for (const k of ['FontFile2', 'FontFile3', 'FontFile']) {
      const s = look(ctx, fd.get(PDFName.of(k)));
      if (s) { f.program = streamBytes(s); if (f.program) break; }
    }
  }
  if (!f.type0 && f.widths.size === 0 && !f.dw) f.dw = 500; // standard-14 fonts without widths
  // Repair ToUnicode entries polluted with a neighbour's vowel sign (InDesign / HarfBuzz
  // "first cluster" mappings): ক->"কা" when া has its own glyph, ি-glyph->"নি", ে-glyph->"রে".
  {
    const singles = new Set([...f.toUnicode.values()].filter((v) => v.length === 1));
    for (const [k, v] of f.toUnicode) {
      let m = v.match(/^([\u0995-\u09B9\u09DC-\u09DF])([\u09BE\u09C0])$/);
      if (m && singles.has(m[2])) { f.toUnicode.set(k, m[1]); continue; }
      if (v === '\u09F0\u09CD' || v === '\u09F0') { f.toUnicode.set(k, 'র্' + REPH); continue; } // reph mapped to Assamese ra
      m = v.match(/^[\u0995-\u09B9\u09DC-\u09DF]\u09BC?([\u09BF\u09C7\u09C8])$/);
      if (m) f.toUnicode.set(k, m[1]);
    }
  }
  const tuVals = [...f.toUnicode.values()];
  f.fffdRatio = tuVals.length ? tuVals.filter((v) => v.includes('\uFFFD')).length / tuVals.length : 0;
  // "cluster mode" ToUnicode: one glyph carries a whole syllable (HarfBuzz/Skia style)
  let bn = 0, cl = 0;
  for (const v of f.toUnicode.values()) {
    if (!/[\u0980-\u09FF]/.test(v)) continue;
    bn++;
    if (v.length > 1 && /[\u0995-\u09B9\u09DC-\u09DF].*[\u09BE-\u09CC]|র্[\u0995-\u09B9]/.test(v)) cl++;
  }
  f.clusterMode = bn > 8 && cl / bn > 0.12;
  const bare = name.replace(/^[A-Z]{6}\+/, '');
  f.bijoy = isBijoyFontName(name) || !!(opts.bijoyFonts && opts.bijoyFonts.has(bare));
  if (opts.unicodeFonts && opts.unicodeFonts.has(bare)) f.bijoy = false;
  f.bold = /bold|black|heavy|semibold|demi/i.test(name) || f.weight >= 600 || !!(f.flags & (1 << 18));
  f.symbol = /symbol|wingding|dingbat|opensymbol|webdings|marlett/i.test(name);
  cache.set(cacheObj, f);
  return f;
}

function ensureDecoder(f) {
  if (f.decoder !== undefined) return f.decoder;
  f.decoder = null;
  if (f.program && !f.bijoy) {
    const d = buildGlyphDecoder(f.program);
    if (d && d.hasBengali) f.decoder = d;
  }
  return f.decoder;
}

// Unicode for one glyph code; returns {t, logical}
function glyphText(f, code, width) {
  const tu = f.toUnicode.get(code);
  if (f.bijoy) {
    if (tu && tu.length === 1) {
      const c = tu.charCodeAt(0);
      if (c >= 0xf000 && c <= 0xf0ff) return cp1252(c - 0xf000);
      if (c < 0x2200) return tu;
    }
    return f.type0 ? (tu || '') : cp1252(code);
  }
  const dec = ensureDecoder(f);
  if (dec) {
    let gid = code;
    if (f.type0) gid = f.cidToGid ? (code < f.cidToGid.length ? f.cidToGid[code] : code) : code;
    else gid = dec.gidForCode ? dec.gidForCode(code) : null;
    if (gid != null) {
      const d = dec.decode(gid);
      if (d != null && d !== '') return d;
    }
  }
  if (tu !== undefined) {
    if (tu === 'র্' && width < 150) return 'র্' + REPH;
    return tu.replace(/\u0000/g, '');
  }
  if (!f.type0) return cp1252(code);
  return '';
}

// ---------- tokenizer -------------------------------------------------------
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
class Lexer {
  constructor(b) { this.b = b; this.i = 0; }
  skip() {
    const b = this.b;
    while (this.i < b.length) {
      const c = b[this.i];
      if (WS.has(c)) this.i++;
      else if (c === 37) { while (this.i < b.length && b[this.i] !== 10 && b[this.i] !== 13) this.i++; }
      else break;
    }
  }
  next() {
    this.skip();
    const b = this.b;
    if (this.i >= b.length) return null;
    const c = b[this.i];
    if (c === 40) return { s: this.litString() };
    if (c === 60) {
      if (b[this.i + 1] === 60) { this.i += 2; return { dictStart: true }; }
      return { s: this.hexString() };
    }
    if (c === 62 && b[this.i + 1] === 62) { this.i += 2; return { dictEnd: true }; }
    if (c === 91) { this.i++; return { arrStart: true }; }
    if (c === 93) { this.i++; return { arrEnd: true }; }
    if (c === 123 || c === 125) { this.i++; return this.next(); }
    if (c === 47) {
      this.i++; const s = this.i;
      while (this.i < b.length && !WS.has(b[this.i]) && !DELIM.has(b[this.i])) this.i++;
      return { name: String.fromCharCode(...b.subarray(s, this.i)).replace(/#([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    const s = this.i;
    while (this.i < b.length && !WS.has(b[this.i]) && !DELIM.has(b[this.i])) this.i++;
    if (this.i === s) { this.i++; return this.next(); }
    const tok = String.fromCharCode(...b.subarray(s, this.i));
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) return { n: parseFloat(tok) };
    return { op: tok };
  }
  litString() {
    const b = this.b; let depth = 0; const out = [];
    this.i++;
    while (this.i < b.length) {
      const c = b[this.i++];
      if (c === 92) {
        const e = b[this.i++];
        const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
        if (map[e] !== undefined) out.push(map[e]);
        else if (e >= 48 && e <= 55) {
          let v = e - 48;
          for (let k = 0; k < 2 && b[this.i] >= 48 && b[this.i] <= 55; k++) v = v * 8 + (b[this.i++] - 48);
          out.push(v & 255);
        } else if (e === 13) { if (b[this.i] === 10) this.i++; } else if (e !== 10) out.push(e);
      } else if (c === 40) { depth++; out.push(c); }
      else if (c === 41) { if (depth === 0) break; depth--; out.push(c); }
      else out.push(c);
    }
    return Uint8Array.from(out);
  }
  hexString() {
    const b = this.b; this.i++;
    let h = '';
    while (this.i < b.length && b[this.i] !== 62) { const c = b[this.i++]; if (!WS.has(c)) h += String.fromCharCode(c); }
    this.i++;
    if (h.length % 2) h += '0';
    const out = new Uint8Array(h.length >> 1);
    for (let k = 0; k < out.length; k++) out[k] = parseInt(h.substr(2 * k, 2), 16);
    return out;
  }
  // skip inline image data after ID
  skipInlineImage() {
    const b = this.b;
    this.i++;
    while (this.i < b.length - 2) {
      if (b[this.i] === 69 && b[this.i + 1] === 73 && WS.has(b[this.i - 1]) && (this.i + 2 >= b.length || WS.has(b[this.i + 2]))) { this.i += 2; return; }
      this.i++;
    }
  }
}

// read operands into JS values: numbers, {name}, Uint8Array strings, arrays, dicts(objects)
function readOperand(lex, t) {
  if (t.arrStart) {
    const a = [];
    for (;;) { const x = lex.next(); if (!x || x.arrEnd) break; a.push(readOperand(lex, x)); }
    return a;
  }
  if (t.dictStart) {
    const d = {};
    for (;;) {
      const k = lex.next(); if (!k || k.dictEnd) break;
      const v = lex.next(); if (!v) break;
      if (k.name !== undefined) d[k.name] = readOperand(lex, v);
    }
    return { dict: d };
  }
  if (t.n !== undefined) return t.n;
  if (t.name !== undefined) return { name: t.name };
  if (t.s !== undefined) return t.s;
  return t.op;
}

// ---------- interpreter --------------------------------------------------------
export async function openPdf(bytes) {
  return PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
}

function pageBox(node, ctx) {
  const get = (k) => { let n = node; while (n) { const v = look(ctx, n.get(PDFName.of(k))); if (v) return v; n = look(ctx, n.get(PDFName.of('Parent'))); } return null; };
  const box = get('CropBox') || get('MediaBox');
  const a = box instanceof PDFArray ? box.asArray().map((x) => num(look(ctx, x))) : [0, 0, 612, 792];
  const rot = ((num(get('Rotate')) % 360) + 360) % 360;
  return { x0: Math.min(a[0], a[2]), y0: Math.min(a[1], a[3]), x1: Math.max(a[0], a[2]), y1: Math.max(a[1], a[3]), rot, res: get('Resources') };
}

export function interpretPage(pdfDoc, pageIndex, opts = {}) {
  const ctx = pdfDoc.context;
  const page = pdfDoc.getPage(pageIndex);
  const node = page.node;
  const box = pageBox(node, ctx);
  const W = box.x1 - box.x0, H = box.y1 - box.y0;
  // page space -> top-down coordinates (with rotation)
  let vt = [1, 0, 0, -1, -box.x0, box.y1];
  let width = W, height = H;
  if (box.rot === 90) { vt = [0, 1, 1, 0, -box.y0, -box.x0]; width = H; height = W; }
  else if (box.rot === 180) { vt = [-1, 0, 0, 1, box.x1, -box.y0]; }
  else if (box.rot === 270) { vt = [0, -1, -1, 0, box.y1, box.x1]; width = H; height = W; }

  const glyphs = [], segs = [], images = [];
  const contents = look(ctx, node.get(PDFName.of('Contents')));
  const parts = contents instanceof PDFArray ? contents.asArray().map((x) => look(ctx, x)) : [contents];
  const chunks = parts.map(streamBytes).filter(Boolean);
  let total = 0; for (const c of chunks) total += c.length + 1;
  const all = new Uint8Array(total); let off = 0;
  for (const c of chunks) { all.set(c, off); off += c.length; all[off++] = 10; }
  run(all, look(ctx, box.res), [1, 0, 0, 1, 0, 0], 0);
  return { width, height, glyphs, segs, images };

  function run(bytes, resources, baseCtm, depth) {
    if (depth > 8) return;
    const res = resources instanceof PDFDict ? resources : null;
    const fontsDict = res ? look(ctx, res.get(PDFName.of('Font'))) : null;
    const xobjDict = res ? look(ctx, res.get(PDFName.of('XObject'))) : null;
    const propsDict = res ? look(ctx, res.get(PDFName.of('Properties'))) : null;
    let gs = { ctm: baseCtm.slice(), font: null, size: 12, cs: 0, ws: 0, hs: 1, lead: 0, rise: 0, mode: 0 };
    const stack = [];
    let tm = [1, 0, 0, 1, 0, 0], tlm = tm.slice();
    const mc = []; // marked content stack: {actual, start}
    let path = [];
    let cur = null, start = null;
    const lex = new Lexer(bytes);
    let operands = [];
    const toPage = (m, x, y) => apply(vt, ...apply(m, x, y));

    const show = (str) => {
      const f = gs.font; if (!f || !str) return;
      const two = f.type0;
      const fm = f.fm[0] || 0.001;
      for (let i = 0; i < str.length; i += two ? 2 : 1) {
        const code = two ? ((str[i] << 8) | (str[i + 1] || 0)) : str[i];
        const w0 = f.widths.has(code) ? f.widths.get(code) : f.dw;
        const full = mul(tm, gs.ctm);
        const [x, y] = toPage(full, 0, gs.rise);
        const vsc = Math.hypot(full[2], full[3]) * Math.hypot(vt[2], vt[3]);
        const hsc = Math.hypot(full[0], full[1]) * Math.hypot(vt[0], vt[1]);
        const isSpace = !two && code === 32;
        const tx = (w0 * fm * gs.size + gs.cs + (isSpace ? gs.ws : 0)) * gs.hs;
        let t = glyphText(f, code, w0);
        if (isSpace && !f.bijoy) t = ' ';
        const span = mc.length ? mc.findLast((m) => m.actual != null) : null;
        const dec = f.decoder;
        const noDecoder = !(dec && dec.hasGsub);
        const unreliable = !f.bijoy && ((noDecoder && (f.clusterMode || f.fffdRatio > 0.04) && /[\u0980-\u09FF\uFFFD]/.test(t)) || t.includes('\uFFFD'));
        glyphs.push({ t, x, y, unreliable, adv: w0 * fm * gs.size * gs.hs * hsc, size: gs.size * vsc, bold: gs.mode === 2 || f.bold,
          bijoy: f.bijoy, symbol: f.symbol, font: f.name, span: span ? span.id : 0 });
        tm = mul([1, 0, 0, 1, tx, 0], tm);
      }
    };
    const showArr = (arr) => {
      for (const it of arr) {
        if (typeof it === 'number') tm = mul([1, 0, 0, 1, (-it / 1000) * gs.size * gs.hs, 0], tm);
        else if (it instanceof Uint8Array) show(it);
      }
    };
    const pathPt = (x, y) => apply(gs.ctm, x, y);
    const paint = (stroked) => {
      for (const p of path) {
        if (p[0] === 'l') {
          const [x1, y1] = apply(vt, ...p[1]), [x2, y2] = apply(vt, ...p[2]);
          if (!stroked) continue;
          if (Math.abs(y1 - y2) < 1.5 && Math.abs(x1 - x2) > 4) segs.push({ o: 'h', y: (y1 + y2) / 2, a: Math.min(x1, x2), b: Math.max(x1, x2) });
          else if (Math.abs(x1 - x2) < 1.5 && Math.abs(y1 - y2) > 4) segs.push({ o: 'v', x: (x1 + x2) / 2, a: Math.min(y1, y2), b: Math.max(y1, y2) });
        } else {
          const c = p[1].map((q) => apply(vt, ...q));
          const xs = c.map((q) => q[0]), ys = c.map((q) => q[1]);
          const X0 = Math.min(...xs), X1 = Math.max(...xs), Y0 = Math.min(...ys), Y1 = Math.max(...ys);
          if (Y1 - Y0 < 2.5 && X1 - X0 > 4) segs.push({ o: 'h', y: (Y0 + Y1) / 2, a: X0, b: X1 });
          else if (X1 - X0 < 2.5 && Y1 - Y0 > 4) segs.push({ o: 'v', x: (X0 + X1) / 2, a: Y0, b: Y1 });
          else if (stroked) segs.push({ o: 'h', y: Y0, a: X0, b: X1 }, { o: 'h', y: Y1, a: X0, b: X1 }, { o: 'v', x: X0, a: Y0, b: Y1 }, { o: 'v', x: X1, a: Y0, b: Y1 });
        }
      }
      path = [];
    };

    for (;;) {
      const t = lex.next();
      if (!t) break;
      if (t.op === undefined) { operands.push(readOperand(lex, t)); continue; }
      const op = t.op, a = operands;
      operands = [];
      switch (op) {
        case 'q': stack.push({ ...gs, ctm: gs.ctm.slice() }); break;
        case 'Q': if (stack.length) gs = stack.pop(); break;
        case 'cm': if (a.length >= 6) gs.ctm = mul(a.slice(-6), gs.ctm); break;
        case 'BT': tm = [1, 0, 0, 1, 0, 0]; tlm = tm.slice(); break;
        case 'ET': break;
        case 'Tf': {
          const fname = a[0]?.name;
          const ref = fontsDict instanceof PDFDict && fname ? fontsDict.get(PDFName.of(fname)) : null;
          gs.font = ref ? loadFont(ctx, ref, opts) : null;
          gs.size = typeof a[1] === 'number' ? a[1] : 12;
          break;
        }
        case 'Tc': gs.cs = a[0] || 0; break;
        case 'Tw': gs.ws = a[0] || 0; break;
        case 'Tz': gs.hs = (a[0] ?? 100) / 100; break;
        case 'TL': gs.lead = a[0] || 0; break;
        case 'Ts': gs.rise = a[0] || 0; break;
        case 'Tr': gs.mode = a[0] || 0; break;
        case 'Td': tlm = mul([1, 0, 0, 1, a[0] || 0, a[1] || 0], tlm); tm = tlm.slice(); break;
        case 'TD': gs.lead = -(a[1] || 0); tlm = mul([1, 0, 0, 1, a[0] || 0, a[1] || 0], tlm); tm = tlm.slice(); break;
        case 'Tm': if (a.length >= 6) { tm = a.slice(-6); tlm = tm.slice(); } break;
        case 'T*': tlm = mul([1, 0, 0, 1, 0, -gs.lead], tlm); tm = tlm.slice(); break;
        case 'Tj': if (a[0] instanceof Uint8Array) show(a[0]); break;
        case 'TJ': if (Array.isArray(a[0])) showArr(a[0]); break;
        case "'": tlm = mul([1, 0, 0, 1, 0, -gs.lead], tlm); tm = tlm.slice(); if (a[0] instanceof Uint8Array) show(a[0]); break;
        case '"': gs.ws = a[0]; gs.cs = a[1]; tlm = mul([1, 0, 0, 1, 0, -gs.lead], tlm); tm = tlm.slice(); if (a[2] instanceof Uint8Array) show(a[2]); break;
        case 'BMC': mc.push({ actual: null }); break;
        case 'BDC': {
          let props = a[1];
          let actual = null;
          if (props && props.dict) {
            const v = props.dict.ActualText;
            if (v instanceof Uint8Array) actual = textString(v);
          } else if (props && props.name && propsDict instanceof PDFDict) {
            const pd = look(ctx, propsDict.get(PDFName.of(props.name)));
            const v = pd instanceof PDFDict ? look(ctx, pd.get(PDFName.of('ActualText'))) : null;
            if (v) actual = textString(pdfStringBytes(v));
          }
          mc.push({ actual, id: glyphs.length + 1, start: glyphs.length });
          break;
        }
        case 'EMC': {
          const m = mc.pop();
          if (m && m.actual != null) collapseSpan(m);
          break;
        }
        case 'm': cur = pathPt(a[0], a[1]); start = cur; break;
        case 'l': { const p = pathPt(a[0], a[1]); if (cur) path.push(['l', cur, p]); cur = p; break; }
        case 'c': cur = pathPt(a[4], a[5]); break;
        case 'v': case 'y': cur = pathPt(a[2], a[3]); break;
        case 'h': if (cur && start) path.push(['l', cur, start]); cur = start; break;
        case 're': {
          const [x, y, w, h] = a;
          path.push(['r', [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([px, py]) => pathPt(px, py))]);
          cur = pathPt(x, y); start = cur;
          break;
        }
        case 'S': case 's': paint(true); break;
        case 'f': case 'F': case 'f*': paint(false); break;
        case 'B': case 'B*': case 'b': case 'b*': paint(true); break;
        case 'n': path = []; break;
        case 'Do': {
          const xn = a[0]?.name;
          const x = xobjDict instanceof PDFDict && xn ? look(ctx, xobjDict.get(PDFName.of(xn))) : null;
          if (!(x instanceof PDFStream)) break;
          const st = nameStr(x.dict.get(PDFName.of('Subtype')));
          if (st === 'Form') {
            const mtx = look(ctx, x.dict.get(PDFName.of('Matrix')));
            const m = mtx instanceof PDFArray ? mtx.asArray().map((v) => num(look(ctx, v))) : [1, 0, 0, 1, 0, 0];
            const b = streamBytes(x);
            const fres = look(ctx, x.dict.get(PDFName.of('Resources'))) || res;
            if (b) run(b, fres, mul(m, gs.ctm), depth + 1);
          } else if (st === 'Image') {
            const isMask = look(ctx, x.dict.get(PDFName.of('ImageMask')));
            if (isMask && isMask.toString() === 'true') break;
            addImage();
          }
          break;
        }
        case 'BI': {
          // operands until ID
          for (;;) { const k = lex.next(); if (!k || k.op === 'ID') break; }
          lex.skipInlineImage();
          addImage(true);
          break;
        }
        default: break;
      }
    }

    function addImage(inline = false) {
      const c = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => toPage(gs.ctm, x, y));
      const xs = c.map((q) => q[0]), ys = c.map((q) => q[1]);
      images.push({ inline, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
    }

    function collapseSpan(m) {
      const g = glyphs.slice(m.start);
      if (!g.length) return;
      const ys = g.map((q) => q.y);
      if (Math.max(...ys) - Math.min(...ys) > g[0].size * 0.8) return; // span crosses lines: keep glyphs
      const x0 = Math.min(...g.map((q) => q.x)), x1 = Math.max(...g.map((q) => q.x + Math.max(q.adv, 0)));
      const merged = { ...g[0], t: m.actual.replace(/\u0000/g, ''), x: x0, adv: x1 - x0, logical: true, y: g[0].y,
        bold: g.every((q) => q.bold) };
      glyphs.length = m.start;
      glyphs.push(merged);
    }
  }
}
