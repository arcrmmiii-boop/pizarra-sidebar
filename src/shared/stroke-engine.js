(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.StrokeEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const PAGE_WIDTH = 1000;
  const PAGE_HEIGHT = 2200;

  function resolveStrokeColor(color, theme) {
    if (color === 'auto' || !color) {
      return theme === 'light' ? '#18181b' : '#f4f4f7';
    }
    return color;
  }

  function pressureToWidth(baseSize, pressure, tool) {
    if (tool === 'highlighter' || tool === 'eraser') {
      return baseSize;
    }
    const p = typeof pressure === 'number' && !Number.isNaN(pressure) ? pressure : 0.5;
    const clamped = Math.max(0.08, Math.min(1, p));
    // Natural Apple Pencil curve: light pressure = fine line, firm = expressive stroke
    return baseSize * (0.42 + 0.92 * Math.pow(clamped, 0.85));
  }

  function midpoint(a, b) {
    return [
      (a[0] + b[0]) * 0.5,
      (a[1] + b[1]) * 0.5,
      ((a[2] ?? 0.5) + (b[2] ?? 0.5)) * 0.5,
    ];
  }

  /**
   * Renders a single stroke onto a 2D canvas context.
   * Coordinates in stroke.points are in logical units [0..PAGE_WIDTH, 0..PAGE_HEIGHT].
   * `scale` maps logical units to canvas CSS pixels (context should already be DPR-scaled).
   */
  function drawStroke(ctx, stroke, scale, theme) {
    if (!stroke || !stroke.points || stroke.points.length === 0) return;

    const pts = stroke.points;
    const tool = stroke.tool || 'pen';
    const baseSize = (stroke.size || 4) * scale;
    const color = resolveStrokeColor(stroke.color, theme);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.fillStyle = 'rgba(0,0,0,1)';
      ctx.globalAlpha = 1;
    } else if (tool === 'highlighter') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = stroke.opacity ?? 0.32;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.globalAlpha = stroke.opacity ?? 1;
    }

    // Single dot tap
    if (pts.length === 1) {
      const [x, y, p] = pts[0];
      const r = Math.max(0.8, pressureToWidth(baseSize, p, tool) * 0.5);
      ctx.beginPath();
      ctx.arc(x * scale, y * scale, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    // Uniform-width path for highlighter & eraser (avoids alpha double-blending at joints)
    if (tool === 'highlighter' || tool === 'eraser') {
      ctx.lineWidth = baseSize;
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * scale, pts[0][1] * scale);
      if (pts.length === 2) {
        ctx.lineTo(pts[1][0] * scale, pts[1][1] * scale);
      } else {
        for (let i = 1; i < pts.length - 1; i++) {
          const midX = ((pts[i][0] + pts[i + 1][0]) * 0.5) * scale;
          const midY = ((pts[i][1] + pts[i + 1][1]) * 0.5) * scale;
          ctx.quadraticCurveTo(pts[i][0] * scale, pts[i][1] * scale, midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last[0] * scale, last[1] * scale);
      }
      ctx.stroke();
      ctx.restore();
      return;
    }

    // Variable-width pressure-sensitive pen stroke using subdivided quadratic Bézier curves
    let prevMid = pts[0];
    for (let i = 1; i < pts.length; i++) {
      const curr = pts[i];
      const nextMid = i < pts.length - 1 ? midpoint(curr, pts[i + 1]) : curr;

      const x0 = prevMid[0] * scale;
      const y0 = prevMid[1] * scale;
      const p0 = prevMid[2] ?? 0.5;

      const cx = curr[0] * scale;
      const cy = curr[1] * scale;
      const pc = curr[2] ?? 0.5;

      const x1 = nextMid[0] * scale;
      const y1 = nextMid[1] * scale;
      const p1 = nextMid[2] ?? 0.5;

      const dist = Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy);
      const steps = Math.max(1, Math.min(10, Math.ceil(dist / 3)));

      let lx = x0;
      let ly = y0;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const omt = 1 - t;
        const nx = omt * omt * x0 + 2 * omt * t * cx + t * t * x1;
        const ny = omt * omt * y0 + 2 * omt * t * cy + t * t * y1;
        const np = omt * omt * p0 + 2 * omt * t * pc + t * t * p1;

        ctx.beginPath();
        ctx.lineWidth = Math.max(0.8, pressureToWidth(baseSize, np, 'pen'));
        ctx.moveTo(lx, ly);
        ctx.lineTo(nx, ny);
        ctx.stroke();

        lx = nx;
        ly = ny;
      }

      prevMid = nextMid;
    }

    ctx.restore();
  }

  /**
   * Renders all strokes of a page onto a cleared context.
   */
  function renderPage(ctx, strokes, widthPx, heightPx, scale, theme) {
    ctx.clearRect(0, 0, widthPx, heightPx);
    if (!Array.isArray(strokes)) return;
    for (let i = 0; i < strokes.length; i++) {
      drawStroke(ctx, strokes[i], scale, theme);
    }
  }

  /**
   * Computes bounding box of all non-eraser strokes in logical units.
   */
  function getStrokesBounds(strokes) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const s of strokes || []) {
      if (!s || s.tool === 'eraser' || !s.points) continue;
      const pad = (s.size || 4) * 1.5;
      for (const pt of s.points) {
        if (pt[0] - pad < minX) minX = pt[0] - pad;
        if (pt[1] - pad < minY) minY = pt[1] - pad;
        if (pt[0] + pad > maxX) maxX = pt[0] + pad;
        if (pt[1] + pad > maxY) maxY = pt[1] + pad;
      }
    }

    if (!Number.isFinite(minX)) return null;
    return {
      minX: Math.max(0, minX),
      minY: Math.max(0, minY),
      maxX: Math.min(PAGE_WIDTH, maxX),
      maxY: Math.min(PAGE_HEIGHT, maxY),
    };
  }

  return {
    PAGE_WIDTH,
    PAGE_HEIGHT,
    resolveStrokeColor,
    pressureToWidth,
    drawStroke,
    renderPage,
    getStrokesBounds,
  };
});
