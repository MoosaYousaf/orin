const fs = require('node:fs');
const path = require('node:path');
const { writeJson } = require('./atomic');
const { frontmatter } = require('./skills');

const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 15 * 60 * 1000;
// The official listings are checked every hour: one GitHub request per repository when nothing changed (about 40).
const FRESH_MS = 60 * 60 * 1000;
const SEARCH_CACHE_MS = 10 * 60 * 1000;
const MAX_SEARCH_CACHE = 50;
const MAX_RESOLVED = 200;
const MAX_PER_REPO = 1000;
const MAX_FRONTMATTER_BYTES = 8192;
const CONCURRENCY = 6;
const REQUEST_TIMEOUT_MS = 10000;
const GITHUB_REPO = /^[\w.-]+\/[\w.-]+$/;
const PLUGIN_REPOS = new Set(['anthropics/claude-plugins-official', 'openai/plugins', 'microsoft/skills']);

const OFFICIAL = [
  { repo: 'anthropics/skills', publisher: 'Anthropic', family: 'claude', roots: ['skills/'] },
  { repo: 'anthropics/claude-plugins-official', publisher: 'Anthropic', family: 'claude', roots: ['plugins/', 'external_plugins/'] },
  { repo: 'openai/plugins', publisher: 'OpenAI', family: 'codex', roots: ['plugins/'] },
  { repo: 'google-gemini/gemini-skills', publisher: 'Google Gemini', family: 'gemini', roots: ['skills/'] },
  { repo: 'google/skills', publisher: 'Google', family: 'gemini', roots: ['skills/'] },
  { repo: 'github/awesome-copilot', publisher: 'GitHub', family: 'copilot', roots: ['skills/'] },
  { repo: 'microsoft/skills', publisher: 'Microsoft', family: 'copilot', roots: ['.github/plugins/'] },
  { repo: 'huggingface/skills', publisher: 'Hugging Face', family: 'other', roots: ['skills/'] },
  { repo: 'vercel-labs/agent-skills', publisher: 'Vercel', family: 'other', roots: ['skills/'] },
  { repo: 'anthropics/knowledge-work-plugins', publisher: 'Anthropic', family: 'claude', roots: [''] },
  { repo: 'anthropics/claude-for-legal', publisher: 'Anthropic', family: 'claude', roots: [''] },
  { repo: 'anthropics/financial-services', publisher: 'Anthropic', family: 'claude', roots: ['plugins/'] },
  { repo: 'anthropics/claude-tag-plugins', publisher: 'Anthropic', family: 'claude', roots: [''] },
  { repo: 'anthropics/commerce-agents', publisher: 'Anthropic', family: 'claude', roots: [''] },
  { repo: 'anthropics/healthcare', publisher: 'Anthropic', family: 'claude', roots: ['plugins/'] },
  { repo: 'anthropics/claude-for-financial-advisors', publisher: 'Anthropic', family: 'claude', roots: ['skills/'] },
  { repo: 'anthropics/life-sciences', publisher: 'Anthropic', family: 'claude', roots: [''] },
  { repo: 'anthropics/k12-teacher-skills', publisher: 'Anthropic', family: 'claude', roots: ['plugin/skills/'] },
  { repo: 'anthropics/oncall-kit', publisher: 'Anthropic', family: 'claude', roots: ['skills/'] },
  { repo: 'datadog-labs/agent-skills', publisher: 'Datadog', family: 'other', roots: [''] },
  { repo: 'trailofbits/skills', publisher: 'Trail of Bits', family: 'other', roots: ['plugins/'] },
  { repo: 'stripe/ai', publisher: 'Stripe', family: 'other', roots: ['skills/'] },
  { repo: 'microsoft/GitHub-Copilot-for-Azure', publisher: 'Microsoft Azure', family: 'copilot', roots: ['plugins/'] },
  { repo: 'elastic/agent-skills', publisher: 'Elastic', family: 'other', roots: ['skills/'] },
  { repo: 'twilio/ai', publisher: 'Twilio', family: 'other', roots: ['skills/'] },
  { repo: 'getsentry/skills', publisher: 'Sentry', family: 'other', roots: ['skills/'] },
  { repo: 'neondatabase/agent-skills', publisher: 'Neon', family: 'other', roots: ['skills/'] },
  { repo: 'Shopify/agent-skills', publisher: 'Shopify', family: 'other', roots: [''] },
  { repo: 'mongodb/agent-skills', publisher: 'MongoDB', family: 'other', roots: ['skills/'] },
  { repo: 'cloudflare/skills', publisher: 'Cloudflare', family: 'other', roots: ['skills/'] },
  { repo: 'expo/skills', publisher: 'Expo', family: 'other', roots: ['plugins/'] },
  { repo: 'figma/mcp-server-guide', publisher: 'Figma', family: 'other', roots: ['skills/'] },
  { repo: 'hashicorp/agent-skills', publisher: 'HashiCorp', family: 'other', roots: ['plugins/'] },
  { repo: 'firebase/agent-skills', publisher: 'Firebase', family: 'other', roots: ['skills/'] },
  { repo: 'remotion-dev/skills', publisher: 'Remotion', family: 'other', roots: ['skills/'] },
  { repo: 'callstackincubator/agent-skills', publisher: 'Callstack', family: 'other', roots: ['skills/'] },
  { repo: 'PostHog/skills', publisher: 'PostHog', family: 'other', roots: ['skills/'] },
  { repo: 'sanity-io/agent-toolkit', publisher: 'Sanity', family: 'other', roots: ['skills/'] },
  { repo: 'prisma/skills', publisher: 'Prisma', family: 'other', roots: [''] }
];

