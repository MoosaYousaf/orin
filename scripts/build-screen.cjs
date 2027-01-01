// Builds the screen helper (native/screen.swift) into dist/native/orin-screen, a universal binary for Intel and Apple
// Silicon. It needs the Xcode Command Line Tools (swiftc); without them Screen control reports that it is missing.
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');

if (process.platform !== 'darwin') process.exit(0);
const root = path.join(__dirname, '..');
const source = path.join(root, 'native/screen.swift');
const out = path.join(root, 'dist/native/orin-screen');
const quiet = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

if (fs.existsSync(out) && fs.statSync(out).mtimeMs > fs.statSync(source).mtimeMs) process.exit(0);
try { quiet('xcrun', ['--find', 'swiftc']); } catch { console.warn('swiftc not found: Screen control needs the Xcode Command Line Tools (xcode-select --install).'); process.exit(0); }
fs.mkdirSync(path.dirname(out), { recursive: true });
// Both slices compile at the same time: one takes about half a minute on an old Mac.
const run = promisify(execFile);
Promise.all(['x86_64', 'arm64'].map(async arch => {
  const slice = `${out}-${arch}`;
  try { await run('xcrun', ['swiftc', '-O', '-target', `${arch}-apple-macos12.0`, source, '-o', slice]); return slice; }
  catch (error) { console.warn(`The screen helper did not build for ${arch}: ${error.stderr?.trim() || error.message}`); return null; }
})).then(built => {
  const slices = built.filter(Boolean);
  if (!slices.length) process.exit(1);
  quiet('lipo', ['-create', ...slices, '-output', out]);
  slices.forEach(slice => fs.rmSync(slice));
  console.log(`Built ${path.relative(root, out)} (${slices.length === 2 ? 'universal' : slices[0].split('-').pop()}).`);
});
