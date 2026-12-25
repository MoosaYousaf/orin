// Read-only public market listings. API keys stay in Runner; this module returns only public model metadata.
const ROUTER_URL = 'https://openrouter.ai/api/v1/models';
const SIX_HOURS = 6 * 60 * 60 * 1000;
const PROVIDER_PRESETS = { anthropic: ['anthropic', 'claude-code'], openai: ['openai', 'codex'], google: ['google', 'antigravity'], deepseek: ['deepseek'], mistral: ['mistral'], xai: ['xai'], groq: ['groq'] };
const MAX_BODY = 16 * 1024 * 1024;
const validNumber = value => value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;

async function readCatalog(response) {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_BODY) throw new Error('OpenRouter catalog exceeds 16 MB.');
    return JSON.parse(text);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('OpenRouter catalog exceeds 16 MB.');
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function catalogRows(providers, connections, modelsOf = () => []) {
  return Object.entries(providers || {}).flatMap(([provider, models]) => (models || []).map(model => {
    const ready = connections.filter(c => c.ready && PROVIDER_PRESETS[provider]?.includes(c.preset));
    const connection = ready.find(c => c.route === 'key') || ready.find(c => c.route === 'subscription' && modelsOf(c.id).some(m => m.id === model.id));
    return { key: `catalog:${provider}:${model.id}`, source: 'models.dev', provider, id: model.id, name: model.name,
      input: model.input, output: model.output, context: model.context, release: model.release,
      openWeights: model.openWeights === true, connectionId: connection?.id || null,
      route: connection?.route || null, via: connection?.name || 'Provider API key' };
  }));
}

function routerRows(data, connections) {
  const connection = connections.find(c => c.preset === 'openrouter' && c.ready);
  return (Array.isArray(data?.data) ? data.data : []).filter(m => typeof m?.id === 'string' && m.id.length <= 200).map(m => ({
    key: `openrouter:${m.id}`, source: 'OpenRouter', provider: m.id.split('/')[0], id: m.id,
    name: typeof m.name === 'string' ? m.name.slice(0, 200) : m.id,
    input: validNumber(m.pricing?.prompt) == null ? null : validNumber(m.pricing.prompt) * 1e6,
    output: validNumber(m.pricing?.completion) == null ? null : validNumber(m.pricing.completion) * 1e6,
    context: validNumber(m.context_length), release: Number.isFinite(m.created) ? new Date(m.created * 1000).toISOString().slice(0, 10) : '',
    openWeights: m.is_open_weight === true, connectionId: connection?.id || null,
    route: connection ? 'key' : null, via: 'OpenRouter API key'
  }));
}

class Market {
  // fixture: a fixed list for smoke runs; main passes it only when the app is not packaged.
  constructor({ catalog, connections, modelsOf, fetch = globalThis.fetch, fixture = null }) {
    Object.assign(this, { catalog, connections, modelsOf, fetch, fixture });
    this.router = [];
    this.routerAt = 0;
  }
  async list(force = false) {
    if (this.fixture) return JSON.parse(this.fixture);
    // The models.dev catalog is shared with the model menu. Old seven-provider caches upgrade on first open.
    await this.catalog.refresh({ force: force || Object.keys(this.catalog.data.providers).length <= 7 }).catch(() => {});
    if (force || !this.routerAt || Date.now() - this.routerAt > SIX_HOURS) {
      try {
        const response = await this.fetch(ROUTER_URL, { headers: { 'User-Agent': 'Orchestaff' }, signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw new Error(`OpenRouter HTTP ${response.status}`);
        this.router = await readCatalog(response);
        this.routerAt = Date.now();
        this.routerError = '';
      } catch (error) {
        if (!this.routerAt) this.routerError = error.message;
      }
    }
    const connections = this.connections();
    return { at: Date.now(), models: [...catalogRows(this.catalog.data.providers, connections, this.modelsOf), ...routerRows(this.router, connections)],
      warning: this.routerError || '' };
  }
}

module.exports = { Market, catalogRows, routerRows };
