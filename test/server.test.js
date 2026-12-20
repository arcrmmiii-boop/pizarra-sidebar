const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { startPizarraServer } = require('../src/main/server');
const StrokeEngine = require('../src/shared/stroke-engine');

function waitForMessage(ws, predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMessage = (raw) => {
      const msg = JSON.parse(raw.toString());
      if (predicate(msg)) {
        cleanup();
        resolve(msg);
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
    };

    ws.on('message', onMessage);
  });
}

test('StrokeEngine computes pressure widths, auto colors, and bounds', () => {
  assert.equal(StrokeEngine.resolveStrokeColor('auto', 'dark'), '#f4f4f7');
  assert.equal(StrokeEngine.resolveStrokeColor('auto', 'light'), '#18181b');
  assert.equal(StrokeEngine.resolveStrokeColor('#3b82f6', 'dark'), '#3b82f6');

  const lightWidth = StrokeEngine.pressureToWidth(6, 0.15, 'pen');
  const heavyWidth = StrokeEngine.pressureToWidth(6, 0.95, 'pen');
  assert.ok(heavyWidth > lightWidth, 'higher Apple Pencil pressure should produce wider stroke');

  const bounds = StrokeEngine.getStrokesBounds([
    { tool: 'pen', size: 4, points: [[100, 200, 0.5], [300, 450, 0.7]] },
    { tool: 'eraser', size: 20, points: [[10, 10, 0.5]] },
  ]);
  assert.ok(bounds);
  assert.ok(bounds.minX <= 100 && bounds.maxX >= 300);
  assert.ok(bounds.minY <= 200 && bounds.maxY >= 450);
});

test('Server serves iPad PWA, Mac sidebar, QR info, and syncs strokes in real time', async (t) => {
  const srv = await startPizarraServer({ port: 0 });
  t.after(() => srv.close());

  const base = `http://127.0.0.1:${srv.port}`;

  // 1. Verify HTTP endpoints
  const ipadRes = await fetch(`${base}/`);
  assert.equal(ipadRes.status, 200);
  const ipadHtml = await ipadRes.text();
  assert.match(ipadHtml, /Pizarra · iPad/);

  const sidebarRes = await fetch(`${base}/sidebar`);
  assert.equal(sidebarRes.status, 200);
  const sidebarHtml = await sidebarRes.text();
  assert.match(sidebarHtml, /Pizarra Sidebar · Mac/);

  const engineRes = await fetch(`${base}/shared/stroke-engine.js`);
  assert.equal(engineRes.status, 200);

  const infoRes = await fetch(`${base}/api/info`);
  assert.equal(infoRes.status, 200);
  const info = await infoRes.json();
  assert.equal(info.port, srv.port);
  assert.ok(info.qrDataUrl.startsWith('data:image/png;base64,'));

  // 2. Connect sidebar and iPad WebSockets
  const sidebarWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?role=sidebar`);
  const sidebarInit = await waitForMessage(sidebarWs, (m) => m.type === 'init');
  assert.equal(sidebarInit.state.pages.length, 1);

  const presenceForSidebar = waitForMessage(
    sidebarWs,
    (m) => m.type === 'presence' && m.counts.ipads === 1 && m.counts.sidebars === 1
  );

  const ipadWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?role=ipad`);
  await waitForMessage(ipadWs, (m) => m.type === 'init');
  const presenceMsg = await presenceForSidebar;
  assert.equal(presenceMsg.counts.ipads, 1);

  // 3. Stream a stroke from iPad -> Mac sidebar
  const strokeStartP = waitForMessage(sidebarWs, (m) => m.type === 'stroke:start');
  const strokePtsP = waitForMessage(sidebarWs, (m) => m.type === 'stroke:points');
  const strokeEndP = waitForMessage(sidebarWs, (m) => m.type === 'stroke:end');

  ipadWs.send(JSON.stringify({
    type: 'stroke:start',
    pageIndex: 0,
    stroke: {
      id: 'stroke-1',
      tool: 'pen',
      color: 'auto',
      size: 5.5,
      opacity: 1,
      points: [[120, 240, 0.5]],
    },
  }));
  ipadWs.send(JSON.stringify({
    type: 'stroke:points',
    strokeId: 'stroke-1',
    points: [[135, 255, 0.65], [150, 270, 0.8]],
  }));
  ipadWs.send(JSON.stringify({ type: 'stroke:end', strokeId: 'stroke-1' }));

  const startEvt = await strokeStartP;
  const ptsEvt = await strokePtsP;
  const endEvt = await strokeEndP;

  assert.equal(startEvt.stroke.id, 'stroke-1');
  assert.equal(ptsEvt.points.length, 2);
  assert.equal(endEvt.strokeId, 'stroke-1');

  // 4. Verify state hydration for a newly connected sidebar client
  const sidebarWs2 = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?role=sidebar`);
  const hydrated = await waitForMessage(sidebarWs2, (m) => m.type === 'init');
  assert.equal(hydrated.state.pages[0].strokes.length, 1);
  assert.equal(hydrated.state.pages[0].strokes[0].points.length, 3);

  // 5. Verify undo, redo, and multi-page sync
  const afterUndoP = waitForMessage(sidebarWs, (m) => m.type === 'state' && m.state.pages[0].strokes.length === 0);
  ipadWs.send(JSON.stringify({ type: 'undo' }));
  await afterUndoP;

  const afterRedoP = waitForMessage(sidebarWs, (m) => m.type === 'state' && m.state.pages[0].strokes.length === 1);
  ipadWs.send(JSON.stringify({ type: 'redo' }));
  await afterRedoP;

  const afterPageAddP = waitForMessage(sidebarWs, (m) => m.type === 'state' && m.state.pages.length === 2);
  sidebarWs.send(JSON.stringify({ type: 'page:add' }));
  const pageAdded = await afterPageAddP;
  assert.equal(pageAdded.state.activePageIndex, 1);

  sidebarWs.close();
  sidebarWs2.close();
  ipadWs.close();
});
