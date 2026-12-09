const fs = require('node:fs');
const path = require('node:path');

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'w', 0o600);
    fs.writeFileSync(fd, JSON.stringify(data));
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
  }
}
// Appends one JSON line to a private (0600) log. Past max bytes the older half goes, so the log stays small.
function appendLine(file, value, max = 1024 * 1024) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = JSON.stringify(value) + '\n';
  let size = 0;
  try { size = fs.statSync(file).size; } catch {}
  if (size + line.length > max) {
    const kept = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const text = kept.slice(Math.ceil(kept.length / 2)).map(l => l + '\n').join('');
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, text, { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  fs.appendFileSync(file, line, { mode: 0o600 });
}
module.exports = { writeJson, appendLine };
