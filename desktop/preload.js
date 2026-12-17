/* DECOUPLE — sandboxed preload bridge (no Node APIs reach the renderer). */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('DECOUPLE_DESKTOP', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome
  },
  saveImage: function (payload) {
    return ipcRenderer.invoke('decouple:save-image', payload);
  }
});
