# Backlog

Work that Orchestaff can build now with no new decision. An agent can work this file in a loop. Plans that need decisions, money, or outside parties are in [ROADMAP.md](ROADMAP.md).

## Loop protocol

Use this protocol for each iteration (for example `/loop work the next item in docs/BACKLOG.md`):

1. Take the first item with status `ready`, from top to bottom.
2. Read the files that the item names. Read `docs/ARCHITECTURE.md` if you have not read it in this session.
3. Build the item. Keep the change inside the item's scope.
4. Run `npm test` and `npm run smoke`. Add a test or a smoke step for the new behavior.
5. When both pass, commit to `main` and push. Set the status to `done (<commit>)`.
6. When the item fails two times, set the status to `blocked: <one-line reason>`, and take the next item.
7. At the end of each iteration, add one new `ready` item if you found a real problem or a clear improvement. Put it at the correct priority.

Rules:

- Do not take items with the status `needs-decision`. Ask the user.
- Do not run live CLI tests. They cost plan quota (see `AGENTS.md`). Use the fake CLIs in `test/fixtures/`.
- Do not install the app. Installing quits Orchestaff and ends the conversation. Leave the install to the user, or use the launchd handoff only when the user approves it.
- Stop the loop after three items with no `done` result. Report why.

Status values: `ready`, `in progress`, `done (<commit>)`, `blocked: <reason>`, `needs-decision`.

## Pre-install fixes (2026-12-07)

Every known kink, fixed one by one before the next install. Status: `todo`, `done (<commit>)`, `user check` (only the user can verify it), or `no fix: <reason>`.

