# Architecture

Orin has two processes. The Electron main process (`electron/`) owns all data, secrets, model calls, and tools. The React renderer (`renderer/`) only displays state and sends user actions.

```
renderer (React, sandboxed)
  │  window.orin.invoke(channel, …)   ← one IPC handler per action in electron/main.js
  │  window.orin.on(event, …)         ← changed, thread-changed, run-update, run-state, approval, approval-done, question
electron/main.js
  ├─ store.js          JSON data file, coalesced atomic writes, v1 migration, corrupt-file recovery
  ├─ secrets.js        safeStorage (Keychain) encrypted keys, MCP env/headers, OAuth tokens
  ├─ runner.js         one run per conversation: adapter choice, live draft updates, tool approval
  │   ├─ overseer.js   Overseer: per-turn choice of connection, model, and effort (rules, router model, plan limits)
  │   ├─ draft.js      the only stream reducer: events → message parts
  │   └─ providers/
  │       ├─ catalog.js     presets for every route, access modes, settings validation
  │       ├─ cli.js         Claude Code / Codex / Copilot CLI: argv, prompt on stdin, JSON event parsing
  │       ├─ claude-session.js  one Claude Code process per conversation: control requests, background tasks, wake-up turns
  │       ├─ codex-server.js  Codex Ask first through `codex app-server` JSON-RPC
  │       ├─ copilot-acp.js   Copilot Ask first through `copilot --acp` (Agent Client Protocol)
  │       ├─ agy-acp.js       Antigravity in every mode through `agy acp`; modes map to agy modes
  │       ├─ usage.js         Context usage: Codex and Copilot session files, Claude context sizes
  │       ├─ anthropic.js   Messages API through @anthropic-ai/sdk, manual streaming tool loop
  │       ├─ openai.js      every OpenAI-compatible server through the openai SDK
  │       └─ transcript.js  neutral history → provider messages; CLI replay and catch-up prompts
  ├─ mcp.js            MCP clients (stdio, Streamable HTTP, OAuth with a loopback redirect)
  ├─ git.js            async git with porcelain v2 -z, run from the repository root; branches, push, pull; checkpoints through a private index
  ├─ github.js         pull requests through the gh CLI (view, list, create with the body on stdin, checkout); no token in Orin
  ├─ projects.js       project folders: instructions files, knowledge/ documents, API context
  ├─ desktop.js        window bounds, background notifications and Dock badge, update check against GitHub Releases
  ├─ speech.js         voice input through native/speech.swift (Apple speech recognition, on-device): start, partial text, stop, cancel
  ├─ limits.js         plan limits of the CLI subscriptions: Claude OAuth usage, Codex account/rateLimits/read or session logs, Copilot quotas via gh
  ├─ files.js          conversation files: attachments (Files/<thread>/in), model files (out), tile thumbnails (thumbs), viewer data, HTML to docx/rtf/odt/pdf, path checks
  ├─ extract.js        document text (PDF, Word, RTF, ODT, PowerPoint, Excel) with macOS tools, cached in knowledge/.text/
  ├─ hf.js             local models: Hugging Face search and file list (fit estimate), resumable SHA-256-checked downloads, the Library of downloaded files
  ├─ llama.js          local engine: builds llama.cpp's llama-server from a pinned release, starts it for one model at a time (OpenAI API on 127.0.0.1)
  ├─ models-catalog.js model catalog from models.dev (release dates, prices), once a day; Claude Code's model menu and model strength
  ├─ market.js         public Market listings from the shared models.dev catalog and OpenRouter's free API (6-hour OpenRouter cache)
  ├─ search.js         sidebar message-text search with bounded excerpts and message ids
  ├─ planner.js        Overseer phase 2: planner runs, the planner's MCP server (127.0.0.1, one token per run), engineer choice, budgets, Apply and Discard
  ├─ worktree.js       git worktrees and branches for planner runs: integration branch, one per task, merge, apply, discard
  ├─ transfer.js       conversation export (JSON with file bytes, Markdown) and JSON import; native provider messages are left out
  ├─ terminal.js       the Terminal page: a tmux client (`tmux new-session -A -s orin`) in a node-pty pseudo terminal
  ├─ suggest.js        suggested-replies prompt and parsing
  ├─ commands.js       / commands (custom command files and skills, expanded for non-Claude models), @ file search and mentions
  └─ skills.js         read-only skill discovery
```

