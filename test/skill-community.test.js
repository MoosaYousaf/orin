const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { gzipSync } = require('node:zlib');
const tar = require('tar-stream');
const { SkillCommunity } = require('../electron/skill-community');
const {
  REPO, LABEL, REMOVED, DAY, bodyOf, approvalOf, manifestOf, sourceOf, publicListing
} = require('../electron/skill-community-format');
const { rejection, gateIssue, reconcile } = require('../scripts/skill-gate.cjs');
const { SkillLibrary } = require('../electron/skill-library');
const { SkillInstaller } = require('../electron/skill-installer');

const now = Date.parse('2026-12-19T10:00:00Z');
const created = iso(now - DAY);
const sha = 'a'.repeat(40);
const url = 'https://github.com/team/skills/tree/' + sha + '/skills/notes';
const manifest = { url, name: 'notes', title: 'Write release notes', description: 'Write a concise changelog using shipped changes.',
  category: 'Writing', compatibility: 'all' };
const listing = { number: 9, title: 'Skill: ' + manifest.title, body: bodyOf(manifest), state: 'open',
  labels: [{ name: LABEL }], comments: 1, created_at: created, user: { login: 'writer' }, reactions: { '+1': 1 } };
const author = { login: 'writer', created_at: iso(now - 30 * DAY), type: 'User' };
const skill = '---\nname: notes\ndescription: Write concise release notes\n---\n\nReview the changelog first.\n';

function iso(time) { return new Date(time).toISOString(); }
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-community-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  return root;
}

function publicResponse(endpoint) {
  if (endpoint === 'repos/team/skills') return { private: false, stargazers_count: 12, created_at: author.created_at };
  if (endpoint === 'repos/team/skills/commits/' + sha || endpoint === 'repos/team/skills/commits/main') return { sha };
  if (endpoint === 'repos/team/skills/contents/skills/notes/SKILL.md?ref=' + sha) return {
    type: 'file', size: Buffer.byteLength(skill), encoding: 'base64', content: Buffer.from(skill).toString('base64')
  };
  throw new Error('Unexpected GitHub endpoint ' + endpoint);
}

test('SK5 validates pinned manifests, prevents Markdown fence injection and filters unavailable issues', () => {
  const input = { ...manifest, description: 'Example text with ``` fences inside.' };
  assert.deepEqual(manifestOf(bodyOf(input)), input);
  assert.equal(publicListing(listing, REPO, now).recent, true);
  assert.equal(publicListing({ ...listing, pull_request: {} }, REPO, now), null);
  assert.equal(publicListing({ ...listing, labels: [LABEL, REMOVED] }, REPO, now), null);
  assert.equal(publicListing({ ...listing, reactions: { '+1': 2, '-1': 3 } }, REPO, now), null);
  assert.equal(publicListing({ ...listing, reactions: { '+1': 3, '-1': 3 } }, REPO, now).number, 9);
  assert.throws(() => bodyOf({ ...manifest, url: url.replace(sha, 'main') }), /pin/);
  assert.throws(() => sourceOf(url + '/%2e%2e'), /folder/);
  assert.throws(() => sourceOf('https://github.com.evil.test/team/skills'), /GitHub/);
  assert.throws(() => bodyOf({ ...manifest, name: 'other' }), /folder/);
});

test('SK5 previews the exact public issue, binds its account, and consumes approval once', async t => {
  let timestamp = now;
  let account = author;
  const writes = [];
  const market = new SkillCommunity({
    file: path.join(fixture(t), 'cache.json'), now: () => timestamp, get: publicResponse,
    run: async (args, options) => {
      if (args.at(-1) === 'user') return JSON.stringify(account);
      writes.push({ args, post: JSON.parse(options.input) });
      return JSON.stringify({ number: 17 });
    }
  });
  const input = { ...manifest, url: url.replace(sha, 'main') };
  const preview = await market.prepare(input);
  assert.deepEqual(manifestOf(preview.body), manifest);
  assert.deepEqual(writes, []);
  account = { ...account, login: 'another-account' };
  await assert.rejects(market.publish(preview.id), /account changed/);
  assert.deepEqual(writes, []);
  account = author;
  const renewed = await market.prepare(input);
  assert.equal(await market.publish(renewed.id), 'https://github.com/' + REPO + '/issues/17');
  assert.deepEqual(writes[0].post, { title: renewed.title, body: renewed.body });
  await assert.rejects(market.publish(renewed.id), /fresh/);
  const expired = await market.prepare(input);
  timestamp += DAY;
  await assert.rejects(market.publish(expired.id), /fresh/);
  assert.equal(writes.length, 1);
});

test('SK5 index caches listings and reports hide them locally across restarts', async t => {
  const file = path.join(fixture(t), 'cache.json');
  let online = true;
  const calls = [];
  const get = async endpoint => {
    if (!online) throw new Error('offline');
    if (endpoint.includes('/issues?')) return [listing, { ...listing, number: 10, reactions: { '+1': 0, '-1': 3 } }];
    if (endpoint.endsWith('/issues/9')) return listing;
    return publicResponse(endpoint);
  };
  const market = new SkillCommunity({ file, get, now: () => now, run: async args => {
    calls.push(args);
    return JSON.stringify(args.at(-1) === 'user' ? author : {});
  } });
  assert.deepEqual((await market.list()).items.map(row => row.number), [9]);
  assert.equal((await market.list()).items[0].stars, 12);
  online = false;
  const cached = await new SkillCommunity({ file, get, now: () => now }).list({ refresh: true });
  assert.equal(cached.items[0].number, 9);
  assert.equal(cached.error, 'offline');
  online = true;
  await market.reaction(9, 'report');
  assert.ok(calls.at(-1).includes('content=-1'));
  assert.deepEqual((await new SkillCommunity({ file, get, now: () => now }).list()).items, []);
});

