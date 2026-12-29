const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vibecheckDesktop', {
  isDesktop: true,
  platform: process.platform,
  selectFolder: () => ipcRenderer.invoke('dialog:openDirectory'),
});
