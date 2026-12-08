# Overseer phase 2: a planner and engineers

Status: v1 built (2026-12-07); defaults approved: run budget 20% of a week, Opus planner. Date: 2026-12-07. Replaces `2026-12-04-overseer-helpers-design.md` (read-only helpers).

## Intent

One model plans a coding task in detail. Other models do the work. The planner is a strong model (Opus or Fable). The engineers are any model the user has: Codex Sol, Gemini through Antigravity, Claude Sonnet or Haiku, an API model, and also Opus or Fable for the hardest tasks.

The work then uses several subscriptions at the same time. A limit on one plan does not stop the project. The plan and the task results are files, so every model family reads the same context.

## Why the old design changes

The delegation test (TradingViewRep, 2026-12-05 to 12-07) gave Claude permission to call Codex with a `CLAUDE.md` note. Result: 1,608 tool calls, 0 Codex calls, and 0 mentions of Codex. A model that can do the work itself does the work itself. A permission or a request does not change that.

So this design does not ask the planner to delegate. It makes delegation the only way to change files, and it makes the cost of each choice visible and limited. Section "Delegation by construction" has the details.

## Goals

- The planner writes a plan, splits it into tasks, sends each task to an engineer, reviews the result, and merges it.
- Every file change comes from an engineer. The planner cannot change files.
- Orin picks the engineer model for each task: the cheapest model that is strong enough and has plan room. The planner states the strength a task needs, not the model.
- Each engineer works in its own git worktree, so engineers never write in the same files as the user or each other.
- The user sees the plan, every task, its engineer, its diff, and its cost, and can stop any part.
- Context goes between model families as files (plan, task, diff, test output), not as transcripts.

## Non-goals (v1)

- Parallel engineers. v1 runs one engineer at a time. v2 adds parallel tasks.
- Free group chat between agents (the Microsoft AutoGen pattern). Agents talk only through the planner.
- Planner mode in chats and projects. It needs a code workspace in a git repository.
- Antigravity as the planner. agy takes only stdio MCP servers, and the Orin server is HTTP. Antigravity is an engineer.
- Engineers that call other engineers.

## Anti-goals

- A planner that edits files "just this once". No fallback path gives it write access.
- A run that uses up a plan with no limit.
- A merge into the user's branch without the user's approval.
- An Orin tool server that another process on this Mac, or a web page, can call.

## Constraints

- All model calls, tools, and git work stay in `electron/`. The renderer only displays state.
- CLI prompts go through stdin, never argv. Connector secrets never go in argv (B8).
- No new paid service. No new package: MCP SDK 1.32.2 has the server parts.
- Live tests on the user's CLI accounts cost real quota. Fake CLIs test the logic; live tests need approval.
- Antigravity terms (read 2026-12-05): agy as a tool or subagent is allowed; agy as a raw model inside another agent loop is not. Each engineer runs its own agent loop on its task, so the design complies.
- macOS 12, 8 GB RAM. An idle Claude Code process uses about 245 MB (measured).

## Roles

| Role | Models | Access | Job |
|---|---|---|---|
| Planner | Opus or Fable through Claude Code; Codex; an API model | Read files. No edit, write, or shell tools. Orin's planner tools. | Plan, split, dispatch, review, merge. |
| Engineer | Any ready model, Opus and Fable included | Write access inside its own worktree only | Do one task. Report a summary. |
| Reviewer (v2) | A model of a different family from the engineer | Read-only in the task worktree | Check one diff against the task's acceptance checks. |

## Delegation by construction

The planner calls engineers because the system leaves it no other way to finish, and because it can see that engineers cost it less. Each mechanism is enforced in code, not in the prompt.

