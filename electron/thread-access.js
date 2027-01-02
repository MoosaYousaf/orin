// What an official module may do with the user's conversations. There is no way here to answer an approval, to change a
// setting or an access mode, or to reach a conversation that Orchestaff runs by itself.
const own = t => t.task == null && !t.worktree && !t.compare && !t.automation && !(t.provisional && !t.messages.length);
const textOf = message => (message?.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n\n').trim();

function threadAccess({ store, start, show, menu }) {
  const find = id => { const thread = store.data.threads.find(t => t.id === id && own(t)); if (!thread) throw new Error('That conversation is not available.'); return thread; };
  return Object.freeze({
    list: () => store.data.threads.filter(own).sort((a, b) => b.updatedAt - a.updatedAt).map(t => ({ id: t.id, name: t.title, workspace: store.data.workspaces.find(w => w.id === t.workspaceId)?.name || '' })),
    open: id => { show(find(id).id); },
    lastReply: id => textOf(find(id).messages.findLast(m => m.role === 'assistant')),
    send: (id, text) => start(find(id).id, { text: String(text) }),
    openSettings: () => menu('settings'),
    create: () => menu('new-thread')
  });
}
module.exports = { threadAccess };
