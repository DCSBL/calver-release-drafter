// Runs the action against a small fake of GitHub's REST API on localhost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fakeGitHub({ releases, refs, commits = [] }) {
  const calls = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined;
      calls.push({ method: req.method, url: req.url, body });
      const send = (data) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/repos/o/r') return send({ default_branch: 'main' });
      if (url.pathname === '/repos/o/r/releases' && req.method === 'GET') {
        // Two pages, to follow the Link header.
        if (url.searchParams.get('page') === '2') return send(releases.slice(1));
        res.setHeader('link', `<http://${req.headers.host}/repos/o/r/releases?per_page=100&page=2>; rel="next"`);
        return send(releases.slice(0, 1));
      }
      if (url.pathname.startsWith('/repos/o/r/git/matching-refs/tags/')) return send(refs.map((t) => ({ ref: `refs/tags/${t}` })));
      if (url.pathname === '/repos/o/r/releases/generate-notes') return send({ body: `notes ${body.tag_name} since ${body.previous_tag_name ?? '-'}` });
      if (url.pathname.startsWith('/repos/o/r/compare/')) return send({ commits });
      if (url.pathname.startsWith('/repos/o/r/pulls/')) return send({ body: `<!-- template -->Why ${url.pathname.split('/').at(-1)}.` });
      if (url.pathname === '/repos/o/r/commits') return send([...commits].reverse());
      if (req.method === 'DELETE') return res.writeHead(204).end();
      if (['POST', 'PATCH'].includes(req.method)) return send({ id: 99, ...body });
      res.writeHead(404).end('{}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}

/** A fake of the Messages API: answers every request with `reply` (a message, or a status code). */
function fakeClaude(reply) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      requests.push({ headers: req.headers, body: JSON.parse(raw) });
      if (typeof reply === 'number') return res.writeHead(reply).end('{"error":{}}');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, requests, url: `http://127.0.0.1:${server.address().port}` })));
}

const answer = (markdown) => ({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ markdown }) }] });

function run(url, inputs, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'calver-'));
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const env = { PATH: process.env.PATH, GITHUB_API_URL: url, GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: output, INPUT_TOKEN: 't', ...extraEnv };
  for (const [k, v] of Object.entries(inputs)) env[`INPUT_${k.toUpperCase()}`] = v;
  return new Promise((resolve) =>
    execFile(process.execPath, ['src/main.js'], { env }, (error, stdout) => resolve({ code: error?.code ?? 0, stdout, output: readFileSync(output, 'utf8') })),
  );
}

const release = (id, tag, draft, prerelease = false, body = '') => ({ id, tag_name: tag, name: tag, body, draft, prerelease, target_commitish: 'main' });

test('updates the stale final draft and creates the beta draft', async () => {
  const gh = await fakeGitHub({ releases: [release(1, '2026.11.4', true), release(2, '2026.11.3', false)], refs: ['2026.11.3', '2099.5.1-rc.1'] });
  // An rc without its final holds the version, so this does not depend on today's date.
  try {
    const { code, output } = await run(gh.url, { drafts: 'final\nbeta' });
    assert.equal(code, 0);
    const writes = gh.calls.filter((c) => c.method !== 'GET' && !c.url.endsWith('generate-notes'));
    assert.deepEqual(writes.map((c) => [c.method, c.url, c.body.tag_name, c.body.prerelease, c.body.body]), [
      ['PATCH', '/repos/o/r/releases/1', '2099.5.1', false, 'notes 2099.5.1 since 2026.11.3'],
      ['POST', '/repos/o/r/releases', '2099.5.1-beta.1', true, 'notes 2099.5.1-beta.1 since 2099.5.1-rc.1'],
    ]);
    assert.match(output, /^final=2099\.5\.1$/m);
    assert.match(output, /^beta=2099\.5\.1-beta\.1$/m);
  } finally {
    gh.server.close();
  }
});

test('leaves an up-to-date draft alone', async () => {
  const now = new Date();
  const tag = `${now.getUTCFullYear()}.${now.getUTCMonth() + 1}.1`;
  const gh = await fakeGitHub({ releases: [release(1, tag, true, false, `notes ${tag} since -`)], refs: [] });
  try {
    const { code, stdout } = await run(gh.url, {});
    assert.equal(code, 0);
    assert.match(stdout, /up to date/);
    assert.ok(!gh.calls.some((c) => c.method === 'PATCH' || (c.method === 'POST' && !c.url.endsWith('generate-notes'))));
  } finally {
    gh.server.close();
  }
});

