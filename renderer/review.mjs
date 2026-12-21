// The review line of a finished reply: the files its tools changed, the shell commands it ran, and the test
// commands among them with their result. Built from the saved message parts only.

const SHELL = /^(Bash|Command|shell|run_shell_command|execute_command|run_terminal_cmd)$/i;
const WRITE = /^(Edit|MultiEdit|Write|NotebookEdit|create|edit|write|write_file|str_replace_editor|apply_patch)$/i;
// Test runners, also behind npm/yarn/pnpm/npx/make. A command that only builds or lints is not a test.
const TEST = /(^|[\s;&|(])((npm|pnpm|yarn|bun)( run)? test\b|npx (jest|vitest|mocha|playwright test)\b|node --test\b|jest\b|vitest\b|pytest\b|python3? -m (pytest|unittest)\b|go test\b|cargo test\b|swift test\b|mvn( -\S+)* test\b|gradle(w)? test\b|\.\/gradlew test\b|rspec\b|bundle exec rspec\b|make (test|check)\b|ctest\b|deno test\b|phpunit\b|dotnet test\b)/;
// Output flags do not change which tests run.
const QUIET = /^(-q+|-v+|--quiet|--verbose|--silent|--ci|--colou?rs?(=\S+)?|--no-colou?rs?|--watch=false|--no-watch|--watchAll=false|--run)$/;

// The text labels of the test states. "unverified": the result of the last run is unknown.
// "outdated": the tests passed, then a tool changed a file.
export const TEST_LABEL = { passed: 'passed', failed: 'failed', 'not run': 'not run', unverified: 'result unknown', outdated: 'passed before later edits' };

const commandOf = part => {
  const input = part.input;
  if (typeof input === 'string') return input;
  if (Array.isArray(input?.command)) {
    const [shell, flag, script] = input.command;
    if (typeof script === 'string' && /^(?:\S*\/)?(?:ba|z|da)?sh$/.test(shell) && /^-\w*c\w*$/.test(flag)) return script;
    return input.command.join(' ');
  }
  return typeof input?.command === 'string' ? input.command : typeof input?.cmd === 'string' ? input.cmd : '';
};

function filesOf(part) {
  const input = part.input || {};
  if (part.name === 'File change' && Array.isArray(input)) return input.map(c => c?.path).filter(p => typeof p === 'string');
  if (!WRITE.test(part.name || '')) return [];
  return [input.file_path, input.notebook_path, input.path].filter(p => typeof p === 'string' && p);
}

// Splits a shell command at the operators outside quotes. Each segment has the operator that follows it.
// "2>&1" and "&>" are redirections, not operators.
export function segments(command) {
  const out = [];
  let text = '', quote = '';
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      text += ch;
      if (ch === '\\' && quote === '"' && i + 1 < command.length) text += command[++i];
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) { text += ch + command[++i]; continue; }
    if (ch === "'" || ch === '"') { quote = ch; text += ch; continue; }
    const two = command.slice(i, i + 2);
    let op = ['&&', '||', '|&'].includes(two) ? two : ch === '|' || ch === ';' ? ch : ch === '\n' ? ';' : '';
    if (!op && ch === '&' && command[i - 1] !== '>' && command[i + 1] !== '>') op = '&';
    if (!op) { text += ch; continue; }
    out.push({ text: text.trim(), next: op });
    text = '';
    i += op.length - 1;
  }
  out.push({ text: text.trim(), next: '' });
  const kept = out.filter(s => s.text);
  // A trailing ";" ends the command like nothing does.
  if (kept.length && kept.at(-1).next === ';' && !out.at(-1).text) kept[kept.length - 1] = { ...kept.at(-1), next: '' };
  return kept;
}

