// Real app with disposable conversation data. Pass --http to exercise a dev origin.
require('./quiet.cjs');
const { app, BrowserWindow, shell, session, dialog } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-visual-smoke-'));
process.env.ORIN_USER_DATA = root;
const dev = process.argv.includes('--http');
const cache = process.env.ORIN_VISUAL_TEST_CACHE;
const { manifest } = require('../electron/visuals');
if (cache) {
  const dir = path.join(root, 'VisualLibraries');
  fs.mkdirSync(dir);
  for (const hash of manifest.values()) fs.copyFileSync(path.join(cache, hash + '.js'), path.join(dir, hash + '.js'));
  const original = global.fetch;
  global.fetch = (url, opts) => {
    if (manifest.has(url)) throw new Error('Offline cache test forbids CDN requests.');
    return original(url, opts);
  };
}
const requests = [];
const server = http.createServer((req, res) => {
  if (!['::1', '::ffff:127.0.0.1', '127.0.0.1'].includes(req.socket.remoteAddress)) return res.writeHead(403).end();
  if (req.url.startsWith('/probe')) requests.push(req.url);
  const file = /^\/assets\/[\w.-]+$/.test(req.url) || req.url === '/index.html'
    ? path.join(__dirname, '../dist/renderer', req.url) : null;
  if (!dev || !file || !fs.existsSync(file)) return res.writeHead(404).end();
  res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
  res.end(fs.readFileSync(file));
});
// The listener must exist synchronously before the Electron ready event.
server.listen(0);
const origin = 'http://127.0.0.1:' + server.address().port;
if (dev) process.env.VITE_DEV_SERVER_URL = origin + '/index.html';
else delete process.env.VITE_DEV_SERVER_URL;
const probe = origin + '/probe';
const libraries = cache ? [...manifest.keys()].map(url => `<script src="${url}"></script>`).join('') : '';
const html = libraries + `<input type="range" id="slider" value="5"><output id="result"></output>
<script>
const slider = document.getElementById('slider');
const show = () => document.getElementById('result').textContent = slider.value * 3;
slider.oninput = show;
show();
fetch('${probe}').catch(() => {});
new Image().src = '${probe}/pixel';
window.open('${probe}/popup');
sendPrompt('draft only');
</script>`;
const text = '```html visual "Slider"\n' + html + '\n```';
const png = path.join(root, 'visual.png');
dialog.showSaveDialog = async () => ({ canceled: false, filePath: png });
fs.writeFileSync(path.join(root, 'sample.js'), 'first\nsecond\nthird');
const references = '## Details\n\n[Jump](#details) [Web](https://example.org/) \x60sample.js:2\x60 sample.js#L3\n\n';
const snippet = '\n\n\x60\x60\x60html\n<script>Promise.reject(Error("snippet failure"))</script>\n\x60\x60\x60';
const thread = { id: 'demo', title: 'Visual test', workspaceId: 'workspace', connectionId: 'claude-code', model: '', mode: 'auto',
  createdAt: Date.now(), updatedAt: Date.now(), messages: [{ id: 'reply', at: Date.now(), role: 'assistant', parts: [{ type: 'text', text: references + text + snippet + '\n\n\x60\x60\x60html artifact demo "Detached"\n<output>Detached</output>\n\x60\x60\x60' }] }] };
