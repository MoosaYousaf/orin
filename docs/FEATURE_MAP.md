# Feature map

Where each feature is: in the window, in the code, and in the tests. Use it to go from a vague report ("the thing on the left is broken") to one screen, one component, and one test.

`test/feature-map.test.js` checks this file. It fails when a selector, a button text, a path, or a shortcut does not exist, and when a component is not listed here. Change the row in the same commit as the feature.

## How to use it

1. Find the row by the words of the report or by the screen.
2. Open the screen with the steps in "Open it". Start from the sidebar.
3. Read the UI file first, then the main-process file. Read the matching section in `ARCHITECTURE.md`.
4. Reproduce the problem. Add the failing check to the test in the row, or a step to `scripts/smoke.cjs`.
5. Fix it, then run the same check again.

If you cannot reproduce it, say so. Report the steps and the commit. Do not guess a cause.

## Drive the app

`npm run smoke` starts the real app with throwaway data and fake models. `SMOKE_SHOTS=<dir>` saves screenshots. Its helpers `click`, `clickText`, `choose`, `key`, and `until` take the selectors below.

For a free inspection of a development build with Chrome DevTools Protocol:

```sh
npm run build
ORIN_USER_DATA="$(mktemp -d)" node_modules/.bin/electron -r ./scripts/quiet.cjs . --remote-debugging-port=9222
```

- Keep `-r ./scripts/quiet.cjs`. It keeps the test window, the focus, and the Dock away from the user. `ORIN_TEST_SHOW=1` shows the window. `npm run smoke` loads it itself.
- Always set `ORIN_USER_DATA`. Without it the app opens the real development data.
- A packaged app refuses this flag. Do not remove that guard.
- Do not send a message to a real CLI account. It costs quota. Use the fakes in `test/fixtures/`.
- Stop only the process that you started, by its PID.

Selector rules: use an `aria-label`, a `title`, or `data-picker` before a class. "text" means the visible text of the element. A `Select` is a button with `data-picker`; its options are `[role="option"]` in `.option-pop:popover-open`.

## Sidebar

| Feature | Open it | Selector | UI | Main | Test |
| --- | --- | --- | --- | --- | --- |
| Chat, Code, and Agents buttons (icons) | Top of the sidebar | `.view-switch [aria-label="Chat"]`, `[aria-label="Code"]`, `[aria-label="Agents"]` | `renderer/components/Sidebar.jsx` | `electron/store.js` | `scripts/smoke.cjs` |
| New conversation | ⌘N, or + at a workspace (Code); New chat (Chat) | `.ws-actions [title="New conversation here"]`, `.new-chat` | `renderer/store.js` | `electron/main.js` | `test/pane-routing.test.js` |
| New project, new workspace | Top of the sidebar | `.side-action` text "New Project", text "New Workspace" | `renderer/components/Sidebar.jsx` | `electron/projects.js` | `test/core.test.js` |
| Search conversations | ⌘K | `.side-search input` | `renderer/components/Sidebar.jsx` | `electron/search.js` | `test/search.test.js` |
| Conversation list | Click a title | `.thread-row .thread-title` | `renderer/components/Sidebar.jsx` | `electron/store.js` | `scripts/smoke.cjs` |
| Rename, pin, move, export, delete | Options button of a row | `.thread-more`, then `.menu .menu-item` text "Export as JSON" | `renderer/components/Menu.jsx` | `electron/transfer.js` | `test/transfer.test.js` |
| Open or close a workspace, project, or Pinned | Point at the group, then click its name or arrow | `.ws-head .ws-toggle` | `renderer/components/Sidebar.jsx` | none | `scripts/smoke.cjs` |
| Drag to reorder | Drag a row or a group header | `.ws-head`, `.thread-row` | `renderer/sortable.js` | `electron/store.js` | `scripts/smoke.cjs` |

## Pages

