'use strict';
// The main window's only bridge to the shell.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pmisDesktop', {
  // Not on macOS: capturing the screen there needs a permission an unsigned app cannot rely on, and without it the
  // picture shows only the wallpaper, so a picked colour could be wrong.
  ...(process.platform !== 'darwin' && { pickColor: () => ipcRenderer.invoke('pick-color') }),
  onSaved: (show) => {
    const listen = (_event, name) => show(name);
    ipcRenderer.on('saved', listen);
    return () => ipcRenderer.removeListener('saved', listen);
  },
  // No path crosses this bridge: the shell only ever shows the file it saved last.
  showSaved: () => ipcRenderer.invoke('show-saved'),
  backupStatus: () => ipcRenderer.invoke('backup-status'),
  setUpBackup: () => ipcRenderer.invoke('set-up-backup'),
});
