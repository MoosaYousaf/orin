const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const test = require('node:test');
const tar = require('tar-stream');
const { SkillCatalog, parseFeed } = require('../electron/skill-catalog');
const { SkillInstaller } = require('../electron/skill-installer');
const { SkillLibrary } = require('../electron/skill-library');
const { SkillDelivery } = require('../electron/skill-delivery');

const url = 'https://raw.githubusercontent.com/team/skills/main/catalog.json';
const sha = char => char.repeat(40);
const listing = (revision = 'a') => ({
  id: 'sample', name: 'sample', title: 'Sample', description: 'Review project dependencies',
  category: 'Development', publisher: 'Team', compatibility: ['codex'],
  url: 'https://github.com/team/skills/tree/' + sha(revision) + '/skills/sample'
});
const feed = (...skills) => ({ version: 1, name: 'Team catalog', skills });

function setup(t, get) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-discover-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const file = path.join(root, 'catalog.json');
  const library = new SkillLibrary({ dir: path.join(root, 'Skills'), file: path.join(root, 'library.json'),
    trash: folder => fs.promises.rm(folder, { force: true, recursive: true }) });
  return { root, file, catalog: new SkillCatalog(file, get), library };
}

async function artifact(revision) {
  const archive = tar.pack();
  archive.entry({ name: 'skills-' + sha(revision) + '/skills/sample/SKILL.md' },
    '---\nname: sample\ndescription: Sample skill\n---\n\n# Revision ' + revision + '\n');
  archive.finalize();
  const chunks = [];
  for await (const chunk of archive) chunks.push(chunk);
  return gzipSync(Buffer.concat(chunks));
}

test('starter listings work offline and only enter runtime after review', async t => {
  const { root, library, catalog, file } = setup(t, () => assert.fail('Network used for bundled catalog'));
  const delivery = new SkillDelivery({ dir: library.dir, library, home: () => '' });
  const workspace = { id: 'one', path: root };
  const item = catalog.view(library.list()).items.find(row => row.id === 'orin:code-review');
  assert.equal(item.compatibility, 'all');
  assert.equal(item.markdown, undefined);
  await catalog.bookmark(item.id, true);
  assert.ok(new SkillCatalog(file).view([]).items.find(row => row.id === item.id).saved);
  assert.equal(await delivery.api(workspace), null);
  const installer = new SkillInstaller(library);
  const review = await catalog.stage(installer, item.id, item.version);
  assert.equal(review.name, 'code-review');
  assert.equal(library.list().length, 0);
  installer.install(review.stageId, workspace.id, { name: 'review-code' });
  assert.match((await delivery.api(workspace)).catalog, /review-code/);
  assert.equal(catalog.view(library.list()).items.find(row => row.id === item.id).installed, 'review-code');
  await assert.rejects(() => catalog.stage(installer, item.id, item.version), /already installed/);
  await library.remove('review-code');
  assert.ok(!catalog.view(library.list()).items.find(row => row.id === item.id).installed);
});

test('large feed validates IDs, pinned locations and declared integrations', () => {
  const items = Array.from({ length: 10000 }, (_, index) => ({ ...listing(), id: 'sample-' + index }));
  assert.equal(parseFeed(url, feed(...items)).items.length, 10000);
  for (const invalid of [
    { ...listing(), id: undefined }, { ...listing(), name: undefined },
    { ...listing(), compatibility: ['anything'] }, { ...listing(), url: 'https://github.com/team/skills/tree/main/skills/sample' },
    { ...listing(), url: 'https://github.com/team/skills/tree/' + sha('a') + '/%2e%2e/private' }
  ]) assert.throws(() => parseFeed(url, feed(invalid)));
  assert.throws(() => parseFeed(url, feed(listing(), listing())), /duplicate/);
  assert.throws(() => parseFeed(url, feed(...items, listing())), /10,000/);
});

test('a failed refresh preserves cached listings and overlapping publishers do not duplicate the same revision', async t => {
  let online = true;
  const { catalog, file } = setup(t, async () => {
    if (!online) throw new Error('offline');
    return feed(listing());
  });
  await assert.rejects(async () => catalog.add('http://localhost/catalog.json'), /raw.githubusercontent.com/);
  await catalog.add(url);
  await catalog.add(url.replace('team/', 'mirror/'));
  assert.equal(catalog.view([]).items.filter(item => item.name === 'sample').length, 1);
  online = false;
  assert.deepEqual(await catalog.refresh(), { updated: 0, errors: ['Team catalog', 'Team catalog'] });
  const reopened = new SkillCatalog(file);
  assert.equal(reopened.view([]).feeds.length, 2);
  assert.ok(reopened.view([]).items.some(item => item.name === 'sample'));
  await reopened.remove(url);
  assert.equal(reopened.view([]).feeds.length, 1);
});

