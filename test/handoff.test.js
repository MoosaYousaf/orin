const test = require('node:test');
const assert = require('node:assert/strict');
const { handoffNote } = require('../electron/runner');

const msg = (role, text, extra = {}) => ({ role, parts: [{ type: 'text', text }], ...extra });
const turns = n => Array.from({ length: n }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `turn ${i} ${'x'.repeat(90)}`));

test('handoff note: resume, catch-up, transcript with omitted turns, and API history from the /compact summary', () => {
  const messages = turns(10);
  const onClaude = { connectionId: 'claude-code', sessionId: 's1', replay: false, catchUp: null, parked: { codex: { sessionId: 'c1', seen: 4 } }, messages };
  assert.equal(handoffNote(onClaude, 'claude-code', true, 40000), 'Resumes its session');
  assert.equal(handoffNote(onClaude, 'codex', true, 40000), 'Resumes its session and catches up on 6 messages');
  assert.equal(handoffNote(onClaude, 'codex', true, 250), 'Resumes its session and catches up on the last 3 of 6 messages');
  assert.equal(handoffNote(onClaude, 'copilot', true, 40000), 'New session with all 10 messages as a transcript');
  assert.equal(handoffNote(onClaude, 'copilot', true, 250), 'New session with the last 3 of 10 messages as a transcript');
  assert.equal(handoffNote({ ...onClaude, replay: true }, 'claude-code', true, 40000), 'New session with all 10 messages as a transcript');
  assert.equal(handoffNote(onClaude, 'api-1', false, 40000), 'Gets all 10 messages of this conversation');
  const compacted = { ...onClaude, messages: [...messages.slice(0, 6), msg('assistant', 'summary', { compact: true }), ...messages.slice(6, 7)] };
  assert.equal(handoffNote(compacted, 'api-1', false, 40000), 'Gets the /compact summary and the 1 message after it');
  assert.equal(handoffNote({ ...onClaude, messages: [] }, 'codex', true, 40000), '');
});
