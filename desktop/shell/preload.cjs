'use strict';
// The main window's only bridge to the shell.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pmisDesktop', { pickColor: () => ipcRenderer.invoke('pick-color') });
