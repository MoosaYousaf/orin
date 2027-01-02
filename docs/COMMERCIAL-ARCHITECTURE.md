# Edition and extension contracts

Orchestaff starts from the same public application in all editions. The [Free baseline](FREE-FEATURE-BASELINE.md) includes the existing Runner, Compare and Planner paths. These paths have no dependency on commercial state.

## Build boundary

The public checkout builds with the existing npm scripts. `electron/edition.js` loads the bundled community descriptor synchronously. The default descriptor registers no additional operations. `renderer/extensions/community.js` supplies an empty list of Settings pages. Each page needs `id`, `label`, `icon` (a lucide-react component), and `Component`.

An official build can replace those two entry points in a separate staging tree. Keep private modules out of the public checkout. No environment variable, user setting, renderer argument, downloaded script or filesystem search selects an edition. Bundled code is trusted application code and can be inspected by customers. This boundary organizes distribution, it cannot guarantee secrecy of shipped code.

Private packaging, account authentication, payment handling and license verification are separate work. The public checkout has the automation formats, basic agents and routines, their execution lifecycle, and the Free limits (see [Architecture → Automation](ARCHITECTURE.md#automation)). The automation store reads the limits from the edition policy at each change. Its check and write run in one synchronous call, so two windows cannot both take the last slot. The public checkout has no Pro activation path.

## Main process

The descriptor has an `edition` of `community` or `official`, a synchronous `register(context)`, and an optional synchronous `readGrant()` for official builds. Read only cached, previously verified local access here. All network refresh and grant verification belong to a future account service. Call `changed()` when local state changes so open windows refresh.

An official descriptor can also have `orchestration: { prompt, admit, check? }`. Main gives it to the planner only with live `advancedOrchestration` access. `prompt` is added to the planner's instructions. `admit({ files, working, total })` runs synchronously before each engineer starts and returns a refusal text, or an empty string. `working` lists the engineers of the same run and `total` counts the engineers of all runs. `check(workspaceId)` returns null or `{ command, run({ dir, temp, env, signal }) }`; `run` resolves to `{ passed, code, output }` and gates each merge (Planner runs in `docs/ARCHITECTURE.md`). The bundled module owns the sandbox. The policy cannot raise the planner's own limits, choose a model, or change access.

It can also have `learning: { prompt, read }`. The coordinator asks for it with live `agentLearning` access when a run starts and again when it ends. `prompt` is added to the text of the run. `read(text)` returns null or a list of `{ add }` and `{ remove }`, and throws a reason for the user. The core keeps the limits, the workspace of a note and the credential check (Notes in `docs/ARCHITECTURE.md`).

The context supports these registrations during startup only.

| Method | Responsibility |
| --- | --- |
| `service(id, instance)` | Register a resource with synchronous `dispose()`. Returns the instance for use in closures. |
| `resource(key, count)` | Bind one synchronous authoritative count to a limited resource. |
| `action(id, requirement, handle)` | Register one operation as `extension:<id>`. Use a known capability, resource or explicit `free` requirement. |
| `activity()` | Read current automation, planner runs, pending decision metadata and thread summaries in main with live advanced orchestration access. The reply lookup returns saved assistant parts only. Never return the raw snapshot to IPC. |
| `usage()` | Read the daily usage rows, with workspace and connection names, in main with live historical analytics access. |
| `settingsPage(id)` | Enable a matching, bundled Settings destination. |
| `invoke(id, ...args)` | Dispatch an operation internally after setup using the same policy as IPC. |
| `secrets.get(key)`, `secrets.has(key)`, `secrets.set(key, value)` | Keep the module's own values encrypted through the Keychain. `get` returns null for a value that the Keychain cannot unlock, and `has` still returns true. Main stores each one as `extension:<key>`; other saved keys are out of reach. |
| `background(job, { delay, every })` | Run a check now or after a delay, then on a timer. It follows **Connect automatically** and stops on abort. |
| `openExternal(url)` | Open an https link in the browser. |
| `signal` | Observe the shutdown AbortSignal in long-running work. |
| `changed()` | Notify windows through the existing state refresh event. |

Action, page and service IDs start with a lowercase letter, use lowercase letters, digits and hyphens, and have a maximum length of 64. Each namespace rejects duplicates. The host validates registrations before binding channels and uses the existing app-window sender check. Detached previews have no extension access. A setup error removes installed extension handlers, aborts work, disposes registered services in reverse order and keeps Free usable. Confirmed quit uses the same cleanup. Extensions must stop their own in-flight work on abort.

Each handler validates its own arguments and returns only safe display data. Do not accept grants, counts, tool permissions or billing decisions from the renderer. Keep filesystem, model, spending and tool permissions independent. Preserve approval and cancellation controls through every access transition.

## Access policy

`state().access` exposes edition, effective plan, status, limits, boolean capabilities and Settings page IDs. No raw grants or credentials enter the snapshot. The existing renderer store already refreshes this state. UI visibility is informational. Main rechecks access when dispatching an action, including calls made without a window.

| Input | Effective access |
| --- | --- |
| Community, absent grant, error or malformed grant | Free |
| Official, plan `pro`, status `active` or `trial`, future integer `validUntil` in epoch milliseconds | Pro through the local deadline |
| Expired grant or elapsed deadline | Free with expired status |

The seven Pro flags are `advancedScheduling`, `workflowRecovery`, `verificationPipelines`, `historicalAnalytics`, `advancedOrchestration`, `agentLearning` and `liveControl`. Unknown requirements fail registration. Use `free` for operations like reading or exporting existing records that must survive downgrade.

Free has one slot each for `activeAgents`, `activeRoutines` and `savedWorkflows`. A null limit means uncapped local use. Each counted operation must add exactly one slot, commit the updated local count before resolving, and leave no partial write on failure. Multiple windows and internal callers share a per-resource queue. Recheck counts and access at the front of the queue. Use separate operations for deletion and edits that consume no new slot. Bulk or multi-resource transactions will require an explicit atomic implementation. Never enqueue another operation for the same resource from inside its own pending handler.

## Live host and panels

`register` gets `live()`, which returns the host of an official live session and throws without the `liveControl` capability, at each use. The host is built in `main.js`:

- `screen`: `see` and `perform` of `electron/screen.js`. They run without an approval card, so a module may call them only for a command that the user gave. Every other limit of Screen control stays.
- `threads`: `electron/thread-access.js`. It lists, opens, reads, and sends to the user's own conversations. It cannot answer an approval or change a setting.
- `microphone(reason)`: asks macOS, then keeps the microphone. It returns the function that gives it back.
- `panel(id, options)`: a small window over every app (`electron/panels.js`). It never takes the keyboard. Its page calls only the functions in `options.calls`, through the channel `panel:call`.
- `shortcut`, `onEnd` (screen lock, sleep, Screen control off), `audit`, `locale`.

An official build may replace `renderer/extensions/Panel.jsx` (the page of its panels) and `renderer/extensions/SidebarTools.jsx` (its buttons above Settings).

## Renderer

An official build may replace `renderer/extensions/AgentActivity.jsx` with its Agent manager. The Agents page shows it as the Activity part in the official edition only. Its operations must check capabilities in main on every call.

The staged renderer entry exports `pages`, an array of objects with `id`, a text `label` and a React function `Component`. Only IDs registered in main appear in Settings. The renderer prefixes IDs with `extension:` to avoid conflicts with built-in navigation. A missing or failed module leaves built-in Settings available. Renderer code never imports a path supplied by IPC.

## Tests

Run `node --test test/free-baseline.test.js test/capabilities.test.js test/extensions.test.js` for focused checks. Test descriptors are injected directly into the host in Node tests. The packaged application has no test plan override. Run `npm test` and `npm run smoke` before release.
