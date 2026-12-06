// Pulls the pixels of each placed image out of pdf.js and attaches JPEG bytes
// to our page model. Images are matched to our placements by drawing order.
export function makeImageAttacher(pdfjsDoc, pdfjs) {
  const OPS = pdfjs.OPS;
  return {
    async attach(pm, pageIndex) {
      if (!pm.images.length) return;
      const page = await pdfjsDoc.getPage(pageIndex + 1);
      const ol = await page.getOperatorList();
      const found = [];
      for (let i = 0; i < ol.fnArray.length; i++) {
        const op = ol.fnArray[i];
        if (op === OPS.paintImageXObject) found.push({ id: ol.argsArray[i][0] });
        else if (op === OPS.paintInlineImageXObject) found.push({ inline: ol.argsArray[i][0] });
      }
      if (found.length !== pm.images.length) { pm.images = []; return; }
      for (let i = 0; i < found.length; i++) {
        const im = pm.images[i];
        if (im.x1 - im.x0 < 20 || im.y1 - im.y0 < 20) continue;
        let obj = found[i].inline;
        if (!obj) {
          obj = await new Promise((res) => {
            const objs = found[i].id.startsWith('g_') ? page.commonObjs : page.objs;
            try { objs.get(found[i].id, res); } catch (e) { res(null); }
            setTimeout(() => res(null), 4000);
          });
        }
        if (!obj) continue;
        try { im.data = await toJpeg(obj); im.type = 'jpg'; } catch (e) { /* skip */ }
      }
      page.cleanup();
    },
  };
}

async function toJpeg(obj) {
  const w = obj.width, h = obj.height;
  const scale = Math.min(1, 2000 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (obj.bitmap) {
    ctx.drawImage(obj.bitmap, 0, 0, canvas.width, canvas.height);
  } else if (obj.data) {
    const src = obj.data;
    const rgba = new Uint8ClampedArray(w * h * 4);
    if (obj.kind === 3 || src.length === w * h * 4) rgba.set(src.subarray(0, w * h * 4));
    else if (obj.kind === 2 || src.length === w * h * 3) { for (let p = 0, q = 0; p < w * h; p++) { rgba[q++] = src[3 * p]; rgba[q++] = src[3 * p + 1]; rgba[q++] = src[3 * p + 2]; rgba[q++] = 255; } }
    else if (obj.kind === 1) {
      const rowBytes = (w + 7) >> 3;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const bit = (src[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1; const v = bit ? 255 : 0; const q = 4 * (y * w + x);
        rgba[q] = rgba[q + 1] = rgba[q + 2] = v; rgba[q + 3] = 255;
      }
    } else throw new Error('unknown image kind');
    const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h;
    tmp.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
    ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
  } else throw new Error('no pixels');
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
  return new Uint8Array(await blob.arrayBuffer());
}
