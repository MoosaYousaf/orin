// A panel is a small window of an official module that floats over every app, also over one in full screen.
// It never takes the keyboard (focusable: false): keys must keep going to the app under it, and a click on the panel
// leaves that app in front. Its page reaches only the functions that its module gives (panel:call in main.js).
const path = require('node:path');

const MARGIN = 24;
const inside = (b, p, margin = 0) => p.x >= b.x - margin && p.x < b.x + b.width + margin && p.y >= b.y - margin && p.y < b.y + b.height + margin;
// The same place when the point is free, else the corner of the display that is farthest from the point.
function place(bounds, point, area) {
  if (!inside(bounds, point, MARGIN)) return bounds;
  const xs = [area.x + 16, area.x + area.width - bounds.width - 16], ys = [area.y + 16, area.y + area.height - bounds.height - 16];
  const corners = xs.flatMap(x => ys.map(y => ({ ...bounds, x, y })));
  const far = c => Math.hypot(c.x + c.width / 2 - point.x, c.y + c.height / 2 - point.y);
  return corners.filter(c => !inside(c, point, 4)).sort((a, b) => far(b) - far(a))[0] || bounds;
}

class Panels {
  // url is the page of the app without a hash; displays gives the display at a point (Electron's screen).
  constructor({ BrowserWindow, url, displays }) { Object.assign(this, { BrowserWindow, url, displays }); this.open = new Map(); }
  owns(event) {
    const panel = this.open.get(event.sender);
    return !!panel && event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === panel.url;
  }
  call(event, name, args) {
    const calls = this.owns(event) && this.open.get(event.sender).calls;
    if (!calls || !Object.hasOwn(calls, name)) throw new Error('Unavailable in this window.');
    return calls[name](...args);
  }
  show(id, { title, width, height, calls, onClose = () => {} }) {
    const area = this.displays.getPrimaryDisplay().workArea;
    const win = new this.BrowserWindow({ title, width, height, x: area.x + area.width - width - 16, y: area.y + area.height - height - 16,
      type: 'panel', frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false, focusable: false, acceptFirstMouse: true, skipTaskbar: true, show: false, transparent: true, hasShadow: true,
      webPreferences: { preload: path.join(__dirname, 'panel-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const url = `${this.url}#panel-${id}`, wc = win.webContents;
    this.open.set(wc, { url, calls });
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    win.once('ready-to-show', () => win.showInactive());
    win.on('closed', () => { this.open.delete(wc); onClose(); });
    win.loadURL(url).catch(() => { if (!win.isDestroyed()) win.destroy(); });
    const alive = fn => (...args) => (win.isDestroyed() ? undefined : fn(...args));
    return {
      send: alive(value => wc.send('panel', value)),
      close: alive(() => win.close()),
      // The top edge can move up, so that a panel at the bottom of the display does not grow out of it.
      resize: alive(next => { const b = win.getBounds(), a = this.displays.getDisplayMatching(b).workArea; win.setBounds({ ...b, height: next, y: Math.max(a.y, Math.min(b.y, a.y + a.height - next - 8)) }); }),
      // Leaves the place of a click that another app must get.
      clear: alive(point => { const b = win.getBounds(), next = place(b, point, this.displays.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) }).workArea); if (next !== b) win.setBounds(next); return next !== b; })
    };
  }
}
module.exports = { Panels, place };
