// Page models (lines, tables, images) -> a flat list of document blocks:
// headings, paragraphs, bullets, tables, images.
import { buildLines, findTables, cellText } from './lines.js';

const LIST_NUM = /^\(?([০-৯0-9]{1,3}|[ক-হ]|[a-zA-Z]|[ivxIVX]{1,4})[.)।:]\s?/;

export function pageToItems(pm) {
  const tables = findTables(pm.segs || []);
  const inTable = (g) => {
    const cx = g.x + Math.max(g.adv, 0) / 2, cy = g.y - g.size * 0.3;
    return tables.find((t) => cx >= t.x0 - 1 && cx <= t.x1 + 1 && cy >= t.y0 - 1 && cy <= t.y1 + 1);
  };
  const free = [];
  const perTable = new Map(tables.map((t) => [t, []]));
  for (const g of pm.glyphs) { const t = inTable(g); if (t) perTable.get(t).push(g); else free.push(g); }
  const items = buildLines(free).map((l) => ({ kind: 'line', ...l }));
  for (const t of tables) {
    const gl = perTable.get(t);
    const rows = t.rows.map((row) => row.map((c) => {
      const inside = gl.filter((g) => {
        const cx = g.x + Math.max(g.adv, 0) / 2, cy = g.y - g.size * 0.3;
        return cx >= c.x0 && cx <= c.x1 && cy >= c.y0 && cy <= c.y1;
      });
      return { span: c.span, lines: cellText(inside), width: c.x1 - c.x0 };
    }));
    // drop rows that are completely empty AND very short (double-line artefacts)
    const keep = rows.filter((r, i) => r.some((c) => c.lines.length) || (t.rows[i][0].y1 - t.rows[i][0].y0) > 6);
    items.push({ kind: 'table', y: t.y0, rows: keep, colWidths: t.cols.slice(1).map((x, i) => x - t.cols[i]) });
  }
  for (const im of pm.images || []) {
    if (im.x1 - im.x0 < 20 || im.y1 - im.y0 < 20) continue;
    if ((im.x1 - im.x0) > pm.width * 0.95 && (im.y1 - im.y0) > pm.height * 0.9) continue; // full-page background
    items.push({ kind: 'image', y: im.y0, w: im.x1 - im.x0, h: im.y1 - im.y0, ref: im });
  }
  items.sort((a, b) => a.y - b.y);
  return items;
}

const norm = (t) => t.replace(/[০-৯0-9]+/g, '#').replace(/\s+/g, ' ').trim();

