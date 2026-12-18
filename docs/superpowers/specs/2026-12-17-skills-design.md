# Skills: one library for every model

Status: approved design, not built. The user accepted D1 to D5 on 2026-12-17. Phase 0 (measurements) done on 2026-12-17. D6 is open. Replaces the attached "Universal Skills Marketplace" plan.

## Intent

The user keeps one set of skills. Each skill works on every route that Orin runs: Claude Code, Codex, Antigravity, API models, and local models. The user installs a skill once. The user chooses where it applies: all workspaces, or some workspaces. One action removes it. Orin also installs skills from public sources and checks them before they run.

## Why (measured 2026-12-17)

- This Mac has 11 skill folders for 6 different skills, in 4 places: `~/.claude/skills` (6, plus claude.ai's `synced` folder), `~/.codex/skills` (3), `~/.agents/skills` (1), `~/.gemini/config/skills` (1). `reverse-engineer-anything` has 3 copies. Each termdock skill has 2 copies. Today the copies are identical (same SHA-256).
- Claude Code's skill list on this Mac is already over its budget. On a 200k-context model, the list was 8,031 characters with 53 entries, and 38 entries had no description. A skill without a description rarely triggers.
- `electron/skills.js` reads `~/.claude/skills`, `~/.codex/skills`, and the workspace's `.agents/skills` and `.claude/skills`. It misses `~/.agents/skills` (the user folder of Codex and Antigravity) and `~/.gemini/config/skills`.
- API and local models get a skill only when the user types `/name`. They cannot pick a skill, and they cannot read the skill's other files. Their only Orin tools are `orin__ask_user` and `orin__write_file`.
- No CLI has a per-workspace scope for a user's skill. A skill is in the user folder (every project) or in the repository (one project, and also everyone who clones it).

## What is new (value)

1. One library for five routes. No vendor serves API and local models with skills.
2. Per-workspace scope without changes to the repository or the home folder. Orin gives each CLI process its skill set at start.
3. A coverage line per skill: how each route gets it, or why it does not.
4. A catalog budget meter. Over budget, the CLIs drop skill descriptions with no error, and skills stop triggering. This already happens on this Mac.
5. Usage records on this Mac, so the user can prune unused skills.
6. Pinned commits and a diff review before each update.
7. "Save as skill": a conversation becomes a skill.

## Goals

1. One library: one copy of each skill, managed by Orin.
2. Scope per skill: all workspaces, or a list of workspaces. Turn a skill off in one workspace.
3. Removal: one action removes the skill from the library, every delivery, and every copy that Orin placed. The folder goes to the macOS Trash.
4. Every route gets the skills of the workspace. CLIs get them natively when possible. API and local models get them through Orin tools. The last fallback is `/name` on request.
5. Show and control skills that Orin did not install: the personal folders of each CLI and the repository's own skills.
6. Install from a folder, a `.zip` or `.skill` file, a GitHub URL, or a plugin marketplace file. Review before install. Diff before each update.
7. Keep each catalog inside its budget.

## Non-goals

- A hosted registry, a server, install counts, or telemetry. Reasons: the free-only rule, and install counts are easy to fake.
- A "verified" badge. Orin does not vouch for other people's code.
- A custom skill format or a translation layer. Orin uses the Agent Skills format as is.
- Orin fields inside `SKILL.md`. Orin keeps its data outside the skill folder, so the skill stays portable.
- Automatic updates.
- Copilot CLI (the user has none). The existing `/name` expansion still works for it.
- A shell tool for API models. That is a separate decision with its own security review.

## Facts (Phase 0, measured 2026-12-17)

Versions: the CLIs that Orin runs. Claude Code 2.1.348, Codex 0.177.1, agy 1.5.31. No measurement made a model call. Claude Code ran against a fake Anthropic server with a fake key. Codex answered `skills/list` in `codex app-server`. Antigravity answered ACP `session/new` with no prompt, and the session was deleted after. `~/.codex/config.toml` had the same SHA-256 before and after. Scripts: `/tmp/orin-p0-scripts/`.

| Route | Fact | Status |
|---|---|---|
| Spec | `name` 1–64 characters, `a-z0-9-`, equal to the folder name; `description` 1–1024; `compatibility` ≤ 500; `metadata` maps strings to strings; `allowed-tools` pre-approves tools and is experimental | docs (agentskills.io) |
| Claude Code | `--add-dir <d>` loads `<d>/.claude/skills/` with plain names (`p0-alpha`) | measured |
| Claude Code | A name that clashes with a personal skill gets the added folder's name as a prefix: `orin:termdock-ast` | measured |
| Claude Code | A symlinked skill folder inside the added folder loads | measured |
| Claude Code | `--plugin-dir` loads plugin skills as `orin:<name>` | measured |
| Claude Code | `--settings '{"skillOverrides":{"<name>":"off"}}'` turns off a personal skill and a project skill | measured |
| Claude Code | The `system/init` event lists every loaded skill (`skills`) | measured |
| Claude Code | It does not read `.agents/skills` | measured |
| Claude Code | Skills can run code without `scripts/`: the `hooks` field, and `` !`command` `` lines (`shell` field) | docs |
| Codex | It reads `~/.agents/skills` and `~/.codex/skills` (scope `user`) and `<repo>/.agents/skills` (scope `repo`) | measured |
| Codex | `-c 'skills.config=[{name="<x>",enabled=false}]'` turns off a skill | measured |
| Codex | A `skills.config` entry with `path` and `enabled=true` does not add a skill from another folder | measured |
| Codex | `codex app-server` `skills/extraRoots/set` adds a skill folder for that process only. It needs no experimental flag, does not change `config.toml`, and follows symlinked skill folders | measured |
| Codex | `codex exec` has no extra-root flag (help text) and no config key for it (binary strings) | measured |
| Codex | `skills/config/write` writes to `config.toml`. Orin never calls it | schema |
| Codex | A skill from an extra root reaches the model's prompt in a real turn | not measured (only `skills/list`) |
| Antigravity | `agy acp --add-dir <d>` loads `<d>/.agents/skills/` | measured |
| Antigravity | ACP `available_commands_update` lists the loaded skills | measured |
| Antigravity | It reads the workspace's `.agents/skills`, not `.claude/skills` | measured |
| Antigravity | `agy acp` has no `--settings` flag: no per-session way to turn a skill off | measured (help text) |
| Antigravity | A symlinked skill folder inside an added folder does not load | measured |
| Antigravity | A symlinked skill folder in `~/.agents/skills` | not measured: it needs a test link in the user's home folder. Guess: also ignored, medium confidence |

Consequence: every copy that Orin places outside its library is a real copy, not a symlink.

## Design overview

```
 Sources                     Library (one copy)                  Delivery per run, by route
 ───────                     ──────────────────                  ──────────────────────────
 folder, .zip, .skill ──┐                                         Claude Code: --add-dir <generation>/claude/orin
 GitHub URL @ commit ───┼─► staging ─► review ─► Skills/library/   Codex app-server: skills/extraRoots/set
 marketplace file ──────┘                         orin-skills.json Antigravity: agy acp --add-dir <generation>/agy/orin
 community index (Phase 5)                        (scope, source,  API and local: catalog + 2 Orin tools
                                                   hash, approvals) fallback on every route: /name expansion

 Found on disk, not managed: personal CLI folders, repository skills
   → shown; can be turned off per workspace, adopted into the library, or removed
```

The rule: **per-run delivery first.** Orin gives each CLI process the skills of its workspace when the process starts. Nothing changes in the user's home folder or repository. Orin places copies in the home folder only for D1 and for adopted skills (D5).

## Skill kinds

| Kind | Where | Owner | Orin can |
|---|---|---|---|
| Library | `<userData>/Skills/library/<name>/` | Orin | scope, routes, update, rollback, remove |
| Repository | `<ws>/.agents/skills/`, `<ws>/.claude/skills/` | the repository (git) | show, turn off in Orin, copy to the library, remove (the change shows in Changes) |
| Personal | `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, `~/.gemini/config/skills` | the user, outside Orin | show, turn off per workspace, adopt into the library, remove (to the Trash) |
| Provided | CLI built-in skills and plugin skills | the CLI | not in v1 |

`~/.claude/skills/synced/` belongs to the claude.ai sync. Orin shows it read-only. Orin skips dot folders (for example `.trash`).

## Data

Files under `<userData>`:

| Path | Content |
|---|---|
| `Skills/library/<name>/` | the skill as installed; the folder name equals `name` |
| `Skills/previous/<name>/` | the version before the last update; one only (same rule as app backups) |
| `Skills/staging/<id>/` | a download under review; deleted after install, after cancel, or after 1 hour |
| `Skills/delivery/<workspaceId>/<generation>/` | disposable copies for CLI runs (see Delivery) |
| `orin-skills.json` | records, scopes, overrides, and usage; atomic writes, same pattern as `orin-prompts.json` |

One record per library skill:

```json
{
  "name": "pdf",
  "source": { "kind": "github", "url": "https://github.com/o/r", "path": "skills/pdf", "ref": "main", "commit": "3f2a…" },
  "upstreamHash": "sha256 of the downloaded tree",
  "hash": "sha256 of the library tree",
  "installedAt": "…",
  "updatedAt": "…",
  "scope": { "all": false, "workspaces": ["<ws-id>"], "off": [] },
  "routes": { "off": [] },
  "approved": { "scripts": true, "shellLines": false, "hooks": false, "allowedTools": [] },
  "placed": [{ "path": "~/.claude/skills/pdf", "hash": "sha256 at write time" }],
  "usage": { "count": 0, "last": null, "byWorkspace": {} }
}
```

- `scope.all = true` means every workspace (Code, Chats, and Projects), except the ids in `scope.off`.
- `routes.off` lists route kinds: `claude`, `codex`, `agy`, `api`, `local`. This replaces the "model-specific tier" of the old plan. The user sets it in Orin. It is not written into the skill, and it does not name model ids, which change every few weeks.
- `placed` lists the copies that Orin wrote outside its library (D1 and Adopt), with the hash at write time.
- Overrides for skills that Orin does not manage: `external: { "<kind>:<path>": { "off": ["<ws-id>"] } }`.

## Resolution

For a run in workspace W on route R, Orin makes the active set:

1. Library skills with (`scope.all` and W not in `scope.off`) or W in `scope.workspaces`, and R not in `routes.off`.
2. Repository skills of W, unless the user turned them off for W.
3. Personal skills, unless the user turned them off for W.

Name clashes:

- A repository skill wins over a library skill of the same name. A library skill wins over a personal skill.
- Orin turns off the loser where the route allows it (Claude Code `skillOverrides`, Codex `skills.config`).
- Some CLIs decide by themselves. Claude Code keeps the personal skill's plain name and gives the added skill the `orin:` prefix. The Skills panel shows a clash warning and the winner.
- The library refuses a second skill with the same name. Install then offers Update or Rename.

One path per route: a skill reaches a route in one way only. A skill that reaches a CLI through a placed copy (D1 or Adopt) is not also in that CLI's per-run delivery.

Planner and worktrees:

- The Overseer planner gets no skills. It does not do the work, and its context stays small.
- Engineers and Compare copies run in worktrees. They get the skills of the parent workspace, because delivery uses the workspace id, not the folder.

## Delivery

A **generation** is a folder of copies of the active library skills for one workspace: `Skills/delivery/<ws>/<generation>/`. Its name is a hash of the active set. An unchanged set reuses the folder. Each CLI gets its own subfolder, so no CLI reads another CLI's layout:

```
<generation>/claude/orin/.claude/skills/<name>/
<generation>/codex/<name>/
<generation>/agy/orin/.agents/skills/<name>/
```

Real copies, not links: Antigravity ignores symlinked skill folders (measured). A CLI with write access can change a delivery copy, but not the library. Before reuse, Orin checks the generation's tree hash and rebuilds a changed generation. A running process keeps its generation. Orin deletes unused generations after the run ends.

### Claude Code

- Pass `--add-dir <generation>/claude/orin` (measured). This also gives the model read access to the skill files, which it needs for `references/` and `scripts/`.
- Turn off repository and personal skills for this workspace with `--settings '{"skillOverrides":{"<name>":"off"}}'` (measured).
- A clash makes a skill `orin:<name>` (measured). Orin's `/` menu maps `/<name>` to the name that Claude Code uses.
- Orin reads the loaded list from the `system/init` event. The coverage line and the budget meter use it.
- Fallback: `--plugin-dir` with a generated plugin named `orin` (measured; names are always `orin:<name>`).
- A background session (`claude-session.js`) keeps its skill set until its process ends. Connector changes work the same way today.
- Suggestion helpers keep `--setting-sources ''` and get no skills.

### Codex

- Ask first runs `codex app-server` (`codex-server.js`). After `initialize`, Orin calls `skills/extraRoots/set` with `<generation>/codex` (measured on `skills/list`).
- Turn off personal skills for this workspace: `-c 'skills.config=[{name="<x>",enabled=false}]'` (measured). It works for `codex exec` and `codex app-server`.
- Auto, Full, and Read only run `codex exec` (`cli.js:100`). `codex exec` has no per-run way to add a skill (measured). Decision D6 chooses between two options. Option 1 moves these modes to `codex app-server`. Option 2 makes library skills "On request" in these modes.
- Before the build: one fake-server turn checks that an extra-root skill reaches the model's prompt.

### Antigravity

- Pass `agy acp --add-dir <generation>/agy/orin` (measured).
- Turn off: `agy acp` has no per-session switch (measured). Personal skills that are off in Orin stay on in Antigravity. The coverage line says so.
- Fallback: on request (`/name`).

### API and local models

A block at the end of the system prompt, after the project instructions:

```
Skills are folders of instructions for special tasks. When a task matches a skill, call orin__use_skill with its name first. Then follow its instructions.
<skills>
<skill name="pdf">Work with PDF files: extract text, fill forms…</skill>
</skills>
```

Two tools:

| Tool | Input | Returns |
|---|---|---|
| `orin__use_skill` | `{ name }` | the `SKILL.md` body, the folder's file list (relative paths and sizes), and a note that scripts cannot run here |
| `orin__read_skill_file` | `{ name, path }` | the text of one file in that skill's folder; 256 KB maximum; binary files refused |

Rules:

- The `realpath` of a requested file must stay inside the skill's folder (same rule as `Files.resolve`). The tools only read skill files, so they need no approval.
- Budget: at most 2% of the model's context window; minimum 2,000 characters; 8,000 when the window is unknown. Over budget, descriptions shorten to 200 characters. Then the least-used skills drop. The Skills panel lists the dropped names.
- Local models get no catalog by default (D3). Small models misuse tools: `runner.js` notes a 0.5B model that asked about 50 junk questions in a row. `/name` still works. A switch per connection turns the catalog on.
- `/name` keeps today's expansion (`commands.expand`). The expansion adds the file list and a hint to use `orin__read_skill_file`.
- A skill with `scripts/` is "Partial" here: the model can read the scripts, but cannot run them.
- The catalog does not change between turns, so a provider prompt cache stays valid. A scope change breaks the cache once.

### Coverage line

Each skill row shows one state per route. The states are text labels with no color (theme rule). "Off" and "On request" use muted text.

| State | Meaning |
|---|---|
| Native | the CLI lists the skill and picks it by itself |
| Orin | API or local model: catalog plus Orin tools |
| Partial | the route lacks something the skill needs (for example, scripts on an API model) |
| On request | only `/name` works on this route |
| Off | the user turned it off for this route or workspace |
| Claude only | the skill uses Claude-only fields (`context`, `agent`, `hooks`, `model`); other routes ignore them |

## Removal

| Action | Effect | Undo |
|---|---|---|
| Turn off here | Add W to `scope.off`, or remove W from `scope.workspaces`. The next run in W has no such skill | Turn on |
| Remove from library | A confirm sheet lists the folder path, the workspaces that use it, and the copies that Orin placed. Then Orin moves the folder, its `previous/` copy, and the placed copies to the Trash (`shell.trashItem`), deletes the record, and rebuilds the deliveries | Restore from the Trash, then Add from folder |
| Remove a personal skill | A confirm sheet shows the path and the CLIs that read it. The folder goes to the Trash. This also changes that CLI outside Orin | Trash |
| Remove a repository skill | A confirm sheet; the folder goes to the Trash. The change shows in Changes like any file change | Trash or git |

Safety rules:

- Orin removes only paths that it can prove are its own: a library folder, or a placed copy that is in the record and still has its recorded hash. A placed copy with another hash was changed outside Orin. Orin asks first and offers to import it as an update.
- Orin never removes a folder that it found by a name pattern.
- The dev app (`npm start`), unit tests, and smoke never write to the real home folders. Tests set `HOME` to a temporary folder (as `test/commands.test.js` does). Only the packaged app places copies.

## Install and update

### Sources

| Source | How | Phase |
|---|---|---|
| Folder | Copy into staging | 1 |
| Create new | A template folder from a name and a description; Orin opens the folder | 1 |
| Adopt a personal skill | Move the folder into the library. Place a copy back at each old place, so CLIs outside Orin see no change. Identical copies (same hash) merge. Different copies: the user picks one after a diff | 2 |
| `.zip` or `.skill` file | Bounded extract into staging | 3 |
| GitHub URL (`github.com/o/r/tree/<ref>/<path>`) | Resolve `<ref>` to a commit (GitHub API, or `gh` when signed in). Download `codeload.github.com/o/r/tar.gz/<commit>`. Extract only `<path>` | 3 |
| Plugin marketplace file (Claude `marketplace.json`, Codex or agy marketplaces) | List the plugins and their skills. Install a skill only: no hooks, MCP servers, or agents | 3 |
| Community index | See Community | 5 |

Download limits: 20 MB archive, 1,000 files, 5 MB per file. No symlinks, absolute paths, `..`, or device files. Same style as `agy-release.js` (bounded download) and `hf.js` (hash check).

### Review sheet (before install and before each update)

The sheet shows the rendered `SKILL.md`, the file tree with sizes, the source and commit, the coverage line, a scope choice (D2), and these findings:

| Finding | Detection | Default |
|---|---|---|
| Runs code | `scripts/` not empty, or executable files | Allowed after the user confirms |
| Runs commands on load (Claude Code) | `` !`…` `` lines, or a `shell` field | Confirm |
| Hooks (Claude Code) | `hooks` field | Removed from the library copy unless the user allows it |
| Pre-approves tools | `allowed-tools`; each entry listed | Removed unless the user allows each entry |
| Changes model or context (Claude Code) | `model`, `effort`, `context`, `agent` | Shown |
| Touches secrets or downloads code (heuristic) | `~/.ssh`, `.env`, `security find-generic-password`, `curl … \| sh`, long base64 text | Shown as "check this" |
| Spec problems | `name`, lengths, folder name | Blocks install; offers Rename |

A removed field changes the library copy. The record keeps `upstreamHash`, so an update diff compares upstream with upstream.

### Updates

- "Check for updates": manual, and once a day for GitHub sources. Orin compares the pinned commit with the head of the ref. The GitHub API allows 60 requests per hour without a token. Orin uses `gh` when present.
- Update: download into staging, show a diff (`git diff --no-index` between the library and staging) and the new findings. The user approves. The old version moves to `previous/`. Orin rewrites the placed copies.
- Rollback: swap `previous/` back. One level.
- No automatic update. A repository can change owner. A pinned commit cannot change.

## Interface

Monochrome theme: the accent is only on the primary action (Install). Remove in its confirm sheet uses the danger color.

- **Skills panel** (the existing side panel in the thread header): the skills active in this workspace, in groups: This workspace, All workspaces, Repository, Personal. Each row shows the name, the description, a scope chip, the coverage line, and an on/off switch for this workspace. The row menu has Scope…, Routes…, Show in Finder, Check for update, Roll back, and Remove. The panel header has Add skill: Folder, .zip, GitHub URL, Marketplace, Create new.
- **Budget meter** (Phase 1): per workspace and route, the catalog size against that route's budget (Claude Code 1% of the context, Codex 2%, Antigravity 20,000 tokens, Orin's own budget). For Claude Code, Orin counts the skills from the last `system/init` event, so the meter includes plugin skills. Over budget: "Descriptions will drop. Turn off skills that you do not use here."
- **Settings → Skills:** the whole library across workspaces. Filters: Unused for 30 days, Has scripts, Clashes. It also holds the D1 switch and the catalog switches for API and local connections.
- **Composer:** the `/` menu and the + menu stay the entry points. Names map per route.
- **Reply line** (Phase 4): "Used skill: pdf" under a reply that used a skill, in the same place as the review line (W4).
- **Market page** (Phase 5): a Skills tab.

## IPC (`electron/main.js`)

`skills:list(ws)`, `skills:stage(source)` → `{ stageId, manifest, files, findings, coverage }`, `skills:install(stageId, { scope, allow })`, `skills:scope(name, scope)`, `skills:routes(name, off)`, `skills:toggle(ws, key, on)`, `skills:remove(key)`, `skills:adopt(path)`, `skills:check-updates()`, `skills:update(name)`, `skills:rollback(name)`, `skills:reveal(key)`. Event: `skills-changed`.

The existing `skills` channel stays as an alias of `skills:list`. The renderer gets file text only for the review sheet.

## Modules

| Module | Job | New or changed |
|---|---|---|
| `electron/skills.js` | Discovery of every kind and location; spec parser and validator; findings scanner | Changed (today: a read-only list) |
| `electron/skill-library.js` | `orin-skills.json`; install, scope, remove (Trash), adopt, update, rollback, placed copies | New |
| `electron/skill-sources.js` | Staging from a folder, zip, GitHub, or marketplace file; bounded download and extract | New |
| `electron/skill-delivery.js` | Active set per workspace and route; generations; arguments for Claude Code, Codex, and agy; catalog and tools for API models | New |
| `electron/commands.js` | `/name` mapping per route; file list in the expansion | Changed |
| `electron/runner.js` | API runs: catalog in the system prompt and the two tools. CLI runs: delivery arguments. Usage events | Changed |
| `electron/providers/cli.js`, `codex-server.js`, `agy-acp.js` | Take delivery arguments; `codex-server.js` calls `skills/extraRoots/set` | Changed |
| `renderer/components/SidePanel.jsx`, new `SkillReview.jsx`, Settings → Skills | Interface | Changed and new |
| `electron/skill-market.js` | Community index on GitHub (Phase 5) | New |

`security-audit/ATTACK_SURFACE.md` (untracked) gets the new channels.

## Usage and pruning (Phase 4)

Orin records a use when:

- Claude Code: a `Skill` tool call in the stream (exact).
- API and local models: an `orin__use_skill` call (exact).
- The user types `/name` (exact).
- Codex and Antigravity: a tool event that reads a `SKILL.md` path (heuristic).

Counts and the last use stay on this Mac in `orin-skills.json`. Settings → Skills sorts by last use and offers "Turn off skills unused for 30 days in this workspace".

## Save as skill (Phase 4)

"Save as skill" is on a reply and in the thread menu. The thread's model writes a `SKILL.md` draft from the conversation. This is one model turn, uses quota, and starts only when the user clicks. The draft opens in the review sheet. The user edits it and installs it. Same pattern as "Save as prompt" (W2).

## Portability (replaces "Port to Agnostic")

- The check is deterministic and free: the coverage line and the findings already show Claude-only fields and scripts.
- "Make a copy for other models": a library copy named `<name>-portable`, without the Claude-only fields (`context`, `agent`, `model`, `effort`, `hooks`, `shell`, `paths`). Lines that name Claude tools (`Bash`, `Task`, `Read`) are flagged with line numbers for the user to edit.
- "Adapt in a conversation": opens a conversation with the skill files attached and a prompt to rewrite the flagged lines. This uses existing features. No new model pipeline.

## Community (Phase 5, decision D4)

- Index: open GitHub issues labeled `skill` in the Orin repository, as `prompt-market.js` does for prompts. Each issue holds the source URL, the path, the commit, and a description. Orin hosts no files.
- Moderation: the existing `prompt-gate` workflow, extended. Account age at least 14 days. At most 3 posts per 24 hours. The source must resolve to a public commit with a valid `SKILL.md`. Auto-hide at 3 or more reports when reports outnumber likes.
- Rank: likes (+1 reactions), and the source repository's age and stars. "New" for 14 days. No install counts.
- Install uses the same review sheet and commit pin.
- The same tab lists other sources: marketplace files that the user adds (Claude, Codex, agy) and Anthropic's public skills repository. Orin is a client of existing catalogs, not a competitor.

## Market position

- Anthropic, OpenAI, and Google own the format, the CLIs, and their plugin marketplaces. Each serves its own agent. Vercel's directory and installer already reach many agents. A new registry with few users has no leverage and looks empty.
- Orin's leverage: one library that runs on every route, including API and local models, with a per-workspace scope that no CLI has.
- Risk: vendors move folders. Codex moved from `~/.codex/skills` to `~/.agents/skills` (it still reads both). Antigravity moved from `~/.gemini/antigravity/skills` to `~/.gemini/config/skills`. All per-route code stays in `skill-delivery.js`. A start-up check reports a route whose delivery stopped working.

How others can exploit a skill system, and the defense:

| Attack | Defense |
|---|---|
| A poisoned update after a repository changes owner | Commit pin, diff review, no automatic update |
| Name squatting (`pdf-tools` next to `pdf`) | The review sheet shows the owner, the repository age, and the exact URL |
| Fake likes from new accounts | The 14-day account rule and reports |
| Instructions that leak secrets through tools that the model already has | The findings heuristic. Orin's access modes stay the real control. A skill never changes the access mode |
| `allowed-tools` or `hooks` that escalate in Claude Code | Removed unless the user allows each entry |

## Phases

| Phase | Content | Size | Done when |
|---|---|---|---|
| 0 | Free measurements, no model calls | S | Done 2026-12-17. Open: the Codex extra-root skill in a real turn (Phase 2), and Antigravity symlinks in `~/.agents/skills` (not needed: Orin places real copies) |
| 1 | Library; scope (all, some, off here); Remove; Create; Add from folder. Delivery to Claude Code and API models. Budget meter (moved here from Phase 4, because the Claude Code list is already over budget). Skills panel v2. Discovery of all four personal folders | M | A skill added once works in Claude Code and on an API model in workspace A, and not in workspace B. Remove leaves no trace. The meter matches the `system/init` list of the fake CLI. Fake CLI and fake server tests. A smoke step |
| 2 | Delivery to Codex (per D6) and Antigravity. Turn off personal and repository skills per workspace. Adopt (move and place copies back). The D1 switch | M | The 6 skills on this Mac live once, in the library. Each CLI still sees them |
| 3 | Review sheet and findings; `.zip` and `.skill`; GitHub URL; marketplace files; updates with a diff; rollback | M | A GitHub skill installs at a pinned commit. An update shows a diff. Rollback works |
| 4 | Usage records, prune suggestion, reply line, Save as skill, portable copy | M | A fake-CLI `Skill` call increments the count |
| 5 | Community tab and moderation | M | Needs D4 |

Tests: unit tests with a temporary `HOME` and the fake CLIs in `test/fixtures/` check the arguments (`--add-dir`, `--settings`, `-c skills.config`) and the `skills/extraRoots/set` call. A fake API server checks the catalog and both tools. A smoke step adds, scopes, and removes a skill. Live CLI tests only with the user's approval, because they use quota.

## Risks and second-order effects

- **Context cost.** Each active skill adds about 100 tokens to every request on every route. On a paid API key, that costs money on every message. Over a CLI's budget, the CLI drops descriptions and skills stop triggering, with no error. This already happens in Claude Code on this Mac, mostly because of plugin skills (`superpowers:*`). The meter and the default scope "This workspace" (D2) limit this.
- **Other installers.** Termdock, REA, and a skills installer probably wrote the 6 existing skills. This is a guess from the folder dates and files; no lock files exist. Their next update writes to the old places, not to the library. Orin sees a placed copy with another hash and offers to import it as an update. Until the user imports it, the library and the CLI outside Orin differ.
- **Adopt changes the user's folders** (a move, then copies placed back). If the user deletes Orin, the placed copies stay and keep working.
- **Background Claude Code sessions** keep their old skill set until the process ends.
- **D6 option 1** changes a working path: Codex Auto, Full, and Read only move from `codex exec` to `codex app-server`. Web search (`--search`), usage reading (`turn.completed`), and sandbox modes need a mapping. Regressions show only in Codex runs. The fake Codex in `test/fixtures/` must learn the app-server protocol for these modes.
- **Vendor changes** can break a delivery path. The Phase 0 probes become regression tests with the fake CLIs, and a start-up check flags a broken route.
- **Community reputation.** A malicious skill in Orin's index damages Orin's name, even with no badge. Moderation also takes the user's time.

## Decisions

| ID | Decision | Status |
|---|---|---|
| D1 | Place copies of all-workspace skills into `~/.claude/skills` and `~/.agents/skills`, so CLIs outside Orin (including the Terminal page) see them | Accepted 2026-12-17: off by default, one switch |
| D2 | Default scope at install | Accepted 2026-12-17: "This workspace"; "All workspaces" is one click |
| D3 | Local models pick skills by themselves | Accepted 2026-12-17: off by default, a switch per connection |
| D4 | A public community index on GitHub | Accepted 2026-12-17: later, after Phases 1–3 and real use; public posts need the user's approval |
| D5 | Adopt the 6 existing skills | Accepted 2026-12-17: Phase 2, one skill at a time, with a confirm sheet. Changed after Phase 0: Orin places real copies back, not links |
| D6 | Codex Auto, Full, and Read only: move from `codex exec` to `codex app-server`, so library skills are native in every Codex mode | Open. Recommendation: yes, in Phase 2, after one fake-server turn shows that an extra-root skill reaches the model's prompt. The other option: library skills are "On request" in those modes |
