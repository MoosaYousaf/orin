// Preserve the core license and notices alongside both editions, outside app.asar.
// Vite emits notices for dependencies bundled into the renderer separately.
const fs = require('node:fs');
const path = require('node:path');
const dest = 'dist/notices';
fs.mkdirSync(dest, { recursive: true });
fs.copyFileSync('LICENSE', path.join(dest, 'Orin-core.txt'));
for (const file of ['LICENSE', 'LICENSES.chromium.html']) {
  fs.copyFileSync('node_modules/electron/dist/' + file, path.join(dest, 'Electron-' + file));
}
fs.copyFileSync('dist/renderer/renderer-licenses.md', path.join(dest, 'Renderer.md'));
fs.copyFileSync('build/lobehub-icons-LICENSE.txt', path.join(dest, 'Provider-logos.txt'));
const entries = [];
for (const [dir, pkg] of Object.entries(require('../package-lock.json').packages)) {
  if (!dir || pkg.dev || !fs.existsSync(dir)) continue;
  const paths = fs.readdirSync(dir).filter(f => /^(licen[cs]e|notice|copying)/i.test(f)).map(f => path.join(dir, f));
  // The npm tarball omits libraries/javascript/LICENSE in standard-webhooks/standard-webhooks.
  if (!paths.length && dir === 'node_modules/standardwebhooks' && pkg.version === '1.1.1') paths.push('build/standardwebhooks-LICENSE.txt');
  if (!paths.length) throw new Error('Review missing package notice for ' + dir);
  entries.push(dir + ' ' + pkg.version + ' (' + pkg.license + ')', ...paths.map(f => fs.readFileSync(f, 'utf8')));
}
fs.writeFileSync(path.join(dest, 'Dependencies.txt'), entries.join('\n\n'));
