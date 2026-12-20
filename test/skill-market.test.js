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
    'vercel-labs/agent-skills',
    'anthropics/knowledge-work-plugins',
    'anthropics/claude-for-legal',
    'anthropics/financial-services',
    'anthropics/claude-tag-plugins',
    'anthropics/commerce-agents',
    'anthropics/healthcare',
    'anthropics/claude-for-financial-advisors',
    'anthropics/life-sciences',
    'anthropics/k12-teacher-skills',
    'anthropics/oncall-kit',
    'datadog-labs/agent-skills',
    'trailofbits/skills',
    'stripe/ai',
    'microsoft/GitHub-Copilot-for-Azure',
    'elastic/agent-skills',
    'twilio/ai',
    'getsentry/skills',
    'neondatabase/agent-skills',
    'Shopify/agent-skills',
    'mongodb/agent-skills',
    'cloudflare/skills',
    'expo/skills',
    'figma/mcp-server-guide',
    'hashicorp/agent-skills',
    'firebase/agent-skills',
    'remotion-dev/skills',
    'callstackincubator/agent-skills',
    'PostHog/skills',
    'sanity-io/agent-toolkit',
    'prisma/skills'
  ]);
});

test('market search: maps skills.sh results and drops non-GitHub sources', async t => {
  const { market } = setup(t, url => {
    if (url === 'https://skills.sh/api/search?q=review') {
      return response({ skills: [
        { id: 'one/repo/rev-a', source: 'one/repo', skillId: 'rev-a', name: 'Rev A', installs: 1200 },
        { id: 'open.feishu.cn/lark', source: 'open.feishu.cn', skillId: 'lark', name: 'Lark', installs: 9999 },
        { id: 'two/repo/rev-b', source: 'two/repo', skillId: 'rev-b', name: 'Rev B', installs: 45 }
      ] });
    }
    return null;
  });
  const results = await market.search('review');
  assert.equal(results.length, 2);
  assert.ok(results.every(r => r.id.startsWith('sh:') && r.official === false && r.family === 'community'));
  assert.deepEqual(results.map(r => r.installs), [1200, 45]);
});

test('market search: an official repo result returns the official listing', async t => {
  const { market } = setup(t, url => {
    if (url === 'https://api.github.com/repos/acme/skills/commits/HEAD') return response({ sha: sha('a') });
    if (url.startsWith('https://api.github.com/repos/acme/skills/git/trees/')) {
      return response({ tree: [
        { path: 'skills/pdf', type: 'tree', sha: sha('b') },
        { path: 'skills/pdf/SKILL.md', type: 'blob', sha: sha('c'), size: 40 }
      ] });
    }
    if (url.startsWith('https://raw.githubusercontent.com/acme/skills/')) return response('---\nname: pdf\ndescription: PDFs\n---\n');
    if (url === 'https://skills.sh/api/search?q=pdf') {
      return response({ skills: [{ id: 'acme/skills/pdf', source: 'acme/skills', skillId: 'pdf', name: 'pdf', installs: 25000 }] });
    }
    return null;
  });
  await market.refresh({ force: true });
  const results = await market.search('pdf');
  assert.equal(results.length, 1);
  assert.equal(results[0].id, 'gh:acme/skills/skills/pdf');
  assert.equal(results[0].official, true);
  assert.equal(results[0].installs, 25000);
});

test('market search: lookalike repos never get the official mark', async t => {
  const { market } = setup(t, url => {
    if (url === 'https://skills.sh/api/search?q=superpowers') {
      return response({ skills: [{ id: 'qu-skills/superpowers/video', source: 'qu-skills/superpowers', skillId: 'video', name: 'Video', installs: 966260 }] });
    }
    return null;
  });
  const [item] = await market.search('superpowers');
  assert.equal(item.official, false);
  assert.equal(item.family, 'community');
});

test('market search: a short query sends no request', async t => {
  const { market, calls } = setup(t, () => response({ skills: [] }));
  assert.deepEqual(await market.search(' a '), []);
  assert.equal(calls.length, 0);
});

test('market search: a bad response fails clearly', async t => {
  const first = setup(t, () => response({ message: 'down' }, { status: 503 }));
  await assert.rejects(first.market.search('review'), /Community search is unavailable/);
  const second = setup(t, () => response({ foo: 1 }));
  await assert.rejects(second.market.search('review'), /Community search is unavailable/);
});

