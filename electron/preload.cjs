// Narrow, safe bridge between the UI and the main process.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('smearApp', {
  saveFile: opts => ipcRenderer.invoke('save-file', opts),
  saveFolder: opts => ipcRenderer.invoke('save-folder', opts),
  showItem: p => ipcRenderer.invoke('show-item', p),
  onMenu: cb => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
  onOpenFiles: cb => ipcRenderer.on('open-files', (_e, batch) => cb(batch)),
  platform: process.platform,
});
