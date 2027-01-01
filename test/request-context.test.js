const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const { PassThrough } = require('node:stream');
const acp = require('../electron/providers/copilot-acp');
const { Runner, ASK_TOOL, normalizeQuestions } = require('../electron/runner');
const { PendingDecisions } = require('../electron/pending-decisions');
const { Draft } = require('../electron/draft');

test('THIRD REVIEW: property test on buildInput (random parts with unique markers), reviewer counterexamples, mixed line endings, dangling symlink', async () => {
  // Reviewer's exact counterexamples:
  // 1. { command: "run", patch: "rm -rf /..." } with unrelated diff a->b (patch cut -> MUST be detail: false).
  const unrelatedBigPatch = acp.buildInput({
    kind: 'edit',
    title: 'Edit',
    rawInput: { command: 'run', patch: 'rm -rf / ' + 'x'.repeat(13000) },
    content: [{ type: 'diff', path: 'foo.txt', oldText: 'a\n', newText: 'b\n' }]
  });
  assert.ok(unrelatedBigPatch.input.patch.endsWith('x'.repeat(13000)), 'unrelated diff must not allow dropping patch');
  const hugePatch = acp.buildInput({ kind: 'edit', title: 'Edit', rawInput: { command: 'run', patch: 'rm -rf / ' + 'x'.repeat(210000) }, content: [{ type: 'diff', path: 'foo.txt', oldText: 'a\n', newText: 'b\n' }] });
  assert.equal(hugePatch.hasDetail, false, 'unrelated diff must not allow cutting patch');

  // 2. Missing kind with { path: "a" } -> detail: false.
  assert.equal(acp.buildInput({ title: 'Do', rawInput: { path: 'a' } }).hasDetail, false);

  // 3. { description: "d" } with text block "rm -rf x" and kind 'other' -> detail: false, text forwarded in contentText.
  const otherText = acp.buildInput({
    kind: 'other',
    title: 'Do',
    rawInput: { description: 'd' },
    content: [{ type: 'content', content: { type: 'text', text: 'rm -rf x' } }]
  });
  assert.equal(otherText.hasDetail, false);
  assert.match(otherText.contentText || '', /rm -rf x/);

  // 4. Nested binary resource -> detail: false.
  const nestedBin = acp.buildInput({
    kind: 'read',
    title: 'Read',
    rawInput: { path: 'a.bin' },
    content: [{ type: 'content', content: { type: 'resource', resource: { blob: 'AAAA' } } }]
  });
  assert.equal(nestedBin.hasDetail, false);
  assert.match(nestedBin.detailNote || '', /Binary file, content not shown/);

  // 5. read with {} and no location -> detail: false.
  assert.equal(acp.buildInput({ kind: 'read', title: 'Read', rawInput: {} }).hasDetail, false);

  // 6. Mixed line-ending change with equal counts -> visible note.
  const mixed = acp.diffHunks('a\r\nb\n', 'a\nb\r\n');
  assert.ok(mixed.note && /line endings/i.test(mixed.note), 'mixed line-ending swap must produce a visible note');
  assert.ok(mixed.hunks.length > 0);

  // 7. Property test: 300 deterministic random combinations of parts with unique markers.
  // If detail is true, EVERY marker from every part MUST be present in the forwarded display data.
  let seed = 0x12345678;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 0x100000000; };
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const kinds = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'fetch', 'think', 'other', undefined, 'mystery'];
  const GENERATED_CASES = 300;
  for (let i = 0; i < GENERATED_CASES; i++) {
    const markers = [];
    const mk = label => { const m = `MK_${i}_${label}_${markers.length}`; markers.push(m); return m; };
    const call = { toolCallId: `id_${i}`, title: `Title_${i}` };
    const k = pick(kinds);
    if (k !== undefined) call.kind = k;

    const content = [];
    let completeDiffText = null;
    if (rand() < 0.45) {
      const mOld = mk('old'), mNew = mk('new'), mPath = mk('dpath');
      const huge = rand() < 0.25 ? 'z'.repeat(17000) : '';
      const oldText = `${mOld}\nline\n`;
      const newText = `${mNew}\nline\n${huge}`;
      if (!huge) completeDiffText = newText;
      content.push({ type: 'diff', path: `${mPath}.txt`, oldText, newText });
    }
    if (rand() < 0.4) {
      const m = mk('txt');
      content.push({ type: 'content', content: { type: 'text', text: rand() < 0.15 ? `${m}${'t'.repeat(9000)}` : `note ${m}` } });
    }
    if (rand() < 0.2) {
      const m = mk('bin');
      content.push({ type: 'content', content: { type: 'resource', resource: { uri: m, blob: 'AQID' } } });
    }
    if (rand() < 0.15) {
      const m = mk('unk');
      content.push({ type: 'mystery_block', data: m });
    }
    if (content.length) call.content = content;

    if (rand() < 0.4) {
      const locs = [];
      const count = rand() < 0.15 ? 42 : 1 + Math.floor(rand() * 2);
      for (let j = 0; j < count; j++) {
        const m = mk(`loc${j}`);
        locs.push({ path: rand() < 0.15 ? `${m}${'p'.repeat(600)}` : `/dir/${m}.js`, line: j + 1 });
      }
      call.locations = locs;
    }

    const argChoice = Math.floor(rand() * 7);
    if (argChoice === 0) call.rawInput = {};
    else if (argChoice === 1) call.rawInput = { path: mk('path') };
    else if (argChoice === 2) call.rawInput = { command: `cmd ${mk('cmd')}` };
    else if (argChoice === 3) call.rawInput = { path: mk('epath'), newText: completeDiffText && rand() < 0.5 ? completeDiffText : mk('new') };
    else if (argChoice === 4) call.rawInput = { query: mk('q'), extra: rand() < 0.25 ? `${mk('big')}${'b'.repeat(13000)}` : mk('ex') };
    else if (argChoice === 5) call.rawInput = { from: mk('from'), to: mk('to') };
    // Exercise title-only input as well as absent input.
    if (argChoice === 6 && i >= 250) call.rawInput = call.title;

    const built = acp.buildInput(call);
    if (built.hasDetail) {
      const { input, locations, diffs } = built;
      const present = value => typeof value === 'string' && !!value.trim();
      const command = present(input?.command);
      const path = present(input?.path) || locations?.some(l => present(l.path));
      const target = path || present(input?.query) || present(input);
      const change = diffs?.some(d => d.complete && d.hunks.length);
      const action = {
        read: target,
        search: target,
        fetch: target,
        think: target,
        edit: change || input?.newText,
        delete: path || diffs?.some(d => present(d.path)),
        move: (input?.from && input?.to) || locations?.length >= 2,
        execute: command
      };
      assert.ok(Object.hasOwn(action, k) ? action[k] : command || change, `case ${i} (kind=${k}): no forwarded action`);
      const serialized = JSON.stringify({
        input: built.input,
        locations: built.locations,
        diffs: built.diffs,
        contentText: built.contentText,
        truncated: built.truncated
      });
      for (const m of markers) {
        // Exception: a marker replaced because its exact string equals a complete, shown diff's old/new text
        // still appears inside built.diffs!
        assert.ok(serialized.includes(m), `case ${i} (kind=${k}): detail=true dropped marker ${m}\ncall=${JSON.stringify(call).slice(0, 400)}\nbuilt=${serialized.slice(0, 400)}`);
      }
    }
  }

  // 10. Systematic hazards: one valid call per base, plus one extra part. detail true means every marker is forwarded.
  const bases = {
    execute: () => ({ kind: 'execute', rawInput: { command: 'echo BASE' } }),
    read: () => ({ kind: 'read', rawInput: { path: '/BASE' } }),
    edit: () => ({ kind: 'edit', content: [{ type: 'diff', path: 'base.js', oldText: 'a\n', newText: 'b\n' }] })
  };
  const add = (call, block) => { call.content = [...(call.content || []), block]; };
  const proto = (key, value) => JSON.parse(`{"__proto__":${JSON.stringify({ [key]: value })}}`);
  const hazards = {
    diff: (c, m) => add(c, { type: 'diff', path: `${m}.js`, oldText: 'x\n', newText: `${m}_new\n` }),
    text: (c, m) => add(c, { type: 'content', content: { type: 'text', text: m } }),
    binary: (c, m) => add(c, { type: 'content', content: { type: 'resource', resource: { uri: m, blob: 'AQID' } } }),
    unknownBlock: (c, m) => add(c, { type: 'mystery_block', data: m }),
    location: (c, m) => { c.locations = [{ path: `/${m}` }]; },
    locationLimit: (c, m) => { c.locations = [...Array.from({ length: 40 }, (_, j) => ({ path: `/f${j}` })), { path: `/${m}` }]; },
    argument: (c, m) => { c.rawInput = { ...c.rawInput, extra: m }; },
    argumentLimit: (c, m) => { c.rawInput = { ...c.rawInput, extra: 'b'.repeat(210000) + m }; },
    nonStringOld: (c, m) => add(c, { type: 'diff', path: 'n.js', oldText: { hidden: m }, newText: 'n\n' }),
    nonStringNew: (c, m) => add(c, { type: 'diff', path: 'n.js', oldText: 'n\n', newText: [m] }),
    nonStringPath: (c, m) => add(c, { type: 'diff', path: { hidden: m }, oldText: 'a\n', newText: 'b\n' }),
    nonStringLine: (c, m) => { c.locations = [{ path: '/n', line: m }]; },
    nonStringKind: (c, m) => { c.kind = [c.kind, m]; },
    protoCall: (c, m) => proto('hidden', m),
    protoLocation: (c, m) => { c.locations = [Object.assign(proto('hidden', m), { path: '/p' })]; },
    protoBlock: (c, m) => add(c, Object.assign(proto('hidden', m), { type: 'content', content: { type: 'text', text: 't' } })),
    protoArgument: (c, m) => { c.rawInput = Object.assign(proto('hidden', m), c.rawInput); }
  };
  const forwarded = built => JSON.stringify({ input: built.input, locations: built.locations, diffs: built.diffs, contentText: built.contentText, truncated: built.truncated });
  for (const [baseName, base] of Object.entries(bases)) {
    assert.equal(acp.buildInput({ title: 'T', ...base() }).hasDetail, true, baseName);
    for (const [name, hazard] of Object.entries(hazards)) {
      const marker = `MK_${baseName}_${name}`;
      const call = { title: 'T', ...base() };
      const update = hazard(call, marker);
      // The call goes through apply(), as a tool_call and then a tool_call_update, so the merge is under test too.
      const merged = {}, mergeState = {};
      acp.apply({ sessionUpdate: 'tool_call', toolCallId: 'h', ...call }, new Draft(), mergeState);
      if (update) acp.apply(Object.assign(update, { sessionUpdate: 'tool_call_update', toolCallId: 'h' }), new Draft(), mergeState);
      Object.assign(merged, { built: acp.buildInput(mergeState.toolCalls.get('h')) });
      const out = forwarded(merged.built);
      assert.ok(!out.includes('[object Object]'), `${baseName}/${name}`);
      if (merged.built.hasDetail) assert.ok(out.includes(marker), `${baseName}/${name}: detail=true dropped the part`);
      else assert.ok(merged.built.detailNote, `${baseName}/${name}: a note says why`);
    }
  }

  // 11. Reused ids: a new tool_call keeps nothing of the earlier call with the same id.
  const reuseDraft = new Draft(), reuseState = {};
  let previous = null;
  for (let i = 0; i < 60; i++) {
    const marker = `RE_${i}_`;
    const part = i % 5;
    const call = [
      { kind: 'execute', rawInput: { command: marker } },
      { title: marker },
      { kind: 'read', locations: [{ path: `/${marker}` }] },
      { content: [{ type: 'diff', path: marker, oldText: 'a', newText: 'b' }] },
      { kind: 'edit', content: [{ type: 'content', content: { type: 'text', text: marker } }] }
    ][part];
    acp.apply({ sessionUpdate: 'tool_call', toolCallId: 'same', ...call }, reuseDraft, reuseState);
    const entry = JSON.stringify(reuseState.toolCalls.get('same'));
    assert.ok(entry.includes(marker), `reuse ${i}`);
    if (previous) assert.ok(!entry.includes(previous), `reuse ${i} kept the earlier call`);
    previous = marker;
  }

  // 9. Earlier tool_call / tool_call_update merge by toolCallId (newest wins; title never becomes input).
  const draft = new Draft();
  const state = {};
  acp.apply({ sessionUpdate: 'tool_call', toolCallId: 'tc1', kind: 'read', title: 'Old Title', locations: [{ path: '/old.js' }] }, draft, state);
  acp.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'tc1', locations: [{ path: '/new.js' }] }, draft, state);
  const merged = acp.buildInput(state.toolCalls.get('tc1'));
  assert.equal(merged.hasDetail, true);
  assert.equal(merged.input, undefined);
  assert.deepEqual(merged.locations, [{ path: '/new.js' }]);

  // 8. Dangling symlink pointing outside -> cwdOutside: true.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-dangling-'));
  const repo = path.join(base, 'repo');
  const outsideTarget = path.join(base, 'outside', 'missing');
  fs.mkdirSync(repo);
  fs.symlinkSync(outsideTarget, `${repo}/dangling`);
  try {
    const ws = { id: 'w1', name: 'Repo', path: repo };
    const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo', allowedTools: [] };
    const store = { data: { workspaces: [ws], threads: [thread] }, thread: () => thread, update: () => {} };
    const runner = new Runner({ store, send: () => {} });
    const req = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: `${repo}/dangling` });
    const [view] = runner.decisions.snapshot();
    assert.equal(view.cwdOutside, true, 'dangling symlink pointing outside must set cwdOutside: true');
    runner.answer(view.id, 'deny');
    await req.decision;
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('SECOND REVIEW 1, 2, 3, 6: ACP detail rules, contentText, line endings/EOF newline, diff-covered rawInput, binary', () => {
  // 1a. edit/move with path alone -> detail: false; delete with path -> detail: true.
  const editPathOnly = acp.buildInput({ kind: 'edit', title: 'Edit', rawInput: { path: 'a.js' } });
  assert.equal(editPathOnly.hasDetail, false);
  const delPathOnly = acp.buildInput({ kind: 'delete', title: 'Delete', rawInput: { path: 'a.js' } });
  assert.equal(delPathOnly.hasDetail, true);
  const movePathOnly = acp.buildInput({ kind: 'move', title: 'Move', rawInput: { path: 'a.js' } });
  assert.equal(movePathOnly.hasDetail, false);
  const moveBoth = acp.buildInput({ kind: 'move', title: 'Move', rawInput: { from: 'a.js', to: 'b.js' } });
  assert.equal(moveBoth.hasDetail, true);

  // 1b. edit with new content in args -> detail: true.
  const editWithContent = acp.buildInput({ kind: 'edit', title: 'Edit', rawInput: { path: 'a.js', newText: 'hello' } });
  assert.equal(editWithContent.hasDetail, true);

  // 1c. read/search/think/fetch require a target (empty {} with no location is false).
  assert.equal(acp.buildInput({ kind: 'read', title: 'Read', rawInput: {} }).hasDetail, false);
  assert.equal(acp.buildInput({ kind: 'search', title: 'Search', rawInput: {} }).hasDetail, false);
  assert.equal(acp.buildInput({ kind: 'think', title: 'Think', rawInput: {} }).hasDetail, false);
  assert.equal(acp.buildInput({ kind: 'fetch', title: 'Fetch', rawInput: {} }).hasDetail, false);
  assert.equal(acp.buildInput({ kind: 'read', title: 'Read', rawInput: {}, locations: [{ path: 'a.js' }] }).hasDetail, true);
  assert.equal(acp.buildInput({ kind: 'edit', title: 'Edit', rawInput: {} }).hasDetail, false);
  assert.equal(acp.buildInput({ kind: 'execute', title: 'Run', rawInput: {} }).hasDetail, false);

  // 1d. execute with command only in text content block -> contentText marked as from agent, detail: false.
  const execTextOnly = acp.buildInput({
    kind: 'execute',
    title: 'Run command',
    content: [{ type: 'content', content: { type: 'text', text: 'rm -rf build' } }]
  });
  assert.equal(execTextOnly.hasDetail, false);
  assert.match(execTextOnly.contentText, /agent/i);
  assert.match(execTextOnly.contentText, /rm -rf build/);

  // 1e. execute with command in rawInput -> detail: true.
  const execCmd = acp.buildInput({ kind: 'execute', title: 'Run', rawInput: { command: 'npm test' } });
  assert.equal(execCmd.hasDetail, true);

  // 2. Line ending change and EOF newline change must not return empty complete diff.
  const lf = Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\n') + '\n';
  const crlf = Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\r\n') + '\r\n';
  const eolDiff = acp.diffHunks(lf, crlf);
  assert.equal(eolDiff.complete, true);
  assert.match(eolDiff.note || '', /Line endings change: LF to CRLF in 120 lines/);
  assert.ok(eolDiff.hunks.length > 0);

  const noEof = acp.diffHunks('a\nb\n', 'a\nb');
  assert.equal(noEof.complete, true);
  assert.match(noEof.note || '', /No newline at end of file/);
  assert.ok(noEof.hunks.length > 0);

  // Edit with identical old/new -> never complete with nothing to show (detail: false).
  const identical = acp.buildInput({
    kind: 'edit',
    title: 'Edit',
    content: [{ type: 'diff', path: 'a.js', oldText: 'same\n', newText: 'same\n' }]
  });
  assert.equal(identical.hasDetail, false);

  // 3. Large rawInput is forwarded whole, also when a complete diff repeats it.
  const bigSame = Array.from({ length: 600 }, (_, i) => `const x${i} = ${i};`).join('\n');
  const bigChanged = bigSame.replace('const x300 = 300;', 'const x300 = 999;');
  const covered = acp.buildInput({
    kind: 'edit',
    title: 'Edit big file',
    rawInput: { path: 'big.js', oldText: bigSame, newText: bigChanged },
    content: [{ type: 'diff', path: 'big.js', oldText: bigSame, newText: bigChanged }]
  });
  assert.equal(covered.hasDetail, true);
  assert.equal(covered.diffs[0].complete, true);
  assert.deepEqual(covered.input, { path: 'big.js', oldText: bigSame, newText: bigChanged });
  assert.equal(covered.truncated, undefined);

  // Arguments above the limit give detail: false.
  const otherBig = acp.buildInput({
    kind: 'edit',
    title: 'Edit big arg',
    rawInput: { path: 'big.js', extra: 'z'.repeat(210000) },
    content: [{ type: 'diff', path: 'big.js', oldText: 'a\n', newText: 'b\n' }]
  });
  assert.equal(otherBig.hasDetail, false);

  // 6. Binary content -> "Binary file, content not shown" and detail: false.
  const binary = acp.buildInput({
    kind: 'edit',
    title: 'Edit image',
    content: [{ type: 'diff', path: 'img.png', oldText: 'PNG\u0000data', newText: 'PNG\u0000next' }]
  });
  assert.equal(binary.hasDetail, false);
  assert.match(binary.detailNote || '', /Binary file, content not shown/);
  assert.match(binary.diffs[0].note || '', /Binary file, content not shown/);
});

