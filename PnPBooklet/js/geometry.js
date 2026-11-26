// Shared layout logic used by both the live preview and the PDF export:
// reading the settings, turning pages into printed sheet sides (grid or
// saddle-stitch booklet order), page rotation, and cell border drawing.

function readConfig() {
  const v = (id) => document.getElementById(id).value;
  const f = (id) => parseFloat(v(id)) || 0;
  const mode = v('mode');
  const saddle = mode === 'saddle';
  const cfg = {
    mode,
    sheetW: f('sheetW'),
    sheetH: f('sheetH'),
    pageW: f('pageW'),
    pageH: f('pageH'),
    cols: Math.max(1, parseInt(v('cols')) || 1),
    rows: Math.max(1, parseInt(v('rows')) || 1),
    pair: 1, // pages kept together (no gap between them): 2 for booklet spreads
    direction: saddle ? 'lr-tb' : v('direction'),
    duplex: mode === 'grid' ? v('duplex') : 'off',
    pageOrder: mode === 'grid' ? v('pageOrder') : 'sheet',
    sigPages: saddle ? Math.max(0, parseInt(v('sigPages')) || 0) : 0,
    creep: saddle ? Math.max(0, f('creep')) : 0,
    gutter: mode === 'zine' ? 0 : Math.max(0, f('gutter')),
    borderStyle: v('borderStyle'),
    borderWidth: f('borderWidth'),
    borderColor: v('borderColor'),
    colGap: f('colGap'),
    rowGap: f('rowGap'),
    cropTop: f('cropTop'),
    cropBottom: f('cropBottom'),
    cropLeft: f('cropLeft'),
    cropRight: f('cropRight'),
    scaleMode: v('scaleMode'),
    marks: v('marks') === 'on',
    pageNumEnabled: v('pageNumEnabled') === 'on',
    pageNumPos: v('pageNumPos'),
    pageNumSize: f('pageNumSize'),
    pageNumStart: parseInt(v('pageNumStart')) || 0,
    pageNumColor: v('pageNumColor'),
    pageNumOffset: f('pageNumOffset'),
  };
  if (mode === 'zine') {
    // Eight pages, 4 × 2, filling the sheet.
    Object.assign(cfg, { cols: 4, rows: 2, pageW: cfg.sheetW / 4, pageH: cfg.sheetH / 2, colGap: 0, rowGap: 0, duplex: 'off', direction: 'lr-tb' });
  }
  if (saddle) {
    // A booklet sheet side is a spread of two pages side by side. As many
    // spreads as fit go on each printed sheet (cut apart after printing), and
    // the grid shrinks to what the booklet needs so it stays centred.
    const spreads = bookletSheetCount(state.pages.length);
    const fit = (sheet, item, gap) => Math.max(1, Math.floor((sheet + gap) / (item + gap)));
    const across = Math.min(fit(cfg.sheetW, 2 * cfg.pageW, cfg.colGap), spreads);
    const down = Math.min(fit(cfg.sheetH, cfg.pageH, cfg.rowGap), Math.ceil(spreads / across));
    cfg.pair = 2;
    cfg.cols = 2 * across;
    cfg.rows = down;
  }
  return cfg;
}

// Folded sheets in a saddle-stitch booklet of `pageCount` pages (4 pages each).
function bookletSheetCount(pageCount) {
  return Math.max(1, Math.ceil(pageCount / 4));
}

// Pages in each signature (a multiple of 4); the whole booklet when unset.
function signaturePages(cfg, pageCount) {
  const total = bookletSheetCount(pageCount) * 4;
  return cfg.sigPages > 0 ? Math.min(total, Math.ceil(cfg.sigPages / 4) * 4) : total;
}

