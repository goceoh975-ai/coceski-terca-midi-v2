const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('coceskiDesktop', {
  platform: process.platform,
  isElectron: true,
  version: '1.0.0',
});
