# Orchestaff workflow and engineering plan

Status of each item: see "Workflow plan queue" in [BACKLOG.md](BACKLOG.md). Measurements there changed the order: draft recovery first; indexed search and storage work wait for real long conversations.

## 1. Start with a repeatable workflow

Use a fixture with 2,000 messages, two panes, a streaming reply, a large tool log and an unsent draft with a file. Find an earlier decision, jump to the request that produced it, reuse part of that request, switch models, run tests and review the changes. Repeat after restarting Orchestaff. Keep the same workflow usable offline.

Measure on the same Mac and build over 30 runs. Record median and p95 time to the first highlighted match, input jump, library opening and first visible token. Separate provider latency from renderer latency. Track peak memory, dropped draft edits, unexpected disclosure changes and the number of steps to recover context. Use synthetic content and local timings. Keep text, paths and credentials out of metrics.

Proposed release targets are under 100 ms for a warm input jump or library opening and under 200 ms for the first warm search result. Establish the baseline before treating those as gates. Any lost draft, accidental send, permission change or duplicate tool action blocks release.

## 2. Protect work in progress

Composer.jsx holds text and attachment drafts in memory. Keep typing synchronous in React. Add a main-process draft store keyed by workspace and thread, with a revision, text, attachment IDs and update time. Reuse the existing atomic writer in a separate file so typing cannot rewrite the conversation archive.

- Save after 300 ms idle, flush on thread switch and orderly quit, and distinguish pending from durable edits.
- Include the draft revision in send requests. Clear only the revision accepted by the runner. Keep text typed while the previous send was pending.
- Restore after restart without sending. Mark missing files and offer reattachment. If two windows edit the same revision, preserve both versions and offer a comparison.
- Delete drafts with their thread. Offer a session-only mode and an explicit clear action. Test disk-full, forced exit, delayed acknowledgement, rewind and delete during a pending save.

Ship recovery first. It protects every workflow, including prompt reuse and model switching.

## 3. Make history fast without changing reading position

ThreadView.jsx starts with 80 messages and currently mounts the whole history for Find. FindBar.jsx scans rendered text. Keep CSS highlights for accurate inline matches. Move candidate selection off the rendering path.

- Build an in-memory index per thread from message ID, part ID, role, part kind and normalized text. Update the changed part during streaming. Invalidate on edit, branch, rewind and deletion. Keep drafts in a separate transient entry.
- Share normalization with electron/search.js while retaining separate scopes. Sidebar search finds conversations. Window Find stays in the main view. Use rendered Markdown text for matching and map normalized offsets back to visible text.
- Render the page around the selected hit. Anchor by message ID and pixel offset when prepending content. Ignore stale query responses. Keep manual disclosure state independent of search.
- For hidden matches, show a short excerpt and a reveal action. Open only the selected block on request. Restore its previous state on navigation or close.
- Add a Back action after a jump and a return-to-live button while streaming. Resume automatic following only when the reader returns to the end.

Compare indexed results against the existing scanner on fixtures with inline formatting, Unicode, repeated matches, code, tables and hidden output. Keep the current scanner available until parity and timing targets hold.

## 4. Turn prompts into reusable tools

Keep the book beside permissions. Preserve a single action to append text and a separate Send action. Recent inputs stay scoped to the thread by default.

1. Add names, tags, editable copies and workspace collections. Provide Save as prompt on a user message and a shortcut to search from the composer. Support named blanks with an editable preview.
2. Move saved content from local browser storage to a versioned main-process repository with stable IDs. Read existing entries, deduplicate exact text, verify a round trip and retain the original until migration succeeds. Keep favorite and like state separate from prompt versions.
3. Add an optional workspace history view derived from existing messages. Display source thread and date. Never copy attachments, tool output or hidden instructions into a shared pack automatically.
4. Extend packs with author, version, description and content hash. Show what changed before updating an imported copy. Flag slash commands and file mentions before insertion. Keep imported text inert until the user reviews and sends it.

For a hosted community, start with browsing and explicit publishing. Use a separate service for authors, immutable prompt versions, reactions and reports. Enforce one like per account per prompt. Keep favorites private. Provide removal, reporting, moderation, rate limits and offline access to saved versions. Only the selected prompt and reviewed metadata enter a publish request. Require a hosting owner and moderation process before accepting public submissions.

## 5. Make model handoffs predictable

Use runner.js and providers/transcript.js as the source of truth. Extract one function that prepares the actual send and a summary for the model picker. Show whether Orchestaff will resume a session, catch up a parked session or replay a transcript. Include omitted turns, attachment support, effective access mode and estimated context usage. Label unknown limits as unknown.

Offer a pinned handoff with the goal, decisions, changed files, tests and unresolved questions. Let the user edit it. Generate it on request, disclose any extra model call and invalidate stale file references after rewind. Preserve explicit model choices and paid-provider settings.

Test A → B → A with fake providers, including a compacted thread, unavailable CLI, smaller context window, interrupted stream and changed workspace. Verify each missed turn appears once and the preview agrees with the adapter payload.

## 6. Close the loop from request to tested change

Link each run to its originating input, checkpoint, changed files, commands, test outcomes and resulting artifacts. Reuse the existing Git and Overseer panels. Show a compact summary with links to the full evidence. Distinguish passed, failed, skipped and never run.

Persist a run ID and ordered event IDs. Ignore late events after cancellation. On restart, mark unfinished work interrupted and offer inspection. Never replay a tool with uncertain side effects automatically. Before a rewind, preview later user edits and provide a way to preserve them.

Add an optional comparison using the same frozen context in two panes. Default to read-only comparison, show estimated additional usage, and require an explicit choice before applying changes. Keep writes isolated with existing worktrees when comparing implementations.

## 7. Release in small, reversible steps

| Order | Deliverable | Evidence needed |
| --- | --- | --- |
| 1 | Workflow fixtures and draft recovery | Restart, conflict and failed-send tests preserve edits |
| 2 | Indexed search and jump history | Result parity, bounded mounted rows and measured latency |
| 3 | Prompt editing and migration | Round-trip, duplicate, deletion and offline tests |
| 4 | Model handoff preview | Fake-provider payload comparisons and permission checks |
| 5 | Run review and comparison | Cancellation, restart and workspace isolation tests |
| 6 | Hosted community pilot | Explicit publishing, moderation and service outage tests |

Gate each larger change independently. Run npm test and npm run smoke with temporary data and fake providers. Keep old readers through migration and verify rollback against a copy. Profile the existing coalesced JSON store before considering a database migration. If full-file writes dominate, move one high-volume collection at a time and compare counts and content hashes before switching readers.