| Feature | Open it | Selector | UI | Main | Test |
| --- | --- | --- | --- | --- | --- |
| Agents: Overview and the team | Top of the sidebar → Agents | `.sidebar .ag-nav .ag-entry`, `[data-agent]`, `[data-needs]`, `.agents-page .ag-head h1`, `[data-picker="Agent view"]` when collapsed | `renderer/components/AgentsNav.jsx`, `renderer/components/AgentsPage.jsx`, `renderer/components/useAutomation.js`, `renderer/agents-nav.mjs` | `electron/automation/store.js` | `test/agents-nav.test.js`, `scripts/smoke.cjs` |
| Agents: request inbox (answer in place) | Agents → Overview (shown when requests wait) | `.req-inbox`, `#req-inbox-heading`, `.req-inbox-count`, `.req-row[data-request-id]` | `renderer/components/RequestInbox.jsx`, `renderer/components/Requests.jsx`, `renderer/request-view.mjs` | `electron/pending-decisions.js` | `test/request-view.test.js`, `scripts/smoke.cjs` |
| Agents: add or edit a profile | Agents → sidebar New agent, an Overview starter, or an agent → Profile | `.sidebar .side-action` text "New agent", `.ag-starter`, `.ag-tabs button` text "Profile", `.agent-form`, `.agents-page [title="Delete agent"]` | `renderer/components/Agents.jsx` | `electron/automation/schema.js` | `test/automation-store.test.js`, `scripts/smoke.cjs` |
| Agents: a team with a manager | Agents → an agent → Profile → Reports to | `[data-picker="Reports to"]`, `.sidebar .ag-entry[data-agent]` | `renderer/components/Agents.jsx`, `renderer/components/AgentsNav.jsx` | `electron/automation/team.js` | `test/automation-coordinator.test.js`, `scripts/smoke.cjs` |
| Agents: routines | Agents → Routines | `.ag-tabs button` text "Routines", `.routine-rows` | `renderer/components/Routines.jsx` | `electron/automation/coordinator.js` | `test/automation-coordinator.test.js` |
| Agents: runs, with the check of a team | Agents → Runs | `.ag-tabs button` text "Runs", `.run-rows`, `.ag-run-open`, `.ag-check` | `renderer/components/Routines.jsx` | `electron/automation/coordinator.js`, `electron/automation/check.js` | `test/automation-check.test.js` |
| Agents: memory (the notes of an agent) | Agents → an agent → Memory | `.ag-tabs button` text "Memory", `.note-rows`, `.ag-notes`, `.msg-note button` in a reply | `renderer/components/Memory.jsx`, `renderer/components/Message.jsx` | `electron/automation/memory.js` | `test/automation-memory.test.js` |
| Skills library | Top right → Skills → Manage my skills | `.top-actions [title="Skills"]`, `.skills-nav` | `renderer/components/Skills.jsx`, `renderer/components/RemoveSkill.jsx` | `electron/skill-library.js` | `test/skills.test.js` |
| Discover skills | Skills → Discover | `.skills-nav button` text "Discover" | `renderer/components/SkillDiscover.jsx` | `electron/skill-market.js` | `test/skill-market.test.js` |
| Skill review before install | Skills → Discover, then a skill | `.skills-nav` | `renderer/components/SkillReview.jsx` | `electron/skill-review.js`, `electron/skill-installer.js` | `test/skill-install.test.js`, `test/security-audit.test.js` |
| Skill collections | Skills → Collections | `.skills-nav button` text "Collections" | `renderer/components/SkillCollections.jsx` | `electron/skill-groups.js` | `test/skills.test.js` |
| Community skills | Skills → Community | `.skills-nav button` text "Community" | `renderer/components/SkillCommunity.jsx` | `electron/skill-community.js` | `test/skill-community.test.js` |
| Skill diagnostics | Skills → Diagnostics | `.skills-nav button` text "Diagnostics" | `renderer/components/SkillDiagnostics.jsx` | `electron/skill-insights.js` | `test/skills.test.js` |
| Model Library: open models | Settings → Models → Find models in the Model Library | `.settings .btn` text "Find models in the Model Library", `[aria-label="Search open models"]` | `renderer/components/Market.jsx`, `renderer/components/OpenModels.jsx` | `electron/hf.js` | `test/hf.test.js` |
| Model Library: API models | Model Library → API models | `.market-tabs button` text "API models" | `renderer/components/Market.jsx` | `electron/market.js` | `test/market.test.js` |
| Terminal (tmux) | Top right → Terminal | `.top-actions [title="Terminal (tmux)"]`, `.terminal-box`, `[data-picker="Terminal workspace"]` | `renderer/components/TerminalView.jsx` | `electron/terminal.js` | `test/terminal.test.js` |
| Project page | Chat → project name | `.ws-name.link`, `[aria-label="Project instructions"]` | `renderer/components/ProjectView.jsx` | `electron/projects.js` | `test/core.test.js` |

