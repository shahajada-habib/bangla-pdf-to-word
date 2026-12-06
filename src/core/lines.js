// Glyphs -> text lines (with spaces, bold runs and Bengali order fixed),
// and ruling lines -> table grids.
import { convertBijoyToUnicode } from 'bijoy2unicode';
import { fixVisualOrder, isMarkStart } from './bangla.js';

const BULLET_CHARS = new Set(['•', '●', '▪', '■', '◦', '○', '►', '▶', '➢', '➤', '✓', '✔', '❖', '◆', '♦', '-', '–', '·', '', '', '', '', '']);

function clusterPositions(vals, tol) {
  const s = [...vals].sort((a, b) => a - b);
  const groups = [];
  for (const v of s) {
    const g = groups[groups.length - 1];
    if (g && v - g[g.length - 1] <= tol) g.push(v); else groups.push([v]);
  }
  return groups.map((g) => g.reduce((a, b) => a + b, 0) / g.length);
}

// ---- tables --------------------------------------------------------------
export function findTables(segs) {
  if (segs.length < 6) return [];
  // connected components of touching horizontal/vertical segments
  const n = segs.length;
  const parent = segs.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const tol = 3;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = segs[i], t = segs[j];
      let touch = false;
      if (s.o !== t.o) {
        const h = s.o === 'h' ? s : t, v = s.o === 'h' ? t : s;
        touch = v.x >= h.a - tol && v.x <= h.b + tol && h.y >= v.a - tol && h.y <= v.b + tol;
      } else if (s.o === 'h') touch = Math.abs(s.y - t.y) < tol && s.a <= t.b + tol && t.a <= s.b + tol;
      else touch = Math.abs(s.x - t.x) < tol && s.a <= t.b + tol && t.a <= s.b + tol;
      if (touch) parent[find(i)] = find(j);
    }
  }
  const comps = new Map();
  segs.forEach((s, i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(s); });
  const tables = [];
  for (const group of comps.values()) {
    const hs = group.filter((s) => s.o === 'h'), vs = group.filter((s) => s.o === 'v');
    if (hs.length < 2 || vs.length < 2) continue;
    const xs = clusterPositions(vs.map((s) => s.x), 4);
    const ys = clusterPositions(hs.map((s) => s.y), 4);
    if (xs.length < 3 && ys.length < 3) continue; // a single box, not a table
    if (xs.length < 2 || ys.length < 2) continue;
    const nr = ys.length - 1, nc = xs.length - 1;
    // vertical boundary present between col c and c+1 in row r?
    const hasV = (c, r) => {
      const x = xs[c + 1], mid = (ys[r] + ys[r + 1]) / 2;
      return vs.some((s) => Math.abs(s.x - x) < 4 && s.a <= mid && s.b >= mid);
    };
    const cells = [];
    for (let r = 0; r < nr; r++) {
      const row = [];
      let c = 0;
      while (c < nc) {
        let span = 1;
        while (c + span < nc && !hasV(c + span - 1, r)) span++;
        row.push({ x0: xs[c], x1: xs[c + span], y0: ys[r], y1: ys[r + 1], span, col: c });
        c += span;
      }
      cells.push(row);
    }
    tables.push({ x0: xs[0], x1: xs[xs.length - 1], y0: ys[0], y1: ys[ys.length - 1], cols: xs, rows: cells });
  }
  return tables;
}

// ---- lines ---------------------------------------------------------------
function groupRows(glyphs) {
  const rows = [];
  glyphs.forEach((g, idx) => {
    g.idx = idx;
    let best = null, bd = 1e9;
    for (const r of rows) {
      const d = Math.abs(r.y - g.y);
      if (d < Math.max(2.5, 0.3 * Math.min(r.size, g.size)) && d < bd) { best = r; bd = d; }
    }
    if (best) best.glyphs.push(g);
    else rows.push({ y: g.y, size: g.size, glyphs: [g] });
  });
  // orphan rows made only of combining marks: merge into nearest row
  const isMarkRow = (r) => r.glyphs.every((g) => !g.t.trim() || isMarkStart(g.t));
  for (const r of rows.filter(isMarkRow)) {
    const others = rows.filter((o) => o !== r && !isMarkRow(o));
    if (!others.length) continue;
    const t = others.reduce((a, b) => (Math.abs(a.y - r.y) < Math.abs(b.y - r.y) ? a : b));
    if (Math.abs(t.y - r.y) < 1.2 * t.size) { t.glyphs.push(...r.glyphs); r.glyphs = []; }
  }
  return rows.filter((r) => r.glyphs.length).sort((a, b) => a.y - b.y);
}

