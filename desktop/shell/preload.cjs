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
  // A project file opened from outside: its content, once. The page cannot ask for any other file.
  onOpenFile: (take) => {
    const listen = () => take();
    ipcRenderer.on('open-file', listen);
    return () => ipcRenderer.removeListener('open-file', listen);
  },
  takeOpenedFile: () => ipcRenderer.invoke('take-file'),
  // Sent by the shell while it fetches and installs an update; null when it has stopped.
  onUpdateProgress: (show) => {
    const listen = (_event, state) => show(state);
    ipcRenderer.on('update-progress', listen);
    return () => ipcRenderer.removeListener('update-progress', listen);
  },
  // The Windows taskbar list of recent projects.
  ...(process.platform === 'win32' && { setRecent: (projects) => ipcRenderer.invoke('set-recent', projects) }),
});
