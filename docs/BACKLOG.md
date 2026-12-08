# Backlog

Work that Orin can build now with no new decision. An agent can work this file in a loop. Plans that need decisions, money, or outside parties are in [ROADMAP.md](ROADMAP.md).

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
- Do not run live CLI tests. They cost plan quota (see `CLAUDE.md`). Use the fake CLIs in `test/fixtures/`.
- Do not install the app. Installing quits Orin and ends the conversation. Leave the install to the user, or use the launchd handoff only when the user approves it.
- Stop the loop after three items with no `done` result. Report why.

Status values: `ready`, `in progress`, `done (<commit>)`, `blocked: <reason>`, `needs-decision`.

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
| B8 | Orin connectors for Codex and Antigravity runs. Today only Claude Code and API models get the user's connectors. Use Codex's MCP config option and the `mcpServers` field of ACP `session/new` for Antigravity. | A Codex run can call an enabled Orin connector. Fake CLI test. | M | done (7209bcb) |
| B9 | Local models: when `cmake` or the Xcode Command Line Tools are missing, show "Needs developer tools" with the install command, instead of an Install button that fails. | The Install button is replaced on a Mac without `cmake`. Unit test on the status. | S | done (e947dd4) |
| B10 | Subscriptions page: Codex shows "No plan reading" when no recent Codex session file exists. Show why, and when the next reading can come. | The note names the cause. Codex now reads the account through `account/rateLimits/read`, so a reading shows before the first reply. | S | done (7cbd30a) |
| B11 | Conversation export and import (JSON and Markdown), from the thread menu. Import makes a new thread that replays the transcript. | Round trip keeps text, tool calls, and files. Unit test. | M | done (b3c007f) |
| B12 | `/compact` for API and local models: summarize earlier turns with the same model and keep the summary as the replay start. | A long API thread compacts and continues. Unit test with a fake server. | M | done (9e61728) |
| B13 | Usage history: a page with tokens and cost per day for each connection, from saved `usage` on replies and catalog prices. | The page shows the last 30 days. | M | blocked: saved `usage` is only the context size of the last call (no input/output split, earlier tool-loop calls missing), so cost per day would be wrong; needs B20 first |
| B20 | Record per-turn token totals on API and local replies: input, cached input, and output tokens, summed over every call of the tool loop (`usage.turn`). Keep `usage.used` for the ring. | A fake-server test with a two-call tool loop saves the summed totals. | S | ready |
| B21 | `test/background.test.js` waits 4 s for events; under a load average above about 10 the "Stop of a reply keeps the process" test times out. Find the slow step and make the wait event-driven, or scale the timeout. | The background tests pass 5 runs in a row while `npm run smoke` runs in parallel. | S | ready |
| B19 | Review the ten remaining moderate advisories in the electron-builder dependency tree and replace or constrain affected build tools without breaking macOS packaging. | `npm audit` has no moderate-or-higher findings, or the remaining findings have documented mitigations and a tracked upstream fix. | M | done (mitigation documented in AUDIT-2026-12-05.md; recheck at electron-builder 27) |
| B14 | Background tasks: verify Stop on a reply against the real Claude Code `interrupt`. This needs one live Haiku test. | The real CLI sends a `result` after `interrupt`, or the 10 s fallback is confirmed. | S | done (measured: `result` about 30 ms after `interrupt`; tasks keep running) |
| B15 | Overseer phase 2: a planner (Opus or Fable) that cannot edit files and engineers of any model family in their own git worktrees. Design: `docs/superpowers/specs/2026-12-07-overseer-planner-design.md`. | v1 as in the design: one engineer at a time, budgets, run page, Apply and Discard. | L | done v1 (b944d6a, b1a4f4d; live run passed) |
| B22 | Planner v2: up to 3 engineers at once, a reviewer from a different model family for each diff, and engineer conversations grouped under their run in the sidebar. | Two tasks run in parallel in a fake-CLI test; the reviewer's verdict appears in the result packet. | L | ready |
| B16 | Release v0.7.0. A `v*` tag publishes a public DMG. | — | S | waiting: approved by the user for after the open kinks are fixed and the build has a few days of daily use |
