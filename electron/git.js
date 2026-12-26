const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { constants: FS } = require('node:fs');

// core.fsmonitor in a repository's own .git/config is a command that git runs on status and add, so a folder from a zip
// could run code when the side panel opens. Orchestaff turns it off for its own calls.
function git(cwd, args, { env, input, timeout = 15000, maxBuffer = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', maxBuffer, timeout, env: env && { ...process.env, ...env } }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(new Error((stderr || stdout || error.message).trim()), { code: error.code }));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

// Programs that the repository's own config names as filter or signing commands. A folder from a zip or a colleague
// brings this config with it, so Orchestaff never starts them. Filters from the user's global config (Git LFS) stay on, and so
// do the exact commands that `git lfs install --local` writes.
const LFS = { clean: 'git-lfs clean -- %f', smudge: 'git-lfs smudge -- %f', process: 'git-lfs filter-process' };
// Exit code 1 means that no key matched. Any other failure stops the caller: an unread config is not a safe one.
const readConfig = (top, args) => git(top, ['config', ...args]).catch(error => { if (error.code === 1) return ''; throw new Error('Orchestaff could not read the Git config of this repository.'); });
async function localPrograms(top) {
  const out = await readConfig(top, ['--show-scope', '--includes', '-z', '--get-regexp', '^(filter\\..*\\.(clean|smudge|process)|gpg\\.(.*\\.)?(program|defaultkeycommand))$']);
  const tokens = out.split('\0');
  const filters = new Set(), signing = new Set();
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    if (!['local', 'worktree'].includes(tokens[i])) continue;
    const line = tokens[i + 1].indexOf('\n');
    const key = line < 0 ? tokens[i + 1] : tokens[i + 1].slice(0, line), value = line < 0 ? '' : tokens[i + 1].slice(line + 1);
    if (!key.startsWith('filter.')) signing.add(key);
    else if (!value || (key.startsWith('filter.lfs.') && value === LFS[key.slice(11)])) continue;
    else filters.add(key.slice(7, key.lastIndexOf('.')));
  }
  return { filters: [...filters], signing: [...signing] };
}

// Git config through the environment: values here win over every config file, and names may hold any character.
function configEnv(pairs) {
  const env = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], i) => { env[`GIT_CONFIG_KEY_${i}`] = key; env[`GIT_CONFIG_VALUE_${i}`] = value; });
  return env;
}
const filtersOff = names => names.flatMap(name => ['clean', 'smudge', 'process', 'required'].map(field => [`filter.${name}.${field}`, field === 'required' ? 'false' : '']));
// Environment for calls that only compare or record: the repository's own filters are off.
const quiet = async top => ({ env: configEnv(filtersOff((await localPrograms(top)).filters)) });

// `git add` always runs `git status` inside an initialized submodule, with the submodule's own config, and no setting
// stops it. So add leaves those submodules out, and their current commit is recorded directly: the same result.
async function add(top, file, options) {
  const links = [];
  for (const entry of (await git(top, ['ls-files', '-s', '-z'], { ...options, maxBuffer: 64 * 1024 * 1024 })).split('\0')) {
    if (!entry.startsWith('160000 ')) continue;
    const link = entry.slice(entry.indexOf('\t') + 1);
    if (await fs.lstat(path.join(top, link, '.git')).then(() => true, () => false)) links.push(link);
  }
  if (!links.includes(file)) await git(top, ['add', '-A', '--', file, ...links.map(link => `:(top,exclude,literal)${link}`)], options);
  for (const link of links) {
    if (file !== '.' && file !== link) continue;
    const head = (await git(path.join(top, link), ['rev-parse', '--verify', 'HEAD']).catch(() => '')).trim();
    if (head) await git(top, ['update-index', '--cacheinfo', `160000,${head},${link}`], options);
  }
}
// Commit has no option to skip submodules, and a submodule's own setting wins over the general one, so each is named.
async function submodulesOff(top) {
  const pattern = ['--name-only', '-z', '--get-regexp', '^submodule\\..*\\.'];
  const lists = await Promise.all([readConfig(top, pattern), readConfig(top, ['-f', '.gitmodules', ...pattern])]);
  const names = new Set(lists.join('\0').split('\0').filter(key => key.startsWith('submodule.')).map(key => key.slice(0, key.lastIndexOf('.'))).filter(key => key.includes('.')));
  return [['diff.ignoreSubmodules', 'dirty'], ...[...names].map(name => [`${name}.ignore`, 'dirty'])];
}
// A changed file inside a submodule would make git run in the submodule, with the submodule's own config.
// A submodule at another commit still shows as changed.
const NO_SUBMODULES = '--ignore-submodules=dirty';
const refuse = (what, name) => { throw new Error(`Orchestaff did not ${what}: this repository's own Git config starts a program (${name}). If you trust the repository, do this step in a terminal.`); };