| # | Mechanism | How Orin enforces it | Effect |
|---|---|---|---|
| 1 | The planner cannot write | Claude Code planner: `--disallowedTools Edit,Write,MultiEdit,NotebookEdit,Bash`. Codex planner: `--sandbox read-only`. API planner: no write tool. A denied write returns: "The planner does not edit files. Send this work to an engineer with dispatch." | The only way to deliver a change is `dispatch`. |
| 2 | The planner has a small budget of its own | The run has a planner budget in tokens (default: 15% of the run budget). Orin reads the planner's usage after each turn. At 80% of it, each tool result carries a warning. At 100%, `read_file` and `search` stop working and return "Planner budget used. Send exploration to an engineer." | Large reading moves to cheap engineers. The planner keeps to planning and review. |
| 3 | Orin picks the engineer model | `dispatch(task, strength)` takes `fast`, `mid`, or `top`. Orin picks the cheapest ready model of that strength with plan room (Overseer rules, plan limits), and prefers a plan other than the planner's. | The planner cannot "choose itself" by default. Usage spreads across plans. |
| 4 | Top strength is rationed | `top` needs a `reason` field. A run allows at most 2 `top` tasks by default. Opus or Fable as an engineer is a `top` choice. | Opus and Fable engineer only the hard tasks, and each use has a logged reason. |
| 5 | Cost is visible | Each tool result ends with a ledger line, for example: "Run budget: 31% used. Planner: 9% of its share. Claude week 52%, Codex week 12%, Antigravity: no reading." | The planner sees the money it spends, not an abstract rule. |
| 6 | The planner's prompt states its role as a fact | The system prompt says: "You are the planner. You cannot edit files. Engineers do all changes. Your budget is small; engineers' budgets are large." No "you may". | No mismatch between the prompt and the tools. |
| 7 | Measurement | Every run records planner tokens, engineer tokens per model, dispatch count, `top` count, rework count, and merged lines. The run page shows them. | We can see whether it works and tune the defaults with data. |

Target for v1: in a run, the planner uses at most 30% of all tokens, and 100% of merged lines come from engineers (true by construction).

## Context between model families

No model gets another model's transcript. Each engineer gets a task packet:

- the task text, its acceptance checks, and the files it may change,
- the part of the plan that applies, and the decisions so far,
- the absolute path of the main checkout (read-only), for code outside its worktree,
- for a follow-up: the planner's review notes. The engineer's own CLI session is resumed, so it keeps its context.

The planner gets back a result packet: the engineer's summary, the diff (`git diff base...task-branch`, capped, with full stats), the test output, and the cost.

The plan and task packets are files in `<userData>/Runs/<run-id>/`: `plan.md`, `tasks/<n>.md`, `results/<n>.md`. Any model family reads them. They outlive sessions, so a run can continue after a plan limit or a restart.

## Git

- Start of a run: Orin records the base commit and makes the integration branch `orin/run-<id>` in its own worktree under `<userData>/Worktrees/<run-id>/integration`. The user's checkout does not change.
- Each task: a worktree under `<userData>/Worktrees/<run-id>/<n>` on branch `orin/run-<id>/<n>`, from the integration branch.
- `merge(n)`: Orin merges the task branch into the integration branch. A conflict fails the merge and returns the conflicting files. The planner can send a fix task.
- End of a run: the run page shows the full diff of the integration branch with **Apply to my branch** and **Discard**. Apply makes a checkpoint first (Rewind works), then merges into the user's current branch. Discard removes the worktrees and branches.
- Git calls use the same hardened settings as `git.js` (no hooks, no fsmonitor, no external diff).

## Planner tools

Served by an MCP server in Orin's main process: Streamable HTTP on `127.0.0.1`, a random port, and one secret token per run. Claude Code and Codex planners get it through their MCP config (B8 path, so the token never enters argv). API planners get the same handlers as built-in tools.

| Tool | Input | Result |
|---|---|---|
| `write_plan` | Markdown | Saves `plan.md`. The run page shows it. |
| `dispatch` | `title`, `task`, `checks`, `files`, `strength`, `reason?`, `followup_of?` | Runs one engineer to the end. Returns the result packet and the ledger line. |
| `status` | — | Tasks, their state, and the ledger. |
| `merge` | `task` | Merged, or a conflict list. |
| `read_file`, `search` | path, query | Bounded reads in the integration worktree. They count against the planner budget. |
| `finish` | summary | Ends the run and shows the integration diff for the user's approval. |

## Engineer runs

- An engineer is a normal Orin CLI or API run with `cwd` set to the task worktree, the task packet as its prompt, and the access mode `auto` (workspace-write for Codex, accept edits for Claude Code and Antigravity).
- A run ends at its reply. Orin then commits the worktree changes on the task branch (`orin: task <n>`), so the diff and merge are exact.
- Limits per engineer run: a time limit (default 20 minutes) and the Stop button.
- Engineer runs show as child conversations under the run. The user can open any engineer's conversation and read it.

## Budgets and limits

