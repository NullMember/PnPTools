// Every tool that makes images or printable sheets exports PDF, PNG or JPEG.
const fs = require('node:fs');
const zlib = require('node:zlib');
const { test, expect, download, makeCardImages } = require('./helpers');

const bytesOf = (file) => [...fs.readFileSync(file.path)];
// Pages of a PDF made by PnP.imagesToPdf (uncompressed, so readable).
const pdfPages = (file) => (fs.readFileSync(file.path, 'latin1').match(/\/Type \/Page\b/g) || []).length;
const mediaBoxes = (file) => [...fs.readFileSync(file.path, 'latin1').matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [+m[1], +m[2]]);
const imageInfo = (page, file) => page.evaluate(async (b) => {
  const blob = new Blob([new Uint8Array(b)]);
  const bmp = await createImageBitmap(blob);
  return { w: bmp.width, h: bmp.height, dpi: await PnP.readImageDpi(blob) };
}, bytesOf(file));

test.describe('card images', () => {
  test('Bleed: all cards as one PDF, a page each at the card size with bleed', async ({ page }) => {
    await page.goto('PnPBleed/index.html');
    const img = await makeCardImages(page);
    await page.setInputFiles('#imageInput', [img.alpha, img.opaque]);
    await expect(page.locator('#downloadAllBtn')).toBeEnabled();
    await page.selectOption('#exportFormat', 'pdf');
    const pdf = await download(page, () => page.click('#downloadAllBtn'));
    expect(pdf.name).toBe('cards-with-bleed.pdf');
    expect(fs.readFileSync(pdf.path, 'latin1').startsWith('%PDF')).toBe(true);
    expect(pdfPages(pdf)).toBe(2);
    // 63 × 88 mm plus 2 × 2 mm of bleed, in points.
    mediaBoxes(pdf).forEach(([w, h]) => {
      expect(w).toBeCloseTo((67 / 25.4) * 72, 0);
      expect(h).toBeCloseTo((92 / 25.4) * 72, 0);
    });
  });

  test('Bleed: one card as JPEG', async ({ page }) => {
    await page.goto('PnPBleed/index.html');
    const img = await makeCardImages(page);
    await page.setInputFiles('#imageInput', [img.opaque]);
    await expect(page.locator('#downloadBtn')).toBeEnabled();
    await page.selectOption('#exportFormat', 'jpeg');
    const jpg = await download(page, () => page.click('#downloadBtn'));
    expect(jpg.name).toBe('Plain_bleed.jpg');
    expect(fs.readFileSync(jpg.path).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  test('Align: all cards as a PDF', async ({ page }) => {
    await page.goto('PnPAlign/index.html');
    const img = await makeCardImages(page);
    await page.setInputFiles('#fileInput', [img.opaque, img.alpha]);
    await expect(page.locator('#downloadAllZipBtn')).toBeEnabled();
    await page.selectOption('#exportFormat', 'application/pdf');
    const pdf = await download(page, () => page.click('#downloadAllZipBtn'));
    expect(pdf.name).toBe('aligned_cards.pdf');
    expect(pdfPages(pdf)).toBe(2);
  });

  test('CardCrop: cropped cards as a PDF, a page per card', async ({ page }) => {
    await page.goto('PnPCardCrop/index.html');
    const img = await makeCardImages(page);
    await page.setInputFiles('#pdfFile', img.opaque);
    await expect(page.locator('#pdfFileName')).toContainText('Plain.png');
    await page.fill('#rows', '1');
    await page.fill('#columns', '1');
    await page.click('#page_no_back');
    await page.selectOption('#outputFormat', 'pdf');
    await page.getByRole('button', { name: 'Crop cards' }).click();
    await expect(page.getByText('✓ Done!')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('#downloadLink')).toContainText('(PDF)');
    const pdf = await download(page, () => page.click('#downloadLink'));
    expect(pdf.name).toBe('Plain_cards.pdf');
    expect(pdfPages(pdf)).toBe(1);
    const [[w, h]] = mediaBoxes(pdf);
    expect(w).toBeCloseTo((63 / 25.4) * 72, 0); // the card size
    expect(h).toBeCloseTo((88 / 25.4) * 72, 0);
  });
});

test.describe('image PDFs keep the image quality', () => {
  // Every stream in a PDF, inflated when it is deflated.
  const streams = (buf) => {
    const out = [];
    const text = buf.toString('latin1');
    const re = /<<([^]*?)>>\s*stream\r?\n/g;
    let m;
    while ((m = re.exec(text))) {
      const start = m.index + m[0].length;
      const len = +/\/Length (\d+)/.exec(m[1])[1];
      const data = buf.subarray(start, start + len);
      out.push({ dict: m[1], data: /FlateDecode/.test(m[1]) ? zlib.inflateSync(data) : data });
    }
    return out;
  };

  test('a JPEG goes in byte for byte', async ({ page }) => {
    await page.goto('PnPBleed/index.html');
    const { jpeg, pdf } = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 63; c.height = 88;
      const g = c.getContext('2d');
      g.fillStyle = '#2a6'; g.fillRect(0, 0, 63, 88);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
      const out = await PnP.imagesToPdf([{ name: 'a.jpg', blob }]);
      return { jpeg: [...new Uint8Array(await blob.arrayBuffer())], pdf: [...new Uint8Array(await out.arrayBuffer())] };
    });
    const images = streams(Buffer.from(pdf)).filter((s) => /\/Subtype \/Image/.test(s.dict));
    expect(images).toHaveLength(1);
    expect(images[0].dict).toMatch(/DCTDecode/);
    expect(images[0].data.equals(Buffer.from(jpeg))).toBe(true);
  });

  test('Layout: a JPEG card goes into the sheet PDF byte for byte', async ({ page }) => {
    await page.goto('PnPLayout/index.html');
    const jpeg = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 744; c.height = 1039; // 63 × 88 mm at 300 DPI
      const g = c.getContext('2d');
      g.fillStyle = '#36c'; g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#fff'; g.font = '200px sans-serif'; g.fillText('A', 300, 600);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
      return [...new Uint8Array(await blob.arrayBuffer())];
    });
    const bytes = Buffer.from(jpeg);
    await page.setInputFiles('#imageInput', { name: 'Card.jpg', mimeType: 'image/jpeg', buffer: bytes });
    await expect(page.locator('#status')).toContainText('1 piece(s) on 1 sheet(s)');
    const pdf = await download(page, () => page.click('#downloadPdf'));
    expect(fs.readFileSync(pdf.path).includes(bytes)).toBe(true);
  });

  test('a PNG goes in lossless, transparency and all', async ({ page }) => {
    await page.goto('PnPBleed/index.html');
    const { rgba, pdf } = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 40; c.height = 30;
      const g = c.getContext('2d');
      // Noise that JPEG could not keep exactly, and a half-transparent corner.
      const d = g.createImageData(40, 30);
      for (let i = 0; i < d.data.length; i += 4) {
        d.data[i] = (i * 7) % 256; d.data[i + 1] = (i * 13) % 256; d.data[i + 2] = (i * 29) % 256;
        d.data[i + 3] = i < 400 ? 128 : 255;
      }
      g.putImageData(d, 0, 0);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const back = g.getImageData(0, 0, 40, 30).data; // what the image holds after encoding
      const out = await PnP.imagesToPdf([{ name: 'a.png', blob }]);
      return { rgba: [...back], pdf: [...new Uint8Array(await out.arrayBuffer())] };
    });
    const all = streams(Buffer.from(pdf));
    const image = all.find((s) => /\/SMask/.test(s.dict));
    const mask = all.find((s) => /\/Subtype \/Image/.test(s.dict) && /DeviceGray/.test(s.dict));
    expect(image.dict).toMatch(/FlateDecode/);
    const rgb = [], alpha = [];
    for (let i = 0; i < rgba.length; i += 4) { rgb.push(rgba[i], rgba[i + 1], rgba[i + 2]); alpha.push(rgba[i + 3]); }
    expect([...mask.data]).toEqual(alpha);
    // Colours match exactly where the image is opaque (premultiplied-alpha
    // decoding may round the half-transparent ones).
    const opaque = (arr) => arr.filter((_, i) => alpha[Math.floor(i / 3)] === 255);
    expect(opaque([...image.data])).toEqual(opaque(rgb));
  });
});

