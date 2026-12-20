// Builds the macOS Fn key monitor addon (native/fn-key.m) into dist/native/orin-fn.node, a universal N-API v8
// addon for Intel and Apple Silicon. It needs the Xcode Command Line Tools (clang) and Node-API headers.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

if (process.platform !== 'darwin') process.exit(0);
const root = path.join(__dirname, '..');
const source = path.join(root, 'native/fn-key.m');
const out = path.join(root, 'dist/native/orin-fn.node');
const quiet = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const works = (cmd, args) => { try { quiet(cmd, args); return true; } catch { return false; } };

function findNodeInclude() {
  const candidates = [
    process.env.NODE_INCLUDE_DIR,
    path.resolve(path.dirname(process.execPath), '../include/node'),
    '/opt/homebrew/include/node',
    '/usr/local/include/node'
  ].filter(Boolean);
  return candidates.find(dir => fs.existsSync(path.join(dir, 'node_api.h'))) || null;
}

function build() {
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs > fs.statSync(source).mtimeMs) return;
  if (!works('xcrun', ['--find', 'clang'])) {
    console.warn('clang not found: Fn key voice input needs the Xcode Command Line Tools (xcode-select --install).');
    return;
  }
  const includeDir = findNodeInclude();
  if (!includeDir) {
    console.warn('node_api.h not found: skipping Fn key helper build (set NODE_INCLUDE_DIR to build it).');
    return;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const slices = [];
  for (const arch of ['x86_64', 'arm64']) {
    const slice = `${out}-${arch}`;
    try {
      quiet('xcrun', [
        'clang', '-fobjc-arc', '-O2', '-Wall', '-Wextra', '-Werror',
        '-bundle', '-undefined', 'dynamic_lookup',
        '-DNAPI_VERSION=8',
        `-I${includeDir}`,
        '-target', `${arch}-apple-macos12.0`,
        '-framework', 'AppKit',
        source, '-o', slice
      ]);
      slices.push(slice);
    } catch (error) {
      console.warn(`The Fn key helper did not build for ${arch}: ${error.stderr?.toString().trim() || error.message}`);
    }
  }
  if (!slices.length) process.exit(1);
  quiet('lipo', ['-create', ...slices, '-output', out]);
  slices.forEach(s => fs.rmSync(s));
  console.log(`Built ${path.relative(root, out)} (${slices.length === 2 ? 'universal' : slices[0].split('-').pop()}).`);
}

build();
