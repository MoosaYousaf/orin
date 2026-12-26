# Orchestaff

Desktop harness for any LLM (CLI subscriptions, API keys, local models, MCP). Electron 43.10.1 (pinned for macOS 12) + React/Vite renderer. Before you edit an area, read its section in `docs/ARCHITECTURE.md` (list them with `grep -n '^#'`). The module map at the top shows where each part is. Do not read the whole file. To find a feature in the UI, its selectors, and its test, use `docs/FEATURE_MAP.md`.

Work that can start now is in `docs/BACKLOG.md` (with a loop protocol for `/loop`). Plans that need decisions are in `docs/ROADMAP.md`.

## Commands

```sh
npm start            # build renderer, open the dev app (own data folder "Orin Dev"; runs next to the installed app)
npm test             # node --test test/*.test.js (fake model servers + a real stdio MCP server)
node --test test/<area>.test.js  # one file, while you work
npm run smoke        # real app, invisible, throwaway data; SMOKE_SHOTS=<dir> saves screenshots, ORIN_TEST_SHOW=1 shows it
npm run icons        # scripts/crayon-mark.cjs -> build/icon.*, renderer/mark.png; docs/cover.html -> cover.png
npm run package:mac  # DMG/ZIP in dist/release (unsigned without a Developer ID cert)
npm run package:mac:release  # signed + notarized; see docs/RELEASING.md
npm run install:mac  # build, ad-hoc sign, install in /Applications (the user's daily app)
```

## Rules

- People see the name Orchestaff. The internal name stays Orin (data folder, Keychain item, bundle id, `ORIN_*`): see Name in `docs/ARCHITECTURE.md`.
- `test/rules.test.js` and `test/styles.test.js` enforce the layer, IPC, window, and style rules. When you add a rule that a scan can check, add it there, not here.
- All data, secrets, model calls, and tools stay in `electron/`. The renderer only displays state and invokes IPC handlers.
- `electron/draft.js` is the only stream reducer. Adapters write parts into it.
- CLI prompts go through stdin, never argv.
- Secrets go through `electron/secrets.js` (Keychain via safeStorage). Never send them to the renderer or commit them.
- Soft theme: slate (dark, the default) and soft white (light), plain. Never pure black. The faint mauve wash is only for an empty new conversation and frosted panels. The accent is the strongest contrast and is only for the primary action, the live state, selection, and the mark. Color only for meaning (danger, success, warning, code, provider logos). Everything that floats is a frosted panel (`--glass-*`). No decorative cards.
- Live tests on the user's CLI accounts cost real quota (Copilot premium requests). Ask before you run more of them.
- When updating Orchestaff from a conversation inside Orchestaff, never quit it from a live tool call: that aborts the conversation. Build and verify a staged app while Orchestaff stays open, then use `scripts/finish-install-mac.cjs` under launchd to wait for the final reply to be saved before quitting, swapping the app, and reopening it. Keep the normal installer's running-app guard. The handoff keeps only the newest `/Applications/.orin-previous-*.app` backup and deletes older ones after a successful install; never delete the newest one.
