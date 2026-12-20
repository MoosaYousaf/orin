const { contextBridge, ipcRenderer } = require('electron');
const allowed = new Set(['artifact:snapshot', 'visual:issue', 'visual:revoke', 'open:external']);
contextBridge.exposeInMainWorld('orin', {
  // Shared renderer modules subscribe at import time. This host receives no app events.
  on() { return () => {}; },
  invoke(channel, ...args) {
    if (!allowed.has(channel)) return Promise.reject(Error('Unavailable in a separate preview.'));
    return ipcRenderer.invoke(channel, ...args);
  }
});