## Data model

- **Connection:** one configured model source. CLI connections exist when the CLI is installed. API and local connections are records in the data file. Their keys are in the secrets file under `key:<id>`.
- **Thread:** `{ connectionId, model, effort, mode, sessionId, replay, parked, catchUp, messages }`. A CLI thread resumes its CLI session. A model change inside one CLI resumes the same session (the context stays; the prompt cache does not, because it belongs to one model). A provider switch parks the session in `parked[connectionId] = { sessionId, seen }` (`switchSessions` in `runner.js`). Coming back resumes it and sets `catchUp = seen`, so the next turn sends only the missed turns (`catchUpPrompt`). A provider with no parked session, a branch, or a move sets `replay`, and the next turn sends a transcript (`replayPrompt`). The transcript keeps full text, edits as diffs, a list of changed files, and longer tool input and output, up to a quarter of the model's context window (`replayLimit`: 40,000 to 200,000 characters). A rewind, an edit, a branch, and a move drop every session, parked ones too.
- **Message:** `{ role, parts, native? }`. Parts are `text`, `thinking`, `tool`, and `image`. `native` holds the exact provider request messages of an assistant turn, so the same provider replays them unchanged. This keeps Anthropic thinking blocks valid across turns. An assistant message with `compact: true` is the summary of a `/compact` turn on an API or local model. `toProvider` starts from the newest one: the summary becomes the first user message, followed by a short assistant acknowledgment and the later turns. CLI replays still use the full transcript. A stopped summary is saved as a normal reply.

## Streaming

Adapters write into a `Draft`. The runner sends the draft parts to the renderer at most every 60 ms. Only the live message component subscribes to them. When the run ends, the runner saves the final parts as one assistant message. `run-state` carries the run's `startedAt`, so the live status line counts the time and opens the turn's thinking and tool calls; the saved message keeps `duration` (ms).

## Workspaces

A workspace has a `kind`. `code` is a folder the user added. `chats` is the general Chats folder in the app data. `project` is an app-owned folder under `Projects/`, with `instructions`, a `knowledge/` folder, and generated `CLAUDE.md`, `AGENTS.md`, and `GEMINI.md`. Chats and projects are not code folders, so runs make no checkpoints. They use the access mode like code: a new chat starts at Ask first (the closest mode of its provider) and does not change the default of new code conversations. Chats saved before this change moved to Ask first once (`preferences.chatAccess`), because they used to run read-only. API runs in a project add `projects.apiContext()` to the system prompt. It gets document text from `extract.js`: PDFKit through JXA (`osascript`), `textutil`, and `unzip` for PowerPoint and Excel XML. The text is cached in `knowledge/.text/` and made again when the document changes.

## Checkpoints and rewind

Before each run in a code workspace, `git.snapshot` copies the real index (with its modification time, so git still rechecks files changed in the same second), runs `git add -A` against the copy, and saves the tree id on the user message. `git.restore` compares the current snapshot with the checkpoint inside the workspace folder only, deletes files that the checkpoint does not have, and writes the others from a second private index with `checkout-index`. Rewinding the conversation clears the CLI session, so the next turn replays the transcript.

## Questions

`Runner.question` sends a `question` event and resolves with answers keyed by question id, or null when the user skips. Claude Code always runs with the stdio control channel, so `AskUserQuestion` arrives as `can_use_tool` in every mode; the answers go back in `updatedInput.answers`, keyed by question text. Codex sends `item/tool/requestUserInput` in Ask first. API runs get the `orin__ask_user` tool.

## Approvals

