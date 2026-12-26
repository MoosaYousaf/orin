const fs = require('node:fs');
const path = require('node:path');
const worktree = require('../worktree');
const { git } = require('../git');
const { childEnv } = require('../providers/cli');

// The user's check command on the result of a team (coordinator.js). The agents of a team change the user's own folder,
// and the command runs what they wrote. So it runs on a copy of the current files (worktree.startCompare): the sandbox
// protects the .git file of a worktree, but not the .git folder of a checkout, where a program could write a hook.
const MINUTES = 30, OUTPUT_MAX = 6000;

// Runs one check with a time limit. A command that cannot start is a failure, never "no check".
async function limited(start, { dir, temp, signal, minutes = MINUTES }) {
  const limit = AbortSignal.timeout(minutes * 60000);
  fs.mkdirSync(temp, { recursive: true, mode: 0o700 });
  const { passed, code, output } = await start({ dir, temp, env: childEnv(), signal: AbortSignal.any([signal, limit]) });
  return { passed: passed === true && !limit.aborted, code: code ?? null,
    output: `${String(output || '').slice(-OUTPUT_MAX)}${limit.aborted ? '\n[The check took too long and was stopped.]' : ''}`.trim() };
}

// last: the previous check of the same team. The same command does not run again on files that already passed or failed
// it when settled is true; without settled a failure runs again, because the cause can be outside the files.
// Returns { command, tree, passed, code, output }, or null when it was stopped.
async function checkFiles({ command, run }, { cwd, folder, signal, last = null, settled = false }) {
  let copy = null, tree = null;
  try {
    fs.rmSync(folder, { recursive: true, force: true });
    copy = await worktree.startCompare(cwd, path.join(folder, 'work'));
    tree = (await git(copy.worktree, ['rev-parse', 'HEAD^{tree}'])).trim();
    if (last?.tree === tree && last.command === command && (last.passed || settled)) return last;
    if (signal.aborted) return null;
    const result = await limited(run, { dir: copy.cwd, temp: path.join(folder, 'temp'), signal });
    if (signal.aborted) return null;
    if (copy.skipped) result.output = `${result.output}\n[${copy.skipped} new files were too large or too many for the copy.]`.trim();
    return { command, tree, ...result };
  } catch (error) {
    return signal.aborted ? null : { command, tree, passed: false, code: null, output: `Orchestaff could not run the check: ${error.message}` };
  } finally {
    if (copy) await worktree.removeCompare(copy);
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

module.exports = { checkFiles, limited, OUTPUT_MAX };
