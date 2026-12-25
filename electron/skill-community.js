const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { NAME } = require('./skills');
const { writeJson } = require('./atomic');
const {
  REPO, LABEL, DAY, MIN_ACCOUNT_DAYS, bodyOf, approvalOf, metadata, sourceOf, sourceUrl, publicListing, checkPublicSource
} = require('./skill-community-format');

const CACHE_MS = 10 * 60 * 1000;
const PREVIEW_MS = 10 * 60 * 1000;
const MAX_PAGES = 5;
const MAX_BYTES = 6 * 1024 * 1024;

async function request(base, endpoint) {
  const result = await fetch(base + '/' + endpoint, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Orchestaff', 'X-GitHub-Api-Version': '2022-11-28' },
    redirect: 'error', signal: AbortSignal.timeout(12000)
  });
  if (!result.ok) {
    const error = new Error(result.status === 403 || result.status === 429 ? 'GitHub limited this request. Try again later.' : 'GitHub returned ' + result.status + '.');
    error.status = result.status;
    throw error;
  }
  if (!result.body) throw new Error('GitHub returned an empty response.');
  let length = 0;
  const chunks = [];
  for await (const chunk of result.body) {
    length += chunk.length;
    if (length > MAX_BYTES) throw new Error('GitHub response exceeded the size limit.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const keyOf = ({ repo, subdir, ref }) => JSON.stringify([repo, subdir, ref]);

class SkillCommunity {
  constructor({ file, run, get, base = () => 'https://api.github.com', now = Date.now }) {
    this.file = file;
    this.run = run;
    this.now = now;
    this.get = get || (endpoint => request(base(), endpoint));
    this.previews = new Map();
    this.hidden = new Set();
    this.stats = new Map();
    this.cache = null;
    this.pending = null;
    try {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.hidden = new Set((stored.hidden || []).filter(Number.isSafeInteger));
      if (Array.isArray(stored.issues) && Number.isFinite(stored.at)) {
        this.cache = { issues: stored.issues, at: stored.at, truncated: stored.truncated === true };
      }
    } catch { /* The local index can be fetched again. */ }
  }

  save() {
    // GitHub remains the source of truth. Local persistence is optional.
    try { writeJson(this.file, { ...this.cache, hidden: [...this.hidden] }); } catch {}
  }

  endpoint(number) {
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Unknown community listing.');
    return 'repos/' + REPO + '/issues/' + number;
  }

  listing(issue) {
    return publicListing(issue, REPO, this.now());
  }

  async current(number, expected) {
    const issue = await this.get(this.endpoint(number));
    const item = this.listing(issue);
    if (!item || item.number !== number) throw new Error('This listing is no longer available. Refresh Community.');
    if (expected && item.url !== expected) throw new Error('The listing changed. Refresh Community and open a new review.');
    return item;
  }

  async verifyApproval(item) {
    const expected = approvalOf(item).trim();
    // GitHub orders issue comments by ascending ID. Begin with the last
    // available page and look back at most five pages.
    const last = Math.ceil(item.comments / 100);
    for (let page = last; page >= Math.max(1, last - 4); page--) {
      const comments = await this.get(this.endpoint(item.number) + '/comments?per_page=100&page=' + page);
      if (!Array.isArray(comments)) throw new Error('GitHub did not return the moderation record.');
      const approved = comments.some(comment => comment.user?.login === 'github-actions[bot]' && comment.user.type === 'Bot' &&
        typeof comment.body === 'string' && comment.body.trim() === expected);
      if (approved) return;
    }
    throw new Error('This exact listing is awaiting moderation. Refresh Community after the check completes.');
  }

  async enrich(issues) {
    const now = this.now();
    const repositories = [...new Set(issues.map(issue => this.listing(issue)).filter(Boolean)
      .sort((a, b) => b.likes - a.likes || b.number - a.number).map(item => sourceOf(item.url).repo))];
    const needed = repositories.filter(repo => !this.stats.has(repo) || now - this.stats.get(repo).at > 6 * 60 * 60 * 1000).slice(0, 8);
    // Enrichment is optional and bounded. A failed source lookup leaves the
    // listing visible, with GitHub checked again when an install is requested.
    for (let index = 0; index < needed.length; index += 4) {
      await Promise.all(needed.slice(index, index + 4).map(async repo => {
        try {
          const result = await this.get('repos/' + repo);
          this.stats.set(repo, { at: now, stars: Number.isSafeInteger(result.stargazers_count) ? result.stargazers_count : null,
            repositoryCreated: Number.isFinite(Date.parse(result.created_at)) ? result.created_at : null });
        } catch { /* Ranking still works with reactions. */ }
      }));
    }
  }

  items(issues) {
    const rows = issues.map(issue => this.listing(issue)).filter(item => item && !this.hidden.has(item.number)).map(item => {
      const stats = this.stats.get(sourceOf(item.url).repo);
      return { ...item, stars: stats?.stars ?? null, repositoryCreated: stats?.repositoryCreated ?? null };
    }).sort((a, b) => b.likes - a.likes || (b.stars ?? -1) - (a.stars ?? -1) ||
      (a.repositoryCreated || '9999').localeCompare(b.repositoryCreated || '9999') || b.number - a.number);
    const seen = new Set();
    return rows.filter(item => {
      const key = keyOf(sourceOf(item.url));
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async readIndex() {
    const issues = [];
    let truncated = false;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const batch = await this.get(`repos/${REPO}/issues?labels=${LABEL}&state=open&per_page=100&page=${page}`);
      if (!Array.isArray(batch)) throw new Error('Unexpected community index response.');
      // Persist only data for valid, open listings from the public marketplace.
      for (const issue of batch) {
        if (!this.listing(issue)) continue;
        const { number, title, body, state, labels, created_at, reactions, user } = issue;
        issues.push({ number, title, body, state, created_at, labels: labels.map(label => label?.name || label),
          reactions: { '+1': reactions?.['+1'], '-1': reactions?.['-1'] }, user: { login: user?.login } });
      }
      if (batch.length < 100) break;
      if (page === MAX_PAGES) truncated = true;
    }
    await this.enrich(issues);
    this.cache = { issues, at: this.now(), truncated };
    this.save();
  }

  async list({ refresh = false, records = [] } = {}) {
    let error = '';
    if (refresh || !this.cache || this.now() - this.cache.at >= CACHE_MS) {
      if (!this.pending) this.pending = this.readIndex().finally(() => { this.pending = null; });
      try { await this.pending; }
      catch (failure) { error = failure.message; }
    }
    const installed = new Map(records.map(record => [record.source?.catalogId, record]));
    const byRevision = new Map(records.map(record => [record.source?.catalogKey, record]));
    return {
      items: this.items(this.cache?.issues || []).map(item => {
        const source = sourceOf(item.url);
        const record = installed.get(this.id(item.number)) || byRevision.get(keyOf(source));
        return { ...item, installed: record?.name, update: !!record && record.source.catalogVersion !== source.ref };
      }),
      cachedAt: this.cache?.at || null, truncated: this.cache?.truncated || false, error
    };
  }

  id(number) { return 'community:' + REPO.toLowerCase() + '#' + number; }

  async account() {
    let account;
    try { account = JSON.parse(await this.run(['api', '--hostname', 'github.com', 'user'])); }
    catch { throw new Error('Sign in to the GitHub CLI with gh auth login to continue.'); }
    if (account.type !== 'User' || typeof account.login !== 'string' || !Number.isFinite(Date.parse(account.created_at))) {
      throw new Error('Use a personal GitHub account.');
    }
    return account;
  }

  async prepare(input) {
    const fields = metadata(input);
    const source = sourceOf(input.url);
    const [account, validated] = await Promise.all([this.account(), checkPublicSource(this.get, source)]);
    if (this.now() - Date.parse(account.created_at) < MIN_ACCOUNT_DAYS * DAY) {
      throw new Error('Publishing requires a GitHub account at least 14 days old.');
    }
    const manifest = { ...fields, name: validated.name, url: sourceUrl(validated.source) };
    const preview = { title: 'Skill: ' + manifest.title, body: bodyOf(manifest), login: account.login, manifest };
    for (const [id, previous] of this.previews) if (previous.expires <= this.now()) this.previews.delete(id);
    if (this.previews.size >= 16) this.previews.delete(this.previews.keys().next().value);
    const id = randomUUID();
    this.previews.set(id, { ...preview, expires: this.now() + PREVIEW_MS });
    return { ...preview, id, repository: REPO };
  }

  async publish(id) {
    const preview = this.previews.get(id);
    this.previews.delete(id);
    if (!preview || preview.expires <= this.now()) throw new Error('Prepare a fresh submission preview.');
    if ((await this.account()).login !== preview.login) throw new Error('The GitHub account changed. Prepare a fresh preview.');
    const result = JSON.parse(await this.run(['api', '--hostname', 'github.com', '-X', 'POST', 'repos/' + REPO + '/issues', '--input', '-'],
      { input: JSON.stringify({ title: preview.title, body: preview.body }) }));
    const number = result.number;
    this.endpoint(number);
    return 'https://github.com/' + REPO + '/issues/' + number;
  }

  async reaction(number, action) {
    if (!['like', 'unlike', 'report'].includes(action)) throw new Error('Unknown community action.');
    await this.current(number);
    const endpoint = this.endpoint(number) + '/reactions';
    const account = await this.account();
    if (action === 'unlike') {
      const reactions = JSON.parse(await this.run(['api', '--hostname', 'github.com', '--paginate', '--slurp', endpoint + '?content=%2B1&per_page=100']));
      for (const item of reactions.flat()) {
        if (Number.isSafeInteger(item.id) && item.content === '+1' && item.user?.login === account.login) {
          await this.run(['api', '--hostname', 'github.com', '-X', 'DELETE', endpoint + '/' + item.id]);
        }
      }
    } else await this.run(['api', '--hostname', 'github.com', '-X', 'POST', endpoint, '-f', 'content=' + (action === 'like' ? '+1' : '-1')]);
    if (action === 'report') this.hidden.add(number);
    this.save();
  }

  async stage(installer, number, expected) {
    const item = await this.current(number, expected);
    await this.verifyApproval(item);
    const { source, name } = await checkPublicSource(this.get, sourceOf(item.url));
    if (name !== item.name) throw new Error('The public skill name changed since it was listed.');
    const catalogId = this.id(item.number);
    const installed = Object.values(installer.library.data.skills).find(record => record.source?.catalogId === catalogId);
    if (installed?.source.catalogVersion === source.ref) throw new Error('This revision is already installed.');
    return installer.stage({
      ...source, kind: 'github', market: true, catalogId, catalogVersion: source.ref, catalogKey: keyOf(source),
      catalogName: name, compatibility: item.compatibility, publisher: item.author, communityIssue: item.number, communityUrl: item.url
    }, installed?.name);
  }

  async upstream() {
    const repo = 'anthropics/skills';
    const commit = await this.get('repos/' + repo + '/commits/HEAD');
    if (typeof commit?.sha !== 'string' || !/^[a-f0-9]{40}$/.test(commit.sha)) throw new Error('Could not pin the upstream catalog.');
    const entries = await this.get('repos/' + repo + '/contents/skills?ref=' + commit.sha);
    if (!Array.isArray(entries)) throw new Error('Could not open the upstream skills directory.');
    return {
      commit: commit.sha,
      names: [...new Set(entries.filter(entry => entry.type === 'dir' && typeof entry.name === 'string' && NAME.test(entry.name))
        .map(entry => entry.name))].sort().slice(0, 150)
    };
  }

  async stageUpstream(installer, name, commit) {
    if (typeof name !== 'string' || !NAME.test(name) || typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit)) {
      throw new Error('Choose a skill from the pinned upstream index.');
    }
    const { source, name: actual } = await checkPublicSource(this.get, { repo: 'anthropics/skills', ref: commit, subdir: 'skills/' + name });
    if (actual !== name) throw new Error('The skill name differs from its folder.');
    const catalogId = 'upstream:anthropics/skills#' + name;
    const installed = Object.values(installer.library.data.skills).find(record => record.source?.catalogId === catalogId);
    if (installed?.source.catalogVersion === commit) throw new Error('This revision is already installed.');
    return installer.stage({ ...source, kind: 'github', market: true, catalogId, catalogVersion: commit,
      catalogKey: keyOf(source), catalogName: name, compatibility: 'unknown', publisher: 'Anthropic' }, installed?.name);
  }

  async verifyReview(source) {
    if (!source?.communityIssue) return;
    const current = await this.current(source.communityIssue, source.communityUrl);
    await this.verifyApproval(current);
    if (current.name !== source.catalogName || JSON.stringify(current.compatibility) !== JSON.stringify(source.compatibility)) {
      throw new Error('The listing changed since it was reviewed. Open a new review.');
    }
  }
}

module.exports = { SkillCommunity };