const root = async cwd => (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();

// Porcelain v2 with -z: one call returns the branch and every entry, with unquoted root-relative paths.
function parseStatus(output) {
  const tokens = output.split('\0');
  let branch = 'detached HEAD', upstream = null, ahead = 0, behind = 0;
  const files = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith('# branch.head ')) { const name = token.slice(14); if (name !== '(detached)') branch = name; }
    else if (token.startsWith('# branch.upstream ')) upstream = token.slice(18);
    else if (token.startsWith('# branch.ab ')) [ahead, behind] = token.slice(12).split(' ').map(n => Math.abs(+n));
    else if (token.startsWith('? ')) files.push({ path: token.slice(2), staged: false, changed: true, untracked: true });
    else if (token[0] === '1' || token[0] === '2') {
      const fields = token.split(' ');
      const xy = fields[1];
      const file = fields.slice(token[0] === '1' ? 8 : 9).join(' ');
      const from = token[0] === '2' && tokens[++i]; // the next token is the original path of a rename or a copy
      files.push({ path: file, staged: xy[0] !== '.', changed: xy[1] !== '.', untracked: false, ...(from && fields[8][0] === 'R' ? { from } : {}) });
    } else if (token[0] === 'u') files.push({ path: token.split(' ').slice(10).join(' '), staged: false, changed: true, untracked: false, conflict: true });
  }
  return { branch, detached: branch === 'detached HEAD', upstream, ahead, behind, files };
}

function githubUrl(url) {
  const match = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  return match ? `https://github.com/${match[1]}/${match[2]}` : null;
}

async function status(cwd) {
  try {
    const top = await root(cwd);
    const [porcelain, remote] = await Promise.all([
      git(top, ['status', '--porcelain=v2', '--branch', '-z', '-uall', NO_SUBMODULES], await quiet(top)),
      git(top, ['remote', 'get-url', 'origin']).then(url => githubUrl(url.trim()), () => null)
    ]);
    return { root: top, remote, ...parseStatus(porcelain) };
  } catch (error) { return { error: error.message, files: [] }; }
}

async function inside(cwd, file) {
  if (typeof file !== 'string' || !file) throw new Error('File required.');
  const top = await root(cwd);
  const full = path.resolve(top, file);
  if (!full.startsWith(top + path.sep)) throw new Error('Invalid path.');
  return { top, full };
}