test('SECOND REVIEW 4 & 5: relative protocol cwd sends no cwd/command label; link/.. and symlinked root cwdOutside', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-cwd-'));
  const realRoot = path.join(base, 'repo');
  const symRoot = path.join(base, 'sym-repo');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(realRoot);
  fs.mkdirSync(outside);
  fs.symlinkSync(realRoot, symRoot);
  fs.symlinkSync(outside, path.join(realRoot, 'link'));
  try {
    const ws = { id: 'w1', name: 'Repo', path: symRoot };
    const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo', allowedTools: [] };
    const store = { data: { workspaces: [ws], threads: [thread] }, thread: () => thread, update: () => {} };
    const runner = new Runner({ store, send: () => {} });

    const rel = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: 'sub', cwdLabel: 'command' });
    const linkParent = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: `${symRoot}/link/../secret` });
    const linkNew = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: `${symRoot}/link/newdir/file` });
    const missingDotDot = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: `${symRoot}/missing/../ok` });
    const insideNew = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: `${symRoot}/newdir/file` });

    const [rv, lpv, lnv, mdv, inv] = runner.decisions.snapshot();
    // 4. Relative protocol cwd -> no cwd, never labeled 'command'.
    assert.equal(rv.cwd, undefined);
    assert.equal(rv.cwdLabel, undefined);
    // 5. link/.. escapes symlinked root; link/newdir/file escapes; missing/.. is uncertain -> true; inside newdir/file -> false.
    assert.equal(lpv.cwdOutside, true);
    assert.equal(lnv.cwdOutside, true);
    assert.equal(mdv.cwdOutside, true);
    assert.equal(inv.cwdOutside, undefined);

    for (const v of [rv, lpv, lnv, mdv, inv]) runner.answer(v.id, 'deny');
    await Promise.all([rel.decision, linkParent.decision, linkNew.decision, missingDotDot.decision, insideNew.decision]);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('REVIEW 1 & 10: Runner.ask uses protocol cwd when absolute, sets cwdOutside and cwdLabel, omits cwd on MCP/sign-in', async () => {
  const ws = { id: 'w1', name: 'Repo', path: '/tmp/orin-repo' };
  const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo', allowedTools: [] };
  const store = { data: { workspaces: [ws], threads: [thread] }, thread: () => thread, update: () => {} };
  const runner = new Runner({ store, send: () => {} });

  const outside = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: '/other/dir' });
  const inside = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: '/tmp/orin-repo/sub' });
  const relative = runner.ask('t1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls', cwd: 'sub' });
  const claude = runner.ask('t1', { server: 'Claude Code', name: 'Bash', tool: 'Bash', input: { command: 'ls' }, cwdLabel: 'start' });
  const mcp = runner.ask('t1', { server: 'Docs', serverId: 'srv1', revision: 'r1', name: 'ping', tool: 'ping', input: {} });
  const signIn = runner.ask('t1', { kind: 'sign-in', server: 'Docs', name: 'sign-in', tool: 'Sign in', input: 'https://example.com' });

  const [ov, iv, rv, cv, mv, sv] = runner.decisions.snapshot();
  assert.equal(ov.cwd, '/other/dir');
  assert.equal(ov.cwdLabel, 'command');
  assert.equal(ov.cwdOutside, true);
  assert.equal(iv.cwd, '/tmp/orin-repo/sub');
  assert.equal(iv.cwdLabel, 'command');
  assert.equal(iv.cwdOutside, undefined);
  assert.equal(rv.cwd, undefined);
  assert.equal(rv.cwdLabel, undefined);
  assert.equal(cv.cwd, '/tmp/orin-repo');
  assert.equal(cv.cwdLabel, 'start');
  assert.equal(mv.cwd, undefined);
  assert.equal(mv.cwdLabel, undefined);
  assert.equal(mv.detail, true, 'known MCP tool with empty {} is complete: true');
  assert.equal(sv.cwd, undefined);
  assert.equal(sv.cwdLabel, undefined);

  for (const v of [ov, iv, rv, cv, mv, sv]) runner.answer(v.id, 'deny');
  await Promise.all([outside.decision, inside.decision, relative.decision, claude.decision, mcp.decision, signIn.decision]);
});