function orderRow(glyphs) {
  // keep drawing order inside stream-contiguous chunks, sort chunks left->right
  const g = glyphs.slice().sort((a, b) => a.idx - b.idx);
  const chunks = [];
  for (const x of g) {
    const c = chunks[chunks.length - 1];
    if (c && x.idx === c[c.length - 1].idx + 1) c.push(x); else chunks.push([x]);
  }
  // merge chunks whose start is inside the previous chunk span (marks drawn separately)
  chunks.sort((a, b) => Math.min(...a.map((q) => q.x)) - Math.min(...b.map((q) => q.x)));
  return chunks.flat();
}

function rowText(glyphs) {
  const segs = [];
  let end = null;
  for (const g of glyphs) {
    const isSp = g.t === ' ' || g.t === ' ';
    const bold = isSp && segs.length ? segs[segs.length - 1].bold : g.bold;
    const key = (bold ? 'b' : 'n') + (g.bijoy ? 'j' : g.logical ? 'l' : 'u');
    if (!segs.length || segs[segs.length - 1].key !== key) segs.push({ key, bold, bijoy: g.bijoy, logical: !!g.logical, raw: '' });
    const s = segs[segs.length - 1];
    if (end !== null && !isSp && g.x - end > 0.2 * g.size && !(isMarkStart(g.t) && !g.bijoy)) s.raw += ' ';
    s.raw += g.t;
    if (!g.bijoy && !g.logical && g.t.length > 1 && (/[\u09BE-\u09CC]$/.test(g.t) || /.[\u09BF\u09C7\u09C8]/.test(g.t))) s.raw += '\uE001';
    const e = g.x + Math.max(g.adv, 0);
    if (g.t.trim()) end = end === null ? e : Math.max(end, e);
    else if (isSp) end = end === null ? e : Math.max(end, e);
  }
  const runs = [];
  for (const s of segs) {
    let t = s.bijoy ? convertBijoyToUnicode(s.raw) : fixVisualOrder(s.raw, { alreadyLogical: s.logical });
    const lead = /^\s/.test(s.raw), trail = /\s$/.test(s.raw);
    t = t.trim();
    if (!t) { if (runs.length) runs[runs.length - 1].text += ' '; continue; }
    if (lead && runs.length && !runs[runs.length - 1].text.endsWith(' ')) t = ' ' + t;
    if (trail) t += ' ';
    const last = runs[runs.length - 1];
    if (last && last.bold === s.bold) last.text += t; else runs.push({ text: t, bold: s.bold });
  }
  for (const r of runs) r.text = r.text.replace(/ {2,}/g, ' ');
  if (runs.length) { runs[0].text = runs[0].text.replace(/^\s+/, ''); runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, ''); }
  // space after the Bengali full stop when the source omitted it
  for (const r of runs) r.text = r.text.replace(/।(?=[^\s।”’")\]\d])/g, '। ');
  return runs.filter((r) => r.text);
}

export function buildLines(glyphs, detectBullets = true) {
  const lines = [];
  for (const row of groupRows(glyphs)) {
    let gl = orderRow(row.glyphs).filter((g) => g.t !== '');
    const vis = gl.filter((g) => g.t.trim());
    if (!vis.length) continue;
    let bullet = false;
    const first = vis[0];
    const ft = first.t.trim();
    if (detectBullets && vis.length > 1) {
      const isDash = ft === '-' || ft === '–';
      const gap = vis[1].x - (first.x + Math.max(first.adv, 0));
      if ((first.symbol && ft.length === 1) || (BULLET_CHARS.has(ft) && (!isDash || gap > 0.25 * first.size))) {
        bullet = true; gl = gl.filter((g) => g !== first);
      }
    }
    const runs = rowText(gl);
    if (!runs.length) continue;
    const v2 = gl.filter((g) => g.t.trim());
    const sizes = new Map();
    for (const g of v2) { const k = Math.round(g.size * 2) / 2; sizes.set(k, (sizes.get(k) || 0) + 1); }
    const size = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    lines.push({
      runs, text: runs.map((r) => r.text).join(''), size, bullet,
      x0: Math.min(...v2.map((g) => g.x)), x1: Math.max(...v2.map((g) => g.x + Math.max(g.adv, 0))), y: row.y,
      bold: runs.every((r) => r.bold),
    });
  }
  return lines;
}

export function cellText(glyphs) {
  return buildLines(glyphs, false).map((l) => l.runs);
}
