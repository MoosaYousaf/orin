// Draws the crayon mark (crayon-mark.cjs) into build/icon.png, build/icon.icns, and renderer/mark.png, and renders docs/cover.html into
// docs/cover.png, with Electron's own renderer.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { app, BrowserWindow, nativeImage } = require('electron');
const { capturePage } = require('./capture-page.cjs');
const { plainMark, SLATE } = require('./crayon-mark.cjs');

const root = path.join(__dirname, '..');
async function capture(file, width, height, scale = 1) {
  const win = new BrowserWindow({ show: false, width, height, useContentSize: true, transparent: true, frame: false });
  await win.loadFile(file);
  await win.webContents.executeJavaScript('Promise.all([...document.images].map(image => image.decode()))');
  await win.webContents.executeJavaScript('document.fonts.ready');
  await new Promise(r => setTimeout(r, 400));
  const image = scale === 1 ? await win.webContents.capturePage({ x: 0, y: 0, width, height }) : nativeImage.createFromBuffer(await capturePage(win, width, height, scale));
  win.destroy();
  return image;
}

// Closing the icon window must not quit the app before the cover renders.
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const paper = new BrowserWindow({ show: false });
  await paper.loadURL('data:text/html,<body>');
  const source = fs.readFileSync(path.join(__dirname, 'crayon-mark.cjs'), 'utf8');
  const [tile, letters] = (await paper.webContents.executeJavaScript(`(() => { ${source}
    const icon = document.createElement('canvas'), ink = document.createElement('canvas'), mark = document.createElement('canvas');
    draw(icon, 1024, MARK, { pad: 100 });
    draw(ink, 952, MARK, { tile: false });
    mark.width = mark.height = 132;
    const c = mark.getContext('2d'); c.imageSmoothingQuality = 'high'; c.drawImage(ink, ...VIEW.map(v => v * 4), 0, 0, 132, 132);
    return [icon, mark].map(canvas => canvas.toDataURL('image/png'));
  })()`)).map(url => nativeImage.createFromDataURL(url));
  paper.destroy();
  const master = nativeImage.createFromBuffer(tile.toPNG());
  fs.writeFileSync(path.join(root, 'build/icon.png'), master.toPNG());
  fs.writeFileSync(path.join(root, 'renderer/mark.png'), letters.toPNG());
  // Crayon grain blurs at 32 px and below, so the small icons use the plain letters.
  const page = path.join(app.getPath('temp'), 'orin-icon.html');
  fs.writeFileSync(page, `<body style="margin:0;background:transparent"><svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" style="display:block"><rect x="100" y="100" width="824" height="824" rx="186" fill="${SLATE}"/><g transform="translate(100 100) scale(3.462)" fill="none" stroke="#f6f6f3" stroke-width="17" stroke-linecap="round">${plainMark()}</g></svg>`);
  const small = await capture(page, 1024, 1024);
  const set = path.join(app.getPath('temp'), 'orin.iconset');
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const [px, name] of [[size, ''], [size * 2, '@2x']]) fs.writeFileSync(path.join(set, `icon_${size}x${size}${name}.png`), (px > 32 ? master : small).resize({ width: px, height: px, quality: 'best' }).toPNG());
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(root, 'build/icon.icns')]);
  const cover = await capture(path.join(root, 'docs/cover.html'), 920, 810, 3);
  fs.writeFileSync(path.join(root, 'docs/cover.png'), cover.toPNG());
  process.stdout.write('Wrote build/icon.icns, build/icon.png, renderer/mark.png, docs/cover.png\n');
  app.exit(0);
});
