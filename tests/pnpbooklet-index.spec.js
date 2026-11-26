// PnPBooklet (PnPBooklet/index.html): PDF pages, preview and export.
const fs = require('node:fs');
const zlib = require('node:zlib');
const { test, expect, download } = require('./helpers');

// A PDF of `n` card-sized pages, each filled with a colour, made in the page.
async function makePdf(page, n) {
  const b64 = await page.evaluate(async (n) => {
    const pt = (mm) => (mm * 72) / 25.4;
    const pdf = await PDFLib.PDFDocument.create();
    for (let i = 0; i < n; i++) {
      const p = pdf.addPage([pt(63), pt(88)]);
      p.drawRectangle({ x: 0, y: 0, width: pt(63), height: pt(88), color: PDFLib.rgb(40 / 255, (80 + i * 5) / 255, 200 / 255) });
      p.drawText(String(i + 1), { x: pt(20), y: pt(38), size: 40 });
    }
    return pdf.saveAsBase64();
  }, n);
  return { name: 'Rules.pdf', mimeType: 'application/pdf', buffer: Buffer.from(b64, 'base64') };
}

// A PDF's text with its compressed streams inflated, to look for drawing operators.
function pdfContent(path) {
  const raw = fs.readFileSync(path);
  let text = raw.toString('latin1');
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(raw.toString('latin1')))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    try { text += zlib.inflateSync(raw.subarray(start, end)).toString('latin1'); } catch (err) { /* not deflated */ }
  }
  return text;
}
const pageCount = (path) => (fs.readFileSync(path, 'latin1').match(/\/Type \/Page\b/g) || []).length;

const thumbs = (page) => page.locator('#pageThumbs .page-thumb');
const sideLabel = (page) => page.locator('.preview-nav span');

test.beforeEach(async ({ page }) => {
  await page.goto('PnPBooklet/index.html');
});

test('a long PDF keeps only small thumbnails in memory', async ({ page }) => {
  await page.setInputFiles('#fileInput', await makePdf(page, 20));
  await expect(thumbs(page)).toHaveCount(20);
  const stored = await page.evaluate(() => state.pages.reduce((n, p) => n + p.thumb.width * p.thumb.height + (p.canvas ? p.canvas.width * p.canvas.height : 0), 0));
  expect(stored).toBeLessThanOrEqual(20 * 160 * 160);
});

test('the preview draws the pages of the side shown, and pages through', async ({ page }) => {
  await page.setInputFiles('#fileInput', await makePdf(page, 20));
  await expect(sideLabel(page)).toContainText('1 of 10'); // two pages to a sheet by default
  // Middle of the first cell is the page's colour, not the white sheet.
  const colourAt = () => page.evaluate(() => {
    const c = document.querySelector('.preview-page canvas');
    const cfg = readConfig();
    const geo = gridGeometry(cfg);
    const k = c.width / cfg.sheetW;
    const [r, g, b] = c.getContext('2d').getImageData(Math.round((geo.cellX(0) + 5) * k), Math.round((geo.cellY(0) + 5) * k), 1, 1).data;
    return [r, g, b];
  });
  expect(await colourAt()).not.toEqual([255, 255, 255]);

  for (let i = 2; i <= 10; i++) {
    await page.getByRole('button', { name: 'Next side' }).click();
    await expect(sideLabel(page)).toContainText(`${i} of 10`);
  }
  expect(await colourAt()).not.toEqual([255, 255, 255]);
  expect(await page.evaluate(() => renderCache.size)).toBeLessThanOrEqual(12);
});

test('rotating a page turns its thumbnail', async ({ page }) => {
  await page.setInputFiles('#fileInput', await makePdf(page, 2));
  await expect(thumbs(page)).toHaveCount(2);
  await thumbs(page).first().hover();
  await page.getByRole('button', { name: 'Rotate page 1' }).click();
  const size = await page.evaluate(() => { const t = thumbSource(state.pages[0]); return [t.width, t.height]; });
  expect(size[0]).toBeGreaterThan(size[1]); // a portrait page lying on its side
});