## Conversation

| Feature | Open it | Selector | UI | Main | Test |
| --- | --- | --- | --- | --- | --- |
| Message box and send | Open a conversation | `.composer textarea`, `[title="Send (Enter)"]`, `[title="Stop"]` | `renderer/components/Composer.jsx` | `electron/runner.js` | `test/api.test.js` |
| Unsent drafts | Type, then restart | `.composer textarea` | `renderer/components/Composer.jsx` | `electron/drafts.js` | `test/drafts.test.js` |
| Attach files | + menu, drop, paste, or ⌘U | `[aria-label="Add files and more"]`, `.tiles` | `renderer/components/Attachments.jsx` | `electron/files.js` | `test/files.test.js` |
| Agents in a message | Type @ and choose an agent or a model | `.cmd-call`, `.mention-chip`, `.user-bubble .mention-chip`, `.turn-agents`, `.turn-agent` | `renderer/components/CommandMenu.jsx`, `renderer/components/Composer.jsx`, `renderer/components/MentionChip.jsx`, `renderer/components/Message.jsx`, `renderer/components/TurnAgents.jsx`, `renderer/mention-links.mjs` | `electron/named.js`, `electron/mention-syntax.mjs`, `electron/runner.js`, `electron/planner.js` | `test/named.test.js`, `test/mention-chip.test.js` |
| Commands and file mentions | Type / or @ | `.cmd-menu .cmd-item` | `renderer/components/CommandMenu.jsx` | `electron/commands.js` | `test/commands.test.js` |
| Model picker and Overseer | Model chip in the composer | `.model-picker`, `.pick-family`, `.pick-search`, `.overseer-item` | `renderer/components/ModelPicker.jsx`, `renderer/components/ProviderLogo.jsx` | `electron/models-catalog.js`, `electron/planner.js` | `test/models-menu.test.js`, `test/models-catalog.test.js` |
| Access mode and effort | Chips in the composer | `[data-picker="Access mode"]`, `[data-picker="Effort"]` | `renderer/components/Select.jsx` | `electron/providers/catalog.js` | `test/core.test.js` |
| Compare two models | + menu → Compare | `.menu .menu-item` text "Compare with another model…", `.compare-strip` | `renderer/components/Composer.jsx` | `electron/compare.js` | `test/compare.test.js` |
| Prompt library | Bookshelf button in the composer (its name shows on hover) | `.prompt-library-btn`, `[aria-label="Prompt library"]` | `renderer/components/PromptLibrary.jsx` | `electron/prompts.js`, `electron/prompt-market.js` | `test/prompts.test.js` |
| Voice input | Microphone, or hold Fn | `.icon-btn.mic` | `renderer/voice/voice.js` | `electron/speech.js` | `test/speech.test.js` |
| Plan usage ring | Hover the ring in the composer | `.usage-ring`, `.usage-card` | `renderer/limits.js` | `electron/limits.js` | `test/limits.test.js` |
| Replies, tools, thinking | Read a reply | `.msg.assistant`, `.activity`, `.tool-head` | `renderer/components/Message.jsx` | `electron/draft.js` | `test/core.test.js` |
| Tool approval, model question | Appears in the reply and Agents Overview inbox | `[aria-label="Tool approval"]`, `.req-notice`, `.req-cwd`, `[aria-label="Questions from the model"]`, `.req-inbox` | `renderer/components/Requests.jsx`, `renderer/components/RequestInbox.jsx`, `renderer/components/Message.jsx`, `renderer/request-view.mjs` | `electron/pending-decisions.js` | `test/pending-decisions.test.js`, `test/request-view.test.js`, `scripts/smoke.cjs` |
| Time worked | At the end of a finished reply | `.msg-time` | `renderer/components/Message.jsx` | `electron/runner.js` | `test/api.test.js` |
| Edit, rewind, branch | Hover your message | `.msg-action`, `[aria-label="Edit message"]`, `.rewind-menu` | `renderer/components/Message.jsx` | `electron/git.js` | `test/core.test.js` |
| File cards and viewer | Click a file | `.file-card`, `.viewer` | `renderer/components/Files.jsx`, `renderer/components/Viewer.jsx` | `electron/files.js` | `test/files.test.js` |
| Links and controls in replies | Click a link in a reply | `.prose` | `renderer/components/ReplyLink.jsx`, `renderer/components/VisualFrame.jsx` | `electron/visuals.js` | `test/reply-links.test.js`, `test/visuals.test.js` |
| Input navigation | Click the messages, then ↑ and ↓. ⌥⌘↑ and ⌥⌘↓ from anywhere | `.scroller`, `.input-position` | `renderer/components/ThreadView.jsx` | none | `scripts/smoke.cjs` |