test('SK5 installs the reviewed commit through the existing installer and rechecks moderation', async t => {
  const root = fixture(t);
  const library = new SkillLibrary({ dir: path.join(root, 'Skills'), file: path.join(root, 'skills.json') });
  let current = listing;
  let bot = 'github-actions[bot]';
  const market = new SkillCommunity({ file: path.join(root, 'cache.json'), now: () => now,
    get: async endpoint => {
      if (endpoint.endsWith('/issues/9')) return current;
      if (endpoint.includes('/issues/9/comments?')) return [{ user: { login: bot, type: 'Bot' }, body: approvalOf(manifest) }];
      return publicResponse(endpoint);
    } });
  const installer = new SkillInstaller(library, { get: async address => {
    assert.equal(address, 'https://codeload.github.com/team/skills/tar.gz/' + sha);
    const pack = tar.pack();
    pack.entry({ name: 'skills-' + sha + '/skills/notes/SKILL.md' }, skill);
    pack.finalize();
    const chunks = [];
    for await (const chunk of pack) chunks.push(chunk);
    return gzipSync(Buffer.concat(chunks));
  } });
  bot = 'writer';
  await assert.rejects(market.stage(installer, 9, url), /awaiting moderation/);
  bot = 'github-actions[bot]';
  const edited = { ...manifest, description: 'Edited after the original approval.' };
  current = { ...listing, body: bodyOf(edited) };
  await assert.rejects(market.stage(installer, 9, url), /awaiting moderation/);
  current = listing;
  const review = await market.stage(installer, 9, url);
  assert.equal(review.source.commit, sha);
  assert.equal(review.source.communityIssue, 9);
  assert.equal(library.list().length, 0);
  current = { ...listing, labels: [] };
  await assert.rejects(market.verifyReview(review.source), /no longer available/);
  current = listing;
  await market.verifyReview(review.source);
  installer.install(review.stageId, 'workspace', { name: review.name });
  assert.equal(library.record('notes').source.catalogVersion, sha);
  assert.equal(library.active('workspace', 'api').length, 1);
  await assert.rejects(market.stage(installer, 9, url), /already installed/);
});

test('SK5 moderation applies account age and rolling limits and removes reported listings', async () => {
  assert.match(rejection(listing, { ...author, created_at: iso(now - 5 * DAY) }, []), /14 days/);
  const previous = [1, 2, 3].map(number => ({ ...listing, number, created_at: iso(now - DAY - 1000) }));
  assert.match(rejection(listing, author, previous), /three skills/);
  assert.equal(rejection(listing, author, previous.slice(0, 2)), null);
  const calls = [];
  let issue = { ...listing, labels: [] };
  const request = async (method, endpoint, body) => {
    calls.push({ method, endpoint, body });
    if (method !== 'GET') return {};
    if (endpoint === 'users/writer') return author;
    if (endpoint.includes('/issues?')) return [issue];
    if (endpoint.includes('/issues/9')) return issue;
    if (endpoint.includes('/labels/')) return {};
    throw new Error('Unexpected gate endpoint ' + endpoint);
  };
  assert.equal(await gateIssue(request, publicResponse, 9), 'listed');
  assert.ok(calls.some(call => call.body?.body === approvalOf(manifest)));
  assert.ok(calls.some(call => call.body?.labels?.includes(LABEL)));
  issue = { ...listing, reactions: { '+1': 0, '-1': 3 } };
  await reconcile(request, publicResponse);
  assert.ok(calls.some(call => call.body?.labels?.includes(REMOVED)));
  assert.ok(calls.some(call => call.method === 'DELETE' && call.endpoint.endsWith('/labels/skill')));
  assert.ok(calls.some(call => call.method === 'PATCH' && call.body.state === 'closed'));
});

test('SK5 upstream index keeps the publisher commit fixed before staging', async t => {
  const root = fixture(t);
  const library = new SkillLibrary({ dir: path.join(root, 'Skills'), file: path.join(root, 'skills.json') });
  const get = async endpoint => {
    if (endpoint === 'repos/anthropics/skills/commits/HEAD') return { sha };
    if (endpoint === 'repos/anthropics/skills/contents/skills?ref=' + sha) return [
      { type: 'dir', name: 'notes' }, { type: 'dir', name: '../elsewhere' }, { type: 'file', name: 'readme' }
    ];
    return publicResponse(endpoint.replace('anthropics/skills', 'team/skills'));
  };
  const market = new SkillCommunity({ file: path.join(root, 'community.json'), get });
  assert.deepEqual(await market.upstream(), { commit: sha, names: ['notes'] });
  let staged;
  const installer = { library, stage: async (source, update) => { staged = { source, update }; } };
  await market.stageUpstream(installer, 'notes', sha);
  assert.equal(staged.source.repo, 'anthropics/skills');
  assert.equal(staged.source.ref, sha);
  assert.equal(staged.source.compatibility, 'unknown');
  assert.equal(staged.update, undefined);
  await assert.rejects(market.stageUpstream(installer, 'notes', 'HEAD'), /pinned upstream/);
});

test('skill moderation workflow parses and preserves the issue title prefix', () => {
  const file = path.join(__dirname, '../.github/workflows/skill-gate.yml');
  const workflow = require('yaml').parse(fs.readFileSync(file, 'utf8'));
  assert.ok(workflow.jobs.moderate.if.includes("startsWith(github.event.issue.title, 'Skill: ')"));
});
