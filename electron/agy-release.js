const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

// Release source and SHA-512 verification used by Google's official CLI installer:
// https://antigravity.google/cli/install.sh
const RELEASES = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
async function installAgy({ prefix, run, env, fetch = globalThis.fetch, platform = process.platform, arch = process.arch }) {
  if (platform !== 'darwin' || !['x64', 'arm64'].includes(arch)) throw new Error('Antigravity updates in Orchestaff currently support Intel and Apple Silicon Macs.');
  const signal = AbortSignal.timeout(5 * 60 * 1000);
  const response = await fetch(`${RELEASES}/manifests/darwin_${arch === 'x64' ? 'amd64' : 'arm64'}.json`, { signal });
  if (!response.ok) throw new Error(`Antigravity release lookup failed (HTTP ${response.status}).`);
  const manifest = await response.json();
  const url = new URL(manifest.url);
  if (url.protocol !== 'https:' || url.hostname !== 'storage.googleapis.com' || !url.pathname.startsWith('/antigravity-public/') || !/^[a-f0-9]{128}$/i.test(manifest.sha512)) throw new Error('Invalid Antigravity release manifest.');
  const download = await fetch(url.href, { signal });
  if (!download.ok || !download.body) throw new Error(`Antigravity download failed (HTTP ${download.status}).`);
  const payload = path.join(prefix, 'release.download');
  const hash = crypto.createHash('sha512');
  let size = 0;
  const verify = new Transform({ transform(chunk, _encoding, callback) {
    size += chunk.length;
    if (size > 512 * 1024 * 1024) return callback(new Error('Antigravity download exceeds the size limit.'));
    hash.update(chunk); callback(null, chunk);
  } });
  await pipeline(Readable.fromWeb(download.body), verify, fs.createWriteStream(payload, { mode: 0o600 }), { signal });
  if (hash.digest('hex') !== manifest.sha512.toLowerCase()) throw new Error('Antigravity release checksum did not match.');
  const bin = path.join(prefix, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const executable = path.join(bin, 'agy');
  if (url.pathname.endsWith('.tar.gz')) {
    await run('/usr/bin/tar', ['-xzf', payload, '-C', bin, 'antigravity'], { env, cwd: prefix, timeout: 30000 });
    const extracted = path.join(bin, 'antigravity');
    if (!fs.lstatSync(extracted).isFile()) throw new Error('Antigravity archive did not contain a regular executable.');
    fs.renameSync(extracted, executable);
  } else {
    fs.renameSync(payload, executable);
  }
  fs.chmodSync(executable, 0o755);
  fs.rmSync(payload, { force: true });
}

module.exports = { installAgy };
