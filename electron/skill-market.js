const fs = require('node:fs');
const path = require('node:path');
const { writeJson } = require('./atomic');
const { frontmatter } = require('./skills');

const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 15 * 60 * 1000;
const MAX_PER_REPO = 1000;
const MAX_FRONTMATTER_BYTES = 8192;
const CONCURRENCY = 6;
const REQUEST_TIMEOUT_MS = 10000;

const OFFICIAL = [
  { repo: 'anthropics/skills', publisher: 'Anthropic', family: 'claude', roots: ['skills/'] },
  { repo: 'anthropics/claude-plugins-official', publisher: 'Anthropic', family: 'claude', roots: ['plugins/', 'external_plugins/'] },
  { repo: 'openai/plugins', publisher: 'OpenAI', family: 'codex', roots: ['plugins/'] },
  { repo: 'google-gemini/gemini-skills', publisher: 'Google Gemini', family: 'gemini', roots: ['skills/'] },
  { repo: 'google/skills', publisher: 'Google', family: 'gemini', roots: ['skills/'] },
  { repo: 'github/awesome-copilot', publisher: 'GitHub', family: 'copilot', roots: ['skills/'] },
  { repo: 'microsoft/skills', publisher: 'Microsoft', family: 'copilot', roots: ['.github/plugins/'] },
  { repo: 'huggingface/skills', publisher: 'Hugging Face', family: 'other', roots: ['skills/'] },
  { repo: 'vercel-labs/agent-skills', publisher: 'Vercel', family: 'other', roots: ['skills/'] }
];

function groupOf(root, folder) {
  const prefix = root.endsWith('/') ? root : root + '/';
  if (!folder.startsWith(prefix)) return '';
  const parts = folder.slice(prefix.length).split('/');
  parts.pop(); // drop skill folder name
  if (parts.at(-1) === 'skills') parts.pop();
  return parts.join('/');
}

const text = value => (typeof value === 'string' ? value.trim() : '');
const encodePath = rel => rel.split('/').map(encodeURIComponent).join('/');
const formatTime = ms => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function readHead(response, limit) {
  if (!response.body) return '';
  const chunks = [];
  let total = 0;
  try {
    for await (const chunk of response.body) {
      const buf = Buffer.from(chunk);
      const need = limit - total;
      if (buf.length >= need) {
        chunks.push(buf.subarray(0, need));
        total = limit;
        if (typeof response.body.cancel === 'function') await response.body.cancel().catch(() => {});
        break;
      }
      chunks.push(buf);
      total += buf.length;
    }
  } catch {}
  return Buffer.concat(chunks).toString('utf8');
}

function fixtureFetch(fixturePath) {
  const map = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  return async url => {
    const entry = Object.hasOwn(map, url) ? map[url] : null;
    const status = entry ? (entry.status ?? 200) : 404;
    const body = entry ? entry.body : { message: 'Fixture missing ' + url };
    const raw = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(entry?.headers || {}),
      async json() { return JSON.parse(raw.toString('utf8')); },
      async text() { return raw.toString('utf8'); },
      body: {
        async *[Symbol.asyncIterator]() { yield raw; },
        async cancel() {}
      }
    };
  };
}

