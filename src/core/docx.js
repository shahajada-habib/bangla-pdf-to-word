// Document blocks -> .docx (Unicode Bengali, chosen font on every script slot).
import {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType,
  HeadingLevel, LevelFormat, BorderStyle, Footer, PageNumber, ImageRun,
} from 'docx';

const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, justify: AlignmentType.JUSTIFIED, right: AlignmentType.RIGHT };

export async function buildDocx(result, { font = 'Nirmala UI', lineSpacing = 1.15, pageNumbers = true, asBlob = false, title = '' } = {}) {
  const { blocks, body } = result;
  const fonts = { ascii: font, hAnsi: font, cs: font, eastAsia: font };
  const lang = { value: 'bn-BD', bidirectional: 'bn-BD' };
  const bodyHalf = Math.round((body || 12) * 2);
  const pw = Math.round((result.page?.width || 612) * 20), ph = Math.round((result.page?.height || 792) * 20);
  const clampMargin = (pt) => Math.round(Math.min(108, Math.max(36, pt || 72)) * 20);
  const ml = clampMargin(result.page?.left), mr = clampMargin(result.page?.right);
  const textW = pw - ml - mr;

  const runs = (rs, extra = {}) => rs.map((r) => new TextRun({
    text: r.text, bold: !!(r.bold || extra.bold), boldComplexScript: !!(r.bold || extra.bold),
    font: fonts, size: extra.size, sizeComplexScript: extra.size, language: lang,
  }));
  const sizeOf = (pt) => (pt && Math.abs(pt * 2 - bodyHalf) >= 1 ? Math.round(pt * 2) : undefined);

  const children = [];
  for (const b of blocks) {
    if (b.type === 'heading') {
      const lvl = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3][Math.max(0, Math.min(2, b.level - 1))];
      children.push(new Paragraph({ heading: lvl, alignment: ALIGN[b.align] || AlignmentType.LEFT, pageBreakBefore: !!b.pageStart,
        children: runs(b.runs, { bold: true, size: b.size ? Math.round(b.size * 2) : undefined }) }));
    } else if (b.type === 'bullet') {
      children.push(new Paragraph({ numbering: { reference: 'bul', level: 0 }, alignment: AlignmentType.JUSTIFIED,
        children: runs(b.runs, { size: sizeOf(b.size) }) }));
    } else if (b.type === 'para') {
      children.push(new Paragraph({ alignment: ALIGN[b.align] || AlignmentType.LEFT,
        indent: b.indent ? { left: Math.round(b.indent * 20) } : undefined, children: runs(b.runs, { size: sizeOf(b.size) }) }));
    } else if (b.type === 'image' && b.ref && b.ref.data) {
      let w = b.w * 96 / 72, h = b.h * 96 / 72;
      const maxW = textW / 1440 * 96;
      if (w > maxW) { h *= maxW / w; w = maxW; }
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ type: 'jpg', data: b.ref.data, transformation: { width: Math.round(w), height: Math.round(h) } })] }));
    } else if (b.type === 'table') {
      children.push(tableOf(b));
      children.push(new Paragraph({ children: [] }));
    }
  }
  if (!children.length) children.push(new Paragraph({ children: [new TextRun({ text: '', font: fonts })] }));

  function tableOf(b) {
    const ncols = b.colWidths?.length || Math.max(...b.rows.map((r) => r.reduce((n, c) => n + (c.span || 1), 0)));
    const srcW = b.colWidths && b.colWidths.length === ncols ? b.colWidths : Array(ncols).fill(1);
    const sum = srcW.reduce((a, x) => a + x, 0) || 1;
    const tw = Math.min(textW, Math.round(sum * 20));
    const widths = srcW.map((x) => Math.max(300, Math.round(x / sum * tw)));
    const total = widths.reduce((a, x) => a + x, 0);
    const border = { style: BorderStyle.SINGLE, size: 4, color: '000000' };
    const borders = { top: border, bottom: border, left: border, right: border };
    return new Table({
      width: { size: total, type: WidthType.DXA }, columnWidths: widths,
      rows: b.rows.map((r, ri) => {
        let col = 0;
        const cells = r.map((c) => {
          const span = Math.min(c.span || 1, ncols - col);
          const w = widths.slice(col, col + span).reduce((a, x) => a + x, 0);
          col += span;
          const paras = (c.lines.length ? c.lines : [[]]).map((lr) => new Paragraph({ spacing: { line: 252, before: 0, after: 0 },
            children: runs(lr.length ? lr : [{ text: '', bold: false }]) }));
          return new TableCell({ width: { size: w, type: WidthType.DXA }, columnSpan: span > 1 ? span : undefined, borders,
            margins: { top: 40, bottom: 40, left: 80, right: 80 }, children: paras });
        });
        while (col < ncols) { const w = widths[col++]; cells.push(new TableCell({ width: { size: w, type: WidthType.DXA }, borders, children: [new Paragraph({ children: [] })] })); }
        return new TableRow({ tableHeader: ri === 0, children: cells });
      }),
    });
  }

  const hRun = (sz) => ({ font: fonts, size: sz, sizeComplexScript: sz, bold: true, boldComplexScript: true });
  const doc = new Document({
    creator: 'Bangla PDF to Word', title,
    styles: {
      default: { document: { run: { font: fonts, size: bodyHalf, sizeComplexScript: bodyHalf, language: lang },
        paragraph: { spacing: { line: Math.round(240 * lineSpacing), after: 120 } } } },
      paragraphStyles: [
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: hRun(bodyHalf + 8),
          paragraph: { spacing: { before: 360, after: 200 }, keepNext: true, outlineLevel: 0 } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: hRun(bodyHalf + 4),
          paragraph: { spacing: { before: 280, after: 120 }, keepNext: true, outlineLevel: 1 } },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true, run: hRun(bodyHalf + 2),
          paragraph: { spacing: { before: 240, after: 120 }, keepNext: true, outlineLevel: 2 } },
      ],
    },
    numbering: { config: [{ reference: 'bul', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT,
      style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] }] },
    sections: [{
      properties: { page: { size: { width: pw, height: ph }, margin: { top: 1440, bottom: 1440, left: ml, right: mr } } },
      footers: pageNumbers ? { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER,
        children: [new TextRun({ children: [PageNumber.CURRENT], font: fonts, size: 20 })] })] }) } : undefined,
      children,
    }],
  });
  return asBlob ? Packer.toBlob(doc) : Packer.toBuffer(doc);
}

// Plain text export (useful for copy/paste)
export function blocksToText(blocks) {
  const out = [];
  for (const b of blocks) {
    if (b.type === 'table') out.push(b.rows.map((r) => r.map((c) => c.lines.map((l) => l.map((x) => x.text).join('')).join(' ')).join('\t')).join('\n'));
    else if (b.runs) out.push((b.type === 'bullet' ? '• ' : '') + b.runs.map((r) => r.text).join(''));
  }
  return out.join('\n\n');
}
