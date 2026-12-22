<div align="center">

# 📅 CalVer Release Drafter

**Your next release, already written. Numbered by the calendar.**

[![Checks](https://github.com/DCSBL/calver-release-drafter/actions/workflows/checks.yml/badge.svg)](https://github.com/DCSBL/calver-release-drafter/actions/workflows/checks.yml)
![CalVer](https://img.shields.io/badge/version-YYYY.M.N-7c3aed)
![Dependencies](https://img.shields.io/badge/dependencies-0-16a34a)
[![License: MIT](https://img.shields.io/badge/license-MIT-0ea5e9)](LICENSE)

</div>

Every merge to `main` updates a draft release named after the calendar: `2026.12.3` is the third release of December
2026. Want betas? It keeps `2026.12.3-beta.2` ready next to it. Publishing a draft is the release; the next drafts show
up right after. 🚀

```
2026.12.1 ── 2026.12.2-beta.1 ── 2026.12.2-beta.2 ── 2026.12.2 ── 2027.1.1-beta.1 ── 2027.1.1
   final         beta                beta            final          new month 🎉       final
```

## ✨ Why

- 🗓️ **CalVer out of the box.** [Release Drafter](https://github.com/release-drafter/release-drafter) only counts in
  SemVer; with CalVer you work out the number yourself and pass it in. This does the calendar for you.
- 🧪 **Alpha, beta, rc: pick any.** One draft per kind, each with its own number, turned on with one line.
- ⏱️ **You say when.** An rc only once a beta is out, a final only once something was tested.
- 🌙 **Month change, your rules.** Keep finishing December's version in January, or move on.
- 🪶 **Tiny.** One Node file, zero dependencies, no checkout, done in seconds.

## 🚀 Quick start

```yaml
# .github/workflows/release-drafts.yml
name: Release drafts

on:
  push:
    branches: [main]
  release:
    types: [published] # the next drafts appear as soon as you publish one

concurrency:
  group: release-drafts
  cancel-in-progress: false # never two runs writing at once

permissions:
  contents: write

jobs:
  drafts:
    name: Update the draft releases
    runs-on: ubuntu-latest
    steps:
      - name: Update the draft releases
        uses: DCSBL/calver-release-drafter@<commit sha> # <release>
        with:
          drafts: final, beta
```

That's it. Merge something and look at your releases.

## 🔢 How the number is chosen

| Situation | Next final | Why |
| --- | --- | --- |
| Nothing released yet | `2026.12.1` | First of the month starts at 1 |
| Newest final `2026.12.9` | `2026.12.10` | Counts by number, not by text |
| `2026.12.4-beta.2` out, no final yet | `2026.12.4` | A series keeps its version until its final |
| Newest final `2026.12.4`, now January | `2027.1.1` | New month, back to 1 |

Only real release tags count: `2026.12.01`, `v1.2.3` or `nightly` are ignored. Published releases and tags count,
drafts do not. Prereleases sort `alpha` < `beta` < `rc` < final.

## 🧪 Prereleases: which, and when

`drafts` lists what to keep, one per line or comma. `final` is the release itself; anything else is a prerelease id.

```yaml
drafts: final                   # finals only: every release goes live
drafts: final, beta             # a beta draft next to the final
drafts: |
  alpha
  beta
  rc: after beta                # an rc draft only once a beta of this version is out
  final: after prerelease       # no final draft before something was tested
```

A kind whose `after` is not met has no draft. A draft that was there (say an rc from the previous version) is removed
until the condition is met again.

## 🌙 The first of the month

What happens to `2026.12.5-beta.2` when you wake up on 1 January without a final? You choose with `new-month`:

| `new-month` | Final draft | Beta draft | Good for |
| --- | --- | --- | --- |
| `continue` (default) | `2026.12.5` | `2026.12.5-beta.3` | A version is what you tested: finish it, whatever the date |
| `move` | `2027.1.1` | `2027.1.1-beta.1` | The number always says when it shipped |
| `final-only` | `2027.1.1` | `2026.12.5-beta.3` | Testers stay on their series; what ships gets this month's number |

Once the new month has a release of its own, every mode follows it.

## 📝 Notes

| `notes` | What you get |
| --- | --- |
| `github` (default) | GitHub's generated notes: merged pull requests with links and authors, grouped by `.github/release.yml` if you have one |
| `titles` | The commit subjects on the branch, grouped by the type in each subject. Made for squash merging |

The final's notes start at the previous final; a prerelease's at the previous release of any kind.

`titles` reads [Conventional Commits](https://www.conventionalcommits.org) by default. Titles like
`server(fix): reject expired invites`, with the type in brackets? Tell it where the type is:

```yaml
        with:
          notes: titles
          type-pattern: '^[a-z0-9-]+\(([a-z0-9-]+)\):'
          groups: |
            ✨ New: feat
            🐛 Fixed: fix
            🎨 Design: design
            🧰 Under the hood: refactor, test, docs, chore
```

## 🎛️ All inputs

| Input | Default | What it does |
| --- | --- | --- |
| `drafts` | `final` | Kinds to keep, with an optional `: after <id>` or `: after prerelease` |
| `new-month` | `continue` | `continue`, `move` or `final-only`, see above |
| `notes` | `github` | `github` or `titles` |
| `groups` | New, Fixed, Faster, Under the hood | For `titles`: one `Heading: type, type` per line; the rest goes under Other |
| `type-pattern` | Conventional Commits | For `titles`: a regular expression whose first group is the type |
| `tag-prefix` | empty | Put before every version, such as `v`. Only tags with this prefix count |
| `version` | empty | Move the drafts to this version when it is higher, to skip one that shipped without its tag |
| `target` | default branch | The branch the drafts point at |
| `dry-run` | `false` | Print what would change, write nothing |
| `token` | `github.token` | Needs contents write |

Skipping a version by hand? Add it as a `workflow_dispatch` input and pass `version: ${{ inputs.version }}`. A draft
that is ahead of the tags keeps its version on later runs.

## 📤 Outputs

| Output | Example |
| --- | --- |
| `final`, `final-base` | `2026.12.3`, `2026.12.2` |
| `<id>`, `<id>-base` per prerelease | `beta` = `2026.12.3-beta.1` |
| `drafts` | `[{"kind":"beta","tag":"2026.12.3-beta.1","base":"2026.12.2"}]` |

## 🛡️ What it touches

Only draft releases whose tag is a release tag of a kind you listed. A draft with a stale tag, like last month's, is
renamed rather than duplicated. Drafts create no tag; publishing one does. Everything else stays yours.

## 🛠️ Develop

```sh
npm test
```

Node's own test runner, with a small fake of GitHub's API on localhost. No network, no dependencies.

## 📄 License

[MIT](LICENSE)
