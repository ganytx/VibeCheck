const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vibecheckDesktop', {
  isDesktop: true,
  platform: process.platform,
  shell: 'electron',
  hasTitleBarOverlay: true,
  selectFolder: () => ipcRenderer.invoke('dialog:openDirectory'),
});
