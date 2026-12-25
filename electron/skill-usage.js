const path = require('node:path');

// A slash command and the resulting tool call are one use in the same reply.
class SkillUsage {
  constructor(library, workspace, route) {
    this.route = route;
    this.library = library;
    this.workspace = workspace;
    this.used = new Map();
    this.claude = new Map();
    this.paths = new Map();
  }
  background() {
    const next = new SkillUsage(this.library, this.workspace, this.route);
    next.claude = this.claude;
    return next;
  }
  note(skill, inferred = false) {
    const name = skill.name;
    if (!name || (inferred && this.used.has(name))) return;
    const key = skill.kind === 'library' || skill.managed ? null : this.library.externalKey(skill, this.workspace);
    this.used.set(name, { name, key, inferred });
  }
  native(route, skill, folder, alias = skill.name) {
    if (route === 'claude') this.claude.set(alias, skill);
    else {
      const file = path.join(folder, 'SKILL.md');
      this.paths.set(file, skill);
      if (folder.startsWith(this.workspace.path + path.sep)) this.paths.set(path.relative(this.workspace.path, file), skill);
    }
  }
  collect(parts) {
    for (const part of parts) {
      if (part.type !== 'tool' || ['denied', 'error', 'failed'].includes(part.status)) continue;
      if (part.name === 'Skill') {
        const name = part.input?.skill;
        const skill = this.claude.get(name);
        if (skill) this.note(skill);
        else if (this.route === 'claude' && typeof name === 'string' && /^[\w:.-]{1,200}$/.test(name) && !this.used.has(name)) {
          // Claude plugins can provide skills outside the folders Orchestaff indexes.
          this.used.set(name, { name, inferred: false, key: 'claude:' + name });
        }
      } else if (this.paths.size && /^(Read|Command|View File|view_file|read_file)$/i.test(part.name)) {
        const input = typeof part.input === 'string' ? part.input : JSON.stringify(part.input || {});
        if (part.name === 'Command' && !/\b(cat|head|tail|less|sed|awk|rg|grep|bat|read_file|read_text|Get-Content)\b/i.test(input)) continue;
        for (const [file, skill] of this.paths) {
          const index = input.indexOf(file);
          if (index >= 0 && !/[\w./-]/.test(input[index + file.length] || '')) this.note(skill, true);
        }
      }
    }
    const entries = [...this.used.values()];
    if (entries.length) this.library.recordUses(this.workspace.id, entries);
    return entries.map(({ name, inferred }) => ({ name, inferred }));
  }
}

module.exports = { SkillUsage };