test.describe('printable sheets', () => {
  test('Layout: a sheet as a PNG at 300 DPI', async ({ page }) => {
    await page.goto('PnPLayout/index.html');
    const img = await makeCardImages(page);
    await page.setInputFiles('#imageInput', [img.alpha]);
    await expect(page.locator('#status')).toContainText('1 piece(s) on 1 sheet(s)');
    await page.selectOption('#exportFormat', 'png');
    const png = await download(page, () => page.click('#downloadPdf'));
    expect(png.name).toBe('Sticker_layout.png');
    const info = await imageInfo(page, png);
    expect(info.w).toBe(2480); // A4 at 300 DPI
    expect(info.h).toBe(3508);
    expect(Math.round(info.dpi)).toBe(300);
  });

  test('TuckBox: the box sheets as JPEG', async ({ page }) => {
    await page.goto('PnPTuckBox/index.html');
    await page.selectOption('#exportFormat', 'jpeg');
    const out = await download(page, () => page.click('#downloadPdf'));
    expect(out.name).toMatch(/\.(jpg|zip)$/);
    const head = fs.readFileSync(out.path).subarray(0, 2);
    expect(head.equals(Buffer.from([0xff, 0xd8])) || head.equals(Buffer.from('PK'))).toBe(true);
  });

  test('Booklet: several sheet sides as PNGs in a zip', async ({ page }) => {
    await page.goto('PnPBooklet/index.html');
    const img = await makeCardImages(page);
    await page.setInputFiles('#fileInput', [img.alpha, img.opaque, img.alpha, img.opaque]);
    await expect(page.locator('#downloadBtn')).toBeEnabled();
    await page.selectOption('#exportFormat', 'png');
    const zip = await download(page, () => page.click('#downloadBtn'));
    expect(zip.name).toMatch(/\.zip$/);
    const names = [...new Set([...fs.readFileSync(zip.path).toString('latin1').matchAll(/[\w -]+\.png/g)].map((m) => m[0]))];
    expect(names.length).toBe(2); // 4 pages, 2 to a sheet
  });
});
