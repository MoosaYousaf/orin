const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hf = require('../electron/hf');

const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), p));
const { server, body, GB } = require('./fixtures/fake-hf.cjs');
const settle = (downloads, id) => new Promise(resolve => { const check = () => { const job = downloads.jobs.get(id); if (!job || job.state !== 'downloading') resolve(job); else setTimeout(check, 20); }; check(); });

test('hf: search asks for GGUF text models, and drops ids that are not repository names', async () => {
  const { srv, seen, base } = await server();
  try {
    const found = await hf.search({ query: ' qwen ', sort: 'updated', base, ram: 8 * GB });
    assert.deepEqual(found.map(m => m.id), ['acme/tiny-GGUF', 'bigco/huge-GGUF']);
    assert.deepEqual(found[0], { id: 'acme/tiny-GGUF', author: 'acme', downloads: 5, likes: 2, trending: 9, updated: '2026-11-01T00:00:00Z', created: '2026-10-01T00:00:00Z',
      params: 500e6, architecture: 'qwen3', context: 32768, license: 'apache-2.0', estimate: Math.round(500e6 * 0.61), fit: 'good' });
    assert.equal(found[1].fit, 'no');
    // Q4 too big but a Q2 file fits: tight. 9B on 8 GB: Q4 about 5.5 GB, Q2 about 3.3 GB.
    assert.equal((await hf.search({ base, ram: 64 * GB }))[1].fit, 'no');
    assert.equal(hf.roughFit(9e9, 8 * GB), 'tight');
    assert.equal(hf.roughFit(3e9, 8 * GB), 'good');
    assert.equal(hf.roughFit(30e9, 8 * GB), 'no');
    const q = new URL(seen.urls[0], 'http://x').searchParams;
    assert.deepEqual([q.get('filter'), q.get('pipeline_tag'), q.get('sort'), q.get('search'), q.get('direction'), q.get('limit')], ['gguf', 'text-generation', 'lastModified', 'qwen', '-1', '30']);
    assert.ok(q.getAll('expand[]').includes('gguf') && q.getAll('expand[]').includes('downloads'));
    // Newest is the creation date; a publisher narrows the list; the limit is capped at 100.
    const byBig = await hf.search({ sort: 'new', author: 'bigco', limit: 500, base });
    assert.deepEqual(byBig.map(m => m.id), ['bigco/huge-GGUF']);
    const q2 = new URL(seen.urls.at(-1), 'http://x').searchParams;
    assert.deepEqual([q2.get('sort'), q2.get('author'), q2.get('limit')], ['createdAt', 'bigco', '100']);
    assert.deepEqual((await hf.search({ sort: 'downloads', base })).map(m => m.id), ['bigco/huge-GGUF', 'acme/tiny-GGUF']);
    await assert.rejects(hf.search({ author: '../x', base }), /publisher name/);
    await assert.rejects(hf.files('acme/gated', { base }), /sign-in/);
    await assert.rejects(hf.files('../evil', { base }), /repository name/);
  } finally { srv.close(); }
});

test('hf: files group split parts, skip projectors, and rate the fit on this much RAM', async () => {
  const { srv, base } = await server();
  try {
    const list = await hf.files('acme/tiny-GGUF', { base, ram: 8 * GB });
    assert.deepEqual(list.map(f => [f.name, f.quant, f.fit]), [['tiny-Q4_K_M.gguf', 'Q4_K_M', 'good'], ['tiny-IQ2_XS.gguf', 'IQ2_XS', 'good'], ['tiny-Q8_0.gguf', 'Q8_0', 'good'], ['big-Q4_K_M-00001-of-00002.gguf', 'Q4_K_M', 'no']].sort((a, b) => 0).sort((a, b) => list.findIndex(f => f.name === a[0]) - list.findIndex(f => f.name === b[0])));
    const big = list.find(f => f.name.startsWith('big'));
    assert.equal(big.size, 8 * GB);
    assert.equal(big.parts.length, 2);
    assert.deepEqual(list.filter(f => f.recommended).map(f => f.name), ['tiny-Q4_K_M.gguf']);
    assert.equal(hf.fit(3 * GB, 8 * GB), 'good');
    assert.equal(hf.fit(4.5 * GB, 8 * GB), 'tight');
    assert.equal(hf.fit(6 * GB, 8 * GB), 'no');
    assert.equal(hf.quantOf('Qwen3-27B-UD-Q3_K_XL.gguf'), 'Q3_K_XL');
    assert.equal(hf.quantOf('model-IQ4_XS.gguf'), 'IQ4_XS');
    assert.equal(hf.quantOf('model.bf16.gguf'), 'BF16');
  } finally { srv.close(); }
});

