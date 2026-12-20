const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pizarraDesktop', {
  isElectron: true,
  platform: process.platform,
  getConnectionInfo: () => ipcRenderer.invoke('pizarra:get-info'),
  getWindowState: () => ipcRenderer.invoke('pizarra:get-window-state'),
  setSide: (side) => ipcRenderer.invoke('pizarra:set-side', side),
  toggleCollapse: () => ipcRenderer.invoke('pizarra:toggle-collapse'),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('pizarra:set-always-on-top', flag),
  hideWindow: () => ipcRenderer.invoke('pizarra:hide'),
  copyImage: (dataUrl) => ipcRenderer.invoke('pizarra:copy-image', dataUrl),
  onEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('pizarra:event', handler);
    return () => ipcRenderer.removeListener('pizarra:event', handler);
  },
});
