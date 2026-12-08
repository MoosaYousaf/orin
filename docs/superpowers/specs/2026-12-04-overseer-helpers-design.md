# Overseer phase 2: one main model with read-only helpers

Status: replaced by `2026-12-07-overseer-planner-design.md`. Date: 2026-12-04. The delegation test showed that optional delegation is not used.

## Intent

A model switch loses the prompt cache. The cache is the model's own computed keys and values. It stays on the provider's GPUs and is useless to any other model, so no funnel can carry it. Phase 1 of the Overseer switches the conversation's model per message, so it pays a cold read of the whole conversation on each move.

Phase 2 keeps one main model per conversation. Its session, context, and cache stay warm. When a subtask suits another model (cheaper, faster, or stronger), the main model calls the tool `ask_model`. The tool sends only that subtask to a helper model and returns the helper's answer as the tool result. A helper reads about 2k tokens, not the whole conversation.

## Goals

- The main model of a conversation does not change while its plan has room.
- The main model can send a self-contained subtask to another model and get the answer back in the same turn.
- Helpers use the cheapest model that is strong enough, with the Overseer's rules and plan limits.
- Each helper call is visible in the reply: helper model, task, answer.

## Non-goals (v1)

- Helpers that change files, run write commands, or call `ask_model` (no chains).
- Codex or Gemini CLI as the main model. Orin passes no MCP config to them today.
- Live streaming of the helper's own output into the UI. The tool block shows the final answer.
- Helpers in conversations that do not use the Overseer.

## Anti-goals

- A helper that edits files. One writer only, so Rewind and checkpoints stay correct.
- A tool server that another process on this Mac, or a web page, can call.
- Helper calls that drain a plan with no limit.
- An approval prompt on every helper call. That defeats the purpose.

## Constraints

- All model calls and tools stay in `electron/`. The renderer only displays state.
- CLI prompts go through stdin, never argv.
- No new paid service and no new package. MCP SDK 1.32.2 is already in the repo and includes the server parts.
- Live tests on the user's CLI accounts cost real quota. Ask before running them.

## Approaches

| | Approach | Trade-off | Decision |
|---|---|---|---|
| 1 | A local HTTP MCP server inside Orin's main process, on `127.0.0.1` and a random port, with one secret token per conversation. API main models get the same handler as a built-in tool. | No extra process. Orin knows which conversation called. It opens a local port that the token protects. | **Chosen by the user.** |
| 2 | A stdio MCP script that Claude Code starts, which relays calls to Orin over a local socket. | No TCP port, but two moving parts, a relay format, and a script that must live outside `app.asar` and run on Electron's Node. | Rejected: more can break. |
| 3 | The main model runs a shell command that calls Orin. | Fails in read-only access modes, and models use it unreliably. | Dropped. |

Helper access: **read-only**, chosen by the user (option A). Helpers that edit files (option B) were rejected: two writers break Rewind and need complex approvals.

## Design

### Parts

| Part | File | Job |
|---|---|---|
| Helper server | `electron/helpers.js` (new) | The MCP server, tokens, limits, and the `ask_model` handler. |
| Helper runs | `electron/providers/cli.js` | `helper({ preset, model, effort, prompt, cwd, signal })`: one read-only CLI call in the workspace folder. |
| Helper choice | `electron/overseer.js` | `pickHelper({ strength, model, list, use, main })`: the Overseer rules without the switch cost. |
| Wiring | `electron/runner.js` | Adds the Orin server to Claude Code's MCP config, adds `ASK_MODEL_TOOL` for API main models, adds the delegation instructions, and changes when the Overseer routes. |

### The tool

```
ask_model({
  task: string,            // required; a complete, self-contained request
  strength?: "fast" | "mid" | "top",   // default "mid"
  model?: string,          // optional exact candidate id "connection::model"
  files?: string[]         // optional workspace paths the helper should read
}) -> text
```

The tool description lists the candidate models (id, name, strength) so the main model can name one. It carries `readOnlyHint: true`.

### The server

- Starts on first use and binds `127.0.0.1` on a random port. It uses `StreamableHTTPServerTransport` from the SDK.
- Each running conversation gets a random 32-byte token, kept only in memory. The token maps to the conversation id. A request with an unknown token, or a token whose conversation is not running, gets HTTP 401.
- A request with an `Origin` header gets HTTP 403. That blocks web pages (DNS rebinding).
- Claude Code gets the server in its private 0600 temp config as `{ type: 'http', url, headers: { Authorization: 'Bearer <token>' } }`, next to the user's connectors. The token stays the same for the conversation, so the process-reuse key in `claudeTurn` does not change between turns.
- It stops when Orin quits (`closeAll`).

