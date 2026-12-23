// Test runs of the real app stay out of the user's way: no window on the screen, no focus change, no Dock icon, and no
// notification. The windows are transparent, not hidden, so Chromium still draws them and screenshots work.
// They keep the size that the app asks for on any display, so a small CI screen gives the same layout.
// Load it before electron/main.js, or with `electron -r ./scripts/quiet.cjs .`. ORIN_TEST_SHOW=1 shows the windows.
const Module = require('node:module');
const electron = require('electron');
// Electron answers an uncaught error with a dialog that waits for a person. A test run ends instead.
process.on('uncaughtException', error => { process.stderr.write(`${error.stack || error}\n`); electron.app.exit(1); });
if (process.env.ORIN_TEST_SHOW !== '1') {
  const { app, BrowserWindow, Notification } = electron;
  const accessory = () => { app.setActivationPolicy?.('accessory'); app.dock?.hide(); };
  accessory();
  app.whenReady().then(accessory);
  app.focus = () => {};
  if (app.dock) app.dock.bounce = () => -1;
  Notification.prototype.show = () => {};
  const quiet = win => {
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.show = () => win.showInactive();
    win.focus = () => win.webContents.focus();
    win.setFullScreen = () => {};
    return win;
  };
  const Quiet = new Proxy(BrowserWindow, {
    construct(Target, [options = {}]) {
      const win = quiet(new Target({ ...options, show: false, enableLargerThanScreen: true }));
      if (options.width && options.height) win.setSize(options.width, options.height); // creation cuts the size to the display
      if (options.show !== false) win.showInactive();
      return win;
    }
  });
  const replaced = Object.create(electron, { BrowserWindow: { value: Quiet, enumerable: true } });
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'electron' ? replaced : load.call(this, request, ...rest); };
}