function groupOf(root, folder) {
  const prefix = !root || root.endsWith('/') ? root : root + '/';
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
    this.configuration = JSON.stringify(sources);
    this.completed = 0;
    this.indexing = false;
    this.errors = [];
    this.limitedUntil = null;
    this.pending = null;
    this.searchCache = new Map();
    this.installCounts = new Map();
    this.data = { version: 1, at: null, attempt: null, repos: {}, blobs: {}, resolved: {} };
    if (file) this.load();
    this.limitedUntil = this.data.limitedUntil || null;
    if (this.data.configuration !== this.configuration) {
      this.data.at = null;
      this.data.attempt = null;
    }
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved?.version === 1 && saved.repos && typeof saved.repos === 'object') {
        this.data = {
          version: 1,
          at: typeof saved.at === 'string' ? saved.at : null,
          attempt: typeof saved.attempt === 'number' ? saved.attempt : null,
          configuration: saved.configuration,
          remaining: Array.isArray(saved.remaining) ? saved.remaining : [],
          limitedUntil: saved.limitedUntil,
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
      completed: this.completed,
      total: this.sources.length,
      errors: [...this.errors],
      limitedUntil: this.limitedUntil
    };
  }

  stale() {
    if (this.limitedUntil > this.now()) return false;
    const lastSuccess = this.data.at ? Date.parse(this.data.at) : 0;
    const lastAttempt = this.data.attempt ?? 0;
    return (this.data.remaining?.length > 0 || this.now() - lastSuccess > FRESH_MS) && (this.now() - lastAttempt > RETRY_MS);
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
      headers: { 'user-agent': 'Orchestaff', accept: 'application/vnd.github+json' },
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
        headers: { range: `bytes=0-${MAX_FRONTMATTER_BYTES - 1}`, 'user-agent': 'Orchestaff' },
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
    if (cached?.configuration === JSON.stringify(src) && cached.sha === sha && Array.isArray(cached.listings)) {
      return { updated: false, entry: cached };
    }
    const treeData = await this.apiJson(`repos/${src.repo}/git/trees/${sha}?recursive=1`);
    if (treeData?.truncated || !Array.isArray(treeData?.tree)) throw new Error('Incomplete repository tree. Keeping previous listings.');
    const entries = treeData.tree;
    const treeShas = new Map();
    for (const e of entries) {
      if (e?.type === 'tree' && typeof e.path === 'string') treeShas.set(e.path, e.sha);
    }
    const candidates = entries
      .filter(e => e?.type === 'blob' && typeof e.path === 'string' && e.path.endsWith('/SKILL.md'))
      .map(e => ({ entry: e, root: src.roots.find(r => e.path.startsWith(r)) }))
      .filter(({ entry, root }) => root !== undefined && entry.mode !== '120000' &&
        !/(^|\/)(?:\.[^/]+|tests?|__tests__|fixtures|evals|examples|vendor|node_modules)\//i.test(entry.path.slice(root.length)))
      .sort((a, b) => a.entry.path.localeCompare(b.entry.path))
      .slice(0, MAX_PER_REPO);

    let missing = 0;
    const listings = (await mapLimit(candidates, CONCURRENCY, async ({ entry, root }) => {
      const subdir = path.posix.dirname(entry.path);
      let meta = this.data.blobs[entry.sha] || nextBlobs[entry.sha];
      if (!meta) {
        meta = await this.readFrontmatter(src.repo, sha, entry.path);
        if (!meta) { missing++; return null; }
      }
      nextBlobs[entry.sha] = meta;
      const folderName = path.posix.basename(subdir);
      const group = groupOf(root, subdir);
      const name = meta.name || folderName;
      const partner = subdir.match(/(?:^|\/)(?:partner-built|external_plugins)\/([^/]+)/)?.[1];
      return {
        id: `gh:${src.repo}/${subdir}`,
        name,
        title: name,
        description: meta.description,
        category: group || src.publisher,
        publisher: partner ? `${partner} (via ${src.publisher})` : src.publisher,
        partner: !!partner,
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
        official: !partner,
        group,
        installs: null,
        market: true,
        blobSha: entry.sha
      };
    })).filter(Boolean);

    if (missing && cached?.listings?.length) {
      throw new Error(`Could not read ${missing} skill descriptions. Keeping previous listings.`);
    }
    return {
      updated: true,
      entry: { sha, configuration: missing ? null : JSON.stringify(src), at: new Date(this.now()).toISOString(), listings }
    };
  }

  refresh({ force = false } = {}) {
    if (this.pending) return this.pending;
    if (this.limitedUntil > this.now() || (!force && !this.stale())) return Promise.resolve({ updated: 0, errors: [...this.errors] });
    this.indexing = true;
    this.data.attempt = this.now();
    this.errors = [];
    this.limitedUntil = null;
    const job = (async () => {
      let updated = 0;
      this.completed = 0;
      this.data.configuration = this.configuration;
      const unfinished = new Set(this.data.remaining);
      const queue = [...this.sources].sort((a,b) => Number(unfinished.has(b.repo)) - Number(unfinished.has(a.repo)));
      const remaining = new Set(queue.map(src => src.repo));
      const nextRepos = this.data.repos;
      const nextBlobs = {};
      const errors = [];
      for (const src of queue) {
        try {
          const result = await this.refreshRepo(src, nextBlobs);
          nextRepos[src.repo] = result.entry;
          if (result.entry.configuration === null) {
            errors.push(`${src.repo}: Some skill descriptions could not be loaded.`);
          } else remaining.delete(src.repo);
          this.completed++;
          if (result.updated) {
            updated++;
            Object.assign(this.data.blobs, nextBlobs);
            this.data.remaining = [...remaining];
            if (updated % 5 === 0) this.save();
          }
        } catch (error) {
          errors.push(`${src.repo}: ${error.message}`);
          if (this.limitedUntil > this.now()) break;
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
      this.data.remaining = [...remaining];
      this.data.limitedUntil = this.limitedUntil;
      this.data.blobs = prunedBlobs;
      if (!errors.length) this.data.at = new Date(this.now()).toISOString();
      this.errors = errors;
      this.indexing = false;
      this.save();
      return { updated, errors: [...errors] };
    })();
    this.pending = job.finally(() => { this.indexing = false; this.pending = null; });
    return this.pending;
  }

  warningsFor(listing, repoInfo) {
    const warnings = [];
    if (listing.group && (PLUGIN_REPOS.has(listing.source?.repo) || /(^|\/)plugins\/|\/skills\//.test(listing.source?.subdir || ''))) {
      warnings.push(`Part of the ${listing.group} plugin. It can need the plugin's tools.`);
    }
    const isNew = repoInfo.createdAt && (this.now() - Date.parse(repoInfo.createdAt) < 30 * DAY_MS);
    if (!listing.official && (listing.installs ?? 0) >= 10000 && (isNew || repoInfo.stars < 5)) {
      warnings.push('New or little-known repository with many installs. Check the publisher before you install.');
    }
    if (repoInfo.archived) {
      warnings.push('The repository is archived. It gets no updates.');
    }
    if (!listing.license) {
      warnings.push('No license is stated.');
    }
    return warnings;
  }

  async search(query) {
    const trimmed = String(query || '').trim();
    if (trimmed.length < 2) return [];
    const key = trimmed.toLowerCase();
    const cached = this.searchCache.get(key);
    if (cached && this.now() - cached.at < SEARCH_CACHE_MS) {
      return cached.results;
    }
    let payload;
    try {
      const response = await this.fetch(`https://skills.sh/api/search?q=${encodeURIComponent(trimmed)}`, {
        headers: { 'user-agent': 'Orchestaff' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (!response.ok) throw new Error('bad status');
      payload = await response.json();
    } catch {
      throw new Error('Community search is unavailable.');
    }
    if (!Array.isArray(payload?.skills)) throw new Error('Community search is unavailable.');

    const officialByRepo = new Map();
    for (const item of this.items()) {
      if (!item.official || !item.source?.repo) continue;
      const repoKey = item.source.repo.toLowerCase();
      if (!officialByRepo.has(repoKey)) officialByRepo.set(repoKey, []);
      officialByRepo.get(repoKey).push(item);
    }

    const seen = new Set();
    const results = [];
    for (const row of payload.skills) {
      const repo = text(row?.source);
      const skillId = text(row?.skillId);
      if (!repo || !skillId || !GITHUB_REPO.test(repo)) continue;
      const installs = Number.isFinite(Number(row.installs)) ? Number(row.installs) : 0;
      const repoKey = repo.toLowerCase();
      const officialMatches = officialByRepo.get(repoKey);
      const official = officialMatches?.find(item => path.posix.basename(item.source.subdir) === skillId);
      if (official) {
        if (seen.has(official.id)) continue;
        seen.add(official.id);
        this.installCounts.set(official.id, installs);
        results.push({ ...official, installs });
        continue;
      }
      const id = `sh:${repo}/${skillId}`;
      if (seen.has(id)) continue;
      seen.add(id);
      this.installCounts.set(id, installs);
      const owner = repo.split('/')[0];
      results.push({
        id,
        name: skillId,
        title: text(row?.name) || skillId,
        description: '',
        category: '',
        publisher: owner,
        keywords: '',
        requirements: '',
        license: '',
        compatibility: 'unknown',
        source: null,
        version: null,
        revision: null,
        feed: 'skills.sh',
        url: `https://github.com/${repo}`,
        family: 'community',
        official: false,
        group: '',
        installs,
        market: true
      });
    }

    this.searchCache.delete(key);
    this.searchCache.set(key, { at: this.now(), results });
    while (this.searchCache.size > MAX_SEARCH_CACHE) {
      this.searchCache.delete(this.searchCache.keys().next().value);
    }
    return results;
  }

  async repoInfo(repo) {
    const info = await this.apiJson(`repos/${repo}`);
    return {
      stars: Number(info?.stargazers_count) || 0,
      createdAt: text(info?.created_at),
      archived: !!info?.archived
    };
  }

  async detail(id) {
    const key = String(id || '');
    if (key.startsWith('gh:')) {
      const existing = this.items().find(item => item.id === key);
      if (!existing || !existing.source?.repo) throw new Error('This skill listing is no longer available.');
      const repo = await this.repoInfo(existing.source.repo);
      const installs = this.installCounts.has(key) ? this.installCounts.get(key) : existing.installs;
      const listing = { ...existing, installs };
      return { listing, repo, warnings: this.warningsFor(listing, repo) };
    }
    if (!key.startsWith('sh:')) throw new Error('This skill listing is no longer available.');
    const parts = key.slice(3).split('/');
    if (parts.length < 3) throw new Error('Invalid community skill ID.');
    const repo = `${parts[0]}/${parts[1]}`;
    const skillId = parts.slice(2).join('/');
    if (!GITHUB_REPO.test(repo) || !skillId) throw new Error('Invalid community skill ID.');

    const [sha, repoMeta] = await Promise.all([
      this.apiJson(`repos/${repo}/commits/HEAD`, { jq: '.sha' }),
      this.repoInfo(repo)
    ]);
    if (!/^[a-f0-9]{40}$/.test(String(sha || ''))) throw new Error('GitHub did not return a commit ID.');
    const treeData = await this.apiJson(`repos/${repo}/git/trees/${sha}?recursive=1`);
    const entries = Array.isArray(treeData?.tree) ? treeData.tree : [];
    const treeShas = new Map();
    for (const e of entries) {
      if (e?.type === 'tree' && typeof e.path === 'string') treeShas.set(e.path, e.sha);
    }
    const repoName = parts[1];
    const candidates = entries
      .filter(e => e?.type === 'blob' && typeof e.path === 'string' && (e.path === 'SKILL.md' || e.path.endsWith('/SKILL.md')))
      .map(e => {
        const subdir = e.path === 'SKILL.md' ? '' : path.posix.dirname(e.path);
        const folder = subdir ? path.posix.basename(subdir) : repoName;
        return { entry: e, subdir, folder };
      })
      .filter(c => c.folder === skillId);

    if (!candidates.length) {
      throw new Error(`The skill folder was not found in ${repo}. It may have moved.`);
    }

    const withMeta = await mapLimit(candidates, CONCURRENCY, async c => {
      const meta = (await this.readFrontmatter(repo, sha, c.entry.path)) || {
        name: skillId,
        description: '',
        license: '',
        compatibility: ''
      };
      return { ...c, meta };
    });

    withMeta.sort((a, b) => {
      const aExact = Number(a.meta.name === skillId);
      const bExact = Number(b.meta.name === skillId);
      if (aExact !== bExact) return bExact - aExact;
      return a.subdir.length - b.subdir.length || a.subdir.localeCompare(b.subdir);
    });

    const chosen = withMeta[0];
    const installs = this.installCounts.get(key) ?? this.data.resolved[key]?.installs ?? null;
    const owner = parts[0];
    const name = chosen.meta.name || skillId;
    const listing = {
      id: key,
      name,
      title: name,
      description: chosen.meta.description,
      category: '',
      publisher: owner,
      keywords: '',
      requirements: chosen.meta.compatibility,
      license: chosen.meta.license,
      compatibility: 'unknown',
      source: { kind: 'github', repo, ref: sha, subdir: chosen.subdir },
      version: sha,
      revision: (chosen.subdir && treeShas.get(chosen.subdir)) || sha,
      feed: 'skills.sh',
      url: chosen.subdir
        ? `https://github.com/${repo}/tree/${sha}/${encodePath(chosen.subdir)}`
        : `https://github.com/${repo}/tree/${sha}`,
      family: 'community',
      official: false,
      group: '',
      installs,
      market: true
    };

    delete this.data.resolved[key];
    this.data.resolved[key] = listing;
    const keys = Object.keys(this.data.resolved);
    while (keys.length > MAX_RESOLVED) {
      delete this.data.resolved[keys.shift()];
    }
    this.save();

    return { listing, repo: repoMeta, warnings: this.warningsFor(listing, repoMeta) };
  }

  async files(listing) {
    const repo = listing?.source?.repo;
    const ref = listing?.version;
    const subdir = listing?.source?.subdir || '';
    if (!repo || !ref) throw new Error('Resolve this skill before installing.');
    const treeData = await this.apiJson(`repos/${repo}/git/trees/${ref}?recursive=1`);
    const entries = Array.isArray(treeData?.tree) ? treeData.tree : [];
    const prefix = subdir ? `${subdir}/` : '';
    const out = [];
    for (const e of entries) {
      if (typeof e?.path !== 'string') continue;
      if (prefix && !e.path.startsWith(prefix)) continue;
      if (e.type === 'commit' || String(e.mode) === '120000') {
        throw new Error('This skill folder has links or submodules. Orchestaff cannot install it.');
      }
      if (e.type === 'blob') {
        out.push({ path: prefix ? e.path.slice(prefix.length) : e.path, size: Number(e.size) || 0 });
      }
    }
    return out;
  }
}

module.exports = { OFFICIAL, groupOf, SkillMarket };
