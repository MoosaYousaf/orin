// The prompt market's moderator, run by .github/workflows/prompt-gate.yml with the workflow's own token.
//   node scripts/prompt-gate.cjs issue    checks the opened or edited issue in GITHUB_EVENT_PATH: a valid prompt gets the
//                                         "prompt" label (Orchestaff lists only labeled issues); anything else is closed and locked.
//   node scripts/prompt-gate.cjs reports  removes listed prompts that users reported (👎) more than they liked (👍).
// Issue text is data: it is read from the event file, never put into a shell command.
const fs = require('node:fs');
const { promptOf, LABEL, MARKER, REPORTS } = require('../electron/prompt-market');

const MIN_TEXT = 20, MAX_TEXT = 50000;
const MIN_ACCOUNT_DAYS = 14, MAX_PER_DAY = 3;
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
// Web addresses. Common code words (app, link, io, me) are left out, so file names like item.link stay allowed.
const LINK = /https?:\/\/|\bwww\.|\]\(|\b[a-z0-9-]+\.(com|net|org|xyz|ru|cn|top|ly|gg)\b/i;
const SPAM = /\b(casino|betting|gambl\w*|viagra|cialis|porn\w*|escort|onlyfans|crypto ?airdrop|airdrop|forex|loan offer|buy followers|telegram ?@|whatsapp ?\+|seo services|essay writing)\b/i;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f‪-‮⁦-⁩]/;

const isSubmission = issue => !issue.pull_request && (String(issue.title || '').startsWith('Prompt:') || String(issue.body || '').includes(MARKER));

// The reason to reject a submission, or '' when it may be listed. spam: true means it is locked as spam.
// author: { type, created_at }; recent: the author's prompt submissions of the last 24 hours, this one included;
// listed: texts of the prompts that are listed now (this one excluded).
function check(issue, { author, recent = [], listed = [], now = Date.now() }) {
  const title = String(issue.title || '');
  const body = String(issue.body || '').replace(/\r\n/g, '\n');
  const text = promptOf(body);
  const name = title.replace(/^Prompt:\s*/, '').trim();
  if (!title.startsWith('Prompt:') || name.length < 3 || name.length > 120) return { reason: 'The title must be "Prompt: <name>", with a name of 3 to 120 characters.' };
  if (!body.includes(MARKER)) return { reason: 'Publish prompts from Orchestaff (Prompt library → Saved → Publish), so the prompt has the expected format.' };
  if (text.length < MIN_TEXT || text.length > MAX_TEXT) return { reason: `A prompt must have ${MIN_TEXT} to ${MAX_TEXT.toLocaleString('en-US')} characters.` };
  if (CONTROL.test(text + name)) return { reason: 'The prompt contains hidden control characters.', spam: true };
  if (LINK.test(text) || LINK.test(name)) return { reason: 'Prompts cannot contain links or web addresses.', spam: true };
  if (SPAM.test(text) || SPAM.test(name)) return { reason: 'The prompt looks like advertising or adult content.', spam: true };
  if (listed.includes(text)) return { reason: 'The same prompt is already listed.' };
  if (!TRUSTED.includes(issue.author_association)) {
    if (author?.type !== 'User') return { reason: 'Only personal GitHub accounts can publish prompts.', spam: true };
    if (now - Date.parse(author.created_at) < MIN_ACCOUNT_DAYS * 86400000) return { reason: `GitHub accounts must be at least ${MIN_ACCOUNT_DAYS} days old to publish prompts.`, spam: true };
    if (recent.length > MAX_PER_DAY) return { reason: `At most ${MAX_PER_DAY} prompts a day can be published from one account.`, spam: true };
  }
  return { reason: '' };
}

// A listed prompt is removed when at least REPORTS users reported it and reports outnumber likes.
const reported = issue => (issue.reactions?.['-1'] || 0) >= REPORTS && (issue.reactions['-1'] || 0) > (issue.reactions['+1'] || 0);

function api(token, repo) {
  const call = async (method, path, body) => {
    const response = await fetch(`https://api.github.com${path.replace('{repo}', repo)}`, {
      method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'orin-prompt-gate', 'X-GitHub-Api-Version': '2022-11-28' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    if (!response.ok && !(method === 'DELETE' && response.status === 404)) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json().catch(() => null);
  };
  return call;
}

async function reject(call, issue, { reason, spam }, note = 'This prompt was not listed') {
  await call('POST', `/repos/{repo}/issues/${issue.number}/comments`, { body: `${note}: ${reason}\n\n_Checked automatically by the prompt gate._` });
  if ((issue.labels || []).some(l => (l.name || l) === LABEL)) await call('DELETE', `/repos/{repo}/issues/${issue.number}/labels/${LABEL}`);
  await call('PATCH', `/repos/{repo}/issues/${issue.number}`, { state: 'closed', state_reason: 'not_planned' });
  await call('PUT', `/repos/{repo}/issues/${issue.number}/lock`, { lock_reason: spam ? 'spam' : 'resolved' });
}

async function gateIssue(call, issue) {
  if (!isSubmission(issue) || issue.state !== 'open') return 'skipped';
  const since = new Date(Date.now() - 86400000).toISOString();
  const [author, mine, listedIssues] = await Promise.all([
    call('GET', `/users/${encodeURIComponent(issue.user.login)}`),
    call('GET', `/repos/{repo}/issues?creator=${encodeURIComponent(issue.user.login)}&state=all&since=${since}&per_page=100`),
    call('GET', `/repos/{repo}/issues?labels=${LABEL}&state=open&per_page=100`)
  ]);
  const recent = (mine || []).filter(i => isSubmission(i) && Date.parse(i.created_at) >= Date.parse(since));
  const listed = (listedIssues || []).filter(i => i.number !== issue.number).map(i => promptOf(i.body));
  const result = check(issue, { author, recent, listed });
  if (result.reason) { await reject(call, issue, result); return `rejected: ${result.reason}`; }
  // The label is made once, the first time a prompt passes.
  await call('POST', '/repos/{repo}/labels', { name: LABEL, color: '000000', description: 'Listed in the Orchestaff prompt library' }).catch(() => {});
  await call('POST', `/repos/{repo}/issues/${issue.number}/labels`, { labels: [LABEL] });
  return 'listed';
}

async function gateReports(call) {
  const removed = [];
  for (const issue of await call('GET', `/repos/{repo}/issues?labels=${LABEL}&state=open&per_page=100`) || []) {
    if (!reported(issue)) continue;
    await reject(call, issue, { reason: 'users reported it more often than they liked it.', spam: false }, 'This prompt was removed from the market');
    removed.push(issue.number);
  }
  return removed;
}

module.exports = { check, reported, isSubmission, gateIssue, gateReports, MARKER };

if (require.main === module) {
  const call = api(process.env.GITHUB_TOKEN, process.env.GITHUB_REPOSITORY);
  const job = process.argv[2] === 'issue'
    ? gateIssue(call, JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).issue)
    : gateReports(call);
  job.then(result => console.log(JSON.stringify(result)), error => { console.error(error.stack || error); process.exitCode = 1; });
}