`Runner.ask` is the one approval flow. API runs call it before each MCP tool call. Claude Code always runs with `--input-format stream-json --permission-prompt-tool stdio`. In **Ask first** the CLI sends each permission prompt as a `can_use_tool` control request on stdout. Orin answers with a `control_response` on stdin. Stdin stays open after the `result` event while background tasks run (see Background tasks). In the other modes Orin denies permission prompts, as the CLI does when nobody can answer. In **Ask first**, Codex runs `codex app-server` with `approvalPolicy: untrusted` and the workspace-write sandbox. Orin answers `item/commandExecution/requestApproval` and `item/fileChange/requestApproval` with `accept` or `decline`. Other server requests get a JSON-RPC error. Thread ids are the same as in `codex exec`, so a thread can change mode and still resume. In **Ask first**, Copilot runs `copilot --acp` with allow-all off (Orin turns it off if a saved setting has it on). Orin declares no fs or terminal capability, so Copilot uses its own tools. Orin answers `session/request_permission` with the `allow_once` or `reject_once` option. A resumed thread uses `session/load`; Orin ignores the replayed updates. ACP session ids are the same as `--session-id`. A Deny makes Copilot end the turn ("Info: Operation cancelled by user"). Copilot sends such notices as message chunks, so Orin puts each one in its own paragraph. **Always allow** adds the tool name to the thread's `allowedTools`.

## Background tasks

Claude Code can run shell commands and subagents in the background. Each conversation has one Claude Code process (`electron/providers/claude-session.js`). The process outlives the turn while it has background tasks. Facts measured on Claude Code 2.1.314:

- `system/background_tasks_changed` carries the full task list (`task_id`, `task_type` such as `local_bash` or `local_agent`, `description`).
- A task that ends sends `task_notification`. While stdin is open, the CLI then starts a turn by itself (`system init`, assistant messages, `result`).
- The control request `stop_task` stops a task. The status becomes `stopped`, and no wake-up turn starts.
- A user message sent while a task runs is a normal turn in the same process.

Orin uses these facts as follows:

- After a `result`, stdin stays open while tasks run. The user's next message goes into the same process, so two processes never share one session.
- A turn that starts without an Orin message is a wake-up turn. The runner shows it as a live run and saves it as a new reply with `woke: { notices }` (the task summaries). The renderer shows the notices above the reply.
- 5 s after the last task ends, stdin closes and the CLI exits. Orin reads the output until the process exits, so a late wake-up turn still reaches the conversation.
- After 30 idle minutes with tasks, Orin stops them with `stop_task`, closes stdin, and adds a note under the last reply (`notes`).
- Stop on a reply sends `interrupt` when tasks run, so the tasks continue. Events of the interrupted turn are dropped until its `result` (at most 10 s). Measured on Claude Code 2.1.314 (2026-12-07, one live Haiku turn): the `interrupt` control response and a `result` with subtype `error_during_execution` arrive about 30 ms after the request, the process stays open, and the background task keeps running until `stop_task`. So the 10 s limit is only a fallback. A message sent during that time waits for that `result`. Without tasks, Stop ends the process as before.
- While tasks run, the model, effort, and access mode are fixed, and rewind and edit are refused, because they need a new process. A changed connector config (a refreshed token) does not restart the waiting process; it applies to the next process. The Overseer does not move such a conversation.
- The renderer gets the list on the `tasks` event and in `state.background`. It shows a strip above the composer with a Stop button for each task (`run:stop-task`) and a ring in the sidebar row.
- Quitting asks first when tasks run, because the tasks end with Orin. The install handoff then fails safely and replaces nothing.
- Deleting the conversation ends its process and tasks.

Codex, Copilot, and Antigravity send no such task events, so their turns do not change.

## Overseer

A thread with `overseer: true` gets its model chosen before each turn (`Runner.route`, `electron/overseer.js`). Candidates are the ready connections' models without CLI defaults; paid-key connections only with `allowPaid`; a CLI only after it gave a reply without an error in some thread, or when the user included its model (an installed CLI may not be signed in). Each model has a tier (`top`, `mid`, `fast`) from the `TIERS` table or from words in its id; local models are always `fast`. `classify` calls a message `quick`, `normal`, or `hard`. When the kind matches the previous route and that model is under the soft limit (80%), the thread stays (`by: 'same'`, no model call). Otherwise the router model (Haiku 5.5 through `cli.complete`, 10 s limit) returns `{id, effort, reason}` as JSON; an unknown id, bad JSON, an error, or the setting `router: 'rules'` falls back to `byRules`: plans under the soft limit, the nearest tier (stronger first), the previous connection, subscriptions before local before keys, then the plan with the most left. A move off the previous connection costs `SWITCH_COST` (one tier too strong), so the rules stay on a connection with a stronger model but move rather than use a weaker one. The router sees each candidate as `same connection` or `switch` and the conversation size. A router move to another connection is refused when the previous connection has a model of at least that tier under the soft limit. When the Overseer was just turned on in a conversation with messages, the current model counts as the previous one. Plans at the hard limit (90%) are out. The route moves the thread like a model change (session parking as above), keeps the user's access mode in `baseMode` (`mapMode` gives the closest mode of each provider), and is saved on the thread (`route`) and on the reply (`route: { reason, by, effort }`). Choosing a model by hand turns the Overseer off.

