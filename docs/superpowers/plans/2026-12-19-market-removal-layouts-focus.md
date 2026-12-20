# Live Skill Market, Clean Removal, Pane Layouts, and Focus Transcript: Implementation Plan

> **For the engineer (Gemini Helium):** Do the tasks in order. One task = one commit. If the superpowers skills are available, use superpowers:executing-plans. Steps use checkboxes (`- [ ]`). The planner (Claude Opus 5.5) made every decision in "Decisions". Do not change a decision. If a decision fails in practice, stop and report the real error.

**Goal:** Discover shows real skills from official publishers and the skills.sh community, live. Removing a skill is one clear dialog. Chat panes and tmux panes use the same 8 layout presets. Focus mode shows no bullets.

**Architecture:** A new main-process module `electron/skill-market.js` indexes 9 official GitHub repositories (tree + SKILL.md frontmatter, cached) and searches skills.sh. Its listings use the existing catalog listing shape, so the existing review and install path works. Installs download only the skill folder at a pinned commit. A pure module `renderer/layouts.mjs` defines the 8 presets for both the chat pane grid and tmux.

**Tech stack:** Electron 43.8.9 (pinned for macOS 12), Node `fetch`, React + Vite renderer, `node --test`, tmux 3.6b (on this Mac), `scripts/smoke.cjs`.

**Spec:** This plan is the spec (user request, 2026-12-19). Background: `docs/superpowers/specs/2026-12-17-skills-design.md`, `docs/ARCHITECTURE.md`. Read `CLAUDE.md` (project) first.

## Decisions

| ID | Decision | Reason |
|---|---|---|
| M1 | Official sources = the 9 repositories in the table below. No other repository gets the "Official" mark. | Verified on GitHub 2026-12-19. |
| M2 | Use `openai/plugins`, not `openai/skills`. | The `openai/skills` README says: "This repository is deprecated." |
| M3 | Community search = `GET https://skills.sh/api/search?q=<query>` (optional `&owner=<github-owner>`). No key. | The open-source `skills` CLI 1.11.0 (MIT, Vercel) uses this route. The documented `/api/v1/*` routes return 401 without a Vercel OIDC token. skills.sh terms: per-IP rate limit; "Reasonable use, including caching results ... is encouraged". |
| M4 | Install counts are shown as "installs on skills.sh". They never make a listing official. | Counts can be inflated. Seen 2026-12-19: `qu-skills/superpowers/ai-video-generation` with 966,260 installs, a name that borrows from `obra/superpowers`. |
| M5 | A market install downloads only the skill folder, file by file, from `raw.githubusercontent.com` at the pinned commit. | `openai/plugins` (116 MB packed) and `github/awesome-copilot` (145 MB) are larger than the 20 MB tarball limit (`LIMITS.bytes`). |
| M6 | Discover hides the Orin starter listings (`orin:*`) in the default view. An "Orin starter" chip still shows them. | The user wants real skills, not Orin's own. Curated Collections (`electron/skill-groups.js`) still use the starter listings. |
| M7 | An update shows only when the skill folder changed (folder tree SHA), not when the repository has a new commit. | Busy repositories get new commits daily. A commit-based check shows false updates every day. |
| M8 | Remove = one dialog for library skills, external copies, and bulk. Files go to the Trash. The dialog offers "Turn off here instead". | User request: clean, user-friendly removal. |
| L1 | Chat and tmux use the same 8 presets, same ids, same icons. | User request: TradingView-style preset layouts in both places. |
| L2 | A layout change never closes a conversation and never kills a tmux pane. | Panes can hold running work. |
| L3 | tmux mouse mode is on for the `orin` session only. Option-drag selects text. | Click to focus a pane and drag pane borders. |
| F1 | Focus mode shows no `●` bullets. Input, thinking, tools, and output differ by marker, tone, and spacing. Markdown lists keep their bullets. | User request. |

**Official sources (M1):**

| Repository | Publisher | Family | Roots (a SKILL.md counts only below one of these) |
|---|---|---|---|
| `anthropics/skills` | Anthropic | `claude` | `skills/` |
| `anthropics/claude-plugins-official` | Anthropic | `claude` | `plugins/`, `external_plugins/` |
| `openai/plugins` | OpenAI | `codex` | `plugins/` |
| `google-gemini/gemini-skills` | Google Gemini | `gemini` | `skills/` |
| `google/skills` | Google | `gemini` | `skills/` |
| `github/awesome-copilot` | GitHub | `copilot` | `skills/` |
| `microsoft/skills` | Microsoft | `copilot` | `.github/plugins/` |
| `huggingface/skills` | Hugging Face | `other` | `skills/` |
| `vercel-labs/agent-skills` | Vercel | `other` | `skills/` |

**Layout presets (L1):**

| id | label (exact, also the `aria-label`) | slots | cols | rows | areas (slot index per cell, row by row) | tmux |
|---|---|---|---|---|---|---|
| `single` | 1 pane | 1 | 1 | 1 | `[[0]]` | zoom the active pane |
| `cols-2` | 2 side by side | 2 | 2 | 1 | `[[0,1]]` | `even-horizontal` |
| `rows-2` | 2 stacked | 2 | 1 | 2 | `[[0],[1]]` | `even-vertical` |
| `cols-3` | 3 side by side | 3 | 3 | 1 | `[[0,1,2]]` | `even-horizontal` |
| `rows-3` | 3 stacked | 3 | 1 | 3 | `[[0],[1],[2]]` | `even-vertical` |
| `main-left` | 1 left, 2 right | 3 | 2 | 2 | `[[0,1],[0,2]]` | `main-vertical` |
| `main-top` | 1 top, 2 bottom | 3 | 2 | 2 | `[[0,0],[1,2]]` | `main-horizontal` |
| `grid-4` | 2 by 2 | 4 | 2 | 2 | `[[0,1],[2,3]]` | `tiled` |

## Global Constraints

- All network, files, and tmux commands stay in `electron/`. The renderer only calls IPC handlers in `electron/main.js` (`window.orin.invoke`).
- Monochrome theme. Color only for meaning (danger, success, warning, code). The accent is only for the primary action, the live state, selection, and the mark. No decorative cards.
- Selected and active states use a background, never a side bar. `test/styles.test.js` guards this.
- Draw new icons as SVG: 16-unit viewBox, lines on pixel centers (`.5`), stroke 1.33. The user's display is 1440x900 at 1x.
- No paid services, no API keys, no new npm dependencies.
- Every GitHub API call goes through `gh api` first when `gh` works (5,000 requests an hour), then unauthenticated `fetch` (60 requests an hour).
- Send no personal data in requests. Use the header `user-agent: Orin`.
- UI text: short, plain, one word for one meaning. Use "Remove" (not "Delete") for skills.
- Run `npm test` after each task. Run `npm run smoke` in Tasks 3, 5, 7, 11, and 12.
- Do not quit Orin. Do not push. Do not install. Task 12 says when to ask the user.
- Kill only processes that you started (by PID). Never kill by name pattern.

## Review Focus

1. **GitHub limit reached** (60 an hour without `gh`). Expected: cached listings stay; Discover shows "GitHub limit reached. Try again after HH:MM."; nothing is half-written. Test: Task 8 `market: a failed repo keeps its listings and reports the limit`.
2. **skills.sh is down or changes its JSON.** Expected: the Community section says "Community search is unavailable."; official listings still work. Test: Task 9 `market search: a bad response fails clearly`.
3. **A community skill folder name differs from its skills.sh id, or the folder is gone.** Expected: a clear error, nothing staged. Test: Task 9 `market detail: no matching folder fails clearly`.
4. **The user removes an external skill that is a symbolic link.** Expected: only the link goes to the Trash; the target folder stays. Test: Task 2 `removeExternal on a linked folder removes only the link`. Not proven for `shell.trashItem`: Task 12 has a manual check.
5. **More panes open than the chosen preset has slots** (chat or tmux). Expected: no conversation leaves the sidebar, no tmux pane dies, the active pane stays visible. Tests: Task 4 `choose keeps the active thread`, Task 6 `a layout never closes panes`.

---

### Task 1: Focus mode without bullets

