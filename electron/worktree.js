const fs = require('node:fs');
const path = require('node:path');
const { git: rawGit, root, inert } = require('./git');

// Every git call here runs with the repository's filter and merge drivers turned off (git.inert).
const git = async (cwd, args, options = {}) => rawGit(cwd, args, { ...options, env: { ...await inert(cwd), ...options.env } });

// Git work for planner runs. Each run has an integration branch in its own worktree; each engineer task has its own
// branch and worktree from it. The user's checkout changes only at apply. Commits use the user's git identity, or
// "Orin" when the repository has none.
const DIFF_MAX = 60000;
const named = async (top, env = {}) => {
  const name = (await git(top, ['config', 'user.name']).catch(() => '')).trim();
  const email = (await git(top, ['config', 'user.email']).catch(() => '')).trim();
  return { ...env, ...(name ? {} : { GIT_AUTHOR_NAME: 'Orin', GIT_COMMITTER_NAME: 'Orin' }), ...(email ? {} : { GIT_AUTHOR_EMAIL: 'orin@localhost', GIT_COMMITTER_EMAIL: 'orin@localhost' }) };
};
// Merges and commits must not run filters or external merge drivers from the repository's own config.
const SAFE = ['-c', 'merge.renormalize=false', '-c', 'commit.gpgsign=false'];

async function startRun(cwd, dir, id) {
  const top = await root(cwd);
  const base = (await git(top, ['rev-parse', 'HEAD'])).trim();
  const branch = `orin/run-${id}`;
  const integration = path.join(dir, 'integration');
  fs.mkdirSync(dir, { recursive: true });
  await git(top, ['worktree', 'add', '-b', branch, integration, base]);
  return { top, base, branch, integration };
}

async function startTask(run, n) {
  // A ref cannot be both a file and a folder, so a task branch is a sibling of the run branch, not under it.
  const branch = `${run.branch}-task-${n}`;
  const worktree = path.join(path.dirname(run.integration), `task-${n}`);
  const from = (await git(run.integration, ['rev-parse', 'HEAD'])).trim();
  await git(run.top, ['worktree', 'add', '-b', branch, worktree, from]);
  return { branch, worktree, from };
}

// Commits whatever the engineer changed. Returns the commit, or null when nothing changed.
async function commitTask(worktree, message) {
  await git(worktree, ['add', '-A']);
  if (!(await git(worktree, ['status', '--porcelain'])).trim()) return null;
  await git(worktree, [...SAFE, 'commit', '-q', '--no-verify', '-m', message], { env: await named(worktree) });
  return (await git(worktree, ['rev-parse', 'HEAD'])).trim();
}

// The change between two commits: file stats in full, the patch up to DIFF_MAX characters.
async function diff(cwd, from, to) {
  const [stat, patch] = await Promise.all([
    git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--stat', `${from}..${to}`]),
    git(cwd, ['diff', '--no-ext-diff', '--no-textconv', `${from}..${to}`], { timeout: 30000 })
  ]);
  return { stat: stat.trim(), patch: patch.length > DIFF_MAX ? `${patch.slice(0, DIFF_MAX)}\n[… ${patch.length - DIFF_MAX} more characters]` : patch };
}

// Removes one task's worktree and branch, for a task that never started.
async function removeTask(run, task) {
  await git(run.top, ['worktree', 'remove', '--force', task.worktree]).catch(() => {});
  await git(run.top, ['branch', '-D', task.branch]).catch(() => {});
}

// The paths a change touches, relative to the repository root.
async function changedFiles(cwd, from, to) {
  return (await git(cwd, ['diff', '--no-ext-diff', '--no-renames', '--name-only', `${from}..${to}`])).split('\n').filter(Boolean);
}

// Merges a task branch into the integration branch. A conflict is aborted and reported, so the branch stays clean.
async function merge(run, branch) {
  try {
    await git(run.integration, [...SAFE, 'merge', '--no-ff', '--no-edit', '-q', branch], { env: await named(run.integration) });
    return { merged: true, commit: (await git(run.integration, ['rev-parse', 'HEAD'])).trim() };
  } catch (error) {
    const conflicts = (await git(run.integration, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
    await git(run.integration, ['merge', '--abort']).catch(() => {});
    return { merged: false, conflicts, error: error.message.split('\n')[0] };
  }
}

// Merges the integration branch into the branch the user has checked out.
async function apply(run) {
  try {
    await git(run.top, [...SAFE, 'merge', '--no-ff', '--no-edit', '-q', run.branch], { env: await named(run.top) });
    return { applied: true };
  } catch (error) {
    const conflicts = (await git(run.top, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
    await git(run.top, ['merge', '--abort']).catch(() => {});
    return { applied: false, conflicts, error: error.message.split('\n')[0] };
  }
}

// Removes the run's worktrees and branches. Applied work stays in the user's branch.
async function discard(run, branches) {
  const listed = (await git(run.top, ['worktree', 'list', '--porcelain']).catch(() => '')).split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9));
  // git lists real paths (/private/var/… on macOS), so the run folder is compared as a real path too.
  const real = p => { try { return fs.realpathSync(p); } catch { return p; } };
  const work = real(path.dirname(run.integration)) + path.sep;
  const mine = listed.filter(p => real(p).startsWith(work));
  for (const worktree of mine) await git(run.top, ['worktree', 'remove', '--force', worktree]).catch(() => {});
  await git(run.top, ['worktree', 'prune']).catch(() => {});
  for (const branch of [...branches, run.branch]) await git(run.top, ['branch', '-D', branch]).catch(() => {});
}

module.exports = { startRun, startTask, removeTask, commitTask, changedFiles, diff, merge, apply, discard };
