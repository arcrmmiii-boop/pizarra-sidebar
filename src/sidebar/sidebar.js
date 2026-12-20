(() => {
  const {
    PAGE_WIDTH,
    PAGE_HEIGHT,
    resolveStrokeColor,
    drawStroke,
    renderPage,
    getStrokesBounds,
  } = window.StrokeEngine;

  const desktop = window.pizarraDesktop || null;

  const sidebarShell = document.getElementById('sidebarShell');
  const canvasViewport = document.getElementById('canvasViewport');
  const sheet = document.getElementById('sheet');
  const mainCanvas = document.getElementById('mainCanvas');
  const liveCanvas = document.getElementById('liveCanvas');
  const mainCtx = mainCanvas.getContext('2d');
  const liveCtx = liveCanvas.getContext('2d');
  const pencilCursor = document.getElementById('pencilCursor');
  const emptyHint = document.getElementById('emptyHint');

  const qrToggleBtn = document.getElementById('qrToggleBtn');
  const ipadStatus = document.getElementById('ipadStatus');
  const copyBtn = document.getElementById('copyBtn');
  const themeBtn = document.getElementById('themeBtn');
  const sideBtn = document.getElementById('sideBtn');
  const collapseBtn = document.getElementById('collapseBtn');
  const expandBtn = document.getElementById('expandBtn');

  const prevPageBtn = document.getElementById('prevPageBtn');
  const nextPageBtn = document.getElementById('nextPageBtn');
  const addPageBtn = document.getElementById('addPageBtn');
  const pageCounter = document.getElementById('pageCounter');
  const followBtn = document.getElementById('followBtn');
  const paperBtn = document.getElementById('paperBtn');
  const undoBtn = document.getElementById('undoBtn');
  const clearBtn = document.getElementById('clearBtn');

  const qrOverlay = document.getElementById('qrOverlay');
  const closeQrBtn = document.getElementById('closeQrBtn');
  const openQrHintBtn = document.getElementById('openQrHintBtn');
  const qrImage = document.getElementById('qrImage');
  const ipadUrlText = document.getElementById('ipadUrlText');
  const bonjourTip = document.getElementById('bonjourTip');
  const toastEl = document.getElementById('toast');

  const THEMES = ['dark', 'light', 'glass'];
  const THEME_NAMES = { dark: 'Oscuro', light: 'Claro', glass: 'Vidrio translúcido' };
  const PAPER_ORDER = ['dots', 'lines', 'grid', 'none'];

  let state = {
    pages: [{ id: 'page-1', strokes: [], canUndo: false, canRedo: false }],
    activePageIndex: 0,
    paperStyle: 'dots',
  };

  let theme = localStorage.getItem('pizarra-mac-theme') || 'dark';
  let windowSide = 'right';
  let autoFollow = true;
  let hadIpadConnected = false;

  // Live streaming strokes keyed by strokeId
  const liveStrokes = new Map();

  let sheetWidthPx = 370;
  let sheetHeightPx = Math.round(sheetWidthPx * (PAGE_HEIGHT / PAGE_WIDTH));
  let scale = sheetWidthPx / PAGE_WIDTH;
  let dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  let ws = null;
  let reconnectTimer = null;
  let toastTimer = null;

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2000);
  }

  function applyTheme(next) {
    theme = next;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pizarra-mac-theme', theme);
    redrawMain();
    redrawLive();
  }

  function getRenderTheme() {
    return theme === 'light' ? 'light' : 'dark';
  }

  function getActivePage() {
    return state.pages[state.activePageIndex] || state.pages[0];
  }

  function updateUI() {
    const page = getActivePage();
    pageCounter.textContent = `${state.activePageIndex + 1} / ${state.pages.length}`;
    prevPageBtn.disabled = state.activePageIndex <= 0;
    nextPageBtn.disabled = state.activePageIndex >= state.pages.length - 1;
    undoBtn.disabled = !page || page.strokes.length === 0;
    sheet.setAttribute('data-paper', state.paperStyle || 'dots');
    followBtn.classList.toggle('active', autoFollow);

    const hasStrokes = (page && page.strokes.length > 0) || liveStrokes.size > 0;
    emptyHint.classList.toggle('hidden', hasStrokes);
  }

  function resizeCanvas() {
    const w = canvasViewport.clientWidth;
    if (w < 60) return;

    sheetWidthPx = w;
    sheetHeightPx = Math.round(sheetWidthPx * (PAGE_HEIGHT / PAGE_WIDTH));
    scale = sheetWidthPx / PAGE_WIDTH;
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    sheet.style.height = `${sheetHeightPx}px`;

    for (const c of [mainCanvas, liveCanvas]) {
      c.width = Math.round(sheetWidthPx * dpr);
      c.height = Math.round(sheetHeightPx * dpr);
    }

    mainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    liveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    redrawMain();
    redrawLive();
  }

  function redrawMain() {
    const page = getActivePage();
    renderPage(mainCtx, page ? page.strokes : [], sheetWidthPx, sheetHeightPx, scale, getRenderTheme());
  }

  function redrawLive() {
    liveCtx.clearRect(0, 0, sheetWidthPx, sheetHeightPx);
    const rt = getRenderTheme();
    for (const stroke of liveStrokes.values()) {
      if (stroke.tool !== 'eraser') {
        drawStroke(liveCtx, stroke, scale, rt);
      }
    }
  }

  function ensureLogicalYVisible(logicalY) {
    if (!autoFollow) return;
    const py = logicalY * scale;
    const viewTop = canvasViewport.scrollTop;
    const viewH = canvasViewport.clientHeight;
    const margin = 72;

    if (py < viewTop + margin) {
      canvasViewport.scrollTop = Math.max(0, py - margin);
    } else if (py > viewTop + viewH - margin) {
      canvasViewport.scrollTop = Math.min(sheetHeightPx - viewH, py - viewH + margin);
    }
  }

  function updateCursor(msg) {
    if (!msg.active || typeof msg.x !== 'number' || typeof msg.y !== 'number') {
      pencilCursor.classList.remove('visible');
      return;
    }
    const px = msg.x * scale;
    const py = msg.y * scale;
    pencilCursor.style.transform = `translate3d(${px - 6}px, ${py - 6}px, 0)`;
    pencilCursor.style.background = msg.tool === 'eraser'
      ? '#ef4444'
      : resolveStrokeColor(msg.color, getRenderTheme());
    pencilCursor.classList.add('visible');
    ensureLogicalYVisible(msg.y);
  }

  function updatePresence(counts) {
    const ipads = counts?.ipads ?? 0;
    const isConnected = ipads > 0;
    qrToggleBtn.classList.toggle('connected', isConnected);
    ipadStatus.textContent = isConnected
      ? (ipads > 1 ? `${ipads} iPads` : 'iPad conectado')
      : 'Conectar iPad';

    if (isConnected && !hadIpadConnected) {
      hadIpadConnected = true;
      qrOverlay.classList.add('hidden');
      showToast('iPad conectado en vivo');
    } else if (!isConnected) {
      hadIpadConnected = false;
    }
  }

  async function refreshConnectionInfo() {
    try {
      const info = desktop
        ? await desktop.getConnectionInfo()
        : await fetch('/api/info').then((r) => r.json());

      if (info.qrDataUrl) {
        qrImage.src = info.qrDataUrl;
      }
      ipadUrlText.textContent = info.ipadUrl || '';
      bonjourTip.textContent = info.bonjourUrl
        ? `También funciona vía ${info.bonjourUrl} (Wi-Fi o cable USB)`
        : '';
      updatePresence(info.counts);
    } catch {
      ipadUrlText.textContent = 'No se pudo obtener la dirección local';
    }
  }

  function openQr() {
    refreshConnectionInfo();
    qrOverlay.classList.remove('hidden');
  }

  function closeQr() {
    qrOverlay.classList.add('hidden');
  }

  async function copyCanvasAsPng() {
    const page = getActivePage();
    if (!page || page.strokes.length === 0) {
      showToast('La hoja está vacía');
      return;
    }

    const bounds = getStrokesBounds(page.strokes);
    if (!bounds) {
      showToast('No hay trazos para copiar');
      return;
    }

    const exportScale = 2; // Crisp Retina PNG
    const pad = 24;
    const minX = Math.max(0, bounds.minX - pad);
    const minY = Math.max(0, bounds.minY - pad);
    const w = Math.max(80, Math.ceil((bounds.maxX - minX + pad) * exportScale));
    const h = Math.max(80, Math.ceil((bounds.maxY - minY + pad) * exportScale));

    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const octx = off.getContext('2d');

    // Transparent background in glass mode, subtle solid backdrop in dark/light mode
    if (theme === 'dark') {
      octx.fillStyle = '#17171d';
      octx.fillRect(0, 0, w, h);
    } else if (theme === 'light') {
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, w, h);
    }

    octx.save();
    octx.translate(-minX * exportScale, -minY * exportScale);
    const rt = getRenderTheme();
    for (const stroke of page.strokes) {
      drawStroke(octx, stroke, exportScale, rt);
    }
    octx.restore();

    const dataUrl = off.toDataURL('image/png');

    if (desktop && desktop.copyImage) {
      const ok = await desktop.copyImage(dataUrl);
      showToast(ok ? 'PNG copiado al portapapeles' : 'No se pudo copiar');
      return;
    }

    // Fallback when running in browser preview
    try {
      const blob = await new Promise((resolve) => off.toBlob(resolve, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('PNG copiado al portapapeles');
    } catch {
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `pizarra-pagina-${state.activePageIndex + 1}.png`;
      a.click();
      showToast('PNG descargado');
    }
  }

  function applyWindowState(wsState) {
    if (!wsState) return;
    windowSide = wsState.side || windowSide;
    sidebarShell.classList.toggle('collapsed', !!wsState.collapsed);
    collapseBtn.style.transform = windowSide === 'left' ? 'rotate(180deg)' : 'none';
    if (!wsState.collapsed) {
      setTimeout(resizeCanvas, 60);
    }
  }

  // Controls
  qrToggleBtn.addEventListener('click', () => {
    if (qrOverlay.classList.contains('hidden')) openQr();
    else closeQr();
  });
  openQrHintBtn.addEventListener('click', openQr);
  closeQrBtn.addEventListener('click', closeQr);
  qrOverlay.addEventListener('click', (e) => {
    if (e.target === qrOverlay) closeQr();
  });

  copyBtn.addEventListener('click', copyCanvasAsPng);

  themeBtn.addEventListener('click', () => {
    const idx = THEMES.indexOf(theme);
    const next = THEMES[(idx + 1) % THEMES.length];
    applyTheme(next);
    showToast(`Tema: ${THEME_NAMES[next]}`);
  });

  sideBtn.addEventListener('click', async () => {
    const nextSide = windowSide === 'right' ? 'left' : 'right';
    if (desktop) {
      const updated = await desktop.setSide(nextSide);
      applyWindowState(updated);
      showToast(nextSide === 'left' ? 'Acoplada a la izquierda' : 'Acoplada a la derecha');
    } else {
      showToast('Disponible en la app de macOS');
    }
  });

  collapseBtn.addEventListener('click', async () => {
    if (desktop) {
      const updated = await desktop.toggleCollapse();
      applyWindowState(updated);
    }
  });

  expandBtn.addEventListener('click', async () => {
    if (desktop) {
      const updated = await desktop.toggleCollapse();
      applyWindowState(updated);
    }
  });

  followBtn.addEventListener('click', () => {
    autoFollow = !autoFollow;
    updateUI();
    showToast(autoFollow ? 'Seguimiento automático ON' : 'Seguimiento automático OFF');
  });

  paperBtn.addEventListener('click', () => {
    const idx = PAPER_ORDER.indexOf(state.paperStyle);
    const next = PAPER_ORDER[(idx + 1) % PAPER_ORDER.length];
    sendWS({ type: 'paper:set', paperStyle: next });
  });

  prevPageBtn.addEventListener('click', () => {
    if (state.activePageIndex > 0) {
      sendWS({ type: 'page:select', index: state.activePageIndex - 1 });
    }
  });

  nextPageBtn.addEventListener('click', () => {
    if (state.activePageIndex < state.pages.length - 1) {
      sendWS({ type: 'page:select', index: state.activePageIndex + 1 });
    }
  });

  addPageBtn.addEventListener('click', () => {
    sendWS({ type: 'page:add' });
    canvasViewport.scrollTop = 0;
  });

  undoBtn.addEventListener('click', () => sendWS({ type: 'undo' }));
  clearBtn.addEventListener('click', () => {
    sendWS({ type: 'clear' });
    showToast('Página limpiada');
  });

  // WebSocket sync
  function sendWS(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function connectWS() {
    clearTimeout(reconnectTimer);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws?role=sidebar`;
    ws = new WebSocket(url);

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'init':
        case 'state': {
          state = msg.state;
          liveStrokes.clear();
          updatePresence(state.counts);
          updateUI();
          redrawMain();
          redrawLive();
          break;
        }

        case 'presence': {
          updatePresence(msg.counts);
          break;
        }

        case 'stroke:start': {
          if (msg.pageIndex !== state.activePageIndex || !msg.stroke) break;
          const stroke = {
            ...msg.stroke,
            points: Array.isArray(msg.stroke.points) ? [...msg.stroke.points] : [],
          };
          liveStrokes.set(stroke.id, stroke);
          if (stroke.tool === 'eraser') {
            drawStroke(mainCtx, stroke, scale, getRenderTheme());
          } else {
            redrawLive();
          }
          if (stroke.points.length > 0) {
            ensureLogicalYVisible(stroke.points[0][1]);
          }
          updateUI();
          break;
        }

        case 'stroke:points': {
          const stroke = liveStrokes.get(msg.strokeId);
          if (!stroke || !Array.isArray(msg.points)) break;
          stroke.points.push(...msg.points);
          if (stroke.tool === 'eraser') {
            const tailStart = Math.max(0, stroke.points.length - msg.points.length - 2);
            drawStroke(mainCtx, {
              ...stroke,
              points: stroke.points.slice(tailStart),
            }, scale, getRenderTheme());
          } else {
            redrawLive();
          }
          const last = msg.points[msg.points.length - 1];
          if (last) ensureLogicalYVisible(last[1]);
          break;
        }

        case 'stroke:end': {
          const stroke = liveStrokes.get(msg.strokeId);
          if (!stroke) break;
          liveStrokes.delete(msg.strokeId);
          const page = getActivePage();
          if (page && stroke.points.length > 0) {
            page.strokes.push(stroke);
          }
          if (stroke.tool !== 'eraser') {
            drawStroke(mainCtx, stroke, scale, getRenderTheme());
            redrawLive();
          }
          updateUI();
          break;
        }

        case 'cursor': {
          updateCursor(msg);
          break;
        }

        case 'scroll': {
          if (!autoFollow) break;
          const maxScroll = Math.max(0, sheetHeightPx - canvasViewport.clientHeight);
          if (typeof msg.logicalY === 'number') {
            canvasViewport.scrollTop = Math.min(maxScroll, Math.max(0, msg.logicalY * scale));
          } else if (typeof msg.scrollRatio === 'number') {
            canvasViewport.scrollTop = Math.round(maxScroll * msg.scrollRatio);
          }
          break;
        }

        default:
          break;
      }
    };

    ws.onclose = () => {
      reconnectTimer = setTimeout(connectWS, 1500);
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  }

  // Desktop IPC events
  if (desktop) {
    desktop.getWindowState().then(applyWindowState);
    desktop.onEvent((ev) => {
      if (ev.type === 'open-qr') openQr();
      else if (ev.type === 'window-state') applyWindowState(ev.state);
    });
  } else {
    // Hide desktop-only collapse button in browser preview
    collapseBtn.style.display = 'none';
  }

  const ro = new ResizeObserver(() => resizeCanvas());
  ro.observe(canvasViewport);

  applyTheme(theme);
  resizeCanvas();
  connectWS();
  refreshConnectionInfo().then(() => {
    // Show QR on first launch if no iPad is connected yet
    if (!hadIpadConnected) {
      openQr();
    }
  });
})();
