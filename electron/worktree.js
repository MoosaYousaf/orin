const fs = require('node:fs');
const path = require('node:path');
const { git: rawGit, root, inert, add, snapshot } = require('./git');

// Every git call here runs with the repository's filter and merge drivers turned off (git.inert).
const git = async (cwd, args, options = {}) => rawGit(cwd, args, { ...options, env: { ...await inert(cwd), ...options.env } });

// Git work for planner runs. Each run has an integration branch in its own worktree; each engineer task has its own
// branch and worktree from it. The user's checkout changes only at apply. Commits use the user's git identity, or
// "Orchestaff" when the repository has none.
const DIFF_MAX = 60000;
const named = async (top, env = {}) => {
  const name = (await git(top, ['config', 'user.name']).catch(() => '')).trim();
  const email = (await git(top, ['config', 'user.email']).catch(() => '')).trim();
  return { ...env, ...(name ? {} : { GIT_AUTHOR_NAME: 'Orchestaff', GIT_COMMITTER_NAME: 'Orchestaff' }), ...(email ? {} : { GIT_AUTHOR_EMAIL: 'orin@localhost', GIT_COMMITTER_EMAIL: 'orin@localhost' }) };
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

// from: the commit to start at. Without it the task starts from the work merged so far.
async function startTask(run, n, from) {
  // A ref cannot be both a file and a folder, so a task branch is a sibling of the run branch, not under it.
  const branch = `${run.branch}-task-${n}`;
  const worktree = path.join(path.dirname(run.integration), `task-${n}`);
  from ??= (await git(run.integration, ['rev-parse', 'HEAD'])).trim();
  await git(run.top, ['worktree', 'add', '-b', branch, worktree, from]);
  return { branch, worktree, from };
}

// The files of the user as they are now, as a commit that no branch has: base is the last commit of the user. The
// index and the files of the user do not change.
async function currentFiles(run) {
  const base = (await git(run.top, ['rev-parse', 'HEAD'])).trim();
  const { tree } = await snapshot(run.top);
  if (tree === (await git(run.top, ['rev-parse', 'HEAD^{tree}'])).trim()) return { base, commit: base };
  return { base, commit: (await git(run.top, ['commit-tree', tree, '-p', base, '-m', 'orin: files under review'], { env: await named(run.top) })).trim() };
}

// Commits whatever the engineer changed. Returns the commit, or null when nothing changed.
async function commitTask(worktree, message) {
  await add(worktree, '.', { env: await inert(worktree) });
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

// The same merge in a separate detached worktree, for a check before the run branch moves (promote). Ignored files such
// as node_modules stay there for the next check; everything else from the last check goes.
async function candidate(run, branch) {
  const dir = path.join(path.dirname(run.integration), 'candidate');
  const head = (await git(run.integration, ['rev-parse', 'HEAD'])).trim();
  if (fs.existsSync(dir)) {
    await git(dir, ['reset', '-q', '--hard', head]);
    await git(dir, ['clean', '-ffdq']);
  } else await git(run.top, ['worktree', 'add', '--detach', dir, head]);
  return { ...await merge({ integration: dir }, branch), dir };
}
// Moves the run branch to a commit that has the branch's own head as an ancestor.
const promote = (run, commit) => git(run.integration, ['merge', '-q', '--ff-only', commit]);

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

// Comparison copies. A copy works in its own detached worktree that starts from the user's current files: tracked
// changes come from `git stash create` (the user's index and files do not change), untracked files are copied in,
// and the result is committed as the copy's base. Apply moves only the copy's changes since that base.
const MAX_UNTRACKED = 2000, MAX_UNTRACKED_FILE = 20 * 1024 * 1024, MAX_UNTRACKED_TOTAL = 200 * 1024 * 1024;
async function startCompare(cwd, folder) {
  const top = await root(cwd);
  // An empty answer means no tracked changes. A failure (an unresolved merge, a file from `git add -N`, a locked index)
  // does not, so the current files come from a snapshot then. When that fails too, there is no copy.
  const stash = await git(top, ['stash', 'create']).then(out => out.trim(), async () => (await currentFiles({ top })).commit);
  const from = stash || (await git(top, ['rev-parse', 'HEAD'])).trim();
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  await git(top, ['worktree', 'add', '--detach', folder, from]);
  let total = 0, skipped = 0;
  const untracked = (await git(top, ['ls-files', '-z', '--others', '--exclude-standard'])).split('\0').filter(Boolean);
  for (const [i, rel] of untracked.entries()) {
    const source = path.join(top, rel), stat = fs.lstatSync(source, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    if (i >= MAX_UNTRACKED || stat.size > MAX_UNTRACKED_FILE || total + stat.size > MAX_UNTRACKED_TOTAL) { skipped++; continue; }
    total += stat.size;
    fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
    fs.copyFileSync(source, path.join(folder, rel));
  }
  const base = await commitTask(folder, 'orin: compare base') || (await git(folder, ['rev-parse', 'HEAD'])).trim();
  // The copy works in the same subfolder of the repository as the original conversation.
  return { top, base, worktree: folder, cwd: path.join(folder, path.relative(top, fs.realpathSync(cwd))), skipped };
}

// The copy's changes since its base: a commit of its current files, the changed paths, and a short stat.
async function compareChanges(c) {
  const head = await commitTask(c.worktree, 'orin: compare result') || (await git(c.worktree, ['rev-parse', 'HEAD'])).trim();
  if (head === c.base) return { head, files: [], stat: '' };
  const [files, stat] = await Promise.all([changedFiles(c.worktree, c.base, head), git(c.worktree, ['diff', '--no-ext-diff', '--no-textconv', '--stat', `${c.base}..${head}`])]);
  return { head, files, stat: stat.trim() };
}

// Applies the copy's changes to the user's files (not the index). It applies all or nothing: when a change does not
// fit the user's current files, nothing changes and the error names the first file.
async function applyCompare(c) {
  const { head, files } = await compareChanges(c);
  if (!files.length) return { applied: false, files, head, error: 'The copy changed no files.' };
  const patch = await git(c.worktree, ['diff', '--no-ext-diff', '--no-textconv', '--binary', '--full-index', `${c.base}..${head}`], { timeout: 30000 });
  try { await git(c.top, ['apply', '--check', '--whitespace=nowarn', '-'], { input: patch }); }
  catch (error) { return { applied: false, files, head, error: error.message.split('\n').find(l => /error:/.test(l))?.replace(/^.*?error: /, '') || error.message.split('\n')[0] }; }
  await git(c.top, ['apply', '--whitespace=nowarn', '-'], { input: patch });
  return { applied: true, files, head };
}

async function removeCompare(c) {
  await git(c.top, ['worktree', 'remove', '--force', c.worktree]).catch(() => {});
  await git(c.top, ['worktree', 'prune']).catch(() => {});
  fs.rmSync(c.worktree, { recursive: true, force: true });
}

module.exports = { startRun, startTask, currentFiles, removeTask, commitTask, changedFiles, diff, merge, candidate, promote, apply, discard, startCompare, compareChanges, applyCompare, removeCompare };