test('exports a PDF with one page per sheet side', async ({ page }) => {
  await page.setInputFiles('#fileInput', await makePdf(page, 6));
  await expect(page.locator('#downloadBtn')).toBeEnabled();
  const pdf = await download(page, () => page.click('#downloadBtn'));
  expect(pdf.name).toBe('Rules_sheets.pdf');
  const text = fs.readFileSync(pdf.path, 'latin1');
  expect(text.startsWith('%PDF')).toBe(true);
  expect((text.match(/\/Type \/Page\b/g) || []).length).toBe(3); // 6 pages, 2 per side
});

// Type a length into the visible (unit display) field of a mm input.
async function setNumber(page, id, value) {
  await page.fill(`#${id}__display`, String(value));
  await page.locator(`#${id}__display`).dispatchEvent('change');
}

test('a booklet of small pages puts every booklet sheet on one printed sheet', async ({ page }) => {
  await page.selectOption('#mode', 'saddle');
  await setNumber(page, 'pageW', 60);
  await setNumber(page, 'pageH', 60);
  await page.setInputFiles('#fileInput', await makePdf(page, 9));
  // 9 pages → 12 booklet pages → 3 folded sheets, all on one A4 landscape sheet.
  await expect(sideLabel(page)).toContainText('Sheet 1 · front · 1 of 2');
  await expect(page.locator('.input-hint', { hasText: 'cut the 3 booklet sheets apart' })).toBeVisible();
  await expect(page.locator('.status.error')).toHaveCount(0);

  // Every back page is printed behind the page it follows in the booklet.
  const layout = await page.evaluate(() => {
    const cfg = readConfig();
    const geo = gridGeometry(cfg);
    return buildSides(cfg, state.pages.length).map((s) => s.cells.map((c) => ({ page: c.page, x: geo.cellX(c.col), y: geo.cellY(c.row) })));
  });
  expect(layout).toHaveLength(2);
  const [front, back] = layout;
  expect(front).toHaveLength(6);
  expect(back).toHaveLength(6);
  const at = (cells, p) => cells.find((c) => c.page === p);
  // (front page, the page on its back): 12 pages, so sheet 3 is 7|4 over 5|6.
  for (const [f, b] of [[0, 1], [2, 3], [4, 5], [7, 6]]) {
    const fc = at(front, f), bc = at(back, b);
    expect(bc.y).toBeCloseTo(fc.y);
    expect(bc.x).toBeCloseTo(297 - 60 - fc.x); // mirrored left to right
  }
  // The two pages of a spread touch, so the fold is between them.
  const spread = [at(front, 0), front.find((c) => c.page === null && c.y === at(front, 0).y && Math.abs(c.x - at(front, 0).x) === 60)];
  expect(spread[1]).toBeTruthy(); // page 12 (blank) sits next to page 1 on the cover

  const pdf = await download(page, () => page.click('#downloadBtn'));
  const text = fs.readFileSync(pdf.path, 'latin1');
  expect((text.match(/\/Type \/Page\b/g) || []).length).toBe(2);
});

test('a big booklet keeps one spread to a sheet', async ({ page }) => {
  await page.selectOption('#mode', 'saddle');
  await page.setInputFiles('#fileInput', await makePdf(page, 8)); // A5 pages on A4
  await expect(sideLabel(page)).toContainText('1 of 4');
  await expect(page.locator('.input-hint', { hasText: 'flipping on the short edge, fold and staple' })).toBeVisible();
});

test('grid prints fronts and backs on the two sides of one sheet', async ({ page }) => {
  await setNumber(page, 'pageW', 60);
  await setNumber(page, 'pageH', 60);
  await page.click('#fitGridBtn');
  await page.selectOption('#duplex', 'alternate');
  await page.setInputFiles('#fileInput', await makePdf(page, 6));
  await expect(sideLabel(page)).toContainText('Sheet 1 · front · 1 of 2');
  await expect(page.locator('.input-hint', { hasText: 'Each back prints behind its front' })).toBeVisible();

  const sides = await page.evaluate(() => {
    const cfg = readConfig();
    const geo = gridGeometry(cfg);
    return buildSides(cfg, state.pages.length).map((s) => s.cells.map((c) => ({ page: c.page, x: geo.cellX(c.col), y: geo.cellY(c.row) })));
  });
  const [front, back] = sides;
  expect(front.map((c) => c.page)).toEqual([0, 2, 4]);
  expect(back.map((c) => c.page)).toEqual([1, 3, 5]);
  front.forEach((fc, i) => {
    expect(back[i].y).toBeCloseTo(fc.y);
    expect(back[i].x).toBeCloseTo(297 - 60 - fc.x);
  });

  // First half fronts, second half backs.
  await page.selectOption('#duplex', 'halves');
  await expect.poll(() => page.evaluate(() => buildSides(readConfig(), state.pages.length).map((s) => s.cells.map((c) => c.page)))).toEqual([[0, 1, 2], [3, 4, 5]]);

  const pdf = await download(page, () => page.click('#downloadBtn'));
  const text = fs.readFileSync(pdf.path, 'latin1');
  expect((text.match(/\/Type \/Page\b/g) || []).length).toBe(2);
});

