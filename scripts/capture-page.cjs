// Render at an explicit pixel density rather than depending on the connected Mac display.
async function capturePage(win, width, height, scale = 2) {
  const contents = win.webContents;
  contents.debugger.attach('1.3');
  try {
    await contents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
    await contents.executeJavaScript('Promise.all([...document.images].map(image => image.decode()))');
    await contents.executeJavaScript('document.fonts.ready');
    await new Promise(resolve => setTimeout(resolve, 200));
    const { data } = await contents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
    return Buffer.from(data, 'base64');
  } finally {
    await contents.debugger.sendCommand('Emulation.clearDeviceMetricsOverride').catch(() => {});
    contents.debugger.detach();
  }
}

module.exports = { capturePage };