**Files:**
- Modify: `renderer/styles.css` (focus-mode block, about lines 680-704)
- Test: `test/styles.test.js`
- Modify: `scripts/smoke.cjs` (focus-mode step, about line 1023)

**Interfaces:** none.

- [ ] **Step 1: Write the failing tests** in `test/styles.test.js`:

```js
test('styles: focus mode draws no bullet before replies, tools, or thinking', () => {
  const bad = rules.filter(r => r.selector.includes('.app.focus') && /::?before/.test(r.selector) && /content\s*:\s*'●'/.test(r.body));
  assert.deepEqual(bad.map(r => r.selector), []);
});

test('styles: focus mode replies start at the left edge', () => {
  const bad = rules.filter(r => r.selector.split(',').some(s => s.trim() === '.app.focus .msg.assistant') && /padding-left/.test(r.body));
  assert.deepEqual(bad.map(r => r.selector), []);
});
```

- [ ] **Step 2: Run** `node --test test/styles.test.js`. Expected: both new tests FAIL.

- [ ] **Step 3: Edit `renderer/styles.css`.**
  - Delete the rule `.app.focus .msg.assistant { padding-left: 18px; }`.
  - Delete the rule that sets `position: relative` on `.app.focus .msg.assistant > .prose, … > .tool, … > .thinking`.
  - Delete the 4 rules that use `.app.focus .msg.assistant > … ::before` (the `●` and its 3 color rules).
  - Keep the user input marker (`.app.focus .user-bubble::before { content: '>' }`) and the composer `>` marker.
  - Add these rules in the focus-mode block:

```css
/* Focus mode tells rows apart by marker, tone, and spacing: input has '>' and a band, thinking is dim italic,
   tools are quiet one-line rows, output is full contrast. Markdown lists keep their own bullets. */
.app.focus .thinking .disclosure { font: inherit; font-style: italic; color: var(--text-3); }
.app.focus .thinking-body { font: inherit; color: var(--text-3); }
.app.focus .tool-name { color: var(--text-2); }
.app.focus .msg.assistant > .tool + .tool { margin-top: 0; }
.app.focus .msg.assistant > :is(.tool, .thinking) + .prose,
.app.focus .msg.assistant > .prose + :is(.tool, .thinking) { margin-top: 12px; }
```

- [ ] **Step 4: Run** `node --test test/styles.test.js`. Expected: PASS (all tests in the file).

- [ ] **Step 5: Add a smoke check.** In the focus-mode step of `scripts/smoke.cjs` (after `'focus mode fills the window'`), add an `until` that passes when at least one assistant row exists and none has a bullet: `(l => l.length > 0 && l.every(e => getComputedStyle(e, '::before').content === 'none'))([...document.querySelectorAll('.app.focus .msg.assistant > :is(.prose, .tool)')])`. Label: `'focus mode shows no bullets'`. If the thread at that step has no reply, move the check to a later focus-mode step that has one.

- [ ] **Step 6: Run** `npm test`. Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add renderer/styles.css test/styles.test.js scripts/smoke.cjs
git commit -m "Focus mode: no bullets; input, thinking, tools, and output differ by tone and spacing"
```

---

### Task 2: Remove external skill copies (main process)

**Files:**
- Modify: `electron/skill-library.js` (next to `toggleExternal`, about line 290)
- Modify: `electron/main.js` (next to `'skills:external'`, about line 747)
- Test: `test/skills.test.js`

**Interfaces:**
- Produces: `SkillLibrary#removeExternal(skill: { kind: 'personal'|'repository', path: string, name: string }, workspace: { id: string, path: string }): Promise<void>`
- Produces: IPC `'skills:remove-external'(workspaceId: string, folder: string) → Promise<void>`

- [ ] **Step 1: Write the failing tests** in `test/skills.test.js` (use the existing setup at line 24, where `trash` records the path and deletes it):

```js
test('removeExternal moves a personal copy to the Trash and forgets its settings', async t => {
  // make <home>/.claude/skills/notes/SKILL.md; skill = { kind: 'personal', path, name: 'notes' }
  library.toggleExternal(skill, workspace, false);
  await library.removeExternal(skill, workspace);
  assert.deepEqual(trashed.at(-1), skill.path);
  assert.equal(fs.existsSync(skill.path), false);
  assert.equal(library.data.external['personal:' + skill.path], undefined);
});

test('removeExternal on a linked folder removes only the link', async t => {
  // target = <root>/elsewhere/linked with SKILL.md; link = <home>/.claude/skills/linked -> target
  await library.removeExternal({ kind: 'personal', path: link, name: 'linked' }, workspace);
  assert.throws(() => fs.lstatSync(link), /ENOENT/);
  assert.ok(fs.existsSync(path.join(target, 'SKILL.md')));
});

test('removeExternal refuses folders inside Orin skill storage', async t => {
  await assert.rejects(library.removeExternal({ kind: 'personal', path: path.join(library.dir, 'library', 'x'), name: 'x' }, workspace), /Orin manages this folder/);
});
```

- [ ] **Step 2: Run** `node --test test/skills.test.js`. Expected: the 3 new tests FAIL (`removeExternal is not a function`).

- [ ] **Step 3: Implement `removeExternal`.**
  - Resolve `skill.path` with `path.resolve`. If it equals `this.dir` or starts with `this.dir + path.sep`, throw `Error('Orin manages this folder. Remove the skill from My Skills instead.')`.
  - Use `fs.lstatSync` (never follow the link). If the path does not exist, throw `Error('This skill folder is already gone.')`.
  - Call `await this.trash(skill.path)` on the path itself.
  - For `kind === 'personal'`: delete `this.data.external[this.externalKey(skill, workspace)]`. For `kind === 'repository'`: keep the record (other worktrees of the same repository use the same key).
  - Call `this.write()`.

- [ ] **Step 4: Add the IPC handler** in `electron/main.js`, the same lookup as `'skills:external'`:

```js
'skills:remove-external': async (id, folder) => {
  const workspace = store.workspace(id);
  const skill = (await skillDelivery.inventory(workspace)).find(f => !f.managed && f.path === folder);
  if (!skill) throw new Error('This skill folder changed. Refresh the list.');
  await skillLibrary.removeExternal(skill, workspace);
  skillsChanged();
},
```

- [ ] **Step 5: Run** `node --test test/skills.test.js`. Expected: PASS.

- [ ] **Step 6: Run** `npm test`. Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add electron/skill-library.js electron/main.js test/skills.test.js
git commit -m "Skills: remove external personal and workspace copies to the Trash"
```

---

### Task 3: One Remove dialog and visible Remove buttons

**Files:**
- Create: `renderer/components/RemoveSkill.jsx`
- Modify: `renderer/components/Skills.jsx` (row grid, row menu, bulk action, external rows)
- Modify: `renderer/components/Skills.css` (`.library-grid` columns, lines 18 and 37)
- Modify: `scripts/smoke.cjs` (lines 535-538)

**Interfaces:**
- Consumes: IPC `'skills:remove'(name, id, includeAdopted)` (exists), `'skills:remove-external'` (Task 2), `'skills:toggle'(workspaceId, name, on)` (exists), `'skills:external'(workspaceId, path, on)` (exists), `'skills:list'(workspaceId)` (exists).
- Produces: `RemoveSkillDialog({ target, workspaceId, onClose })` where `target` is one of `{ kind: 'library', name: string }`, `{ kind: 'external', copy: FoundSkill }`, `{ kind: 'bulk', skills: LibrarySkill[] }`. Task 11 uses it from Discover with `{ kind: 'library', name }`.

- [ ] **Step 1: Write `RemoveSkillDialog`.** Use a `<dialog className="dialog">` opened with `showModal()` (same pattern as `CatalogDetails` in `SkillDiscover.jsx`). For `kind: 'library'`, load `skills:list` and find the record by name. Exact text:

| Part | library | external, personal | external, repository | bulk |
|---|---|---|---|---|
| Title | `Remove {name}?` | `Remove {name}?` | `Remove {name}?` | `Remove {n} skills?` |
| Summary | `Orin stops using it in every workspace and moves its files to the Trash.` | `Moves {path, with ~ for the home folder} to the Trash. {Claude Code / Codex / Antigravity from readers} stop loading it in every project.` | `Moves {path relative to the workspace} to the Trash. The folder is part of this workspace, so git shows it as deleted.` | `Orin stops using {names} in every workspace and moves their files to the Trash.` |
| Checkbox (only when the skill has adopted copies) | `Also move the original copies to the Trash` | none | none | none |
| Details (`<details><summary>What changes</summary>`) | "Moves to the Trash:" + paths; "Stays:" edited copies and other copies with the same name | the path | the path | the names |
| Note | `You can put files back from the Trash in Finder. Orin does not restore the skill's settings.` | same | same | same |
| Buttons | Cancel · `Turn off here instead` (only when active here) · `Remove` (danger) | same | same | Cancel · `Remove` (danger) |

  - "Remove" calls the matching IPC (`skills:remove` with `includeAdopted` from the checkbox; `skills:remove-external`; for bulk, one `skills:remove` per skill, then report failures the same way `apply('delete')` does now).
  - "Turn off here instead" calls `skills:toggle(workspaceId, name, false)` or `skills:external(workspaceId, path, false)`.
  - After success: `toast('Removed {name}. Its files are in the Trash.')` (bulk: `Removed {n} skills. Their files are in the Trash.`) and `onClose()`.

