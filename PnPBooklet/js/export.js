// PDF export: builds the full multi-sheet PDF via jsPDF, one PDF page per
// printed sheet side (grid or saddle-stitch order, see geometry.js).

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

// rot 180: the page is upside down (zine), so is its number.
function drawPageNumber(pdf, cfg, numText, x_mm, y_mm, rot = 0) {
  pdf.setFontSize(cfg.pageNumSize);
  pdf.setTextColor(cfg.pageNumColor);
  // Where the text starts (left end of its baseline), as for an upright page.
  const width = pdf.getTextWidth(numText);
  let tx_mm;
  if (cfg.pageNumPos.endsWith('left')) tx_mm = x_mm + cfg.pageNumOffset;
  else if (cfg.pageNumPos.endsWith('right')) tx_mm = x_mm + cfg.pageW - cfg.pageNumOffset - width;
  else tx_mm = x_mm + cfg.pageW / 2 - width / 2;
  const fontH_mm = cfg.pageNumSize * 0.352778;
  const ty_mm = cfg.pageNumPos.startsWith('top')
    ? y_mm + cfg.pageNumOffset + fontH_mm
    : y_mm + cfg.pageH - cfg.pageNumOffset;
  if (rot === 180) {
    // Turn the start point about the cell's centre and write upside down.
    pdf.text(numText, 2 * x_mm + cfg.pageW - tx_mm, 2 * y_mm + cfg.pageH - ty_mm, { angle: 180 });
  } else {
    pdf.text(numText, tx_mm, ty_mm);
  }
}

function drawPdfBorder(pdf, cfg, x_mm, y_mm) {
  if (cfg.borderStyle === 'none') return;
  const { pageW, pageH, borderStyle, borderWidth } = cfg;
  pdf.setDrawColor(cfg.borderColor);
  pdf.setLineWidth(borderWidth * 0.352778); // pt to mm
  const dotted = borderStyle === 'dotted' || borderStyle === 'double-dotted';
  pdf.setLineDashPattern(dotted ? [0.5, 0.5] : [], 0);
  pdf.rect(x_mm, y_mm, pageW, pageH, 'S');
  if (borderStyle === 'double' || borderStyle === 'double-dotted') {
    const off = borderWidth * 0.352778 * 2;
    pdf.rect(x_mm + off, y_mm + off, pageW - 2 * off, pageH - 2 * off, 'S');
  }
  pdf.setLineDashPattern([], 0);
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

// A PDF with one page per sheet side.
async function sidesToPdf(cfg, sides, what = 'PDF') {
  const geo = gridGeometry(cfg);
  const outputDpi = parseFloat(document.getElementById('outputDpi').value) || 300;
  const usePng = document.getElementById('imageFormat').value === 'png';

  const { jsPDF } = window.jspdf;
  const orientation = cfg.sheetW > cfg.sheetH ? 'l' : 'p';
  const pdf = new jsPDF({ orientation, unit: 'mm', format: [cfg.sheetW, cfg.sheetH] });

  for (let s = 0; s < sides.length; s++) {
    loadingText.textContent = `Building ${what} page ${s + 1}/${sides.length}...`;
    if (s > 0) pdf.addPage([cfg.sheetW, cfg.sheetH], orientation);

    for (const cell of sides[s].cells) {
      const { row, col, page } = cell;
      if (page === null) continue; // blank booklet page
      const x_mm = geo.cellX(col);
      const y_mm = geo.cellY(row);

      const pg = state.pages[page];
      const p = placePage(pageInfo(pg), cfg, cell);
      if (p.dw) {
        const src = pg.pdfPage
          ? await renderPdfPageAt(pg.pdfPage, pg.rotation, p.fullWmm, outputDpi)
          : previewSource(pg); // image pages are kept at full resolution
        const sw = p.sw * src.width, sh = p.sh * src.height;
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = Math.max(1, Math.round(sw));
        cropCanvas.height = Math.max(1, Math.round(sh));
        cropCanvas.getContext('2d').drawImage(src.canvas, p.sx * src.width, p.sy * src.height, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);
        if (pg.pdfPage) src.canvas.width = 0; // release the high-res render
        // An upside-down (zine) page: the image turned, its place mirrored in the cell.
        const image = cell.rot ? rotateCanvas(cropCanvas, 180) : cropCanvas;
        const dx = cell.rot ? cfg.pageW - p.dx - p.dw : p.dx;
        const dy = cell.rot ? cfg.pageH - p.dy - p.dh : p.dy;
        const dataURL = usePng ? image.toDataURL('image/png') : image.toDataURL('image/jpeg', 0.95);
        pdf.addImage(dataURL, usePng ? 'PNG' : 'JPEG', x_mm + dx, y_mm + dy, p.dw, p.dh, undefined, 'FAST');
      }

      if (cfg.pageNumEnabled) drawPageNumber(pdf, cfg, String(page + cfg.pageNumStart), x_mm, y_mm, cell.rot);
      drawPdfBorder(pdf, cfg, x_mm, y_mm);
    }

    const marks = markLines(cfg, geo);
    if (marks.length) {
      pdf.setDrawColor('#000000');
      pdf.setLineWidth(MARK_WIDTH);
      for (const l of marks) {
        pdf.setLineDashPattern(l.fold ? [1, 1] : [], 0);
        pdf.line(l.x1, l.y1, l.x2, l.y2);
      }
      pdf.setLineDashPattern([], 0);
    }

    await new Promise(r => setTimeout(r, 0));
  }
  return pdf.output('blob');
}
