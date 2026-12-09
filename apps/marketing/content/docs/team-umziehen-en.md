---
title: Moving a team
description: "A team moves its knowledge into its own area Team/<team>: create the area, bring old learnings up to date, set rights per agent, use the gate and release, and check a revocation."
order: 7.5
draft: true
---

# Moving a team

This guide shows how a team moves with its existing knowledge into its own **team area**: `Team/<team>/` with an overview and templates, rights for its own team only, a preflight and a finish per task, and a release by reviewers. The examples run on a vault (a local folder) with the `bloommd-wiki` command line. The same steps exist for a cloud workspace with `--cloud <url> [--workspace <id>]` instead of the folder; there the rights are set on the "Manage agents" page. The basics are in [Let an agent file your notes](/docs/agent-wissen?lang=en) and [Optional command-line tools](/docs/command-line-tools?lang=en).

The example moves the teams `dev-team`, `ops` and `chief-of-staff`. `<vault>` stands for the folder of your vault.

## 1. Create the areas

One command per team creates the overview, the four templates decision, runbook, learning and minutes, and the file `index.md` with the reviewer list:

```bash
bloommd-wiki agent team init <vault> dev-team
bloommd-wiki agent team init <vault> ops --reviewer ops-reviewer
bloommd-wiki agent team init <vault> chief-of-staff --owner "team-lead"
```

The team name uses only `a-z`, `0-9` and `-`. Without `--owner` the owner is the team name. With `--reviewer <id>` you enter the reviewers in the `reviewers` list of `index.md`; the option can be repeated (`--reviewer ops-reviewer --reviewer max`), without it the file says `reviewers: []`. A second call changes nothing: existing maps, including an existing `index.md` (with or without `--reviewer`), are never overwritten, the output lists them as `übersprungen` (skipped).

A map made from a template gets `owner`, `template` and `review_by` automatically. The period is fixed per template: decision 365, runbook 180, learning 90 and minutes 365 days; override it per area with `review_by_tage` in the head of the overview.

## 2. Bring old learnings up to date

Existing learnings often have no `owner`, no `review_by` and no `template`. Three steps:

1. **Find them.** These maps have no owner:

   ```bash
   bloommd-wiki agent stale <vault> --ohne-owner
   ```

2. **Set owner and period.** The command `agent set` works in the area `Learnings`, so set the values before you move the file:

   ```bash
   bloommd-wiki agent set "Learnings/ops/Backup first.md" --owner ops --review-by 2027-03-01 --name Human --vault <vault>
   ```

3. **Move it and add `template`.** Move the file to `Team/ops/` and add `template: learning` to its head. Without `template`, `bloommd-wiki workspace lint <vault>` reports the error `team-map-without-template` for a team area (exit code 1). After that the run is clean (exit code 0).

You can extend a period later only with evidence (`--beleg <text>`).

## 3. Set rights per agent

Without a right of its own an agent has no access. Give each agent only the area of its team. Every agent gets its own key, shown once:

```bash
bloommd-wiki agent setup <vault> --agent ops --access kein --area Team/ops=write
bloommd-wiki agent setup <vault> --agent chief-of-staff --access kein --area Team/chief-of-staff=write
```

The agent receives the key in `BLOOMMD_AGENT_KEY`. `bloommd-wiki agent rights <vault>` shows the rights. The result:

- `ops` reads and writes in `Team/ops`. Every change has a change id and can be undone.
- In `Team/chief-of-staff`, `ops` finds nothing: a direct read answers like a map that does not exist, the search has no hit, the overview names neither title nor area, and writing and creating are refused.
- The same holds the other way round for `chief-of-staff` in `Team/ops`.

## 4. Gate and release

Before the work the agent fetches the released knowledge of its area, after the work it closes the task:

```bash
bloommd-wiki agent gate start <vault> --task T-101 --area Team/ops
# … work, create new learnings …
bloommd-wiki agent gate finish <vault> --task T-101
```

In MCP the tools are `bloommd_gate_start` and `bloommd_gate_finish`. `gate start` returns **released** maps only. If an agent asks for an area it has no right to, the command answers "kein Zugriff" (no access) with exit code 1. `gate finish` sets new or changed knowledge maps to `freigabe: zur-freigabe` (awaiting release).

Only **reviewers** may release. They are listed in `Team/ops/index.md`; `team init` created the file in step 1 with `--reviewer`. Also give the reviewers the right `write` in the area. The file looks like this:

```markdown
---
title: "index"
reviewers: [ops-reviewer]
---
```

`team init` never changes an existing `index.md`; to add another reviewer, edit the file itself.

```bash
bloommd-wiki agent freigabe liste <vault> --area Team/ops
bloommd-wiki agent freigabe freigeben <vault> "Team/ops/Backup first.md"
```

The author of a map never releases it (answer `selbstfreigabe`). Without a reviewer list only people release in the app. After that `gate start` returns the map, but only in its own area. More under "Release" in [Let an agent file your notes](/docs/agent-wissen?lang=en).

## 5. Check a revocation

You withdraw a right with the same command as when you set it. The key of the agent stays the same, the rights apply from the next call:

```bash
bloommd-wiki agent setup <vault> --agent ops --access kein --area Team/ops=kein
bloommd-wiki agent log <vault> --agent ops
```

The log shows allowed (`allowed`) and refused (`denied`) accesses with agent, area and action, but no map content, title or file name. A result that has already been delivered cannot be taken back this way.

## What this guide does not cover

- Cloud: the workspace owner sets rights under "Manage agents"; the server enforces them. The commands above apply there with `--cloud`.
- Moving a real team in operation is a rollout and not part of this guide. Check every step in a test vault first.
- Withdrawing rights during an open connection is not checked here; the vault path applies from the next call.
