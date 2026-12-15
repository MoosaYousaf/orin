// The review line of a finished reply: the files its tools changed, the shell commands it ran, and the test
// commands among them with their result. Built from the saved message parts only.

const SHELL = /^(Bash|Command|shell|run_shell_command|execute_command|run_terminal_cmd)$/i;
const WRITE = /^(Edit|MultiEdit|Write|NotebookEdit|create|edit|write|write_file|str_replace_editor|apply_patch)$/i;
// Test runners, also behind npm/yarn/pnpm/npx/make. A command that only builds or lints is not a test.
const TEST = /(^|[\s;&|(])((npm|pnpm|yarn|bun)( run)? test\b|npx (jest|vitest|mocha|playwright test)\b|node --test\b|jest\b|vitest\b|pytest\b|python3? -m (pytest|unittest)\b|go test\b|cargo test\b|swift test\b|mvn( -\S+)* test\b|gradle(w)? test\b|\.\/gradlew test\b|rspec\b|bundle exec rspec\b|make (test|check)\b|ctest\b|deno test\b|phpunit\b|dotnet test\b)/;

const commandOf = part => {
  const input = part.input;
  if (typeof input === 'string') return input;
  if (Array.isArray(input?.command)) return input.command.join(' ');
  return typeof input?.command === 'string' ? input.command : typeof input?.cmd === 'string' ? input.cmd : '';
};

function filesOf(part) {
  const input = part.input || {};
  if (part.name === 'File change' && Array.isArray(input)) return input.map(c => c?.path).filter(p => typeof p === 'string');
  if (!WRITE.test(part.name || '')) return [];
  return [input.file_path, input.notebook_path, input.path].filter(p => typeof p === 'string' && p);
}

// Declined and unfinished calls did not change anything or run.
export function review(parts = []) {
  const tools = parts.filter(p => p.type === 'tool' && p.status !== 'denied' && p.status !== 'pending');
  const files = [...new Set(tools.filter(p => p.status !== 'error').flatMap(filesOf))];
  const commands = tools.filter(p => SHELL.test(p.name || '')).map(p => ({ command: commandOf(p), failed: p.status === 'error' })).filter(c => c.command);
  const tests = commands.filter(c => TEST.test(c.command));
  // The last run of the tests decides: a failure fixed by a later passing run counts as passed.
  const testState = !tests.length ? (files.length ? 'not run' : '') : tests.at(-1).failed ? 'failed' : 'passed';
  return { files, commands, tests, testState };
}

export function reviewText({ files, commands, testState }) {
  const failed = commands.filter(c => c.failed).length;
  return [
    files.length ? `${files.length} file${files.length === 1 ? '' : 's'} changed` : '',
    commands.length ? `${commands.length} command${commands.length === 1 ? '' : 's'}${failed ? `, ${failed} failed` : ''}` : '',
    testState ? `Tests: ${testState}` : ''
  ].filter(Boolean).join(' · ');
}
