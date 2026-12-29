'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pmisPicker', {
  onImage: (use) => ipcRenderer.once('screen-image', (_event, url) => use(url)),
  done: (color) => ipcRenderer.send('picked-color', color),
});
