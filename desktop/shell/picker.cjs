'use strict';
// A screen colour picker: a picture of each display is shown full screen, and the clicked pixel's colour is returned.
const path = require('path');

const HEX = /^#[0-9a-f]{6}$/;
let picking = null;

function pickScreenColor({ BrowserWindow, desktopCapturer, ipcMain, screen }, folder) {
  picking ??= (async () => {
    const displays = screen.getAllDisplays();
    const largest = (side) => Math.max(...displays.map((d) => Math.round(d.size[side] * d.scaleFactor)));
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: largest('width'), height: largest('height') } });
    if (!sources.length) throw new Error('The screen could not be captured.');

    const windows = [];
    try {
      return await new Promise((resolve) => {
        const receive = (event, color) => {
          if (windows.some((w) => !w.isDestroyed() && w.webContents === event.sender)) resolve(typeof color === 'string' && HEX.test(color) ? color : null);
        };
        ipcMain.on('picked-color', receive);
        displays.forEach((display, index) => {
          const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[index] ?? sources[0];
          const overlay = new BrowserWindow({
            ...display.bounds, frame: false, resizable: false, movable: false, skipTaskbar: true, show: false, fullscreen: true,
            webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, spellcheck: false, preload: path.join(folder, 'picker-preload.cjs') },
          });
          windows.push(overlay);
          overlay.setAlwaysOnTop(true, 'screen-saver');
          overlay.on('closed', () => resolve(null));
          overlay.webContents.once('did-finish-load', () => {
            overlay.webContents.send('screen-image', source.thumbnail.toDataURL());
            overlay.show();
            overlay.focus();
          });
          overlay.loadFile(path.join(folder, 'picker.html'));
        });
      });
    } finally {
      ipcMain.removeAllListeners('picked-color');
      for (const w of windows) if (!w.isDestroyed()) w.destroy();
    }
  })().finally(() => { picking = null; });
  return picking;
}

module.exports = { pickScreenColor };
