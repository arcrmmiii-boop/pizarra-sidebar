const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const IPAD_DIR = path.join(__dirname, '..', 'ipad');
const SHARED_DIR = path.join(__dirname, '..', 'shared');
const SIDEBAR_DIR = path.join(__dirname, '..', 'sidebar');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const iface of list) {
      if (iface.family !== 'IPv4' || iface.internal) continue;
      // Prioritize macOS Wi-Fi (en0/en1) and Ethernet interfaces
      let priority = 10;
      if (name === 'en0') priority = 1;
      else if (name === 'en1') priority = 2;
      else if (name.startsWith('en') || name.startsWith('wlan') || name.startsWith('eth')) priority = 3;
      else if (name.startsWith('utun') || name.startsWith('bridge') || name.startsWith('docker')) priority = 50;

      candidates.push({ name, address: iface.address, priority });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates;
}

function getLocalHostname() {
  const host = os.hostname();
  if (!host) return null;
  return host.endsWith('.local') ? host : `${host}.local`;
}

function createInitialState() {
  return {
    pages: [{ id: 'page-1', strokes: [], redoStack: [] }],
    activePageIndex: 0,
    paperStyle: 'dots', // 'none' | 'dots' | 'lines' | 'grid'
  };
}

function startPizarraServer(options = {}) {
  const preferredPort = options.port ?? 4829;
  const host = options.host ?? '0.0.0.0';

  const state = createInitialState();
  const activeStrokes = new Map(); // strokeId -> { pageIndex, stroke }
  const clients = new Set(); // { ws, role: 'ipad' | 'sidebar' }

  function getClientCounts() {
    let ipads = 0;
    let sidebars = 0;
    for (const c of clients) {
      if (c.ws.readyState !== 1) continue;
      if (c.role === 'ipad') ipads++;
      else if (c.role === 'sidebar') sidebars++;
    }
    return { ipads, sidebars };
  }

  function broadcast(payload, excludeWs = null) {
    const raw = JSON.stringify(payload);
    for (const c of clients) {
      if (c.ws === excludeWs || c.ws.readyState !== 1) continue;
      c.ws.send(raw);
    }
  }

  function broadcastPresence() {
    broadcast({
      type: 'presence',
      counts: getClientCounts(),
    });
  }

  function getSerializableState() {
    return {
      pages: state.pages.map((p) => ({
        id: p.id,
        strokes: p.strokes,
        canUndo: p.strokes.length > 0,
        canRedo: p.redoStack.length > 0,
      })),
      activePageIndex: state.activePageIndex,
      paperStyle: state.paperStyle,
      counts: getClientCounts(),
    };
  }

  function serveStaticFile(res, filePath) {
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    });
  }

  let actualPort = preferredPort;

  const httpServer = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://127.0.0.1:${actualPort}`);
    const pathname = urlObj.pathname;

    if (pathname === '/api/info') {
      const info = await getConnectionInfo();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(info));
      return;
    }

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, port: actualPort, counts: getClientCounts() }));
      return;
    }

    // Shared stroke engine
    if (pathname === '/shared/stroke-engine.js') {
      serveStaticFile(res, path.join(SHARED_DIR, 'stroke-engine.js'));
      return;
    }

    // Optional browser preview of Mac sidebar (useful for testing/debugging)
    if (pathname === '/sidebar' || pathname.startsWith('/sidebar/')) {
      const rel = pathname === '/sidebar' || pathname === '/sidebar/'
        ? 'index.html'
        : pathname.replace(/^\/sidebar\//, '');
      const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
      serveStaticFile(res, path.join(SIDEBAR_DIR, safePath));
      return;
    }

    // Default: serve iPad PWA
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
    const safePath = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
    serveStaticFile(res, path.join(IPAD_DIR, safePath));
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  wss.on('connection', (ws, req) => {
    const urlObj = new URL(req.url, `http://127.0.0.1:${actualPort}`);
    const role = urlObj.searchParams.get('role') === 'sidebar' ? 'sidebar' : 'ipad';

    const client = { ws, role };
    clients.add(client);

    // Send full initial state to newly connected client
    ws.send(JSON.stringify({
      type: 'init',
      state: getSerializableState(),
    }));

    broadcastPresence();

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const currentPage = state.pages[state.activePageIndex];

      switch (msg.type) {
        case 'stroke:start': {
          if (!msg.stroke || !msg.stroke.id) return;
          const pageIndex = typeof msg.pageIndex === 'number'
            ? msg.pageIndex
            : state.activePageIndex;
          activeStrokes.set(msg.stroke.id, {
            pageIndex,
            stroke: {
              id: msg.stroke.id,
              tool: msg.stroke.tool || 'pen',
              color: msg.stroke.color || 'auto',
              size: msg.stroke.size || 4,
              opacity: msg.stroke.opacity ?? 1,
              points: Array.isArray(msg.stroke.points) ? [...msg.stroke.points] : [],
            },
          });
          broadcast({ type: 'stroke:start', pageIndex, stroke: msg.stroke }, ws);
          break;
        }

        case 'stroke:points': {
          if (!msg.strokeId || !Array.isArray(msg.points) || msg.points.length === 0) return;
          const entry = activeStrokes.get(msg.strokeId);
          if (entry) {
            entry.stroke.points.push(...msg.points);
          }
          broadcast({
            type: 'stroke:points',
            strokeId: msg.strokeId,
            points: msg.points,
          }, ws);
          break;
        }

        case 'stroke:end': {
          if (!msg.strokeId) return;
          const entry = activeStrokes.get(msg.strokeId);
          if (entry) {
            const page = state.pages[entry.pageIndex];
            if (page && entry.stroke.points.length > 0) {
              page.strokes.push(entry.stroke);
              page.redoStack = [];
            }
            activeStrokes.delete(msg.strokeId);
          }
          broadcast({ type: 'stroke:end', strokeId: msg.strokeId }, ws);
          break;
        }

        case 'cursor': {
          broadcast({
            type: 'cursor',
            x: msg.x,
            y: msg.y,
            active: !!msg.active,
            tool: msg.tool || 'pen',
            color: msg.color || 'auto',
          }, ws);
          break;
        }

        case 'scroll': {
          broadcast({
            type: 'scroll',
            scrollRatio: typeof msg.scrollRatio === 'number' ? msg.scrollRatio : 0,
            logicalY: typeof msg.logicalY === 'number' ? msg.logicalY : 0,
          }, ws);
          break;
        }

        case 'undo': {
          if (currentPage && currentPage.strokes.length > 0) {
            const popped = currentPage.strokes.pop();
            currentPage.redoStack.push(popped);
            broadcast({ type: 'state', state: getSerializableState() });
          }
          break;
        }

        case 'redo': {
          if (currentPage && currentPage.redoStack.length > 0) {
            const restored = currentPage.redoStack.pop();
            currentPage.strokes.push(restored);
            broadcast({ type: 'state', state: getSerializableState() });
          }
          break;
        }

        case 'clear': {
          if (currentPage) {
            currentPage.strokes = [];
            currentPage.redoStack = [];
            broadcast({ type: 'state', state: getSerializableState() });
          }
          break;
        }

        case 'page:add': {
          const newId = `page-${Date.now()}`;
          state.pages.push({ id: newId, strokes: [], redoStack: [] });
          state.activePageIndex = state.pages.length - 1;
          broadcast({ type: 'state', state: getSerializableState() });
          break;
        }

        case 'page:select': {
          const idx = Number(msg.index);
          if (Number.isInteger(idx) && idx >= 0 && idx < state.pages.length) {
            state.activePageIndex = idx;
            broadcast({ type: 'state', state: getSerializableState() });
          }
          break;
        }

        case 'page:delete': {
          if (state.pages.length <= 1) {
            currentPage.strokes = [];
            currentPage.redoStack = [];
          } else {
            state.pages.splice(state.activePageIndex, 1);
            if (state.activePageIndex >= state.pages.length) {
              state.activePageIndex = state.pages.length - 1;
            }
          }
          broadcast({ type: 'state', state: getSerializableState() });
          break;
        }

        case 'paper:set': {
          if (['none', 'dots', 'lines', 'grid'].includes(msg.paperStyle)) {
            state.paperStyle = msg.paperStyle;
            broadcast({ type: 'state', state: getSerializableState() });
          }
          break;
        }

        default:
          break;
      }
    });

    ws.on('close', () => {
      clients.delete(client);
      broadcastPresence();
    });
  });

  async function getConnectionInfo() {
    const lanList = getLanAddresses();
    const primaryIp = lanList[0]?.address || '127.0.0.1';
    const ipadUrl = `http://${primaryIp}:${actualPort}`;
    const localHost = getLocalHostname();
    const bonjourUrl = localHost ? `http://${localHost}:${actualPort}` : null;

    let qrDataUrl = '';
    try {
      qrDataUrl = await QRCode.toDataURL(ipadUrl, {
        width: 240,
        margin: 2,
        color: {
          dark: '#111116',
          light: '#ffffff',
        },
      });
    } catch {
      qrDataUrl = '';
    }

    return {
      port: actualPort,
      ipadUrl,
      bonjourUrl,
      sidebarUrl: `http://127.0.0.1:${actualPort}/sidebar`,
      wsSidebarUrl: `ws://127.0.0.1:${actualPort}/ws?role=sidebar`,
      interfaces: lanList.map((i) => ({ name: i.name, url: `http://${i.address}:${actualPort}` })),
      qrDataUrl,
      counts: getClientCounts(),
    };
  }

  return new Promise((resolve, reject) => {
    const tryListen = (portToTry) => {
      const onError = (err) => {
        if (err.code === 'EADDRINUSE' && portToTry !== 0) {
          tryListen(0);
          return;
        }
        reject(err);
      };

      httpServer.once('error', onError);
      httpServer.listen(portToTry, host, async () => {
        httpServer.removeListener('error', onError);
        actualPort = httpServer.address().port;
        const info = await getConnectionInfo();
        resolve({
          port: actualPort,
          httpServer,
          wss,
          getConnectionInfo,
          close: () =>
            new Promise((done) => {
              for (const c of clients) {
                try {
                  c.ws.terminate();
                } catch {}
              }
              wss.close(() => httpServer.close(() => done()));
            }),
          info,
        });
      });
    };

    tryListen(preferredPort);
  });
}

module.exports = { startPizarraServer, getLanAddresses };
