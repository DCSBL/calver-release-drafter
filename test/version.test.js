import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareReleases, kindOf, parseDrafts, plan, tagParser } from '../src/version.js';

const DEC = new Date(Date.UTC(2026, 11, 22));
const JAN = new Date(Date.UTC(2027, 0, 3));
const tags = (drafts) => drafts.map((d) => [d.tag, d.base]);
const drafts = (text) => parseDrafts(text);
const keep = (list) => list.map((d) => [d.tag, d.keep]);

test('parses only calendar versions without leading zeros', () => {
  const parse = tagParser();
  assert.deepEqual(parse('2026.12.21')?.parts, [2026, 12, 21]);
  assert.deepEqual(parse('2026.12.1-beta.3')?.pre, { id: 'beta', n: 3 });
  for (const t of ['2026.13.1', '2026.012.1', '2026.12.01', 'v2026.12.1', '2026.12.1-beta.0', '2026.12.1-Beta.1']) assert.equal(parse(t), undefined, t);
});

test('a prefix is required when given', () => {
  const parse = tagParser('v');
  assert.equal(parse('v2026.12.1')?.version, '2026.12.1');
  assert.equal(parse('2026.12.1'), undefined);
});

test('orders by number, prereleases before the final, alpha before beta before rc', () => {
  const parse = tagParser();
  const order = ['2026.12.9', '2026.12.10-alpha.1', '2026.12.10-beta.2', '2026.12.10-beta.10', '2026.12.10-rc.1', '2026.12.10'];
  assert.deepEqual([...order].reverse().map(parse).sort(compareReleases).map((r) => r.tag), order);
});

test('first release starts the month at one, notes from the whole history', () => {
  assert.deepEqual(tags(plan([], { now: DEC })), [['2026.12.1', undefined]]);
});

test('same month counts on from the newest final', () => {
  assert.deepEqual(tags(plan(['2026.12.1', '2026.12.2', '2026.12.10'], { now: DEC })), [['2026.12.11', '2026.12.10']]);
});

test('new month starts at one', () => {
  assert.deepEqual(tags(plan(['2026.12.4'], { now: JAN })), [['2027.1.1', '2026.12.4']]);
});

test('other tags are ignored', () => {
  assert.deepEqual(tags(plan(['2026.12.1', 'v9.9.9', 'release-1', '2026.12.02'], { now: DEC })), [['2026.12.2', '2026.12.1']]);
});

test('prerelease draft: next number of the version in progress, notes since any release', () => {
  const list = plan(['2026.12.1', '2026.12.2-beta.1', '2026.12.2-beta.2'], { now: DEC, drafts: drafts('final, beta') });
  assert.deepEqual(list, [
    { kind: 'final', tag: '2026.12.2', prerelease: false, base: '2026.12.1', skipped: [], when: 'always', keep: true },
    { kind: 'beta', tag: '2026.12.2-beta.3', prerelease: true, base: '2026.12.2-beta.2', skipped: [], when: 'always', keep: true },
  ]);
});

test('skipped releases count for the number, but notes start before them', () => {
  const list = plan(['2026.12.1', '2026.12.2-beta.1', '2026.12.2-beta.2', '2026.12.2', '2026.12.3-beta.1'], {
    now: DEC,
    drafts: drafts('final, beta'),
    skip: ['2026.12.2-beta.2', '2026.12.2', '2026.12.3-beta.1'],
  });
  assert.deepEqual(list.map((d) => [d.tag, d.base, d.skipped]), [
    ['2026.12.3', '2026.12.1', ['2026.12.2']],
    ['2026.12.3-beta.2', '2026.12.2-beta.1', ['2026.12.2-beta.2', '2026.12.2', '2026.12.3-beta.1']],
  ]);
});

test('a prerelease series keeps its version into a new month', () => {
  assert.deepEqual(tags(plan(['2026.12.5-beta.1'], { now: JAN, drafts: drafts('final, beta') })), [['2026.12.5', undefined], ['2026.12.5-beta.2', '2026.12.5-beta.1']]);
});

test('an rc does not count as a beta, but does hold the version', () => {
  assert.deepEqual(tags(plan(['2026.12.1', '2026.12.2-rc.1'], { now: DEC, drafts: drafts('final, beta') })), [['2026.12.2', '2026.12.1'], ['2026.12.2-beta.1', '2026.12.2-rc.1']]);
});

test('once the final is out the drafts move on', () => {
  assert.deepEqual(tags(plan(['2026.12.2-beta.3', '2026.12.2'], { now: DEC, drafts: drafts('final, beta') })), [['2026.12.3', '2026.12.2'], ['2026.12.3-beta.1', '2026.12.2']]);
});