test('hf: a download verifies its SHA-256, resumes after a cut connection, and lands in the library', async () => {
  const { srv, seen, base } = await server({ cut: true });
  try {
    const library = new hf.Library({ root: tmp('orin-models-') });
    const downloads = new hf.Downloads({ library, base, statfs: async () => ({ bavail: 1e9, bsize: 4096 }) });
    const [entry] = (await hf.files('acme/tiny-GGUF', { base, ram: 8 * GB })).filter(f => f.name === 'tiny-Q4_K_M.gguf');
    const id = downloads.start('acme/tiny-GGUF', entry);
    assert.equal(id, 'acme__tiny-GGUF/tiny-Q4_K_M.gguf');
    assert.throws(() => downloads.start('acme/tiny-GGUF', entry), /already downloading/);
    let job = await settle(downloads, id);
    assert.equal(job.state, 'failed');
    assert.match(job.error, /incomplete|terminated|aborted|fetch failed/i);
    const part = path.join(library.root, 'acme__tiny-GGUF', 'tiny-Q4_K_M.gguf.part');
    assert.ok(fs.statSync(part).size > 0 && fs.statSync(part).size < body.length);
    downloads.start('acme/tiny-GGUF', entry);
    job = await settle(downloads, id);
    assert.equal(job.state, 'done');
    assert.ok(seen.ranges.at(-1) > 0, 'the second request asked to resume');
    assert.deepEqual(fs.readFileSync(library.resolve(id)), body);
    assert.ok(!fs.existsSync(part));
    assert.deepEqual(library.list().map(m => [m.id, m.repo, m.quant, m.size]), [[id, 'acme/tiny-GGUF', 'Q4_K_M', body.length]]);
    library.remove(id);
    assert.deepEqual(library.list(), []);
    assert.ok(!fs.existsSync(path.join(library.root, 'acme__tiny-GGUF')));
  } finally { srv.close(); }
});

test('hf: a wrong checksum deletes the file; unsafe names, a full disk, and a stop are refused cleanly', async () => {
  const { srv, base } = await server({ badHash: true });
  try {
    const library = new hf.Library({ root: tmp('orin-models-') });
    const free = { bavail: 1e9, bsize: 4096 };
    const downloads = new hf.Downloads({ library, base, statfs: async () => free });
    const [entry] = (await hf.files('acme/tiny-GGUF', { base, ram: 8 * GB })).filter(f => f.name === 'tiny-Q4_K_M.gguf');
    const id = downloads.start('acme/tiny-GGUF', entry);
    const job = await settle(downloads, id);
    assert.match(job.error, /SHA-256/);
    assert.ok(!fs.existsSync(path.join(library.root, 'acme__tiny-GGUF', 'tiny-Q4_K_M.gguf.part')));
    assert.deepEqual(library.list(), []);
    for (const path of ['../x.gguf', 'a/../../x.gguf', '/etc/x.gguf', 'x.bin', 'a\\b.gguf']) assert.throws(() => downloads.start('acme/tiny-GGUF', { ...entry, path, parts: [{ ...entry.parts[0], path }] }), /GGUF/);
    assert.throws(() => downloads.start('../x', entry), /repository name/);
    assert.throws(() => library.resolve('../../etc/passwd'), /not downloaded/);
    const small = new hf.Downloads({ library, base, statfs: async () => ({ bavail: 10, bsize: 1 }) });
    const full = small.start('acme/tiny-GGUF', entry);
    assert.match((await settle(small, full)).error, /not enough disk space/);
    const stopper = new hf.Downloads({ library, base, statfs: async () => free });
    const stopped = stopper.start('acme/tiny-GGUF', entry);
    stopper.cancel(stopped);
    await new Promise(r => setTimeout(r, 100));
    assert.equal(stopper.jobs.has(stopped), false);
  } finally { srv.close(); }
});
