import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cachedBody, digestOf, prNumber, runCommand, userPrompt, wrap } from '../src/ai.js';

test('a digest only matches the same input', () => {
  const digest = digestOf(['a', 'b']);
  assert.match(digest, /^[0-9a-f]{12}$/);
  assert.notEqual(digest, digestOf(['a', 'c']));
  const body = wrap('Summary.', { list: '- a', base: '2026.12.1', digest });
  assert.equal(cachedBody(body, digest), body);
  assert.equal(cachedBody(body, digestOf(['a', 'c'])), undefined);
  assert.equal(cachedBody(undefined, digest), undefined);
});

test('the plain list stays folded under the model text', () => {
  assert.equal(
    wrap(' Summary.\n', { list: '- fix: x (#3)', base: undefined, digest: 'abcdef012345' }),
    'Summary.\n\n<details>\n<summary>All changes since the start</summary>\n\n- fix: x (#3)\n\n</details>\n\n<!-- ai-notes:abcdef012345 -->',
  );
});

test('reads the pull request number from a squash-merge title', () => {
  assert.equal(prNumber('server(feat): add a thing (#12)'), 12);
  assert.equal(prNumber('fix #12 in the middle'), undefined);
});

test('the prompt names the release, skipped releases and every change', () => {
  const prompt = userPrompt({ tag: '2026.12.3', base: '2026.12.1', skipped: ['2026.12.2'], changes: [{ title: 'feat: a (#1)', body: 'Why.' }, { title: 'fix: b (#2)', body: '' }] });
  assert.equal(prompt, 'Release 2026.12.3, with the changes since 2026.12.1.\nIt also holds the changes of 2026.12.2, which never shipped.\n\n### feat: a (#1)\n\nWhy.\n\n### fix: b (#2)');
});

test('a command reads the release on stdin and prints the notes', async () => {
  const script = 'let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => console.log("Notes for " + JSON.parse(s).tag))';
  assert.equal(await runCommand(`"${process.execPath}" -e '${script}'`, { tag: '2026.12.3' }), 'Notes for 2026.12.3');
  await assert.rejects(runCommand('exit 3', {}), /exited with 3/);
  await assert.rejects(runCommand('cat > /dev/null', {}), /printed nothing/);
});