// Every folded sheet of the booklet in print order. A long booklet is split
// into signatures: small booklets, each folded on its own and then stacked.
// Blank pages (null) pad the end. Each sheet:
// { sig, sheet (0 = outermost of its signature), front: [left, right], back: [left, right] }
function bookletSheets(cfg, pageCount) {
  const total = bookletSheetCount(pageCount) * 4;
  const per = signaturePages(cfg, pageCount);
  const real = (i) => (i < pageCount ? i : null);
  const sheets = [];
  for (let start = 0, sig = 0; start < total; start += per, sig++) {
    const size = Math.min(per, total - start);
    for (let s = 0; s < size / 4; s++) {
      sheets.push({
        sig,
        sheet: s,
        front: [real(start + size - 1 - 2 * s), real(start + 2 * s)],
        back: [real(start + 2 * s + 1), real(start + size - 2 - 2 * s)],
      });
    }
  }
  return sheets;
}

// Which printer duplex setting puts the backs where buildSides puts them:
// backs are mirrored left-to-right, i.e. the sheet turns over its left/right edge.
function flipEdge(cfg) {
  return cfg.sheetW > cfg.sheetH ? 'short' : 'long';
}

// Grid position of every cell on a sheet side, in mm from the top-left.
// Gaps go between groups of `pair` cells (single pages, or booklet spreads).
function gridGeometry(cfg) {
  const pair = cfg.pair || 1;
  const groups = Math.ceil(cfg.cols / pair);
  const gridW = cfg.cols * cfg.pageW + (groups - 1) * cfg.colGap;
  const gridH = cfg.rows * cfg.pageH + (cfg.rows - 1) * cfg.rowGap;
  const offsetX = (cfg.sheetW - gridW) / 2;
  const offsetY = (cfg.sheetH - gridH) / 2;
  return {
    gridW,
    gridH,
    offsetX,
    offsetY,
    overflows: gridW > cfg.sheetW + 0.01 || gridH > cfg.sheetH + 0.01,
    cellX: (col) => offsetX + col * cfg.pageW + Math.floor(col / pair) * cfg.colGap,
    cellY: (row) => offsetY + row * (cfg.pageH + cfg.rowGap),
  };
}

// Cut and fold marks, in mm on the sheet: [{ x1, y1, x2, y2, fold }]. They
// sit outside the grid, in line with every edge to cut (each page, or each
// booklet spread) and, dashed, with every booklet spine to fold.
const MARK_GAP = 1.5; // mm between the grid and a mark
const MARK_LEN = 5;
const MARK_WIDTH = 0.2; // line width, mm
function markLines(cfg, geo) {
  if (!cfg.marks) return [];
  if (cfg.mode === 'zine') {
    // The one cut: along the long fold, between the middle two pages.
    const y = geo.cellY(1);
    return [{ x1: geo.cellX(1), y1: y, x2: geo.cellX(3), y2: y, fold: false }];
  }
  const lines = [];
  const top = geo.offsetY, bottom = geo.offsetY + geo.gridH;
  const left = geo.offsetX, right = geo.offsetX + geo.gridW;
  const vertical = (x, fold) => lines.push(
    { x1: x, y1: top - MARK_GAP - MARK_LEN, x2: x, y2: top - MARK_GAP, fold },
    { x1: x, y1: bottom + MARK_GAP, x2: x, y2: bottom + MARK_GAP + MARK_LEN, fold },
  );
  const horizontal = (y) => lines.push(
    { x1: left - MARK_GAP - MARK_LEN, y1: y, x2: left - MARK_GAP, y2: y, fold: false },
    { x1: right + MARK_GAP, y1: y, x2: right + MARK_GAP + MARK_LEN, y2: y, fold: false },
  );
  const unique = (values) => [...new Map(values.map((v) => [v.toFixed(3), v])).values()];
  const pair = cfg.pair || 1;
  const xs = [], ys = [];
  for (let c = 0; c < cfg.cols; c += pair) xs.push(geo.cellX(c), geo.cellX(c) + pair * cfg.pageW);
  for (let r = 0; r < cfg.rows; r++) ys.push(geo.cellY(r), geo.cellY(r) + cfg.pageH);
  unique(xs).forEach((x) => vertical(x, false));
  unique(ys).forEach(horizontal);
  if (cfg.mode === 'saddle') {
    for (let c = 0; c < cfg.cols; c += 2) vertical(geo.cellX(c) + cfg.pageW, true);
  }
  return lines;
}