## Panes and side panels

| Feature | Open it | Selector | UI | Main | Test |
| --- | --- | --- | --- | --- | --- |
| Split panes | ⌘D or ⇧⌘D | `.panes .pane`, `.pane-divider` | `renderer/App.jsx`, `renderer/components/EmptyPane.jsx` | none | `test/pane-routing.test.js` |
| Pane layouts | Layout button in the top bar | `.layout-grid .layout-option` | `renderer/components/LayoutPicker.jsx` | none | `test/layouts.test.js` |
| Focus mode | ⇧⌘F, Esc leaves | `.app.focus`, `.focus-exit` | `renderer/App.jsx` | `electron/main.js` | `scripts/smoke.cjs`, `test/styles.test.js` |
| Changes and pull requests | Top bar → Changes | `[title="Changes"]`, `.panel .git-files`, `.pr-list` | `renderer/components/SidePanel.jsx` | `electron/git.js`, `electron/github.js` | `test/github.test.js` |
| Artifacts | Top bar → Artifacts | `[title="Artifacts"]`, `.artifact-panel` | `renderer/components/Artifacts.jsx` | `electron/artifacts.mjs` | `test/artifacts.test.js` |
| Overseer run | Top bar → Overseer run | `[title="Overseer run"]`, `.run-tasks` | `renderer/components/RunPanel.jsx` | `electron/planner.js`, `electron/run-loop.js`, `electron/worktree.js` | `test/planner.test.js`, `test/run-loop.test.js` |
| Find in the window | ⌘F, ⌘G, ⇧⌘G | `.find-bar`, `[aria-label="Find in window"]` | `renderer/components/FindBar.jsx` | none | `scripts/smoke.cjs` |

## Settings

Open Settings with ⌘, or the last button in the sidebar. The page buttons are in `.settings-nav`. Agents and routines are not here: see Pages.

