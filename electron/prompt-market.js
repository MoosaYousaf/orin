// The community prompt market on GitHub, with no server of Orin's own. A prompt is an open issue in the Orin
// repository with the label "prompt". Only a maintainer can add a label, so a published prompt shows only after
// review. Likes are 👍 reactions. Reading uses the public GitHub API (no sign-in); like and publish go through the
// GitHub CLI (gh) with the user's own sign-in, so Orin stores no GitHub token.
const REPO = 'MoosaYousaf/orin';
const LABEL = 'prompt';
const MARKER = '<!-- orin-prompt -->';
const CACHE_MS = 10 * 60 * 1000;
const MAX_TEXT = 50000;

// The prompt text of an issue body: the first fenced block after the marker, or else the whole body.
function promptOf(body) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const after = text.includes(MARKER) ? text.slice(text.indexOf(MARKER) + MARKER.length) : text;
  const open = after.match(/^(`{3,}|~{3,})[^\n]*\n/m);
  if (open) {
    const start = open.index + open[0].length;
    const close = after.indexOf(`\n${open[1]}`, start - 1);
    if (close >= start - 1) return after.slice(start, close).trim();
  }
  return after.trim();
}
// An issue body that keeps the prompt exact: its fence is longer than any run of backticks in the prompt.
function bodyOf(prompt) {
  const longest = Math.max(0, ...(String(prompt).match(/`+/g) || []).map(run => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${MARKER}\n${fence}text\n${prompt}\n${fence}\n\nPublished from Orin. A maintainer adds the "${LABEL}" label after review; then it shows in every Orin prompt library.`;
}

class PromptMarket {
  // run(args, { input }) runs gh and resolves to its output. base is the GitHub API address, or a function that
  // returns it (a fake server in tests and smoke runs).
  constructor({ run, fetch = globalThis.fetch, repo = REPO, base = 'https://api.github.com' }) {
    Object.assign(this, { run, fetch, repo, base });
    this.cache = null; // { at, items }
  }

  // Open prompt issues, most liked first. A failed read returns the last good list with an error, or throws.
  async list({ refresh = false } = {}) {
    if (!refresh && this.cache && Date.now() - this.cache.at < CACHE_MS) return { items: this.cache.items };
    try {
      const base = typeof this.base === 'function' ? this.base() : this.base;
      const response = await this.fetch(`${base}/repos/${this.repo}/issues?labels=${LABEL}&state=open&per_page=100`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Orin' }, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(response.status === 403 || response.status === 429 ? 'GitHub limits reads without sign-in to 60 an hour. Try again later.' : `GitHub answered ${response.status}.`);
      const issues = await response.json();
      const items = (Array.isArray(issues) ? issues : []).filter(i => !i.pull_request).map(i => ({
        number: i.number, title: String(i.title || '').slice(0, 200), text: promptOf(i.body).slice(0, MAX_TEXT), url: i.html_url, author: i.user?.login || '', likes: Number(i.reactions?.['+1']) || 0
      })).filter(i => i.text).sort((a, b) => b.likes - a.likes || b.number - a.number);
      this.cache = { at: Date.now(), items };
      return { items };
    } catch (error) {
      if (this.cache) return { items: this.cache.items, error: error.message };
      throw new Error(`Could not load community prompts: ${error.message}`);
    }
  }

  // Adds or takes back the user's 👍 on a prompt issue. Returns the new like count when GitHub reports it.
  async like(number, on) {
    if (!Number.isInteger(number) || number < 1) throw new Error('Unknown prompt.');
    const path = `repos/${this.repo}/issues/${number}/reactions`;
    if (on) await this.run(['api', '-X', 'POST', path, '-f', 'content=+1']);
    else {
      const me = (await this.run(['api', 'user', '--jq', '.login'])).trim();
      const mine = JSON.parse(await this.run(['api', path, '--paginate'])).filter(r => r.content === '+1' && r.user?.login === me);
      for (const r of mine) await this.run(['api', '-X', 'DELETE', `${path}/${r.id}`]);
    }
    if (this.cache) this.cache.items = this.cache.items.map(i => (i.number === number ? { ...i, likes: Math.max(0, i.likes + (on ? 1 : -1)) } : i));
  }

  // Opens a public issue with the prompt. It shows in the market after a maintainer labels it.
  async publish(title, prompt) {
    const name = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!name) throw new Error('Name the prompt.');
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_TEXT) throw new Error('Publish a prompt of up to 50,000 characters.');
    const out = await this.run(['issue', 'create', '--repo', this.repo, '--title', `Prompt: ${name}`, '--body-file', '-'], { input: bodyOf(prompt) });
    return out.match(/https:\/\/github\.com\/\S+/)?.[0] || '';
  }
}

module.exports = { PromptMarket, promptOf, bodyOf, REPO, LABEL };
