// Moderates GitHub's issue-backed skill index. Untrusted issue text is passed
// as data to the validator. The workflow never checks out a publisher's repo.
const fs = require('node:fs');
const {
  LABEL, REMOVED, DAY, MIN_ACCOUNT_DAYS, MAX_PER_DAY, manifestOf, approvalOf, labelSet, submission, reported,
  sourceOf, checkPublicSource
} = require('../electron/skill-community-format');

const PER_PAGE = 100;
const MAX_PAGES = 5;

function rejection(issue, author, recent) {
  if (labelSet(issue).has(REMOVED)) return 'This listing was previously removed by the report policy.';
  let manifest;
  try { manifest = manifestOf(issue.body); }
  catch { return 'Use Skills → Community to prepare a valid pinned submission.'; }
  if (issue.title !== 'Skill: ' + manifest.title) return 'Keep the issue title the same as the prepared submission.';
  const created = Date.parse(issue.created_at);
  const accountCreated = Date.parse(author?.created_at);
  if (author?.type !== 'User' || !Number.isFinite(created) || !Number.isFinite(accountCreated) ||
      created - accountCreated < MIN_ACCOUNT_DAYS * DAY) return 'A personal GitHub account at least 14 days old is required.';
  const earlier = recent.filter(other => submission(other) && other.number !== issue.number &&
    Date.parse(other.created_at) >= created - DAY &&
    (Date.parse(other.created_at) < created || (Date.parse(other.created_at) === created && other.number < issue.number)));
  if (earlier.length >= MAX_PER_DAY) return 'An account can submit at most three skills in 24 hours.';
  return null;
}

async function pages(get, path, { stop = () => false } = {}) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = await get(path + `&per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(batch)) throw new Error('Unexpected issues response.');
    rows.push(...batch);
    if (batch.length < PER_PAGE || stop(batch.at(-1))) break;
  }
  return rows;
}

async function ensureLabel(request, label) {
  try { await request('GET', 'repos/{repo}/labels/' + label); }
  catch (error) {
    if (error.status !== 404) throw error;
    try {
      await request('POST', 'repos/{repo}/labels', {
        name: label, color: label === LABEL ? '3366aa' : 'b53c3c',
        description: label === LABEL ? 'Listed in the Orchestaff community skill marketplace' : 'Removed from the Orchestaff skill marketplace by the report policy'
      });
    } catch (failure) {
      if (failure.status !== 422) throw failure;
      await request('GET', 'repos/{repo}/labels/' + label);
    }
  }
}

function issuePath(number) {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid issue number.');
  return 'repos/{repo}/issues/' + number;
}

async function unlist(request, issue, reason, permanent = false) {
  const path = issuePath(issue.number);
  if (permanent) {
    await ensureLabel(request, REMOVED);
    await request('POST', path + '/labels', { labels: [REMOVED] });
  }
  if (labelSet(issue).has(LABEL)) {
    try { await request('DELETE', path + '/labels/' + LABEL); }
    catch (error) { if (error.status !== 404) throw error; }
  }
  await request('PATCH', path, { state: 'closed', state_reason: 'not_planned' });
  await request('POST', path + '/comments', { body: 'This skill is not listed in Orchestaff. ' + reason });
  return permanent ? 'removed' : 'rejected';
}

async function gateIssue(request, getPublic, number) {
  const path = issuePath(number);
  const read = endpoint => request('GET', endpoint);
  const issue = await read(path);
  if (!submission(issue) || issue.state !== 'open') return 'skipped';
  if (reported(issue) || labelSet(issue).has(REMOVED)) return unlist(request, issue, 'The listing met the community report threshold.', true);
  const login = encodeURIComponent(issue.user?.login || '');
  if (!login) return unlist(request, issue, 'A GitHub account is required.');
  const created = Date.parse(issue.created_at);
  const since = Number.isFinite(created) ? created - DAY : 0;
  const [author, recent] = await Promise.all([
    read('users/' + login),
    pages(read, 'repos/{repo}/issues?state=all&creator=' + login + '&sort=created&direction=desc',
      { stop: last => Date.parse(last.created_at) < since })
  ]);
  const reason = rejection(issue, author, recent);
  if (reason) return unlist(request, issue, reason);
  const manifest = manifestOf(issue.body);
  try {
    const source = await checkPublicSource(getPublic, sourceOf(manifest.url));
    if (source.name !== manifest.name) return unlist(request, issue, 'The skill name differs from the pinned SKILL.md.');
  } catch (error) {
    if (error.status === 403 || error.status === 429 || error.status >= 500 ||
        error.name === 'TimeoutError' || error.name === 'TypeError') throw error;
    return unlist(request, issue, 'The pinned public source could not be validated.');
  }
  const latest = await read(path);
  if (latest.state !== 'open' || latest.body !== issue.body || latest.title !== issue.title) return 'changed during validation';
  if (reported(latest) || labelSet(latest).has(REMOVED)) return unlist(request, latest, 'The listing met the community report threshold.', true);
  await request('POST', path + '/comments', { body: approvalOf(manifest) });
  if (!labelSet(latest).has(LABEL)) {
    await ensureLabel(request, LABEL);
    await request('POST', path + '/labels', { labels: [LABEL] });
  }
  return 'listed';
}

async function reconcile(request, getPublic) {
  const read = endpoint => request('GET', endpoint);
  const listed = await pages(read, 'repos/{repo}/issues?state=open&labels=' + LABEL);
  const pending = await pages(read, 'repos/{repo}/issues?state=open&sort=created&direction=desc');
  const results = [];
  for (const issue of listed.filter(row => submission(row) && reported(row))) {
    const latest = await read(issuePath(issue.number));
    if (!latest.pull_request && latest.state === 'open' && labelSet(latest).has(LABEL) && reported(latest)) {
      results.push([issue.number, await unlist(request, latest, 'Reports reached the removal threshold and outnumbered likes.', true)]);
    }
  }
  const queued = pending.filter(issue => submission(issue) && !labelSet(issue).has(LABEL)).slice(0, 10);
  for (const issue of queued) {
    try { results.push([issue.number, await gateIssue(request, getPublic, issue.number)]); }
    catch (error) { results.push([issue.number, 'deferred: ' + error.message]); }
  }
  return results;
}

function client(repo, token) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo || '')) throw new Error('A valid workflow repository is required.');
  return async (method, endpoint, body) => {
    const url = 'https://api.github.com/' + endpoint.replace('{repo}', repo);
    const response = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: {
        Accept: 'application/vnd.github+json', 'User-Agent': 'Orchestaff-skill-gate', 'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    if (!response.ok) {
      const error = new Error('GitHub returned ' + response.status + '.');
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? null : response.json();
  };
}

module.exports = { rejection, gateIssue, reconcile };

if (require.main === module) {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error('The marketplace workflow requires an issues token.');
  const request = client(repo, token);
  const getPublic = endpoint => client(repo)('GET', endpoint);
  const task = process.argv[2] === 'issue'
    ? gateIssue(request, getPublic, JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).issue.number)
    : reconcile(request, getPublic);
  task.then(result => console.log(JSON.stringify(result)), error => { console.error(error.message); process.exitCode = 1; });
}