- [ ] **Step 2: Wire it into `Skills.jsx`.**
  - Add state `const [removing, setRemoving] = useState(null)` and render `<RemoveSkillDialog>` when set.
  - Library row: add `<button className="icon-btn skill-remove" aria-label={`Remove ${s.name}`}><Trash2 size={15} /></button>` before the `More for …` button. Color `var(--text-3)`; `var(--danger)` on hover and focus.
  - Row menu: replace "Delete skill…" and "Delete with original copies…" with one item `Remove skill…` (icon `Trash2`, danger).
  - Bulk menu: rename `delete: 'Delete skills…'` to `delete: 'Remove skills…'`; it opens the dialog with `{ kind: 'bulk', skills: chosen }`. Remove the old `askConfirm` text for delete.
  - External copy row (`external` render function): add `<button className="btn sm" aria-label={`Remove ${s.source} ${s.name}`}>Remove…</button>` after "Add to Orin…".
  - Delete the old `remove` function and its `askConfirm` message.
- [ ] **Step 3: Update `.library-grid`** in `Skills.css`: add one `28px` column before the last column at line 18, and one `26px` column in the narrow rule at line 37.
- [ ] **Step 4: Update smoke** lines 535-538: click `[aria-label="Remove smoke-notes"]`; wait for `.dialog-title` text `Remove smoke-notes?`; `clickText(win, '.dialog .btn', 'Remove')` must match the button whose text is exactly `Remove` (make the match exact if `clickText` matches by "includes"). Keep the check that the folder and the record are gone.
- [ ] **Step 5: Run** `npm test`, then `npm run smoke`. Expected: all pass. Known smoke flakes (rerun once, report both runs): tmux step, drag-to-reorder step, suggestion-chip step.
- [ ] **Step 6: Commit**

```bash
git add renderer/components/RemoveSkill.jsx renderer/components/Skills.jsx renderer/components/Skills.css scripts/smoke.cjs
git commit -m "Skills: one Remove dialog with a Trash note and a turn-off option; Remove on every row"
```

---

### Task 4: Layout model (pure module)

**Files:**
- Create: `renderer/layouts.mjs`
- Test: `test/layouts.test.js` (import with `await import('../renderer/layouts.mjs')`, as `test/run-review.test.js` does)

**Interfaces (Produces; Tasks 5 and 7 use these exact names):**
- `LAYOUTS: Record<string, { label: string, slots: number, cols: number, rows: number, areas: number[][] }>` — the table in Decisions.
- `ORDER: string[]` — `['single','cols-2','rows-2','cols-3','rows-3','main-left','main-top','grid-4']`.
- `equal(n: number): number[]`
- `grow(id: string, prefer: 'cols'|'rows' = 'cols'): string|null`
- `shrink(id: string): string`
- `place(state: { layout, panes, threadId }, id: string, prefer = 'cols'): { layout, panes }` — throws `Error('Up to 4 panes fit. Close a pane first.')`.
- `removeSlot(state: { layout, panes }, index: number): { layout, panes }`
- `choose(state: { layout, panes, threadId }, next: string): { layout, panes }`
- `gridStyle(id: string, cols: number[], rows: number[]): { gridTemplateColumns, gridTemplateRows, gridTemplateAreas }`
- `dividers(id: string): { axis: 'col'|'row', index: number, from: number, to: number }[]`
- `dividerStyle(divider, cols: number[], rows: number[]): { left, top, width, height }` (CSS strings)
- `resize(fractions: number[], index: number, delta: number, min: number): number[]`

`panes` is `(string|null)[]` with `panes.length === LAYOUTS[layout].slots`. `null` is an empty slot.

`grow` table (from → `cols` / `rows`): `single` → `cols-2` / `rows-2`; `cols-2` → `cols-3` / `main-left`; `rows-2` → `main-top` / `rows-3`; any 3-slot preset → `grid-4` / `grid-4`; `grid-4` → `null` / `null`.

`shrink` table: `cols-2`, `rows-2` → `single`; `cols-3` → `cols-2`; `rows-3` → `rows-2`; `main-left` → `cols-2`; `main-top` → `rows-2`; `grid-4` → `main-left`; `single` → `single`. Invariant: `LAYOUTS[shrink(id)].slots === LAYOUTS[id].slots - 1` for every id except `single`.

- [ ] **Step 1: Write the failing tests:**

