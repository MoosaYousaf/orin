const fs = require('node:fs');
const { writeJson } = require('./atomic');
const { githubSource } = require('./skill-sources');
const { NAME } = require('./skills');
const starter = require('./skill-starter');

const MAX_FEEDS = 8;
const MAX_ENTRIES = 10000;
const MAX_BYTES = 4 * 1024 * 1024;
const connections = new Set(['claude-code', 'codex', 'antigravity', 'copilot']);

function feedUrl(value) {
  const url = String(value).trim();
  if (url.length > 500 || !/^https:\/\/raw\.githubusercontent\.com\/[\w-]+\/[\w.-]+\/(?:[\w.-]+\/)+[\w.-]+\.json$/.test(url) ||
      url.split('/').slice(3).some(part => part === '.' || part === '..')) {
    throw new Error('Use a raw.githubusercontent.com HTTPS URL for a public JSON catalog.');
  }
  return url;
}

function field(value, limit, optional = false) {
  if (value == null && optional) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error('Invalid catalog text.');
  return value.trim();
}

function parseFeed(url, payload) {
  if (payload?.version !== 1 || !Array.isArray(payload.skills) || payload.skills.length > MAX_ENTRIES) {
    throw new Error('Expected a version 1 catalog with up to 10,000 skills.');
  }
  const name = field(payload.name, 100);
  const ids = new Set();
  const items = [];
  for (const row of payload.skills) {
    if (typeof row?.id !== 'string' || !NAME.test(row.id) || ids.has(row.id) || typeof row.name !== 'string' || !NAME.test(row.name)) throw new Error('Invalid or duplicate catalog skill ID or name.');
    const source = githubSource(field(row.url, 1200));
    if (!/^[a-f0-9]{40}$/.test(source.ref)) throw new Error('Catalog listings must pin a full GitHub commit ID.');
    source.repo = source.repo.toLowerCase();
    const compatibility = row.compatibility ?? 'unknown';
    if (!['all', 'unknown'].includes(compatibility) &&
        (!Array.isArray(compatibility) || !compatibility.length || compatibility.some(id => !connections.has(id)))) {
      throw new Error('Unknown catalog compatibility setting.');
    }
    const id = url + '#' + row.id;
    items.push({
      id, name: row.name, title: field(row.title, 100), description: field(row.description, 500),
      category: field(row.category, 60), publisher: field(row.publisher, 100),
      keywords: field(row.keywords, 300, true), requirements: field(row.requirements, 600, true),
      license: field(row.license, 120, true), compatibility, source,
      version: source.ref, feed: name, url: row.url.trim()
    });
    ids.add(row.id);
  }
  return { name, items };
}