| ID | Kink | Fix | Status |
|---|---|---|---|
| K1 | Planner: engineer conversations show in the sidebar as normal conversations and clutter it. | Hide engineer conversations from the sidebar list; open them from the run panel. | done (46b4265) |
| K2 | Planner: deleting a planner conversation, an engineer conversation, or the workspace leaves worktrees and branches, or a running engineer. | Discard the run (stop the engineer, remove worktrees and branches) on delete. | done (46b4265) |
| K3 | Planner: Claude Code engineers in Auto cannot run shell commands, so they cannot run tests. | Rank Claude Code engineers after other engineers of the same strength unless the access mode is Full; say so in the result. | done (46b4265) |
| K4 | Global `:focus-visible` sets `border-radius: 6px`, so a focused element changes its corner shape (an odd highlight). | Remove the radius from the global rule; the outline follows each element's own corners. Guard in `styles.test.js`. | done (46b4265) |
| K5 | Terminal: the tmux status bar uses tmux's default green, against the monochrome theme. | Set a monochrome status style on Orchestaff's own tmux session only. | done (46b4265) |
| K6 | File viewer: the PDF toolbar shows the blob id instead of the file name. | Serve the PDF from a private `orin-file:` URL whose path ends in the file name. | done (46b4265) |
| K7 | Smoke: one stalled page call (a disposed PDF frame) hung the smoke run for 10 minutes. | A time limit on every page call in the smoke helpers. | done (fd6dee2) |
| K8 | Smoke: steps time out at random when the Mac is busy (load average above 10). | Scale wait times with the load average. | done (fd6dee2) |
| K9 | Unit: the background-task tests time out under load (B21). | Same scaling for their event waits. | done (fd6dee2) |
| K10 | Per-turn token totals are not saved (B20), so the planner budget counts bytes and B13 is blocked. | Save `usage.turn` (input, cached, output, summed over a tool loop) for API and Claude Code replies. | done (a6ea8e4) |
| K11 | Antigravity Read only: not verified that agy's plan mode blocks edits. | One tiny live agy turn in Read only that asks for a file edit. | done (live 2026-12-07: agy tried a shell command, Orchestaff declined it, no file was made) |
| K12 | Codex and Antigravity connectors (B8) are tested only with fake CLIs. | One tiny live turn each that calls a stdio test connector. | done (4e235e3; live: Codex, Antigravity Full and Auto, and Claude Code Auto each read the test note, with the secret from the environment or stdin) |
| K13 | Antigravity signed-out error patterns are guesses. | Only a signed-out agy can show the real text. | done (measured: agy with no sign-in fails with \"Authentication required\"; Orchestaff's pattern matches and shows the `agy` command) |
| K14 | Attach → Take screenshot is not verified (needs Screen Recording permission for Orchestaff). | Try it after the install. | no fix: removed at the user's request (without Screen Recording permission it captured only the wallpaper) |
| K15 | Full-screen Show in Finder file sheet is not verified. | Try it after the install. | user check |
| K16 | Found by K12: in Auto, Codex refused connector calls (`approval_policy=never`), and Claude Code and Antigravity ask permission for connector tools, which Orchestaff refuses outside Ask first. | Auto and Full approve the connectors the user turned on in Orchestaff: Codex `default_tools_approval_mode="approve"`, Claude Code `--allowedTools mcp__<name>`, Antigravity trusts only those tools. Read only still refuses. | done (4e235e3) |

## Items

| ID | Item | Done when | Size | Status |
|---|---|---|---|---|
| B1 | Market page v1: a Market page that lists open and closed models from the models.dev catalog (already downloaded daily) and the free OpenRouter model list (`/api/v1/models`, no key). Show price per million tokens, context size, open weights, release date, and how to use each model: subscription CLI, API key, or OpenRouter. Refresh when the page opens and every 6 hours. | The page lists models with filters (open/closed, provider, price). A model with a ready connection has "Use in a new conversation". | M | done (b49e51a) |
| B17 | Update vulnerable transitive packages reported by `npm audit --omit=dev`: `@hono/node-server`, `hono`, and `cross-spawn`. | Production dependency audit reports no high or critical issues; tests and smoke pass. | S | done (be7dca1) |
| B18 | Update vulnerable build and development dependencies reported by `npm audit`, including high-severity `dompurify` and `tar`, while keeping Electron 43 for macOS 12. | Full dependency audit reports no high or critical issues; tests and smoke pass. | S | done (576577e) |
| B2 | Smoke flakes: the Terminal (tmux) step and the "narrow panes hide overflowing suggestion chips" step each fail about 1 run in 3. Find the root cause (timing) and fix it. | 5 smoke runs in a row pass. | S | done (1145007) |
| B3 | Find: search collapsed thinking and tool output. When a match is in a closed block, open the block and show the match. | ⌘F finds text in a closed tool output and opens it. Smoke step. | M | done (bbb83ff) |
| B4 | Sidebar search: in a result, show a short snippet of the matched message text, and open the conversation scrolled to that message. | Clicking a text result opens the thread at the message, with the words highlighted. | M | done (3631203) |
| B5 | Keyboard shortcut to focus the sidebar search (⌘K). Esc returns focus to the composer. | ⌘K focuses the field. Menu entry in View. | S | done (b6f779b) |
| B6 | Settings → Models: list connection families removed from the model menu, with Restore for each one. | Restore brings one family back without restoring the others. | S | done (ffa144e) |
| B7 | Sign in button for Gemini CLI and GitHub Copilot, like Claude Code and Codex, if each CLI has a non-interactive login command. If one has none, show the Terminal command to copy. | Signed-out Gemini or Copilot replies show Sign in or the command. | S | done (fdb7ddc) |
| B8 | Orchestaff connectors for Codex and Antigravity runs. Today only Claude Code and API models get the user's connectors. Use Codex's MCP config option and the `mcpServers` field of ACP `session/new` for Antigravity. | A Codex run can call an enabled Orchestaff connector. Fake CLI test. | M | done (7209bcb) |
| B9 | Local models: when `cmake` or the Xcode Command Line Tools are missing, show "Needs developer tools" with the install command, instead of an Install button that fails. | The Install button is replaced on a Mac without `cmake`. Unit test on the status. | S | done (e947dd4) |
| B10 | Subscriptions page: Codex shows "No plan reading" when no recent Codex session file exists. Show why, and when the next reading can come. | The note names the cause. Codex now reads the account through `account/rateLimits/read`, so a reading shows before the first reply. | S | done (7cbd30a) |
| B11 | Conversation export and import (JSON and Markdown), from the thread menu. Import makes a new thread that replays the transcript. | Round trip keeps text, tool calls, and files. Unit test. | M | done (b3c007f) |
| B12 | `/compact` for API and local models: summarize earlier turns with the same model and keep the summary as the replay start. | A long API thread compacts and continues. Unit test with a fake server. | M | done (9e61728) |
| B13 | Usage: Settings → Usage shows the tokens and estimated API cost of the current month for each connection and model, from a daily log that does not depend on conversations. Split approved 2026-12-26: the current month is Free, and the history by model and project is Pro. | The page shows this month. A deleted conversation keeps its totals. Only the official edition can read older days. | M | done (d5bb744; the history page is in the private repository) |
| B20 | Record per-turn token totals on API and local replies: input, cached input, and output tokens, summed over every call of the tool loop (`usage.turn`). Keep `usage.used` for the ring. | A fake-server test with a two-call tool loop saves the summed totals. | S | done (a6ea8e4, as K10) |
| B21 | `test/background.test.js` waits 4 s for events; under a load average above about 10 the "Stop of a reply keeps the process" test times out. Find the slow step and make the wait event-driven, or scale the timeout. | The background tests pass 5 runs in a row while `npm run smoke` runs in parallel. | S | done (fd6dee2, as K9) |
| B19 | Review the ten remaining moderate advisories in the electron-builder dependency tree and replace or constrain affected build tools without breaking macOS packaging. | `npm audit` has no moderate-or-higher findings, or the remaining findings have documented mitigations and a tracked upstream fix. | M | done (mitigation documented in AUDIT-2026-12-05.md; recheck at electron-builder 27) |
| B14 | Background tasks: verify Stop on a reply against the real Claude Code `interrupt`. This needs one live Haiku test. | The real CLI sends a `result` after `interrupt`, or the 10 s fallback is confirmed. | S | done (measured: `result` about 30 ms after `interrupt`; tasks keep running) |
| B15 | Overseer phase 2: a planner (Opus or Fable) that cannot edit files and engineers of any model family in their own git worktrees. Design: `docs/superpowers/specs/2026-12-07-overseer-planner-design.md`. | v1 as in the design: one engineer at a time, budgets, run page, Apply and Discard. | L | done v1 (b944d6a, b1a4f4d; live run passed) |
| B22 | Planner v2: up to 3 engineers at once, a reviewer from a different model family for each diff, and engineer conversations grouped under their run in the sidebar. | Two tasks run in parallel in a fake-CLI test; the reviewer's verdict appears in the result packet. | L | part done: parallel engineers and the check command before a merge, in Orchestaff Pro (2026-12-22); the reviewer and the sidebar groups are open |
| B16 | Release v0.7.0. A `v*` tag publishes a public DMG. | — | S | done (v0.7.0 tag; the latest release is v0.9.0) |
| B23 | `/compact` overflow recovery for API and local models. | — | S | no fix: dropped 2026-12-26 at the user's request. Most providers compact by themselves; B24 replaces it. The existing `/compact` stays. |
| B24 | Ship: finish a long conversation. It commits and pushes what the user selects, writes a handoff, says if the conversation is safe to delete, and starts a new conversation from the handoff. Design: `docs/superpowers/specs/2026-12-26-ship-design.md`. | As in the design. | M | done (this commit) |
| B25 | Live Claude usage without a reply, and banked Codex resets in Settings → Subscriptions. Design: `docs/superpowers/specs/2026-12-26-subscriptions-design.md`. | As in the design, parts 1 and 2. | M | done (this commit) |
| B26 | Several accounts for one CLI, with a manual switch. Same design, part 3. The switch is approved; the pinned user interviews come first. | As in the design, part 3. | L | needs-decision |

## Workflow plan queue (2026-12-14)

From [WORKFLOW.md](WORKFLOW.md), re-ranked with measurements of the real data file (14 conversations, longest 46 messages, 1.9 MB, full save 16 ms, parse 15 ms on the 2017 i7).

| ID | Item | Status |
|---|---|---|
| W0 | Prompt library (book), Find keeps tool and thinking blocks closed (Details box), input jumps (⌥⌘↑/↓). | done (19ea6c0) |
| W1 | Draft recovery: unsent text and attachments in `orin-drafts.json`; a send clears only the sent text. | done (19ea6c0) |
| W2 | Prompt library in main (`orin-prompts.json`, the renderer keeps no data), `{{name}}` blanks, Save as prompt on a user message. | done (19ea6c0) |
| W3 | Model switch preview: the model picker says what the next model gets (resume, catch-up of N turns, or a transcript replay with N omitted turns). | removed 2026-12-20 at the user's request (the notes in the model menu) |
| W4 | Run review: each reply shows the files it changed and the test commands it ran, with pass or fail. | done (43e0a7b) |
| W5 | Indexed Find and windowed rendering for long conversations. | deferred: no conversation is over the 80-message page; revisit when one passes 500 messages |
| W6 | Storage change (database or split files). | no fix: a full save takes 16 ms on a 1.9 MB file |
| W7 | Side-by-side comparison of two models on the same context. | done (18250bd; user approved 2026-12-14) |
| W9 | Context dashboard. | no fix: the usage ring already shows the context size of the last reply and the plan windows |
| W8 | Hosted community prompt market (accounts, public likes, moderation). | done (this commit): GitHub issues with the `prompt` label; the label does not exist in the repository yet |

## Skills plan queue (2026-12-17)

From [the skills design](superpowers/specs/2026-12-17-skills-design.md). The user accepted D1 to D5 on 2026-12-17 and D6 on 2026-12-19. Work the items in order; each item names its phase in the design.

| ID | Item | Status |
|---|---|---|
| SK0 | Phase 0: measure how each CLI loads skills (no model calls). | done (results in the design and in ARCHITECTURE.md) |
| SK1 | Phase 1: library (`<userData>/Skills/library`, `orin-skills.json`), scope (all, some, off here), Remove to the Trash, Create, Add from folder; delivery to Claude Code (`--add-dir`) and API models (catalog, `orin__use_skill`, `orin__read_skill_file`); budget meter from `system/init`; Skills panel v2; discovery of all four personal folders. | done 2026-12-17 (fake CLI and fake server tests, smoke step; no live CLI test) |
| SK2 | Phase 2: delivery to Codex and Antigravity; turn off personal and repository skills per workspace, and the loser of a name clash (Claude Code `skillOverrides`, Codex `skills.config`); Adopt matching copies in place and opt in to sharing with terminal CLIs. | implemented 2026-12-19 (local fake servers and smoke, no live model calls) |
| SK3 | Phase 3: review sheet and findings, `.zip` and `.skill`, GitHub URL at a pinned commit, marketplace files, updates with a diff, rollback. | implemented 2026-12-19 (review, pinned GitHub source, one previous version) |
| SK4 | Phase 4: usage records, prune suggestion, reply line, Save as skill, portable copy. | implemented 2026-12-19 |
| SK5 | Community skills on GitHub issues labeled `skill`. Pinned review, public submission preview, reactions, reports, and moderation workflow. | Implemented. The default-branch workflow validates submissions and reconciles reports. |
| SK6 | Live skill market: index 9 official GitHub repositories, search `skills.sh`, folder-only installs at pinned commits, revision-based updates, rebuilt Discover UI. | implemented 2026-12-19 (fake servers, real tmux, smoke) |
| SK7 | Clean removal: one Remove dialog for library, external copies (including symlinks only), and bulk, Trash note, turn-off option, visible Remove buttons. | implemented 2026-12-19 (fake servers, real tmux, smoke) |

## Layout and focus (2026-12-19)

| ID | Item | Status |
|---|---|---|
| L1 | Chat layouts: 8 shared presets in `renderer/layouts.mjs`, CSS grid with row/column dividers, empty panes, `LayoutPicker`, Split Below (`⇧⌘D`), voice moved to `Fn`. | implemented 2026-12-19 (fake servers, real tmux, smoke) |
| L2 | tmux panes: split right/down, same 8 presets (new window instead of killing panes when shrinking), close pane confirmation, session-only mouse mode. | implemented 2026-12-19 (fake servers, real tmux, smoke) |
| F1 | Focus transcript: removed `●` bullets before replies and tools; input, thinking, tools, and output differ by marker, tone, and spacing. | implemented 2026-12-19 (fake servers, real tmux, smoke) |
