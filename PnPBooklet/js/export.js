// PDF export with pdf-lib: one PDF page per printed sheet side (see
// buildSides in geometry.js). Source PDF pages go in as they are, vector text
// and full-resolution images included, and JPEG and PNG pages keep their
// original image data: nothing is redrawn at a fixed DPI or re-compressed.

const PT_PER_MM = 72 / 25.4;
const FALLBACK_DPI = 300; // for a source PDF that pdf-lib can't read

// Render a pdf.js page (with the user's extra rotation) so that its full
// width spans widthMm at the given DPI.
async function renderPdfPageAt(pdfPage, rotation, widthMm, dpi) {
  const total = (pdfPage.rotate + (rotation || 0)) % 360;
  const base = pdfPage.getViewport({ scale: 1, rotation: total });
  const vp = pdfPage.getViewport({ scale: (widthMm / 25.4 * dpi) / base.width, rotation: total });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  return { canvas, width: canvas.width, height: canvas.height };
}

async function downloadPDF() {
  showLoading('Generating PDF...');
  try {
    await buildPDF();
  } catch (err) {
    console.error(err);
    alert(`Could not generate the PDF: ${err.message}`);
  } finally {
    hideLoading();
  }
}

// Front and back sides as two files, for printers that can't print
// double-sided: print the fronts, turn the stack over and print the backs.
function duplexOutput(cfg) {
  const two = cfg.mode === 'saddle' || cfg.duplex !== 'off';
  return two ? document.getElementById('duplexOutput').value : 'one';
}

async function buildPDF() {
  const cfg = readConfig();
  const sides = buildSides(cfg, state.pages.length);
  const format = document.getElementById('exportFormat').value;
  const kind = { saddle: 'booklet', zine: 'zine' }[cfg.mode] || 'sheets';
  const output = duplexOutput(cfg);
  if (output === 'one') {
    await PnP.exportPdf(await sidesToPdf(cfg, sides), format, PnP.outputName(state.sourceFiles, `${kind}.pdf`));
    return;
  }
  const fronts = sides.filter((s) => s.face === 'front');
  const backs = sides.filter((s) => s.face === 'back');
  if (output === 'two-rev') backs.reverse();
  await PnP.exportPdf(await sidesToPdf(cfg, fronts, 'fronts'), format, PnP.outputName(state.sourceFiles, `${kind}_fronts.pdf`));
  await PnP.exportPdf(await sidesToPdf(cfg, backs, 'backs'), format, PnP.outputName(state.sourceFiles, `${kind}_backs.pdf`));
}

function pdfColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