test('titles notes, dry run writes nothing', async () => {
  const commit = (message, parents = 1) => ({ commit: { message }, parents: Array(parents).fill({}) });
  const commits = [commit('server(feat): add a thing\n\nbody'), commit('Merge branch x', 2), commit('docs(fix): typo')];
  const gh = await fakeGitHub({ releases: [], refs: ['2026.12.1'], commits });
  try {
    const { code, stdout } = await run(gh.url, { notes: 'titles', 'type-pattern': '^[a-z]+\\(([a-z]+)\\):', 'dry-run': 'true', version: '2099.1.1' });
    assert.equal(code, 0);
    assert.match(stdout, /would create/);
    assert.match(stdout, /create draft 2099\.1\.1 \(since 2026\.12\.1\):\n## New\n\n- server\(feat\): add a thing\n\n## Fixed\n\n- docs\(fix\): typo\n/);
    assert.ok(gh.calls.every((c) => c.method === 'GET'));
  } finally {
    gh.server.close();
  }
});

test('removes a draft whose condition is not met', async () => {
  const gh = await fakeGitHub({ releases: [release(7, '2026.11.4-rc.1', true, true)], refs: ['2026.11.3'] });
  try {
    const { code, stdout, output } = await run(gh.url, { drafts: 'final\nrc: after beta' });
    assert.equal(code, 0);
    assert.ok(gh.calls.some((c) => c.method === 'DELETE' && c.url === '/repos/o/r/releases/7'));
    assert.match(stdout, /2026\.11\.4-rc\.1: removed, waits \(after beta\)/);
    assert.match(output, /^rc=$/m);
  } finally {
    gh.server.close();
  }
});

test('refuses bad drafts and new-month', async () => {
  assert.match((await run('http://127.0.0.1:9', { drafts: 'rc: soon' })).stdout, /::error::drafts:/);
  assert.match((await run('http://127.0.0.1:9', { 'new-month': 'skip' })).stdout, /::error::new-month/);
});

test('refuses a bad version', async () => {
  const { code, stdout } = await run('http://127.0.0.1:9', { version: '2026.12.1-beta.1' });
  assert.equal(code, 1);
  assert.match(stdout, /final version/);
});

const commit = (message, parents = 1) => ({ commit: { message }, parents: Array(parents).fill({}) });

test('claude notes: the model text over the folded list, PR descriptions in the prompt', async () => {
  const gh = await fakeGitHub({ releases: [], refs: ['2026.12.1'], commits: [commit('feat: add a thing (#4)')] });
  const claude = await fakeClaude(answer('One thing is new.'));
  try {
    const { code, stdout } = await run(gh.url, { notes: 'claude', 'anthropic-api-key': 'k', instructions: 'Be brief.', version: '2099.1.1', 'dry-run': 'true' }, { ANTHROPIC_BASE_URL: claude.url });
    assert.equal(code, 0);
    assert.match(stdout, /create draft 2099\.1\.1 \(since 2026\.12\.1\):\nOne thing is new\.\n\n<details>\n<summary>All changes since 2026\.12\.1<\/summary>\n\n## New\n\n- feat: add a thing \(#4\)\n\n<\/details>\n\n<!-- ai-notes:[0-9a-f]{12} -->/);
    const [request] = claude.requests;
    assert.equal(request.headers['x-api-key'], 'k');
    assert.equal(request.body.model, 'claude-opus-5-6');
    assert.equal(request.body.system, 'Be brief.');
    assert.match(request.body.messages[0].content, /### feat: add a thing \(#4\)\n\nWhy 4\./);
  } finally {
    gh.server.close();
    claude.server.close();
  }
});

test('claude notes: an unchanged draft is not written again, a failed call falls back to the list', async () => {
  const commits = [commit('fix: a bug (#5)')];
  const first = await fakeGitHub({ releases: [], refs: ['2026.12.1'], commits });
  const claude = await fakeClaude(answer('Fixed a bug.'));
  const inputs = { notes: 'claude', 'anthropic-api-key': 'k', version: '2099.1.1' };
  try {
    await run(first.url, inputs, { ANTHROPIC_BASE_URL: claude.url });
    const written = first.calls.find((c) => c.method === 'POST').body;
    const again = await fakeGitHub({ releases: [{ id: 3, ...written }], refs: ['2026.12.1'], commits });
    const { stdout } = await run(again.url, inputs, { ANTHROPIC_BASE_URL: claude.url });
    again.server.close();
    assert.match(stdout, /up to date/);
    assert.equal(claude.requests.length, 1);
  } finally {
    first.server.close();
    claude.server.close();
  }
  const gh = await fakeGitHub({ releases: [], refs: ['2026.12.1'], commits });
  const down = await fakeClaude(529);
  try {
    const { code, stdout } = await run(gh.url, { ...inputs, 'dry-run': 'true' }, { ANTHROPIC_BASE_URL: down.url });
    assert.equal(code, 0);
    assert.match(stdout, /::warning::2099\.1\.1: Claude API: 529/);
    assert.match(stdout, /create draft 2099\.1\.1 \(since 2026\.12\.1\):\n## Fixed\n\n- fix: a bug \(#5\)\n/);
  } finally {
    gh.server.close();
    down.server.close();
  }
});

test('command notes: any command gets the release as JSON', async () => {
  const gh = await fakeGitHub({ releases: [], refs: ['2026.12.1'], commits: [commit('feat: x (#6)')] });
  const script = 'let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => { const r = JSON.parse(s); console.log(r.tag + " " + r.changes[0].number + " " + r.changes[0].body); })';
  try {
    const { code, stdout } = await run(gh.url, { notes: 'command', 'notes-command': `"${process.execPath}" -e '${script}'`, version: '2099.1.1', 'dry-run': 'true' });
    assert.equal(code, 0);
    assert.match(stdout, /\):\n2099\.1\.1 6 Why 6\.\n\n<details>/);
  } finally {
    gh.server.close();
  }
  assert.match((await run('http://127.0.0.1:9', { notes: 'command' })).stdout, /::error::notes command needs/);
});

test('a release marked as skipped is not where the notes start', async () => {
  const gh = await fakeGitHub({
    releases: [release(1, '2026.12.2', false, false, 'Pulled. <!-- not-shipped -->'), release(2, '2026.12.1', false)],
    refs: ['2026.12.1', '2026.12.2'],
  });
  try {
    const { code, stdout, output } = await run(gh.url, { 'skip-marker': '<!-- not-shipped -->', version: '2099.1.1', 'dry-run': 'true' });
    assert.equal(code, 0);
    assert.match(stdout, /create draft 2099\.1\.1 \(since 2026\.12\.1\):\nnotes 2099\.1\.1 since 2026\.12\.1\n\n_Includes the changes of 2026\.12\.2, which never shipped\._/);
    assert.match(output, /^final-base=2026\.12\.1$/m);
  } finally {
    gh.server.close();
  }
});
