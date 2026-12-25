const fs = require('node:fs');
const path = require('node:path');
const { createGunzip, crc32 } = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const yauzl = require('yauzl');
const tar = require('tar-stream');
const { LIMITS, walk } = require('./skill-library');

function relative(name) {
  if (typeof name !== 'string' || !name || name.length > 1024 || /[\\:\x00-\x1f]/.test(name)
    || name.split('/').some(part => !part || part === '.' || part === '..' || /^\.git$/i.test(part))) {
    throw new Error('Unsafe skill path. Choose a folder without absolute paths or traversal.');
  }
  return name;
}

function localFile(file, limit) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Choose a regular file within the size limit.');
  return fs.readFileSync(file);
}

async function bounded(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error('Skill download or file exceeds the size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function download(url, limit) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(45000), headers: { 'User-Agent': 'Orchestaff-skills' } });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}. Check the public repository, ref and path.`);
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    throw new Error('The download exceeds the size limit.');
  }
  return bounded(response.body, limit);
}

// Keep the destination private until all selected entries pass the limits. Never extract archive metadata or links.
function writer(root) {
  let bytes = 0, count = 0;
  const seen = new Set();
  return async (name, size, mode, open, crc) => {
    const key = relative(name).normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate file: ${name}`);
    seen.add(key);
    if (++count > LIMITS.files || size > LIMITS.file || (bytes += size) > LIMITS.bytes) {
      throw new Error('Skill exceeds 1,000 files, 5 MB per file or 20 MB total.');
    }
    const data = await bounded(await open(), size);
    if (data.length !== size || (crc !== undefined && crc32(data) !== crc)) throw new Error(`Damaged file: ${name}`);
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data, { flag: 'wx', mode: mode & 0o111 ? 0o700 : 0o600 });
  };
}

async function unzip(buffer, root) {
  const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, strictFileNames: true });
  const put = writer(root);
  try {
    if (zip.entryCount > 3000) throw new Error('Too many archive entries.');
    for await (const entry of zip.eachEntry()) {
      const mode = entry.externalFileAttributes >>> 16, type = mode & 0o170000;
      const folder = entry.fileName.endsWith('/');
      const name = relative(entry.fileName.replace(/\/$/, ''));
      if (type && type !== (folder ? 0o040000 : 0o100000)) throw new Error('Links and special files are not allowed.');
      if (folder || name.startsWith('__MACOSX/') || path.basename(name) === '.DS_Store') continue;
      await put(name, entry.uncompressedSize, mode, () => zip.openReadStreamPromise(entry), entry.crc32);
    }
  } finally { zip.close(); }
}

// GitHub wraps every tree in one repository-commit directory. Only materialize the requested subtree.
async function untar(buffer, root, subdir) {
  const extract = tar.extract(), put = writer(root);
  let count = 0;
  extract.on('entry', (header, stream, next) => {
    (async () => {
      if (++count > 30000) throw new Error('Too many repository entries.');
      const parts = relative(header.name.replace(/\/$/, '')).split('/');
      parts.shift();
      const name = parts.join('/');
      if (header.type === 'directory' || (subdir && !name.startsWith(subdir + '/'))) {
        stream.on('end', next);
        stream.resume();
        return;
      }
      if (header.type !== 'file') throw new Error('Links and special files are not allowed.');
      await put(subdir ? name.slice(subdir.length + 1) : name, header.size, header.mode, () => stream);
      next();
    })().catch(error => extract.destroy(error));
  });
  await pipeline([buffer], createGunzip(), async function* (chunks) {
    let total = 0;
    for await (const chunk of chunks) {
      if ((total += chunk.length) > 64 * 1024 * 1024) throw new Error('Repository archive expands beyond 64 MB.');
      yield chunk;
    }
  }, extract);
}

function githubSource(url) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/tree\/([^/?#]+)(?:\/([^?#]*))?)?\/?$/.exec(String(url).trim());
  if (!match) throw new Error('Use https://github.com/owner/repo or a GitHub tree URL pointing to a skill folder.');
  const [, owner, repo, ref = 'HEAD', folder = ''] = match;
  const subdir = decodeURIComponent(folder.replace(/\/$/, ''));
  return { kind: 'github', repo: relative(owner + '/' + repo.replace(/\.git$/, '')), ref: relative(decodeURIComponent(ref)), subdir: subdir && relative(subdir) };
}

async function resolveCommit(source, { gh, get = download } = {}) {
  const endpoint = `repos/${source.repo}/commits/${encodeURIComponent(source.ref)}`;
  let result;
  if (gh) try { result = await gh(['api', '--hostname', 'github.com', endpoint, '--jq', '.sha']); } catch {}
  const sha = result?.trim() || JSON.parse(await get('https://api.github.com/' + endpoint, LIMITS.file)).sha;
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub did not return a commit ID.');
  return sha;
}

function copyFolder(folder, root) {
  const files = walk(folder);
  for (const file of files) {
    const destination = path.join(root, relative(file.rel));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(file.full, destination, fs.constants.COPYFILE_EXCL);
  }
  walk(root);
}

// A marketplace is a list of sources. Resolve local plugin paths only below the marketplace root.
function marketplace(file) {
  const data = JSON.parse(localFile(file, LIMITS.file));
  const dir = path.dirname(file);
  const catalog = path.basename(dir) === 'plugins' && path.basename(path.dirname(dir)) === '.agents' ? path.dirname(dir) : dir;
  const base = fs.realpathSync(['.claude-plugin', '.agents', '.codex-plugin', '.gemini'].includes(path.basename(catalog)) ? path.dirname(catalog) : catalog);
  const plugins = Array.isArray(data) ? data : data.plugins || data.skills || data.extensions;
  if (!Array.isArray(plugins) || plugins.length > 1000) throw new Error('Choose a marketplace JSON file listing up to 1,000 plugins.');
  const entries = [];
  for (const plugin of plugins) {
    const source = typeof plugin === 'string' ? plugin : plugin?.source || plugin?.path || plugin?.url;
    const label = String(plugin?.name || 'Plugin');
    const repo = source?.repo || (typeof source === 'string' && /^[\w-]+\/[\w.-]+$/.test(source) && !fs.existsSync(path.join(base, source)) ? source : null);
    const url = repo ? 'https://github.com/' + repo : source?.url || source;
    if (typeof url === 'string' && url.startsWith('https://github.com/')) {
      const item = githubSource(url);
      if (source.ref || source.sha) item.ref = relative(source.sha || source.ref);
      if (source.path) item.subdir = relative(source.path.replace(/^\.\//, ''));
      entries.push({ label: label + ' · ' + item.repo, source: item });
      continue;
    }
    const local = typeof source === 'string' ? source : source?.path;
    if (!local) continue;
    const folder = local === '.' || local === './' ? base : path.join(base, relative(local.replace(/^\.\//, '')));
    if (!fs.existsSync(folder) || fs.realpathSync(folder) !== folder) continue;
    const skills = path.join(folder, 'skills');
    if (fs.existsSync(path.join(folder, 'SKILL.md'))) entries.push({ label, source: { kind: 'folder', path: folder } });
    else if (fs.existsSync(skills) && fs.lstatSync(skills).isDirectory()) {
      for (const entry of fs.readdirSync(skills, { withFileTypes: true })) {
        const target = path.join(skills, entry.name);
        if (entry.isDirectory() && fs.existsSync(path.join(target, 'SKILL.md'))) entries.push({ label: label + ' / ' + entry.name, source: { kind: 'folder', path: target } });
      }
    }
  }
  if (!entries.length) throw new Error('No supported skills found in this marketplace.');
  return entries;
}

async function downloadFolder(source, root, options = {}) {
  const files = source.files;
  if (files.length > LIMITS.files) throw new Error('Skill exceeds 1,000 files, 5 MB per file or 20 MB total.');
  const seen = new Set();
  let plannedBytes = 0;
  for (const entry of files) {
    const name = relative(entry?.path);
    const key = name.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate file: ${name}`);
    seen.add(key);
    const size = Number(entry?.size) || 0;
    if (size < 0 || size > LIMITS.file || (plannedBytes += size) > LIMITS.bytes) {
      throw new Error('Skill exceeds 1,000 files, 5 MB per file or 20 MB total.');
    }
  }
  const get = options.get || download;
  const encode = rel => rel.split('/').map(encodeURIComponent).join('/');
  const prefix = source.subdir ? encode(source.subdir) + '/' : '';
  let downloadedBytes = 0;
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const entry = files[next++];
      const name = entry.path;
      const url = `https://raw.githubusercontent.com/${source.repo}/${source.commit}/${prefix}${encode(name)}`;
      const data = Buffer.from(await get(url, LIMITS.file));
      if (data.length > LIMITS.file || (downloadedBytes += data.length) > LIMITS.bytes) {
        throw new Error('Skill exceeds 1,000 files, 5 MB per file or 20 MB total.');
      }
      const target = path.join(root, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data, { flag: 'wx', mode: 0o600 });
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, files.length) }, worker));
}

async function materialize(source, root, options = {}) {
  if (source.kind === 'folder') copyFolder(source.path, root);
  else if (source.kind === 'zip') await unzip(localFile(source.path, LIMITS.bytes), root);
  else if (source.kind === 'github') {
    const hasFiles = Array.isArray(source.files);
    try {
      source.commit = source.catalogVersion === source.ref && /^[a-f0-9]{40}$/.test(source.ref)
        ? source.ref : await resolveCommit(source, options);
      if (hasFiles) {
        await downloadFolder(source, root, options);
      } else {
        const data = await (options.get || download)(`https://codeload.github.com/${source.repo}/tar.gz/${source.commit}`, LIMITS.bytes);
        await untar(data, root, source.subdir);
      }
    } finally {
      if (hasFiles) delete source.files;
    }
  } else throw new Error('Unknown skill source.');
  return walk(root).filter(f => path.basename(f.rel) === 'SKILL.md').map(f => path.dirname(f.rel));
}
module.exports = { githubSource, resolveCommit, marketplace, materialize };
