// Inspect the actual packaged app, including the ASAR, rather than the source tree.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const asar = require('@electron/asar');

function inspect(edition, app) {
  assert.ok(['community', 'official'].includes(edition));
  const official = edition === 'official';
  const resources = path.join(app, 'Contents/Resources');
  const archive = path.join(resources, 'app.asar');
  const entries = asar.listPackage(archive).sort();
  const read = file => asar.extractFile(archive, file).toString('utf8');
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.orinEdition ?? 'community', edition);
  const marker = path.join(resources, 'Orin-official.json');
  assert.equal(fs.existsSync(marker), official, 'unexpected edition marker');
  assert.equal(entries.includes('/electron/official/index.js'), official, 'unexpected official module');
  assert.ok(!entries.some(f => /^\/(?:\.git|\.env|scripts|test|renderer)(?:[./]|$)/.test(f)), 'unexpected development files');
  assert.ok(entries.includes('/dist/native/orin-fn.node'));
  assert.ok(fs.existsSync(path.join(resources, 'orin-speech')));
  assert.ok(fs.existsSync(path.join(resources, 'orin-screen')));
  for (const name of ['Orin-core.txt', 'Dependencies.txt', 'Renderer.md', 'Electron-LICENSE', 'Electron-LICENSES.chromium.html']) {
    assert.ok(fs.statSync(path.join(resources, 'Notices', name)).size > 0, 'missing ' + name);
  }
  if (official) {
    const release = JSON.parse(fs.readFileSync(marker, 'utf8'));
    assert.equal(release.version, pkg.version);
    assert.match(release.core, /^[a-f0-9]{40}$/);
    assert.match(read('electron/edition.js'), /require\('\.\/official'\)/);
    assert.ok(fs.existsSync(path.join(resources, 'Notices/Official.txt')));
  } else {
    assert.ok(!entries.some(f => f.startsWith('/electron/official/')));
    assert.ok(!fs.existsSync(path.join(resources, 'Notices/Official.txt')));
    assert.match(read('electron/edition.js'), /require\('\.\/extensions\/community'\)/);
  }
  const files = fs.readdirSync(app, { recursive: true }).sort();
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  return { edition, version: pkg.version, sha256, files, entries };
}
if (require.main === module) {
  const [edition, app, output] = process.argv.slice(2);
  const record = inspect(edition, app);
  fs.writeFileSync(output, JSON.stringify(record, null, 2) + '\n');
  console.log(edition, record.version, record.entries.length, 'ASAR entries verified');
}
module.exports = { inspect };