// Largest cols × rows of the current page size that fit on the sheet.
function maxGridThatFits(cfg) {
  const fit = (sheet, page, gap) => Math.max(1, Math.floor((sheet + gap) / (page + gap)));
  return { cols: fit(cfg.sheetW, cfg.pageW, cfg.colGap), rows: fit(cfg.sheetH, cfg.pageH, cfg.rowGap) };
}

// Every printed side, in print order: [{ label, cells: [{ row, col, page }] }]
// where page is an index into state.pages, or null for a blank.
// Two-sided output puts a sheet's back right after its front, with every back
// cell mirrored left-to-right so it lands behind its front (see flipEdge).
function buildSides(cfg, pageCount) {
  const sides = [];
  const mirror = (col) => cfg.cols - 1 - col;
  if (cfg.mode === 'saddle') {
    const folded = bookletSheets(cfg, pageCount);
    const across = cfg.cols / 2;
    const perSheet = across * cfg.rows;
    for (let first = 0, sheet = 1; first < folded.length; first += perSheet, sheet++) {
      const front = [], back = [];
      for (let s = first; s < Math.min(first + perSheet, folded.length); s++) {
        const k = s - first;
        const row = Math.floor(k / across);
        const left = 2 * (k % across);
        const f = folded[s];
        // Creep: inner sheets stick out at the open edge once folded, and
        // trimming eats their margin, so their pages move toward the spine.
        const creep = f.sheet * cfg.creep;
        front.push(
          { row, col: left, page: f.front[0], shift: creep, spine: 'right' },
          { row, col: left + 1, page: f.front[1], shift: -creep, spine: 'left' },
        );
        back.push(
          { row, col: mirror(left + 1), page: f.back[0], shift: creep, spine: 'right' },
          { row, col: mirror(left), page: f.back[1], shift: -creep, spine: 'left' },
        );
      }
      sides.push({ label: `Sheet ${sheet} · front`, face: 'front', cells: front });
      sides.push({ label: `Sheet ${sheet} · back`, face: 'back', cells: back });
    }
    return sides;
  }
  if (cfg.mode === 'zine') {
    // The classic one-sheet zine: the top row upside down, so that folded
    // the long way it reads back cover 8 behind 7, 2 behind cover 1, …
    const top = [4, 3, 2, 1], bottom = [5, 6, 7, 0];
    for (let first = 0, zine = 1; first < Math.max(1, pageCount); first += 8, zine++) {
      const real = (i) => (first + i < pageCount ? first + i : null);
      const cells = [];
      top.forEach((p, col) => cells.push({ row: 0, col, page: real(p), rot: 180 }));
      bottom.forEach((p, col) => cells.push({ row: 1, col, page: real(p) }));
      sides.push({ label: `Zine ${zine}`, cells });
    }
    return sides;
  }
  const order = getCellOrder(cfg.rows, cfg.cols, cfg.direction);
  const perSheet = order.length;
  // Which page (or front/back pair) goes in cell i of sheet s. Cut and stack:
  // each cell position holds a run of consecutive pages through the sheets,
  // so once the printed stack is cut, each pile is in order and the piles
  // stack in cell order.
  const itemAt = (count, s, i) => {
    const sheets = Math.ceil(count / perSheet);
    return cfg.pageOrder === 'stack' ? i * sheets + s : s * perSheet + i;
  };
  if (cfg.duplex === 'alternate' || cfg.duplex === 'halves') {
    // Pair each front page with its back page.
    const pairs = [];
    if (cfg.duplex === 'alternate') {
      for (let i = 0; i < pageCount; i += 2) pairs.push([i, i + 1 < pageCount ? i + 1 : null]);
    } else {
      const fronts = Math.ceil(pageCount / 2);
      for (let i = 0; i < fronts; i++) pairs.push([i, fronts + i < pageCount ? fronts + i : null]);
    }
    const sheets = Math.ceil(pairs.length / perSheet);
    for (let s = 0, sheet = 1; s < sheets; s++, sheet++) {
      const front = [], back = [];
      order.forEach(([row, col], i) => {
        const pair = pairs[itemAt(pairs.length, s, i)];
        if (!pair) return;
        // Bound on the left of the front, so on the right of the back.
        front.push({ row, col, page: pair[0], spine: 'left' });
        if (pair[1] !== null) back.push({ row, col: mirror(col), page: pair[1], spine: 'right' });
      });
      sides.push({ label: `Sheet ${sheet} · front`, face: 'front', cells: front });
      sides.push({ label: `Sheet ${sheet} · back`, face: 'back', cells: back });
    }
    return sides;
  }
  // Single-sided, or double-sided with independent pages: every side is
  // filled in the same order. The grid is centred, so a back's cells line up
  // with its front's.
  const both = cfg.duplex === 'pages';
  const count = Math.ceil(pageCount / perSheet);
  const total = both ? count + (count % 2) : count; // a back for the last front
  for (let s = 0; s < total; s++) {
    const cells = [];
    const back = both && s % 2 === 1;
    order.forEach(([row, col], i) => {
      const page = itemAt(pageCount, s, i);
      if (s < count && page < pageCount) cells.push({ row, col, page, spine: back ? 'right' : 'left' });
    });
    if (both) {
      const sheet = Math.floor(s / 2) + 1;
      sides.push({ label: `Sheet ${sheet} · ${back ? 'back' : 'front'}`, face: back ? 'back' : 'front', cells });
    } else {
      sides.push({ label: `Sheet ${s + 1}`, cells });
    }
  }
  return sides;
}

