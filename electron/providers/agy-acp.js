const acp = require('./copilot-acp');

// Antigravity runs `agy acp`, the official ACP server, in every mode. The unmodified agy keeps its own sign-in,
// tools, and agent loop; Orin only shows the stream and answers permission requests. Google's terms allow this
// ("wrapping it with a third-party user interface"); they forbid using agy as a model proxy for another agent loop.
// Each Orin mode maps to an agy mode and to an answer for the requests agy still sends.
const MODES = {
  ask: { mode: 'default' }, // Orin asks the user
  default: { mode: 'default', answer: 'deny' },
  read: { mode: 'plan', answer: 'deny' },
  auto: { mode: 'accept-edits', answer: 'deny' },
  full: { mode: 'auto', answer: 'allow' }
};

// The model, thinking level, and mode are session options. A loaded session keeps its last values, so all are set each turn.
function setup({ model, effort, mode }) {
  return async (request, session, sessionId) => {
    const set = (configId, value) => request('session/set_config_option', { sessionId, configId, value });
    if (model) await set('model', model);
    if (effort) await set('thought_level', effort);
    await set('mode', MODES[mode].mode);
  };
}

function run({ thread, approve, ...rest }) {
  const { model = '', effort = '', mode = 'ask' } = thread;
  const policy = MODES[mode] || MODES.ask;
  return acp.run({ ...rest, model, effort, name: 'Antigravity', args: ['acp'], setup: setup({ model, effort, mode: MODES[mode] ? mode : 'ask' }),
    approve: policy.answer ? undefined : approve, answer: policy.answer });
}

module.exports = { MODES, run };