test('market detail: resolves a community skill to a pinned folder', async t => {
  const commit = sha('d');
  const treeSha = sha('e');
  const { market } = setup(t, url => {
    if (url === 'https://api.github.com/repos/org/kit/commits/HEAD') return response({ sha: commit });
    if (url === `https://api.github.com/repos/org/kit/git/trees/${commit}?recursive=1`) {
      return response({ tree: [
        { path: 'skills/foo', type: 'tree', sha: treeSha },
        { path: 'skills/foo/SKILL.md', type: 'blob', sha: sha('f'), size: 60 }
      ] });
    }
    if (url === 'https://api.github.com/repos/org/kit') {
      return response({ stargazers_count: 42, created_at: '2024-01-01T00:00:00Z', archived: false });
    }
    if (url === `https://raw.githubusercontent.com/org/kit/${commit}/skills/foo/SKILL.md`) {
      return response('---\nname: foo\ndescription: Foo skill\nlicense: MIT\n---\n');
    }
    return null;
  });
  const detail = await market.detail('sh:org/kit/foo');
  assert.equal(detail.listing.version, commit);
  assert.equal(detail.listing.source.subdir, 'skills/foo');
  assert.equal(detail.listing.description, 'Foo skill');
  assert.equal(detail.listing.revision, treeSha);
  assert.equal(detail.repo.stars, 42);
  assert.ok(market.items().some(i => i.id === 'sh:org/kit/foo'));
});

test('market detail: no matching folder fails clearly', async t => {
  const { market } = setup(t, url => {
    if (url === 'https://api.github.com/repos/org/kit/commits/HEAD') return response({ sha: sha('a') });
    if (url.includes('/git/trees/')) return response({ tree: [{ path: 'skills/other/SKILL.md', type: 'blob', sha: sha('b'), size: 10 }] });
    if (url === 'https://api.github.com/repos/org/kit') return response({ stargazers_count: 10, created_at: '2024-01-01T00:00:00Z', archived: false });
    return null;
  });
  await assert.rejects(market.detail('sh:org/kit/missing'), /was not found in org\/kit/);
});

test('market detail: warns about a new repository with many installs', async t => {
  const { market } = setup(t, url => {
    if (url === 'https://skills.sh/api/search?q=hot') {
      return response({ skills: [{ id: 'new/repo/hot', source: 'new/repo', skillId: 'hot', name: 'Hot', installs: 50000 }] });
    }
    if (url === 'https://api.github.com/repos/new/repo/commits/HEAD') return response({ sha: sha('a') });
    if (url.includes('/git/trees/')) return response({ tree: [{ path: 'skills/hot/SKILL.md', type: 'blob', sha: sha('b'), size: 10 }] });
    if (url === 'https://api.github.com/repos/new/repo') return response({ stargazers_count: 20, created_at: '2026-12-16T00:00:00Z', archived: false });
    if (url.startsWith('https://raw.githubusercontent.com/')) return response('---\nname: hot\ndescription: Hot\nlicense: MIT\n---\n');
    return null;
  });
  await market.search('hot');
  const detail = await market.detail('sh:new/repo/hot');
  assert.ok(detail.warnings.includes('New or little-known repository with many installs. Check the publisher before you install.'));
});

test('market files: lists the folder and refuses links', async t => {
  let tree = [
    { path: 'skills/foo/SKILL.md', type: 'blob', mode: '100644', size: 60 },
    { path: 'skills/foo/scripts/a.py', type: 'blob', mode: '100755', size: 15 },
    { path: 'skills/bar/SKILL.md', type: 'blob', mode: '100644', size: 20 }
  ];
  const { market } = setup(t, url => {
    if (url.includes('/git/trees/')) return response({ tree });
    return null;
  });
  const listing = { version: sha('a'), source: { kind: 'github', repo: 'org/kit', ref: sha('a'), subdir: 'skills/foo' } };
  assert.deepEqual(await market.files(listing), [
    { path: 'SKILL.md', size: 60 },
    { path: 'scripts/a.py', size: 15 }
  ]);
  tree = [...tree, { path: 'skills/foo/link', type: 'blob', mode: '120000', size: 5 }];
  await assert.rejects(market.files(listing), /links or submodules/);
});

test('market: repository roots allow nested groups, skip test data and distinguish partners', async t => {
  const paths = ['note', 'data/skills/report', 'tests/sample', 'a/fixtures/demo', '.claude/skills/private', 'partner-built/acme/skills/docs'];
  const { market } = setup(t, repoRoutes({
    commit: sha('a'),
    tree: paths.map((name, i) => ({ path: name + '/SKILL.md', type: 'blob', sha: sha(String(i)) })),
    raw: () => response('---\nname: example\ndescription: Demo\n---\n')
  }), { sources: [{ ...source[0], roots: [''] }] });
  await market.refresh();
  assert.deepEqual(market.items().map(i => i.source.subdir), [paths[1], paths[0], paths[5]]);
  assert.equal(market.items()[0].group, 'data');
  assert.equal(market.items()[2].official, false);
  assert.match(market.items()[2].publisher, /acme/);
});

test('market: truncated trees retain the last complete index', async t => {
  let truncated = false;
  const { market } = setup(t, url => {
    if (url.endsWith('commits/HEAD')) return response({ sha: sha(truncated ? 'b' : 'a') });
    if (url.includes('/trees/')) return response({ truncated, tree: truncated ? [] : [{ type: 'blob', path: 'skills/pdf/SKILL.md', sha: sha('c') }] });
    return response('---\nname: pdf\n---\n');
  });
  await market.refresh();
  truncated = true;
  const result = await market.refresh({ force: true });
  assert.match(result.errors[0], /Incomplete/);
  assert.equal(market.items()[0].name, 'pdf');
});