class SkillMarket {
  constructor({ file, fetch = globalThis.fetch, gh = null, now = Date.now, sources = OFFICIAL, fixture = null } = {}) {
    this.file = file;
    this.fetch = fixture ? fixtureFetch(fixture) : fetch;
    this.gh = fixture ? null : gh;
    this.now = now;
    this.sources = sources;
    this.indexing = false;
    this.errors = [];
    this.limitedUntil = null;
    this.pending = null;
    this.data = { version: 1, at: null, attempt: null, repos: {}, blobs: {}, resolved: {} };
    if (file) this.load();
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved?.version === 1 && saved.repos && typeof saved.repos === 'object') {
        this.data = {
          version: 1,
          at: typeof saved.at === 'string' ? saved.at : null,
          attempt: typeof saved.attempt === 'number' ? saved.attempt : null,
          repos: saved.repos,
          blobs: saved.blobs && typeof saved.blobs === 'object' ? saved.blobs : {},
          resolved: saved.resolved && typeof saved.resolved === 'object' ? saved.resolved : {}
        };
      }
    } catch {}
  }

  save() {
    if (!this.file) return;
    writeJson(this.file, this.data);
  }

  status() {
    return {
      at: this.data.at,
      indexing: this.indexing,
      errors: [...this.errors],
      limitedUntil: this.limitedUntil
    };
  }

  stale() {
    const lastSuccess = this.data.at ? Date.parse(this.data.at) : 0;
    const lastAttempt = this.data.attempt ?? 0;
    return (this.now() - lastSuccess > DAY_MS) && (this.now() - lastAttempt > RETRY_MS);
  }

  items() {
    const official = this.sources.flatMap(src => {
      const cached = this.data.repos[src.repo];
      return Array.isArray(cached?.listings)
        ? cached.listings.map(({ blobSha, ...rest }) => rest)
        : [];
    });
    const community = Object.values(this.data.resolved).map(({ blobSha, ...rest }) => rest);
    return [...official, ...community];
  }

  async apiJson(endpoint, { jq } = {}) {
    if (this.gh) {
      try {
        const args = ['api', '--hostname', 'github.com', endpoint, ...(jq ? ['--jq', jq] : [])];
        const out = String(await this.gh(args)).trim();
        if (jq === '.sha') return out;
        return JSON.parse(out);
      } catch {}
    }
    const response = await this.fetch('https://api.github.com/' + endpoint, {
      headers: { 'user-agent': 'Orin', accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (response.status === 403 || response.status === 429) {
      const reset = Number(response.headers?.get?.('x-ratelimit-reset'));
      const until = Number.isFinite(reset) && reset > 0 ? reset * 1000 : this.now() + 60 * 60 * 1000;
      this.limitedUntil = until;
      throw new Error(`GitHub limit reached. Try again after ${formatTime(until)}.`);
    }
    if (!response.ok) throw new Error(`GitHub returned ${response.status}.`);
    const body = await response.json();
    return jq === '.sha' ? body?.sha : body;
  }

  async readFrontmatter(repo, sha, filePath) {
    try {
      const url = `https://raw.githubusercontent.com/${repo}/${sha}/${encodePath(filePath)}`;
      const response = await this.fetch(url, {
        headers: { range: `bytes=0-${MAX_FRONTMATTER_BYTES - 1}`, 'user-agent': 'Orin' },
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (response.status !== 200 && response.status !== 206) {
        if (typeof response.body?.cancel === 'function') await response.body.cancel().catch(() => {});
        return null;
      }
      const raw = await readHead(response, MAX_FRONTMATTER_BYTES);
      const { fields } = frontmatter(raw);
      return {
        name: text(fields.name),
        description: text(fields.description),
        license: text(fields.license),
        compatibility: text(fields.compatibility)
      };
    } catch {
      return null;
    }
  }

  async refreshRepo(src, nextBlobs) {
    const sha = await this.apiJson(`repos/${src.repo}/commits/HEAD`, { jq: '.sha' });
    if (!/^[a-f0-9]{40}$/.test(String(sha || ''))) throw new Error('GitHub did not return a commit ID.');
    const cached = this.data.repos[src.repo];
    if (cached?.sha === sha && Array.isArray(cached.listings)) {
      return { updated: false, entry: cached };
    }
    const treeData = await this.apiJson(`repos/${src.repo}/git/trees/${sha}?recursive=1`);
    const entries = Array.isArray(treeData?.tree) ? treeData.tree : [];
    const treeShas = new Map();
    for (const e of entries) {
      if (e?.type === 'tree' && typeof e.path === 'string') treeShas.set(e.path, e.sha);
    }
    const candidates = entries
      .filter(e => e?.type === 'blob' && typeof e.path === 'string' && e.path.endsWith('/SKILL.md'))
      .map(e => ({ entry: e, root: src.roots.find(r => e.path.startsWith(r)) }))
      .filter(item => !!item.root)
      .sort((a, b) => a.entry.path.localeCompare(b.entry.path))
      .slice(0, MAX_PER_REPO);

    const listings = (await mapLimit(candidates, CONCURRENCY, async ({ entry, root }) => {
      const subdir = path.posix.dirname(entry.path);
      let meta = this.data.blobs[entry.sha] || nextBlobs[entry.sha];
      if (!meta) {
        meta = await this.readFrontmatter(src.repo, sha, entry.path);
        if (!meta) return null;
      }
      nextBlobs[entry.sha] = meta;
      const folderName = path.posix.basename(subdir);
      const group = groupOf(root, subdir);
      const name = meta.name || folderName;
      return {
        id: `gh:${src.repo}/${subdir}`,
        name,
        title: name,
        description: meta.description,
        category: group || src.publisher,
        publisher: src.publisher,
        keywords: '',
        requirements: meta.compatibility,
        license: meta.license,
        compatibility: 'unknown',
        source: { kind: 'github', repo: src.repo, ref: sha, subdir },
        version: sha,
        revision: treeShas.get(subdir) || sha,
        feed: 'Official',
        url: `https://github.com/${src.repo}/tree/${sha}/${encodePath(subdir)}`,
        family: src.family,
        official: true,
        group,
        installs: null,
        market: true,
        blobSha: entry.sha
      };
    })).filter(Boolean);

    return {
      updated: true,
      entry: { sha, at: new Date(this.now()).toISOString(), listings }
    };
  }

  refresh({ force = false } = {}) {
    if (this.pending) return this.pending;
    if (!force && !this.stale()) return Promise.resolve({ updated: 0, errors: [...this.errors] });
    this.indexing = true;
    this.data.attempt = this.now();
    this.errors = [];
    this.limitedUntil = null;
    const job = (async () => {
      let updated = 0;
      const nextRepos = { ...this.data.repos };
      const nextBlobs = {};
      const errors = [];
      for (const src of this.sources) {
        try {
          const result = await this.refreshRepo(src, nextBlobs);
          nextRepos[src.repo] = result.entry;
          if (result.updated) updated++;
        } catch (error) {
          errors.push(`${src.repo}: ${error.message}`);
        }
      }
      const usedBlobs = new Set();
      for (const repoEntry of Object.values(nextRepos)) {
        for (const item of repoEntry?.listings || []) {
          if (item.blobSha) usedBlobs.add(item.blobSha);
        }
      }
      const prunedBlobs = {};
      for (const sha of usedBlobs) {
        const meta = nextBlobs[sha] || this.data.blobs[sha];
        if (meta) prunedBlobs[sha] = meta;
      }
      this.data.repos = nextRepos;
      this.data.blobs = prunedBlobs;
      if (!errors.length) this.data.at = new Date(this.now()).toISOString();
      this.errors = errors;
      this.indexing = false;
      this.save();
      return { updated, errors: [...errors] };
    })();
    this.pending = job.finally(() => { this.pending = null; });
    return this.pending;
  }
}

module.exports = { OFFICIAL, groupOf, SkillMarket };