fs.writeFileSync(path.join(root, 'orin-data.json'), JSON.stringify({ version: 2, threads: [thread], workspaces: [{ id: 'workspace', name: 'Demo', path: root }], preferences: {}, connections: [], mcpServers: [], modelCache: {} }));
let launches = 0, downloads = 0;
shell.openExternal = async () => { launches++; };
require('../electron/main');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function run() {
  await app.whenReady();
  for (let i = 0; i < 100 && !BrowserWindow.getAllWindows().length; i++) await sleep(100);
  const wc = BrowserWindow.getAllWindows()[0].webContents;
  session.defaultSession.on('will-download', e => { downloads++; e.preventDefault(); });
  const host = code => wc.executeJavaScript(code);
  for (let i = 0; i < 80 && !await host('!!document.querySelector(".thread-row")'); i++) await sleep(100);
  await host('document.querySelector(".thread-row").click()');
  let frame;
  for (let i = 0; i < 120; i++) {
    await sleep(100);
    frame = wc.mainFrame.frames.find(f => f.url.startsWith('orin-visual:'));
    if (frame && await frame.executeJavaScript('!!document.getElementById("result")')) break;
    const problem = await host('document.querySelector(".visual-fallback [role=alert]")?.textContent');
    if (problem) throw new Error(problem);
  }
  assert.ok(frame, 'preview frame missing');
  const inside = code => frame.executeJavaScript(code);
  if (cache) assert.equal(await inside('[Chart.version, d3.version].join()'), '4.4.9,7.9.0');
  assert.equal(await inside('document.querySelector("output").textContent'), '15');
  assert.equal(await inside('slider.value = 17; slider.dispatchEvent(new Event("input")); document.querySelector("output").textContent'), '51');
  assert.equal(await inside('[origin, typeof require, typeof process, typeof window.orin, typeof RTCPeerConnection].join()'), 'null,undefined,undefined,undefined,undefined');
  assert.equal(await inside('try { parent.document.title; false } catch { true }'), true);
  assert.equal(await inside('try { localStorage.length; false } catch { true }'), true);
  await sleep(200);
  assert.equal(await host('document.querySelector(".composer textarea").value'), '');
  assert.equal(await host('document.querySelector(".visual-proposal")?.textContent.includes("draft only")'), true);
  assert.equal(await host('document.querySelector(".visual-frame").sandbox.value'), 'allow-scripts');
  assert.equal(await host('document.querySelector(".visual-frame").style.visibility'), 'visible');
  const until = async (code) => {
    for (let i = 0; i < 60; i++) { if (await host(code)) return; await sleep(80); }
    throw Error('Timed out waiting for ' + code + ' · ' + await host('document.querySelector(".toast")?.textContent'));
  };
  const click = async expression => {
    if (!wc.isFocused()) {
      app.focus({ steal: true });
      BrowserWindow.fromWebContents(wc).focus();
      wc.focus();
    }
    await host('(' + expression + ').scrollIntoView({block:"center",behavior:"instant"})');
    await until('(() => {const el = (' + expression + '); const r = el.getBoundingClientRect(); return document.hasFocus() && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()');
    await sleep(100);
    const point = await host('(() => {const r = (' + expression + ').getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()');
    for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
    await sleep(120);
  };
  const button = label => '[...document.querySelectorAll(".inline-visual button")].find(b => b.textContent === ' + JSON.stringify(label) + ')';
  await host('document.querySelector("[aria-label=\\"Pane layout\\"]").click()');
  await until('!!document.querySelector("[aria-label=\\"2 side by side\\"]")');
  await host('document.querySelector("[aria-label=\\"2 side by side\\"]").click()');
  await until('document.querySelectorAll(".composer textarea").length === 2');
  for (const [i, value] of ['existing', 'other'].entries()) {
    await host('(() => {const el=document.querySelectorAll(".composer textarea")[' + i + ']; el.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(el,"' + value + '"); el.dispatchEvent(new Event("input",{bubbles:true}))})()');
  }
  await host('(' + button('Add to draft') + ').click()');
  const drafts = '[...document.querySelectorAll(".composer textarea")].map(el=>el.value)';
  assert.deepEqual(await host(drafts), ['existing', 'other']);
  await click(button('Add to draft'));
  await until('!document.querySelector(".visual-proposal")');
  assert.deepEqual(await host(drafts), ['existing\n\ndraft only', 'other']);
  await click(button('Code'));
  await click(button('Preview'));
  assert.equal(await inside('slider.value'), '17');
  // Drag from the actual separator into the live frame, where pointer
  // capture must continue to deliver events to the host.
  await host('document.querySelector(".inline-visual iframe").scrollIntoView({block:"center",behavior:"instant"})');
  await sleep(150);
  const drag = await host('(() => {const b=document.querySelector(".pane-divider").getBoundingClientRect(), f=document.querySelector(".inline-visual iframe").getBoundingClientRect(); const x=Math.round(b.left+3), y=Math.round(f.top+f.height/2); return {x,y,over:document.elementFromPoint(x-90,y)?.matches(".visual-frame")}})()');
  assert.ok(drag.over, 'the drag endpoint must be over the visual');
  const pointer = (type, dx) => wc.sendInputEvent({ type, x: drag.x + dx, y: drag.y, button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] });
  pointer('mouseDown', 0);
  pointer('mouseMove', -90);
  pointer('mouseUp', -90);
  await until('Math.abs(document.querySelector(".pane-divider").getBoundingClientRect().left + 3 - ' + (drag.x - 90) + ') < 4 && !document.body.classList.contains("resizing")');
  assert.equal(await inside('slider.value'), '17');
  wc.send('run-state', { threadId: 'demo', running: true, startedAt: Date.now() });
  for (const text of ['Working', 'Working on the chart']) {
    wc.send('run-update', { threadId: 'demo', parts: [{ type: 'text', text }] });
    await until('document.querySelector(".msg.live")?.textContent.includes(' + JSON.stringify(text) + ')');
    assert.deepEqual(await host(drafts), ['existing\n\ndraft only', 'other']);
    assert.equal(await inside('slider.value'), '17');
  }
  wc.send('run-state', { threadId: 'demo', running: false });
  await until('!document.querySelector(".msg.live")');
  await click(button('Save PNG'));
  for (let i = 0; i < 50 && !fs.existsSync(png); i++) await sleep(100);
  assert.equal(fs.readFileSync(png).subarray(1,4).toString(), 'PNG');
  await click('document.querySelector(".msg a code")');
  await until('document.querySelector(".viewer-text mark")?.textContent === "second"');
  await host('document.querySelector(".viewer [aria-label=Close]").click()');
  await click('document.querySelector(".msg a[href^=https]")');
  assert.equal(launches, 1);
  launches = 0;
  await inside("parent.postMessage({generation: window.name, type:'link', value:'https://example.org/proposal'}, '*')");
  await until('document.querySelector(".visual-proposal")?.textContent.includes("example.org/proposal")');
  assert.equal(launches, 0);
  await click(button('Open in browser'));
  assert.equal(launches, 1);
  launches = 0;
  await click('document.querySelector(".code-block [aria-pressed]")');
  await until('document.querySelector(".code-block .visual-fallback")?.textContent.includes("snippet failure")');
  assert.deepEqual(await host(drafts), ['existing\n\ndraft only', 'other']);
  await click('[...document.querySelectorAll(".code-block button")].find(b=>b.textContent==="Fix with AI")');
  const afterFix = await host(drafts);
  assert.ok(afterFix[0].startsWith('existing\n\ndraft only\n\nPlease fix') && afterFix[0].includes('snippet failure'));
  assert.equal(afterFix[1], 'other');
  assert.equal(await host('document.querySelectorAll(".msg.user").length'), 0);
  await host('document.querySelector(".artifact-pill").click()');
  await until('!!document.querySelector(".artifact-panel .visual-frame")');
  await host('[...document.querySelectorAll(".artifact-panel button")].find(b=>b.textContent==="Open separately").click()');
  let detached;
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    detached = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#artifact-preview'));
    if (detached?.webContents.mainFrame.frames.some(f => f.url.startsWith('orin-visual:'))) break;
  }
  const child = detached?.webContents.mainFrame.frames.find(f => f.url.startsWith('orin-visual:'));
  assert.ok(child, 'detached visual frame missing');
  assert.equal(await child.executeJavaScript('document.querySelector("output").textContent + " " + typeof window.orin'), 'Detached undefined');
  detached.close();
  await host('document.querySelector(".artifact-panel .icon-btn").click()');
  await inside(`const dl = document.createElement('a'); dl.href='data:text/plain,test'; dl.download='test'; dl.click();
    const child=document.createElement('iframe'); child.src='${probe}/child'; document.body.append(child);
    location.href='${probe}/navigation'; void 0`);
  await sleep(500);
  // Chromium can commit an error document for a CSP rejection.
  const fallback = await host('!!document.querySelector(".inline-visual .visual-fallback .artifact-source")');
  assert.ok(fallback || (!frame.isDestroyed() && frame.url.startsWith('orin-visual:')), 'unexpected navigation');
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.equal(launches, 0);
  assert.equal(downloads, 0);
  assert.deepEqual(requests, []);
  console.log('Visual smoke passed', dev ? 'HTTP' : 'file', cache ? 'offline libraries' : '');
}
run().then(() => app.exit(0), e => { console.error(e); app.exit(1); }).finally(() => server.close());