```js
test('layouts: every preset has a consistent grid', async () => {
  const { LAYOUTS, ORDER } = await import('../renderer/layouts.mjs');
  assert.deepEqual(Object.keys(LAYOUTS), ORDER);
  for (const [id, l] of Object.entries(LAYOUTS)) {
    assert.equal(l.areas.length, l.rows, id);
    assert.ok(l.areas.every(r => r.length === l.cols), id);
    assert.deepEqual([...new Set(l.areas.flat())].sort(), [...Array(l.slots).keys()], id);
  }
});

test('layouts: grow and shrink follow the tables', async () => {
  const { grow, shrink, LAYOUTS, ORDER } = await import('../renderer/layouts.mjs');
  assert.equal(grow('single'), 'cols-2'); assert.equal(grow('single', 'rows'), 'rows-2');
  assert.equal(grow('cols-2', 'rows'), 'main-left'); assert.equal(grow('rows-2'), 'main-top');
  assert.equal(grow('main-top'), 'grid-4'); assert.equal(grow('grid-4'), null);
  for (const id of ORDER.filter(id => id !== 'single')) assert.equal(LAYOUTS[shrink(id)].slots, LAYOUTS[id].slots - 1, id);
});

test('layouts: place fills an empty slot before it grows', async () => {
  const { place } = await import('../renderer/layouts.mjs');
  assert.deepEqual(place({ layout: 'grid-4', panes: ['a', null, 'b', null], threadId: 'a' }, 'c'), { layout: 'grid-4', panes: ['a', 'c', 'b', null] });
  assert.deepEqual(place({ layout: 'cols-2', panes: ['a', 'b'], threadId: 'a' }, 'c', 'rows'), { layout: 'main-left', panes: ['a', 'b', 'c'] });
  assert.deepEqual(place({ layout: 'cols-2', panes: ['a', 'b'], threadId: 'a' }, 'b'), { layout: 'cols-2', panes: ['a', 'b'] });
  assert.throws(() => place({ layout: 'grid-4', panes: ['a', 'b', 'c', 'd'], threadId: 'a' }, 'e'), /Up to 4 panes fit/);
});

test('layouts: choose keeps the active thread', async () => {
  const { choose } = await import('../renderer/layouts.mjs');
  assert.deepEqual(choose({ layout: 'grid-4', panes: ['a', 'b', 'c', 'd'], threadId: 'd' }, 'cols-2'), { layout: 'cols-2', panes: ['a', 'd'] });
  assert.deepEqual(choose({ layout: 'cols-2', panes: ['a', 'b'], threadId: 'a' }, 'grid-4'), { layout: 'grid-4', panes: ['a', 'b', null, null] });
  assert.deepEqual(choose({ layout: 'cols-2', panes: ['a', null], threadId: 'a' }, 'single'), { layout: 'single', panes: ['a'] });
});

test('layouts: removeSlot shrinks the preset', async () => {
  const { removeSlot } = await import('../renderer/layouts.mjs');
  assert.deepEqual(removeSlot({ layout: 'grid-4', panes: ['a', 'b', 'c', 'd'] }, 1), { layout: 'main-left', panes: ['a', 'c', 'd'] });
  assert.deepEqual(removeSlot({ layout: 'cols-2', panes: ['a', 'b'] }, 0), { layout: 'single', panes: ['b'] });
});

test('layouts: dividers follow the areas', async () => {
  const { dividers } = await import('../renderer/layouts.mjs');
  assert.deepEqual(dividers('single'), []);
  assert.deepEqual(dividers('cols-2'), [{ axis: 'col', index: 0, from: 0, to: 1 }]);
  assert.deepEqual(dividers('main-left'), [{ axis: 'col', index: 0, from: 0, to: 2 }, { axis: 'row', index: 0, from: 1, to: 2 }]);
  assert.deepEqual(dividers('main-top'), [{ axis: 'col', index: 0, from: 1, to: 2 }, { axis: 'row', index: 0, from: 0, to: 2 }]);
  assert.deepEqual(dividers('grid-4'), [{ axis: 'col', index: 0, from: 0, to: 2 }, { axis: 'row', index: 0, from: 0, to: 2 }]);
});

test('layouts: grid style and resize', async () => {
  const { gridStyle, resize } = await import('../renderer/layouts.mjs');
  assert.deepEqual(gridStyle('main-top', [0.5, 0.5], [0.4, 0.6]), {
    gridTemplateColumns: 'minmax(0, 0.5fr) minmax(0, 0.5fr)', gridTemplateRows: 'minmax(0, 0.4fr) minmax(0, 0.6fr)',
    gridTemplateAreas: '"s0 s0" "s1 s2"'
  });
  const near = (actual, expected) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-9, `${actual} vs ${expected}`));
  near(resize([0.5, 0.5], 0, 0.2, 0.1), [0.7, 0.3]);            // the pair sum stays the same
  near(resize([0.5, 0.5], 0, 0.9, 0.1), [0.9, 0.1]);            // clamped at min
  near(resize([0.25, 0.25, 0.5], 1, -0.2, 0.1), [0.25, 0.1, 0.65]); // only the pair index, index + 1 changes
});
```

- [ ] **Step 2: Run** `node --test test/layouts.test.js`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `renderer/layouts.mjs`.** Rules the tests do not show:
  - `dividers`: a `col` divider sits between column `i` and `i+1` on each row `r` where `areas[r][i] !== areas[r][i+1]`; merge contiguous rows into one `{ from, to }` span. A `row` divider is the same on the other axis. Return all `col` dividers first, then all `row` dividers.
  - `choose`: take the non-null ids in slot order. If more ids than slots, keep the active thread and the first `slots - 1` other ids, in their original order. Pad with `null`.
  - `dividerStyle` for `col`: `left: calc(<sum of cols[0..index]> * 100% - 3px)`, `width: 7px`, `top`/`height` from the row fractions of `from..to` in `%`. `row` is the same on the other axis.
- [ ] **Step 4: Run** `node --test test/layouts.test.js`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add renderer/layouts.mjs test/layouts.test.js
git commit -m "Pane layouts: 8 presets with grow, shrink, choose, dividers, and resize"
```

---

### Task 5: Chat pane grid with a layout picker

**Files:**
- Create: `renderer/components/LayoutPicker.jsx`, `renderer/components/EmptyPane.jsx`
- Modify: `renderer/store.js` (lines 15-17 initial `ui`; 49-60 `refresh`; 67-160 pane functions; about line 190 menu actions)
- Modify: `renderer/App.jsx` (`Panes`, lines 20-50)
- Modify: `renderer/components/ThreadView.jsx` (`Header`, lines 13-39; `ThreadView` props)
- Modify: `electron/main.js` (View menu, line 1013)
- Modify: `renderer/styles.css` (lines 621-628)
- Modify: `scripts/smoke.cjs` (after line 1003)

**Interfaces:**
- Consumes: everything in Task 4.
- Produces (store): `setLayout(id: string): void`, `fillSlot(index: number, id: string): Promise<void>`, `closeSlot(index: number): void`, `closePane(id: string): void` (now `closeSlot(panes.indexOf(id))`), `openInSplit(id: string, prefer = 'cols'): Promise<void>`, `newThread(workspaceId, { split = false, prefer = 'cols', slot = null } = {})`. `MAX_PANES` stays 4. `equal` is re-exported from `layouts.mjs`.
- Produces (UI): `LayoutPicker({ value: string, onChange: (id) => void, label = 'Pane layout' })` and `LayoutIcon({ id: string })`. Task 7 reuses both.

**State change:** replace `ui.sizes` with `ui.layout` (default `'single'`), `ui.cols` (default `[1]`), `ui.rows` (default `[1]`). UI state is not saved to disk, so there is no migration.

Store rules:
- No open thread (home, project, terminal, market, skills): `panes = []`, layout `single`.
- `refresh`: map a deleted thread id to `null` (do not filter). If the active thread was deleted, the first non-null pane becomes active. If no non-null pane remains: `panes = []`, layout `single`, `threadId = null`.
- `show(id, split, prefer)`: a thread of the other tab → `[id]`, `single`. Not split: if `id` is in `panes`, focus it; if no active pane, `[id]`, `single`; else replace the active slot. Split: use `place`. When the layout id changes, reset `cols` and `rows` with `equal`.
- `remembered` and `switchView` save and restore `panes`, `layout`, `cols`, `rows` (map missing threads to `null`; the same empty rule as `refresh`).
- `setLayout(id)`: `choose`, then equal `cols` and `rows`. No open thread: do nothing.
- `closeSlot(index)`: `removeSlot`; if no non-null pane remains, use the empty rule. The active thread moves to the nearest non-null pane.
- Menu action `'split'`: if `ui.terminal`, dispatch `window.dispatchEvent(new CustomEvent('orin-terminal', { detail: 'split-right' }))`; else `newThread(undefined, { split: true, prefer: 'cols' })`. New action `'split-down'`: `'split-down'` for the terminal, `prefer: 'rows'` for chat.

- [ ] **Step 1: Store and `Panes`.** Implement the store rules. Rewrite `Panes` in `App.jsx`:
  - `.panes` gets `style={gridStyle(layout, cols, rows)}`. Each slot renders `<div className="pane …" style={{ gridArea: 's' + i }}>` with `ThreadView` (thread id) or `EmptyPane` (null).
  - Focus mode or an active thread outside `panes`: render only `[threadId]` with `single`.
  - Render one `<div className={`pane-divider ${d.axis}`} role="separator" aria-orientation={d.axis === 'col' ? 'vertical' : 'horizontal'}>` per `dividers(layout)` entry, positioned with `dividerStyle`. Dragging uses `resize` with the fractions captured at mousedown. Minimum: 340 px for a column, 220 px for a row (keep the `0.6 / n` cap from the current code). Double-click: equal fractions on that axis. Add `body.resizing-rows` for the row cursor.
  - Pass `ThreadView` the props `slots` (slot count) and `index`. Show the split button when the filled count is below 4. Show "Close pane" when `slots > 1`.
- [ ] **Step 2: `EmptyPane({ index })`.** Text: heading `Empty pane`; button `New conversation` (`newThread(undefined, { slot: index })`); up to 8 recent conversations of the current tab that are not in a pane, newest first, each a button that calls `fillSlot(index, id)`; an icon button `Close pane` (`closeSlot(index)`). Plain rows with a hover background, no cards.
- [ ] **Step 3: `LayoutPicker`.** An icon button (`aria-label={label}`, shows `LayoutIcon` of `value`) opens the existing `Menu` with 8 icon buttons in a 4 x 2 grid, in `ORDER`. Each button: `aria-label` and `title` = the preset label, `aria-pressed` = current. Selected = background only. `LayoutIcon` draws, in a 16 x 16 SVG, stroke 1.33, `currentColor`, no fill: an outer `rect x=1.5 y=2.5 width=13 height=11 rx=1.5`, and one line per `dividers(id)` entry. Line positions: column edges `[1.5, 8.5, 14.5]` for 2 columns and `[1.5, 5.5, 10.5, 14.5]` for 3; row edges `[2.5, 8.5, 13.5]` for 2 rows and `[2.5, 6.5, 9.5, 13.5]` for 3. A divider spans the edges of its `from..to` tracks.
- [ ] **Step 4: Header and menu.** In `ThreadView` `Header`, add `<LayoutPicker value={layout} onChange={setLayout} />` after the split button. In `electron/main.js` View menu, after "New Split Pane", add `{ label: 'New Split Pane Below', accelerator: 'CmdOrCtrl+Shift+D', click: () => focused('split-down') }`.
- [ ] **Step 5: CSS.** `.panes { flex: 1; min-height: 0; display: grid; position: relative; }`. `.pane { min-height: 0; overflow: hidden; }`. `.pane-divider { position: absolute; z-index: 3; }`. `.pane-divider.col { cursor: col-resize; background: linear-gradient(var(--border), var(--border)) center / 1px 100% no-repeat; }`. `.pane-divider.row { cursor: row-resize; background: linear-gradient(var(--border), var(--border)) center / 100% 1px no-repeat; }`. Hover and drag: the line grows to 3 px with `--border-strong` (as today). Remove the flex-only `margin: 0 -3px`.
- [ ] **Step 6: Smoke.** After the divider step (line 1003): open `.pane.active [aria-label="Pane layout"]`, click `[aria-label="2 stacked"]`, wait until 2 `.pane` and the second pane's top is at least 100 px below the first and `.pane-divider.row` exists (`'2 stacked layout'`). Then `2 by 2`: wait until 4 `.pane` and 2 `.empty-pane` (`'2 by 2 layout shows empty panes'`). Then `2 side by side`: wait until 2 `.pane` and no `.empty-pane` (`'back to 2 side by side'`). This order keeps both threads for the focus-mode step after it.
- [ ] **Step 7: Run** `npm test`, then `npm run smoke`. Expected: all pass. Save light and dark screenshots of the picker and a `main-left` layout (`SMOKE_SHOTS=/tmp/orin-layout-shots npm run smoke`) for the user.
- [ ] **Step 8: Commit**

```bash
git add renderer/store.js renderer/App.jsx renderer/components/ThreadView.jsx renderer/components/LayoutPicker.jsx renderer/components/EmptyPane.jsx renderer/styles.css electron/main.js scripts/smoke.cjs
git commit -m "Chat panes: 8 preset layouts in a grid, empty panes, row dividers, and split below (Shift-Cmd-D)"
```

---

### Task 6: tmux pane commands (main process)

**Files:**
- Modify: `electron/terminal.js`
- Modify: `electron/main.js` (next to the `terminal:*` handlers, about line 990)
- Test: create `test/terminal.test.js`

**Interfaces (Produces):**
- `Terminal#split(direction: 'right'|'down'): Promise<void>` — `split-window -t orin: -h|-v -c '#{pane_current_path}'`.
- `Terminal#layout(id: string): Promise<{ window: 'same'|'new' }>`
- `Terminal#closePane(): Promise<void>` — `kill-pane -t orin:`.
- `Terminal#paneCommand(): Promise<string>` — `display -p -t orin: '#{pane_current_command}'`.
- IPC (each with `assertSender(event)`): `'terminal:split'(direction)`, `'terminal:layout'(id)`, `'terminal:close-pane'()`, `'terminal:pane-command'()`.
- Exported `TMUX_LAYOUTS`: `{ single: [1, null], 'cols-2': [2, 'even-horizontal'], 'rows-2': [2, 'even-vertical'], 'cols-3': [3, 'even-horizontal'], 'rows-3': [3, 'even-vertical'], 'main-left': [3, 'main-vertical'], 'main-top': [3, 'main-horizontal'], 'grid-4': [4, 'tiled'] }`.

