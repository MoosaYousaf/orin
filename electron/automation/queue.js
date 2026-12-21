// Who may start now. Each automated execution holds its workspace (a write lock: one automated execution per workspace
// at a time) and one slot of its provider (at most perProvider automated executions per connection). Queued work starts
// oldest first when both are free; the coordinator also waits while a conversation runs in the same workspace.

class Slots {
  constructor({ perProvider = 1 } = {}) {
    this.perProvider = perProvider;
    this.held = new Map(); // execution id -> { workspaceId, provider }
  }
  free({ workspaceId, provider }) {
    const held = [...this.held.values()];
    return !held.some(h => h.workspaceId === workspaceId) && held.filter(h => h.provider === provider).length < this.perProvider;
  }
  take(id, claim) {
    if (this.held.has(id) || !this.free(claim)) return false;
    this.held.set(id, { workspaceId: claim.workspaceId, provider: claim.provider });
    return true;
  }
  release(id) { return this.held.delete(id); }
  holds(workspaceId) { return [...this.held.values()].some(h => h.workspaceId === workspaceId); }
}

module.exports = { Slots };
