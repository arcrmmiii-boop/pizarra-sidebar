(() => {
  const { PAGE_WIDTH, PAGE_HEIGHT, drawStroke, renderPage } = window.StrokeEngine;

  const mainCanvas = document.getElementById('mainCanvas');
  const liveCanvas = document.getElementById('liveCanvas');
  const mainCtx = mainCanvas.getContext('2d');
  const liveCtx = liveCanvas.getContext('2d');
  const workspace = document.getElementById('workspace');
  const sheetWrapper = document.getElementById('sheetWrapper');
  const statusPill = document.getElementById('statusPill');
  const statusText = document.getElementById('statusText');
  const pageLabel = document.getElementById('pageLabel');
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  const clearBtn = document.getElementById('clearBtn');
  const prevPageBtn = document.getElementById('prevPageBtn');
  const nextPageBtn = document.getElementById('nextPageBtn');
  const addPageBtn = document.getElementById('addPageBtn');
  const pencilOnlyBtn = document.getElementById('pencilOnlyBtn');
  const pencilOnlyLabel = document.getElementById('pencilOnlyLabel');
  const paperBtn = document.getElementById('paperBtn');
  const themeBtn = document.getElementById('themeBtn');
  const scrollRail = document.getElementById('scrollRail');
  const scrollThumb = document.getElementById('scrollThumb');
  const toastEl = document.getElementById('toast');

  const PAPER_ORDER = ['dots', 'lines', 'grid', 'none'];
  const PAPER_NAMES = { dots: 'Puntos', lines: 'Líneas', grid: 'Cuadrícula', none: 'Liso' };

  // App state
  let state = {
    pages: [{ id: 'page-1', strokes: [], canUndo: false, canRedo: false }],
    activePageIndex: 0,
    paperStyle: 'dots',
  };

  let theme = localStorage.getItem('pizarra-ipad-theme') || 'dark';
  let tool = 'pen';
  let color = 'auto';
  let size = 5.5;
  let pencilOnly = false;
  let autoEnabledPencil = false;

  // Layout & scroll metrics
  let sheetWidthPx = 760;
  let sheetHeightPx = Math.round(sheetWidthPx * (PAGE_HEIGHT / PAGE_WIDTH));
  let scale = sheetWidthPx / PAGE_WIDTH;
  let dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  let scrollY = 0;
  let maxScrollY = 0;

  // Active stroke & batching
  let drawingPointerId = null;
  let activeStroke = null;
  let pendingPoints = [];
  let flushRaf = null;
  let lastSmoothedPressure = 0.5;

  // Two-finger pan tracking
  const activeTouches = new Map();
  let twoFingerStartY = null;
  let twoFingerStartScroll = 0;

  // WebSocket
  let ws = null;
  let reconnectTimer = null;

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
  }

  function applyTheme(next) {
    theme = next;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pizarra-ipad-theme', theme);
    redrawMain();
  }

  function setPencilOnly(enabled) {
    pencilOnly = enabled;
    pencilOnlyBtn.classList.toggle('active', pencilOnly);
    pencilOnlyLabel.textContent = pencilOnly ? 'Solo Apple Pencil' : 'Lápiz + Dedo';
  }

  function getActivePage() {
    return state.pages[state.activePageIndex] || state.pages[0];
  }

  function updateUI() {
    const page = getActivePage();
    pageLabel.textContent = `${state.activePageIndex + 1} / ${state.pages.length}`;
    prevPageBtn.disabled = state.activePageIndex <= 0;
    nextPageBtn.disabled = state.activePageIndex >= state.pages.length - 1;
    undoBtn.disabled = !page || page.strokes.length === 0;
    redoBtn.disabled = !page || !page.canRedo;
    sheetWrapper.setAttribute('data-paper', state.paperStyle || 'dots');
  }

  function resizeSheet() {
    const wsRect = workspace.getBoundingClientRect();
    const availW = Math.max(320, Math.min(820, wsRect.width - 52));
    sheetWidthPx = Math.floor(availW);
    sheetHeightPx = Math.round(sheetWidthPx * (PAGE_HEIGHT / PAGE_WIDTH));
    scale = sheetWidthPx / PAGE_WIDTH;
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    sheetWrapper.style.width = `${sheetWidthPx}px`;
    sheetWrapper.style.height = `${sheetHeightPx}px`;

    for (const c of [mainCanvas, liveCanvas]) {
      c.width = Math.round(sheetWidthPx * dpr);
      c.height = Math.round(sheetHeightPx * dpr);
    }

    mainCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    liveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const visibleH = wsRect.height - 80;
    maxScrollY = Math.max(0, sheetHeightPx - visibleH);
    setScrollY(scrollY, false);

    redrawMain();
    redrawLive();
  }

  function setScrollY(nextY, broadcast = true) {
    scrollY = Math.max(0, Math.min(maxScrollY, nextY));
    sheetWrapper.style.transform = `translate3d(0, ${-scrollY}px, 0)`;
    updateScrollThumb();

    if (broadcast && maxScrollY > 0) {
      sendWS({
        type: 'scroll',
        scrollRatio: scrollY / maxScrollY,
        logicalY: scrollY / scale,
      });
    }
  }

  function updateScrollThumb() {
    const railH = scrollRail.clientHeight || 200;
    const visibleRatio = maxScrollY > 0 ? Math.max(0.14, 1 - maxScrollY / sheetHeightPx) : 1;
    const thumbH = Math.max(38, Math.round(railH * visibleRatio));
    const maxTop = Math.max(0, railH - thumbH);
    const ratio = maxScrollY > 0 ? scrollY / maxScrollY : 0;
    scrollThumb.style.height = `${thumbH}px`;
    scrollThumb.style.transform = `translate3d(0, ${Math.round(maxTop * ratio)}px, 0)`;
  }

  function redrawMain() {
    const page = getActivePage();
    renderPage(mainCtx, page ? page.strokes : [], sheetWidthPx, sheetHeightPx, scale, theme);
  }

  function redrawLive() {
    liveCtx.clearRect(0, 0, sheetWidthPx, sheetHeightPx);
    if (activeStroke && activeStroke.tool !== 'eraser') {
      drawStroke(liveCtx, activeStroke, scale, theme);
    }
  }

  function getLogicalPoint(e) {
    const rect = mainCanvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * PAGE_WIDTH;
    const y = ((e.clientY - rect.top) / rect.height) * PAGE_HEIGHT;

    let rawP = 0.5;
    if (e.pointerType === 'pen') {
      rawP = e.pressure > 0 ? e.pressure : 0.35;
    } else if (typeof e.pressure === 'number' && e.pressure > 0 && e.pressure !== 0.5) {
      rawP = e.pressure;
    }
    lastSmoothedPressure = lastSmoothedPressure * 0.45 + rawP * 0.55;

    return [
      Math.round(x * 10) / 10,
      Math.round(y * 10) / 10,
      Math.round(lastSmoothedPressure * 100) / 100,
    ];
  }

  function getEffectiveSize() {
    if (tool === 'highlighter') return size * 4.2;
    if (tool === 'eraser') return size * 5.2;
    return size;
  }

  function scheduleFlushPoints() {
    if (flushRaf) return;
    flushRaf = requestAnimationFrame(() => {
      flushRaf = null;
      if (activeStroke && pendingPoints.length > 0) {
        const batch = pendingPoints;
        pendingPoints = [];
        sendWS({
          type: 'stroke:points',
          strokeId: activeStroke.id,
          points: batch,
        });
        const last = batch[batch.length - 1];
        sendWS({
          type: 'cursor',
          x: last[0],
          y: last[1],
          active: true,
          tool: activeStroke.tool,
          color: activeStroke.color,
        });
      }
    });
  }

  // Pointer drawing & palm rejection
  mainCanvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();

    // Auto-detect Apple Pencil and enable palm rejection seamlessly
    if (e.pointerType === 'pen' && !autoEnabledPencil) {
      autoEnabledPencil = true;
      if (!pencilOnly) {
        setPencilOnly(true);
        showToast('Apple Pencil detectado · Rechazo de palma activo');
      }
    }

    // Track finger touches for 2-finger scroll
    if (e.pointerType === 'touch') {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size >= 2) {
        cancelActiveStrokeIfTouch();
        const ys = [...activeTouches.values()].map((t) => t.y);
        twoFingerStartY = (ys[0] + ys[1]) * 0.5;
        twoFingerStartScroll = scrollY;
        return;
      }
      if (pencilOnly) {
        // Ignore single palm/finger touch when Apple Pencil mode is active
        return;
      }
    }

    if (drawingPointerId !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    drawingPointerId = e.pointerId;
    try {
      mainCanvas.setPointerCapture(e.pointerId);
    } catch {}

    lastSmoothedPressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
    const pt = getLogicalPoint(e);

    activeStroke = {
      id: `s-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      tool,
      color: tool === 'highlighter' && color === 'auto' ? '#f59e0b' : color,
      size: getEffectiveSize(),
      opacity: tool === 'highlighter' ? 0.34 : 1,
      points: [pt],
      pointerType: e.pointerType,
    };

    if (activeStroke.tool === 'eraser') {
      drawStroke(mainCtx, activeStroke, scale, theme);
    } else {
      redrawLive();
    }

    sendWS({
      type: 'stroke:start',
      pageIndex: state.activePageIndex,
      stroke: {
        id: activeStroke.id,
        tool: activeStroke.tool,
        color: activeStroke.color,
        size: activeStroke.size,
        opacity: activeStroke.opacity,
        points: [pt],
      },
    });
    sendWS({
      type: 'cursor',
      x: pt[0],
      y: pt[1],
      active: true,
      tool: activeStroke.tool,
      color: activeStroke.color,
    });
  });

  mainCanvas.addEventListener('pointermove', (e) => {
    // Handle 2-finger scroll
    if (e.pointerType === 'touch' && activeTouches.has(e.pointerId)) {
      activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.size >= 2 && twoFingerStartY !== null) {
        const ys = [...activeTouches.values()].map((t) => t.y);
        const midY = (ys[0] + ys[1]) * 0.5;
        setScrollY(twoFingerStartScroll - (midY - twoFingerStartY), true);
        return;
      }
    }

    // Hover cursor preview for Apple Pencil hover (iPad Pro M2/M4)
    if (drawingPointerId === null) {
      if (e.pointerType === 'pen') {
        const pt = getLogicalPoint(e);
        sendWS({ type: 'cursor', x: pt[0], y: pt[1], active: true, tool, color });
      }
      return;
    }

    if (e.pointerId !== drawingPointerId || !activeStroke) return;
    e.preventDefault();

    const events = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    const added = [];
    for (const ev of events) {
      const pt = getLogicalPoint(ev);
      const prev = activeStroke.points[activeStroke.points.length - 1];
      if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 1.2) {
        activeStroke.points.push(pt);
        added.push(pt);
      }
    }

    if (added.length > 0) {
      if (activeStroke.tool === 'eraser') {
        const tailStart = Math.max(0, activeStroke.points.length - added.length - 2);
        drawStroke(mainCtx, {
          ...activeStroke,
          points: activeStroke.points.slice(tailStart),
        }, scale, theme);
      } else {
        redrawLive();
      }
      pendingPoints.push(...added);
      scheduleFlushPoints();
    }
  });

  function finishStroke(e) {
    if (e && e.pointerType === 'touch') {
      activeTouches.delete(e.pointerId);
      if (activeTouches.size < 2) {
        twoFingerStartY = null;
      }
    }

    if (!activeStroke || (e && e.pointerId !== drawingPointerId)) return;

    if (flushRaf) {
      cancelAnimationFrame(flushRaf);
      flushRaf = null;
    }
    if (pendingPoints.length > 0) {
      sendWS({
        type: 'stroke:points',
        strokeId: activeStroke.id,
        points: pendingPoints,
      });
      pendingPoints = [];
    }

    const finished = activeStroke;
    activeStroke = null;
    drawingPointerId = null;

    const page = getActivePage();
    if (page) {
      page.strokes.push(finished);
      page.canUndo = true;
      page.canRedo = false;
    }

    if (finished.tool !== 'eraser') {
      drawStroke(mainCtx, finished, scale, theme);
      liveCtx.clearRect(0, 0, sheetWidthPx, sheetHeightPx);
    }

    sendWS({ type: 'stroke:end', strokeId: finished.id });
    sendWS({ type: 'cursor', active: false });
    updateUI();
  }

  function cancelActiveStrokeIfTouch() {
    if (activeStroke && activeStroke.pointerType === 'touch' && activeStroke.points.length <= 4) {
      const id = activeStroke.id;
      activeStroke = null;
      drawingPointerId = null;
      pendingPoints = [];
      liveCtx.clearRect(0, 0, sheetWidthPx, sheetHeightPx);
      sendWS({ type: 'stroke:end', strokeId: id });
      sendWS({ type: 'undo' });
    }
  }

  mainCanvas.addEventListener('pointerup', finishStroke);
  mainCanvas.addEventListener('pointercancel', finishStroke);
  mainCanvas.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'pen' && drawingPointerId === null) {
      sendWS({ type: 'cursor', active: false });
    }
  });

  // Wheel scrolling for trackpad / mouse testing
  workspace.addEventListener('wheel', (e) => {
    e.preventDefault();
    setScrollY(scrollY + e.deltaY, true);
  }, { passive: false });

  // Scroll rail drag
  let railDragging = false;
  function updateScrollFromRail(clientY) {
    const rect = scrollRail.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    setScrollY(ratio * maxScrollY, true);
  }
  scrollRail.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    railDragging = true;
    scrollRail.setPointerCapture(e.pointerId);
    updateScrollFromRail(e.clientY);
  });
  scrollRail.addEventListener('pointermove', (e) => {
    if (!railDragging) return;
    updateScrollFromRail(e.clientY);
  });
  scrollRail.addEventListener('pointerup', () => { railDragging = false; });
  scrollRail.addEventListener('pointercancel', () => { railDragging = false; });

  // Toolbar controls
  document.querySelectorAll('.tool-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tool-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      tool = btn.dataset.tool;
    });
  });

  document.querySelectorAll('.color-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.color-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      color = btn.dataset.color;
      if (tool === 'eraser') {
        tool = 'pen';
        document.querySelectorAll('.tool-btn').forEach((b) => b.classList.toggle('active', b.dataset.tool === 'pen'));
      }
    });
  });

  document.querySelectorAll('.size-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.size-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      size = Number(btn.dataset.size);
    });
  });

  undoBtn.addEventListener('click', () => sendWS({ type: 'undo' }));
  redoBtn.addEventListener('click', () => sendWS({ type: 'redo' }));
  clearBtn.addEventListener('click', () => {
    sendWS({ type: 'clear' });
    showToast('Página limpiada');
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
    setScrollY(0, true);
    showToast('Nueva página');
  });

  pencilOnlyBtn.addEventListener('click', () => {
    setPencilOnly(!pencilOnly);
    showToast(pencilOnly ? 'Solo Apple Pencil (palma ignorada)' : 'Lápiz y dedo activados');
  });

  paperBtn.addEventListener('click', () => {
    const idx = PAPER_ORDER.indexOf(state.paperStyle);
    const next = PAPER_ORDER[(idx + 1) % PAPER_ORDER.length];
    sendWS({ type: 'paper:set', paperStyle: next });
    showToast(`Fondo: ${PAPER_NAMES[next]}`);
  });

  themeBtn.addEventListener('click', () => {
    applyTheme(theme === 'dark' ? 'light' : 'dark');
  });

  // WebSocket connection
  function setConnectionStatus(kind, label) {
    statusPill.classList.remove('connected', 'disconnected');
    if (kind) statusPill.classList.add(kind);
    statusText.textContent = label;
  }

  function sendWS(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function connectWS() {
    clearTimeout(reconnectTimer);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws?role=ipad`;

    setConnectionStatus('', 'Conectando…');
    ws = new WebSocket(url);

    ws.onopen = () => {
      setConnectionStatus('connected', 'Conectado a Mac');
    };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'init' || msg.type === 'state') {
        state = msg.state;
        updateUI();
        redrawMain();
      } else if (msg.type === 'presence') {
        const sidebars = msg.counts?.sidebars ?? 0;
        setConnectionStatus('connected', sidebars > 0 ? 'Conectado a Mac' : 'En línea (esperando Mac)');
      }
    };

    ws.onclose = () => {
      setConnectionStatus('disconnected', 'Reconectando…');
      reconnectTimer = setTimeout(connectWS, 1500);
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  }

  // Prevent iOS pinch-to-zoom gestures on Safari
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('gesturechange', (e) => e.preventDefault());

  window.addEventListener('resize', resizeSheet);
  applyTheme(theme);
  setPencilOnly(false);
  resizeSheet();
  connectWS();
})();