## Model catalog

`electron/models-catalog.js` downloads `https://models.dev/api.json` (free, no key, about 6 MB) once a day and keeps a short form (id, name, release date, input and output prices, context, open weights) for all providers in `<userData>/models-catalog.json`. A failed download keeps the last copy. The Market page reads the same cache and adds the free OpenRouter listing, fetched when the page opens and refreshed every six hours. It also does three jobs. (1) Claude Code has no model list, so its menu is the catalog's Anthropic models: the newest of each family plus everything from the last 90 days. (2) Codex lists its own models through `codex app-server` (`model/list`, no model call). Both lists are saved in `modelCache` and refresh every 6 hours (`Runner.refreshCatalog`) or with the reload button; the menu shows "CLI default" and then the list, and the built-in list stays valid for old conversations (`validateSettings`). (3) A model released in the last 14 days gets a "New" badge, and the Overseer takes each model's strength from its output price (top from $15 per million tokens, mid from $2) and prefers the cheaper model in a strength group.

## Local models

Models that run on the user's Mac. `electron/hf.js` searches Hugging Face (`/api/models?filter=gguf&pipeline_tag=text-generation`, sorted by trending, downloads, new, or likes) and lists a repository's `.gguf` files (`tree/main?recursive=true`): split files are one entry, vision projectors and importance matrices are left out, and each file gets a fit rating from the RAM (weights plus 0.6 GB: up to 45% of RAM "good", up to 70% "tight", more "no", which main refuses). The recommended file is the first of Q4_K_M, Q4_K_S, Q4_0… that is "good". `Downloads` writes `<name>.part`, resumes with a Range request, hashes while it writes, and compares the SHA-256 that Hugging Face lists (`lfs.oid`); a mismatch deletes the file. Main looks the file up again, so size and hash never come from the renderer. Names are checked (repository pattern, no `..`, `.gguf` only). Files go to `<userData>/Models/<owner>__<repo>/`, each with a `.gguf.json` note. Gated models (HTTP 401/403) are reported and not downloaded: Orin stores no Hugging Face token.

`electron/llama.js` is the engine. No ready-made runtime works on macOS 12: llama.cpp's release binaries need macOS 13.3 (and fail with a missing Accelerate symbol), Ollama needs macOS 14, LM Studio needs Apple Silicon and macOS 14. So Orin builds `llama-server` once from the pinned release `TAG`, immutable `COMMIT`, and verified archive `SHA256` (built and run on macOS 12.7.6 Intel; moving the tag is a code change), with CMake and the Xcode Command Line Tools: the source is downloaded into its own folder and the tools run from outside it, with the web UI, OpenSSL and shared libraries off (a build with OpenSSL links Homebrew's copy) and the deployment target set to this Mac's macOS. Progress comes from the `[n/total]` lines of the build. `use(modelId)` starts `llama-server --model … --host 127.0.0.1 --port <free> --alias <id> --ctx-size <by RAM> --threads <physical cores> --parallel 1 --jinja --no-webui`, waits for `/health`, and returns the URL. One model is in memory at a time; `done()` ends a use; the server stops after 10 idle minutes (`checkIdle`, never while a reply runs) and when Orin quits. The runner exposes the built-in connection `orin-local` ("On this Mac"): ready when the engine is installed and a model is downloaded; its models are the library; `execute` calls `use()` before the OpenAI adapter, and the loading note goes into the reply's thinking text. Suggested replies are skipped for it, and the Overseer uses a local model only after it answered once or the user turned it on. The renderer part is `LocalModels.jsx` in Settings → Models; status and progress arrive on the `local` event.

## Adding a provider

