import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGroups, titleNotes } from '../src/notes.js';

const groups = parseGroups('New: feat\nFixed: fix\nUnder the hood: docs, chore');
const conventional = /^([a-z]+)(?:\([^)]*\))?!?:/;
const componentType = /^[a-z]+\(([a-z0-9]+)\):/;

test('groups read from lines', () => {
  assert.deepEqual(groups[2], { heading: 'Under the hood', types: ['docs', 'chore'] });
  assert.throws(() => parseGroups('just words'));
});

test('subjects grouped by type, in group order, the rest under Other', () => {
  const notes = titleNotes(['fix: b', 'feat(api): a', 'docs: c', 'Update README', 'fix!: d'], { groups, pattern: conventional });
  assert.equal(notes, '## New\n\n- feat(api): a\n\n## Fixed\n\n- fix: b\n- fix!: d\n\n## Under the hood\n\n- docs: c\n\n## Other\n\n- Update README');
});

test('a pattern can read the type from component(type)', () => {
  assert.equal(titleNotes(['server(fix): x'], { groups, pattern: componentType }), '## Fixed\n\n- server(fix): x');
});

test('no changes says so', () => {
  assert.equal(titleNotes([], { groups, pattern: conventional, base: '2026.12.1' }), 'No changes since 2026.12.1.');
  assert.equal(titleNotes([], { groups, pattern: conventional }), 'No changes yet.');
});

test('past the cap older changes are counted', () => {
  const notes = titleNotes(['feat: 1', 'feat: 2', 'feat: 3'], { groups, pattern: conventional, max: 2 });
  assert.equal(notes, '## New\n\n- feat: 1\n- feat: 2\n\n_1 older changes not listed._');
});
