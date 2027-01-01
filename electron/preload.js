const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Main registers one handler per action, so only those channels answer an invoke.
const events = new Set(['changed', 'thread-changed', 'run-update', 'run-state', 'approval', 'approval-done', 'question', 'git-changed', 'menu', 'open-thread', 'open-requests', 'voice', 'fn-key', 'limits', 'local', 'terminal', 'tasks', 'planner', 'skills-changed', 'automation-changed']);
contextBridge.exposeInMainWorld('orin', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  // The path of a dropped or pasted File; empty when it has none (for example a screenshot in the clipboard).
  // A real path is also granted to main on a channel the page cannot reach, so files:attach takes only files the user
  // dropped or pasted, not any path a page script names. A File made by script has no path.
  pathFor: file => { const found = webUtils.getPathForFile(file); if (found) ipcRenderer.send('orin-file-grant', found); return found; },
  on: (channel, callback) => {
    if (!events.has(channel)) throw new Error(`Unknown event ${channel}`);
    const handler = (_event, value) => callback(value);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  }
});
