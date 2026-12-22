// The action: reads the tags and releases, works out the next calendar versions and keeps one draft release per kind
// up to date. Only GitHub's REST API, no checkout and no dependencies.
import { appendFileSync } from 'node:fs';
import { NEW_MONTH, kindOf, parseDrafts, plan, tagParser } from './version.js';
import { parseGroups, titleNotes } from './notes.js';
import { DEFAULT_INSTRUCTIONS, DEFAULT_MODEL, askClaude, cachedBody, digestOf, prNumber, runCommand, userPrompt, wrap } from './ai.js';

const input = (name, fallback = '') => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim() || fallback;
const fail = (message) => {
  console.log(`::error::${message}`);
  process.exit(1);
};

const DEFAULT_GROUPS = 'New: feat\nFixed: fix\nFaster: perf\nUnder the hood: refactor, test, docs, chore, ci, build';
const MAX_SUBJECTS = 200;
// A model reads at most this many changes, each description cut to this many characters.
const MAX_CHANGES = 100;
const MAX_BODY = 2000;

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
if (!['github', 'titles', 'claude', 'command'].includes(notesMode)) fail(`notes is github, titles, claude or command, not "${notesMode}"`);
const skipMarker = input('skip-marker');
const instructions = input('instructions', DEFAULT_INSTRUCTIONS);
const apiKey = input('anthropic-api-key');
const model = input('model', DEFAULT_MODEL);
const command = input('notes-command');
if (notesMode === 'command' && !command) fail('notes command needs `notes-command`');
if (notesMode === 'claude' && !apiKey) console.log('::warning::notes claude without anthropic-api-key: the drafts get the titles list');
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
// A published release whose body holds the marker never shipped: the next notes start before it.
const skip = skipMarker ? releases.filter((r) => !r.draft && (r.body ?? '').includes(skipMarker)).map((r) => r.tag_name) : [];
const drafts = plan(tags, { now: new Date(), prefix, drafts: kinds, newMonth, ahead, skip });

/** The first lines of the commits on the target after `base`, newest first, skipping merge commits. */
async function subjects(base) {
  const commits = base
    ? (await all(`repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(target)}?per_page=100`, Infinity, (d) => d.commits)).reverse()
    : await all(`repos/${repo}/commits?sha=${encodeURIComponent(target)}&per_page=100`, MAX_SUBJECTS + 1);
  return commits.filter((c) => c.parents.length < 2).map((c) => c.commit.message.split('\n')[0]);
}

/** The description of a pull request without its HTML comments, cut short; empty when there is none. */
async function prBody(number) {
  if (!number) return '';
  try {
    const body = (await call('GET', `repos/${repo}/pulls/${number}`)).data.body ?? '';
    return body.replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, MAX_BODY);
  } catch {
    return '';
  }
}

/** Notes written by a model (notes claude or command) over the titles list, or that list when it cannot. */
async function modelNotes(draft, titles, list, existing) {
  const ai = notesMode === 'claude' ? [model, apiKey && 'key'] : [command];
  const digest = digestOf([notesMode, ...ai, instructions, ...titles, '--', ...draft.skipped]);
  const cached = cachedBody(existing?.body, digest);
  if (cached) return cached;
  if (!titles.length || (notesMode === 'claude' && !apiKey)) return list;
  try {
    const changes = await Promise.all(titles.slice(0, MAX_CHANGES).map(async (title) => ({ title, number: prNumber(title), body: await prBody(prNumber(title)) })));
    const release = { tag: draft.tag, kind: draft.kind, base: draft.base ?? null, skipped: draft.skipped, instructions, changes, list };
    const text =
      notesMode === 'claude'
        ? await askClaude({ apiKey, model, instructions, prompt: userPrompt({ ...release, base: draft.base }) })
        : await runCommand(command, release);
    return wrap(text, { list, base: draft.base, digest });
  } catch (error) {
    // A model that is down or refuses never blocks the drafts.
    console.log(`::warning::${draft.tag}: ${error.message}; using the titles list`);
    return list;
  }
}

async function notes(draft, existing) {
  const also = draft.skipped.length ? `\n\n_Includes the changes of ${draft.skipped.join(', ')}, which never shipped._` : '';
  if (notesMode === 'github') {
    const body = { tag_name: draft.tag, target_commitish: target, ...(draft.base && { previous_tag_name: draft.base }) };
    return (await call('POST', `repos/${repo}/releases/generate-notes`, body)).data.body + also;
  }
  const groups = parseGroups(input('groups', DEFAULT_GROUPS));
  const pattern = new RegExp(input('type-pattern', '^([a-z]+)(?:\\([^)]*\\))?!?:'));
  const titles = await subjects(draft.base);
  const list = titleNotes(titles, { base: draft.base, groups, pattern, max: MAX_SUBJECTS }) + also;
  return notesMode === 'titles' ? list : modelNotes(draft, titles, list, existing);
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
  const want = { tag_name: draft.tag, name: draft.tag, body: await notes(draft, existing), draft: true, prerelease: draft.prerelease };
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