### Permissions for the main model

Claude Code asks permission for MCP tools, and Orin denies prompts in every mode except Ask. So:
- Pass `--allowedTools mcp__orin__ask_model` to Claude Code.
- As a fallback, the `can_use_tool` handler in `claude-session.js` allows `mcp__orin__ask_model` in every mode with no prompt.
- **Open:** whether plan mode (Orin's "read" access) lets Claude call an MCP tool marked read-only. Check with one live Claude Code turn (costs quota; ask first).

### A helper call

1. Check the limits: at most 5 calls per turn and 2 at a time. A call over the limit gets an error result that says why.
2. Pick the helper. Candidates are the Overseer candidates (`Runner.overseerCandidates`) minus plans at the hard limit (90%). An exact `model` wins if it is a candidate. Otherwise the rules pick the requested strength or the nearest one. They avoid the main model's own model unless it is the only one left, and prefer the lower price and the plan with the most left.
3. Build the helper prompt: a short role line ("You are a read-only helper. Answer the task completely; you cannot change files."), the task, and the file paths.
4. Run it:
   - **CLI helpers:** `cli.helper` in the workspace folder, with no session (`--no-session-persistence`, `--ephemeral`) and no MCP servers (`--strict-mcp-config`). Read-only mode: Claude Code `--permission-mode plan` with tools `Read,Glob,Grep,WebSearch,WebFetch`; Codex `--sandbox read-only`; Gemini `--approval-mode plan`. Effort: fast → low, mid → medium, top → high.
   - **API helpers:** one request with no tools. Orin reads the listed files itself, with the attachment code in `files.js`, and puts their text in the prompt.
5. Limit each call to 5 minutes. Stopping the main run aborts every helper.
6. Return the answer, limited to 20,000 characters, with a first line `[Helper: <model label>]`. A failure returns an error result with the real error text, so the main model can go on alone.

### What the user sees

The call shows as a normal tool block in the main reply (`ask_model`), with the task as input and the helper's answer as output. The first output line names the helper model. Nothing new in the renderer for v1.

### Instructions for the main model

Added to the system prompt (Claude Code `--append-system-prompt` path, API system prompt) only in Overseer conversations:

> You can send a self-contained subtask to another model with `ask_model`. Use it for work that needs no conversation context: reading and summarizing many files, a second opinion, a mechanical search, or a quick factual check. Write the task so a model with no history can do it. Helpers cannot change files; you make every change. Do not use it for trivial work you can do as quickly yourself.

### Overseer routing changes

- The Overseer picks the main model at the first message of a conversation (no `route` yet), as phase 1 does today.
- After that, it moves the conversation only when the main model's plan reaches the hard limit (90%). The move uses S1/S2 session handling (`switchSessions`).
- The phase 1 per-message routing for later messages goes away. `classify`, the router prompt, and `byRules` stay for the first pick and for helper choice.

### Tests

- Unit: `pickHelper` (exact model, strength, nearest tier, plan limit, main model avoided).
- Unit: the server rejects a missing token, a wrong token, a token of a conversation that is not running, and a request with `Origin`.
- Integration: an SDK MCP client calls `ask_model` against the server with a fake helper CLI. It checks the read-only flags, stdin prompt, the result header, the 5-call limit, and abort.
- Integration: an API main model on a fake model server calls `ask_model` and gets the answer back.
- Integration: a fake Claude Code gets the Orin server in its MCP config and `--allowedTools mcp__orin__ask_model`.
- Overseer: a conversation with a route does not route again below the hard limit, and does route at it.
- Smoke: a saved reply with an `ask_model` tool block renders.

### Docs

Update `docs/ARCHITECTURE.md` (Overseer section and file list), and mark B15 done in `docs/BACKLOG.md`.

## Calls made by the builder (not decided by the user)

- Helpers only in Overseer conversations (v1).
- Limits: 5 calls per turn, 2 at a time, 5 minutes per call, 20,000-character answers.
- Default strength "mid". The main model's own model is avoided as a helper.
- API helpers get file text inlined because they have no file tools.
- No live helper output in v1.
- Phase 1 per-message routing is removed after the first message.

## Risks

- **Models may not delegate.** The main model decides when to call `ask_model`. If it rarely calls it, phase 2 saves little. The instructions above are the lever; tune them after real use.
- **Quota moves to other plans.** Each helper call uses the helper's plan. The 5-call limit caps a turn.
- **Plan mode and MCP.** See Permissions. If plan mode blocks the tool, helpers do not work in the "read" access mode until that is solved.
- **CLI flag drift.** The read-only flags and `--allowedTools` depend on current CLI versions. A CLI update can change them.