test('double-sided grid can fill the backs in the same order as the fronts', async ({ page }) => {
  await setNumber(page, 'pageW', 60);
  await setNumber(page, 'pageH', 60);
  await setNumber(page, 'sheetW', 210); // portrait A4
  await setNumber(page, 'sheetH', 297);
  await page.click('#fitGridBtn');
  await page.selectOption('#duplex', 'pages');
  const perSide = await page.evaluate(() => { const c = readConfig(); return c.cols * c.rows; });
  await page.setInputFiles('#fileInput', await makePdf(page, perSide + 2));
  await expect(sideLabel(page)).toContainText('Sheet 1 · front · 1 of 2');
  await expect(page.locator('.input-hint', { hasText: 'same order as the fronts' })).toBeVisible();

  const [front, back] = await page.evaluate(() => {
    const cfg = readConfig();
    const geo = gridGeometry(cfg);
    return buildSides(cfg, state.pages.length).map((s) => s.cells.map((c) => ({ page: c.page, x: geo.cellX(c.col), y: geo.cellY(c.row) })));
  });
  expect(front.map((c) => c.page)).toEqual([...Array(perSide).keys()]);
  expect(back.map((c) => c.page)).toEqual([perSide, perSide + 1]);
  // Left to right like the fronts, in the same grid cells.
  back.forEach((bc, i) => expect(bc).toEqual({ ...front[i], page: perSide + i }));

  const pdf = await download(page, () => page.click('#downloadBtn'));
  const text = fs.readFileSync(pdf.path, 'latin1');
  expect((text.match(/\/Type \/Page\b/g) || []).length).toBe(2);
});

// Colour of the preview at a point given in mm from the first cell's top-left.
function previewColourAt(page, xMm, yMm) {
  return page.evaluate(([xMm, yMm]) => {
    const c = document.querySelector('.preview-page canvas');
    const cfg = readConfig();
    const geo = gridGeometry(cfg);
    const k = c.width / cfg.sheetW;
    const [r, g, b] = c.getContext('2d').getImageData(Math.round((geo.cellX(0) + xMm) * k), Math.round((geo.cellY(0) + yMm) * k), 1, 1).data;
    return [r, g, b];
  }, [xMm, yMm]);
}
const WHITE = [255, 255, 255];

test('pages keep their proportions unless stretched', async ({ page }) => {
  await setNumber(page, 'pageH', 148); // square cells for 63×88 pages
  await page.setInputFiles('#fileInput', await makePdf(page, 2));
  await expect(sideLabel(page)).toContainText('1 of 1');
  // Fit: the page is narrower than the cell, so its sides stay blank.
  await expect.poll(() => previewColourAt(page, 5, 74)).toEqual(WHITE);
  expect(await previewColourAt(page, 74, 74)).not.toEqual(WHITE);

  await page.selectOption('#scaleMode', 'stretch');
  await expect.poll(() => previewColourAt(page, 5, 74)).not.toEqual(WHITE);

  await page.selectOption('#scaleMode', 'fill');
  await expect.poll(() => previewColourAt(page, 5, 74)).not.toEqual(WHITE);
  expect(await previewColourAt(page, 74, 1)).not.toEqual(WHITE);
});