function stripHeadersFooters(pages) {
  const counts = new Map();
  for (const p of pages) {
    const seen = new Set();
    for (const it of p.items) {
      if (it.kind !== 'line') continue;
      if (it.y > p.height * 0.1 && it.y < p.height * 0.9) continue;
      const k = norm(it.text);
      if (!seen.has(k)) { seen.add(k); counts.set(k, (counts.get(k) || 0) + 1); }
    }
  }
  const minRepeat = Math.max(2, Math.ceil(pages.length * 0.4));
  for (const p of pages) {
    p.items = p.items.filter((it) => {
      if (it.kind !== 'line') return true;
      const edge = it.y < p.height * 0.1 || it.y > p.height * 0.9;
      if (!edge) return true;
      const k = norm(it.text);
      if (/^(পৃষ্ঠা|page|পাতা|p\.)?\s*[-–]?\s*#\s*[-–]?(\s*(of|এর|\/)\s*#)?$/i.test(k)) return false;
      if (pages.length > 2 && (counts.get(k) || 0) >= minRepeat) return false;
      return true;
    });
  }
}

export function buildBlocks(pages) {
  stripHeadersFooters(pages);
  const allLines = pages.flatMap((p) => p.items.filter((i) => i.kind === 'line'));
  // body font size = size covering most characters
  const sizeChars = new Map();
  for (const l of allLines) sizeChars.set(l.size, (sizeChars.get(l.size) || 0) + l.text.length);
  const body = [...sizeChars.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 12;
  const headingSizes = [...sizeChars.keys()].filter((s) => s >= body * 1.12).sort((a, b) => b - a);
  const levelOf = (s) => Math.min(3, headingSizes.findIndex((h) => Math.abs(h - s) < 0.3) + 1);
  const bodyLines = allLines.filter((l) => Math.abs(l.size - body) < 0.6);
  const x1s = bodyLines.map((l) => l.x1).sort((a, b) => a - b);
  const x0s = bodyLines.map((l) => l.x0).sort((a, b) => a - b);
  const right = x1s[Math.floor(x1s.length * 0.9)] || 540;
  const left = x0s[Math.floor(x0s.length * 0.1)] || 72;
  const textWidth = Math.max(100, right - left);

  const blocks = [];
  let prev = null; // previous line item
  let prevPage = -1;
  pages.forEach((p, pi) => {
    let pageRight = right, pageWidth = textWidth;
    if (p.ocr) {
      const xs = p.items.filter((i) => i.kind === 'line').map((i) => i.x1).sort((a, b) => a - b);
      const x0 = p.items.filter((i) => i.kind === 'line').map((i) => i.x0).sort((a, b) => a - b);
      if (xs.length > 3) { pageRight = xs[Math.floor(xs.length * 0.85)]; pageWidth = Math.max(100, pageRight - x0[Math.floor(x0.length * 0.15)]); }
    }
    p.items.forEach((it, ii) => {
      if (it.kind === 'table') {
        const last = blocks[blocks.length - 1];
        const head = (r) => r.map((c) => c.lines.map((l) => l.map((x) => x.text).join('')).join(' ')).join('|');
        if (last && last.type === 'table' && last.rows[0] && it.rows[0] && head(last.rows[0]) === head(it.rows[0]) && last.rows[0].length === it.rows[0].length) {
          last.rows.push(...it.rows.slice(1));
        } else if (last && last.type === 'table' && ii === 0 && last.rows[0]?.length === it.rows[0]?.length && prevPage === pi - 1 && last.endPage === pi - 1) {
          last.rows.push(...it.rows);
        } else blocks.push({ type: 'table', rows: it.rows, colWidths: it.colWidths, endPage: pi });
        if (blocks[blocks.length - 1].type === 'table') blocks[blocks.length - 1].endPage = pi;
        prev = null; prevPage = pi; return;
      }
      if (it.kind === 'image') { blocks.push({ type: 'image', ref: it.ref, page: pi, w: it.w, h: it.h }); prev = null; return; }
      const l = it;
      const level = l.size >= body * 1.12 ? levelOf(l.size) : 0;
      const shortish = l.text.length < 120 && !/[।.:;,]$/.test(l.text);
      const center = Math.abs((l.x0 + l.x1) / 2 - (left + right) / 2) < textWidth * 0.06 && l.x0 > left + textWidth * 0.08;
      if ((level > 0 && !l.bullet && !/।$/.test(l.text)) || (l.bold && !l.bullet && shortish && l.text.length < 90 && l.size >= body - 0.3)) {
        const lvl = level > 0 ? level : Math.min(3, headingSizes.length + 1);
        const last = blocks[blocks.length - 1];
        if (last && last.type === 'heading' && last.level === lvl && prev && prev.kind === 'line' && Math.abs(prev.size - l.size) < 0.3 &&
            l.y - prev.y < l.size * 2.2 && prevPage === pi) {
          last.runs.push({ text: ' ', bold: false }, ...l.runs);
        } else {
          blocks.push({ type: 'heading', level: lvl, size: l.size, runs: l.runs.map((r) => ({ ...r })), align: center ? 'center' : 'left',
            pageStart: ii === 0 && lvl === 1 && pi > 0 });
        }
        prev = l; prevPage = pi; return;
      }
      const last = blocks[blocks.length - 1];
      const prevFull = prev && prev.x1 > pageRight - pageWidth * 0.08;
      const gapOk = prev && (pi !== prevPage ? true : l.y - prev.y < Math.max(l.size, prev.size) * 3);
      const sameOcrPara = !!(l.ocrPara && prev && prev.ocrPara === l.ocrPara && !l.bullet && last && (last.type === 'para' || last.type === 'bullet'));
      const cont = sameOcrPara || last && (last.type === 'para' || last.type === 'bullet') && prev && prevFull && gapOk && !l.bullet &&
        !LIST_NUM.test(l.text) && Math.abs(prev.size - l.size) < 0.6 && !last.center &&
        (last.type !== 'bullet' || l.x0 > left + 4);
      if (cont) {
        const tail = last.runs[last.runs.length - 1];
        const joiner = /[-‐]$/.test(tail.text) && /^[a-z]/.test(l.text) ? '' : ' ';
        if (tail.bold === l.runs[0].bold) { tail.text += joiner + l.runs[0].text; last.runs.push(...l.runs.slice(1).map((r) => ({ ...r }))); }
        else last.runs.push({ text: joiner, bold: tail.bold }, ...l.runs.map((r) => ({ ...r })));
      } else {
        blocks.push({
          type: l.bullet ? 'bullet' : 'para', runs: l.runs.map((r) => ({ ...r })), size: l.size, body,
          align: center ? 'center' : 'justify', center,
          indent: !l.bullet && l.x0 > left + 12 && !center ? Math.min(l.x0 - left, textWidth / 2) : 0,
        });
      }
      prev = l; prevPage = pi;
    });
  });
  // paragraphs that never wrapped and are centred keep centre alignment; short lines get left alignment
  for (const b of blocks) if (b.type === 'para' && b.align === 'justify' && b.runs.reduce((n, r) => n + r.text.length, 0) < 60) b.align = 'left';
  return { blocks, body, textWidth, left, right };
}