`layout(id)` algorithm:
1. Unknown id → throw `Error('Unknown layout.')`. Read `n = #{window_panes}` of `orin:`.
2. `single`: if `n > 1` and `#{window_zoomed_flag}` is `0`, run `resize-pane -Z -t orin:`. Return `{ window: 'same' }`.
3. If `n > need`: `new-window -t orin: -c '#{pane_current_path}'`; `n = 1`; result `'new'`.
4. While `n < need`: `split-window -d -t orin: -c '#{pane_current_path}'`; `n++`.
5. For `main-vertical`: `set-window-option -t orin: main-pane-width 50%`. For `main-horizontal`: `main-pane-height 50%`. Then `select-layout -t orin: <name>`.

Run every command with `execFile(tmuxPath(), [...socket, ...args])`, the same `env` as `open()`, timeout 5,000 ms. Read `ORIN_TMUX_SOCKET` at call time. If tmux says it cannot find the session, throw `Error('Open the Terminal page first.')`.

- [ ] **Step 1: Write the failing tests** (skip the file when `tmuxPath()` is null). Each test sets a unique `process.env.ORIN_TMUX_SOCKET`, runs `new-session -d -s orin -x 200 -y 50`, and runs `kill-server` in `t.after`. Helper `panes()` reads `list-panes -t orin: -F '#{pane_left} #{pane_top} #{pane_width} #{pane_height}'`.

```js
test('terminal: split right and down add panes', ...)            // split('right') → 2 panes; split('down') → 3 panes
test('terminal: a layout adds the missing panes and arranges them', ...) // layout('main-left') → 3 panes; exactly one pane has left 0 and full window height; its width is within 2 cells of half the window
test('terminal: a layout never closes panes', ...)               // 4 panes; layout('cols-2') → { window: 'new' }; window 1 still has 4 panes; the new window has 2
test('terminal: one pane zooms the active pane', ...)            // 2 panes; layout('single') → '#{window_zoomed_flag}' is '1'; still 2 panes
test('terminal: close pane ends only the active pane', ...)      // 2 panes; closePane() → 1 pane
test('terminal: commands fail clearly without a session', ...)   // kill-server; split('right') rejects /Open the Terminal page first/
test('terminal: unknown directions and layouts are refused', ...) // split('left') rejects /Unknown direction/; layout('x') rejects /Unknown layout/
```

- [ ] **Step 2: Run** `node --test test/terminal.test.js`. Expected: FAIL (`split is not a function`).
- [ ] **Step 3: Implement** the methods and the IPC handlers. If tmux 3.6b refuses `50%` for `main-pane-width`, compute cells from `#{window_width}` / 2 and say so in the commit message.
- [ ] **Step 4: Run** `node --test test/terminal.test.js`. Expected: PASS. Then `npm test`. Expected: all pass.
- [ ] **Step 5: Commit**

```bash
git add electron/terminal.js electron/main.js test/terminal.test.js
git commit -m "Terminal: tmux split, preset layouts that never kill panes, and close pane"
```

---

### Task 7: Terminal toolbar, shortcuts, and mouse

**Files:**
- Modify: `renderer/components/TerminalView.jsx`
- Modify: `electron/terminal.js` (`open()`, the tmux command chain)
- Modify: `scripts/smoke.cjs` (after line 1065)

**Interfaces:**
- Consumes: Task 6 IPC; `LayoutPicker` from Task 5; the `orin-terminal` window event from Task 5.

- [ ] **Step 1: Toolbar.** In the Terminal top bar, right side, add icon buttons (class `icon-btn no-drag`). Each button's `aria-label` and `title` are the exact text below. If the installed `lucide-react` has no `Rows2` export, use `<LayoutIcon id="rows-2" />` for that button.
  - `Split right (⌘D)` (`Columns2`) → `call('terminal:split', 'right')`.
  - `Split down (⇧⌘D)` (`Rows2`) → `call('terminal:split', 'down')`.
  - `<LayoutPicker value={chosen} onChange={...} label="tmux layout" />` → `call('terminal:layout', id)`; keep `chosen` in component state (default `single`). When the result is `{ window: 'new' }`, toast `This window has more panes than the layout. tmux opened it in a new window.`
  - `Close pane` (`X`) → `call('terminal:pane-command')`; if the command is not `zsh`, `bash`, `fish`, or `sh`, ask first with `askConfirm({ title: 'Close the active pane?', message: '{command} runs in it. tmux stops it.', confirmLabel: 'Close pane', danger: true })`; then `call('terminal:close-pane')`.
  - After each action, call `term.focus()`. Show errors with `toast`.
