const test = require('node:test');
const assert = require('node:assert/strict');
const { PromptMarket, promptOf, bodyOf } = require('../electron/prompt-market');

test('prompt market: a body keeps the prompt exact, also with code fences inside', () => {
  for (const prompt of ['Review my diff', 'Use this:\n```js\nx()\n```\nthen stop', '````` five']) assert.equal(promptOf(bodyOf(prompt)), prompt);
  assert.equal(promptOf('Just text written on GitHub'), 'Just text written on GitHub');
});

test('prompt market: lists reviewed prompts by likes, keeps the last list on an error, likes and publishes through gh', async () => {
  const calls = [];
  let status = 200;
  const issues = [
    { number: 3, title: 'Prompt: Low', body: bodyOf('low'), html_url: 'u3', user: { login: 'a' }, reactions: { '+1': 1 } },
    { number: 4, title: 'Prompt: High', body: bodyOf('high'), html_url: 'u4', user: { login: 'b' }, reactions: { '+1': 9 } },
    { number: 5, title: 'A pull request', body: 'x', pull_request: {}, reactions: {} },
    { number: 6, title: 'Prompt: Reported', body: bodyOf('reported'), html_url: 'u6', user: { login: 'c' }, reactions: { '+1': 1, '-1': 3 } }
  ];
  const fetch = async url => { calls.push(['fetch', url]); return { ok: status === 200, status, json: async () => issues }; };
  const run = async (args, options = {}) => {
    calls.push(['gh', args.join(' '), options.input || '']);
    if (args[1] === 'user') return 'me\n';
    if (args.includes('--paginate')) return JSON.stringify([{ id: 11, content: '+1', user: { login: 'me' } }, { id: 12, content: '+1', user: { login: 'other' } }]);
    if (args[0] === 'issue') return 'https://github.com/o/r/issues/99\n';
    return '';
  };
  const market = new PromptMarket({ run, fetch, repo: 'o/r', base: () => 'http://fake' });
  const { items } = await market.list();
  assert.deepEqual(items.map(i => [i.number, i.text, i.likes]), [[4, 'high', 9], [3, 'low', 1]]);
  assert.equal(calls[0][1], 'http://fake/repos/o/r/issues?labels=prompt&state=open&per_page=100');
  status = 403;
  const kept = await market.list({ refresh: true });
  assert.equal(kept.items.length, 2);
  assert.match(kept.error, /60 an hour/);
  await market.like(3, true);
  assert.equal((await market.list()).items.find(i => i.number === 3).likes, 2);
  await market.like(3, false);
  assert.deepEqual(calls.filter(c => c[0] === 'gh').map(c => c[1]), ['api -X POST repos/o/r/issues/3/reactions -f content=+1', 'api user --jq .login', 'api repos/o/r/issues/3/reactions --paginate', 'api -X DELETE repos/o/r/issues/3/reactions/11']);
  await market.report(4);
  assert.deepEqual((await market.list()).items.map(i => i.number), [3]);
  assert.equal(calls.filter(c => c[0] === 'gh').at(-1)[1], 'api -X POST repos/o/r/issues/4/reactions -f content=-1');
  await assert.rejects(market.publish('Short', 'too short'), /20 to 50,000/);
  assert.equal(await market.publish('Review  diff', 'Review my diff for regressions'), 'https://github.com/o/r/issues/99');
  const create = calls.at(-1);
  assert.equal(create[1], 'issue create --repo o/r --title Prompt: Review diff --body-file -');
  assert.equal(promptOf(create[2]), 'Review my diff for regressions');
  await assert.rejects(market.publish('', 'x'), /Name the prompt/);
  await assert.rejects(market.like(0, true), /Unknown prompt/);
  await assert.rejects(new PromptMarket({ run, fetch: async () => { throw new Error('offline'); } }).list(), /Could not load community prompts: offline/);
});