// Embeds each source page into the output document once, however often it's
// drawn. Each entry: { obj, rotate } where rotate is the clockwise turn
// still to apply when drawing (the source's own /Rotate plus the user's).
// prepare() embeds all the PDF pages a document needs from one source in a
// single call, so the fonts and images they share are copied only once.
function sourceEmbedder(out) {
  const vector = new Map(); // "src:pageNo" -> PDFEmbeddedPage
  const cache = new Map();

  async function prepare(pages) {
    const bySource = new Map();
    for (const pg of pages) {
      if (!pg.pdfPage) continue;
      if (!bySource.has(pg.src)) bySource.set(pg.src, new Map());
      bySource.get(pg.src).set(pg.pageNo, pg);
    }
    for (const [src, wanted] of bySource) {
      let doc;
      try {
        doc = await PDFLib.PDFDocument.load(await state.sourceFiles[src].arrayBuffer(), { ignoreEncryption: true });
      } catch (err) {
        continue; // drawn from a render instead
      }
      const pageNos = [...wanted.keys()];
      const pages = pageNos.map((n) => doc.getPage(n - 1));
      const boxes = pages.map((page) => {
        const box = page.getCropBox();
        return { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height };
      });
      const embedded = await out.embedPages(pages, boxes);
      pageNos.forEach((n, i) => vector.set(`${src}:${n}`, embedded[i]));
    }
  }

  async function embed(pg, fullWmm) {
    const rotation = pg.rotation || 0;
    if (pg.pdfPage) {
      const page = vector.get(`${pg.src}:${pg.pageNo}`);
      if (page) return { obj: page, rotate: (pg.pdfPage.rotate + rotation) % 360 };
      // Unreadable by pdf-lib (damaged or unusual): a high-resolution render.
      const src = await renderPdfPageAt(pg.pdfPage, rotation, fullWmm, FALLBACK_DPI);
      const obj = await out.embedPng(await canvasPng(src.canvas));
      src.canvas.width = 0;
      return { obj, rotate: 0 };
    }
    // Image pages: the file's own JPEG or PNG data when it matches what the
    // browser decoded (an EXIF-rotated photo doesn't), else lossless PNG.
    const file = state.sourceFiles[pg.src];
    let obj = null;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const jpeg = PnP.jpegInfo(bytes);
      // Only an upright greyscale or RGB JPEG shows as its bytes say.
      if (jpeg && jpeg.orientation === 1 && (jpeg.components === 1 || jpeg.components === 3)) obj = await out.embedJpg(bytes);
      else if (file.type === 'image/png') obj = await out.embedPng(bytes);
    } catch (err) {
      obj = null;
    }
    if (!obj || obj.width !== pg.canvas.width || obj.height !== pg.canvas.height) {
      obj = await out.embedPng(await canvasPng(pg.canvas));
    }
    return { obj, rotate: rotation };
  }

  const get = (pg, fullWmm) => {
    const key = `${pg.src}:${pg.pageNo}:${pg.rotation || 0}`;
    if (!cache.has(key)) cache.set(key, embed(pg, fullWmm));
    return cache.get(key);
  };
  return { prepare, get };
}

async function canvasPng(canvas) {
  const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode a page image.'))), 'image/png'));
  return blob.arrayBuffer();
}

