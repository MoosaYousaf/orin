#!/usr/bin/env node
const out = message => process.stdout.write(JSON.stringify(message) + '\n');
const save = input => require('node:fs').writeFileSync('input.json', JSON.stringify(input));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { type, message, id, method, params } = JSON.parse(line);
  if (type === 'user') {
    save(message.content);
    out({ type: 'result', session_id: 'fake', result: 'Seen' });
  } else if (method === 'turn/start') {
    save(params.input);
    out({ id, result: { turn: { id: 'turn' } } });
    out({ method: 'item/completed', params: { item: { type: 'agentMessage', text: 'Seen' } } });
    out({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
  } else if (method === 'session/prompt') {
    save(params.prompt);
    out({ method: 'session/update', params: { sessionId: 'fake', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Seen' } } } });
    out({ id, result: { stopReason: 'end_turn' } });
  } else if (method === 'initialize') out({ id, result: { agentCapabilities: { promptCapabilities: { image: !process.env.FAKE_TEXT_ONLY } } } });
  else if (id != null) out({ id, result: { sessionId: 'fake', thread: { id: 'fake' } } });
});
