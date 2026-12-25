const http = require('node:http');
const crypto = require('node:crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport, getDefaultEnvironment } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { UnauthorizedError } = require('@modelcontextprotocol/sdk/client/auth.js');
const { searchPath } = require('./providers/cli');

const CALLBACK_PORT = 33418;
const REDIRECT = `http://127.0.0.1:${CALLBACK_PORT}/callback`;
// What a connector runs or calls. A remembered "Always allow" is bound to this, so an edit that points the connector
// somewhere else asks again.
const revision = server => crypto.createHash('sha256').update(JSON.stringify([server.transport, server.command || '', server.args || [], server.url || ''])).digest('hex').slice(0, 16);
const slug = text => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'server';

// OpenMarket's setup link is documentation, not a Streamable HTTP endpoint.
function serverUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin === 'https://mcp.openmarket.xyz' && url.pathname === '/llms.txt') return 'https://mcp.openmarket.xyz/';
  } catch {}
  return value;
}

// Plain http sends keys, tokens, and conversations as clear text. It is allowed to this Mac and to the local network
// (for example Ollama or LM Studio on another computer); a server on the internet needs https.
function checkTransport(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter an http or https URL.'); }
  if (url.protocol === 'https:') return;
  if (url.protocol !== 'http:') throw new Error('Enter an http or https URL.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const local = host === 'localhost' || host === '::1' || host.endsWith('.local') || (!host.includes('.') && !host.includes(':'))
    || /^(127|10)\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^169\.254\./.test(host)
    || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host);
  if (!local) throw new Error(`Use https for ${url.host}. Plain http is allowed only for this Mac and the local network.`);
}

// Fetch for one remote server. The headers the user set for a connector (often a key) go only to that connector's own
// origin: sign-in also calls an authorization server, whose address the connector itself supplies. The SDK follows its own
// redirects for messages; here a GET may follow a redirect, and other requests stop at it.
function scopedFetch(server) {
  const origin = new URL(server.url).origin;
  const own = new Map(Object.entries(server.headers || {}).map(([name, value]) => [name.toLowerCase(), String(value)]));
  const send = (url, init) => {
    const headers = new Headers(init.headers);
    if (url.origin !== origin) for (const [name, value] of own) if (headers.get(name) === value.trim()) headers.delete(name);
    return fetch(url, { ...init, headers });
  };
  return async (target, init = {}) => {
    let url = new URL(target);
    if (init.redirect === 'manual' || init.redirect === 'error') return send(url, init);
    const follow = (init.method || 'GET').toUpperCase() === 'GET';
    for (let hops = 0; ; hops++) {
      const response = await send(url, { ...init, redirect: 'manual' });
      const location = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('location');
      if (!location || !follow) return response;
      if (hops === 5) throw new Error(`Too many redirects from ${new URL(target).host}.`);
      await response.body?.cancel();
      url = new URL(location, url);
      checkTransport(url);
    }
  };
}