async function fetchFeed(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error('Catalog request failed (' + response.status + ').');
  if (!response.body) throw new Error('Catalog response was empty.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new Error('Catalog exceeds 4 MB.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const revisionKey = source => JSON.stringify([source.repo, source.subdir, source.ref]);

// A failed source keeps its last successful index. Feeds never supply skill bodies.
class SkillCatalog {
  constructor(file, get = fetchFeed, market = null) {
    this.file = file;
    this.get = get;
    this.market = market;
    this.data = { feeds: {}, saved: [] };
    this.pending = Promise.resolve();
    try {
      const { feeds, saved } = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!feeds || !Array.isArray(saved)) throw new Error('Invalid saved catalog.');
      for (const [url, cache] of Object.entries(feeds).slice(0, MAX_FEEDS)) {
        try {
          this.data.feeds[feedUrl(url)] = { ...parseFeed(url, cache.payload), payload: cache.payload, at: cache.at };
        } catch {
          this.warning = 'Some catalog data could not be read.';
        }
      }
      this.data.saved = saved.filter(id => typeof id === 'string');
    } catch (error) {
      if (error.code !== 'ENOENT') this.warning = 'Some catalog data could not be read.';
    }
  }

  change(task) {
    const result = this.pending.then(task);
    this.pending = result.catch(() => {});
    return result;
  }

  write(next) {
    const feeds = Object.fromEntries(Object.entries(next.feeds).map(([url, { payload, at }]) => [url, { payload, at }]));
    writeJson(this.file, { feeds, saved: next.saved });
    this.data = next;
  }

  async readFeed(url) {
    const payload = await this.get(url);
    return { ...parseFeed(url, payload), payload, at: new Date().toISOString() };
  }

  add(value) {
    const url = feedUrl(value);
    return this.change(async () => {
      if (!Object.hasOwn(this.data.feeds, url) && Object.keys(this.data.feeds).length >= MAX_FEEDS) throw new Error('Remove a catalog before adding another.');
      const feed = await this.readFeed(url);
      this.write({ ...this.data, feeds: { ...this.data.feeds, [url]: feed } });
    });
  }

  remove(value) {
    const url = feedUrl(value);
    return this.change(() => {
      const { [url]: removed, ...feeds } = this.data.feeds;
      if (!removed) return;
      this.write({ feeds, saved: this.data.saved.filter(id => !id.startsWith(url + '#')) });
    });
  }

  refresh(value) {
    const requested = value == null ? null : feedUrl(value);
    return this.change(async () => {
      const feeds = { ...this.data.feeds };
      const errors = [];
      let updated = 0;
      if (requested && !Object.hasOwn(feeds, requested)) throw new Error('This catalog source was removed.');
      const urls = requested ? [requested] : Object.keys(feeds);
      await Promise.all(urls.map(async url => {
        try { feeds[url] = await this.readFeed(url); updated++; }
        catch { errors.push(feeds[url].name); }
      }));
      if (updated) this.write({ ...this.data, feeds });
      return { updated, errors };
    });
  }

  items() {
    return [
      ...starter,
      ...Object.values(this.data.feeds).flatMap(feed => feed.items),
      ...(this.market ? this.market.items() : [])
    ];
  }

  item(id) {
    const item = this.items().find(entry => entry.id === id);
    if (!item) throw new Error('This catalog listing is no longer available.');
    return item;
  }

  bookmark(id, on) {
    return this.change(() => {
      if (on) this.item(id);
      const saved = new Set(this.data.saved);
      if (on) saved.add(id);
      else saved.delete(id);
      this.write({ ...this.data, saved: [...saved] });
    });
  }

  sources() {
    return Object.entries(this.data.feeds).map(([url, { name, at, items }]) => ({ url, name, at, count: items.length }));
  }

  decorate(listings, records) {
    const installed = new Map(records.filter(r => r.source?.catalogId).map(r => [r.source.catalogId, r]));
    const installedRevisions = new Map(records.filter(r => r.source?.catalogKey).map(r => [r.source.catalogKey, r]));
    const saved = new Set(this.data.saved);
    return listings.map(({ markdown, source, ...item }) => {
      const key = source ? revisionKey(source) : item.id;
      const record = installed.get(item.id) || installedRevisions.get(key);
      return {
        ...item,
        installed: record?.name,
        saved: saved.has(item.id),
        imported: record?.source.catalogRevision ?? record?.source.catalogVersion
      };
    });
  }

  view(records) {
    const raw = this.items();
    const decorated = this.decorate(raw, records);
    const unique = new Map();
    for (let i = 0; i < raw.length; i++) {
      const key = raw[i].source ? revisionKey(raw[i].source) : raw[i].id;
      const listing = decorated[i];
      const existing = unique.get(key);
      if (!existing || (!existing.installed && listing.installed) || (!existing.installed && !existing.saved && listing.saved)) unique.set(key, listing);
    }
    return {
      items: [...unique.values()],
      feeds: this.sources(),
      warning: this.warning
    };
  }

  async stage(installer, id, version, { newOnly = false } = {}) {
    const item = this.item(id);
    if (item.version !== version) throw new Error('The catalog listing changed. Reopen its details before installing.');
    const revision = item.revision ?? version;
    const origin = {
      catalogId: id, catalogVersion: version, catalogRevision: revision,
      catalogKey: item.source ? revisionKey(item.source) : item.id,
      publisher: item.publisher, compatibility: item.compatibility, catalogName: item.name
    };
    const installed = Object.values(installer.library.data.skills).find(record => record.source?.catalogId === id);
    if (newOnly && (installed || Object.values(installer.library.data.skills).some(record => record.source?.catalogKey === origin.catalogKey))) {
      throw new Error('This skill is already installed.');
    }
    if (installed && (installed.source.catalogRevision ?? installed.source.catalogVersion) === revision) {
      throw new Error('This catalog revision is already installed.');
    }
    if (!item.source) return installer.stage({ kind: 'bundled', ...origin }, installed?.name, item.markdown);
    const next = { ...item.source, ...origin, market: true };
    if (item.market) next.files = await this.market.files(item);
    return installer.stage(next, installed?.name);
  }
}

module.exports = { SkillCatalog, parseFeed };
