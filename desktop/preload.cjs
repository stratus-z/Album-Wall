const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('albumWallDesktop', {
  saveFile: ({ bytes, filename }) => ipcRenderer.invoke('save-file', { bytes, filename })
});