// OAuth state for one remote server, kept in the encrypted secrets file.
class OAuthProvider {
  constructor(secrets, id) { this.secrets = secrets; this.key = `mcp-oauth:${id}`; this.interactive = false; this.pendingUrl = null; }
  get redirectUrl() { return REDIRECT; }
  get clientMetadata() { return { client_name: 'Orchestaff', redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; }
  read() { return this.secrets.get(this.key) || {}; }
  write(patch) { this.secrets.set(this.key, { ...this.read(), ...patch }); }
  clientInformation() { return this.read().client; }
  saveClientInformation(client) { this.write({ client }); }
  tokens() { return this.read().tokens; }
  saveTokens(tokens) { this.write({ tokens }); }
  saveCodeVerifier(verifier) { this.write({ verifier }); }
  codeVerifier() { return this.read().verifier; }
  // Background connects never open a browser; only an explicit "Connect" click does.
  redirectToAuthorization(url) { this.pendingUrl = url; }
  // A random value per sign-in. The callback accepts only a request that carries it, so another page or process that
  // calls the callback port cannot end or answer the sign-in.
  state() { this.expectedState = crypto.randomBytes(16).toString('hex'); return this.expectedState; }
}

const CALLBACK_HEADERS = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" };

class Mcp {
  constructor({ store, secrets, openExternal, onChange }) {
    Object.assign(this, { store, secrets, openExternal, onChange });
    this.live = new Map(); // id -> { client, transport, tools }
    this.status = new Map(); // id -> { state, error, toolCount }
    let corrected = false;
    for (const server of store.data.mcpServers) {
      if (server.transport !== 'http') continue;
      const url = serverUrl(server.url);
      if (url !== server.url) { server.url = url; corrected = true; }
    }
    if (corrected) store.save();
  }
  config(id) {
    const server = this.store.data.mcpServers.find(s => s.id === id);
    if (!server) throw new Error('MCP server not found.');
    return { ...server, ...(this.secrets.get(`mcp:${id}`) || {}) };
  }
  enabledConfigs() { return this.store.data.mcpServers.filter(s => s.enabled).map(s => this.config(s.id)); }
  // CLIs run headlessly, so they cannot complete their own MCP sign-in prompts. Reuse the sign-in the user approved
  // in Orchestaff. Credentials go only to the CLI (a private temporary file, the environment, or stdin), never to argv or the renderer.
  // signIn(server) asks the user and resolves true to open the browser sign-in; onSkip(server, reason) reports a connector left out.
  async cliConfigs({ signIn, onSkip } = {}) {
    const configs = [];
    for (const server of this.enabledConfigs()) {
      if (!server.oauth || server.transport === 'stdio') { configs.push(server); continue; }
      try {
        await this.ready(server, signIn);
        const tokens = new OAuthProvider(this.secrets, server.id).tokens();
        if (!tokens?.access_token || (tokens.token_type && tokens.token_type.toLowerCase() !== 'bearer')) throw new Error('no usable sign-in');
        const headers = Object.fromEntries(Object.entries(server.headers || {}).filter(([key]) => key.toLowerCase() !== 'authorization'));
        configs.push({ ...server, oauth: false, headers: { ...headers, Authorization: `Bearer ${tokens.access_token}` } });
      } catch (error) { onSkip?.(server, error.message); }
    }
    return configs;
  }
  // Connects one server and makes one request, which lets the SDK refresh an expired access token.
  // When the server needs a sign-in, signIn decides whether to run the browser sign-in now.
  async ready(server, signIn) {
    try {
      const entry = await this.connect(server.id);
      await entry.client.listTools();
      return entry;
    } catch (error) {
      if (!server.oauth || !(error instanceof UnauthorizedError)) throw error;
      await this.disconnect(server.id);
      if (!signIn || !await signIn(server)) throw new Error('sign-in skipped');
      return this.authorize(server.id);
    }
  }
  setStatus(id, value) { this.status.set(id, value); this.onChange(); }
  statuses() { return Object.fromEntries(this.status); }

  transport(server, provider) {
    if (server.transport === 'stdio') {
      return new StdioClientTransport({ command: server.command, args: server.args || [], env: { ...getDefaultEnvironment(), PATH: searchPath().join(':'), ...(server.env || {}) }, stderr: 'ignore' });
    }
    checkTransport(server.url);
    return new StreamableHTTPClientTransport(new URL(server.url), { fetch: scopedFetch(server), requestInit: { headers: server.headers || {} }, ...(provider ? { authProvider: provider } : {}) });
  }
  async connect(id) {
    if (this.live.has(id)) return this.live.get(id);
    const server = this.config(id);
    const provider = server.oauth ? new OAuthProvider(this.secrets, id) : null;
    const client = new Client({ name: 'orin', version: '1.0.0' });
    const transport = this.transport(server, provider);
    this.setStatus(id, { state: 'connecting' });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      const entry = { client, transport, tools, name: server.name };
      this.live.set(id, entry);
      client.onclose = () => { this.live.delete(id); this.setStatus(id, { state: 'disconnected' }); };
      this.setStatus(id, { state: 'connected', toolCount: tools.length });
      return entry;
    } catch (error) {
      await client.close().catch(() => {});
      const needsAuth = error instanceof UnauthorizedError;
      this.setStatus(id, { state: needsAuth ? 'needs-auth' : 'error', error: needsAuth ? 'Sign in to connect.' : error.message });
      throw error;
    }
  }
  async disconnect(id) {
    const entry = this.live.get(id);
    this.live.delete(id);
    this.status.delete(id);
    if (entry) await entry.client.close().catch(() => {});
    this.onChange();
  }
  async reconnect(id) { await this.disconnect(id); return this.connect(id); }

