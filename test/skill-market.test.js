const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OFFICIAL, groupOf, SkillMarket } = require('../electron/skill-market');

const sha = ch => ch.repeat(40);
const source = [{ repo: 'acme/skills', publisher: 'Acme', family: 'claude', roots: ['skills/', 'plugins/'] }];

function response(body, { status = 200, headers = {} } = {}) {
  const bytes = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    async json() { return JSON.parse(bytes.toString('utf8')); },
    async text() { return bytes.toString('utf8'); },
    body: {
      async *[Symbol.asyncIterator]() { yield bytes; },
      async cancel() {}
    }
  };
}

function setup(t, routes, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-market-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {} });
    const handler = routes(String(url), init);
    if (!handler) return response({ message: 'Not found: ' + url }, { status: 404 });
    return typeof handler === 'function' ? handler(String(url), init) : handler;
  };
  let clock = Date.parse('2026-12-19T12:00:00Z');
  const market = new SkillMarket({
    file: path.join(root, 'orin-skill-market.json'),
    fetch: fakeFetch,
    gh: null,
    now: () => clock,
    sources: source,
    ...options
  });
  return { root, market, calls, setTime: ms => { clock = ms; }, getTime: () => clock };
}

function repoRoutes({ commit, tree, raw }) {
  return url => {
    if (url === 'https://api.github.com/repos/acme/skills/commits/HEAD') return typeof commit === 'function' ? commit() : response({ sha: commit });
    if (url.startsWith('https://api.github.com/repos/acme/skills/git/trees/')) return response({ tree });
    if (url.startsWith('https://raw.githubusercontent.com/acme/skills/')) return raw(url);
    return null;
  };
}

test('market: indexes official repos from the tree and SKILL.md frontmatter', async t => {
  const commit = sha('a');
  const pdfTree = sha('b');
  const pdfBlob = sha('c');
  const { market, calls } = setup(t, repoRoutes({
    commit,
    tree: [
      { path: 'skills/pdf', type: 'tree', sha: pdfTree },
      { path: 'skills/pdf/SKILL.md', type: 'blob', sha: pdfBlob, size: 120 },
      { path: 'docs/x/SKILL.md', type: 'blob', sha: sha('d'), size: 50 }
    ],
    raw: () => response('---\nname: pdf\ndescription: Read and split PDFs.\nlicense: MIT\ncompatibility: Needs pdftotext\n---\nBody\n', { status: 206 })
  }));
  const result = await market.refresh({ force: true });
  assert.deepEqual(result, { updated: 1, errors: [] });
  const items = market.items();
  assert.equal(items.length, 1);
  const item = items[0];
  assert.equal(item.id, 'gh:acme/skills/skills/pdf');
  assert.equal(item.name, 'pdf');
  assert.equal(item.title, 'pdf');
  assert.equal(item.description, 'Read and split PDFs.');
  assert.equal(item.publisher, 'Acme');
  assert.equal(item.family, 'claude');
  assert.equal(item.official, true);
  assert.equal(item.version, commit);
  assert.equal(item.revision, pdfTree);
  assert.equal(item.license, 'MIT');
  assert.equal(item.requirements, 'Needs pdftotext');
  assert.deepEqual(item.source, { kind: 'github', repo: 'acme/skills', ref: commit, subdir: 'skills/pdf' });
  const rawCalls = calls.filter(c => c.url.startsWith('https://raw.githubusercontent.com/'));
  assert.equal(rawCalls.length, 1);
  assert.equal(rawCalls[0].headers.range, 'bytes=0-8191');
});

test('market: only paths below a root count', async t => {
  const { market } = setup(t, repoRoutes({
    commit: sha('a'),
    tree: [{ path: 'docs/x/SKILL.md', type: 'blob', sha: sha('1'), size: 40 }],
    raw: () => response('---\nname: x\ndescription: Ignored\n---\n')
  }));
  await market.refresh({ force: true });
  assert.deepEqual(market.items(), []);
});

test('market: groupOf reads the plugin or folder group', () => {
  assert.equal(groupOf('plugins/', 'plugins/adobe/skills/batch-edit'), 'adobe');
  assert.equal(groupOf('skills/', 'skills/cloud/bigquery'), 'cloud');
  assert.equal(groupOf('skills/', 'skills/pdf'), '');
});