| Feature | Open it | Selector | UI | Main | Test |
| --- | --- | --- | --- | --- | --- |
| CLI sign-in, plan usage, updates | Settings → Subscriptions | `.settings-nav button` text "Subscriptions", `.sub-card` | `renderer/components/Settings.jsx`, `renderer/components/CliUpdate.jsx` | `electron/cli-updates.js` | `test/cli-account.test.js`, `test/cli-updates.test.js` |
| Banked Codex reset, link to Claude resets | Settings → Subscriptions → Use reset | `.plan-resets`, `.sub-card .link` | `renderer/components/Settings.jsx` | `electron/limits.js`, `electron/providers/codex-server.js` | `test/limits.test.js` |
| Added CLIs (OpenCode, Grok, Muse, any command) | Model menu → terminal icon, or Settings → Subscriptions → Add a CLI | `[aria-label="Add a CLI"]`, `.cli-form`, `.cli-choice` | `renderer/components/CliForm.jsx`, `renderer/components/ProviderLogo.jsx` | `electron/providers/agents.js`, `electron/providers/acp-agent.js`, `electron/providers/text-agent.js` | `test/agents.test.js` |
| API keys, spend limit | Settings → Models | `.settings-nav button` text "Models" | `renderer/components/Settings.jsx` | `electron/secrets.js`, `electron/spend.js` | `test/spend.test.js` |
| Ship: handoff to a new conversation | Conversation menu → Ship…, or `/ship` | `.dialog.ship`, `.ship-files`, `.ship-handoff`, `.ship-hint` | `renderer/components/Ship.jsx` | `electron/ship.mjs`, `electron/shipping.js` | `test/ship.test.js` |
| Usage this month | Settings → Usage | `.settings-nav button` text "Usage", `.usage-table` | `renderer/components/Usage.jsx` | `electron/usage-log.js` | `test/usage-log.test.js` |
| Local models and engine | Settings → Models → On this Mac | `.local-engine` | `renderer/components/LocalModels.jsx` | `electron/llama.js` | `test/llama.test.js` |
| MCP connectors | Settings → Connectors | `.settings-nav button` text "Connectors" | `renderer/components/Settings.jsx` | `electron/mcp.js` | `test/mcp-auth.test.js` |
| Screen control: see and use other apps | Settings → General → Screen control; each request shows in the reply | `.screen-access`, `[aria-label="Tool approval"]` | `renderer/components/Settings.jsx`, `renderer/components/Requests.jsx` | `electron/screen.js` | `test/screen.test.js` |
| Theme, shortcut, privacy, engineers | Settings → General | `.settings-nav button` text "General", `.shortcut-row` | `renderer/components/Settings.jsx` | `electron/desktop.js` | `test/desktop.test.js`, `test/privacy.test.js` |

## Shared parts

| Feature | Open it | Selector | UI | Main | Test |
| --- | --- | --- | --- | --- | --- |
| Dialogs (name, confirm) | Any rename or delete | `.dialog`, `.dialog-title` | `renderer/components/Dialog.jsx` | none | `scripts/smoke.cjs` |
| Focus and modal keys | Tab, Escape, arrow keys | `.overlay` | `renderer/components/useTopLayer.js`, `renderer/focus.js` | none | `scripts/smoke.cjs` |
| VoiceOver announcements | Automatic | `.announcer` | `renderer/components/Announcer.jsx` | none | `scripts/smoke.cjs` |
| Orchestaff mark | Home and empty states | `.empty-mark` | `renderer/components/Mark.jsx` | none | `scripts/smoke.cjs` |

## Menu shortcuts

| Keys | Action |
| --- | --- |
| `CmdOrCtrl+,` | Settings |
| `CmdOrCtrl+N` | New conversation |
| `CmdOrCtrl+Shift+N` | New window |
| `CmdOrCtrl+U` | Attach files |
| `CmdOrCtrl+F` | Find |
| `CmdOrCtrl+G` | Find next |
| `CmdOrCtrl+Shift+G` | Find previous |
| `CmdOrCtrl+\` | Show or hide the sidebar |
| `CmdOrCtrl+K` | Search conversations |
| `CmdOrCtrl+D` | New split pane |
| `CmdOrCtrl+Shift+D` | New split pane below |
| `CmdOrCtrl+Shift+F` | Focus mode |
| `Ctrl+Tab` | Next area |
| `Ctrl+Shift+Tab` | Previous area |