  // Runs the browser sign-in for an OAuth server, then connects.
  async authorize(id) {
    const server = this.config(id);
    if (!server.oauth) return this.reconnect(id);
    await this.disconnect(id);
    const provider = new OAuthProvider(this.secrets, id);
    const transport = this.transport(server, provider);
    let listener, timeout, bound, bindError = null;
    const listening = new Promise(resolve => { bound = resolve; });
    const code = new Promise((resolve, reject) => {
      listener = http.createServer((req, res) => {
        const url = new URL(req.url, REDIRECT);
        if (req.method !== 'GET' || url.pathname !== '/callback') { res.writeHead(404, CALLBACK_HEADERS).end(); return; }
        // A request without this sign-in's state is ignored, and the sign-in keeps waiting for the real one.
        const state = url.searchParams.get('state') || '';
        const expected = provider.expectedState || '';
        if (!expected || state.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(expected))) { res.writeHead(400, CALLBACK_HEADERS).end(); return; }
        provider.expectedState = null;
        const value = url.searchParams.get('code');
        res.writeHead(200, CALLBACK_HEADERS).end(`<body style="font:15px -apple-system;padding:40px">${value ? 'Orchestaff is connected. You can close this tab.' : 'Sign-in failed. Return to Orchestaff and try again.'}</body>`);
        listener.close();
        value ? resolve(value) : reject(new Error(url.searchParams.get('error_description') || 'Sign-in was cancelled.'));
      });
      listener.on('error', error => { bindError = error; bound(); reject(error); });
      listener.listen(CALLBACK_PORT, '127.0.0.1', bound);
      timeout = setTimeout(() => { listener.close(); reject(new Error('Sign-in timed out.')); }, 5 * 60 * 1000);
      timeout.unref();
    });
    code.catch(() => {});
    const client = new Client({ name: 'orin', version: '1.0.0' });
    try {
      try {
        await client.connect(transport);
      } catch (error) {
        if (!(error instanceof UnauthorizedError) || !provider.pendingUrl) throw error;
        this.setStatus(id, { state: 'authorizing' });
        // The connector supplies this address. Only a web page may open: file: or an app's own scheme could start a program.
        checkTransport(provider.pendingUrl);
        // The browser opens only after the callback port is bound; a busy port fails the sign-in here.
        await listening;
        if (bindError) throw bindError;
        await this.openExternal(provider.pendingUrl.toString());
        await transport.finishAuth(await code);
      }
    } finally {
      clearTimeout(timeout);
      listener?.close();
      await client.close().catch(() => {});
    }
    return this.connect(id);
  }

  // Tools from every enabled server, named server__tool so model tool names stay unique and valid.
  async tools({ signIn, onSkip } = {}) {
    const result = [], names = new Set();
    for (const server of this.store.data.mcpServers.filter(s => s.enabled)) {
      let entry;
      try { entry = this.live.get(server.id) || await this.ready(this.config(server.id), signIn); } catch (error) { onSkip?.(server, error.message); continue; }
      for (const tool of entry.tools) {
        const qualified = `${slug(server.name)}__${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
        // Two tools with one model name would be ambiguous: the model could call one while the user approves the other.
        if (names.has(qualified)) { onSkip?.(server, `its tool ${tool.name} has the same name as another connector's tool`); continue; }
        names.add(qualified);
        result.push({ qualified, serverId: server.id, revision: revision(server), server: server.name, name: tool.name, description: tool.description || '', inputSchema: tool.inputSchema || { type: 'object', properties: {} } });
      }
    }
    return result;
  }
  async call(tool, args) {
    const entry = await this.connect(tool.serverId);
    const result = await entry.client.callTool({ name: tool.name, arguments: args || {} });
    const output = (result.content || []).map(c => (c.type === 'text' ? c.text : c.type === 'resource' ? c.resource?.text ?? `[resource ${c.resource?.uri}]` : `[${c.type}]`)).join('\n');
    return { output: output || JSON.stringify(result.structuredContent ?? ''), isError: !!result.isError };
  }
  async closeAll() { await Promise.all([...this.live.keys()].map(id => this.disconnect(id))); }
}

module.exports = { Mcp, REDIRECT, serverUrl, revision, checkTransport };
