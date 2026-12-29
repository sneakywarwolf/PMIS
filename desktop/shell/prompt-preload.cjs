'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pmisPrompt', { submit: (value) => ipcRenderer.send('passphrase', value) });
