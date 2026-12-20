const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { installVisuals, headers, manifest, libraries, documentFor } = require('../electron/visuals');
const { receiver } = require('../renderer/visual-events.mjs');

function fixture() {
  let before, handle;
  const session = {
    webRequest: { onBeforeRequest: fn => { before = fn; } },
    protocol: { handle: (scheme, fn) => { assert.equal(scheme, 'orin-visual'); handle = fn; } }
  };
  const runtime = installVisuals(session, '');
  const wc = Object.assign(new EventEmitter(), { id: 4, isDestroyed: () => false, mainFrame: { frameTreeNodeId: 1, url: 'file:///app', frames: [] } });
  const frame = { name: crypto.randomUUID(), frameTreeNodeId: 3, parent: wc.mainFrame, url: 'about:blank' };
  wc.mainFrame.frames.push(frame);
  runtime.attach(wc);
  const issue = () => runtime.issue(wc, frame.name, '<p>input</p>');
  function blocked(url, patch = {}) {
    let result;
    before({ url, frame, webContents: wc, webContentsId: wc.id, method: 'GET', resourceType: 'subFrame', ...patch },
      response => { result = response.cancel; });
    return result;
  }
  return { wc, frame, runtime, issue, blocked, read: url => handle({ url, method: 'GET' }) };
}

test('visuals: tickets require the original frame, window and request type and are single use', async () => {
  const { wc, frame, blocked, read, issue } = fixture();
  const url = await issue();
  assert.equal(read(url).status, 403);
  assert.equal(blocked(url, { webContentsId: 5 }), true);
  assert.equal(blocked(url, { frame: { ...frame, frameTreeNodeId: 9 } }), true);
  assert.equal(blocked(url, { frame: { ...frame, name: 'other' } }), true);
  assert.equal(blocked(url, { resourceType: 'mainFrame' }), true);
  assert.equal(blocked(url + '?extra'), true);
  assert.equal(blocked(url), false);
  assert.equal(blocked(url), true);
  const response = read(url);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /sandbox allow-scripts;/);
  assert.equal(read(url).status, 403);
  for (const address of ['file:///example', 'orin-file://secret/data', 'https://example.com', 'ws://localhost', 'blob:null/test']) {
    assert.ok(blocked(address));
    assert.ok(blocked(address, { frame: { parent: frame, url: 'about:blank', frameTreeNodeId: 7 } }));
  }
  assert.equal(blocked('file:///index.html', { frame: wc.mainFrame }), false);
  let prevented = false;
  wc.emit('will-frame-navigate', { frame: wc.mainFrame, initiator: frame, preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
});

test('visuals: revoke and destruction expire unused previews', async () => {
  const { wc, blocked, issue, runtime } = fixture();
  const url = await issue();
  runtime.revoke(wc.id, url);
  assert.ok(blocked(url));
  const second = await issue();
  wc.emit('destroyed');
  assert.ok(blocked(second));
  await assert.rejects(runtime.issue(wc, crypto.randomUUID(), 'missing'), /unavailable/);
});

test('visuals: received markup cannot precede isolation checks or alter response headers', async () => {
  const markup = '</script><script>console.log("generated")</script>';
  const html = await documentFor(markup, crypto.randomUUID(), () => assert.fail());
  assert.ok(!html.includes(markup));
  assert.ok(!html.includes('console.log'));
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
  for (const directive of ['default-src', 'connect-src', 'base-uri', 'form-action', 'worker-src', 'frame-src']) {
    assert.ok(headers['Content-Security-Policy'].includes(directive + " 'none'"));
  }
  await assert.rejects(documentFor('x'.repeat(2 ** 21), 'test'), /1.5 MB/);
});

test('visuals: only exact manifest URLs load and cache integrity is rechecked offline', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-cdn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [url] = manifest.keys();
  const offline = libraries(dir, () => assert.fail('network request'));
  for (const bad of [url + '?x=1', url + '#test', 'https://example.org/example.js']) {
    assert.throws(() => offline(bad), /pinned/);
    await assert.rejects(documentFor('<script src="' + bad + '"></script>', 'test', offline), /Unsupported/);
  }
  const response = { ok: true, url, body: [Buffer.from('test')] };
  await assert.rejects(libraries(dir, async () => ({ ...response, redirected: true }))(url), /unavailable/);
  await assert.rejects(libraries(dir, async () => response)(url), /verification failed/);
  assert.deepEqual(fs.readdirSync(dir), []);
  const original = manifest.get(url);
  manifest.set(url, crypto.createHash('sha256').update('test').digest('hex'));
  t.after(() => manifest.set(url, original));
  let downloads = 0;
  const load = libraries(dir, async (target, options) => {
    downloads++;
    assert.equal(target, url);
    assert.equal(options.redirect, 'error');
    return response;
  });
  await Promise.all([load(url), load(url)]);
  assert.equal(downloads, 1);
  assert.equal(await offline(url), 'test');
  fs.writeFileSync(path.join(dir, manifest.get(url) + '.js'), 'wrong');
  await assert.rejects(offline(url), /network request/);
});

test('visuals: validate source, opaque origin, generation, payloads, rate and revocation', () => {
  const frame = {}, generation = 'current', accepted = [];
  let now = 0;
  const channel = receiver(frame, generation, (...pair) => accepted.push(pair), () => now);
  const send = (type, value, patch = {}) => channel.receive({ source: frame, origin: 'null', data: { type, value, generation }, ...patch });
  send('height', 10, { source: {} });
  send('height', 10, { origin: 'https://example.org' });
  send('height', 10, { data: { type: 'height', value: 10, generation: 'old' } });
  send('height', Infinity);
  send('draft', 'x'.repeat(2001));
  send('link', 'file:///private');
  send('link', 'javascript:void 0');
  send('send', 'ignored');
  assert.deepEqual(accepted, []);
  send('height', 9999);
  send('draft', 'suggestion');
  send('link', 'https://example.org/');
  send('error', 'error text');
  assert.deepEqual(accepted, [['height', 600], ['draft', 'suggestion'], ['link', 'https://example.org/'], ['error', 'error text']]);
  for (let i = 0; i < 100; i++) send('height', 100);
  assert.ok(accepted.length <= 40);
  now += 1000;
  send('height', 250);
  channel.revoke();
  send('height', 256);
  assert.deepEqual(accepted.at(-1), ['height', 250]);
});
