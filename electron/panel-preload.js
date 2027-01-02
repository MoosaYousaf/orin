const { contextBridge, ipcRenderer } = require('electron');
// The page of a panel (electron/panels.js). It gets one channel and one event, and nothing of the app.
contextBridge.exposeInMainWorld('orin', {
  on(channel, callback) {
    if (channel !== 'panel') return () => {}; // shared renderer modules subscribe to app events at import time
    const handler = (_event, value) => callback(value);
    ipcRenderer.on('panel', handler);
    return () => ipcRenderer.removeListener('panel', handler);
  },
  invoke: (channel, ...args) => (channel === 'panel:call' ? ipcRenderer.invoke(channel, ...args) : Promise.reject(Error('Unavailable in this window.')))
});
