// Ship: the handoff of a long conversation and the check before it is deleted. Pure, and shared with the renderer.
// Compaction summarizes a summary, so a long conversation moves away from its first request. The handoff therefore
// repeats that request word for word, and the app, not the model, decides if the old conversation is safe to delete.

const WRITE = /^(Edit|MultiEdit|Write|NotebookEdit|create|edit|write|write_file|str_replace_editor|apply_patch)$/i;
// The files that one tool call changed.
export function filesOf(part) {
  const input = part.input || {};
  if (part.name === 'File change' && Array.isArray(input)) return input.map(c => c?.path).filter(p => typeof p === 'string');
  if (!WRITE.test(part.name || '')) return [];
  return [input.file_path, input.notebook_path, input.path].filter(p => typeof p === 'string' && p);
}
export const changedPaths = messages => [...new Set(messages.flatMap(m => (m.role === 'assistant' ? m.parts : []))
  .filter(p => p.type === 'tool' && !['denied', 'error'].includes(p.status)).flatMap(filesOf))];

const SECTIONS = ['Changes of the goal', 'Done', 'Open work and next step', 'Decisions and reasons', 'Drift from the first request'];
const COMMIT = 'Commit message';
const FIRST = '## First request, word for word';

export const shipPrompt = `Write the handoff of this conversation. A new conversation starts from it and sees nothing else. Do not use tools, do not change files, and do not continue the work.

Reply with these Markdown sections only, in this order, each with its "## " heading:

## ${SECTIONS[0]}
Each later change of the goal, with a short quote of the user message that made it. Write "None." if there is none.
## ${SECTIONS[1]}
What is finished.
## ${SECTIONS[2]}
What is not finished, the known problems, and the one next step.
## ${SECTIONS[3]}
Each decision that later work must keep, with its reason.
## ${SECTIONS[4]}
Work in this conversation that the first request of the user did not ask for. Be honest. Write "None." if there is none.
## ${COMMIT}
A commit message for the file changes: one short line, then details only if they help.

Keep file names, commands, and values exact. If you do not know something, say so. The app adds the first request itself.`;

// The model's reply as { commit, notes }. A heading inside a code block is not a section.
export function parseReply(text) {
  const sections = [];
  let fence = '';
  for (const line of String(text || '').split('\n')) {
    const mark = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = '';
    const title = !fence && !mark && line.match(/^##\s+(.+?)\s*#*$/)?.[1];
    if (title) sections.push({ title, lines: [] });
    else if (sections.length) sections.at(-1).lines.push(line);
  }
  if (!sections.length) return { commit: '', notes: String(text || '').trim() };
  const body = s => s.lines.join('\n').trim();
  const isCommit = s => s.title.toLowerCase() === COMMIT.toLowerCase();
  const commit = sections.find(isCommit);
  return {
    commit: commit ? body(commit).replace(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\1\s*$/, '$2').trim() : '',
    notes: sections.filter(s => !isCommit(s)).map(s => `## ${s.title}\n${body(s)}`).join('\n\n')
  };
}

const textOf = message => message.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');
// The first request of the user. A conversation that began from a handoff passes on the request in that handoff, so
// the anchor stays the same over many conversations.
export function firstRequest(messages) {
  const first = messages.find(m => m.role === 'user' && !/^\/(ship|compact)(\s|$)/.test(textOf(m).trim()));
  if (!first) return '';
  const text = textOf(first);
  const lines = text.split('\n'), at = text.startsWith('# Handoff') ? lines.indexOf(FIRST) : -1;
  if (at >= 0) {
    const quoted = [];
    for (const line of lines.slice(at + 1)) { if (/^>/.test(line)) quoted.push(line.replace(/^> ?/, '')); else if (quoted.length) break; }
    if (quoted.length) return quoted.join('\n');
  }
  const files = first.parts.filter(p => p.type === 'file' || p.type === 'image').map(p => p.name || 'image');
  return [text, files.length ? `[Attached: ${files.join(', ')}]` : ''].filter(Boolean).join('\n\n');
}

export function buildHandoff({ title, messages, notes, files = [], tests = '' }) {
  const request = firstRequest(messages).split('\n').map(line => (line ? `> ${line}` : '>')).join('\n');
  return [
    `# Handoff from “${title}”`,
    'This continues an earlier conversation. Read the current files before you change them. Stay with the first request below, and ask me before you do work that it does not ask for.',
    `${FIRST}\n${request}`,
    notes || SECTIONS.map(s => `## ${s}\n`).join('\n'),
    files.length ? `## Files this conversation changed\n${files.map(f => `- ${f}`).join('\n')}` : '',
    tests ? `## Tests\nLast test run: ${tests}.` : ''
  ].filter(Boolean).join('\n\n');
}

const files = n => `${n} changed file${n === 1 ? '' : 's'}`;
// What the app knows about the old conversation. ok: in place. warn: still on this Mac. no: work would be lost.
// git is null outside a repository.
export function shipChecks({ running, tasks, openRuns, draft, handoff, git }) {
  const busy = running || tasks || openRuns;
  return [
    busy ? { state: 'no', text: running ? 'A reply is running.' : tasks ? 'Background tasks are running.' : 'An Overseer run is open.' } : { state: 'ok', text: 'No work is running.' },
    ...(git ? [
      git.uncommitted ? { state: 'no', text: `${files(git.uncommitted)} of this conversation ${git.uncommitted === 1 ? 'is' : 'are'} not committed.` } : { state: 'ok', text: 'No known file change of this conversation is uncommitted.' },
      !git.remote ? { state: 'warn', text: 'The repository has no remote, so its commits are only on this Mac.' }
      : git.detached || !git.upstream ? { state: 'warn', text: 'The branch is not on the remote.' }
      : git.ahead ? { state: 'warn', text: `${git.ahead} commit${git.ahead === 1 ? ' is' : 's are'} not pushed.` } : { state: 'ok', text: 'All commits are on the remote.' }
    ] : []),
    draft ? { state: 'no', text: 'The message box holds an unsent draft.' } : { state: 'ok', text: 'No unsent draft.' },
    handoff ? { state: 'ok', text: 'The handoff is in the new conversation.' } : { state: 'no', text: 'The handoff is not in a new conversation.' }
  ];
}
export const safe = checks => !checks.some(c => c.state === 'no');

// Orchestaff suggests Ship when the context is mostly full or the conversation is long. Both numbers are guesses.
export const isLong = messages => {
  const usage = messages.findLast(m => m.role === 'assistant' && m.usage?.used != null)?.usage;
  return (usage?.window > 0 && usage.used / usage.window >= 0.7) || messages.filter(m => m.role === 'user').length >= 40;
};