test('the page size can be matched to the source pages', async ({ page }) => {
  await page.setInputFiles('#fileInput', await makePdf(page, 2));
  await expect(thumbs(page)).toHaveCount(2);
  await page.click('#matchPageBtn');
  // 63×88 pages, two across A4 landscape: as wide as half the sheet.
  await expect(page.locator('#pageW')).toHaveValue('148.5');
  const h = parseFloat(await page.locator('#pageH').inputValue());
  expect(h).toBeCloseTo(148.5 * 88 / 63, 0);
  await expect(page.locator('#pagePreset')).not.toHaveValue('a5');
});

// Colour of the preview at a point in mm on the sheet.
function sheetColourAt(page, xMm, yMm) {
  return page.evaluate(([xMm, yMm]) => {
    const c = document.querySelector('.preview-page canvas');
    const k = c.width / readConfig().sheetW;
    const [r, g, b] = c.getContext('2d').getImageData(Math.floor(xMm * k), Math.floor(yMm * k), 1, 1).data;
    return [r, g, b];
  }, [xMm, yMm]);
}

test('cut and fold marks frame the booklet spreads', async ({ page }) => {
  await page.selectOption('#mode', 'saddle');
  await setNumber(page, 'pageW', 60);
  await setNumber(page, 'pageH', 60);
  await page.setInputFiles('#fileInput', await makePdf(page, 9));
  await expect(sideLabel(page)).toContainText('1 of 2');
  // A4 landscape, 2×2 spreads of 120×60: grid from x 28.5 to 268.5, y 45 to 165.
  const foldX = 28.5 + 60, cutX = 28.5 + 120, markY = 45 - 3;
  expect(await sheetColourAt(page, cutX, markY)).toEqual(WHITE);

  await page.selectOption('#marks', 'on');
  await expect.poll(() => sheetColourAt(page, cutX, markY)).not.toEqual(WHITE);
  const lines = await page.evaluate(() => { const cfg = readConfig(); return markLines(cfg, gridGeometry(cfg)); });
  expect(lines.filter((l) => !l.fold)).toHaveLength(12); // 3 cut lines each way, marked at both ends
  const folds = lines.filter((l) => l.fold);
  expect(folds).toHaveLength(4); // 2 spines, marked top and bottom
  expect(folds.map((l) => l.x1).sort((a, b) => a - b)).toEqual([foldX, foldX, foldX + 120, foldX + 120]);
  // The marks stay outside the pages.
  expect(lines.every((l) => l.y2 <= 45 || l.y1 >= 165 || l.x2 <= 28.5 || l.x1 >= 268.5)).toBe(true);

  const pdf = await download(page, () => page.click('#downloadBtn'));
  expect(pdfContent(pdf.path)).toMatch(/\[[\d.]+ [\d.]+\] 0 d/); // the dashed fold marks
});

test('a long booklet is split into signatures', async ({ page }) => {
  await page.selectOption('#mode', 'saddle');
  await page.fill('#sigPages', '8');
  await page.setInputFiles('#fileInput', await makePdf(page, 20));
  await expect(sideLabel(page)).toContainText('1 of 10');
  await expect(page.locator('.input-hint', { hasText: 'Make 3 signatures of up to 8 pages' })).toBeVisible();
  const pages = await page.evaluate(() => buildSides(readConfig(), state.pages.length).map((s) => s.cells.map((c) => c.page)));
  expect(pages).toEqual([
    [7, 0], [1, 6], [5, 2], [3, 4], // pages 1–8
    [15, 8], [9, 14], [13, 10], [11, 12], // pages 9–16
    [19, 16], [17, 18], // pages 17–20
  ]);
  // 0 folds the whole booklet as one.
  await page.fill('#sigPages', '0');
  await expect.poll(() => page.evaluate(() => buildSides(readConfig(), state.pages.length)[0].cells.map((c) => c.page))).toEqual([19, 0]);
});

