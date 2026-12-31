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
  backupInfo: () => ipcRenderer.invoke('backup-info'),
  backUpNow: () => ipcRenderer.invoke('backup-now'),
  onBackedUp: (show) => {
    const listen = () => show();
    ipcRenderer.on('backed-up', listen);
    return () => ipcRenderer.removeListener('backed-up', listen);
  },
  setUpBackup: () => ipcRenderer.invoke('set-up-backup'),
  // A project file opened from outside: its content, once. The page cannot ask for any other file.
  onOpenFile: (take) => {
    const listen = () => take();
    ipcRenderer.on('open-file', listen);
    return () => ipcRenderer.removeListener('open-file', listen);
  },
  takeOpenedFile: () => ipcRenderer.invoke('take-file'),
  // Updates: what is on offer or waiting, and the user's choice of when. Only a time crosses, never a file or address.
  updateState: () => ipcRenderer.invoke('update-state'),
  updateAction: (action, at) => ipcRenderer.invoke('update-action', action, at),
  onUpdate: (show) => {
    const listen = (_event, state) => show(state);
    ipcRenderer.on('update-changed', listen);
    return () => ipcRenderer.removeListener('update-changed', listen);
  },
  // The Windows taskbar list of recent projects.
  ...(process.platform === 'win32' && { setRecent: (projects) => ipcRenderer.invoke('set-recent', projects) }),
});