// Reads a regular file inside root, at most max bytes. A link that points out of root is refused, because a repository
// can hold a link to ~/.ssh or another private file. The resolved path opens with O_NOFOLLOW.
async function readContained(top, file, max) {
  const realTop = await fs.realpath(top);
  let real;
  try { real = await fs.realpath(path.resolve(realTop, String(file))); } catch { throw new Error('The file does not exist.'); }
  if (!real.startsWith(realTop + path.sep)) throw new Error('The path is outside the repository.');
  const handle = await fs.open(real, FS.O_RDONLY | FS.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('The path is not a regular file.');
    const buffer = Buffer.alloc(Math.min(max, stat.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await handle.close(); }
}

async function diff(cwd, file, { staged, untracked }) {
  const { top } = await inside(cwd, file);
  if (untracked) return '+' + (await readContained(top, file, 200000)).replace(/\n/g, '\n+');
  return (await git(top, ['diff', '--no-ext-diff', '--no-textconv', NO_SUBMODULES, ...(staged ? ['--cached'] : []), '--', file], await quiet(top))).slice(0, 200000);
}

// With its filter off, an encrypted file (git-crypt) would be staged as plain text. Refuse instead.
async function noFiltered(top, filters, files, off) {
  const used = files.length ? (await git(top, ['check-attr', '-z', '--stdin', 'filter'], { ...off, input: files.join('\0') + '\0' })).split('\0').filter((_, i) => i % 3 === 2) : [];
  const name = used.find(value => filters.includes(value));
  if (name) refuse('stage this file', `filter.${name}`);
}

async function stage(cwd, file, unstage) {
  const { top } = await inside(cwd, file);
  const { filters } = await localPrograms(top);
  const off = { env: configEnv(filtersOff(filters)) };
  if (!unstage) {
    if (filters.length) await noFiltered(top, filters, (await git(top, ['ls-files', '-z', '-c', '-o', '--exclude-standard', '--', file], off)).split('\0').filter(Boolean), off);
    return add(top, file, off);
  }
  const hasHead = await git(top, ['rev-parse', '--verify', 'HEAD']).then(() => true, () => false);
  return git(top, hasHead ? ['restore', '--staged', '--', file] : ['rm', '--cached', '--', file], off);
}

async function commit(cwd, message, { fullHash = false } = {}) {
  message = String(message || '').trim();
  if (!message) throw new Error('Enter a commit message.');
  const top = await root(cwd);
  const { filters, signing } = await localPrograms(top);
  if (signing.length) refuse('commit', signing[0]);
  const config = [...filtersOff(filters), ...await submodulesOff(top)];
  // Use the ID printed by this commit, even if a concurrent checkout moves HEAD.
  if (fullHash) config.push(['core.abbrev', 'no']);
  return (await git(top, ['commit', '-m', message], { env: configEnv(config) })).trim();
}

// Commits the current content of these files only (paths from the repository root). Files that the user staged before
// stay staged and out of the commit. Returns the full id of the commit.
async function commitFiles(cwd, files, message) {
  message = String(message || '').trim();
  if (!message) throw new Error('Enter a commit message.');
  const top = await root(cwd);
  const { filters, signing } = await localPrograms(top);
  if (signing.length) refuse('commit', signing[0]);
  const env = configEnv([...filtersOff(filters), ...await submodulesOff(top), ['core.abbrev', 'no']]);
  const status = parseStatus(await git(top, ['status', '--porcelain=v2', '-z', '-uall', NO_SUBMODULES], { env })).files;
  const picked = [...new Set(files)].map(file => status.find(f => f.path === file) || (() => { throw new Error(`${file} has no changes now. Check the files again.`); })());
  if (!picked.length) throw new Error('Choose a file to commit.');
  const odd = picked.find(f => f.conflict || f.path.endsWith('/'));
  if (odd) throw new Error(odd.conflict ? `${odd.path} has a merge conflict.` : `${odd.path} is another repository.`);
  if (filters.length) await noFiltered(top, filters, picked.map(f => f.path), { env });
  const list = items => ({ env, input: items.join('\0') + '\0' });
  // Git commits a path only when the index knows it. update-index also does not start git in a submodule, as add does.
  const fresh = picked.filter(f => f.untracked).map(f => f.path);
  if (fresh.length) await git(top, ['update-index', '--add', '-z', '--stdin'], list(fresh));
  try {
    // A staged rename also removes the old path.
    const paths = picked.flatMap(f => (f.from ? [f.path, f.from] : [f.path]));
    const out = await git(top, ['--literal-pathspecs', 'commit', '--only', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul'], { ...list(paths), timeout: 60000 });
    return /^\[[^\n]*? ([a-f0-9]{40}|[a-f0-9]{64})\]/.exec(out)?.[1] || (await git(top, ['rev-parse', 'HEAD'])).trim();
  } catch (error) {
    if (fresh.length) await git(top, ['update-index', '--force-remove', '-z', '--stdin'], list(fresh)).catch(() => {});
    throw error;
  }
}

async function branches(cwd) {
  const out = await git(await root(cwd), ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads']);
  return out.split('\n').filter(Boolean);
}

// Checkout and pull write files. With a filter off they would write wrong content, so they stop instead.
async function noFilters(top, what) {
  const { filters } = await localPrograms(top);
  if (filters.length) refuse(what, `filter.${filters[0]}`);
}

// Switching keeps uncommitted changes; Git refuses when they would be lost.
async function checkout(cwd, branch, create = false) {
  branch = String(branch || '').trim();
  const top = await root(cwd);
  await git(top, ['check-ref-format', '--branch', branch]).catch(() => { throw new Error(`"${branch}" is not a valid branch name.`); });
  await noFilters(top, 'switch branches');
  return git(top, ['switch', ...(create ? ['-c'] : []), branch]);
}

// Network commands never ask for a password in a terminal; they fail with Git's message instead.
const NETWORK = { env: { GIT_TERMINAL_PROMPT: '0' }, timeout: 120000 };

async function push(cwd) {
  const top = await root(cwd);
  const { upstream, detached } = parseStatus(await git(top, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no', NO_SUBMODULES], await quiet(top)));
  if (detached) throw new Error('Check out a branch before you push.');
  return git(top, upstream ? ['push'] : ['push', '--set-upstream', 'origin', 'HEAD'], NETWORK);
}

async function pull(cwd) {
  const top = await root(cwd);
  await noFilters(top, 'pull');
  return git(top, ['pull', '--ff-only', '--no-recurse-submodules'], NETWORK);
}

// Checkpoints use a private index file, so the user's index, branches, and stash never change.
// A checkpoint is a tree of every tracked and untracked file that .gitignore does not exclude.
// Git keeps unreferenced trees for at least two weeks (gc.pruneExpire), so older checkpoints can be gone.
// Environment that turns off programs a repository's own config can name: filter drivers (clean, smudge, process) and
// merge drivers. A cloned or unzipped repository could otherwise run code when Orchestaff stages, checks out, or merges.
// A custom merge driver becomes git's own text merge. Git LFS is a filter too, so LFS files stay pointer files here.
async function inert(top) {
  const submodules = submodulesOff(top);
  const config = await readConfig(top, ['--name-only', '--get-regexp', '^(filter\\..*\\.(clean|smudge|process|required)|merge\\..*\\.driver)$']);
  const keys = [...new Set(config.trim().split('\n').filter(Boolean))];
  const filters = [...new Set(keys.filter(k => k.startsWith('filter.')).map(k => k.slice(0, k.lastIndexOf('.'))))];
  const pairs = await submodules;
  for (const name of filters) for (const field of ['clean', 'smudge', 'process', 'required']) pairs.push([`${name}.${field}`, field === 'required' ? 'false' : '']);
  for (const key of keys.filter(k => k.startsWith('merge.'))) pairs.push([key, 'git merge-file --marker-size=%L %A %O %B']);
  return configEnv(pairs);
}

async function withIndex(top, fn) {
  const index = path.join(os.tmpdir(), `orin-index-${crypto.randomUUID()}`);
  try { return await fn({ ...await inert(top), GIT_INDEX_FILE: index }); }
  finally { await fs.rm(index, { force: true }); }
}

async function snapshot(cwd) {
  const top = await root(cwd);
  const scope = path.relative(top, await fs.realpath(cwd)) || '.';
  const candidates = (await git(top, ['ls-files', '-c', '-o', '--exclude-standard', '-z'])).split('\0').filter(Boolean);
  let total = 0;
  for (const file of new Set(candidates)) {
    const stat = await fs.lstat(path.join(top, file)).catch(() => null);
    if (stat?.isFile()) {
      total += stat.size;
      if (stat.size > 25 * 1024 * 1024 || total > 100 * 1024 * 1024) throw new Error('Workspace files are too large for an automatic checkpoint.');
    }
  }
  const tree = await withIndex(top, async env => {
    // Starting from a copy of the real index lets git reuse its file stat cache. The copy keeps the index's own
    // modification time: git rechecks files changed in the same second as the index only by comparing it to that time.
    const real = path.resolve(top, (await git(top, ['rev-parse', '--git-path', 'index'])).trim());
    await fs.copyFile(real, env.GIT_INDEX_FILE).then(async () => { const { atime, mtime } = await fs.stat(real); await fs.utimes(env.GIT_INDEX_FILE, atime, mtime); }).catch(() => {});
    await add(top, '.', { env, timeout: 120000 });
    return (await git(top, ['write-tree'], { env })).trim();
  });
  return { root: top, scope, tree };
}

// Makes the workspace folder match a checkpoint: changed files return, files created after it are deleted.
// Only the workspace folder changes, even when the repository is larger. Ignored files stay as they are.
async function restore(cwd, checkpoint) {
  const current = await snapshot(cwd);
  if (current.root !== checkpoint.root) throw new Error('This checkpoint belongs to another repository.');
  const top = current.root;
  await git(top, ['cat-file', '-e', `${checkpoint.tree}^{tree}`]).catch(() => { throw new Error('This checkpoint is no longer in the repository.'); });
  const fields = (await git(top, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', current.tree, checkpoint.tree, '--', checkpoint.scope || '.'])).split('\0').filter(Boolean);
  const removed = [], restored = [];
  for (let i = 0; i < fields.length; i += 2) (fields[i] === 'D' ? removed : restored).push(fields[i + 1]);
  for (const file of removed) await fs.rm(path.join(top, file), { force: true });
  if (restored.length) await withIndex(top, async env => {
    await git(top, ['read-tree', checkpoint.tree], { env });
    await git(top, ['checkout-index', '-f', '-z', '--stdin'], { env, input: restored.join('\0'), timeout: 120000 });
  });
  return { restored, removed };
}

module.exports = { git, inert, add, readContained, root, status, diff, stage, commit, commitFiles, branches, checkout, push, pull, snapshot, restore, parseStatus, githubUrl };