// Grid cell order for the grid mode
function getCellOrder(r, c, direction) {
  const cells = [];
  if (direction === 'lr-tb') {
    for (let row = 0; row < r; row++)
      for (let col = 0; col < c; col++)
        cells.push([row, col]);
  } else if (direction === 'tb-lr') {
    for (let col = 0; col < c; col++)
      for (let row = 0; row < r; row++)
        cells.push([row, col]);
  } else if (direction === 'rl-tb') {
    for (let row = 0; row < r; row++)
      for (let col = c - 1; col >= 0; col--)
        cells.push([row, col]);
  } else if (direction === 'tb-rl') {
    for (let col = c - 1; col >= 0; col--)
      for (let row = 0; row < r; row++)
        cells.push([row, col]);
  }
  return cells;
}

// Copy of a canvas rotated clockwise by 0/90/180/270 degrees.
function rotateCanvas(src, rotation) {
  if (!rotation) return src;
  const out = document.createElement('canvas');
  const quarter = rotation % 180 !== 0;
  out.width = quarter ? src.height : src.width;
  out.height = quarter ? src.width : src.height;
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

// A page's thumbnail with its rotation applied, for the page strip.
function thumbSource(pg) {
  const rotation = pg.rotation || 0;
  if (!pg._thumb || pg._thumb.rotation !== rotation) {
    const canvas = rotateCanvas(pg.thumb, rotation);
    pg._thumb = { rotation, canvas, width: canvas.width, height: canvas.height };
  }
  return pg._thumb;
}

// Full-resolution source for an image page, with its rotation applied (cached).
function previewSource(pg) {
  const rotation = pg.rotation || 0;
  if (!pg._rotated || pg._rotated.rotation !== rotation) {
    const canvas = rotateCanvas(pg.canvas, rotation);
    pg._rotated = { rotation, canvas, width: canvas.width, height: canvas.height };
  }
  return pg._rotated;
}

// Recent PDF page renders for the preview, so paging back and forth doesn't
// re-render. Only a few are kept: a long PDF must not hold every page.
const RENDER_CACHE_SIZE = 12;
const renderCache = new Map(); // key -> Promise<{ canvas, width, height }>

// A page drawn at least `widthPx` wide (its full, uncropped width), rotated.
// Image pages use the image itself.
function pageSource(pg, widthPx) {
  if (!pg.pdfPage) return Promise.resolve(previewSource(pg));
  const rotation = pg.rotation || 0;
  const bucket = Math.max(256, Math.ceil(widthPx / 256) * 256); // don't re-render for small resizes
  const key = `${pg.src}:${pg.pageNo}:${rotation}:${bucket}`;
  let entry = renderCache.get(key);
  if (entry) {
    renderCache.delete(key); // most recently used goes last
  } else {
    entry = (async () => {
      const total = (pg.pdfPage.rotate + rotation) % 360;
      const base = pg.pdfPage.getViewport({ scale: 1, rotation: total });
      const vp = pg.pdfPage.getViewport({ scale: bucket / base.width, rotation: total });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      await pg.pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      return { canvas, width: canvas.width, height: canvas.height };
    })();
    entry.catch(() => renderCache.delete(key)); // try again next time
  }
  renderCache.set(key, entry);
  // Dropped renders are freed once nothing draws them any more.
  while (renderCache.size > RENDER_CACHE_SIZE) renderCache.delete(renderCache.keys().next().value);
  return entry;
}

// A page's shape as drawn (its rotation applied): { aspect, wMm, hMm }, the
// mm size null when the file doesn't record it (PDFs always do; images do
// when they carry a PnPTools size note).
function pageInfo(pg) {
  const rotation = pg.rotation || 0;
  if (pg.pdfPage) {
    const vp = pg.pdfPage.getViewport({ scale: 1, rotation: (pg.pdfPage.rotate + rotation) % 360 });
    return { aspect: vp.width / vp.height, wMm: (vp.width * 25.4) / 72, hMm: (vp.height * 25.4) / 72 };
  }
  const quarter = rotation % 180 !== 0;
  const w = quarter ? pg.canvas.height : pg.canvas.width;
  const h = quarter ? pg.canvas.width : pg.canvas.height;
  const mm = pg.sizeMm && (quarter ? { w: pg.sizeMm.h, h: pg.sizeMm.w } : pg.sizeMm);
  return { aspect: w / h, wMm: mm ? mm.w : null, hMm: mm ? mm.h : null };
}

// The source's size in mm for cropping: its recorded size, else what the
// crop and page size imply (stretch), keeping its proportions otherwise.
function sourceMm(info, cfg) {
  if (info.wMm) return { w: info.wMm, h: info.hMm };
  const w = cfg.pageW + cfg.cropLeft + cfg.cropRight;
  return { w, h: cfg.scaleMode === 'stretch' ? cfg.pageH + cfg.cropTop + cfg.cropBottom : w / info.aspect };
}

// Proportions (w/h) of a page after its crop.
function croppedAspect(info, cfg) {
  const src = sourceMm(info, cfg);
  const w = Math.max(0.01, src.w - cfg.cropLeft - cfg.cropRight);
  const h = Math.max(0.01, src.h - cfg.cropTop - cfg.cropBottom);
  return w / h;
}

// Where a page goes in its cell. Returns the part of the source drawn, as
// fractions of the whole (rotated) source { sx, sy, sw, sh }; where it goes,
// in mm from the cell's top-left { dx, dy, dw, dh } (dw 0: nothing shows);
// and fullWmm, the width the whole source prints at (to render it sharp).
// Scale: stretch fills the cell, fit keeps the proportions inside it, fill
// keeps them and covers the cell, trimming what overflows. The cell's
// `shift` (mm, booklet creep) then moves the page sideways within the cell.
function placePage(info, cfg, cell = {}) {
  const { pageW, pageH } = cfg;
  const src = sourceMm(info, cfg);
  const sx = Math.min(Math.max(cfg.cropLeft / src.w, 0), 0.99);
  const sy = Math.min(Math.max(cfg.cropTop / src.h, 0), 0.99);
  const sw = Math.max(0.01, 1 - sx - cfg.cropRight / src.w);
  const sh = Math.max(0.01, 1 - sy - cfg.cropBottom / src.h);
  // The page fills its cell less the gutter on the cell's spine side.
  const gutter = cell.spine ? Math.min(cfg.gutter || 0, pageW * 0.9) : 0;
  const box = { x: cell.spine === 'left' ? gutter : 0, y: 0, w: pageW - gutter, h: pageH };
  const ratio = (sw * src.w) / (sh * src.h);
  let dw = box.w, dh = box.h;
  if (cfg.scaleMode === 'fit' || cfg.scaleMode === 'fill') {
    const boxIsWider = box.w / box.h > ratio;
    if (boxIsWider === (cfg.scaleMode === 'fit')) { dh = box.h; dw = box.h * ratio; }
    else { dw = box.w; dh = box.w / ratio; }
  }
  const placed = { sx, sy, sw, sh, dx: box.x + (box.w - dw) / 2, dy: box.y + (box.h - dh) / 2, dw, dh };
  const fitted = clipPlaced(placed, box);
  if (cell.shift && fitted.dw) {
    fitted.dx += cell.shift;
    Object.assign(fitted, clipPlaced(fitted, { x: 0, y: 0, w: pageW, h: pageH }));
  }
  return { ...fitted, fullWmm: dw / sw };
}

// Trim a placement to a rectangle (mm in the cell), trimming its source too.
function clipPlaced(p, r) {
  const kx = p.sw / p.dw, ky = p.sh / p.dh;
  const x0 = Math.max(p.dx, r.x), x1 = Math.min(p.dx + p.dw, r.x + r.w);
  const y0 = Math.max(p.dy, r.y), y1 = Math.min(p.dy + p.dh, r.y + r.h);
  if (x1 - x0 < 1e-6 || y1 - y0 < 1e-6) return { ...p, dw: 0, dh: 0 };
  return {
    sx: p.sx + (x0 - p.dx) * kx, sw: (x1 - x0) * kx, dx: x0, dw: x1 - x0,
    sy: p.sy + (y0 - p.dy) * ky, sh: (y1 - y0) * ky, dy: y0, dh: y1 - y0,
  };
}

// The largest page with the first page's (cropped) proportions that the
// current layout fits on the sheet.
function pageSizeFromSource(cfg, pg) {
  const aspect = croppedAspect(pageInfo(pg), cfg);
  let availW, availH;
  if (cfg.mode === 'saddle') {
    availW = cfg.sheetW / 2;
    availH = cfg.sheetH;
  } else {
    const cols = Math.max(1, parseInt(document.getElementById('cols').value) || 1);
    const rows = Math.max(1, parseInt(document.getElementById('rows').value) || 1);
    availW = (cfg.sheetW - (cols - 1) * cfg.colGap) / cols;
    availH = (cfg.sheetH - (rows - 1) * cfg.rowGap) / rows;
  }
  const w = Math.min(availW, availH * aspect);
  const round = (v) => Math.floor(v * 10) / 10;
  return { w: round(w), h: round(w / aspect) };
}

// Shared draw borders utility
function drawBorders(ctx, x, y, w, h, style, lineWidth, color, scale) {
  if (style === 'none') return;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth * scale;

  if (style === 'solid') {
    ctx.setLineDash([]);
    ctx.strokeRect(x, y, w, h);
  } else if (style === 'dotted') {
    ctx.setLineDash([2 * scale, 2 * scale]);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
  } else if (style === 'double') {
    const offset = lineWidth * scale * 2;
    ctx.setLineDash([]);
    ctx.strokeRect(x, y, w, h);
    ctx.strokeRect(x + offset, y + offset, w - 2 * offset, h - 2 * offset);
  } else if (style === 'double-dotted') {
    const offset = lineWidth * scale * 2;
    ctx.setLineDash([2 * scale, 2 * scale]);
    ctx.strokeRect(x, y, w, h);
    ctx.strokeRect(x + offset, y + offset, w - 2 * offset, h - 2 * offset);
    ctx.setLineDash([]);
  }
}