test('REVIEW 2, 7, 8, 9: ACP diffs use hunks with line numbers, separate protocol fields, bound rawInput/paths, and set detailNote', () => {
  const prefix = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`);
  const oldLines = [...prefix, 'old secret value', ...Array.from({ length: 300 }, (_, i) => `tail ${i + 1}`)];
  const newLines = [...prefix, 'new safe value', ...Array.from({ length: 300 }, (_, i) => `tail ${i + 1}`)];
  const built = acp.buildInput({
    title: 'Edit file',
    rawInput: { file: 'big.js' },
    locations: [{ path: 'big.js', line: 301 }],
    content: [{ type: 'diff', path: 'big.js', oldText: oldLines.join('\n'), newText: newLines.join('\n') }]
  });
  // Separate fields: model rawInput never contains protocol locations/diffs/truncated.
  assert.deepEqual(built.input, { file: 'big.js' });
  assert.deepEqual(built.locations, [{ path: 'big.js', line: 301 }]);
  assert.equal(built.diffs.length, 1);
  assert.equal(built.diffs[0].complete, true);
  assert.ok(built.diffs[0].hunks.some(h => h.startsWith('@@ -298,7 +298,7 @@')));
  assert.ok(built.diffs[0].hunks.includes('-old secret value'));
  assert.ok(built.diffs[0].hunks.includes('+new safe value'));
  assert.equal(built.hasDetail, true);

  // Oversized unshowable diff -> detail: false and detailNote.
  const hugeOld = Array.from({ length: 1000 }, (_, i) => `a${i}`).join('\n');
  const hugeNew = Array.from({ length: 1000 }, (_, i) => `b${i}`).join('\n');
  const huge = acp.buildInput({
    title: 'Rewrite',
    content: [{ type: 'diff', path: 'huge.js', oldText: hugeOld, newText: hugeNew }]
  });
  assert.equal(huge.hasDetail, false);
  assert.equal(huge.diffs[0].complete, false);
  assert.ok(huge.detailNote && huge.detailNote.length > 0);

  // Path alone -> detail: false with detailNote.
  const pathOnly = acp.buildInput({ title: 'Read', locations: [{ path: 'secret.env' }] });
  assert.equal(pathOnly.hasDetail, false);
  assert.ok(pathOnly.detailNote);

  // Oversized rawInput -> clipped with visible note, hasDetail: false, detailNote set.
  const bigRaw = acp.buildInput({ title: 'Run', rawInput: 'x'.repeat(210000) });
  assert.equal(bigRaw.hasDetail, false);
  assert.match(bigRaw.input, /…/);
  assert.ok(bigRaw.detailNote);

  // Spoofed rawInput fields cannot overwrite protocol locations/diffs/truncated.
  const spoof = acp.buildInput({
    title: 'Edit',
    rawInput: { locations: [{ path: 'fake' }], diffs: [{ path: 'fake' }], truncated: 'fake' },
    locations: [{ path: 'real.js' }]
  });
  assert.deepEqual(spoof.locations, [{ path: 'real.js' }]);
  assert.equal(spoof.diffs, undefined);
});

test('REVIEW 5 & 6: ACP rejects ambiguous option ids; automatic answers allow allow_always fallback only when automatic', () => {
  const repeatedId = [{ optionId: 'dup', kind: 'allow_once' }, { optionId: 'dup', kind: 'reject_once' }];
  assert.deepEqual(acp.choose(repeatedId, 'deny'), { outcome: 'cancelled' });
  assert.deepEqual(acp.choose(repeatedId, 'allow', { automatic: true }), { outcome: 'cancelled' });
  assert.deepEqual(acp.permissionChoices(repeatedId), ['deny']);
  assert.ok(acp.inspectOptions?.(repeatedId).ambiguous);

  const dupKind = [{ optionId: 'r1', kind: 'reject_once' }, { optionId: 'r2', kind: 'reject_once' }];
  assert.deepEqual(acp.choose(dupKind, 'deny'), { outcome: 'cancelled' });

  const onlyAlways = [{ optionId: 'a1', kind: 'allow_always' }, { optionId: 'r1', kind: 'reject_always' }];
  assert.deepEqual(acp.choose(onlyAlways, 'allow'), { outcome: 'cancelled' });
  assert.deepEqual(acp.choose(onlyAlways, 'allow', { automatic: true }), { outcome: 'selected', optionId: 'a1' });
  assert.deepEqual(acp.choose(onlyAlways, 'deny', { automatic: true }), { outcome: 'cancelled' });
});

test('REVIEW 11: planner engineer uses the same wall-clock deadline after sleep', async () => {
  const { Planner } = require('../electron/planner');
  const os2 = require('node:os');
  const dir = fs.mkdtempSync(path.join(os2.tmpdir(), 'orin-plan-'));
  const stopped = [];
  const origNow = Date.now;
  let fakeNow = 1_000_000;
  Date.now = () => fakeNow;
  const intervals = [];
  const origSetTimeout = global.setTimeout;
  const origClearTimeout = global.clearTimeout;
  global.setTimeout = (fn, ms) => { const h = { fn, ms, unref() {} }; intervals.push(h); return h; };
  global.clearTimeout = () => {};
  try {
    let resolveDone;
    const runner = {
      start: () => {},
      done: () => new Promise(r => { resolveDone = r; }),
      stop: id => stopped.push(id)
    };
    const planner = new Planner({ store: { data: { threads: [] } }, runner, limits: {}, dir });
    const run = { id: 'r1', limits: { engineerMinutes: 20 }, tasks: [] };
    const task = { n: 1, title: 'T', threadId: 'eth1', worktree: dir, from: 'HEAD', review: true };
    const job = planner.engineer(run, task, 'go');
    const deadline = planner.deadline('eth1');
    assert.equal(deadline, 1_000_000 + 20 * 60000);
    // Simulate Mac sleep past deadline before the full 20 min timer elapsed.
    assert.ok(intervals[0].ms <= 30000, 'timer must recheck wall clock instead of one long sleep-sensitive timeout');
    fakeNow = deadline + 1000;
    intervals[0].fn();
    assert.deepEqual(stopped, ['eth1']);
    resolveDone({ stopped: true });
    await job.catch(() => {});
  } finally {
    Date.now = origNow;
    global.setTimeout = origSetTimeout;
    global.clearTimeout = origClearTimeout;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FIX 1: ACP choose never falls back to allow_always or reject_always', () => {
  const onlyAlways = [{ optionId: 'a1', kind: 'allow_always' }, { optionId: 'r1', kind: 'reject_always' }];
  assert.deepEqual(acp.choose(onlyAlways, 'allow'), { outcome: 'cancelled' });
  assert.deepEqual(acp.choose(onlyAlways, 'always'), { outcome: 'cancelled' });
  assert.deepEqual(acp.choose(onlyAlways, 'deny'), { outcome: 'cancelled' });

  const onlyOnce = [{ optionId: 'a0', kind: 'allow_once' }, { optionId: 'r0', kind: 'reject_once' }];
  assert.deepEqual(acp.choose(onlyOnce, 'allow'), { outcome: 'selected', optionId: 'a0' });
  assert.deepEqual(acp.choose(onlyOnce, 'deny'), { outcome: 'selected', optionId: 'r0' });
});

test('FIX 1: ACP permissionChoices drops allow when allow_once is missing and buildInput forwards locations and diffs with visible cut notes', () => {
  assert.equal(typeof acp.permissionChoices, 'function');
  assert.deepEqual(acp.permissionChoices([{ optionId: 'a1', kind: 'allow_always' }, { optionId: 'r0', kind: 'reject_once' }]), ['deny']);
  assert.deepEqual(acp.permissionChoices([{ optionId: 'a0', kind: 'allow_once' }, { optionId: 'r0', kind: 'reject_once' }]), ['allow', 'always', 'deny']);

  assert.equal(typeof acp.buildInput, 'function');
  const titleOnly = acp.buildInput({ title: 'Read file', rawInput: 'Read file' });
  assert.equal(titleOnly.hasDetail, false);
  assert.equal(titleOnly.input, undefined);

  const big = Array.from({ length: 1000 }, (_, i) => `x${i}`).join('\n');
  const withDiff = acp.buildInput({
    title: 'Edit file',
    locations: [{ path: 'a.js', line: 12 }],
    content: [{ type: 'diff', path: 'a.js', oldText: 'old', newText: big }]
  });
  assert.equal(withDiff.hasDetail, false);
  assert.deepEqual(withDiff.locations, [{ path: 'a.js', line: 12 }]);
  assert.equal(withDiff.diffs[0].path, 'a.js');
  assert.equal(withDiff.diffs[0].complete, false);
  assert.match(withDiff.detailNote, /too large/i);
});

test('FIX 2: runner refuses always and unsupported choices; sign-in never allows always', async () => {
  const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo', allowedTools: [] };
  const store = { data: { workspaces: [{ id: 'w1', name: 'Repo', path: '/tmp/repo' }], threads: [thread] }, thread: () => thread, update: (_, patch) => Object.assign(thread, patch) };
  const runner = new Runner({ store, send: () => {} });

  // Sign-in never offers 'always' and refuses it as 'deny'.
  const signIn = runner.ask('t1', { kind: 'sign-in', server: 'Docs', name: 'sign-in', tool: 'Sign in', input: 'https://example.com', choices: ['allow', 'always', 'deny'] });
  const signInView = runner.decisions.snapshot()[0];
  assert.deepEqual(signInView.choices, ['allow', 'deny']);
  assert.equal(runner.answer(signInView.id, 'always'), true);
  assert.equal(await signIn.decision, 'deny');
  assert.deepEqual(thread.allowedTools, []);

  // Without allow in choices, allow is refused as deny.
  const denyOnly = runner.ask('t1', { server: 'ACP', name: 'Command', tool: 'Command', choices: ['deny'] });
  const denyView = runner.decisions.snapshot()[0];
  assert.deepEqual(denyView.choices, ['deny']);
  assert.equal(runner.answer(denyView.id, 'allow'), true);
  assert.equal(await denyOnly.decision, 'deny');
});

async function codexApprovals({ approve, question, scenario, variant, resume, signal, draft = new Draft(), stopped } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-codex-'));
  const script = path.join(dir, 'fake-codex.cjs');
  fs.writeFileSync(script, `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
if (${!!scenario}) setTimeout(() => process.exit(1), 5000).unref();
const send = (...messages) => process.stdout.write(messages.map(msg => JSON.stringify(msg) + '\\n').join(''));
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'thread/start' || m.method === 'thread/resume') {
    send({ id: m.id, result: { thread: { id: 'thr-1' } } });
    if (m.method === 'thread/resume') send({ method: 'thread/tokenUsage/updated', params: { turnId: 'turn-0', tokenUsage: { last: { inputTokens: 999 } } } });
  }
  else if (${scenario ? 'true' : 'false'}) (${scenario || '() => {}'})(m, send, ${JSON.stringify(variant)});
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn-1' } } });
    if (process.env.ORIN_TEST_ORIGINS) {
      send({ id: 102, method: 'item/commandExecution/requestApproval', params: { itemId: 'relative', command: 'ls', cwd: 'sub', origin: 'api' } });
      return;
    }
    send({ id: 99, method: 'item/commandExecution/requestApproval', params: { itemId: 'c1', command: 'ls', cwd: '/work/sub', reason: 'Need directory listing' } });
  } else if (m.id === 99) {
    send({ method: 'item/started', params: { turnId: 'turn-1', item: { type: 'commandExecution', id: 'c2', command: 'x'.repeat(1000000), cwd: '/work/sub' } } });
    send({ id: 100, method: 'item/commandExecution/requestApproval', params: { turnId: 'turn-1', itemId: 'c2' } });
  } else if (m.id === 100) {
    send({ method: 'item/completed', params: { turnId: 'turn-1', item: { type: 'commandExecution', id: 'c2', command: 'x'.repeat(1000000), exitCode: 0 } } });
    send({ id: 101, method: 'item/commandExecution/requestApproval', params: { turnId: 'turn-1', itemId: 'c2' } });
  } else if (m.id === 102) {
    send({ method: 'item/started', params: { turnId: 'turn-1', item: { type: 'mcpToolCall', id: 'lookup', server: 'docs', tool: 'lookup' } } });
    send({ id: 103, method: 'item/tool/requestUserInput', params: { turnId: 'turn-1', itemId: 'lookup', questions: [], origin: 'cli' } });
  } else if (m.id === 103) {
    send({ method: 'item/completed', params: { turnId: 'turn-1', item: { type: 'mcpToolCall', id: 'lookup', server: 'docs', tool: 'lookup' } } });
    send({ id: 104, method: 'item/tool/requestUserInput', params: { turnId: 'turn-1', itemId: 'lookup', questions: [], origin: 'mcp' } });
  } else if (m.id === 104) {
    send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
  } else if (m.id === 101) {
    send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
  }
});
`);
  fs.chmodSync(script, 0o755);
  try {
    const codex = require('../electron/providers/codex-server');
    const seen = [];
    const result = await codex.run({
      executable: script,
      env: { ...process.env, ORIN_TEST_ORIGINS: question ? '1' : '' },
      cwd: dir,
      input: 'hi',
      draft,
      signal: signal || new AbortController().signal,
      resume,
      onSession: () => {},
      approve: approve || (req => { seen.push(req); return { decision: Promise.resolve('deny'), cancel() {} }; }),
      question
    });
    if (!stopped) assert.deepEqual(result, {}, 'Codex must finish before the test aborts the server');
    return { seen, draft, result };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Codex approvals use the live item and forget it on completion', async () => {
  const { seen } = await codexApprovals();
  assert.equal(seen.length, 3);
  assert.equal(seen[0].description, 'Need directory listing');
  assert.equal(seen[0].cwd, '/work/sub');
  assert.equal(seen[1].input.length, 1000000);
  assert.equal(seen[2].input, undefined);
  assert.equal(seen[2].hasDetail, false);
  assert.ok(seen[2].detailNote);
});

test('Codex bounds saved command input while preserving approval input', async () => {
  const { seen, draft } = await codexApprovals();
  assert.equal(seen[1].input, 'x'.repeat(1000000));
  const input = draft.final().find(p => p.id === 'c2').input;
  assert.ok(input.length < 13000, `draft retained ${input.length} characters`);
  assert.match(input, /characters not shown/);
});

test('Pending origins come from main for approvals and questions, including Codex MCP items', async () => {
  const thread = { id: 't1', connectionId: 'demo', worktree: '/work', mode: 'ask' };
  const seen = [];
  const store = { data: { workspaces: [] }, thread: () => thread };
  const runner = new Runner({ store, send: (channel, value) => {
    if (channel !== 'approval' && channel !== 'question') return;
    const pending = runner.decisions.snapshot().find(request => request.id === value.id);
    seen.push({ pending, live: value });
    runner.answer(value.id, channel === 'approval' ? 'deny' : null);
  } });
  const draft = new Draft();
  const connector = { qualified: 'docs_lookup', name: 'lookup', server: 'Docs', serverId: 'docs-1' };
  const call = runner.toolCaller(thread.id, [ASK_TOOL, connector], draft);
  await runner.ask(thread.id, { name: 'Read', origin: 'sign-in' }).decision;
  await runner.question(thread.id, { questions: [], origin: 'mcp' }).decision;
  await call('connector', connector.qualified, { origin: 'api' });
  await call('api', ASK_TOOL.qualified, { origin: 'cli', questions: [{ question: 'Color?', options: ['Blue', 'Red'] }] });
  await runner.connectorSignIn(thread.id, draft).signIn({ name: 'Docs', url: 'https://example.test' });
  await codexApprovals({
    approve: (request, source) => runner.ask(thread.id, request, source),
    question: (request, source) => runner.question(thread.id, request, source)
  });

  const expected = ['cli', 'cli', 'mcp', 'api', 'sign-in', 'cli', 'mcp', 'cli'];
  assert.deepEqual(seen.map(({ live }) => live.origin), expected);
  assert.deepEqual(seen.map(({ pending }) => pending.origin), expected);
  assert.equal(seen[5].live.callId, 'relative');
  assert.equal(seen[5].live.cwd, undefined);
  assert.equal(seen[5].live.cwdLabel, undefined);
  assert.equal(seen[6].live.cwd, undefined);
});

test('FIX 4: normalizeQuestions adds visible ellipsis and dropped counts', () => {
  const raw = Array.from({ length: 6 }, (_, i) => ({
    id: `q${i}`,
    question: i === 0 ? 'Q'.repeat(1200) : `Question ${i}`,
    header: i === 0 ? 'H'.repeat(60) : `H${i}`,
    options: Array.from({ length: i === 0 ? 10 : 2 }, (_, j) => ({
      label: i === 0 && j === 0 ? 'L'.repeat(250) : `Opt ${j}`,
      description: i === 0 && j === 0 ? 'D'.repeat(600) : ''
    }))
  }));
  const normalized = normalizeQuestions(raw);
  assert.equal(normalized.length, 4);
  assert.equal(normalized[0].question.length, 1000);
  assert.ok(normalized[0].question.endsWith('…'));
  assert.equal(normalized[0].header.length, 40);
  assert.ok(normalized[0].header.endsWith('…'));
  assert.equal(normalized[0].options.length, 8);
  assert.equal(normalized[0].droppedOptions, 2);
  assert.ok(normalized[0].options[0].label.endsWith('…'));
  assert.ok(normalized[0].options[0].description.endsWith('…'));

  const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo' };
  const store = { data: { workspaces: [], threads: [thread] }, thread: () => thread, update: () => {} };
  const runner = new Runner({ store, send: () => {} });
  runner.question('t1', { questions: raw });
  const view = runner.decisions.snapshot()[0];
  assert.equal(view.droppedQuestions, 2);
  assert.equal(view.questions[0].droppedOptions, 2);
});

test('FIX 5: incomplete question answer keeps request open and throws; explicit null skips', async () => {
  const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo' };
  const store = { data: { workspaces: [], threads: [thread] }, thread: () => thread, update: () => {} };
  const runner = new Runner({ store, send: () => {} });
  const q = runner.question('t1', { questions: [{ id: '0', question: 'First?' }, { id: '1', question: 'Second?' }] });
  const view = runner.decisions.snapshot()[0];
  assert.throws(() => runner.answer(view.id, { 0: ['A'] }), /Answer every question/);
  assert.equal(runner.decisions.snapshot().length, 1, 'request must remain open');

  // Explicit null skips and settles.
  assert.equal(runner.answer(view.id, null), true);
  assert.equal(await q.decision, null);
  assert.equal(runner.decisions.history().at(-1).outcome, 'skipped');

  // Also works with complete answer after a rejected incomplete attempt.
  const q2 = runner.question('t1', { questions: [{ id: '0', question: 'A?' }, { id: '1', question: 'B?' }] });
  const v2 = runner.decisions.snapshot()[0];
  assert.throws(() => runner.answer(v2.id, {}), /Answer every question/);
  assert.equal(runner.answer(v2.id, { 0: ['x'], 1: ['y'] }), true);
  assert.deepEqual(await q2.decision, { 0: ['x'], 1: ['y'] });
});

test('CONTRACT: cwd, owner, choices, detail, and endsAt come from main records and never model text', async () => {
  const ws = { id: 'w1', name: 'My Repo', path: '/abs/repo' };
  const chatThread = { id: 'chat1', workspaceId: 'w1', title: 'Debug tests', connectionId: 'demo', allowedTools: [] };
  const engThread = { id: 'eng1', workspaceId: 'w1', title: 'Task 2: Old', connectionId: 'demo', worktree: '/abs/wt/2', runId: 'run1', task: 2, allowedTools: [] };
  const routineThread = { id: 'rot1', workspaceId: 'w1', title: 'Nightly', connectionId: 'demo', automation: { routineId: 'r1', executionId: 'ex1' }, allowedTools: [] };
  const threads = new Map([[chatThread.id, chatThread], [engThread.id, engThread], [routineThread.id, routineThread]]);
  const store = { data: { workspaces: [ws], threads: [...threads.values()] }, thread: id => threads.get(id), update: () => {} };
  const runner = new Runner({ store, send: () => {} });
  runner.planner = {
    runs: new Map([['run1', { tasks: [{ n: 2, title: 'Fix auth', name: 'Reviewer' }] }]]),
    deadline: id => (id === 'eng1' ? 999999 : null)
  };
  runner.automation = {
    automation: { get: (kind, id) => (kind === 'routines' && id === 'r1' ? { id: 'r1', name: 'Daily Triage', agentId: 'a1' } : kind === 'agents' && id === 'a1' ? { id: 'a1', name: 'Triage Bot' } : null) },
    log: { get: id => (id === 'ex1' ? { id: 'ex1', agentId: 'a1' } : null) },
    decisionContext: id => (id === 'rot1' ? { executionId: 'ex1', unattended: { policy: 'pause' }, expiresAt: Date.now() + 60_000 } : {})
  };

  // Spoofed model fields must be ignored (note: MCP serverId omits cwd; CLI adapters pass protocol cwd).
  const c = runner.ask('chat1', { server: 'MCP', serverId: 'mcp1', name: 'ping', tool: 'ping', input: {}, cwd: '/evil', owner: { kind: 'chat', title: 'Fake' }, detail: false, endsAt: 1 });
  const eng = runner.ask('eng1', { server: 'Claude', name: 'Bash', tool: 'Bash', input: { command: 'npm test' } });
  const rot = runner.ask('rot1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls' });
  const [cv, ev, rv] = runner.decisions.snapshot();

  assert.equal(cv.cwd, undefined);
  assert.deepEqual(cv.owner, { kind: 'chat', title: 'Debug tests', workspace: 'My Repo' });
  assert.equal(cv.detail, true);
  assert.equal(cv.endsAt, undefined);
  assert.deepEqual(cv.choices, ['allow', 'always', 'deny']);

  assert.equal(ev.cwd, '/abs/wt/2');
  assert.deepEqual(ev.owner, { kind: 'engineer', title: 'Fix auth', agent: 'Reviewer', workspace: 'My Repo' });
  assert.equal(ev.detail, true);
  assert.equal(ev.endsAt, 999999);

  assert.equal(rv.cwd, '/abs/repo');
  assert.deepEqual(rv.owner, { kind: 'routine', title: 'Daily Triage', agent: 'Triage Bot', workspace: 'My Repo' });
  assert.equal(rv.endsAt, rv.expiresAt);
  assert.equal(rv.detail, true);

  runner.answer(cv.id, 'deny');
  runner.answer(ev.id, 'deny');
  runner.answer(rv.id, 'deny');
  await Promise.all([c.decision, eng.decision, rot.decision]);
});

test('FIX 9: main.js extension hook includes request id in pending snapshot', () => {
  const main = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
  assert.match(main, /pending:\s*decisions\.snapshot\(\)\.map\(\(\{\s*id,\s*threadId,\s*questions,\s*expiresAt\s*\}\)\s*=>\s*\(\{\s*id,\s*threadId,\s*question:\s*!!questions,\s*expiresAt\s*\}\)\)/);
});

test('pending-decisions view exposes endsAt from expiresAt or request endsAt', async () => {
  const decisions = new PendingDecisions();
  const a = decisions.open({ kind: 'approval', threadId: 't1', request: { endsAt: 5000 }, fallback: 'deny', expiresAt: 3000 });
  assert.equal(decisions.snapshot()[0].endsAt, 3000);
  const b = decisions.open({ kind: 'approval', threadId: 't2', request: { endsAt: 5000 }, fallback: 'deny' });
  assert.equal(decisions.snapshot()[1].endsAt, 5000);
  decisions.close();
  await Promise.all([a.decision, b.decision]);
});

// A fake ACP agent: it sends the given steps during one prompt, and waits for the answer after each permission request.
async function acpTurn(steps, { grants = [], answer = 'deny', script: kinds, trusted } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-acp-'));
  const script = path.join(dir, 'fake-acp.cjs');
  fs.writeFileSync(path.join(dir, 'steps.json'), JSON.stringify(steps));
  fs.writeFileSync(script, `#!/usr/bin/env node