// A PDF with one page per sheet side.
async function sidesToPdf(cfg, sides, what = 'PDF') {
  const geo = gridGeometry(cfg);
  const out = await PDFLib.PDFDocument.create();
  const font = await out.embedFont(PDFLib.StandardFonts.Helvetica);
  const sources = sourceEmbedder(out);
  loadingText.textContent = `Reading source pages for the ${what}...`;
  await sources.prepare(sides.flatMap((side) => side.cells.filter((c) => c.page !== null).map((c) => state.pages[c.page])));
  const sheetW = cfg.sheetW * PT_PER_MM, sheetH = cfg.sheetH * PT_PER_MM;
  // mm from the sheet's top-left -> PDF points from its bottom-left
  const px = (mm) => mm * PT_PER_MM;
  const py = (mm) => sheetH - mm * PT_PER_MM;

  for (let s = 0; s < sides.length; s++) {
    loadingText.textContent = `Building ${what} page ${s + 1}/${sides.length}...`;
    const page = out.addPage([sheetW, sheetH]);

    for (const cell of sides[s].cells) {
      if (cell.page === null) continue; // blank booklet page
      const x = geo.cellX(cell.col), y = geo.cellY(cell.row);
      const pg = state.pages[cell.page];
      const p = placePage(pageInfo(pg), cfg, cell);
      if (p.dw) drawPlaced(page, await sources.get(pg, p.fullWmm), cfg, cell, p, x, y, px, py);
      if (cfg.pageNumEnabled) drawPageNumber(page, font, cfg, String(cell.page + cfg.pageNumStart), x, y, cell.rot, px, py);
      drawBorder(page, cfg, x, y, px, py);
    }

    for (const l of markLines(cfg, geo)) {
      page.drawLine({
        start: { x: px(l.x1), y: py(l.y1) },
        end: { x: px(l.x2), y: py(l.y2) },
        thickness: MARK_WIDTH * PT_PER_MM,
        color: PDFLib.rgb(0, 0, 0),
        dashArray: l.fold ? [PT_PER_MM, PT_PER_MM] : undefined,
      });
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  return new Blob([await out.save({ useObjectStreams: false })], { type: 'application/pdf' });
}

// Draw a placed page: the whole source, positioned so its visible part lands
// on the placement, clipped to that placement.
function drawPlaced(page, emb, cfg, cell, p, cellX, cellY, px, py) {
  // The whole (rotated) source and the visible part, in mm within the cell.
  const full = { w: p.dw / p.sw, h: p.dh / p.sh };
  full.x = p.dx - p.sx * full.w;
  full.y = p.dy - p.sy * full.h;
  let vis = { x: p.dx, y: p.dy, w: p.dw, h: p.dh };
  let src = full;
  if (cell.rot === 180) { // upside-down zine page: mirrored within the cell
    const flip = (r) => ({ x: cfg.pageW - r.x - r.w, y: cfg.pageH - r.y - r.h, w: r.w, h: r.h });
    vis = flip(vis);
    src = flip(full);
  }
  const turn = (emb.rotate + (cell.rot || 0)) % 360; // clockwise
  // Rectangle the source covers on the sheet, in points.
  const L = px(cellX + src.x), B = py(cellY + src.y + src.h);
  const W = src.w * PT_PER_MM, H = src.h * PT_PER_MM;
  // pdf-lib turns counter-clockwise about the drawing's own bottom-left
  // corner, so place that corner where it ends up after the turn.
  const at = {
    0: { x: L, y: B, width: W, height: H },
    90: { x: L, y: B + H, width: H, height: W },
    180: { x: L + W, y: B + H, width: W, height: H },
    270: { x: L + W, y: B, width: H, height: W },
  }[turn];
  page.pushOperators(
    PDFLib.pushGraphicsState(),
    PDFLib.rectangle(px(cellX + vis.x), py(cellY + vis.y + vis.h), vis.w * PT_PER_MM, vis.h * PT_PER_MM),
    PDFLib.clip(),
    PDFLib.endPath(),
  );
  const opts = { ...at, rotate: PDFLib.degrees(-turn) };
  if (emb.obj instanceof PDFLib.PDFEmbeddedPage) page.drawPage(emb.obj, opts);
  else page.drawImage(emb.obj, opts);
  page.pushOperators(PDFLib.popGraphicsState());
}

// rot 180: the page is upside down (zine), so is its number.
function drawPageNumber(page, font, cfg, text, x, y, rot, px, py) {
  const size = cfg.pageNumSize;
  const width = font.widthOfTextAtSize(text, size) / PT_PER_MM;
  // Where the text starts (left end of its baseline), as for an upright page.
  let tx;
  if (cfg.pageNumPos.endsWith('left')) tx = x + cfg.pageNumOffset;
  else if (cfg.pageNumPos.endsWith('right')) tx = x + cfg.pageW - cfg.pageNumOffset - width;
  else tx = x + cfg.pageW / 2 - width / 2;
  const ty = cfg.pageNumPos.startsWith('top')
    ? y + cfg.pageNumOffset + size / PT_PER_MM
    : y + cfg.pageH - cfg.pageNumOffset;
  const color = pdfColor(cfg.pageNumColor);
  if (rot === 180) {
    // Turn the start point about the cell's centre and write upside down.
    page.drawText(text, { x: px(2 * x + cfg.pageW - tx), y: py(2 * y + cfg.pageH - ty), size, font, color, rotate: PDFLib.degrees(180) });
  } else {
    page.drawText(text, { x: px(tx), y: py(ty), size, font, color });
  }
}

function drawBorder(page, cfg, x, y, px, py) {
  if (cfg.borderStyle === 'none') return;
  const { pageW, pageH, borderStyle, borderWidth } = cfg;
  const dotted = borderStyle === 'dotted' || borderStyle === 'double-dotted';
  const rect = (rx, ry, w, h) => page.drawRectangle({
    x: px(rx), y: py(ry + h), width: w * PT_PER_MM, height: h * PT_PER_MM,
    borderColor: pdfColor(cfg.borderColor),
    borderWidth,
    borderDashArray: dotted ? [0.5 * PT_PER_MM, 0.5 * PT_PER_MM] : undefined,
  });
  rect(x, y, pageW, pageH);
  if (borderStyle === 'double' || borderStyle === 'double-dotted') {
    const off = (borderWidth / PT_PER_MM) * 2;
    rect(x + off, y + off, pageW - 2 * off, pageH - 2 * off);
  }
}