- [ ] **Step 2: Shortcuts.** Listen for the `orin-terminal` window event: `split-right` and `split-down` run the same calls. Do not bind keys in xterm (the menu accelerators fire first).
- [ ] **Step 3: Mouse.** In `open()`, append `';', 'set', '-t', SESSION, 'mouse', 'on'` to the tmux command chain. In the xterm options, add `macOptionClickForcesSelection: true`. Add `title="Option-drag selects text"` to `.terminal-box`.
- [ ] **Step 4: Smoke.** After `'typed text reaches tmux'`: click `[aria-label="Split right (⌘D)"]`; poll in Node (up to 10 s) until `execFileSync(tmuxBin, ['-L', process.env.ORIN_TMUX_SOCKET, 'display', '-p', '-t', 'orin:', '#{window_panes}'])` is `2`. Then choose `1 left, 2 right` in the tmux layout picker and poll until `3`. Check `#{mouse}` of session `orin` is `on`.
- [ ] **Step 5: Run** `npm test`, then `npm run smoke`. Expected: all pass.
- [ ] **Step 6: Commit**

```bash
git add renderer/components/TerminalView.jsx electron/terminal.js scripts/smoke.cjs
git commit -m "Terminal page: split right and down, preset layouts, close pane, and mouse for the orin session"
```

---

### Task 8: Official skill index (`SkillMarket`, part 1)

**Files:**
- Create: `electron/skill-market.js`
- Test: create `test/skill-market.test.js`

**Interfaces (Produces):**
- `OFFICIAL: { repo, publisher, family, roots: string[] }[]` — the M1 table, exact.
- `groupOf(root: string, folder: string): string` — the path between `root` and the last folder, without a final `skills` segment. `groupOf('plugins/', 'plugins/adobe/skills/batch-edit')` → `'adobe'`; `groupOf('skills/', 'skills/cloud/bigquery')` → `'cloud'`; `groupOf('skills/', 'skills/pdf')` → `''`.
- `class SkillMarket` — `constructor({ file, fetch = globalThis.fetch, gh = null, now = Date.now, sources = OFFICIAL, fixture = null })`.
  - `status(): { at: string|null, indexing: boolean, errors: string[], limitedUntil: number|null }`
  - `stale(): boolean` — exactly `now() - Date.parse(at ?? 0) > 24 h && now() - (attempt ?? 0) > 15 min`. `at` = last full success (ISO string). `attempt` = start time (ms) of the last refresh, success or failure. This stops a refresh loop when the Mac is offline.
  - `refresh({ force = false } = {}): Promise<{ updated: number, errors: string[] }>` — one run at a time; a second call gets the same promise.
  - `items(): Listing[]` — official listings, then resolved community listings (Task 9).
- `Listing` (same fields as `SkillCatalog` listings, plus market fields): `{ id, name, title, description, category, publisher, keywords, requirements, license, compatibility, source: { kind: 'github', repo, ref, subdir }, version, revision, feed, url, family, official, group, installs, market: true }`.
  - Official id: `'gh:' + repo + '/' + subdir`. `version` = commit SHA. `revision` = the tree SHA of the skill folder (M7). `feed` = `'Official'`. `category` = `group || publisher`. `title` and `name` = frontmatter `name` or the folder name. `requirements` = frontmatter `compatibility` text or `''`. `license` = frontmatter `license` or `''`. `compatibility` = `'unknown'`. `installs` = `null`. `url` = `https://github.com/<repo>/tree/<sha>/<subdir>`.
- Cache file `orin-skill-market.json`: `{ version: 1, at, attempt, repos: { [repo]: { sha, at, listings } }, blobs: { [blobSha]: { name, description, license, compatibility } }, resolved: { [id]: Listing } }`. Write with `writeJson` from `electron/atomic.js`.

Refresh per repository:
1. Commit SHA: `gh api --hostname github.com repos/<repo>/commits/HEAD --jq .sha` when `gh` works, else `GET https://api.github.com/repos/<repo>/commits/HEAD` (`.sha`). If the SHA equals the cached one, skip the repository.
2. Tree: `repos/<repo>/git/trees/<sha>?recursive=1` (same `gh` then `fetch` order).
3. Candidates: `type === 'blob'`, path ends with `/SKILL.md`, path starts with a root. At most 1,000 per repository, sorted by path.
4. Frontmatter: reuse `blobs[entry.sha]` when present. Else `GET https://raw.githubusercontent.com/<repo>/<sha>/<path, each segment URI-encoded>` with header `range: bytes=0-8191`, `redirect: 'error'`, 10 s timeout. Accept 200 or 206. Read at most 8,192 bytes, then cancel the body. Parse with `frontmatter()` from `electron/skills.js`. At most 6 requests at a time. A failed file is skipped.
5. Replace the repository entry only after all steps finish. Drop blob cache entries that no listing uses.
- API errors: on 403 or 429, read `x-ratelimit-reset` (seconds) into `limitedUntil` and throw `Error('GitHub limit reached. Try again after ' + time + '.')` (local `HH:MM`). The repository keeps its old listings; `status().errors` holds `'<repo>: <message>'`.
- `fixture` (a JSON file path, smoke only): replace `fetch` with a function that answers from the file (keys: full request URL → `{ status, headers, body }`), and set `gh` to null.

- [ ] **Step 1: Write the failing tests** with a fake `fetch` that routes by URL and counts calls, and `gh: null`. Fixture repo `acme/skills` (`OFFICIAL`-shaped source `{ repo: 'acme/skills', publisher: 'Acme', family: 'claude', roots: ['skills/', 'plugins/'] }`):

```js
test('market: indexes official repos from the tree and SKILL.md frontmatter', ...)
// listing.id === 'gh:acme/skills/skills/pdf', name 'pdf', description from frontmatter, publisher 'Acme',
// family 'claude', official true, version === commit sha, revision === tree sha of 'skills/pdf',
// source deepEqual { kind: 'github', repo: 'acme/skills', ref: sha, subdir: 'skills/pdf' }, every raw request had header range 'bytes=0-8191'
test('market: only paths below a root count', ...)                 // 'docs/x/SKILL.md' gives no listing
test('market: groupOf reads the plugin or folder group', ...)      // the 3 examples in Interfaces
test('market: skips a repo whose commit did not change', ...)      // second refresh({ force: true }): no trees request
test('market: reuses frontmatter when the blob did not change', ...) // new commit sha, same blob sha: raw request count unchanged
test('market: a new commit that does not touch the skill folder keeps its revision', ...)
test('market: a failed repo keeps its listings and reports the limit', ...) // 403 + x-ratelimit-reset → old listings stay; status().errors[0] starts with 'acme/skills:'; status().limitedUntil === reset * 1000
test('market: refresh runs once at a time', ...)                   // two parallel refresh() calls → one commits request
test('market: a failed refresh does not retry for 15 minutes', ...) // stale() false at +14 min, true at +16 min when at is old
test('market: the official list is exact', ...)                    // OFFICIAL.map(s => s.repo) deepEqual the 9 repos in M1, in table order
```