test('creep moves the pages of inner sheets toward the spine', async ({ page }) => {
  await page.selectOption('#mode', 'saddle');
  await page.selectOption('#scaleMode', 'stretch');
  await setNumber(page, 'creep', 0.5);
  await page.setInputFiles('#fileInput', await makePdf(page, 20)); // 5 folded sheets
  await expect(sideLabel(page)).toContainText('1 of 10');
  const placed = await page.evaluate(() => {
    const cfg = readConfig();
    return buildSides(cfg, state.pages.length).map((s) => s.cells.map((c) => {
      const p = placePage(pageInfo(state.pages[c.page]), cfg, c);
      return [c.col, +p.dx.toFixed(3), +p.dw.toFixed(3)];
    }));
  });
  expect(placed[0]).toEqual([[0, 0, 148], [1, 0, 148]]); // the outer sheet stays put
  // The innermost sheet (front and back): the left page moves right, the right page left.
  expect(placed[8]).toEqual([[0, 2, 146], [1, 0, 146]]);
  expect(placed[9]).toEqual([[0, 2, 146], [1, 0, 146]]);
  // Each sheet in a signature starts again from the outside.
  await page.fill('#sigPages', '8');
  await expect.poll(() => page.evaluate(() => buildSides(readConfig(), state.pages.length)[4].cells.map((c) => c.shift))).toEqual([0, -0]);
});

test('fronts and backs download as two files for single-sided printers', async ({ page }) => {
  await expect(page.locator('#duplexOutput')).toBeHidden(); // single-sided grid
  await page.selectOption('#mode', 'saddle');
  await page.selectOption('#duplexOutput', 'two-rev');
  await page.setInputFiles('#fileInput', await makePdf(page, 12)); // 3 folded sheets
  await expect(page.locator('.input-hint', { hasText: 'Print the fronts file' })).toBeVisible();

  const files = [];
  page.on('download', async (dl) => {
    const file = test.info().outputPath(dl.suggestedFilename());
    await dl.saveAs(file);
    files.push({ name: dl.suggestedFilename(), path: file });
  });
  await page.click('#downloadBtn');
  await expect.poll(() => files.length).toBe(2);
  expect(files.map((f) => f.name).sort()).toEqual(['Rules_booklet_backs.pdf', 'Rules_booklet_fronts.pdf']);
  for (const f of files) {
    const text = fs.readFileSync(f.path, 'latin1');
    expect((text.match(/\/Type \/Page\b/g) || []).length).toBe(3);
  }
  // The backs file holds the back sides, last sheet first.
  const backs = await page.evaluate(() => {
    const sides = buildSides(readConfig(), state.pages.length).filter((s) => s.face === 'back');
    return sides.map((s) => s.cells.map((c) => c.page));
  });
  expect(backs).toEqual([[1, 10], [3, 8], [5, 6]]);
});

test('a mini-zine puts 8 pages on one sheet, the top row upside down', async ({ page }) => {
  await page.selectOption('#mode', 'zine');
  await expect(page.locator('#pagePanel')).toBeHidden();
  await expect(page.locator('#gridPanel')).toBeHidden();
  await page.selectOption('#pageNumEnabled', 'on');
  await page.selectOption('#marks', 'on');
  await page.setInputFiles('#fileInput', await makePdf(page, 8));
  await expect(sideLabel(page)).toContainText('Zine 1 · 1 of 1');
  await expect(page.locator('.input-hint', { hasText: 'cut the fold between the middle two pages (the marked line)' })).toBeVisible();

  const cells = await page.evaluate(() => buildSides(readConfig(), state.pages.length)[0].cells.map((c) => [c.row, c.col, c.page, c.rot || 0]));
  expect(cells).toEqual([
    [0, 0, 4, 180], [0, 1, 3, 180], [0, 2, 2, 180], [0, 3, 1, 180],
    [1, 0, 5, 0], [1, 1, 6, 0], [1, 2, 7, 0], [1, 3, 0, 0],
  ]);
  // Pages fill the sheet: an eighth of A4 landscape each.
  const cfg = await page.evaluate(() => { const c = readConfig(); return [c.pageW, c.pageH]; });
  expect(cfg).toEqual([297 / 4, 105]);
  // The cut runs between the middle pages, along the long fold.
  const marks = await page.evaluate(() => { const c = readConfig(); return markLines(c, gridGeometry(c)); });
  expect(marks).toEqual([{ x1: 297 / 4, y1: 105, x2: 297 * 3 / 4, y2: 105, fold: false }]);
  // Page 5 (green 100) is drawn top left.
  const [r, g, b] = await sheetColourAt(page, 297 / 8, 52);
  expect(Math.abs(g - 100)).toBeLessThan(6);

  const pdf = await download(page, () => page.click('#downloadBtn'));
  expect(pdf.name).toBe('Rules_zine.pdf');
  const text = fs.readFileSync(pdf.path, 'latin1');
  expect((text.match(/\/Type \/Page\b/g) || []).length).toBe(1);
});