// The tests a command ran, as tokens without the prefix, output flags, and redirections ("npm run test" is
// "npm test"), and whether the command's exit status is the tests' status. It is when only "&&" follows the
// first test segment. A pipe, "||", ";", or "&" after it gives the status of another command.
// The script inside a shell wrapper ("bash -lc 'npm test | tail'", as Codex reports commands), so its operators count.
const WRAPPER = /^(?:\S*\/)?(?:ba|z|da)?sh\s+(?:-\w*c\w*)\s+(['"])([\s\S]*)\1\s*$/;
function unwrap(command) {
  for (let i = 0; i < 3; i++) {
    const match = WRAPPER.exec(command.trim());
    if (!match) break;
    command = match[1] === '"' ? match[2].replace(/\\(["\\$`])/g, '$1') : match[2].replace(/'\\''/g, "'");
  }
  return command;
}

// A runner mentioned in echo, git log, etc. is not an observed invocation.
function invocation(text) {
  const match = TEST.exec(text);
  if (!match || !/^(?:env\s+)?(?:[A-Za-z_]\w*=\S+\s+)*$/.test(text.slice(0, match.index + match[1].length))) return null;
  return match;
}

function testRun(command, cwd, failed) {
  const list = segments(unwrap(command));
  const first = list.findIndex(s => invocation(s.text));
  if (first < 0) return null;
  const decisive = list.slice(0, -1).every(s => s.next === '&&') && list.at(-1).next === ''
    && (!failed || list.every(s => invocation(s.text) || /^cd\s/.test(s.text)));
  // Keep directory changes and environment assignments in the retry identity.
  const key = [cwd, ...list.slice(0, first).map(s => s.text)];
  for (const s of list.slice(first)) {
    const match = invocation(s.text);
    if (!match) continue;
    key.push('&&', s.text.slice(0, match.index + match[1].length).trim());
    const words = s.text.slice(match.index + match[1].length).replace(/^(npm|pnpm|yarn|bun) run test\b/, '$1 test').split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (/^(\d*|&)>>?$/.test(w)) { i++; continue; }
      if (/^(\d*|&)>>?\S+$/.test(w) || QUIET.test(w)) continue;
      key.push(w);
    }
    while (key.at(-1) === '--') key.pop();
  }
  return { key, decisive };
}

// A passing run clears an earlier failure only when it ran the same tests or more: its tests are a prefix of the
// failed run's tests ("npm test" covers "npm test -- a.test.js", not the other way round).
const covers = (passed, other) => passed.length <= other.length && passed.every((w, i) => w === other[i]) && !other.slice(passed.length).includes('&&');

// Declined and unfinished calls did not change anything or run. A call that never reported a result
// (still running, or saved without a result) has no known outcome.
export function review(parts = []) {
  const tools = parts.filter(p => p.type === 'tool' && p.status !== 'denied' && p.status !== 'pending');
  const files = [...new Set(tools.filter(p => p.status === 'done' && !p.unconfirmed).flatMap(filesOf))];
  const commands = [], tests = [];
  const open = []; // runs that failed, have no known result, or passed before an edit, and no later run covers
  let passed = []; // keys of the runs that passed since the last edit
  tools.forEach(part => {
    if (part.status !== 'error' && filesOf(part).length) {
      open.push(...passed.map(key => ({ key, state: 'outdated' })));
      passed = [];
    }
    if (!SHELL.test(part.name || '')) return;
    const command = commandOf(part);
    if (!command) return;
    const failed = part.status === 'error';
    commands.push({ command, failed });
    const run = testRun(command, part.cwd ?? part.input?.cwd ?? part.input?.workdir ?? '', failed);
    if (!run) return;
    const known = (part.status === 'done' || failed) && !part.unconfirmed;
    const state = !known || !run.decisive ? 'unverified' : failed ? 'failed' : 'passed';
    tests.push({ command, failed, state });
    if (state === 'passed') {
      for (let i = open.length - 1; i >= 0; i--) if (covers(run.key, open[i].key)) open.splice(i, 1);
      passed.push(run.key);
    } else open.push({ key: run.key, state });
  });
  const has = state => open.some(r => r.state === state);
  const testState = !tests.length ? (files.length ? 'not run' : '')
    : has('failed') ? 'failed' : has('unverified') ? 'unverified' : has('outdated') ? 'outdated' : 'passed';
  return { files, commands, tests, testState };
}

export function reviewText({ files, commands, testState }) {
  const failed = commands.filter(c => c.failed).length;
  return [
    files.length ? `${files.length} file${files.length === 1 ? '' : 's'} changed` : '',
    commands.length ? `${commands.length} command${commands.length === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''}` : '',
    testState ? `Tests: ${TEST_LABEL[testState]}` : ''
  ].filter(Boolean).join(' · ');
}
