const { NAME, frontmatter, problems } = require('./skills');

const REPO = 'MoosaYousaf/orin';
const LABEL = 'skill';
const REMOVED = 'skill-reported';
const MARKER = '<!-- orin-skill-v1 -->';
const APPROVED_MARKER = '<!-- orin-skill-approved-v1 -->';
const MIN_ACCOUNT_DAYS = 14;
const MAX_PER_DAY = 3;
const REPORTS = 3;
const DAY = 86400000;
const SHA = /^[a-f0-9]{40}$/;
const textControl = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const integrations = ['claude-code', 'codex', 'antigravity', 'copilot'];

function field(input, min, max, name) {
  if (typeof input !== 'string' || textControl.test(input)) throw new Error('Invalid ' + name + '.');
  const text = input.trim();
  if (text.length < min || text.length > max) throw new Error(name + ' must be ' + min + '–' + max + ' characters.');
  return text;
}

function pathParts(input) {
  const parts = input.split('/');
  if (!parts.length || parts.some(part => !part || /^\.{1,2}$|^\.git$/i.test(part) || /[\\:?#%]|[\u0000-\u001f\u007f]/.test(part))) {
    throw new Error('Use a regular skill folder path from a public GitHub repository.');
  }
  return parts;
}

function sourceOf(input) {
  const url = field(input, 24, 1100, 'GitHub source URL');
  const match = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([\w.-]+)(?:\/tree\/([^/?#]+)(?:\/([^?#]+))?)?\/?$/i.exec(url);
  if (!match) throw new Error('Use a GitHub repository or tree URL.');
  const [, owner, repo, revision, folder] = match;
  const repository = pathParts(repo.replace(/\.git$/i, ''))[0];
  const ref = revision ? pathParts(decodeURIComponent(revision)).join('/') : 'HEAD';
  const subdir = folder ? pathParts(decodeURIComponent(folder.replace(/\/$/, ''))).join('/') : '';
  return { repo: owner.toLowerCase() + '/' + repository.toLowerCase(), ref, subdir };
}

function sourceUrl(source) {
  return 'https://github.com/' + source.repo + '/tree/' + encodeURIComponent(source.ref) +
    (source.subdir ? '/' + source.subdir.split('/').map(encodeURIComponent).join('/') : '');
}

function metadata(input) {
  const compatibility = input?.compatibility ?? 'unknown';
  if (!['all', 'unknown'].includes(compatibility) &&
      (!Array.isArray(compatibility) || !compatibility.length || compatibility.some(id => !integrations.includes(id)))) {
    throw new Error('Choose a supported model compatibility option.');
  }
  return {
    title: field(input?.title, 3, 120, 'Title'),
    description: field(input?.description, 12, 500, 'Description'),
    category: field(input?.category || 'Other', 1, 48, 'Category'),
    compatibility: Array.isArray(compatibility) ? [...new Set(compatibility)].sort() : compatibility
  };
}

function validate(input) {
  const fields = metadata(input);
  const source = sourceOf(input.url);
  if (!SHA.test(source.ref)) throw new Error('The submission must pin a GitHub commit.');
  if (typeof input.name !== 'string' || !NAME.test(input.name)) throw new Error('Invalid skill name.');
  const expected = source.subdir.split('/').at(-1);
  if (expected && expected !== input.name) throw new Error('The skill name must match its folder.');
  return { ...fields, name: input.name, url: sourceUrl(source) };
}

function bodyOf(input) {
  // Keep submitted text inside the JSON block, including any Markdown fences.
  const json = JSON.stringify(validate(input), null, 2).replaceAll('`', '\\u0060');
  return MARKER + '\n```json\n' + json + '\n```\n';
}

function approvalOf(manifest) {
  return 'Orchestaff validated the public source and commit for this submission. Review the skill files before installing.\n\n' +
    APPROVED_MARKER + '\n' + bodyOf(manifest);
}

function manifestOf(body) {
  if (typeof body !== 'string' || body.length > 8000) throw new Error('Invalid submission body.');
  const match = /^<!-- orin-skill-v1 -->\n```json\n([\s\S]+?)\n```\s*$/.exec(body.replace(/\r\n/g, '\n').trim());
  if (!match) throw new Error('Create a submission from Skills → Community.');
  return validate(JSON.parse(match[1]));
}

const labelSet = issue => new Set((Array.isArray(issue?.labels) ? issue.labels : []).map(label => label?.name || label));
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const reported = issue => count(issue.reactions?.['-1']) >= REPORTS && count(issue.reactions?.['-1']) > count(issue.reactions?.['+1']);
const submission = issue => issue && !issue.pull_request &&
  (String(issue.title || '').startsWith('Skill: ') || String(issue.body || '').includes(MARKER) || labelSet(issue).has(LABEL));

function publicListing(issue, repo, now = Date.now()) {
  const labels = labelSet(issue);
  if (!issue || issue.pull_request || issue.state !== 'open' || !labels.has(LABEL) || labels.has(REMOVED) ||
      !Number.isSafeInteger(issue.number) || issue.number < 1 || reported(issue)) return null;
  try {
    const manifest = manifestOf(issue.body);
    if (issue.title !== 'Skill: ' + manifest.title) return null;
    const created = Date.parse(issue.created_at);
    if (!Number.isFinite(created)) return null;
    return {
      ...manifest, number: issue.number, issueUrl: 'https://github.com/' + repo + '/issues/' + issue.number,
      created: new Date(created).toISOString(), recent: created >= now - 14 * DAY,
      author: String(issue.user?.login || '').slice(0, 80), comments: count(issue.comments), likes: count(issue.reactions?.['+1'])
    };
  } catch { return null; }
}

async function checkPublicSource(get, source) {
  const repo = await get('repos/' + source.repo);
  if (repo?.private !== false) throw new Error('Choose a public GitHub repository.');
  const commit = await get('repos/' + source.repo + '/commits/' + encodeURIComponent(source.ref));
  if (!SHA.test(commit?.sha || '') || (SHA.test(source.ref) && source.ref !== commit.sha)) throw new Error('Could not verify the skill commit.');
  const pinned = { ...source, ref: commit.sha };
  const file = [...(source.subdir ? source.subdir.split('/') : []), 'SKILL.md'].map(encodeURIComponent).join('/');
  const contents = await get('repos/' + source.repo + '/contents/' + file + '?ref=' + commit.sha);
  if (contents?.type !== 'file' || contents.encoding !== 'base64' || typeof contents.content !== 'string' ||
      contents.content.length > 512 * 1024 || !Number.isInteger(contents.size) || contents.size < 1 || contents.size > 256 * 1024) {
    throw new Error('Choose a folder with a plain SKILL.md up to 256 KB.');
  }
  const bytes = Buffer.from(contents.content, 'base64');
  if (bytes.length !== contents.size || bytes.includes(0)) throw new Error('SKILL.md is not a valid text file.');
  let raw;
  try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('SKILL.md must be UTF-8 text.'); }
  const { fields, body } = frontmatter(raw);
  const issues = problems(fields, source.subdir ? source.subdir.split('/').at(-1) : undefined);
  if (issues.length || !body.trim()) throw new Error(issues[0] || 'SKILL.md has no instructions.');
  return { source: pinned, name: fields.name, stars: count(repo.stargazers_count), repositoryCreated: repo.created_at || null };
}

module.exports = {
  REPO, LABEL, REMOVED, MARKER, DAY, MIN_ACCOUNT_DAYS, MAX_PER_DAY, REPORTS,
  bodyOf, approvalOf, manifestOf, metadata, sourceOf, sourceUrl, labelSet, publicListing, submission, reported, checkPublicSource
};
