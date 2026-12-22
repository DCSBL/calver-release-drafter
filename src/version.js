// Calendar versions YYYY.M.N: the year, the month without a leading zero, and the month's counter. A prerelease adds
// `-<id>.N`, such as 2026.12.1-beta.2. Pure functions, no I/O.

/**
 * @typedef {{ tag: string, version: string, parts: [number, number, number], pre?: { id: string, n: number } }} Release
 */

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A parser for release tags with this prefix (such as `v`), or none. Any other tag gives undefined. */
export function tagParser(prefix = '') {
  // No leading zeros, so 2026.12.02 is not a release and the order stays unambiguous.
  const pattern = new RegExp(`^${escape(prefix)}([1-9]\\d{3})\\.([1-9]|1[0-2])\\.(0|[1-9]\\d*)(?:-([a-z]+)\\.([1-9]\\d*))?$`);
  /** @returns {Release | undefined} */
  return (tag) => {
    const m = pattern.exec(tag);
    if (!m) return undefined;
    const parts = /** @type {[number, number, number]} */ ([Number(m[1]), Number(m[2]), Number(m[3])]);
    const release = { tag, version: parts.join('.'), parts };
    return m[4] ? { ...release, pre: { id: m[4], n: Number(m[5]) } } : release;
  };
}

/** Sort order: by version, then prereleases before the final; prerelease ids alphabetically (alpha, beta, rc). */
export function compareReleases(a, b) {
  for (let i = 0; i < 3; i++) if (a.parts[i] !== b.parts[i]) return a.parts[i] - b.parts[i];
  if (!a.pre || !b.pre) return (a.pre ? 0 : 1) - (b.pre ? 0 : 1);
  return a.pre.id.localeCompare(b.pre.id) || a.pre.n - b.pre.n;
}

/**
 * The version in progress: the highest version that has no final yet, so a prerelease series keeps its number (also
 * into a new month); once its final is out, this month's counter plus one, or 1 in a new month.
 * @param {Release[]} releases
 * @param {Date} now
 */
export function nextVersion(releases, now) {
  const highest = [...releases].sort(compareReleases).at(-1);
  if (highest && !releases.some((r) => r.version === highest.version && !r.pre)) return highest.version;
  const [year, month, n] = highest?.parts ?? [0, 0, 0];
  const thisMonth = year === now.getUTCFullYear() && month === now.getUTCMonth() + 1;
  return `${now.getUTCFullYear()}.${now.getUTCMonth() + 1}.${thisMonth ? n + 1 : 1}`;
}

/**
 * The version in progress when a new month starts a new version: a series of this month without its final keeps its
 * version; otherwise this month's counter plus one, or 1. A series of an earlier month is left behind.
 * @param {Release[]} releases
 * @param {Date} now
 */
export function nextVersionThisMonth(releases, now) {
  const [year, month] = [now.getUTCFullYear(), now.getUTCMonth() + 1];
  const top = releases.filter((r) => r.parts[0] === year && r.parts[1] === month).sort(compareReleases).at(-1);
  if (!top) return `${year}.${month}.1`;
  if (!releases.some((r) => r.version === top.version && !r.pre)) return top.version;
  return `${year}.${month}.${top.parts[2] + 1}`;
}

/** What happens to a version in progress when a new month starts. */
export const NEW_MONTH = ['continue', 'move', 'final-only'];

/**
 * The drafts to keep, from lines such as `final`, `beta`, `rc: after beta` or `final: after prerelease`.
 * @returns {{ kind: string, when: string }[]}
 */
export function parseDrafts(text) {
  const drafts = text
    .split(/[\n,]/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = /^([a-z]+)\s*(?::\s*(always|after\s+[a-z]+))?$/.exec(line);
      if (!m) throw new Error(`drafts: "${line}" is not "kind" or "kind: always|after <id>", such as "rc: after beta"`);
      return { kind: m[1], when: (m[2] ?? 'always').replace(/\s+/, ' ') };
    });
  const kinds = drafts.map((d) => d.kind);
  if (new Set(kinds).size !== kinds.length) throw new Error('drafts: a kind is listed twice');
  return drafts;
}

/**
 * @typedef {{ kind: string, tag: string, prerelease: boolean, base?: string, skipped: string[], when: string, keep: boolean }} Draft
 * A draft of one kind: its tag, the tag its notes start from (undefined: the whole history), the skipped releases
 * after that base whose changes it also holds, and whether it should exist now (false: its `after` condition is not
 * met yet, so a draft of this kind is removed).
 */

/**
 * The drafts to keep. The final's notes start at the newest final, a prerelease's at the newest release of any kind.
 * `newMonth`: `continue` keeps an unfinished version into a new month, `move` moves every draft to the new month,
 * `final-only` moves the final there while the prereleases finish the old version. `ahead` (a version asked for by
 * hand, or a draft already moved there) is used when it is higher, to skip a version that shipped without its tag.
 * `skip` lists releases that never shipped: they count for the numbers, but notes start before them.
 * @param {string[]} tags every published tag
 * @param {{ now: Date, prefix?: string, drafts?: { kind: string, when: string }[], newMonth?: string, ahead?: string[], skip?: string[] }} options
 * @returns {Draft[]}
 */
export function plan(tags, { now, prefix = '', drafts = [{ kind: 'final', when: 'always' }], newMonth = 'continue', ahead = [], skip = [] }) {
  const parse = tagParser(prefix);
  const releases = [...new Set(tags)].map(parse).filter((r) => !!r).sort(compareReleases);
  const asRelease = (version) => /** @type {Release} */ (parse(prefix + version));
  const moved = ahead
    .map((v) => parse(v) ?? parse(prefix + v))
    .filter((r) => !!r)
    .map((r) => asRelease(r.version))
    // A version whose final is out is done, also when an old draft still names it.
    .filter((r) => !releases.some((x) => x.version === r.version && !x.pre))
    .sort(compareReleases)
    .at(-1);
  const pick = (version) => (moved && compareReleases(moved, asRelease(version)) > 0 ? moved.version : version);
  const kept = pick(nextVersion(releases, now));
  const fresh = pick(nextVersionThisMonth(releases, now));
  const finalVersion = newMonth === 'continue' ? kept : fresh;
  const preVersion = newMonth === 'move' ? fresh : kept;
  const series = releases.filter((r) => r.version === preVersion && r.pre);
  const met = (when) => when === 'always' || series.some((r) => when === 'after prerelease' || r.pre?.id === when.slice(6));
  // The newest release that may start the notes, and the skipped ones of the same sort after it.
  const since = (sort) => {
    const base = releases.filter((r) => sort(r) && !skip.includes(r.tag)).at(-1);
    const skipped = releases.filter((r) => sort(r) && skip.includes(r.tag) && (!base || compareReleases(r, base) > 0)).map((r) => r.tag);
    return { base: base?.tag, skipped };
  };
  return drafts.map(({ kind, when }) => {
    if (kind === 'final') return { kind, tag: prefix + finalVersion, prerelease: false, ...since((r) => !r.pre), when, keep: met(when) };
    const n = Math.max(0, ...series.filter((r) => r.pre?.id === kind).map((r) => r.pre?.n ?? 0)) + 1;
    return { kind, tag: `${prefix}${preVersion}-${kind}.${n}`, prerelease: true, ...since(() => true), when, keep: met(when) };
  });
}

/** The kind of a release tag: `final`, a prerelease id such as `beta`, or undefined for any other tag. */
export function kindOf(parse, tag) {
  const r = parse(tag);
  return r && (r.pre?.id ?? 'final');
}