- [ ] **Step 2: Run** `node --test test/skill-market.test.js`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `electron/skill-market.js` (index part only).
- [ ] **Step 4: Run** `node --test test/skill-market.test.js`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add electron/skill-market.js test/skill-market.test.js
git commit -m "Skill market: index 9 official GitHub skill repositories with cached frontmatter"
```

---

### Task 9: Community search and detail (`SkillMarket`, part 2)

**Files:**
- Modify: `electron/skill-market.js`
- Test: `test/skill-market.test.js`

**Interfaces (Produces):**
- `search(query: string): Promise<Listing[]>`
  - Trimmed query shorter than 2 characters → `[]`, no request.
  - `GET https://skills.sh/api/search?q=<query>` (10 s timeout). Expected JSON: `{ skills: [{ id, source, skillId, name, installs }] }`. Any other shape or a non-200 status → throw `Error('Community search is unavailable.')`.
  - Keep only `source` matching `/^[\w.-]+\/[\w.-]+$/` (GitHub `owner/repo`). Drop other sources (for example `open.feishu.cn/...`).
  - When `source` is an official repository and an official listing has a folder name equal to `skillId`: return that official listing with `installs` set. Else a community listing: `{ id: 'sh:' + source + '/' + skillId, name: skillId, title: name, description: '', publisher: owner, family: 'community', official: false, installs, source: null, version: null, revision: null, feed: 'skills.sh', url: 'https://github.com/' + source, market: true, ... }` with empty strings for the other text fields.
  - Cache results per query for 10 minutes, at most 50 queries.
- `detail(id: string): Promise<{ listing: Listing, repo: { stars: number, createdAt: string, archived: boolean }, warnings: string[] }>`
  - Official id: the cached listing, plus `repos/<repo>` info.
  - Community id: commit SHA, tree, and `repos/<repo>` (3 API calls). Candidates: folders with a `SKILL.md` whose folder name equals `skillId`. With more than one, prefer the one whose frontmatter `name` equals `skillId`, then the shortest path. None → throw `Error('The skill folder was not found in <repo>. It may have moved.')`. Build a full listing (description, license, requirements, pinned `version`, `revision`, `source.subdir`). Store it in `resolved` (at most 200, drop the oldest). `items()` now includes it.
  - Warnings (exact text):
    - When `group` is set and the repository is `anthropics/claude-plugins-official`, `openai/plugins`, or `microsoft/skills`: `Part of the <group> plugin. It can need the plugin's tools.`
    - Community, `installs >= 10000`, and (`createdAt` less than 30 days ago or `stars < 5`): `New or little-known repository with many installs. Check the publisher before you install.`
    - `archived`: `The repository is archived. It gets no updates.`
    - No license: `No license is stated.`
- `files(listing: Listing): Promise<{ path: string, size: number }[]>` — the tree of `listing.version`, entries of `type === 'blob'` below `listing.source.subdir`, paths relative to it. An entry of `type === 'commit'` (submodule) or mode `120000` (link) → throw `Error('This skill folder has links or submodules. Orin cannot install it.')`.

- [ ] **Step 1: Write the failing tests:**

```js
test('market search: maps skills.sh results and drops non-GitHub sources', ...) // 3 results incl. 'open.feishu.cn/lark' → 2 listings; ids start 'sh:'; installs kept; official false
test('market search: an official repo result returns the official listing', ...) // source 'acme/skills', skillId 'pdf' → id 'gh:acme/skills/skills/pdf', installs set
test('market search: lookalike repos never get the official mark', ...)       // source 'qu-skills/superpowers' → official false, family 'community'
test('market search: a short query sends no request', ...)                   // search(' a ') → [] and fetch not called
test('market search: a bad response fails clearly', ...)                     // status 503 → rejects /Community search is unavailable/; body { foo: 1 } → same
test('market detail: resolves a community skill to a pinned folder', ...)     // version === sha; source.subdir === 'skills/foo'; description from frontmatter; items() includes it
test('market detail: no matching folder fails clearly', ...)                  // rejects /was not found in/
test('market detail: warns about a new repository with many installs', ...)   // createdAt 3 days ago, installs 50000 → warning text exact
test('market files: lists the folder and refuses links', ...)                 // blob entries relative to subdir; a mode 120000 entry → rejects /links or submodules/
```

- [ ] **Step 2: Run** `node --test test/skill-market.test.js`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** `search`, `detail`, and `files`.
- [ ] **Step 4: Run** `node --test test/skill-market.test.js`. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add electron/skill-market.js test/skill-market.test.js
git commit -m "Skill market: skills.sh community search, pinned detail with trust warnings, and folder file lists"
```

---

### Task 10: Folder-only install and catalog integration

**Files:**
- Modify: `electron/skill-sources.js` (`materialize`, line 173)
- Modify: `electron/skill-catalog.js` (constructor, `items`, `view`, `stage`)
- Modify: `electron/main.js` (construction near line 944; `'skills:discover'` at line 632; new handlers)
- Modify: `electron/skill-insights.js` only if `workspaceSignals` has no other user after this task (then delete it)
- Test: `test/skill-install.test.js`, `test/skill-catalog.test.js`

**Interfaces:**
- Consumes: `SkillMarket` (Tasks 8, 9).
- Produces:
  - `materialize(source, root, options)`: when `source.kind === 'github'` and `Array.isArray(source.files)`, download each file from `https://raw.githubusercontent.com/<repo>/<commit>/<subdir>/<file path>` with `options.get || download` (limit `LIMITS.file`). Check before any download: every path passes `relative()`, count `<= LIMITS.files`, each `size <= LIMITS.file`, total `<= LIMITS.bytes`. At most 6 downloads at a time. Delete `source.files` after the download, so the library record does not store it. Else the current tarball path.
  - `new SkillCatalog(file, get = fetchFeed, market = null)`; `items()` = starter, feeds, then `market.items()`.
  - `SkillCatalog#decorate(listings: Listing[], records): Listing[]` — the `installed`, `saved`, `imported` fields that `view()` adds, as one shared function. `imported` = `record.source.catalogRevision ?? record.source.catalogVersion`.
  - `SkillCatalog#stage` becomes `async`. Origin adds `catalogRevision: item.revision ?? version`. "Already installed" compares revisions (`catalogRevision ?? catalogVersion` with `item.revision ?? version`). When `item.market`, set `source.files = await this.market.files(item)` before `installer.stage`.
  - IPC: `'skills:discover'(workspaceId)` → `{ ...skillCatalog.view(records), market: skillMarket.status(), share }` (no `signals`). When `skillMarket.stale()`, start `skillMarket.refresh().finally(skillsChanged)` without waiting.
  - IPC: `'skills:market-refresh'()` → `await skillMarket.refresh({ force: true }); skillsChanged(); return skillMarket.status();`
  - IPC: `'skills:market-search'(query)` → `skillCatalog.decorate(await skillMarket.search(String(query)), records)`.
  - IPC: `'skills:market-detail'(id)` → `{ ...result, listing: skillCatalog.decorate([result.listing], records)[0] }` from `skillMarket.detail(String(id))`.
  - Construction: `skillMarket = new SkillMarket({ file: path.join(app.getPath('userData'), 'orin-skill-market.json'), gh: args => github.gh(os.homedir(), args, { timeout: 15000 }), fixture: devEnv('ORIN_SKILL_MARKET_FIXTURE') })`, then pass it to `SkillCatalog`.

- [ ] **Step 1: Write the failing tests:**

```js
// test/skill-install.test.js
test('skill source: folder-only download fetches each file at the pinned commit', ...)
// source { kind: 'github', repo: 'acme/skills', ref: SHA, catalogVersion: SHA, subdir: 'skills/pdf', files: [{ path: 'SKILL.md', size: 60 }, { path: 'scripts/a.py', size: 10 }] }
// get receives exactly the 2 raw URLs; both files exist under root; source.files === undefined; no codeload URL requested
test('skill source: folder-only download refuses unsafe paths and oversized folders before downloading', ...)
// files [{ path: '../x', size: 1 }] → rejects; total size LIMITS.bytes + 1 → rejects; get never called

// test/skill-catalog.test.js
test('catalog: a market listing stages through review with a pinned commit', ...)
// fake market with one listing + files(); stage → review.name 'pdf'; library.list() empty until install;
// after install: record.source.catalogId === 'gh:acme/skills/skills/pdf', record.source.catalogRevision === TREE_SHA, record.source.files === undefined
test('catalog: a new commit with the same folder revision is not an update', ...)
// after install, market listing version changes, revision same → view item.imported === item.revision
```

  Also change the existing line in `test/skill-catalog.test.js` (`assert.throws(() => catalog.stage(...), /already installed/)`) to `await assert.rejects(catalog.stage(...), /already installed/)`.

