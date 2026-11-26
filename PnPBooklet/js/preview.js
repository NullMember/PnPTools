// Live canvas preview: one sheet side at a time, with navigation between
// sides and a warning when the grid doesn't fit the sheet.

let previewTimer = null;
let previewSide = 0;

function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(updatePreview, 80);
}

function updatePreview() {
  updateModeUI();
  if (state.pages.length === 0) return;
  generatePreviewSheet().catch((err) => {
    console.error(err);
    PnP.toast(`Could not draw the preview: ${err.message}`, 'error');
  });
}

// Show the controls the layout mode uses.
function updateModeUI() {
  const mode = document.getElementById('mode').value;
  const show = (id, on) => { document.getElementById(id).hidden = !on; };
  show('gridPanel', mode === 'grid');
  show('directionPanel', mode === 'grid');
  show('bookletPanel', mode === 'saddle');
  show('pagePanel', mode !== 'zine'); // a zine's pages are an eighth of the sheet
  show('spacingPanel', mode !== 'zine');
  show('duplexOutputGroup', mode === 'saddle' || (mode === 'grid' && document.getElementById('duplex').value !== 'off'));
}

// PDF pages are rendered for each preview, so a newer preview can start
// before an older one finishes; only the newest is shown.
let previewToken = 0;

async function generatePreviewSheet() {
  const token = ++previewToken;
  const cfg = readConfig();
  const geo = gridGeometry(cfg);
  const sides = buildSides(cfg, state.pages.length);
  previewSide = Math.min(previewSide, sides.length - 1);
  const side = sides[previewSide];

  const previewScale = Math.min((previewArea.clientWidth - 56) / (cfg.sheetW * MM_TO_PX), 1.5);
  const canvasW = Math.round(cfg.sheetW * MM_TO_PX * previewScale);
  const canvasH = Math.round(cfg.sheetH * MM_TO_PX * previewScale);
  const pxPerMM = canvasW / cfg.sheetW;

  // Render the side's pages at the size they're drawn (sharper on HiDPI).
  const places = side.cells.map((cell) => (cell.page === null ? null : placePage(pageInfo(state.pages[cell.page]), cfg, cell)));
  const dpr = window.devicePixelRatio || 1;
  const sources = await Promise.all(side.cells.map(({ page }, i) => (page === null ? null : pageSource(state.pages[page], places[i].fullWmm * pxPerMM * dpr))));
  if (token !== previewToken) return;

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasW, canvasH);

  side.cells.forEach(({ row, col, page, rot }, i) => {
    const x = geo.cellX(col) * pxPerMM;
    const y = geo.cellY(row) * pxPerMM;
    const w = cfg.pageW * pxPerMM;
    const h = cfg.pageH * pxPerMM;
    ctx.save();
    if (rot) { // upside-down zine page: turn the cell about its centre
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }
    drawCell(x, y, w, h, page, i);
    ctx.restore();
  });

  function drawCell(x, y, w, h, page, i) {
    if (page === null) {
      // Blank page added to complete the booklet
      ctx.save();
      ctx.strokeStyle = '#d0d4e4';
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(x, y, w, h);
      ctx.fillStyle = '#9aa0b8';
      ctx.font = `${Math.max(10, 12 * previewScale)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('blank', x + w / 2, y + h / 2);
      ctx.restore();
      return;
    }

    const src = sources[i];
    const p = places[i];
    if (p.dw) {
      ctx.drawImage(src.canvas, p.sx * src.width, p.sy * src.height, p.sw * src.width, p.sh * src.height,
        x + p.dx * pxPerMM, y + p.dy * pxPerMM, p.dw * pxPerMM, p.dh * pxPerMM);
    }
    drawBorders(ctx, x, y, w, h, cfg.borderStyle, cfg.borderWidth, cfg.borderColor, pxPerMM / MM_TO_PT);

    if (cfg.pageNumEnabled) {
      const fontSize = cfg.pageNumSize * (pxPerMM / MM_TO_PT);
      const offsetPx = cfg.pageNumOffset * pxPerMM;
      ctx.font = `${fontSize}px sans-serif`;
      ctx.fillStyle = cfg.pageNumColor;
      ctx.textBaseline = cfg.pageNumPos.startsWith('top') ? 'top' : 'bottom';
      let tx;
      if (cfg.pageNumPos.endsWith('left')) {
        ctx.textAlign = 'left';
        tx = x + offsetPx;
      } else if (cfg.pageNumPos.endsWith('right')) {
        ctx.textAlign = 'right';
        tx = x + w - offsetPx;
      } else {
        ctx.textAlign = 'center';
        tx = x + w / 2;
      }
      const ty = cfg.pageNumPos.startsWith('top') ? y + offsetPx : y + h - offsetPx;
      ctx.fillText(String(page + cfg.pageNumStart), tx, ty);
    }
  }

  ctx.save();
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = Math.max(1, MARK_WIDTH * pxPerMM);
  for (const l of markLines(cfg, geo)) {
    ctx.setLineDash(l.fold ? [1 * pxPerMM, 1 * pxPerMM] : []);
    ctx.beginPath();
    ctx.moveTo(l.x1 * pxPerMM, l.y1 * pxPerMM);
    ctx.lineTo(l.x2 * pxPerMM, l.y2 * pxPerMM);
    ctx.stroke();
  }
  ctx.restore();

  // Show where the sheet ends when the grid spills over it.
  if (geo.overflows) {
    ctx.save();
    ctx.strokeStyle = '#e03131';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, canvasW - 2, canvasH - 2);
    ctx.restore();
  }

  previewArea.innerHTML = '';
  emptyState.style.display = 'none';
  const stack = document.createElement('div');
  stack.className = 'preview-stack';

  const nav = document.createElement('div');
  nav.className = 'preview-nav';
  const prev = navButton('‹', 'Previous side', previewSide > 0, () => { previewSide--; updatePreview(); });
  const next = navButton('›', 'Next side', previewSide < sides.length - 1, () => { previewSide++; updatePreview(); });
  const info = document.createElement('span');
  info.textContent = `${side.label} · ${previewSide + 1} of ${sides.length} side(s)`;
  nav.append(prev, info, next);
  stack.appendChild(nav);

  if (geo.overflows) {
    const warn = document.createElement('div');
    warn.className = 'status error';
    warn.textContent = `The pages don't fit the sheet. Reduce the grid, gaps or page size${cfg.mode === 'grid' ? ', or use “Fit grid to sheet”' : ''}.`;
    stack.appendChild(warn);
  }
  if (cfg.mode === 'zine') {
    const hint = document.createElement('div');
    hint.className = 'input-hint';
    const blanks = sides.length * 8 - state.pages.length;
    hint.textContent = 'Print single-sided. Fold the sheet in half the long way, cut the fold between the middle two pages'
      + `${cfg.marks ? ' (the marked line)' : ''}, open it, fold it the long way again, push the ends together and fold it into an 8-page zine.`
      + `${cfg.sheetW < cfg.sheetH ? ' A landscape sheet gives the usual page shape.' : ''}`
      + `${blanks ? ` ${blanks} blank page(s) added.` : ''}`;
    stack.appendChild(hint);
  } else if (cfg.mode === 'saddle' || cfg.duplex !== 'off') {
    const hint = document.createElement('div');
    hint.className = 'input-hint';
    const flip = duplexOutput(cfg) === 'one'
      ? `Print double-sided, flipping on the ${flipEdge(cfg)} edge`
      : 'Print the fronts file, put the stack back turned over left to right and print the backs file (try one sheet first)';
    if (cfg.mode === 'saddle') {
      const count = state.pages.length;
      const folded = bookletSheetCount(count);
      const blanks = folded * 4 - count;
      const per = signaturePages(cfg, count);
      const sigs = Math.ceil((folded * 4) / per);
      const cut = cfg.cols > 2 || cfg.rows > 1 ? `, cut the ${folded} booklet sheets apart` : '';
      const fold = sigs > 1
        ? `. Make ${sigs} signatures of up to ${per} pages: stack each one's sheets in order (its first sheet outermost) and fold it, then stack the signatures in order and bind them`
        : `${cut ? `${cut}, stack them in order (sheet 1 outermost)` : ''}, fold and staple`;
      hint.textContent = `${flip}${sigs > 1 ? cut : ''}${fold}.${blanks ? ` ${blanks} blank page(s) added.` : ''}`;
    } else {
      hint.textContent = cfg.duplex === 'pages'
        ? `${flip}. The backs carry the next pages, in the same order as the fronts, on the same grid.`
        : `${flip}. Each back prints behind its front.`;
    }
    stack.appendChild(hint);
  }

  const wrapper = document.createElement('div');
  wrapper.className = 'preview-page';
  wrapper.appendChild(canvas);
  stack.appendChild(wrapper);
  previewArea.appendChild(stack);
}

function navButton(text, label, enabled, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'btn-secondary btn-small';
  b.textContent = text;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.disabled = !enabled;
  b.addEventListener('click', onClick);
  return b;
}

window.addEventListener('resize', schedulePreview);