test('a version ahead of the tags is kept; one behind is not', () => {
  const t = ['2026.11.17', '2026.11.18-beta.4'];
  assert.equal(plan(t, { now: DEC, ahead: ['2026.12.1'] })[0].tag, '2026.12.1');
  assert.equal(plan(t, { now: DEC, ahead: ['2026.12.1-beta.1'] })[0].tag, '2026.12.1');
  assert.equal(plan(t, { now: DEC, ahead: ['2026.11.2', 'junk'] })[0].tag, '2026.11.18');
  // A leftover draft of a version that is already out does not hold the drafts back.
  assert.equal(plan(['2099.5.1'], { now: DEC, ahead: ['2099.5.1-rc.1'] })[0].tag, '2026.12.1');
});

test('the prefix goes on every tag', () => {
  assert.deepEqual(tags(plan(['v2026.12.1', '2026.12.7'], { now: DEC, prefix: 'v', drafts: drafts('final, rc') })), [['v2026.12.2', 'v2026.12.1'], ['v2026.12.2-rc.1', 'v2026.12.1']]);
});

test('drafts lines: kinds, conditions, commas or new lines', () => {
  assert.deepEqual(drafts('final: after beta\nbeta, rc: after  beta'), [
    { kind: 'final', when: 'after beta' },
    { kind: 'beta', when: 'always' },
    { kind: 'rc', when: 'after beta' },
  ]);
  assert.throws(() => drafts('Beta'));
  assert.throws(() => drafts('rc: later'));
  assert.throws(() => drafts('beta\nbeta'));
});

test('rc waits for a beta of the version in progress', () => {
  const config = { now: DEC, drafts: drafts('final, beta, rc: after beta') };
  assert.deepEqual(keep(plan(['2026.12.1'], config)), [['2026.12.2', true], ['2026.12.2-beta.1', true], ['2026.12.2-rc.1', false]]);
  assert.deepEqual(keep(plan(['2026.12.1', '2026.12.2-beta.1'], config)), [['2026.12.2', true], ['2026.12.2-beta.2', true], ['2026.12.2-rc.1', true]]);
  // A beta of an older version does not count.
  assert.deepEqual(keep(plan(['2026.12.1-beta.1', '2026.12.1'], config))[2], ['2026.12.2-rc.1', false]);
});

test('final after prerelease: no final draft before anything was tested', () => {
  const config = { now: DEC, drafts: drafts('beta, final: after prerelease') };
  assert.deepEqual(keep(plan(['2026.12.1'], config)), [['2026.12.2-beta.1', true], ['2026.12.2', false]]);
  assert.deepEqual(keep(plan(['2026.12.1', '2026.12.2-rc.1'], config)), [['2026.12.2-beta.1', true], ['2026.12.2', true]]);
});

test('new month: continue, move or final-only', () => {
  const t = ['2026.12.4', '2026.12.5-beta.2'];
  const at = (newMonth) => tags(plan(t, { now: JAN, newMonth, drafts: drafts('final, beta') }));
  assert.deepEqual(at('continue'), [['2026.12.5', '2026.12.4'], ['2026.12.5-beta.3', '2026.12.5-beta.2']]);
  assert.deepEqual(at('move'), [['2027.1.1', '2026.12.4'], ['2027.1.1-beta.1', '2026.12.5-beta.2']]);
  assert.deepEqual(at('final-only'), [['2027.1.1', '2026.12.4'], ['2026.12.5-beta.3', '2026.12.5-beta.2']]);
  // Once the new month has its own series, every mode follows it.
  const later = [...t, '2027.1.1-beta.1'];
  for (const newMonth of ['move', 'final-only']) assert.deepEqual(tags(plan(later, { now: JAN, newMonth, drafts: drafts('final') })), [['2027.1.1', '2026.12.4']]);
  // In the same month the modes agree.
  for (const newMonth of ['continue', 'move', 'final-only']) assert.deepEqual(tags(plan(t, { now: DEC, newMonth })), [['2026.12.5', '2026.12.4']]);
});

test('after final-only ships the new month, the old series is left behind', () => {
  assert.deepEqual(tags(plan(['2026.12.5-beta.2', '2027.1.1'], { now: JAN, drafts: drafts('final, beta') })), [['2027.1.2', '2027.1.1'], ['2027.1.2-beta.1', '2027.1.1']]);
});

test('kindOf names finals and prerelease ids', () => {
  const parse = tagParser();
  assert.equal(kindOf(parse, '2026.11.3'), 'final');
  assert.equal(kindOf(parse, '2026.11.3-rc.1'), 'rc');
  assert.equal(kindOf(parse, 'Untitled'), undefined);
});