| Setting | Default |
|---|---|
| Run budget | 20% of the week of the plans it uses, or $2 of API spend |
| Planner share | 15% of the run budget |
| `top` engineer tasks | 2 per run |
| Dispatches | 25 per run |
| Concurrent engineers | 1 (v1), 3 (v2) |

The run stops and asks the user when it reaches a limit. Defaults are guesses; the measurements tune them.

## UI

- The model menu gets **Planner mode** next to Overseer. The composer chip shows "Planner · Opus".
- A run page: the plan, the task list (state, engineer model, cost, diff stats), the ledger, and the integration diff with Apply and Discard.
- Monochrome theme rules hold: the live task uses the accent; no decorative cards; no edge bars on selected rows.

## Failure handling

| Case | Behavior |
|---|---|
| The engineer's plan is at its limit | Orin picks the next model of the same strength. If none, the task waits and the run page says why. |
| An engineer fails or times out | The result packet has the error. The planner can retry, change the strength, or split the task. |
| Merge conflict | `merge` returns the files. The planner sends a fix task. |
| Orin quits during a run | The run state is on disk. On start, the run shows "Paused" with Continue. |
| The user changes files in the main checkout during a run | Apply merges as git does. A conflict at Apply shows the files and keeps the integration branch. |

## Testing

- Unit: a fake planner CLI that calls the MCP tools in order, fake engineer CLIs that edit files in their worktree, budget and `top` limits, the ledger, merge and conflict paths, the denied-write message, and resume after a restart.
- Unit: model choice per strength with fake plan readings (cheapest with room, prefers a plan other than the planner's).
- Smoke: the run page with a fixture run, Apply and Discard.
- Live (with approval): one small real run, Opus planner with a Haiku or Codex engineer, on a throwaway repository.

## Phases

| Phase | Scope | Size (estimate) |
|---|---|---|
| v1 | One engineer at a time, worktrees, planner tools, budgets, the run page, Apply and Discard | about 1 week |
| v2 | Parallel engineers (up to 3), a cross-family reviewer for each diff, follow-up dispatch into a resumed engineer session | about 1 week |
| v3 | Antigravity as planner (a stdio relay to the Orin server), run templates | later |

## Risks

| Risk | Mitigation |
|---|---|
| The planner splits work badly, so tasks conflict | One task names its files; `merge` reports conflicts; v1 is sequential. |
| Weak engineers produce rework | Acceptance checks in every task; the planner reviews each diff; v2 adds a reviewer of another family. |
| Parallel runs use plans fast | The run budget, the `top` ration, and the dispatch limit. |
| RAM on an 8 GB Mac | v1 runs one engineer; v2 caps at 3. |
| The planner budget is too small for real planning | The setting is visible; the measurements tune the default. |
| Provider terms change | Orin runs only the official CLIs with the user's own sign-in. Recheck the terms before release. |

## v1 as built: differences from this design

| Design | v1 | Why |
|---|---|---|
| Planner on Claude Code, Codex, or an API model | Claude Code only (Opus default, Fable if chosen) | Codex's read-only sandbox still lets it read files with shell commands, so its reading budget cannot be enforced. API planners come later. |
| Planner budget in tokens | Planner budget in bytes read through `read_file` and `search` (200 KB) | Orin does not record per-turn token totals yet (B20). The planner has no other way to read files: Read, Grep, Glob, LS, Task, and WebFetch are disallowed too. |
| Run budget from token use | Run budget from the growth of weekly plan readings since the run started | Plan readings are what the subscriptions limit. |
| Engineer access `auto` | The planner conversation's access mode | The user's access choice carries to the engineers. Claude Code engineers in Auto cannot run shell commands without approval. |
| Task branch `orin/run-<id>/<n>` | `orin/run-<id>-task-<n>` | Git cannot store a ref that is both a file and a folder. |

Live check (2026-12-07, one run on a throwaway repository): the Opus planner called `write_plan`, `dispatch` (strength fast), `merge`, and `finish`, read 0 bytes itself, and did no work of its own. Orin picked GPT-6 Luna on Codex. The run took 57 seconds; after Apply the repository's test passed. The first attempt found that Claude Code asks permission for MCP tools outside Ask first, so the planner tools are pre-allowed (`--allowedTools mcp__orin`).

## Decisions for the user (answered 2026-12-07)

1. Run budget default: 20% of a week (recommended) or a fixed number of dispatches only.
2. The planner model default: Opus (recommended for cost) or Fable.
3. Approve v1 scope as written, then I write the implementation plan.