- [ ] **Step 2: Run** `node --test test/skill-install.test.js test/skill-catalog.test.js`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the interfaces above.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit**

```bash
git add electron/skill-sources.js electron/skill-catalog.js electron/main.js electron/skill-insights.js test/skill-install.test.js test/skill-catalog.test.js
git commit -m "Skill market in the catalog: folder-only installs at a pinned commit, revision-based updates, market IPC"
```

---

### Task 11: Discover page rebuild

**Files:**
- Modify: `renderer/components/SkillDiscover.jsx`
- Modify: `renderer/components/Skills.css`
- Create: `test/fixtures/skill-market-fixture.json`
- Modify: `scripts/smoke.cjs` (Discover steps, lines 542-560; set `ORIN_SKILL_MARKET_FIXTURE` where the smoke app starts)

**Interfaces:**
- Consumes: Task 10 IPC; `RemoveSkillDialog` (Task 3); `SkillReview` (exists).

Page behavior:

| Part | Behavior |
|---|---|
| Header | `Discover`, a `Refresh` button (`skills:market-refresh`), the existing `Catalog sources` button. |
| Status line | `Official listings updated {date}` · `Updating official listings…` while `market.indexing` · each `market.errors` entry as a warning line. |
| Search | Placeholder `Search official and community skills`. Filters official and feed listings at once (title, name, description, publisher, group). Query of 2 or more characters: after 350 ms, call `skills:market-search`. |
| From chips | `All`, `Claude`, `Codex`, `Gemini`, `Copilot`, `Other official`, `Community`, `Orin starter`, and `My catalogs` (only with feeds). Families: `claude`, `codex`, `gemini`, `copilot`, `other`; `Community` = skills.sh results; `Orin starter` = ids that start with `orin:`; `My catalogs` = feed listings. `All` hides `Orin starter` (M6). Selected chip = background only. |
| Sort | `Relevance` (default: title matches first; with no query, family order of the chips, then title), `Most installed` (listings without installs last), `Name A–Z`. |
| Sections | `Official` (and feed) listings first. Then `Community on skills.sh` with search results that are not already shown, sorted by installs. Community chip with no query: task buttons `code review`, `testing`, `frontend`, `documents`, `git`, `data` that set the query, and the text `Type at least 2 characters to search skills.sh.` |
| Official card | Title; `{publisher} · {group}` or `{publisher}`; description (2 lines); text badge `Official` (no color); foot: installs when known (`{n} installs on skills.sh`), Get / Installed / Update. Update when `installed` and `imported !== (revision ?? version)`. Bookmark as today. |
| Community card | Title; `owner/repo`; `{n} installs on skills.sh`; Get / Installed. No bookmark until resolved (`version` set). |
| Details dialog | On open, call `skills:market-detail` for `gh:` and `sh:` ids; show `Checking GitHub…` until it answers. The review buttons stay disabled until the detail answers (a community listing is not stageable before it resolves). On error, show the error text and keep the buttons disabled. Show description, publisher, `Source` (`owner/repo` + folder), `Pinned commit` (first 10 characters), license (or the warning), requirements, stars, and every warning (warning color). Buttons: `Review and install`, `Try once`, `Review update` (as today) and, when installed, `Remove` → `RemoveSkillDialog` with `{ kind: 'library', name: item.installed }`. |
| Errors | Search failure: `Community search is unavailable.` in the Community section only. |

Delete the category select, the workspace-signal "Matches …" line, and the `Suggested categories …` text.

- [ ] **Step 1: Fixture.** `test/fixtures/skill-market-fixture.json` answers: commits, trees, raw SKILL.md, and repo info for `anthropics/skills` (skill `pdf`) and `openai/plugins` (skill `plugins/figma/skills/figma-use`); every other official repository answers an empty tree. `https://skills.sh/api/search?q=review` → 2 community results (`acme/review-kit/code-review`, 1200 installs; `qu-skills/superpowers/review`, 900000 installs). Detail data for `acme/review-kit` (created 2 years ago, 40 stars). Use real-looking 40-character hex SHAs.
- [ ] **Step 2: Rebuild `SkillDiscover.jsx`** as the table says. Keep the request-id guards that exist (`request.current`, `reviewRequest.current`).
- [ ] **Step 3: Smoke.** Start the smoke app with `ORIN_SKILL_MARKET_FIXTURE` set to the fixture path. New steps after opening Discover:
  - wait for a card titled `pdf` that contains `Official` (`'Discover shows official skills'`);
  - click chip `Codex` → only `figma-use` shows (`'From chips filter by family'`);
  - click chip `All`, type `review` → the section `Community on skills.sh` shows `acme/review-kit` and `900,000 installs on skills.sh` (`'community search shows skills.sh results'`);
  - open details of `code-review` → text `Pinned commit` appears (`'community details resolve a pinned commit'`); close.
  - The existing starter steps (Get, Try once, Save, Review and install of `Code Review`) first click chip `Orin starter`. Do this again each time the smoke reopens Discover.
- [ ] **Step 4: Run** `npm test`, then `npm run smoke`. Expected: all pass. Save light and dark screenshots of Discover (`SMOKE_SHOTS=/tmp/orin-discover-shots`).
- [ ] **Step 5: Commit**

```bash
git add renderer/components/SkillDiscover.jsx renderer/components/Skills.css test/fixtures/skill-market-fixture.json scripts/smoke.cjs
git commit -m "Discover: live official skills from 9 publishers, skills.sh community search, From chips, and Remove in details"
```

---

### Task 12: Docs, live check, and hand-off

**Files:**
- Modify: `docs/BACKLOG.md` (Skills plan queue table), `docs/ARCHITECTURE.md`, `README.md` (only lines that describe Discover or panes)

- [ ] **Step 1: Docs.** Add rows to `docs/BACKLOG.md` under the Skills plan queue: `SK6` live market (Tasks 8-11), `SK7` clean removal (Tasks 2-3); add a new short table "Layout and focus (2026-12-19)" with `L1` chat layouts (Tasks 4-5), `L2` tmux panes (Tasks 6-7), `F1` focus transcript (Task 1). Status text: `implemented 2026-12-19 (fake servers, real tmux, smoke)`. In `docs/ARCHITECTURE.md`, add one short section each: "Skill market" (sources M1, skills.sh route M3, cache file, folder-only install M5, revision updates M7) and "Pane layouts" (presets, `layouts.mjs`, tmux mapping, L2).
- [ ] **Step 2: Live network check (free, no model calls).** Write a script outside the repo, for example `/tmp/orin-market-live/check.cjs`, that builds a `SkillMarket` with a temp file and the real `fetch` (no `gh`), runs `refresh()`, prints the listing count per repository, `status().errors`, and the first 3 results of `search('pdf')`. Expected: about 1,600 listings in total (counts on 2026-12-19: anthropics/skills 19, claude-plugins-official 62, openai/plugins 566, gemini-skills 6, google/skills 250, awesome-copilot 477, microsoft/skills 216, huggingface/skills 18 or more, agent-skills 9). Report the real numbers and the run time. If GitHub returns the limit error, report it; do not retry in a loop.
- [ ] **Step 3: Manual check of Remove on a link.** In Orin Dev (`npm start`), make `~/.claude/skills/orin-link-check` as a symbolic link to a temp folder with a valid `SKILL.md`. Remove it from My Skills. Check: the link is in the Trash, the target folder stays. Then delete the temp folder. Do not empty or change the user's Trash. Report the result.
- [ ] **Step 4: Full run.** `npm test` and `npm run smoke`. Report the real totals.
- [ ] **Step 5: Commit**

```bash
git add docs/BACKLOG.md docs/ARCHITECTURE.md README.md
git commit -m "Docs: skill market, clean removal, pane layouts, and focus transcript"
```

- [ ] **Step 6: Stop and report to the user.** Give: the commit list, test and smoke totals, screenshot folders, the live check numbers, and anything not verified. Ask before you push to `main` and before the install. The install must use the handoff in `CLAUDE.md` (`scripts/finish-install-mac.cjs` under launchd, script copy run from `/tmp`), because Orin runs this conversation.