// [col, dx, dw] of every cell on every side.
function placements(page) {
  return page.evaluate(() => {
    const cfg = readConfig();
    return buildSides(cfg, state.pages.length).map((s) => s.cells.map((c) => {
      const p = placePage(pageInfo(state.pages[c.page]), cfg, c);
      return [c.col, +p.dx.toFixed(3), +p.dw.toFixed(3)];
    }));
  });
}

test('the gutter leaves room on the binding side of every page', async ({ page }) => {
  await page.selectOption('#scaleMode', 'stretch');
  await setNumber(page, 'gutter', 10);
  await page.setInputFiles('#fileInput', await makePdf(page, 4));
  await expect(sideLabel(page)).toContainText('1 of 2');
  // Single-sided grid: bound on the left.
  expect((await placements(page))[0]).toEqual([[0, 10, 138], [1, 10, 138]]);
  // Double-sided: the left of fronts, the right of backs.
  await page.selectOption('#duplex', 'alternate');
  await expect.poll(() => placements(page)).toEqual([[[0, 10, 138], [1, 10, 138]], [[1, 0, 138], [0, 0, 138]]]);
  // Booklet: toward the spine in the middle of each spread.
  await page.selectOption('#mode', 'saddle');
  await expect.poll(() => placements(page)).toEqual([[[0, 0, 138], [1, 10, 138]], [[0, 0, 138], [1, 10, 138]]]);
});

test('cut and stack orders pages so the cut piles stack in order', async ({ page }) => {
  await page.selectOption('#pageOrder', 'stack');
  await page.setInputFiles('#fileInput', await makePdf(page, 6));
  await expect(sideLabel(page)).toContainText('1 of 3');
  const pages = () => page.evaluate(() => buildSides(readConfig(), state.pages.length).map((s) => s.cells.map((c) => c.page)));
  // Left pile: pages 1–3, right pile: pages 4–6.
  expect(await pages()).toEqual([[0, 3], [1, 4], [2, 5]]);

  await page.selectOption('#duplex', 'alternate'); // fronts and backs stay together
  await expect.poll(pages).toEqual([[0, 4], [1, 5], [2], [3]]);
});

test('linked width and height keep the page proportions', async ({ page }) => {
  // Unlinked: the height stays.
  await setNumber(page, 'pageW', 100);
  await expect(page.locator('#pageH')).toHaveValue('210');
  await setNumber(page, 'pageW', 148);

  await page.getByLabel('Link width and height').check();
  await setNumber(page, 'pageW', 74); // half of A5
  await expect(page.locator('#pageH')).toHaveValue('105');
  await expect(page.locator('#pageH__display')).toHaveValue('105');
  await setNumber(page, 'pageH', 210);
  await expect(page.locator('#pageW')).toHaveValue('148');
  await expect(page.locator('#pagePreset')).toHaveValue('a5');
});

test('PDF pages go into the output as they are, not as pictures', async ({ page }) => {
  await page.setInputFiles('#fileInput', await makePdf(page, 2));
  const pdf = await download(page, () => page.click('#downloadBtn'));
  const content = pdfContent(pdf.path);
  expect(content).toMatch(/\/Subtype \/Form/); // the source pages, embedded
  expect(content).not.toMatch(/\/Subtype \/Image/); // nothing rasterised
  expect(content).toMatch(/\(1\) Tj|<[0-9A-F]+> Tj/); // the page's text is still text
});

test('JPEG pages keep their original image data', async ({ page }) => {
  const jpeg = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 300; c.height = 420;
    const g = c.getContext('2d');
    g.fillStyle = '#c33'; g.fillRect(0, 0, 300, 420);
    g.fillStyle = '#fff'; g.fillRect(50, 50, 100, 100);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  const bytes = Buffer.from(jpeg);
  await page.setInputFiles('#fileInput', { name: 'Page.jpg', mimeType: 'image/jpeg', buffer: bytes });
  const pdf = await download(page, () => page.click('#downloadBtn'));
  expect(fs.readFileSync(pdf.path).includes(bytes)).toBe(true);
});

