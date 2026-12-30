---
title: OKF and LLM Wiki
description: Knowledge pages with inspectable provenance — the Wiki view, creating and checking a bundle, proposals and limits.
order: 5
---

# OKF and LLM Wiki

An OKF Wiki Bundle is a folder of Markdown files in the **Open Knowledge Format** (OKF v0.2). It is
not a database format or an export; the same files can be opened in Obsidian and committed to git.
Everything runs locally, without a model and without a network.

## Why it matters

AI-written documentation can sound authoritative while being difficult to verify. OKF records the
origin of every page:

- **Trust tier:** reviewed by a human, verification outdated (the text changed after the review), AI-generated and unreviewed, or unattributed.
- **Sources** with content hashes. If a source changes, the page is marked as drifted.
- **Lifecycle:** draft, stable, or deprecated, with an optional expiry date. If a page names its
  replacement in `superseded_by`, it shows “Replaced by …” with a link, and the list shows “replaced”.

## The Wiki view at a glance

![Real screenshot of the Wiki view with the example bundle: a header with pages, sources, verified, unverified and issues, the page list with search on the left, the page KI-generiert, ungeprüft with the generated badge on the right](/docs/okf-wiki-en.png)

- **Header:** the number of pages and sources, plus *verified*, *unverified*, *stale*, and the number
  of issues. If it says *provenance not verified*, the view has no source hashes to compare against,
  and only shows what the pages themselves state.
- **Three views:** *Pages* (list and page text), *Knowledge Map* (pages as nodes, links as edges), and
  *Log* (the bundle's log).
- **Search and filter:** Search covers title, path, tag, status, and content. **Only pages with
  problems** shows pages without a source, with a changed source, with findings, or with missing
  media; tags filter further.
- **Per page:** the path, the trust tier as a badge (*verified*, *generated*, *unattributed*), the
  status, the tags, and the citations. A source without a hash carries the note *without hash — drift cannot be detected*.

The Wiki view at `/wiki` is **off** by default. It only runs when the operator turns it on and provides
a bundle; otherwise it says "Wiki is not enabled here".

## Creating and checking a bundle

With the optional command-line tool `bloommd-wiki` (download and checksum:
[Command-line tools](/docs/command-line-tools?lang=en)):

1. Create the bundle: `bloommd-wiki init ./wiki "Project knowledge"`.
2. Put pages in the folder as Markdown files and add sources and trust details to the frontmatter
   at the top (example below).
3. Check the state: `bloommd-wiki status ./wiki` shows pages, sources, the number of reviewed,
   unreviewed, and unattributed pages, stale sources, and expired pages.
4. Findings in detail: `bloommd-wiki lint ./wiki`. The command exits with code 1 as soon as there
   are findings, which suits a CI check.
5. Compare source hashes: `status` and `lint` accept a `source-hashes.json` file or, with
   `--sources <folder>`, a folder with the source files. Without either, the comparison stays off. `--sources` is available
   since `cli-v0.4.5`.

The head of a reviewed page looks like this:

```yaml
---
type: concept
title: "Reviewed by a human"
status: stable
tags: [example]
sources:
  - id: source-1
    resource: "https://example.com/specification"
    contentHash: "sha256:aaaa1111"
    title: "The specification"
    retrievedAt: "2026-08-01"
verified:
  - by: "max"
    at: "2026-08-02T10:00:00Z"
---
```

A review only holds for the text that was reviewed. A `verified` entry may carry `content_hash`
(sha256 of the page text without frontmatter); once the newest entry no longer matches the text, the
page shows the badge "verification outdated" and `lint` reports `outdated-verification`. Entries
without `content_hash` hold until the page's `updated` field is newer than their `at`. A new review
makes the page verified again; the older entries stay as history.

A page with a `generated` entry (who, when) counts as AI-generated and unreviewed; a page with
neither `generated` nor `verified` counts as unattributed (`bloommd-wiki status` counts it that way).
"No source" is a different thing: the page cites no source (`sources`), and such pages show up under
**Only pages with problems**. The example above
mirrors part of the test bundle in the repository (`test-wiki/`), which the picture comes from.

## Previews are opt-in

A Wiki page does **not** load external images automatically. A preview requires a click and names
the server that will be contacted. Nothing leaves the page before that; otherwise merely reading a
page would reveal who is reading what. Broken references and missing files remain visible.

## AI proposals

An agent may **propose** changes but cannot write directly. Every proposal needs explicit approval,
and content hashes are checked again before applying it. A changed page causes the proposal to be
rejected instead of overwriting someone else's work. Locally, `bloommd-wiki` does this in three
steps: `bloommd-wiki propose` creates the proposal, `bloommd-wiki approve` records a named approval,
and `bloommd-wiki apply` writes it only after the hash check. Every proposed page must carry at
least one source: `sources:` in the frontmatter or, for learnings, `source:`. Without one, `propose`
and `apply` refuse with the page path and nothing is written. If a proposal also gives `sourceIds`,
each id must match a source of the page (`id` or `resource`). There is no exception; whether the
source file exists and its hash matches is checked by `lint`.

**Who may approve:** A bundle can set this in its `index.md`, in the frontmatter:
`reviewers: [ada, grace]` (a single name is also allowed). Names are trimmed and compared exactly.
`bloommd-wiki apply` then refuses any approval whose name is not on the list and writes nothing;
this holds for MCP and the web app too. With `bloommd-wiki approve <proposal.json> <name> --wiki <path>`
the name is checked at approval time, and a rejected name leaves the proposal file unchanged. The
output of `approve` says through `reviewerChecked` whether the name was checked. Without a list (or
without `--wiki`) it is **not** checked and any name is accepted. This is not authentication: whoever
runs the command chooses the name.

**Creating the list:** Open `index.md` in the bundle folder and add this to the frontmatter, between
the two `---` lines:

```yaml
reviewers:
  - ada
  - grace
```

While the list is missing, `bloommd-wiki lint` says so in a line on stderr starting with `Hinweis:`.
It is advice, not a finding: the output and the exit code stay the same.

`apply` does not write `verified`. Approving a proposal is not a review of the page; whoever
reviewed the page sets `verified` on it themselves. Download
and first steps are under [Optional command-line tools](/docs/command-line-tools?lang=en).

## What OKF does not do

- **It does not check truth.** OKF shows where a page comes from and whether its source changed.
  Whether a statement is right is still up to a person.
- **It has no built-in model.** The tools read, check, and report; pages are written by a person or by
  an agent you connect yourself, and that agent may only propose.
- **There are no hosted autonomous agents.** A proposal is never applied without a named approval.
- **Hash comparison needs a counterpart.** Without a hash file or a source folder, the view says
  *provenance not verified*; `status` does not monitor `http`/`https` sources itself.
- **The public Wiki view is not on everywhere.** It needs the operator to enable it (see above).
