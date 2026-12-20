# Orin implementation plan for panes, Discover and interactive replies

Based on main at `bace99f` and the supplied custom visuals and artifacts spec. Planning only. Each numbered task should land with its regression tests. Ship 1–3 first. Task 4 is independent. Finish 5–8 before enabling model instructions in 9.

The user chose fenced blocks, new conversations in the originating workspace, ten additional Anthropic repositories plus twenty vendor repositories, and pinned CDN libraries. Keep the eight presets, four-thread limit and separate Chat and Code tabs. HTML, SVG, Mermaid, Markdown and source code come first. Schedule live React/JSX separately.

## 1. Balance terminal splits and soften borders

- [ ] In `electron/terminal.js`, queue toolbar and shortcut mutations per window. Resolve the current orin window and pane IDs at execution time. Chain the existing directional split with `select-layout -E` on that window in one tmux invocation. Keep the current directory and focus the new pane. If balancing fails after creation, report that the pane exists and offer Equalize without splitting again.
- [ ] Equalize siblings on the split axis. Preserve unrelated branches when directions mix. In `TerminalView.jsx` offer Equalize, keep right/down, presets and mouse resizing, and clear stale preset selection after manual changes. Only explicit actions rebalance. Reattaching, resizing the app and changing theme must preserve manual proportions. Keep the existing new-window fallback for smaller presets.
- [ ] Use single lines, indicators off and the theme’s border/strong pair (#202327/#2f3336 dark, #eceff1/#cfd9de light). Apply window-local options to existing and future orin windows through an idempotent indexed session hook. Preserve user hooks, explicit custom styles, status customization and other sessions. Skip shared windows. Track Orin-owned values so a theme change can update them safely. Ignore unsupported cosmetic options individually.
- [ ] Extend `test/terminal.test.js` on a disposable socket. At 200×50, three right splits previously yielded widths 100/49/24/24. Expect 50/49/49/49 in any order. Repeat vertically, then split twice down inside one column. Allow one cell of rounding per sibling group. Check cwd, active ID, manual resize, zoom, tiny-window failure, new windows, custom hooks and an untouched second session.

## 2. Restore divider hit testing and contain pane content

- [ ] In `renderer/App.jsx` and `styles.css`, replace bare row/col classes with a scoped data-axis. The saved probe measured 52 px for a 7 px row handle because Settings applies a minimum height, padding and border to .row. Reset these locally. Keep `layouts.mjs` as the single source for track boundaries and partial spans. Center a 1 px rule in a 7 px target, widening the rule to 3 px on hover or drag. Avoid duplicate lines and active edge bars.
- [ ] Set no-drag on handles and controls. Limit window drag to free top-row header space, determined from layout areas. Reserve traffic-light space only at the upper left when the sidebar is hidden. Use pointer capture, clean up on cancel, blur, lost capture and unmount, and shield frames during resize. At intersections choose the nearest axis with a deterministic tie. Add arrow-key resizing, accessible values and double-click axis reset.
- [ ] Clamp adjacent tracks to usable minima. When space runs out, use compact headers with a More menu and scroll the grid at its minimum size. Compute handles against that same inner grid. Keep composer clearance measured per pane, short empty states compact, and long code/tables horizontally scrollable inside their pane.
- [ ] Portal ModelPicker, option lists and CommandMenu to the body using Menu.jsx as precedent. Anchor to the trigger, flip, clamp and scroll within the viewport. Include portal and trigger in outside-click logic. Preserve typing, keyboard selection and focus return. The prior model popup started 166 px above the viewport.
- [ ] Extend `test/layouts.test.js`, `test/styles.test.js` and `scripts/smoke.cjs`. Replace synthetic mousedown checks with coordinate input. Test both axes at headers, centers, crossings and partial endpoints. Verify 7 px hit boxes, controls just outside them, unchanged window position and no residual drag state. Confirm native title-bar behavior manually on macOS.

## 3. Open usable conversations in the correct workspace

- [ ] In `renderer/store.js`, capture the initiating thread’s workspace before any await. Route preset growth, split buttons and shortcuts through one placement operation. Use choose/place to preserve existing IDs and preflight capacity. Presets keep focus. Explicit splits focus the new composer. Preserve ratios when only replacing content.
- [ ] Create a real thread per new slot via the existing thread:new settings path, including Ask first for chats. Mark untouched automatic threads provisional in `electron/store.js`. Hide these from recents until first edit, attachment, skill selection, rename or send. Persist that transition before saving work. Never auto-delete ordinary threads or threads with drafts. Reclaim only confirmed unused provisional records after checking all windows, drafts, files and runs. If uncertain, retain them.
- [ ] Reserve slots with operation IDs. Merge refreshes by thread ID. Ignore late results after close, replacement or tab change. Show a retryable EmptyPane only for unresolved slots. Retry only failed creations. Keep the other panes usable.
- [ ] Add a workspace picker to ThreadView headers and EmptyPane. Show the current workspace first, then compatible workspaces, each with New conversation and searchable recent threads. Replace only the target slot. Focus an already visible thread. Synchronize workspaceId on fill, close, focus and deletion. Never move history or copy drafts between threads. Offer other-tab destinations as explicit tab switches with the original grid remembered.
- [ ] Replace smoke expectations for empty slots. Grow one thread to four, type in each, route one to a different workspace, open an existing conversation, shrink, reopen and restart. Verify draft ownership, next split destination, no duplicate recents, delayed IPC, partial failure and no thread creation on a fifth split.

## 4. Expand Discover from 9 to 39 repositories

- [ ] Extend OFFICIAL in `electron/skill-market.js` with the following exact sources. Braces expand under the same owner. Root means an empty prefix. Assign Anthropic to Claude, Azure to Copilot and the remaining additions to Other official.

| Root | Repositories |
|---|---|
| Repository root | anthropics/{knowledge-work-plugins,claude-for-legal,claude-tag-plugins,commerce-agents,life-sciences}, datadog-labs/agent-skills, Shopify/agent-skills, prisma/skills |
| plugins/ | anthropics/{financial-services,healthcare}, trailofbits/skills, microsoft/GitHub-Copilot-for-Azure, expo/skills, hashicorp/agent-skills |
| plugin/skills/ | anthropics/k12-teacher-skills |
| skills/ | anthropics/{claude-for-financial-advisors,oncall-kit}, stripe/ai, elastic/agent-skills, twilio/ai, getsentry/skills, neondatabase/agent-skills, mongodb/agent-skills, cloudflare/skills, figma/mcp-server-guide, firebase/agent-skills, remotion-dev/skills, callstackincubator/agent-skills, PostHog/skills, sanity-io/agent-toolkit |

- [ ] Accept empty roots explicitly in candidate filtering and groupOf. Match real skill folders and exclude hidden tooling, fixtures, tests, evals, examples, vendor and node_modules beneath each configured root. Preserve Microsoft’s existing .github/plugins/ prefix. Label partner/external authors separately from repository owners. Extend plugin dependency warnings. Keep review and pinned folder-only installation.
- [ ] The saved scan of additions counted 1,180 paths and 1,131 distinct SKILL.md blobs. These are estimates before validation. Collapse identical folder tree revisions within a publisher for display, retain alternate paths and stable bookmark/install IDs. Equal names or matching instructions alone can hide different helper files.
- [ ] Fingerprint source configuration to refresh additions immediately. Checkpoint successful repositories, keep last good listings on errors or truncated trees, stop on rate limits and resume unfinished sources first after reset. Keep bounded concurrency and blob reuse. In SkillDiscover.jsx add publisher/group filtering, counts after filtering, progress and partial-result notices. Preserve search, pagination and community results.
- [ ] Expand skill-market and catalog fixtures for root and nested folders, aliases, different helpers, partner attribution, unchanged cache, partial refresh and recovery. Smoke-test Claude, Azure and a root-level vendor through detail and review. Record actual counts separately from fixture assertions.

## 5. Define the reply protocol and version history

- [ ] Add a shared pure parser and tests. Use top-level backtick fences with these opening lines, followed by full content and a matching closing fence.

    ```html visual "Confusion matrix"
    ```html artifact sales-dashboard "Sales dashboard"

- [ ] Require a quoted title and a lowercase slug for artifacts. Use the language for format and extension, including pinescript → .pine. Reserve explicit roles only in assistant prose. Preserve ordinary filenames, unnamed code, nested examples, user text, thinking, tool output and raw exports.
- [ ] Keep `electron/draft.js` as the only stream reducer. In Message.jsx incrementally segment live text with stable message/part/block keys. Show an inline generating placeholder or a clickable artifact pill with streaming Code. Open the active thread’s panel once per new artifact unless dismissed. Never steal focus from typing or another pane. Switch to Preview on complete closure unless the user selected Code. Interrupted or invalid blocks stay readable and inert.
- [ ] Derive versions from completed assistant blocks in full thread order, including multiple blocks per turn. Index by thread and slug with title, language, source, timestamp and message reference. Persist promotions and restores as references in main. Promotion is idempotent. Restore appends a version. Preserve references through export/import and branching, prune invalid references on rewind. Test every split point, CRLF, embedded shorter fences, cancellation, reload, old messages outside pagination and same slug across threads.

## 6. Prove isolation before running generated content

- [ ] Build a dedicated preview document in `electron/visuals.js` and a VisualFrame component. Use a separate local protocol with opaque single-use URLs bound to the owning window and frame. Permit only that extra frame source in renderer/index.html. Keep the app’s script policy and main-frame IPC checks. Avoid relying on srcDoc to relax inherited script restrictions.
- [ ] Use sandbox="allow-scripts" and no-referrer. Serve a restrictive response CSP before any model markup. Default deny, allow inline scripts/styles only inside the sandbox, data images/fonts, no connections, forms, base changes, workers or nested frames. Deny navigation, popups, permissions, downloads and local resources including orin-file. Enforce request restrictions outside the document too. Never forward frame navigation to shell.openExternal.
- [ ] Main fetches only fixed versioned CDN assets from a reviewed manifest, initially Chart.js and D3. Verify pinned digests, reject redirects and query variants, cache verified bytes and inject locally. No arbitrary script URLs. Show source and retry if offline without cache. Keep Mermaid strict, SVG isolated and Markdown free of raw HTML.
- [ ] Bind messages to the current frame window and generation, validate type, size and rate, and revoke on teardown. Accept height, errors, link proposals and draft suggestions only. Treat every payload as untrusted. Test absent Node/Orin access, blocked network and navigation with a local request counter, stale frames, forged messages, offline cache and a working slider. If isolation fails, keep Code available and disable execution.
- [ ] Review against [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security) and [request filtering](https://www.electronjs.org/docs/latest/api/web-request). Test packaged and dev origins, existing PDF viewing and standalone Run.

## 7. Make inline controls and links work

- [x] Reuse VisualFrame for explicit visuals and user-requested HTML snippet previews in Files.jsx. Keep uploaded documents inert. Use ResizeObserver with a 600 px inline cap and internal scrolling above it. Provide title, type, Code, Promote, source download and PNG capture of the rendered area. Keep controls keyboard accessible. Preserve interaction state during unrelated token updates.
- [x] Route Markdown links in replies and previews through one validated handler. Open HTTP(S) in the browser on direct user activation, scroll fragments within the correct message, and recognize unambiguous workspace paths with :line or #Lnumber outside code blocks. Preserve inline code styling. Resolve through threadFile and Files.resolve in main, then open Viewer.jsx at the highlighted line. Reject traversal, symlink escapes, unsafe schemes and missing files with a useful message.
- [x] Keep local visual controls inside the frame. For an external link proposal show the destination in trusted UI and require a click there. Capture errors and rejected promises. Fix with AI and sendPrompt suggestions offer a bounded draft addition through Composer.jsx. Require host activation, preserve text, files and skills, and never submit. Test with two panes and an existing draft.

## 8. Add the Artifacts tab

- [x] Integrate with App.jsx, SidePanel.jsx and renderer/store.js. Use the existing panel slot with a resizable right edge of the chat area. Switch to a full-width drawer when chat and panel minima cannot fit. Restore prior panel, focus and scroll on close. Keep per-thread selection independent in each window.
- [x] Provide artifact and version selectors, Preview/Code, line numbers and syntax highlighting, Copy, Download, Restore, Open separately and Close. Use a separate isolated preview window for desktop. Keep source available for unsupported languages. Show the originating message from each version. Reopening an old pill selects that exact version.
- [x] On follow-up show a removable composer reference such as “Artifact sales-dashboard v2”. Resolve that exact version in main at send time and include its source or a clearly marked bounded summary. Persist the visible reference with the request. Never attach another pane’s selection. If stale, ask for reselection. Test delayed sends, rollback, promotion, restart, narrow drawers and active streams.

## 9. Enable generation and verify the release

- [x] Update FILE_OUTPUT and its Claude, other CLI, local and API routing in `electron/runner.js`. Teach quick visuals versus standalone deliverables, typically over 15 lines, complete replacements under the same slug, supported libraries and ordinary named files. Orin assigns versions. Preserve planner instructions, explicit user formatting, stdin transport and write_file behavior. Avoid duplicate output.
- [x] Run `npm test` and `SMOKE_SHOTS=$(mktemp -d) npm run smoke` using fake providers, market fixtures, temporary data and a private tmux socket. Review both themes at 1440×900 and 860×560 with sidebar and panel toggled. Verify all eight layouts, a running reply beside a draft, real pointer drags across a visual, external links, line jumps, export contents and version recovery after restart.
- [x] Update docs/ARCHITECTURE.md and usage docs with measured results and remaining limits. Keep live React/JSX compilation for a separate isolation review. No install or live account calls are needed for this plan.