- If the provider has an OpenAI-compatible endpoint, add a preset to `catalog.js` with `kind: 'openai'` and its `baseURL`. No other change is needed.
- For a new protocol, add an adapter with `run()` and `listModels()`, and add a branch in `runner.execute`.
- For a new CLI, add a preset with `kind: 'cli'`, then add its argv in `cli.command` and its event parsing in `cli.apply`.

## Context usage

Each saved assistant message can carry `usage: { used, window, turn }`. `turn` is `{ input, cached, output }`, the tokens of the whole turn summed over its model calls (input excludes cached input). Anthropic and OpenAI-compatible APIs report it per call, Claude Code in its `result`, and Codex `exec` in `turn.completed`; Codex Ask first, Copilot, and Antigravity give none yet. The other two fields: the tokens of the last model call in the turn (input, cache, and output) and the context size. Claude Code reports both in its stream (`assistant` message usage, `result.modelUsage[].contextWindow`). Anthropic and OpenAI-compatible APIs report `used` (OpenAI-compatible servers get `stream_options.include_usage`, except Mistral). Codex and Copilot do not stream usage; after the turn `usage.js` reads the last `token_count` event of the Codex rollout file or the last `session.usage_record` of the Copilot session log. When the provider gives no size, the runner uses the Claude table in `usage.js`. For API and local models the composer shows the last message's usage as a ring.

## Connectors for CLIs

`Mcp.cliConfigs` gives Claude Code, Codex, and Antigravity the enabled connectors, with OAuth ones resolved to a bearer header after the user's Orin sign-in. No secret enters argv. Claude Code gets a private temporary `--mcp-config` file (mode 0600, removed after the run). Codex gets `-c mcp_servers.orin_<name>.…` overrides (`codexMcp` in `cli.js`). The prefix keeps them from merging into a server of the same name in `~/.codex/config.toml`. The secret values go in the Codex process environment as `ORIN_MCP_SECRET_*`. An HTTP header uses `env_http_headers`. A stdio server with env values runs through `/bin/sh -c 'exec /usr/bin/env NAME="$ORIN_MCP_SECRET_…" "$0" "$@"'` with `env_vars`, so the server sees its own variable names. Antigravity gets ACP `mcpServers` in `session/new` and `session/load` (`acpMcp` in `copilot-acp.js`). HTTP servers go only to an agent that declares `mcpCapabilities.http`; agy 1.5.25 does not. Copilot keeps its own `~/.copilot/mcp-config.json`.

## Planner runs

