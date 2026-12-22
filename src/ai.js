// Release notes written by a model. Two ways in: `notes: claude` calls the Claude API itself, `notes: command` runs any
// command (a script, a CLI for another model) that reads the changes as JSON on stdin and prints markdown. Either
// way the plain list stays folded underneath, and a digest in the body skips the call when nothing changed.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

export const DEFAULT_MODEL = 'claude-opus-5-6';
export const DEFAULT_INSTRUCTIONS = `You write the release notes of a GitHub release. You get the pull requests merged since the previous release: their titles and descriptions.

- Write markdown for the people who test and use the project, in the language of the titles.
- Start with a one or two sentence summary of the release, then bullet lists under headings such as "## New", "## Fixed" and "## Under the hood". Leave out empty ones. Changes people notice come first.
- One short, plain line per change, no hype, no emoji. Merge related pull requests, drop ones that cancel each other, and put dependency bumps on one line at most.
- End each line with its pull request numbers in brackets, like (#12) or (#12, #15).`;

const MARK = /<!-- ai-notes:([0-9a-f]{12}) -->/;

/** A short hash of everything that shapes the notes, so a draft is only rewritten when one of them changes. */
export function digestOf(parts) {
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 12);
}

/** The body of an existing draft when it was written from the same input, else undefined. */
export function cachedBody(body, digest) {
  return MARK.exec(body ?? '')?.[1] === digest ? body : undefined;
}

/** The model's text with the plain list folded under it and the digest that marks what it was written from. */
export function wrap(text, { list, base, digest }) {
  return `${text.trim()}\n\n<details>\n<summary>All changes since ${base ?? 'the start'}</summary>\n\n${list}\n\n</details>\n\n<!-- ai-notes:${digest} -->`;
}

/** The pull request number at the end of a squash-merge title, such as "fix: a thing (#12)". */
export const prNumber = (title) => Number(/\(#(\d+)\)\s*$/.exec(title)?.[1]) || undefined;

/**
 * What the model reads: the release, then every change with its description.
 * @param {{ tag: string, base?: string, changes: { title: string, body: string }[], skipped?: string[] }} release
 */
export function userPrompt({ tag, base, changes, skipped = [] }) {
  const head = `Release ${tag}, with the changes since ${base ?? 'the start of the project'}.`;
  const also = skipped.length ? `\nIt also holds the changes of ${skipped.join(', ')}, which never shipped.` : '';
  return [head + also, ...changes.map((c) => `\n### ${c.title}${c.body ? `\n\n${c.body}` : ''}`)].join('\n');
}

/**
 * Notes from the Claude API, as markdown. Raises when the call fails or returns no notes.
 * @param {{ apiKey: string, model: string, instructions: string, prompt: string }} request
 */
export async function askClaude({ apiKey, model, instructions, prompt }) {
  const url = `${(process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com').replace(/\/$/, '')}/v1/messages`;
  // On a safety refusal the newer models retry on a fallback model inside the same call.
  const fallback = /^claude-(opus|sonnet|fable)-5/.test(model);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      'content-type': 'application/json',
      ...(fallback && { 'anthropic-beta': 'server-side-fallback-2026-07-01' }),
    },
    body: JSON.stringify({
      model,
      max_tokens: 16000,
      system: instructions,
      messages: [{ role: 'user', content: prompt }],
      output_config: {
        format: {
          type: 'json_schema',
          schema: { type: 'object', properties: { markdown: { type: 'string' } }, required: ['markdown'], additionalProperties: false },
        },
      },
      ...(fallback && { fallbacks: 'default' }),
    }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) throw new Error(`Claude API: ${response.status} ${(await response.text()).slice(0, 500)}`);
  const message = await response.json();
  // Anything but a normal end (a refusal, a cut-off, output that missed the schema) may be incomplete.
  if (message.stop_reason !== 'end_turn') throw new Error(`Claude API stopped with ${message.stop_reason}`);
  const text = message.content?.filter((b) => b.type === 'text').at(-1)?.text;
  const markdown = text ? JSON.parse(text).markdown?.trim() : '';
  if (!markdown) throw new Error('Claude API returned no notes');
  return markdown;
}

/**
 * Notes from a command of your own: it gets the release as JSON on stdin and prints markdown. Raises on a non-zero
 * exit, empty output or after five minutes.
 * @param {string} command run with bash
 * @param {object} release written to its stdin
 */
export function runCommand(command, release) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', ['-c', command], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 300_000 });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`notes-command exited with ${code}`));
      if (!out.trim()) return reject(new Error('notes-command printed nothing'));
      resolve(out.trim());
    });
    // A command that exits without reading its input must not crash the action.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(release));
  });
}
