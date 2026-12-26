const fs = require('node:fs');
const path = require('node:path');
const git = require('./git');
const { changedPaths } = require('./ship.mjs');

// The Git side of Ship (ship.mjs has the texts and the checks).

// A path of a tool call, relative to the repository, or null when it is outside.
function relative(top, cwd, file) {
  let full = path.resolve(cwd, file);
  try { full = path.join(fs.realpathSync(path.dirname(full)), path.basename(full)); } catch {}
  const rel = path.relative(top, full);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null;
}

// Files that already differed from the last commit when the conversation started, from its first checkpoint.
async function dirtyBefore(top, thread) {
  const first = thread.messages.find(m => m.checkpoint);
  if (!first || first.checkpoint.root !== top) return new Set();
  try {
    const base = (await git.git(top, ['rev-list', '-1', `--before=${new Date(first.at).toISOString()}`, 'HEAD'])).trim();
    if (!base) return new Set();
    return new Set((await git.git(top, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', base, first.checkpoint.tree])).split('\0').filter(Boolean));
  } catch { return new Set(); }
}

// The changed files of the repository. own: a tool call of this conversation changed the file. mixed: the file can
// also hold other work ('before' it started, or by 'another' conversation). null outside Git.
async function inspect(cwd, thread, others = []) {
  const status = await git.status(cwd);
  if (status.error) return null;
  const paths = messages => new Set(changedPaths(messages).map(p => relative(status.root, cwd, p)).filter(Boolean));
  const own = paths(thread.messages), before = await dirtyBefore(status.root, thread);
  const shared = paths(others.filter(t => t.updatedAt >= thread.createdAt).flatMap(t => t.messages));
  const { branch, detached, upstream, ahead, remote } = status;
  // status.remote is only a GitHub page. Any remote counts for a push.
  const hasRemote = !!remote || !!(await git.git(status.root, ['remote']).catch(() => '')).trim();
  return { branch, detached, upstream, ahead, remote: hasRemote,
    files: status.files.map(f => ({ path: f.path, untracked: f.untracked, conflict: !!f.conflict, own: own.has(f.path),
      mixed: !own.has(f.path) ? null : before.has(f.path) ? 'before' : shared.has(f.path) ? 'another' : null })) };
}

const checkFacts = work => work && { uncommitted: work.files.filter(f => f.own).length, remote: work.remote, detached: work.detached, upstream: work.upstream, ahead: work.ahead };

// The last section of the handoff: the state of the repository after the commit and the push.
async function repository(cwd) {
  const status = await git.status(cwd);
  if (status.error) return '';
  const last = (await git.git(status.root, ['log', '-1', '--format=%h %s']).catch(() => '')).trim();
  return ['## Repository', `Branch: ${status.branch}${last ? `. Last commit: ${last}` : ''}`,
    status.upstream && !status.ahead ? 'All commits are pushed.' : 'Some commits are not pushed.',
    ...(status.files.length ? [`Not committed: ${status.files.slice(0, 30).map(f => f.path).join(', ')}${status.files.length > 30 ? `, and ${status.files.length - 30} more` : ''}`] : [])].join('\n');
}

// Commit, then push. A failure stops the rest, and a commit that worked stays.
async function publish(cwd, { paths = [], message = '', push = false }) {
  let commit = null;
  try {
    if (paths.length) commit = await git.commitFiles(cwd, paths, message);
    if (push) await git.push(cwd);
    return { commit, pushed: !!push };
  } catch (error) { return { commit, pushed: false, error: `${paths.length && !commit ? 'The commit' : 'The push'} failed: ${error.message}` }; }
}

// "Fix the parser" → "Fix the parser · 2" → "Fix the parser · 3".
const nextTitle = title => { const [, base, n] = title.match(/^(.*?)(?: · (\d+))?$/s); return `${base.slice(0, 90)} · ${n ? +n + 1 : 2}`; };

// True when the workspace has its own /ship: a rule in its AGENTS.md or CLAUDE.md. Then the typed command is for the model.
async function ownRule(cwd) {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const text = await git.readContained(cwd, name, 200000).catch(() => '');
    if (/(^|[\s`'"(*])\/ship(?![\w/.-])/m.test(text)) return true;
  }
  return false;
}

module.exports = { inspect, checkFacts, repository, publish, nextTitle, ownRule };