A conversation with `planner: true` runs on Claude Code with `--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash,Read,Grep,Glob,LS,Task,WebFetch`, `--allowedTools mcp__orin` (Claude Code asks permission for MCP tools outside Ask first, and Orin refuses those prompts), `PLANNER_PROMPT` in the system prompt, and the Orin planner server in its MCP config (the token is in a header, in the private config file). `MCP_TOOL_TIMEOUT` is 45 minutes, because `dispatch` waits for a whole engineer run. The first message makes the run: `worktree.startRun` adds branch `orin/run-<id>` in `<userData>/Runs/<id>/work/integration` from the current commit. `dispatch` picks the engineer (`Planner.pick`: the tier or the next stronger one, plans under 90%, a plan other than the planner's first, then the least used plan, then price), adds a worktree on `orin/run-<id>-task-<n>`, makes an engineer conversation with `worktree` set (the runner uses it as the folder), sends the task packet, waits with `runner.done`, commits the worktree, and returns the summary, the diff, and a ledger line. `merge` merges into the integration branch and aborts on a conflict. `finish` stores the integration diff. Apply snapshots the user's checkout, merges `orin/run-<id>` into the current branch, and removes the worktrees and branches. The run state is in `<userData>/Runs/<id>/run.json`; a run that was running when Orin quit loads as paused and continues with the next message.

## Plan limits

For CLI subscriptions the ring shows plan usage from `electron/limits.js`. Every source is free and costs no quota. Claude: `GET api.anthropic.com/api/oauth/usage` with the access token from the Keychain item `Claude Code-credentials` (read with `/usr/bin/security`). Orin never refreshes that token, because a refresh would replace Claude Code's refresh token; an expired token gives a "send a message with Claude Code" error. Codex: `account/rateLimits/read` through a short-lived `codex app-server` (no model call, works before the first reply); when that fails, the newest `rate_limits` in `~/.codex/sessions`. `primary` is the 5-hour window, `secondary` the week; a window whose reset time passed reads 0. With neither source, the error names both causes. Copilot: `gh api /copilot_internal/user` (`quota_snapshots`, monthly; quotas with entitlement 0 are left out). A reading is `{ plan, windows: [{ id, label, used, left?, total?, resetsAt }], note, at, error? }`; the first window is the session. `Limits` caches one reading per CLI for 60 s, shares a refresh that is running, keeps the last good numbers when a refresh fails, and reads again after each finished turn of that CLI (event `limits`). The renderer (`renderer/limits.js`) reads when a conversation opens and on hover, and warns once per window at 80% and 95% until the window resets. Smoke runs give fixed readings through `ORIN_LIMITS_FIXTURE`.

## Files

`electron/files.js` keeps each conversation's files under `<userData>/Files/<thread id>/`. Attachments are copied to `in/<uuid>/`, so a moved original does not break the chat. Files that API models make with `orin__write_file` go to `out/`. A file part is `{ type: 'file', name, path, size, mediaType }`; user messages hold attachments and replies hold made files. The renderer shows attachments (user file parts and old `image` parts with bytes) as tiles (`Attachments.jsx`): a thumbnail, with the name and size on hover or keyboard focus. Files that the model made, and paths that CLI tools wrote (`Write`, `Edit`, Codex file changes, Copilot `create`/`edit`), stay cards with visible actions. `Files.thumb` makes tile thumbnails through `nativeImage` (PNG and JPEG scaled in main; other files through Quick Look on macOS and the shell on Windows; none on Linux), at most two at a time, cached in `thumbs/` by path, size, and modification time. A tile shows the file icon until its thumbnail is ready. Clicking a tile or a card's Preview opens the viewer (`Viewer.jsx`): images at full size, PDFs in Chromium's PDF viewer through a blob URL (`plugins: true`, CSP `frame-src blob:`), Word, RTF, and ODT as `textutil` HTML in a sandboxed frame, text and code, and a Quick Look picture of the first page for other files. The composer's + menu adds files (picker, `@` search, `screencapture -i`) and opens Orin's commands and the workspace skills and commands. Every file action goes through `Files.resolve`, which accepts only real paths inside the thread's folder or its workspace (symbolic links are resolved first). Attachment text comes from `extract.js` and goes into prompts as `<attachment>` blocks: through the transcript for API models, and in the stdin prompt with paths for CLI agents. Mermaid code blocks open as diagrams: `mermaid` loads on the first diagram, renders in strict mode (no scripts or click handlers), and takes its colors from the theme. Word, RTF, and OpenDocument output come from HTML through `textutil`; PDF output comes from Chromium's printer in a hidden window with scripts off.

## Terminal

The Terminal page (sidebar foot, and the header button next to split panes) runs a tmux client for the session `orin` in a pseudo terminal from `node-pty`; the renderer draws it with xterm.js (`TerminalView.jsx`, loaded on first use). The tmux session outlives the page and Orin: leaving the page ends only the client, and the page attaches again. Other terminals reach it with `tmux attach -t orin`. A new session starts in the selected Code workspace folder, or the home folder. Each window has one client: a new one ends the old one, and a closed window ends its client. Output goes only to the window that opened it (`terminal` event). node-pty ships N-API prebuilds that load in Electron without a rebuild, so `npmRebuild` is off and `node_modules/node-pty` is unpacked from the asar. npm drops the execute bit of its `spawn-helper`; `postinstall` and `terminal.js` set it again. Smoke runs use their own tmux server (`ORIN_TMUX_SOCKET`).

## Tabs and Finder

Each sidebar tab (Chat, Code) keeps the page it showed last (`ui.tabs` in `renderer/store.js`): conversation and panes, project page, or Terminal page. Switching tabs opens that page again; a tab with no page yet opens its newest conversation. "Show in Finder" opens Finder when the window is not in full screen. In full screen, Finder would open in another Space, so Orin shows a file sheet on its own window at that folder instead, and Open opens the chosen files.

## Find and search

⌘F (Edit menu, also ⌘G and ⇧⌘G) opens one find bar for the window (`renderer/components/FindBar.jsx`). It walks the visible text of `.app` and paints matches with the CSS Custom Highlight API, so the DOM does not change. Inline text joins its sentence; a block boundary stops a match. Hidden elements are skipped (`checkVisibility`). Typed text is found through the composer's mirror div, which always repeats the textarea's text behind it; text nodes inside a `textarea` are skipped. Opening find shows all earlier messages. Collapsed thinking and tool output are not in the page, so find does not see them.

The sidebar search filters all conversations (Chat and Code): titles match in the renderer, and `threads:search` in main matches message text and thinking. Results are not draggable.

## Model menus

Each connection is a model family in the picker; a family closes and opens (saved in `localStorage`). Every ready family reloads: Claude Code from the models.dev catalog (`claudeModels`), Codex from `codex app-server`, Antigravity from the model option of an empty `agy acp` session (closed and deleted after), API connections from their `/models` endpoint. A family can be removed from the menu (`preferences.hiddenFamilies`, `models:hide-family`) and brought back with "Show N removed families". The connection stays: Settings lists it, and conversations that use it keep it; the conversation's own family always shows in its menu.

## Voice input

The microphone button and ⌘⇧D drive `renderer/voice/voice.js`, which calls `voice:start`, `voice:stop`, and `voice:cancel`. Main (`electron/speech.js`) runs the helper `orin-speech`, built from `native/speech.swift` by `scripts/build-speech.cjs` (a universal binary in `dist/native/`, copied to `Contents/Resources` in packaged builds). The helper records the microphone with AVAudioEngine and runs `SFSpeechRecognizer` with `requiresOnDeviceRecognition`, so audio never leaves the Mac; a language without on-device support fails instead of using Apple's servers. It prints JSON lines (`ready`, `level`, `partial`, `final`, `error`) and reads `stop` or `cancel` on stdin. Partial text goes into the composer after the text that was there; Esc puts the composer back. The helper's permissions belong to the app that started it: macOS stops it with SIGABRT when that app has no `NSSpeechRecognitionUsageDescription`. Packaged builds get the key from `package.json`; the build script adds it to the development `Electron.app`. The renderer gets no device permissions. The locale is the Mac's locale when it is in the chosen language (en-GB stays en-GB), else a default region per language. Tests and smoke use `test/fixtures/fake-speech.cjs` (`ORIN_SPEECH_HELPER`).

## Commands, mentions, and suggestions

The composer opens a menu for `/` at the start of a message and for `@` before a word (`renderer/components/CommandMenu.jsx`). Orin's own commands (`/clear`, `/model`, `/effort`, `/access`, `/rename`, `/attach`, `/split`, `/skills`, `/changes`, `/settings`) run in the renderer for every model and never reach a model. `/clear` opens a new conversation with the same settings; the old one stays in the sidebar. File commands come from `commands.list`: Markdown templates in `~/.claude/commands`, `<workspace>/.claude/commands`, and `~/.codex/prompts`, and the skills of `skills.js`. Claude Code runs Claude commands and skills itself, so their `/name` text goes to it unchanged. For every other model `commands.expand` replaces the text with the template (`$ARGUMENTS`, `$1`…) or the skill's `SKILL.md` body, and saves it as the user message's `prompt`; the message still shows what the user typed. The `@` menu searches `git ls-files` (or a folder walk without dependency and build folders). On send, `commands.mentions` turns `@path` of a real file inside the workspace into a file part with `mention: true`. Its text is read in place (no `.text` cache in the user's folder) and goes to the model like an attachment.

Suggested replies show as chips above the composer and the first one as ghost text in the empty composer; Tab takes it. While the user types, `completion()` in `Composer.jsx` shows the rest of the first suggestion or earlier user message that starts with the typed text (a mirror div behind the transparent textarea); Tab or → takes it. With the `suggestReplies` preference, supported providers make up to three with one short helper request (`suggest.model`: Haiku on Claude Code and the Anthropic API, else the thread model). Native Claude suggestions are disabled. Copilot and local models skip suggestions to avoid premium requests and loading time. API models use `complete()`; CLIs run in the temporary folder without a saved session or tools. Claude helpers pass `--tools ''`, `--strict-mcp-config`, empty `--setting-sources`, and a short system prompt. The renderer caps stored lists at three and uses a ResizeObserver to hide chips that do not fit on one line; hidden chips cannot receive focus.
