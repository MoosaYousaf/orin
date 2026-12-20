const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const scheme = 'orin-visual';
const manifest = new Map([
  ['https://cdn.jsdelivr.net/npm/chart.js@4.4.9/dist/chart.umd.js', 'de315773454b6076b63990bfa05ce5155a37f71992c87d7bb5f9a2ea698697ef'],
  ['https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js', 'f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539']
]);
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), payment=(), clipboard-read=(), clipboard-write=(), fullscreen=()',
  'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'"
};

function libraries(directory, get = fetch) {
  const jobs = new Map();
  async function load(url, hash) {
    const file = path.join(directory, hash + '.js');
    const cached = await fs.readFile(file).catch(() => null);
    if (cached && digest(cached) === hash) return cached.toString();
    const res = await get(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000) });
    if (!res.ok || res.redirected || res.url !== url) throw new Error('Preview library unavailable.');
    const chunks = [];
    let length = 0;
    for await (const chunk of res.body) {
      length += chunk.length;
      if (length > 1024 * 1024) throw new Error('Preview library too large.');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (digest(bytes) !== hash) throw new Error('Preview library verification failed.');
    await fs.mkdir(directory, { recursive: true });
    const tmp = file + '.' + crypto.randomUUID();
    try {
      await fs.writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, file);
    } finally { await fs.rm(tmp, { force: true }); }
    return bytes.toString();
  }
  return url => {
    const hash = manifest.get(url);
    if (!hash) throw new Error('Only pinned Chart.js and D3 scripts are available.');
    if (!jobs.has(hash)) jobs.set(hash, load(url, hash).finally(() => jobs.delete(hash)));
    return jobs.get(hash);
  };
}

// This function runs inside the opaque frame, before any generated markup.
function bootstrap(generation, encoded) {
  const send = (type, value) => parent.postMessage({ generation, type, value }, '*');
  const fail = value => send('error', String(value || 'Preview failed').slice(0, 2000));
  if (window === parent || self.origin !== 'null' || window.orin || window.require || window.process) return fail('Preview isolation unavailable.');
  // WebRTC is not covered by connect-src. Remove its entry points before
  // evaluating any scripts. The response policy also prohibits child realms.
  for (const key of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCIceGatherer', 'WebTransport']) {
    Object.defineProperty(window, key, { value: undefined, configurable: false, writable: false });
  }
  window.addEventListener('error', event => fail(event.message));
  window.addEventListener('unhandledrejection', event => fail(event.reason?.message || event.reason));
  window.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href');
    if (href.startsWith('#')) {
      try { document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView(); } catch {}
    } else if (event.isTrusted) send('link', href);
  }, true);
  window.sendPrompt = value => send('draft', value);
  window.addEventListener('DOMContentLoaded', () => {
    const measure = () => send('height', Math.max(1, Math.ceil(document.body?.getBoundingClientRect().bottom || 1)));
    measure();
    if (document.body) new ResizeObserver(measure).observe(document.body);
  }, { once: true });
  const markup = new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
  document.write(markup);
}

async function documentFor(source, generation, load) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > 1536 * 1024) throw new Error('Preview exceeds 1.5 MB.');
  // This substitution is a convenience, never the security boundary. All
  // remaining remote markup is subject to the response CSP and request filter.
  const tags = /<script\s+src\s*=\s*(["'])([^"'<>]+)\1\s*>\s*<\/script\s*>/gi;
  const urls = new Set(Array.from(source.matchAll(tags), match => match[2]));
  for (const url of urls) if (!manifest.has(url)) throw new Error('Unsupported script. Use pinned Chart.js or D3.');
  const scripts = [];
  for (const url of urls) {
    const js = await load(url);
    scripts.push('<script>' + js.replace(/<\/script/gi, '<\\/script') + '</script>');
  }
  const encoded = Buffer.from(scripts.join('') + source.replace(tags, '')).toString('base64');
  return `<!doctype html><meta charset="utf-8"><script>(${bootstrap.toString()})(${JSON.stringify(generation)},"${encoded}")</script>`;
}

function installVisuals(ses, directory) {
  const load = libraries(directory);
  const pending = new Map();
  const protectedFrames = new Set();
  const key = (owner, frame) => owner + '/' + frame.frameTreeNodeId;
  function protectedFrame(id, frame) {
    for (let f = frame; f; f = f.parent) {
      if (protectedFrames.has(key(id, f)) || f.url.startsWith(scheme + ':')) return true;
    }
    return false;
  }
  function revoke(owner, url) {
    const entry = pending.get(url);
    if (entry?.owner !== owner) return;
    clearTimeout(entry.timer);
    pending.delete(url);
  }
  function attach(wc) {
    const id = wc.id;
    wc.on('will-frame-navigate', event => {
      try {
        if (protectedFrame(id, event.initiator) || protectedFrame(id, event.frame)) event.preventDefault();
      } catch { event.preventDefault(); }
    });
    wc.once('destroyed', () => {
      for (const url of pending.keys()) revoke(id, url);
      for (const frame of protectedFrames) if (frame.startsWith(id + '/')) protectedFrames.delete(frame);
    });
  }
  // Electron's protocol handler does not identify the sender. Authorize the
  // exact initial subframe request here, then consume the ticket in handle().
  ses.webRequest.onBeforeRequest((d, callback) => {
    let cancel = true;
    try {
      const frame = d.frame;
      if (d.url.startsWith(scheme + ':')) {
        const entry = pending.get(d.url);
        if (entry && !entry.approved && entry.owner === d.webContentsId && d.method === 'GET' &&
            d.resourceType === 'subFrame' && frame?.frameTreeNodeId === entry.node &&
            frame.parent === d.webContents.mainFrame && frame.name === entry.generation) {
          entry.approved = true;
          protectedFrames.add(key(entry.owner, frame));
          cancel = false;
        }
      } else {
        cancel = protectedFrame(d.webContentsId, frame);
      }
    } catch { /* Detached frames fail closed. */ }
    callback({ cancel });
  });
  ses.protocol.handle(scheme, request => {
    const entry = pending.get(request.url);
    if (request.method !== 'GET' || !entry?.approved) return new Response(null, { status: 403 });
    revoke(entry.owner, request.url);
    return new Response(entry.html, { headers });
  });
  async function issue(wc, generation, source) {
    if (typeof generation !== 'string' || !/^[a-f0-9-]{36}$/.test(generation)) throw new Error('Invalid preview generation.');
    const live = new Set(wc.mainFrame.frames.map(f => key(wc.id, f)));
    for (const id of protectedFrames) if (id.startsWith(wc.id + '/') && !live.has(id)) protectedFrames.delete(id);
    const find = () => wc.mainFrame.frames.find(f => f.name === generation && (!f.url || f.url === 'about:blank'));
    const frame = find();
    if (!frame) throw new Error('Preview frame unavailable.');
    const node = frame.frameTreeNodeId;
    const html = await documentFor(source, generation, load);
    if (wc.isDestroyed() || find()?.frameTreeNodeId !== node) throw new Error('Preview expired.');
    const url = scheme + '://' + crypto.randomBytes(24).toString('hex') + '/index.html';
    const owner = wc.id;
    const timer = setTimeout(() => revoke(owner, url), 15000);
    timer.unref();
    pending.set(url, { owner, node, html, generation, timer });
    return url;
  }
  return { attach, issue, revoke };
}

module.exports = { scheme, installVisuals, documentFor, libraries, headers, manifest };
