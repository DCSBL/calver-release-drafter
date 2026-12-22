// Release notes from commit subjects, grouped by a type read from each subject. For repositories that squash merge,
// where every commit on the branch is one pull request title.

/** Headings and the types under them, from lines such as `New: feat` or `Under the hood: refactor, test, docs`. */
export function parseGroups(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.lastIndexOf(':');
      if (at < 1) throw new Error(`groups: "${line}" is not "Heading: type, type"`);
      return { heading: line.slice(0, at).trim(), types: line.slice(at + 1).split(',').map((t) => t.trim()).filter(Boolean) };
    });
}

/**
 * Markdown notes, newest first: one `##` block per group that has changes, then `Other` for subjects whose type is in
 * no group. Past `max` subjects the rest are counted, not listed, so the body stays well under GitHub's limit.
 * @param {string[]} subjects
 * @param {{ base?: string, groups: { heading: string, types: string[] }[], pattern: RegExp, max?: number }} options
 */
export function titleNotes(subjects, { base, groups, pattern, max = 200 }) {
  if (!subjects.length) return `No changes ${base ? `since ${base}` : 'yet'}.`;
  const blocks = new Map([...groups.map((g) => [g.heading, []]), ['Other', []]]);
  for (const subject of subjects.slice(0, max)) {
    const type = pattern.exec(subject)?.[1] ?? '';
    blocks.get(groups.find((g) => g.types.includes(type))?.heading ?? 'Other').push(`- ${subject}`);
  }
  const out = [...blocks].filter(([, lines]) => lines.length).map(([heading, lines]) => `## ${heading}\n\n${lines.join('\n')}`);
  if (subjects.length > max) out.push(`_${subjects.length - max} older changes not listed._`);
  return out.join('\n\n');
}
