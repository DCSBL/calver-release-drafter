// The action: reads the tags and releases, works out the next calendar versions and keeps one draft release per kind
// up to date. Only GitHub's REST API, no checkout and no dependencies.
import { appendFileSync } from 'node:fs';
import { NEW_MONTH, kindOf, parseDrafts, plan, tagParser } from './version.js';
import { parseGroups, titleNotes } from './notes.js';

const input = (name, fallback = '') => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim() || fallback;
const fail = (message) => {
  console.log(`::error::${message}`);
  process.exit(1);
};

const DEFAULT_GROUPS = 'New: feat\nFixed: fix\nFaster: perf\nUnder the hood: refactor, test, docs, chore, ci, build';
const MAX_SUBJECTS = 200;

const token = input('token');
const repo = input('repository', process.env.GITHUB_REPOSITORY);
const api = (process.env.GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, '');
const prefix = input('tag-prefix');
const newMonth = input('new-month', 'continue');
const notesMode = input('notes', 'github');
const dryRun = input('dry-run', 'false') === 'true';
if (!token) fail('no token: pass `token`, or leave it out to use github.token');
if (!repo) fail('no repository: run in GitHub Actions or pass `repository`');
if (!NEW_MONTH.includes(newMonth)) fail(`new-month is ${NEW_MONTH.join(', ')}, not "${newMonth}"`);
let kinds;
try {
  kinds = parseDrafts(input('drafts', 'final'));
} catch (error) {
  fail(error.message);
}
if (!['github', 'titles'].includes(notesMode)) fail(`notes is github or titles, not "${notesMode}"`);
const parse = tagParser(prefix);
const asked = input('version');
if (asked && !(parse(asked) ?? parse(prefix + asked))) fail(`version wants a version such as 2026.12.1, not "${asked}"`);
if (asked && (parse(asked) ?? parse(prefix + asked))?.pre) fail(`version wants a final version, not the prerelease "${asked}"`);

/** One REST call; JSON back, or an error naming the call. */
async function call(method, path, body) {
  const response = await fetch(path.startsWith('http') ? path : `${api}/${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return { data: response.status === 204 ? null : await response.json(), next: /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1] };
}

/** Every page of a list, or up to `limit` items. */
async function all(path, limit = Infinity, pick = (d) => d) {
  const items = [];
  for (let url = path; url && items.length < limit; ) {
    const { data, next } = await call('GET', url);
    items.push(...pick(data));
    url = next;
  }
  return items.slice(0, limit);
}

const target = input('target') || (await call('GET', `repos/${repo}`)).data.default_branch;
const releases = await all(`repos/${repo}/releases?per_page=100`);
// A tag that is not under refs/tags yet still counts when its release is published.
const tags = [
  ...(await all(`repos/${repo}/git/matching-refs/tags/${encodeURIComponent(prefix)}`)).map((r) => r.ref.replace(/^refs\/tags\//, '')),
  ...releases.filter((r) => !r.draft).map((r) => r.tag_name),
];
const ahead = [...(asked ? [asked] : []), ...releases.filter((r) => r.draft).map((r) => r.tag_name)];
const drafts = plan(tags, { now: new Date(), prefix, drafts: kinds, newMonth, ahead });

/** The first lines of the commits on the target after `base`, newest first, skipping merge commits. */
async function subjects(base) {
  const commits = base
    ? (await all(`repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(target)}?per_page=100`, Infinity, (d) => d.commits)).reverse()
    : await all(`repos/${repo}/commits?sha=${encodeURIComponent(target)}&per_page=100`, MAX_SUBJECTS + 1);
  return commits.filter((c) => c.parents.length < 2).map((c) => c.commit.message.split('\n')[0]);
}

async function notes(draft) {
  if (notesMode === 'titles') {
    const groups = parseGroups(input('groups', DEFAULT_GROUPS));
    const pattern = new RegExp(input('type-pattern', '^([a-z]+)(?:\\([^)]*\\))?!?:'));
    return titleNotes(await subjects(draft.base), { base: draft.base, groups, pattern, max: MAX_SUBJECTS });
  }
  const body = { tag_name: draft.tag, target_commitish: target, ...(draft.base && { previous_tag_name: draft.base }) };
  return (await call('POST', `repos/${repo}/releases/generate-notes`, body)).data.body;
}

const lines = [];
const outputs = {};
for (const draft of drafts) {
  // Our draft of this kind. One with a stale tag (a new month, a published final) is renamed, not duplicated.
  const ours = releases.filter((r) => r.draft && kindOf(parse, r.tag_name) === draft.kind);
  const existing = ours.find((r) => r.tag_name === draft.tag) ?? ours[0];
  outputs[draft.kind] = draft.keep ? draft.tag : '';
  outputs[`${draft.kind}-base`] = draft.keep ? (draft.base ?? '') : '';
  if (!draft.keep) {
    // Its condition (such as "rc: after beta") is not met for this version: no draft of this kind yet.
    if (existing && !dryRun) await call('DELETE', `repos/${repo}/releases/${existing.id}`);
    lines.push(`${existing ? `${existing.tag_name}: ${dryRun ? 'would remove' : 'removed'}` : draft.kind}, waits (${draft.when})`);
    continue;
  }
  const want = { tag_name: draft.tag, name: draft.tag, body: await notes(draft), draft: true, prerelease: draft.prerelease };
  if (existing && Object.entries(want).every(([k, v]) => existing[k] === v) && existing.target_commitish === target) {
    lines.push(`${draft.tag}: up to date`);
    continue;
  }
  const action = existing ? 'update' : 'create';
  console.log(`${action} draft ${draft.tag}${draft.base ? ` (since ${draft.base})` : ''}:\n${want.body}\n`);
  if (!dryRun) await call(existing ? 'PATCH' : 'POST', existing ? `repos/${repo}/releases/${existing.id}` : `repos/${repo}/releases`, { ...want, target_commitish: target });
  lines.push(`${draft.tag}: ${dryRun ? `would ${action}` : `${action}d`}`);
}
outputs.drafts = JSON.stringify(drafts.filter((d) => d.keep).map(({ kind, tag, base }) => ({ kind, tag, base: base ?? null })));

const summary = `### Draft releases\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