test('catalog updates fetch only a pinned GitHub archive, preserve policy and support rollback', async t => {
  let revision = 'a';
  const { catalog, library } = setup(t, async () => feed(listing(revision)));
  const installer = new SkillInstaller(library, { get: async request => {
    assert.equal(request, 'https://codeload.github.com/team/skills/tar.gz/' + sha(revision));
    return artifact(revision);
  } });
  await catalog.add(url);
  const item = catalog.item(url + '#sample');
  const review = await catalog.stage(installer, item.id, item.version);
  installer.install(review.stageId, 'one', { name: 'sample', activation: 'manual' });
  assert.equal(library.active('one', 'claude', { connectionId: 'claude-code' }, true).length, 0);
  assert.equal(library.active('one', 'codex', { connectionId: 'codex' }, true).length, 1);
  revision = 'b';
  assert.deepEqual(await catalog.refresh(), { updated: 1, errors: [] });
  await assert.rejects(() => catalog.stage(installer, item.id, item.version), /listing changed/);
  const update = await catalog.stage(installer, item.id, sha('b'));
  assert.match(update.diff, /Revision b/);
  installer.install(update.stageId, 'one', { name: 'sample' });
  assert.equal(library.record('sample').policy.activation, 'manual');
  assert.equal(catalog.view(library.list()).items.find(entry => entry.id === item.id).imported, sha('b'));
  installer.rollback('sample');
  assert.equal(library.record('sample').source.catalogVersion, sha('a'));
});

test('catalog: a market listing stages through review with a pinned commit', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-cat-mkt-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const commit = sha('a');
  const treeSha = sha('b');
  const listing = {
    id: 'gh:acme/skills/skills/pdf', name: 'pdf', title: 'pdf', description: 'PDF tools',
    category: 'Acme', publisher: 'Acme', keywords: '', requirements: '', license: 'MIT',
    compatibility: 'unknown', source: { kind: 'github', repo: 'acme/skills', ref: commit, subdir: 'skills/pdf' },
    version: commit, revision: treeSha, feed: 'Official',
    url: `https://github.com/acme/skills/tree/${commit}/skills/pdf`,
    family: 'claude', official: true, group: '', installs: null, market: true
  };
  const fakeMarket = {
    items: () => [listing],
    async files() { return [{ path: 'SKILL.md', size: 42 }]; }
  };
  const library = new SkillLibrary({ dir: path.join(root, 'Skills'), file: path.join(root, 'library.json'),
    trash: folder => fs.promises.rm(folder, { force: true, recursive: true }) });
  const catalog = new SkillCatalog(path.join(root, 'catalog.json'), undefined, fakeMarket);
  const installer = new SkillInstaller(library, {
    get: async target => {
      assert.equal(target, `https://raw.githubusercontent.com/acme/skills/${commit}/skills/pdf/SKILL.md`);
      return Buffer.from('---\nname: pdf\ndescription: PDF tools\n---\nRead PDF.\n');
    }
  });
  const review = await catalog.stage(installer, listing.id, commit);
  assert.equal(review.name, 'pdf');
  assert.equal(library.list().length, 0);
  installer.install(review.stageId, 'one', { name: 'pdf' });
  const saved = library.record('pdf');
  assert.equal(saved.source.catalogId, 'gh:acme/skills/skills/pdf');
  assert.equal(saved.source.catalogRevision, treeSha);
  assert.equal(saved.source.files, undefined);
});

test('catalog: a new commit with the same folder revision is not an update', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-cat-rev-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const treeSha = sha('b');
  const current = {
    id: 'gh:acme/skills/skills/pdf', name: 'pdf', title: 'pdf', description: 'PDF tools',
    category: 'Acme', publisher: 'Acme', keywords: '', requirements: '', license: 'MIT',
    compatibility: 'unknown', source: { kind: 'github', repo: 'acme/skills', ref: sha('a'), subdir: 'skills/pdf' },
    version: sha('a'), revision: treeSha, feed: 'Official',
    url: `https://github.com/acme/skills/tree/${sha('a')}/skills/pdf`,
    family: 'claude', official: true, group: '', installs: null, market: true
  };
  const fakeMarket = {
    items: () => [current],
    async files() { return [{ path: 'SKILL.md', size: 42 }]; }
  };
  const library = new SkillLibrary({ dir: path.join(root, 'Skills'), file: path.join(root, 'library.json'),
    trash: folder => fs.promises.rm(folder, { force: true, recursive: true }) });
  const catalog = new SkillCatalog(path.join(root, 'catalog.json'), undefined, fakeMarket);
  const installer = new SkillInstaller(library, {
    get: async () => Buffer.from('---\nname: pdf\ndescription: PDF tools\n---\nRead PDF.\n')
  });
  const review = await catalog.stage(installer, current.id, sha('a'));
  installer.install(review.stageId, 'one', { name: 'pdf' });
  current.version = sha('f');
  current.source = { ...current.source, ref: sha('f') };
  const viewItem = catalog.view(library.list()).items.find(i => i.id === current.id);
  assert.equal(viewItem.imported, viewItem.revision);
});