test('market: skips a repo whose commit did not change', async t => {
  const { market, calls } = setup(t, repoRoutes({
    commit: sha('a'),
    tree: [
      { path: 'skills/pdf', type: 'tree', sha: sha('b') },
      { path: 'skills/pdf/SKILL.md', type: 'blob', sha: sha('c'), size: 40 }
    ],
    raw: () => response('---\nname: pdf\ndescription: PDFs\n---\n')
  }));
  await market.refresh({ force: true });
  const treeCount = calls.filter(c => c.url.includes('/git/trees/')).length;
  assert.equal(treeCount, 1);
  await market.refresh({ force: true });
  assert.equal(calls.filter(c => c.url.includes('/git/trees/')).length, 1);
});

test('market: reuses frontmatter when the blob did not change', async t => {
  let commit = sha('a');
  const { market, calls } = setup(t, repoRoutes({
    commit: () => response({ sha: commit }),
    tree: [
      { path: 'skills/pdf', type: 'tree', sha: sha('b') },
      { path: 'skills/pdf/SKILL.md', type: 'blob', sha: sha('c'), size: 40 }
    ],
    raw: () => response('---\nname: pdf\ndescription: PDFs\n---\n')
  }));
  await market.refresh({ force: true });
  const rawCount = calls.filter(c => c.url.startsWith('https://raw.githubusercontent.com/')).length;
  assert.equal(rawCount, 1);
  commit = sha('f');
  await market.refresh({ force: true });
  assert.equal(calls.filter(c => c.url.startsWith('https://raw.githubusercontent.com/')).length, 1);
  assert.equal(market.items()[0].version, sha('f'));
});

test('market: a new commit that does not touch the skill folder keeps its revision', async t => {
  let commit = sha('a');
  const folderTree = sha('b');
  const { market } = setup(t, repoRoutes({
    commit: () => response({ sha: commit }),
    tree: [
      { path: 'skills/pdf', type: 'tree', sha: folderTree },
      { path: 'skills/pdf/SKILL.md', type: 'blob', sha: sha('c'), size: 40 }
    ],
    raw: () => response('---\nname: pdf\ndescription: PDFs\n---\n')
  }));
  await market.refresh({ force: true });
  commit = sha('e');
  await market.refresh({ force: true });
  assert.equal(market.items()[0].version, sha('e'));
  assert.equal(market.items()[0].revision, folderTree);
});

test('market: a failed repo keeps its listings and reports the limit', async t => {
  let limited = false;
  const reset = Math.floor(Date.parse('2026-12-19T13:30:00Z') / 1000);
  const { market } = setup(t, repoRoutes({
    commit: () => (limited
      ? response({ message: 'API rate limit exceeded' }, { status: 403, headers: { 'x-ratelimit-reset': String(reset) } })
      : response({ sha: sha('a') })),
    tree: [
      { path: 'skills/pdf', type: 'tree', sha: sha('b') },
      { path: 'skills/pdf/SKILL.md', type: 'blob', sha: sha('c'), size: 40 }
    ],
    raw: () => response('---\nname: pdf\ndescription: PDFs\n---\n')
  }));
  await market.refresh({ force: true });
  assert.equal(market.items().length, 1);
  limited = true;
  await market.refresh({ force: true });
  assert.equal(market.items().length, 1);
  assert.match(market.status().errors[0], /^acme\/skills: GitHub limit reached\. Try again after \d\d:\d\d\.$/);
  assert.equal(market.status().limitedUntil, reset * 1000);
});

test('market: refresh runs once at a time', async t => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { market, calls } = setup(t, repoRoutes({
    commit: async () => { await gate; return response({ sha: sha('a') }); },
    tree: [],
    raw: () => response('')
  }));
  const first = market.refresh({ force: true });
  const second = market.refresh({ force: true });
  assert.equal(first, second);
  release();
  await Promise.all([first, second]);
  assert.equal(calls.filter(c => c.url.endsWith('/commits/HEAD')).length, 1);
});

test('market: a failed refresh does not retry for 15 minutes', async t => {
  const { market, setTime, getTime } = setup(t, () => response({ message: 'Server error' }, { status: 500 }));
  assert.equal(market.stale(), true);
  await market.refresh();
  assert.equal(market.stale(), false);
  setTime(getTime() + 14 * 60 * 1000);
  assert.equal(market.stale(), false);
  setTime(getTime() + 2 * 60 * 1000);
  assert.equal(market.stale(), true);
});

test('market: the official list is exact', () => {
  assert.deepEqual(OFFICIAL.map(s => s.repo), [
    'anthropics/skills',
    'anthropics/claude-plugins-official',
    'openai/plugins',
    'google-gemini/gemini-skills',
    'google/skills',
    'github/awesome-copilot',
    'microsoft/skills',
    'huggingface/skills',
    'vercel-labs/agent-skills'
  ]);
});
