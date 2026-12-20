const fs = require('node:fs');
const path = require('node:path');

// Bridges macOS Fn / Globe key press, release, and chord-cancel events from the native
// AppKit local monitor (native/fn-key.m) to the focused Electron window.
const DEFAULT_ADDON = path.join(__dirname, '../dist/native/orin-fn.node');

function loadAddon(addonPath = DEFAULT_ADDON) {
  if (process.platform !== 'darwin' || !fs.existsSync(addonPath)) return null;
  return require(addonPath);
}

class FnKeyMonitor {
  constructor({ addon, addonPath = DEFAULT_ADDON, getFocusedWindow = () => null, onEvent = () => {}, onError = () => {} } = {}) {
    this.addon = addon === undefined ? null : addon;
    this.addonLoaded = addon !== undefined;
    this.addonPath = addonPath;
    this.getFocusedWindow = getFocusedWindow;
    this.onEvent = onEvent;
    this.onError = onError;
    this.activeWindow = null;
    this.running = false;
  }

  start() {
    if (this.running) return true;
    if (!this.addonLoaded) {
      this.addonLoaded = true;
      try { this.addon = loadAddon(this.addonPath); } catch (error) { this.onError(error); return false; }
    }
    if (!this.addon?.start) return false;
    try {
      this.addon.start(type => this.handle(type));
      this.running = true;
      return true;
    } catch (error) {
      this.onError(error);
      return false;
    }
  }

  handle(type) {
    if (type === 'down') {
      const win = this.getFocusedWindow();
      if (!win || win.isDestroyed?.()) return;
      this.activeWindow = win;
      this.onEvent(win, 'down');
      return;
    }
    if ((type === 'up' || type === 'cancel') && this.activeWindow) {
      const win = this.activeWindow;
      this.activeWindow = null;
      if (!win.isDestroyed?.()) this.onEvent(win, type);
    }
  }

  blur(win) {
    if (this.activeWindow !== win) return;
    this.activeWindow = null;
    if (!win.isDestroyed?.()) this.onEvent(win, 'up');
  }

  stop() {
    this.activeWindow = null;
    if (!this.running) return;
    this.running = false;
    try { this.addon?.stop?.(); } catch {}
  }
}

module.exports = { FnKeyMonitor, DEFAULT_ADDON };
