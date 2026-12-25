# Free feature baseline

Orchestaff v0.9.0 at `e7d512281fd481f0f73ee7169381d69febf085c1` is the compatibility reference. All existing user operations stay available without an Orchestaff account or license server. Existing provider authentication, provider charges, OS permissions, model availability and local prerequisites still apply.

## Covered behavior

| Area | Existing Free behavior |
| --- | --- |
| Chat and Code | Conversations, folders, projects, instructions, project documents, search, drafts, prompts, history, branching, rewind, import and export |
| Model access | Model picker, CLI setup and updates, API keys, local downloads and engine, library and catalog, provider switching, parked sessions and transcript replay |
| Tools and skills | MCP, authorization, permission modes, per-thread tool decisions, skill discovery, trials, review, collections, installation, creation and management |
| Development | Git status, staging, commit, branches, push and pull, checkpoints, worktrees, GitHub PR inspection, creation and checkout |
| Compare | Two replies, isolated changes where supported, inspection, apply and cleanup |
| Overseer | Existing planner selection, planning, engineer routing and dispatch, follow-ups, budget checks, diff review, merge, paused run restoration, apply and discard |
| Files and output | Attachments, file cards, documents, preview, isolated execution, charts, interactive visuals, artifacts and revision history |
| Desktop | Windows, pane layouts, terminal, voice input, shortcuts, notifications, themes, background activity and update checks |
| Protection and ownership | Existing usage indicators where supported, spend limits, approval, denial, stop, recovery, export, deletion, security fixes and maintenance |

The new allowances for agents, routines and saved workflows describe future features. They do not count existing conversations, skill trials, model subscriptions, Compare copies, planner runs or engineer tasks.

## Compatibility inventory

[The versioned fixture](../test/fixtures/free-v0.9.0.json) lists all 185 invoke channels and 17 provider presets at the reference revision. The renderer also uses the one-way preload channel `orin-file-grant` for file selection. It must remain separate from invoke actions.

| Route | Preset IDs |
| --- | --- |
| Subscription CLI | claude-code, codex, antigravity, copilot |
| Key or custom API | anthropic, openai, google, openrouter, deepseek, mistral, groq, xai, github-models, custom |
| Local | ollama, lmstudio, orin-local |

The version 2 store in `orin-data.json` holds workspaces, threads, model configuration, spending and preferences. Native provider history stays in main. Encrypted secrets remain in `orin-secrets.json`. Project documents, thread files, skills and planner records under `Runs/<id>/run.json` keep their existing formats. The new access snapshot is derived in main on each state request. There is no database migration.

## Documented changes since the reference

| Change | Reason | Compatibility path |
| --- | --- | --- |
| Plan usage no longer reads the Claude Code Keychain item, calls Anthropic's usage endpoint, or calls GitHub's internal Copilot endpoint through `gh`. Claude numbers show after a Claude Code reply in Orchestaff and expire after 5 minutes. | Orchestaff must not read or send CLI credentials. | The usage ring and Settings still show every reported window. Unknown readings say so. Codex and Copilot read through their own CLIs. |
| The Overseer skips a CLI engineer when its plan usage is unknown. Before, unknown counted as 0%. | Unknown usage could send work to a plan at its limit. | Turn on **Allow CLI engineers when plan usage is unknown** in Settings → General → Engineers. Such engineers rank last. You can always choose a model yourself. |
| The review line under a reply can show "result unknown" and "passed before later edits". | A narrower pass, a piped command, or a run with no result could show "passed". | None needed. The line only reports more exactly. |
| An approval or question stays visible after a window reloads, and a new window shows it too. An answer to a request that already ended shows a message and does nothing. | A request was only in the window that got the event, and a reload lost it. | None needed. Requests are still never saved across a restart. |
| A saved key that the Keychain cannot unlock shows a message with the fix. | Before, the key only seemed missing. | Quit and open Orchestaff again and choose **Always Allow**, or enter the key again. |

## Verification

- Run `npm test` for the provider inventory, store round trip, branching, comparison, planner, spending, provider and extension tests.
- Run `npm run smoke` for the public build. It verifies the full handler inventory on the running Electron app and exercises representative UI operations with temporary data. Registration alone cannot establish every action's behavior.
- When replacing an existing action, preserve its behavior and document the compatibility path. Keep the historical fixture intact. New IPC names can be added without regenerating it.

See [extension contracts](COMMERCIAL-ARCHITECTURE.md) for the boundary between the existing application and new features.
