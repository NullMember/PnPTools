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
    duplex: saddle ? 'off' : v('duplex'),
    borderStyle: v('borderStyle'),
    borderWidth: f('borderWidth'),
    borderColor: v('borderColor'),
    colGap: f('colGap'),
    rowGap: f('rowGap'),
    cropTop: f('cropTop'),
    cropBottom: f('cropBottom'),
    cropLeft: f('cropLeft'),
    cropRight: f('cropRight'),
    pageNumEnabled: v('pageNumEnabled') === 'on',
    pageNumPos: v('pageNumPos'),
    pageNumSize: f('pageNumSize'),
    pageNumStart: parseInt(v('pageNumStart')) || 0,
    pageNumColor: v('pageNumColor'),
    pageNumOffset: f('pageNumOffset'),
  };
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
    const n = bookletSheetCount(pageCount) * 4;
    const real = (i) => (i < pageCount ? i : null);
    const across = cfg.cols / 2;
    const perSheet = across * cfg.rows;
    const spreads = n / 4;
    for (let first = 0, sheet = 1; first < spreads; first += perSheet, sheet++) {
      const front = [], back = [];
      for (let s = first; s < Math.min(first + perSheet, spreads); s++) {
        const k = s - first;
        const row = Math.floor(k / across);
        const left = 2 * (k % across);
        front.push(
          { row, col: left, page: real(n - 1 - 2 * s) },
          { row, col: left + 1, page: real(2 * s) },
        );
        back.push(
          { row, col: mirror(left + 1), page: real(2 * s + 1) },
          { row, col: mirror(left), page: real(n - 2 - 2 * s) },
        );
      }
      sides.push({ label: `Sheet ${sheet} · front`, cells: front });
      sides.push({ label: `Sheet ${sheet} · back`, cells: back });
    }
    return sides;
  }
  const order = getCellOrder(cfg.rows, cfg.cols, cfg.direction);
  const perSheet = order.length;
  if (cfg.duplex === 'alternate' || cfg.duplex === 'halves') {
    // Pair each front page with its back page.
    const pairs = [];
    if (cfg.duplex === 'alternate') {
      for (let i = 0; i < pageCount; i += 2) pairs.push([i, i + 1 < pageCount ? i + 1 : null]);
    } else {
      const fronts = Math.ceil(pageCount / 2);
      for (let i = 0; i < fronts; i++) pairs.push([i, fronts + i < pageCount ? fronts + i : null]);
    }
    for (let first = 0, sheet = 1; first < pairs.length; first += perSheet, sheet++) {
      const front = [], back = [];
      order.forEach(([row, col], i) => {
        const pair = pairs[first + i];
        if (!pair) return;
        front.push({ row, col, page: pair[0] });
        if (pair[1] !== null) back.push({ row, col: mirror(col), page: pair[1] });
      });
      sides.push({ label: `Sheet ${sheet} · front`, cells: front });
      sides.push({ label: `Sheet ${sheet} · back`, cells: back });
    }
    return sides;
  }
  const count = Math.ceil(pageCount / perSheet);
  for (let s = 0; s < count; s++) {
    const cells = [];
    order.forEach(([row, col], i) => {
      const page = s * perSheet + i;
      if (page < pageCount) cells.push({ row, col, page });
    });
    sides.push({ label: `Sheet ${s + 1}`, cells });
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

// Crop rectangle (source pixels) for a page drawn into a cell of the given size.
function cropRect(src, cfg) {
  const origW = cfg.pageW + cfg.cropLeft + cfg.cropRight;
  const origH = cfg.pageH + cfg.cropTop + cfg.cropBottom;
  return {
    sx: (cfg.cropLeft / origW) * src.width,
    sy: (cfg.cropTop / origH) * src.height,
    sw: (cfg.pageW / origW) * src.width,
    sh: (cfg.pageH / origH) * src.height,
  };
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