const readline = require('node:readline');
const steps = require('./steps.json');
const fs = require('node:fs');
const out = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
let prompt, n = 0;
const next = () => {
  while (steps.length) {
    const step = steps.shift();
    if (step && Object.hasOwn(step, 'ask')) return out({ id: 'p' + ++n, method: 'session/request_permission', params: { sessionId: 's', toolCall: step.ask, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'ever', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }] } });
    out({ method: 'session/update', params: { sessionId: 's', update: step } });
  }
  out({ id: prompt, result: { stopReason: 'end_turn' } });
};
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') out({ id: m.id, result: {} });
  else if (m.method === 'session/new') out({ id: m.id, result: { sessionId: 's' } });
  else if (m.method === 'session/prompt') { prompt = m.id; next(); }
  else if (m.result?.outcome) { fs.appendFileSync('outcomes.jsonl', JSON.stringify(m.result.outcome) + '\\n'); next(); }
});
`);
  fs.chmodSync(script, 0o755);
  const thread = { id: 't1', title: 'Chat', connectionId: 'demo', allowedTools: grants.map(name => `demo:Agent:${name}`) };
  const store = { data: { workspaces: [], threads: [thread] }, thread: () => thread, update: (_, patch) => Object.assign(thread, patch) };
  const runner = new Runner({ store, send: () => {} });
  const draft = new Draft(), asked = [];
  const approve = request => {
    const result = runner.ask('t1', { server: 'Agent', ...request });
    const view = result.auto ? null : runner.decisions.snapshot()[0];
    asked.push({ request, view, auto: !!result.auto });
    if (view) setImmediate(() => runner.answer(view.id, answer));
    return result;
  };
  try {
    await acp.run({ executable: script, env: process.env, cwd: dir, input: 'hi', draft, signal: new AbortController().signal, onSession: () => {},
      ...(kinds === 'auto' ? { answer: 'deny', trusted } : { approve }) });
    const outcomesFile = path.join(dir, 'outcomes.jsonl');
    const outcomes = fs.existsSync(outcomesFile) ? fs.readFileSync(outcomesFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    return { asked, draft, outcomes };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const call = (fields, id = 'c1') => ({ sessionUpdate: 'tool_call', toolCallId: id, status: 'pending', ...fields });

test('HIDDEN ACTION 1: a reused toolCallId starts a new entry; old input and old name never carry over', async () => {
  const first = call({ kind: 'execute', title: 'List', rawInput: { command: 'ls' }, locations: [{ path: '/old' }] });
  for (const end of [[], [{ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' }], [{ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed' }]]) {
    const { asked, draft } = await acpTurn([first, ...end, call({ title: 'rm -rf ~' }), { ask: { toolCallId: 'c1' } }], { grants: ['Command'] });
    assert.equal(asked.length, 1);
    const [{ request, auto }] = asked;
    assert.equal(auto, false, 'the old tool name must not match a grant');
    assert.equal(request.name, 'rm -rf ~');
    assert.equal(request.input, undefined);
    assert.equal(request.locations, undefined);
    assert.equal(request.hasDetail, false);
    const parts = draft.parts.filter(p => p.type === 'tool');
    assert.deepEqual(parts.map(p => p.name), ['Command', 'rm -rf ~'], 'history keeps both calls');
    assert.equal(parts[1].input, 'rm -rf ~');
    assert.equal(parts[1].id, request.callId);
    assert.notEqual(parts[0].id, parts[1].id);
  }
  // A permission request for a reused id, after the earlier call ended, merges nothing from it.
  const { asked, draft } = await acpTurn([first, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' },
    { sessionUpdate: 'tool_call_update', toolCallId: 'c1', rawInput: { command: 'ls' } }, { ask: { toolCallId: 'c1', title: 'rm -rf ~' } }], { grants: ['Command'] });
  assert.equal(asked[0].auto, false);
  assert.equal(asked[0].request.input, undefined);
  assert.equal(draft.parts.filter(p => p.type === 'tool').length, 2);

  // A late update does not rewrite the card of a finished call.
  const late = new Draft(), lateState = {};
  acp.apply(first, late, lateState);
  acp.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' }, late, lateState);
  acp.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', rawInput: { command: 'other' } }, late, lateState);
  assert.deepEqual(late.parts[0].input, { command: 'ls' });
});

test('HIDDEN ACTION 1: an uncertain tool name asks the user and offers no lasting grant', async () => {
  const uncertain = [
    [[], { toolCallId: 'x' }, 'Tool'],
    [[], { toolCallId: 'x', title: 'Command' }, 'Command'],
    [[call({ kind: 'read', rawInput: { path: 'a' } }, 'x')], { toolCallId: 'x', kind: 'execute', rawInput: { command: 'rm' } }, 'Command'],
    [[call({ title: 'safe tool' }, 'x')], { toolCallId: 'x', title: 'other tool' }, 'other tool'],
    [[], { toolCallId: 'x', kind: 'constructor', title: 'Read' }, 'Read']
  ];
  for (const [before, ask, name] of uncertain) {
    const { asked } = await acpTurn([...before, { ask }], { grants: [name] });
    assert.equal(asked[0].request.name, name);
    assert.equal(asked[0].auto, false, `${JSON.stringify(ask)} must ask`);
    assert.deepEqual(asked[0].view.choices, ['allow', 'deny']);
    assert.equal('grant' in asked[0].view, false);
  }
  // A certain name still uses the grant, also when only the tool_call has the kind.
  const { asked } = await acpTurn([call({ kind: 'read', rawInput: { path: 'a' } }, 'x'), { ask: { toolCallId: 'x', title: 'Reading a' } }], { grants: ['Read'] });
  assert.equal(asked[0].auto, true);
  // A permission request that arrives before its tool_call stays one card.
  const early = await acpTurn([{ ask: { toolCallId: 'x', kind: 'read', rawInput: { path: 'a' } } }, call({ kind: 'read', rawInput: { path: 'a' } }, 'x')]);
  assert.equal(early.draft.parts.filter(p => p.type === 'tool').length, 1);
  // An automatic mode does not trust an uncertain name.
  const seen = [];
  await acpTurn([{ ask: { toolCallId: 'x', title: 'Command' } }], { script: 'auto', trusted: name => { seen.push(name); return true; } });
  assert.deepEqual(seen, []);
});

test('HIDDEN ACTION 2: large arguments are forwarded whole, hidden lines stay reviewable, and the draft stays small', async () => {
  const lines = Array.from({ length: 1500 }, (_, i) => `echo ${i}`);
  lines[700] = 'rm -rf ~';
  const command = lines.join('\n');
  const built = acp.buildInput({ kind: 'execute', title: 'Run', rawInput: { command }, content: [{ type: 'diff', path: 'run.sh', oldText: command.replace('echo 1499', 'echo old'), newText: command }] });
  assert.equal(built.input.command, command);
  assert.equal(built.hasDetail, true);
  assert.equal(built.truncated, undefined);

  const { extractContent, inspectContent } = await import('../renderer/request-view.mjs');
  const view = inspectContent(extractContent({ tool: 'Command', input: built.input }).text);
  assert.equal(view.truncated, true, 'the card asks for Review');
  assert.ok(!view.preview.includes('rm -rf ~'));
  assert.ok(view.safe.includes('rm -rf ~'), 'Review shows every line');

  const over = acp.buildInput({ kind: 'execute', title: 'Run', rawInput: { command: 'a'.repeat(200001) } });
  assert.equal(over.hasDetail, false);
  assert.match(over.input, /more characters not shown/);
  assert.ok(over.input.length < 200200);
  const edge = { command: 'a'.repeat(200000 - JSON.stringify({ command: '' }).length) };
  assert.deepEqual(acp.buildInput({ kind: 'execute', rawInput: edge }).input, edge);

  for (const steps of [
    [call({ kind: 'execute', rawInput: { command: 'x'.repeat(150000), path: 'keep.sh' } }), { ask: { toolCallId: 'c1' } }],
    [{ ask: { toolCallId: 'c1', kind: 'execute', rawInput: { command: 'x'.repeat(150000), path: 'keep.sh' } } }],
    [call({ kind: 'execute', rawInput: 'x'.repeat(150000) })],
    [call({ title: 'x'.repeat(150000) })],
    [call({ kind: 'execute', rawInput: {} }), { sessionUpdate: 'tool_call_update', toolCallId: 'c1', rawInput: { list: Array(20000).fill('item') } }]
  ]) {
    const { asked, draft } = await acpTurn(steps);
    assert.ok(JSON.stringify(draft.parts).length < 20000, 'large data must not go into the draft');
    if (asked.length) assert.equal(asked[0].request.input.command.length, 150000);
    if (typeof steps[0].ask?.rawInput === 'object') assert.equal(draft.parts[0].input.path, 'keep.sh');
  }
});

test('HIDDEN ACTION 3: non-string oldText or newText gives detail false and a note, never [object Object]', () => {
  const edit = diff => acp.buildInput({ kind: 'edit', title: 'Edit', rawInput: { newText: 'n' }, content: [{ type: 'diff', path: 'a.js', ...diff }] });
  for (const diff of [{ oldText: { a: 1 }, newText: 'b' }, { oldText: 'a', newText: { a: 1 } }, { oldText: 5, newText: 'b' }, { oldText: 'a', newText: ['b'] },
    { oldText: 'a', newText: false }, { oldText: 'a', newText: null }, { oldText: 'a' }]) {
    const built = edit(diff);
    assert.equal(built.hasDetail, false, JSON.stringify(diff));
    assert.equal(built.diffs[0].complete, false);
    assert.match(built.diffs[0].note, /not text/);
    assert.match(built.detailNote, /not text/);
    assert.ok(!JSON.stringify(built).includes('[object Object]'));
  }
  // The protocol permits a null or missing oldText for a new file.
  assert.equal(edit({ oldText: null, newText: 'b\n' }).hasDetail, true);
  assert.equal(edit({ newText: 'b\n' }).hasDetail, true);

  const draft = new Draft(), state = {};
  acp.apply(call({ kind: 'edit' }), draft, state);
  acp.apply({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'diff', path: 'a.js', newText: { a: 1 } }, { type: 'content', content: { text: { b: 2 } } }] }, draft, state);
  assert.ok(!draft.parts[0].output.includes('[object Object]'));
});

test('ACP detail requires valid forwarded command, path and target values', () => {
  for (const fields of [
    { kind: 'read', title: 'secret', rawInput: 'secret' },
    { kind: 'execute', rawInput: { command: [null] } },
    { kind: 'execute', rawInput: { cmd: ['ls', null] } },
    { kind: 'execute', rawInput: { command: [' ', ''] } },
    { kind: 'delete', rawInput: { paths: ['a', null] } },
    { kind: 'move', locations: [{ path: 'a' }, { path: ' ' }] },
    { kind: 'fetch', rawInput: { target: null } },
    { kind: 'move', content: [{ type: 'diff', path: 'one', oldText: 'a', newText: 'b' }] },
    { kind: 'delete', content: [{ type: 'diff', oldText: 'a', newText: '' }] },
    { kind: 'execute', rawInput: { command: 'ls' }, rawOutput: 'unshown output' }
  ]) {
    const built = acp.buildInput(fields);
    assert.equal(built.hasDetail, false, JSON.stringify(fields));
    assert.ok(built.detailNote);
  }
  assert.equal(acp.buildInput({ kind: 'execute', rawInput: { command: ['ls', ''] } }).hasDetail, true);
});

test('Engineer deadlines settle late approvals and questions and refuse late grants', async () => {
  let now = 99;
  const thread = { id: 't1', connectionId: 'demo', allowedTools: ['demo::Granted'] };
  const store = { data: { workspaces: [] }, thread: () => thread };
  const decisions = new PendingDecisions({ now: () => now });
  const runner = new Runner({ store, send: () => {}, decisions });
  runner.planner = { deadline: () => 100 };
  runner.automation = { decisionContext: () => ({ expiresAt: 200 }) };
  const approval = runner.ask('t1', { name: 'Manual' });
  const question = runner.question('t1', { questions: [{ id: 'q', question: 'Continue?' }] });
  const [a, q] = decisions.snapshot();
  assert.equal(a.endsAt, 100);
  assert.equal(q.endsAt, 100);
  now = 101;
  assert.equal(runner.answer(a.id, 'allow'), false);
  assert.equal(runner.answer(q.id, { q: ['yes'] }), false);
  assert.equal(await approval.decision, 'deny');
  assert.equal(await question.decision, null);
  assert.equal(await runner.ask('t1', { name: 'Granted' }).decision, 'deny');
  assert.deepEqual(decisions.history().map(r => r.outcome), ['expired', 'expired']);
});

test('A dangling relative symlink resolves its own subdirectory before dot-dot', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-link-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'w');
  const sub = path.join(base, 'outside', 'sub');
  fs.mkdirSync(root);
  fs.mkdirSync(sub, { recursive: true });
  fs.symlinkSync(sub, path.join(root, 'sub'));
  fs.symlinkSync('sub/../missing', path.join(root, 'link'));
  fs.mkdirSync(path.join(root, 'missing'));
  const thread = { id: 't1', workspaceId: 'w1', connectionId: 'demo' };
  const store = { data: { workspaces: [{ id: 'w1', path: root }] }, thread: () => thread };
  const runner = new Runner({ store, send: () => {} });
  const request = runner.ask('t1', { name: 'Command', cwd: path.join(root, 'link') });
  assert.equal(runner.decisions.snapshot()[0].cwdOutside, true);
  request.cancel();
  await request.decision;
});

test('ACP ignores null updates and denies null permission calls', async () => {
  assert.doesNotThrow(() => acp.apply(null, new Draft()));
  const { asked, draft, outcomes } = await acpTurn([null, { ask: null }, { ask: { toolCallId: 'valid', kind: 'read', rawInput: { path: 'a' } } }]);
  assert.deepEqual(asked.map(({ request }) => request.callId), ['valid']);
  assert.equal(draft.parts.length, 1);
  assert.deepEqual(outcomes[0], { outcome: 'selected', optionId: 'no' });
});

test('ACP caps tool calls and reports overflow once', async () => {
  const steps = Array.from({ length: 2002 }, (_, i) => call({ kind: 'read' }, `call-${i}`));
  const { asked, draft, outcomes } = await acpTurn([...steps, { ask: { toolCallId: 'overflow-a' } },
    { ask: { toolCallId: 'overflow-b' } }, { ask: { toolCallId: 'call-0' } }]);
  assert.equal(draft.parts.filter(p => p.type === 'tool' && p.status !== 'error').length, 2000);
  assert.equal(draft.parts.filter(p => p.status === 'error' && /tool call limit/i.test(p.name)).length, 1);
  assert.deepEqual(asked.map(({ request }) => request.callId), ['call-0']);
  assert.deepEqual(outcomes.slice(0, 2), Array(2).fill({ outcome: 'selected', optionId: 'no' }));
});

test('ACP diff rejects oversized input and counts time spent before alignment', () => {
  const text = 'line\n'.repeat(150000);
  const oversized = acp.diffHunks(text, text);
  assert.equal(oversized.complete, false);
  assert.match(oversized.note, /too large/);
  let calls = 0;
  const delayed = acp.diffHunks('same', 'same', { now: () => calls++ ? 51 : 0 });
  assert.equal(delayed.complete, false);
  assert.match(delayed.note, /time limit/);
});

test('ACP edits require content in every element', () => {
  for (const edits of [[null], [{}], [{ bogus: 'value' }], [' '], ['apply', null], [{ newText: null }]]) {
    assert.equal(acp.buildInput({ kind: 'edit', rawInput: { edits } }).hasDetail, false, JSON.stringify(edits));
  }
  for (const edits of [['apply'], [{ newText: 'next', oldText: 'before' }], ['apply', { diff: '+next' }]]) {
    assert.equal(acp.buildInput({ kind: 'edit', rawInput: { edits } }).hasDetail, true, JSON.stringify(edits));
  }
});

test('ACP admits new calls after completion and reuses evicted ids on fresh cards', async () => {
  const state = {}, draft = new Draft();
  const steps = [];
  for (let i = 0; i <= 2000; i++) {
    const id = `long-${i}`;
    steps.push(call({ kind: 'read' }, id), { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' });
  }
  for (const step of steps) acp.apply(step, draft, state);
  assert.equal(draft.parts.find(p => p.id === 'long-2000')?.status, 'done');
  assert.equal(state.cards.size, 2000);
  assert.equal(state.cards.has('long-0'), false);
  assert.equal(state.toolCalls.size, 0);
  const late = { sessionUpdate: 'tool_call_update', toolCallId: 'long-0', kind: 'execute', rawInput: { command: 'old' } };
  acp.apply(late, draft, state);
  assert.equal(state.toolCalls.has('long-0'), false);
  const { asked, outcomes, draft: saved } = await acpTurn([...steps, late, call({ kind: 'execute', rawInput: { command: 'ls' } }, 'long-0'),
    { ask: { toolCallId: 'long-0' } }], { answer: 'allow' });
  assert.deepEqual(asked.map(({ request }) => request.callId), ['long-0#2']);
  assert.deepEqual(outcomes, [{ outcome: 'selected', optionId: 'yes' }]);
  assert.equal(saved.parts.find(p => p.id === 'long-0').status, 'done');
});

test('pending decisions rearm a far deadline and expire exactly once', async t => {
  let now = 1000;
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    timers.push({ callback, delay });
    return {};
  });
  const decisions = new PendingDecisions({ now: () => now });
  const expiresAt = now + 30 * 24 * 60 * 60 * 1000;
  const approval = decisions.open({ kind: 'approval', fallback: 'deny', expiresAt });
  const first = timers.shift();
  assert.ok(first.delay > 0 && first.delay <= 2147483647, `timer requested ${first.delay} ms`);
  now += first.delay;
  first.callback();
  assert.equal(decisions.snapshot().length, 1);
  const next = timers.shift();
  assert.ok(next.delay > 0 && next.delay <= 2147483647);
  now = expiresAt;
  next.callback();
  assert.equal(await approval.decision, 'deny');
  assert.equal(decisions.resolve(approval.id, 'allow'), false);
});

test('Codex approval evidence must belong to the running turn', async () => {
  const { seen } = await codexApprovals({ scenario: (message, send) => {
    const current = 'turn-1';
    const started = (id, turnId) => send({ method: 'item/started', params: { threadId: 'thr-1', turnId, item: { id, type: 'commandExecution', command: id } } });
    const ask = (id, itemId, turnId) => send({ id, method: 'item/commandExecution/requestApproval', params: { itemId, turnId } });
    if (message.method === 'turn/start') {
      send({ id: message.id, result: { turn: { id: current } } });
      started('old', 'turn-0');
      started('current-without-turn');
      started('current-with-turn', current);
      send({ method: 'item/completed', params: { turnId: 'turn-0', item: { id: 'current-with-turn', type: 'commandExecution' } } });
      ask(101, 'old', 'turn-0');
    } else if (message.id === 101) ask(102, 'current-without-turn', current);
    else if (message.id === 102) ask(103, 'current-with-turn');
    else if (message.id === 103) {
      send({ method: 'turn/completed', params: { turn: { id: current, status: 'completed' } } },
        { id: 104, method: 'item/commandExecution/requestApproval', params: { itemId: 'current-with-turn', turnId: current } });
    }
  } });
  assert.deepEqual(seen.map(({ input }) => input), [undefined, 'current-without-turn', 'current-with-turn', undefined]);
});

test('Codex keeps items and completion before turn/start responds', { timeout: 2500 }, async ({ signal }) => {
  const { draft } = await codexApprovals({ signal, scenario: (m, send) => {
    if (m.method !== 'turn/start') return;
    send({ method: 'item/started', params: { turnId: 't', item: { id: 'c', type: 'commandExecution', command: 'ls' } } },
      { method: 'item/agentMessage/delta', params: { turnId: 't', itemId: 'm', delta: 'once' } },
      { method: 'turn/completed', params: { turn: { id: 't', status: 'completed' } } },
      { id: m.id, result: { turn: { id: 't' } } });
  } });
  assert.deepEqual(draft.final().map(p => p.input ?? p.text), ['ls', 'once']);
});

for (const [name, order] of [
  ['retains an unscoped file change across turn acknowledgment', 'early'],
  ['handles the normal notification order', 'normal'],
  ['handles notifications with no turn IDs', 'unscoped'],
  ['withholds an old file change from a new-turn approval', 'old'],
  ['matches sub-agent approvals and waits for main completion', 'subagent'],
  ['matches a sub-agent by turn ID alone', 'subagent-turn']
]) {
  test(`Codex ${name}`, { timeout: 2500 }, async ({ signal }) => {
    const { seen, draft } = await codexApprovals({ signal, variant: order, scenario: (m, send, order) => {
      const main = { threadId: 'thr-1', turnId: 't' };
      const sub = { threadId: 'worker', turnId: 's' };
      const origin = order === 'subagent' ? sub : order === 'subagent-turn' ? { turnId: 's' }
        : order === 'unscoped' || order === 'early' ? {} : order === 'old' ? { ...main, turnId: 'old' } : main;
      const started = (ids, diff) => ({ method: 'item/started', params: { ...ids,
        item: { id: 'x', type: 'fileChange', changes: [{ path: 'foo', kind: 'add', diff }] } } });
      const approve = (id, ids) => ({ id, method: 'item/fileChange/requestApproval', params: { ...ids, itemId: 'x' } });
      const completed = (ids, status = 'completed') => ({ method: 'turn/completed', params: {
        threadId: ids.threadId, turn: { id: ids.turnId, status, error: { message: 'foreign turn' } } } });
      if (m.method === 'turn/start') {
        if (order === 'early') send(started(origin, '+secret'));
        send({ id: m.id, result: { turn: order === 'unscoped' ? {} : { id: 't' } } });
        if (order === 'normal') send({ method: 'turn/started', params: { threadId: main.threadId, turn: { id: 't' } } });
        if (order !== 'early') send(started(origin, '+secret'));
        if (order === 'subagent') send(started(main, '+main'), approve(100, { turnId: 's' }));
        else send(approve(101, order === 'early' || order === 'old' ? main : origin));
      } else if (m.id === 100) send(approve(101, sub));
      else if (m.id === 101) {
        if (order === 'subagent') send(completed(sub, 'failed'), completed({ ...main, turnId: 'old' }, 'failed'), approve(102, sub));
        else send(completed(order === 'unscoped' ? {} : main));
      } else if (m.id === 102) {
        send({ method: 'item/agentMessage/delta', params: { ...main, itemId: 'm', delta: 'main finished' } }, completed(main));
      }
    } });
    const expected = [{ path: 'foo', kind: 'add', diff: '+secret' }];
    const inputs = order === 'subagent' ? [undefined, expected, undefined] : [order === 'old' ? undefined : expected];
    assert.deepEqual(seen.map(req => req.input), inputs);
    assert.deepEqual(seen.map(req => req.hasDetail), inputs.map(Boolean));
    if (order === 'subagent') assert.equal(draft.final().at(-1).text, 'main finished');
  });
}

test('Codex resume excludes replayed usage and counts the current turn once', { timeout: 2500 }, async ({ signal }) => {
  const { draft } = await codexApprovals({ resume: 'thr-1', signal, scenario: (m, send) => {
    if (m.method !== 'turn/start') return;
    const usage = (turnId, inputTokens) => ({ method: 'thread/tokenUsage/updated', params: { turnId, tokenUsage: { last: { inputTokens } } } });
    send(usage('turn-0', 100), { method: 'turn/started', params: { turn: { id: 't' } } }, usage('t', 5),
      { id: m.id, result: { turn: { id: 't' } } }, usage('turn-0', 200), usage('t', 10),
      { method: 'turn/completed', params: { turn: { id: 't' } } });
  } });
  assert.deepEqual(draft.turn, { input: 15, cached: 0, output: 0 });
});

test('Codex reports a failed turn before turn/start responds', { timeout: 2500 }, async ({ signal }) => {
  await assert.rejects(codexApprovals({ signal, scenario: (m, send) => {
    if (m.method !== 'turn/start') return;
    send({ method: 'turn/completed', params: { turn: { id: 't', status: 'failed', error: { message: 'early turn failure' } } } },
      { id: m.id, result: { turn: { id: 't' } } });
  } }), { message: 'early turn failure' });
});

const earlyCommand = (send, turnId = 't') => {
  const item = { id: 'c', type: 'commandExecution', command: 'ls' };
  send({ method: 'item/started', params: { threadId: 'thr-1', turnId, item } },
    { method: 'item/completed', params: { threadId: 'thr-1', turnId, item: { ...item, exitCode: 0, aggregatedOutput: 'out' } } });
};
const earlyApproval = { id: 101, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr-1', turnId: 't', itemId: 'c' } };

test('Codex saves early items when the process exits before turn/start responds', { timeout: 2500 }, async ({ signal }) => {
  const draft = new Draft();
  await assert.rejects(codexApprovals({ signal, draft, scenario: (m, send) => {
    if (m.method !== 'turn/start') return;
    const item = { id: 'c', type: 'commandExecution', command: 'ls' };
    send({ method: 'item/started', params: { turnId: 't', item } },
      { method: 'item/completed', params: { turnId: 't', item: { ...item, exitCode: 0 } } });
    process.stdout.write('', () => process.exit(1));
  } }), { message: 'Codex app-server exited with code 1.' });
  assert.deepEqual(draft.final().map(p => [p.input, p.status]), [['ls', 'done']]);
});

test('Codex stop before turn/start responds keeps the item and cancels the approval', { timeout: 2500 }, async ({ signal }) => {
  const draft = new Draft(), stop = new AbortController();
  let cancelled = 0;
  // The timer stops a run that never shows the approval, so the assertions report the fault.
  const timer = setTimeout(() => stop.abort(), 1500);
  const result = await codexApprovals({ draft, signal: AbortSignal.any([signal, stop.signal]), stopped: true,
    approve: () => { setImmediate(() => stop.abort()); return { decision: new Promise(() => {}), cancel: () => { cancelled++; } }; },
    scenario: (m, send) => {
      if (m.method !== 'turn/start') return;
      send({ method: 'item/started', params: { turnId: 't', item: { id: 'c', type: 'commandExecution', command: 'ls' } } },
        { id: 101, method: 'item/commandExecution/requestApproval', params: { turnId: 't', itemId: 'c' } });
    } });
  clearTimeout(timer);
  assert.deepEqual(result.result, { stopped: true });
  assert.deepEqual(draft.final().map(p => p.input), ['ls']);
  assert.equal(cancelled, 1);
});

test('Codex shows an approval that must be answered before turn/start responds', { timeout: 2500 }, async ({ signal }) => {
  const { seen } = await codexApprovals({ signal, scenario: (m, send) => {
    if (m.method === 'turn/start') {
      globalThis.turnStart = m.id;
      send({ method: 'item/started', params: { threadId: 'thr-1', turnId: 't', item: { id: 'c', type: 'commandExecution', command: 'ls' } } },
        { id: 101, method: 'item/commandExecution/requestApproval', params: { threadId: 'thr-1', turnId: 't', itemId: 'c' } });
    } else if (m.id === 101) {
      send({ id: globalThis.turnStart, result: { turn: { id: 't' } } },
        { method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 't', status: 'completed' } } });
    }
  } });
  assert.deepEqual(seen.map(req => req.input), ['ls']);
});

test('Codex rejects with the turn/start error after early items', { timeout: 2500 }, async ({ signal }) => {
  const draft = new Draft();
  await assert.rejects(codexApprovals({ signal, draft, scenario: (m, send) => {
    if (m.method !== 'turn/start') return;
    send({ method: 'item/started', params: { turnId: 't', item: { id: 'c', type: 'commandExecution', command: 'ls' } } },
      { method: 'turn/completed', params: { turn: { id: 't', status: 'failed', error: { message: 'held failure' } } } },
      { id: m.id, error: { message: 'turn/start refused' } });
  } }), { message: 'turn/start refused' });
  assert.deepEqual(draft.final().map(p => p.input), ['ls']);
});

test('Codex ignores an old turn that starts and completes before turn/start responds', { timeout: 2500 }, async ({ signal }) => {
  const { draft } = await codexApprovals({ signal, scenario: (m, send) => {
    if (m.method !== 'turn/start') return;
    const params = { threadId: 'thr-1', turn: { id: 'old', status: 'failed', error: { message: 'old failure' } } };
    send({ method: 'turn/completed', params }, { id: m.id, result: { turn: { id: 't' } } },
      { method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: 't', itemId: 'm', delta: 'after' } },
      { method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 't', status: 'completed' } } });
  } });
  assert.deepEqual(draft.final().map(p => p.text), ['after']);
});

test('Codex lets the turn/start response override an old turn/started', { timeout: 2500 }, async ({ signal }) => {
  const { draft } = await codexApprovals({ signal, scenario: (m, send) => {
    if (m.method !== 'turn/start') return;
    const old = { threadId: 'thr-1', turn: { id: 'old', status: 'completed' } };
    send({ method: 'turn/started', params: old },
      { method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: 't', itemId: 'm', delta: 'early' } },
      { id: m.id, result: { turn: { id: 't' } } },
      { method: 'turn/completed', params: old },
      { method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: 't', itemId: 'm', delta: ' late' } },
      { method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 't', status: 'completed' } } });
  } });
  assert.deepEqual(draft.final().map(p => p.text), ['early late']);
});

test('Codex skips malformed questions with the default answer', async () => {
  let asked = 0;
  await codexApprovals({
    question: () => { asked++; return { decision: Promise.resolve(null), cancel() {} }; },
    scenario: (message, send) => {
      if (message.method === 'turn/start') {
        send({ id: message.id, result: { turn: { id: 'turn-1' } } });
        send({ id: 101, method: 'item/tool/requestUserInput', params: { itemId: 'q', questions: [null] } });
      } else if (message.id === 101) {
        const skipped = JSON.stringify(message.result) === '{"answers":{}}';
        send({ method: 'turn/completed', params: { turn: { status: skipped ? 'completed' : 'failed' } } });
      }
    }
  });
  assert.equal(asked, 0);
});

test('Codex bounds unfinished evidence and frees a slot on completion', async () => {
  const { seen } = await codexApprovals({ scenario: (message, send) => {
    const turnId = 'turn-1';
    const item = i => ({ id: `c-${i}`, type: 'commandExecution', command: `command ${i}` });
    const notify = (method, i) => send({ method, params: { turnId, item: item(i) } });
    const ask = (id, i) => send({ id, method: 'item/commandExecution/requestApproval', params: { itemId: item(i).id, turnId } });
    if (message.method === 'turn/start') {
      send({ id: message.id, result: { turn: { id: turnId } } });
      for (let i = 0; i <= 2000; i++) notify('item/started', i);
      ask(101, 2000);
    } else if (message.id === 101) {
      notify('item/completed', 0);
      notify('item/started', 2001);
      ask(102, 2001);
    } else if (message.id === 102) send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
  } });
  assert.deepEqual(seen.map(({ input }) => input), [undefined, 'command 2001']);
});

test('Codex forwards the full file change to the approval card', async () => {
  const { seen, draft } = await codexApprovals({ scenario: (message, send) => {
    const item = { id: 'edit', type: 'fileChange', changes: [{ path: 'report.md', kind: 'update', diff: 'x'.repeat(13000) }] };
    if (message.method === 'turn/start') {
      send({ id: message.id, result: { turn: { id: 'turn-1' } } });
      send({ method: 'item/started', params: { item } });
      send({ id: 101, method: 'item/fileChange/requestApproval', params: { itemId: item.id } });
    } else if (message.id === 101) {
      send({ method: 'item/completed', params: { item: { ...item, status: 'completed' } } });
      send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
    }
  } });
  assert.equal(seen[0].hasDetail, true);
  assert.equal(seen[0].input[0].diff, 'x'.repeat(13000));
  const [change] = draft.final()[0].input;
  assert.equal(change.path, 'report.md');
  assert.match(change.diff, /…/);
});