test('a JPEG marked to be shown turned is redrawn as shown, not copied', async ({ page }) => {
  const jpeg = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 300; c.height = 420;
    const g = c.getContext('2d');
    g.fillStyle = '#c33'; g.fillRect(0, 0, 300, 210);
    g.fillStyle = '#33c'; g.fillRect(0, 210, 300, 210);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  // EXIF APP1 with Orientation = 3 (upside down), right after the start marker.
  const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 3, 0, 0, 0, 0, 0, 0]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 255]), payload]);
  const raw = Buffer.from(jpeg);
  const bytes = Buffer.concat([raw.subarray(0, 2), app1, raw.subarray(2)]);
  expect(await page.evaluate((b) => PnP.jpegInfo(new Uint8Array(b)), [...bytes])).toEqual({ components: 3, orientation: 3 });

  await page.setInputFiles('#fileInput', { name: 'Turned.jpg', mimeType: 'image/jpeg', buffer: bytes });
  const pdf = await download(page, () => page.click('#downloadBtn'));
  expect(fs.readFileSync(pdf.path).includes(raw.subarray(200, 400))).toBe(false); // not the stored data
});

// Colours of an exported PDF's first page at points given as fractions of the page.
async function exportedColours(page, path, points) {
  const b64 = fs.readFileSync(path).toString('base64');
  return page.evaluate(async ([b64, points]) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const doc = await pdfjsLib.getDocument({ data }).promise;
    const pg = await doc.getPage(1);
    const vp = pg.getViewport({ scale: 1 });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return points.map(([x, y]) => {
      const [r, g, b] = c.getContext('2d').getImageData(Math.round(x * c.width), Math.round(y * c.height), 1, 1).data;
      return r > 200 && b < 80 ? 'red' : b > 200 && r < 80 ? 'blue' : r > 230 && g > 230 && b > 230 ? 'white' : `${r},${g},${b}`;
    });
  }, [b64, points]);
}

test('turned and upside-down pages come out the right way round', async ({ page }) => {
  // A square page: red top half, blue bottom half.
  const b64 = await page.evaluate(async () => {
    const pdf = await PDFLib.PDFDocument.create();
    const p = pdf.addPage([200, 200]);
    p.drawRectangle({ x: 0, y: 100, width: 200, height: 100, color: PDFLib.rgb(1, 0, 0) });
    p.drawRectangle({ x: 0, y: 0, width: 200, height: 100, color: PDFLib.rgb(0, 0, 1) });
    return pdf.saveAsBase64();
  });
  await setNumber(page, 'sheetW', 100);
  await setNumber(page, 'sheetH', 100);
  await setNumber(page, 'pageW', 100);
  await setNumber(page, 'pageH', 100);
  await page.fill('#cols', '1');
  await page.setInputFiles('#fileInput', { name: 'Square.pdf', mimeType: 'application/pdf', buffer: Buffer.from(b64, 'base64') });
  await expect(thumbs(page)).toHaveCount(1);
  const sample = [[0.5, 0.1], [0.9, 0.5], [0.5, 0.9], [0.1, 0.5]]; // top, right, bottom, left
  const exportNow = async () => exportedColours(page, (await download(page, () => page.click('#downloadBtn'))).path, sample);

  expect((await exportNow()).filter((c, i) => i % 2 === 0)).toEqual(['red', 'blue']);
  const rotate = async () => {
    await thumbs(page).first().hover();
    await page.getByRole('button', { name: 'Rotate page 1' }).click();
  };
  await rotate(); // 90° clockwise: red on the right
  const turned = await exportNow();
  expect([turned[1], turned[3]]).toEqual(['red', 'blue']);
  await rotate(); // 180°
  const upside = await exportNow();
  expect([upside[0], upside[2]]).toEqual(['blue', 'red']);
  await rotate(); // 270°: red on the left
  const back = await exportNow();
  expect([back[1], back[3]]).toEqual(['blue', 'red']);
});

test('pages use paper sizes, and card sheets go to Layout', async ({ page }) => {
  await expect(page.locator('#pagePreset')).toHaveValue('a5');
  await expect(page.locator('#pagePreset option', { hasText: 'Poker' })).toHaveCount(0);
  await expect(page.locator('#sendSlot').getByRole('button', { name: /Layout/ })).toBeVisible();
});
