const path = require('path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  screen,
  ipcMain,
  clipboard,
  nativeImage,
} = require('electron');
const { startPizarraServer } = require('./server');

let mainWindow = null;
let tray = null;
let serverInstance = null;

const sidebarState = {
  side: 'right', // 'right' | 'left'
  width: 390,
  collapsed: false,
  alwaysOnTop: true,
};

const EDGE_MARGIN = 10;
const COLLAPSED_WIDTH = 44;

function getTargetBounds() {
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const w = sidebarState.collapsed ? COLLAPSED_WIDTH : sidebarState.width;
  const h = Math.max(400, area.height - EDGE_MARGIN * 2);
  const y = area.y + EDGE_MARGIN;
  const x = sidebarState.side === 'right'
    ? area.x + area.width - w - EDGE_MARGIN
    : area.x + EDGE_MARGIN;

  return { x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) };
}

function dockWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const bounds = getTargetBounds();
  mainWindow.setBounds(bounds, true);
}

function applyAlwaysOnTop() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (sidebarState.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setVisibleOnAllWorkspaces(false);
  }
}

function sendEventToRenderer(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pizarra:event', payload);
  }
}

function toggleWindowVisibility() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    dockWindow();
    mainWindow.show();
  }
}

function createTrayIcon() {
  // Minimal crisp 18x18 monochrome pen icon encoded as SVG data URL -> nativeImage
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
      <path d="m15 5 4 4"/>
    </svg>
  `.trim();
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  const img = nativeImage.createFromDataURL(dataUrl);
  if (process.platform === 'darwin') {
    img.setTemplateImage(true);
  }
  return img;
}

function rebuildTrayMenu() {
  if (!tray) return;
  const template = [
    {
      label: 'Mostrar / Ocultar Pizarra (⌘⇧P)',
      click: () => toggleWindowVisibility(),
    },
    {
      label: 'Mostrar código QR del iPad',
      click: () => {
        if (mainWindow && !mainWindow.isVisible()) {
          dockWindow();
          mainWindow.show();
        }
        if (sidebarState.collapsed) {
          sidebarState.collapsed = false;
          dockWindow();
          sendEventToRenderer({ type: 'window-state', state: { ...sidebarState } });
        }
        sendEventToRenderer({ type: 'open-qr' });
      },
    },
    { type: 'separator' },
    {
      label: 'Acoplar a la derecha',
      type: 'radio',
      checked: sidebarState.side === 'right',
      click: () => {
        sidebarState.side = 'right';
        dockWindow();
        sendEventToRenderer({ type: 'window-state', state: { ...sidebarState } });
      },
    },
    {
      label: 'Acoplar a la izquierda',
      type: 'radio',
      checked: sidebarState.side === 'left',
      click: () => {
        sidebarState.side = 'left';
        dockWindow();
        sendEventToRenderer({ type: 'window-state', state: { ...sidebarState } });
      },
    },
    {
      label: 'Siempre visible encima',
      type: 'checkbox',
      checked: sidebarState.alwaysOnTop,
      click: (item) => {
        sidebarState.alwaysOnTop = item.checked;
        applyAlwaysOnTop();
        sendEventToRenderer({ type: 'window-state', state: { ...sidebarState } });
      },
    },
    { type: 'separator' },
    {
      label: 'Salir de Pizarra Sidebar',
      click: () => app.quit(),
    },
  ];

  tray.setContextMenu(Menu.buildFromTemplate(template));
}

async function createSidebarWindow() {
  const bounds = getTargetBounds();

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: COLLAPSED_WIDTH,
    maxWidth: 760,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    resizable: true,
    movable: true,
    skipTaskbar: true,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  applyAlwaysOnTop();

  // Keep remembered width when user resizes the sidebar edge
  mainWindow.on('resize', () => {
    if (!mainWindow || mainWindow.isDestroyed() || sidebarState.collapsed) return;
    const [w] = mainWindow.getSize();
    if (w >= 240 && w <= 760) {
      sidebarState.width = w;
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  await mainWindow.loadURL(serverInstance.info.sidebarUrl);
}

function registerIpc() {
  ipcMain.handle('pizarra:get-info', async () => {
    return serverInstance.getConnectionInfo();
  });

  ipcMain.handle('pizarra:get-window-state', () => {
    return { ...sidebarState };
  });

  ipcMain.handle('pizarra:set-side', (_event, side) => {
    if (side === 'left' || side === 'right') {
      sidebarState.side = side;
      dockWindow();
      rebuildTrayMenu();
    }
    return { ...sidebarState };
  });

  ipcMain.handle('pizarra:toggle-collapse', () => {
    sidebarState.collapsed = !sidebarState.collapsed;
    dockWindow();
    return { ...sidebarState };
  });

  ipcMain.handle('pizarra:set-always-on-top', (_event, flag) => {
    sidebarState.alwaysOnTop = !!flag;
    applyAlwaysOnTop();
    rebuildTrayMenu();
    return { ...sidebarState };
  });

  ipcMain.handle('pizarra:hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }
    return true;
  });

  ipcMain.handle('pizarra:copy-image', (_event, dataUrl) => {
    if (!dataUrl || typeof dataUrl !== 'string') return false;
    const image = nativeImage.createFromDataURL(dataUrl);
    if (image.isEmpty()) return false;
    clipboard.writeImage(image);
    return true;
  });
}

app.whenReady().then(async () => {
  // Keep macOS app clean in the menu bar without cluttering the Dock
  if (process.platform === 'darwin' && app.dock) {
    app.dock.hide();
  }

  serverInstance = await startPizarraServer({ port: 4829 });
  registerIpc();
  await createSidebarWindow();

  tray = new Tray(createTrayIcon());
  tray.setToolTip('Pizarra Sidebar · iPad');
  rebuildTrayMenu();

  // Global toggle shortcut: Cmd+Shift+P on macOS (Ctrl+Shift+P elsewhere)
  globalShortcut.register('CommandOrControl+Shift+P', () => {
    toggleWindowVisibility();
  });

  screen.on('display-metrics-changed', () => {
    dockWindow();
  });
});

app.on('activate', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    dockWindow();
    mainWindow.show();
  }
});

app.on('will-quit', async () => {
  globalShortcut.unregisterAll();
  if (serverInstance) {
    await serverInstance.close();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
