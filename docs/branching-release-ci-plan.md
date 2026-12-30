# Plan: branches, releases and CI

- **Status:** in progress. Steps 1 to 4 are done. Step 5 is too, except that **Release label** isn't a required check yet. The rest is as proposed.
- **Date:** 2026-12-29
- **Based on:** `main` at `f0d54c7`, the unmerged branch `plan/01-api-in-docker` at `03e4d47`, and DreamEngine's `main` at `7bcf000`

**Goal:** every change reaches `main` through a small pull request with green checks. Every merge that matters to someone running the platform produces a numbered beta by itself. A stable release is one click on a beta that passed the full checks.

**In short:**

- **Branches:** trunk-based, as in DreamEngine. One long-lived branch, `main`, with short-lived branches squash-merged into it.
- **Versions:** one version for the whole platform: API, dashboard, agent and Helm chart. Blueprints keep their own.
- **Releases:** a `release:` label on each pull request decides the number. Betas are automatic, and stables are promoted by hand from the same image digests.
- **CI:** quick checks block a merge. Slow ones run at night and block a stable release.
- **First job:** make CI green. No CI run in this repository has ever passed.

## Contents

1. [Words used here](#1-words-used-here)
2. [Where the project is today](#2-where-the-project-is-today)
3. [What DreamEngine does, and what to take from it](#3-what-dreamengine-does-and-what-to-take-from-it)
4. [The branching model](#4-the-branching-model)
5. [Versions and releases](#5-versions-and-releases)
6. [Rollback](#6-rollback)
7. [CI](#7-ci)
8. [Decisions](#8-decisions)
9. [Rollout](#9-rollout)
10. [Questions for you](#10-questions-for-you)
11. [What was checked, and what wasn't](#11-what-was-checked-and-what-wasnt)

## 1. Words used here

| Word | Meaning |
|---|---|
| Beta | A pre-release made from one merge, such as `0.2.0-beta.3` |
| Stable | A release for people to use, such as `0.2.0` |
| Promote | Give a beta's images the stable version's name, without building them again |
| Line | The `major.minor` that `main` is working towards, such as 0.2 |
| Digest | An image's checksum. Two tags with one digest are the same image. |
| Ruleset | GitHub's branch and tag protection |

## 2. Where the project is today

Read from the repository and from GitHub on 2026-12-29.

| Part | Today | Gap or risk |
|---|---|---|
| CI result | `ci.yml` has run 5 times, all on 2026-11-18 (local time), all on `main`. **All 5 failed.** | CI can't be a required check until it passes |
| CI jobs | Lint, types, unit tests and build on Linux; types and unit tests on Windows; integration tests on Linux | They run on pushes to `main` and on pull requests, so a branch without a pull request is never tested |
| Pull requests | None, ever. All 34 commits on `main` were pushed directly. | No review point, and no place to record what kind of change it was |
| Protection of `main` | The ruleset **Main Branch Rules**, made on 2026-11-23, after the last commit. It requires a pull request with 0 approvals, blocks force pushes and deletion, and nobody can bypass it. | No check is required, and merge, squash and rebase are all allowed |
| Tags and releases | None | Nothing to go back to, and nobody can say which version they run |
| Versions | `0.0.0` in every `package.json` except the agent's, which is `0.1.5`, as in `charts/dreamdevops-agent/Chart.yaml` | The agent's two versions are raised together by hand, and nothing checks it |
| API image | None on `main`. `plan/01-api-in-docker` adds one with a `runtime` target. | That target **can't run the migrations** (see below) |
| Dashboard image | None | `npm run build` makes static files, and nothing serves them outside `ng serve` |
| Agent and chart | `apps/agent/scripts/publish-local.ts` publishes them to the local Forgejo only | Nothing publishes them publicly |
| Slow tests | The browser test and the blueprint scaffold test are run by hand | Nothing records whether they passed for a commit |
| Actions | Named by tag (`actions/checkout@v4`) | A tag can be moved to other code |

### Why CI fails

- **All 5 runs** fail the same integration test, in `apps/api/test/builds/registry.integration.test.ts`: `open /keys/cosign.pub: permission denied`. The test puts the key in a folder made with `mkdtempSync`, which only its owner may open on Linux, and mounts it into the Cosign container. The likely cause is that this container runs as another user. Docker Desktop is probably more lenient, which would explain why it passes on a PC. The cause is not proven; step 1 proves it.
- **2 of the 5 runs** also failed the coverage thresholds. The newest run passes them.

So in the newest run one test out of 290 in that suite stands between the project and a green CI.

### Three risks to settle before the first release

1. **The default agent chart is in a namespace that isn't yours.** `apps/api/src/config/app-config.ts` sets `DEFAULT_AGENT_CHART` to `oci://ghcr.io/dreamdevops/charts/dreamdevops-agent`. The GitHub organization `dreamdevops` has existed since 2019, and you confirmed that you don't control it. The dashboard's connect command uses this address when `AGENT_CHART` isn't set. Whoever controls that organization could publish a chart there, and people would install it into their clusters. **Decided:** use your account's own namespace, `ghcr.io/jarts301`. Step 1a makes the change.
2. **The `runtime` image has no migrations.** Its Dockerfile copies `apps/api/dist` and `packages/shared-kernel/dist`. The SQL files are in `apps/api/src/*/migrations` and `packages/shared-kernel/migrations`, where `migrateApi` and `migrateSharedKernel` look for them. A released image could start, but nobody could create or update its database from it.
3. **Two green pull requests can break `main` together.** Migrations are numbered once across all contexts. Two branches can each add an `0035_...sql` file with different names: Git sees no conflict, both pass, and the architecture test fails only after the second merge.

### The existing branches

| Branch | State | Proposal |
|---|---|---|
| `integration` | Fully in `main` | Delete |
| `architecture-boundaries` (local only) | Same commit as `main` | Delete |
| `application-flow` | One commit on top of `main`: shared statuses for the dashboard, 8 files | Open a pull request, or drop it |
| `t1features` | One commit from 2026-11-05 that isn't in `main`, 25 commits behind | Tag `archive/t1features`, then delete |
| `t2features` | 12 commits that aren't in `main`, 20 commits behind | Tag `archive/t2features`, then delete |
| `plan/01-api-in-docker` (local only) | One commit on top of `main` | First pull request once CI is green |

Two commits on `main` are called "WIP mix branches" and "WIP mixing new branches changes", so much of `t1features` and `t2features` was probably copied into `main` by hand. Git can't confirm that, which is why the proposal keeps a tag of each.

## 3. What DreamEngine does, and what to take from it

DreamEngine releases a C++ SDK. Its plan is `docs/release-plan.md`, and its decisions are ADRs 0048, 0110, 0140, 0145 and 0153. The process is in daily use: 13 stables and 6 current betas were on its Releases page on 2026-12-29.

| Part | What it does there, and why | Here | Reason |
|---|---|---|---|
| Trunk-based, squash only | One commit and one release-notes line per pull request. It rejected GitFlow because `develop` doubles every merge for one maintainer. | **Adopt** | Also one maintainer here. See [decision 1](#8-decisions). |
| A `release:` label on each pull request | `breaking`, `feature`, `fix` or `none`, required by a check. Titles stay plain sentences, and a label can be corrected later. | **Adopt** | Commit titles here are plain sentences too |
| A beta from every merge | Betas are numbered from tags, and no workflow commits to `main` | **Adopt** | It needs no token that can bypass protection |
| The version line in a file | `CMakeLists.txt` holds the next line, and a breaking change raises it | **Adapt** | Use the root `package.json` |
| Promote by hand | Renames the beta's own files, so what was checked is what ships | **Adapt** | Images are re-tagged by digest. The Helm chart must be repackaged, because its version is inside it. |
| Delete betas after promotion | Keeps the Releases page short | **Adapt** | Delete the GitHub releases and Git tags, but **not** the images. A stable and its beta share a digest, so deleting that package version would delete the stable. |
| Tag prefix `engine-v` | Games use `v`, so the engine needed another | **Leave out** | One product here, so `v0.2.0` |
| "CI passed" summary job | The ruleset requires one name, so jobs can be renamed freely | **Adopt** | GitHub leaves a required check pending when path filters skip its whole workflow, but a job skipped by `if` counts as passed |
| Skip builds for Markdown changes | Any `.md` file counts as documentation | **Adapt** | 44 Markdown files here are part of published, checksummed blueprint versions. Those must be tested. |
| Full checks at night, required to promote | Its pull request CI took about 36 minutes, so slow checks moved to the night | **Adopt the idea** | CI here takes about 4 minutes, but the browser and scaffold tests are slow |
| Branch needn't be up to date to merge | Reasonable when CI is that long | **Change** | CI is short here, and the migration risk above is real. Require it. |
| Actions named by commit, workflows checked by actionlint and zizmor | A moved tag can't run other code | **Adopt** | The release job will be able to publish packages |
| `SHA256SUMS`, provenance attestation, CycloneDX library list | Anyone can check where a file came from and what is in it | **Adapt** | Attestations go on image digests. Syft makes the SBOM, as in `pipelines/build.yaml`. |
| Python release tools with tests | Python is already used for its tools | **Adapt** | TypeScript, run directly by Node 24, as this repository's scripts are |
| Second ruleset: outside pull requests need the owner's approval | The owner ticks a bypass box on every merge | **Leave out for now** | `jarts301` is the only collaborator, so nobody else can merge. Add it with the second person who can write. |
| Cache trimming workflow | Its C++ caches passed GitHub's 10 GB limit | **Leave out for now** | npm's cache is about 118 MB on Linux and 91 MB on Windows. Look again once image layers are cached. |
| Release branches only when needed | `release/0.3` exists only if an old line needs a fix | **Adopt** | See [hotfixes](#hotfixes) |
| `never-merge-offline-web.yml` | Guards one special branch | **Leave out** | No such branch here |

Two lessons it paid for are worth copying as they are:

- **Read labels when the check runs, not from the event.** Opening a pull request with a label sends two events. DreamEngine's check asks GitHub for the current labels, and never cancels a run, because a cancelled run once blocked a pull request.
- **Give every merge its own CI run.** `ci.yml` here cancels the older run on the same branch, so with two quick merges the first commit may never get a result. That matters once a release depends on it.

One limit comes along with the model: GitHub refuses to let a workflow's own token tag a commit whose workflow files differ from the default branch's. DreamEngine's Promote then stops and prints the `git push` for the owner to run. Do the same here.

## 4. The branching model

```mermaid
flowchart LR
  work["feature/, fix/, docs/, plan/NN-"] -->|"pull request, squash"| main
  main -->|"every merge, unless release: none"| beta["v0.2.0-beta.N"]
  beta -->|"Promote, by hand"| stable["v0.2.0"]
  stable -.->|"only for an old line"| rel["release/0.2"]
  main -.->|"cherry-pick, by pull request"| rel
```

| Branch | Lives | Rule |
|---|---|---|
| `main` | Always | Always releasable. Changed only by pull request. |
| Work branches | Aim for a few days at most | One per pull request, deleted after the merge |
| `release/x.y` | Only while an old line is supported | Made only when that line needs a fix after `main` has moved to the next, or when a release needs time to settle |

**Names:** `feature/`, `fix/` and `docs/` are suggestions, not checked. `plan/NN-short-name`, from the development plan, fits as it is: each of its tasks becomes one pull request, or several when it is large.

**Merge method:** squash only, with the pull request's title as the commit's subject. GitHub's current setting uses the commit's own title when a pull request has one commit, so it must be changed to always use the pull request's.

### Rules on GitHub

| Ruleset | Applies to | Rules |
|---|---|---|
| Main Branch Rules (exists, to be changed) | `main` and `release/**` | Pull request required, 0 approvals, squash only, no force push, no deletion. Required checks: **CI passed** and **Release label**. The branch must be up to date. |
| Stable tags (new) | `v*`, except `v*-beta.*` | Can't be moved or deleted, except by the repository's admin |

- **0 approvals** because GitHub doesn't let authors approve their own pull requests. Requiring one would block the only maintainer.
- **CODEOWNERS** stays as information. Turn on required owner reviews when a second person can write.
- **Up to date before merging** costs one more CI run when two pull requests are open. A merge queue would do this automatically, but GitHub offers it only for repositories owned by an organization.

### Hotfixes

- **The usual case:** fix it on `main` by pull request, then promote the beta that merge makes. There is no separate hotfix branch.
- **`main` holds something that isn't ready:** start `release/0.2` from the tag `v0.2.0`. Land the fix on `main` first, then cherry-pick it into `release/0.2` by pull request. Its merges make `0.2.1-beta.N`, promoted in the same way.
- **Migrations in a hotfix:** avoid them. `node-pg-migrate` refuses to run when a migration it hasn't applied sorts before one it has. If `release/0.2` ships `0036` while `main` also holds an earlier `0035`, every database that took the hotfix fails to upgrade. A hotfix may only bring the next migrations in `main`'s order, unchanged.

## 5. Versions and releases

### What is released

| Item | Released as | Version |
|---|---|---|
| API | `ghcr.io/jarts301/dreamdevops-api`, the `runtime` target, with its migrations added | Platform |
| Dashboard | `ghcr.io/jarts301/dreamdevops-dashboard`, new: nginx serving the built files and passing `/api` to the API | Platform |
| Agent | `ghcr.io/jarts301/dreamdevops-agent` | Platform |
| Agent chart | `oci://ghcr.io/jarts301/charts/dreamdevops-agent` | Platform, for both `version` and `appVersion` |
| Webhooks service, later | `ghcr.io/jarts301/dreamdevops-webhooks`, from the `webhooks` target that task 8 of the development plan adds | Platform |
| Blueprints | Inside the API image, as its Dockerfile already does | **Their own**, in `blueprints/published.json` |
| `packages/*` | Not published. All are private workspaces. | None |

The image names are proposals. The chart sits under `charts/` so it can't share an address with the agent's image, as `publish-local.ts` already does.

A release makes the platform installable, not ready for production. The README's warning stays until you decide otherwise.

**Why one version:**

- The API and the dashboard share the types in `packages/contracts`, so they are built and tested as a pair.
- The Webhooks service will share the event contracts with the API in the same way.
- The agent could have its own version, since agents update on their own schedule. One version still wins: "agent 0.3.1 with platform 0.3.1" needs no compatibility table. The cost is that an unchanged agent gets new numbers.
- Blueprints stay apart because applications record the version they started from, and published versions never change. A new blueprint version is a `release: feature` or `release: fix` of the platform that carries it.

### How the number is decided

Each pull request carries exactly one label:

| Label | Use it when | While 0.x |
|---|---|---|
| `release: breaking` | Someone running the platform must act: a setting is removed or newly required, an HTTP route or agent message stops working, or an upgrade needs manual steps | Raise the line in the root `package.json`: 0.2.0 → 0.3.0 |
| `release: feature` | New, and breaks nothing | Next patch |
| `release: fix` | A fix | Next patch |
| `release: none` | Docs, CI, tests or refactoring that changes nothing for them | No release |

- **The line:** the root `package.json` goes from `0.0.0` to `0.2.0`. It means "the next stable is in 0.2". The patch and beta numbers come from the Git tags.
- **Why 0.2.0 and not 0.1.0:** the agent and its chart are already at `0.1.5`. Starting at 0.1.0 would send them backwards.
- **Other `package.json` files** stay as they are. The release writes the version into its own checkout before building, so nothing is committed.
- **`release: breaking`** also needs an **Upgrading** section in the pull request, as in DreamEngine.
- **1.0** is your decision, when the platform is ready for production. Under DreamEngine's rules a feature then raises the minor version. Its tool refuses 1.0 until that is written, and this one should too.

### What each merge does

`release.yml` runs on every push to `main` and `release/**`:

1. It runs the same checks as a pull request, by calling `ci.yml`.
2. It reads the labels of every pull request merged since the last tag. The strongest one counts. If all are `release: none`, it stops.
3. It works out the version, such as `0.2.0-beta.3`.
4. It builds the images and the chart, scans them with Trivy, and makes an SBOM with Syft.
5. It pushes them, and attests each digest: which workflow and commit built it, and its SBOM.
6. **Last,** it tags the commit and publishes a GitHub pre-release with notes, `SHA256SUMS`, the SBOMs, and `release.json`, which lists every image with its digest.

A failure before step 6 leaves no Git tag and no release. Images pushed in step 5 may remain, unused, and the next run of the same number overwrites their tags. Started by hand, the workflow is a dry run that pushes nothing.

### Promoting a beta to stable

`promote.yml` is started from the Actions tab with a beta's tag:

1. It checks that the beta's commit passed the [full checks](#what-runs-when). If not, it stops and prints the command that runs them.
2. It gives the same digests the stable tag, `0.2.0`. Nothing is rebuilt, so the attestations still apply.
3. It repackages the chart as `0.2.0`, pointing at the image tag `0.2.0`, and attests it. The chart is the only file made at this point.
4. It pushes the Git tag and publishes the release as **Latest**, with notes since the previous stable.
5. It deletes that number's beta releases and Git tags, and keeps the images.

The promoted images still report the beta's version inside, such as in the agent version the dashboard shows. DreamEngine accepts the same: it names the exact build that was tested.

**No `latest` image tag.** People should choose a version, and `latest` makes it unclear what is running.

### Signing

Use GitHub's build attestations, as DreamEngine does. They need no key to store, renew or lose. `gh attestation verify` checks them.

Task 12 of the development plan asks for something different: a signature checked with a **public key**, by the platform's own rules. This plan doesn't replace that. Task 12 can add a Cosign signature to the same digest, and its decision record says who holds the key.

### Release notes

GitHub writes them from the pull request titles, sorted by label through `.github/release.yml`. There is no `CHANGELOG.md`, because a workflow would have to commit it to `main`.

## 6. Rollback

**Code goes back easily; data doesn't.** Going back means deploying the previous stable's digests, listed in its `release.json`. Whether that works depends on what the newer version did to the database and its queues.

| What changed | Can the previous version run again? | Rule |
|---|---|---|
| Code only | Yes | |
| Migration that only adds | Yes, if new columns are optional or have defaults | Preferred |
| Migration that removes, renames or tightens | **No** | Do it in two releases (below) |
| New optional field in an event | Yes: consumers accept fields they don't know | `packages/contracts/README.md` |
| New event version | Only if the older version already subscribes to it | Release the consumer first, and the publisher in a later release |
| HTTP answers | Yes, if fields were only added | Deploy the API before the dashboard, and go back in the opposite order |
| Agent messages | Yes, if fields were only added | The API must keep understanding older agents |
| Blueprints | An application may have started from a version the older API doesn't have | Fix with a new version rather than going back |

**Removing something takes two releases.** The first stops using it and leaves it in place. The second removes it. Then each release can go back one step. The repository has an example of what to avoid: `0033` and `0034` move login sessions to a new schema and drop the old table and functions, both in commit `155089d`. An API from before that commit can't keep sessions in the new database.

**Never run "down" migrations on real data.** All 37 migration files have a down section, but `migrateApi` and `migrateSharedKernel` only go up. A down section that recreates a dropped table brings it back empty.

**When going back isn't possible,** fix forward: merge the fix and promote its beta. The last resort is restoring the backup made before the upgrade, which loses everything written since.

**How this is checked:**

- The pull request template gets a **Rollback** section. The **Release label** check requires it when a migration is added: "can the previous stable run on this database?"
- The **upgrade test**, part of the full checks, applies the new migrations and then runs the previous stable's integration tests against them. A failure is allowed only when the pull request said so, and the release notes repeat it.
- CI fails a pull request that edits or deletes a migration already in a release. `ARCHITECTURE.md` says applied migrations never change, but nothing checks it.

## 7. CI

### Times today

From the 5 runs on GitHub. The Windows job was in 4 of them.

| Job | Time | Where it goes |
|---|---|---|
| Lint, types, unit tests and build | 69–83 s in the 3 runs that finished it | `npm ci`, 25–31 s |
| Types and unit tests on Windows | 180–253 s | **`npm ci`, 124–187 s**. Types and tests take 32–44 s. |
| Integration tests | 222–250 s | The tests, 169–200 s |

The whole run takes about 4 minutes, since the jobs run side by side. The Windows install is slow even when npm's cache is found: 124 s with it, 187 s without.

### What runs when

| Check | Pull request | Merge | Night | Blocks |
|---|---|---|---|---|
| Lint, types, unit tests with coverage, build | Always* | Yes | | Merge |
| Types and unit tests on Windows | Always* | Yes | | Merge |
| Integration tests | Always* | Yes | | Merge |
| Workflow checks: actionlint, zizmor | When `.github/` changes | Yes | | Merge |
| Release tool tests, released migrations unchanged | Always | Yes | | Merge |
| Agent and chart versions match, `helm lint` and `helm template` | When `apps/agent/` or `charts/` changes | Yes | | Merge |
| Image builds | When an app, a package, a Dockerfile, `blueprints/`, `pipelines/` or the lockfile changes | Built by the release | | Merge |
| Scaffold test, for new blueprint versions only | When `blueprints/` changes | | | Merge |
| Scaffold test, the newest version of all 18 blueprints | | | Yes | Promote |
| Scaffold test, all 42 versions | | | Weekly | Nothing: it reports |
| Browser test | | | Yes | Promote |
| Upgrade test | When a migration is added | | Yes | Promote |

\* Skipped when only documentation changed: Markdown files **outside** `blueprints/`.

- **Why the three main jobs always run:** the contexts share contracts and a kernel, and the total is 4 minutes. Choosing tests by context would save little and could miss something. Look again when contexts become packages, which `ARCHITECTURE.md` names as the point where CI can test only what changed.
- **Why changed blueprints block:** a published version can never be edited, so a mistake found after publishing needs a new version.
- **Why the browser test starts at night:** it needs the whole local stack, whose runner is itself Docker inside Docker, on a machine with 4 CPUs, 16 GB of memory and 14 GB of disk. Whether that fits is **unknown** until step 10 tries it. If it proves quick and steady, move it to pull requests.
- **The full checks** are a workflow of their own, `full-checks.yml`. A night when `main` hasn't changed since they passed is skipped. GitHub turns schedules off after 60 days without activity, as DreamEngine's `ci.yml` notes.

### Speed

| Change | Expected effect | How to check |
|---|---|---|
| Cache `node_modules` on Windows, by lockfile hash | Unknown. It replaces the install with unpacking one archive, which may also be slow on Windows. | Compare 5 runs before and after. Keep it only if the median drops by more than 60 s. |
| Image layer cache (`type=gha`) | Fewer rebuilt layers | Time of the image job |
| Scaffold test split by blueprint, with Vitest's `-t` filter | The night takes as long as the slowest blueprint, plus waiting for machines | Time of the full checks |

**Targets, which are estimates:** a pull request under 6 minutes, and a beta within 15 minutes of its merge.

To measure, list recent runs with their start and end:

```powershell
gh run list -R jarts301/DreamDevOps -w ci.yml --limit 20 --json conclusion,event,startedAt,updatedAt
```

Jobs and steps are under `gh api repos/jarts301/DreamDevOps/actions/runs/<run id>/jobs`.

**Cost:** none expected. The repository is public, so GitHub's standard machines and public packages are free. GitHub says it would give a month's notice before charging for container storage.

### Safety

- Each action is named by its commit, and Dependabot updates them monthly. Its npm updates must leave `blueprints/` alone, because published versions can't change.
- Each workflow starts with read-only rights. Only the publishing jobs get `packages: write`, `id-token: write`, `attestations: write` and `contents: write`.
- `pull_request_target` isn't used, so code from forks never runs with write access.
- **No secret has to be added.** The workflow's own token can publish to the packages of its repository.
- Secret scanning and push protection are already on. Dependabot security updates and private vulnerability reporting are off. The README asks people to report problems privately, so turn on the second.

## 8. Decisions

When a step lands, record its decision in `docs/decisions/`, in the format of `0001-run-the-api-in-docker.md` on the plan branch. Take the next free number at merge time, since the development plan adds records too.

### 1. Trunk-based, not Git Flow

| Option | For | Against |
|---|---|---|
| **Trunk-based, squash** (chosen) | One merge per change. Betas come from what was merged. The same habits as DreamEngine. | `main` must stay releasable, so unfinished work needs small steps or a switch |
| Git Flow, as the platform gives its users | You would use what you sell. Releases get a quiet branch to settle on. | Two long-lived branches, release branches, and a merge back after each release |
| Commit straight to `main`, as until now | Nothing to learn | No check before a change lands. All 5 CI runs were red, and it didn't stop anything. |

The platform's Git Flow serves a different situation:

- **People:** it needs a Tech Lead to approve someone else's pull request. Here one person does both.
- **Purpose:** its `release/*` branches produce release candidates to test. Betas from `main` already do that.
- **Tooling:** Forgejo and the platform automate the branch, the tags and the merge back into `develop`. On GitHub that automation would have to be written again.

The strongest argument for Git Flow is using your own product. Its integration tests and demo applications already exercise it without slowing this repository down.

**Look at this decision again when** one of these happens:

- Several people keep merging while a release needs time to settle.
- Two or more old versions need fixes at the same time.
- The platform hosts its own repository.

Until then, cut a `release/x.y` branch when one release needs time to settle. That gives most of what Git Flow offers without a permanent `develop`.

### 2. One platform version

Turned down: **a version per part**, which needs a compatibility table and a label per part on every pull request; and **the agent apart from the rest**, which is the best alternative. Choose it later if agents are rarely updated and unchanged releases annoy operators.

### 3. Labels, not commit prefixes or changesets

Turned down: **Conventional Commits**, because a wrong prefix is hard to fix after the merge, and titles here are sentences; and **changesets**, which add a file to every pull request and suit published npm packages, which this repository doesn't have.

### 4. A beta from every merge, a stable by hand

Turned down: **every merge is stable**, because the browser and scaffold tests don't run before a merge; and **releases only by hand**, because the release process would run rarely and break unnoticed.

The cost is many images nobody uses. Public packages are free, and `release: none` keeps the number down.

### 5. Promote the same digests

Turned down: **rebuilding from the tag**. A second build can differ from the tested one: for example, the Dockerfile runs `apk add docker-cli` without a version.

### 6. GitHub's registry

Turned down: **Docker Hub**, which needs another account and a stored token; and **the platform's own Forgejo**, which runs only on your machine.

### 7. Migrations inside the API image, run as a separate command

Turned down: **migrating when the API starts**, because every API process would then hold the owner's password, a point the development plan's task 1 also makes; and **a separate migrations image**, which could be used with the wrong API version. The same image, started with a `migrate` command and the owner's connection, can't be mismatched.

### 8. Require an up-to-date branch

Turned down: **DreamEngine's looser setting**, for the migration risk in [section 2](#three-risks-to-settle-before-the-first-release); and **a merge queue**, which isn't available to personal repositories.

## 9. Rollout

Each step is one pull request, unless marked **You**. Claude opens the pull requests, and you review and merge them. Steps marked **You** are GitHub settings: you change them, or approve each change first. The order matters where "Needs" says so.

| # | Step | Needs |
|---|---|---|
| 1 | Make CI green | |
| 1a | Point the default agent chart at `ghcr.io/jarts301` | 1 |
| 2 | Make CI ready to be required | 1 |
| 3 | **You:** protect `main` | 2 |
| 4 | **You:** clean up the branches | 3 |
| 5 | Release labels | 3 |
| 6 | Version tool | 5 |
| 7 | Build every image in CI | 3, and `plan/01-api-in-docker` merged |
| 8 | Release workflow, dry run | 6, 7 |
| 9 | First beta | 8, and **You** |
| 10 | Full checks | 7 |
| 11 | Promote, and the first stable | 9, 10, and **You** |
| 12 | Keep dependencies current | 2 |

### Step 1: Make CI green

- **Do:** prove the cause of the `cosign.pub` failure, then fix it in the test, such as by giving the temporary folder and key read access for others. The key is public, so nothing is exposed.
- **Check:** all three jobs pass on the pull request, and again on `main`.
- **Undo:** revert the pull request. It touches a test only.

### Step 1a: Point the default agent chart at your namespace

- **Do:** set `DEFAULT_AGENT_CHART` in `apps/api/src/config/app-config.ts` to `oci://ghcr.io/jarts301/charts/dreamdevops-agent`, with a test of the default.
- **Why now:** until step 9 publishes a chart there, the connect command fails on a server that doesn't set `AGENT_CHART`. That is safer than installing a stranger's chart. The local stack sets its own address, so it isn't affected.
- **Check:** `git grep ghcr.io/dreamdevops -- apps packages charts` finds nothing, and CI passes.
- **Undo:** don't go back to the old address. To use another, change the default again or set `AGENT_CHART`.

### Step 2: Make CI ready to be required

- **Do:**
  - Add a **What changed** job and a **CI passed** job that waits for all the others.
  - Name each action by its commit, and add actionlint and zizmor.
  - Give each merge its own run, and remove the unused `master` branch from the triggers.
- **Check:** a pull request that changes only `README.md` skips the tests and passes. One that changes a `README.md` inside `blueprints/` runs them. One with a failing test fails **CI passed**. Close these test pull requests without merging.
- **Undo:** revert the pull request.

### Step 3 (You): Protect `main`

- **Do:** in **Settings → Rules → Rulesets → Main Branch Rules**: allow squash only, require **CI passed**, require branches to be up to date, and add `release/**`. In **Settings → General**: allow only squash merging with the pull request title as the default, and turn on automatic deletion of merged branches.
- **Check:** a pull request with a failing test can't be merged, and only **Squash and merge** is offered.
- **Undo:** remove the required check from the ruleset. Do this if CI itself is broken: nobody can bypass the ruleset today, and that includes you.

### Step 4 (You): Clean up the branches

- **Do:** follow the table in [section 2](#the-existing-branches), after answering question 3. Then open the pull request for `plan/01-api-in-docker`.
- **Check:** `git ls-remote --heads origin` lists `main` and branches with an open pull request only. `git ls-remote --tags origin` lists the archive tags.
- **Undo:** `git push origin archive/t2features^{commit}:refs/heads/t2features` brings a branch back. Quote the argument in PowerShell.

### Step 5: Release labels

- **Do:** add the **Release label** check with its tests, `.github/release.yml`, and a pull request template with **What changes**, **Checked**, **Upgrading** and **Rollback**. Create the four labels. Update the README's Contributing section.
- **You:** once the check has run, add **Release label** to the required checks.
- **Check:** a pull request without a label is blocked. So is `release: breaking` with an empty Upgrading section, and a new migration with an empty Rollback section.
- **Undo:** remove the required check, then revert.

### Step 6: Version tool

- **Do:** add `tools/release/`, in TypeScript, tested with `node --test` so the label check needs no `npm ci`. Port DreamEngine's cases from `tools/test_release_version.py`. Set the root version to `0.2.0`, and add the checks that the agent and chart versions match and that released migrations are unchanged.
- **Check:** the tests pass. With no tags the tool prints `0.2.0-beta.1`, and with `v0.2.0` tagged it prints `0.2.1-beta.1`.
- **Undo:** revert. Nothing uses it yet.

### Step 7: Build every image in CI

- **Do:** add the migrations and a `migrate` command to the API's `runtime` target, a Dockerfile for the dashboard, and a CI job that builds the three images, lints the chart and scans the images with Trivy.
- **Check:** in CI, `migrate` creates an empty database's tables, the API becomes healthy on it, and the dashboard image serves its page and passes `/api` through. Creating the database's roles still needs `infra/local/postgres/init-platform-database.sql`.
- **Undo:** revert. Nothing is published yet.

### Step 8: Release workflow, dry run

- **Do:** add `release.yml`, started by hand only. It builds everything at the next version and keeps the files with the run.
- **Check:** the run holds the SBOMs, the chart and a `release.json` with one entry per image. No package, tag or release appears on GitHub.
- **Undo:** delete the workflow.

### Step 9: First beta

- **Do:** turn on the push trigger and publishing. Remove `ci.yml`'s own push trigger in the same change, since the release calls it and each merge would otherwise be tested twice.
- **You:** GitHub makes new packages private. After the first publish, make each one public.
- **Check:** `v0.2.0-beta.1` is a pre-release. Signed out of the registry, `docker pull` works for each image, and `gh attestation verify oci://<image>@<digest> --owner jarts301` passes. A `release: none` merge publishes nothing.
- **Undo:** remove the push trigger, and delete the pre-release and its tag. A public package version can be deleted while it has 5,000 downloads or fewer.

### Step 10: Full checks

- **Do:** add `full-checks.yml` with the scaffold test per blueprint, the browser test on the full local stack, and the upgrade test. Before the first stable, the upgrade test starts from the first beta.
- **Check:** three nights in a row pass, or each failure is explained. Break one thing on purpose per test, on a branch, and see it caught.
- **Undo:** turn the schedule off. No merge depends on it.
- **Risk:** this is the step most likely to grow. Merge the three tests one at a time, and if the browser test doesn't fit GitHub's machine, keep running it by hand and record it in Promote's description.

### Step 11: Promote, and the first stable

- **Do:** add `promote.yml` and its tests. Then try the beta by hand: install the agent chart in the local target and deploy a demo application.
- **You:** add the **Stable tags** ruleset, and run Promote.
- **Check:** `0.2.0` and its beta have the same digest for every image. `v0.2.0` is **Latest**. A beta that didn't pass the full checks is refused.
- **Undo:** don't delete a stable that people may have. Promote a fixed one.

### Step 12: Keep dependencies current

- **Do:** add a Dependabot configuration for the actions, npm and the Dockerfiles, grouped monthly and without `blueprints/`. Label its pull requests, since the label check applies to them too: `release: none` for actions, `release: fix` for the rest.
- **You:** turn on private vulnerability reporting.
- **Check:** the first pull requests arrive labelled, and touch nothing under `blueprints/`.
- **Undo:** delete the file.

### Later

- **The Webhooks service:** after task 8 of the development plan, add its image to the release's list. Its own database needs its own migration run and its own line in the upgrade test.
- **Fewer tests per change:** after tasks 3 and 5 of that plan turn contexts into packages.
- **Moving the agent to its own version,** if decision 2 proves wrong.

## 10. Questions for you

| # | Question | Recommendation |
|---|---|---|
| 1 | Do you control the GitHub organization `dreamdevops`? | **Answered: no.** Everything is published under `ghcr.io/jarts301` |
| 2 | Is trunk-based right, even though the platform gives its users Git Flow? | **Answered: yes, for now.** Decision 1 says when to look at it again |
| 3 | Is anything in `t1features`, `t2features` or `application-flow` still wanted? | Archive the first two as tags. Open a pull request for the third if you still want it. |
| 4 | One version for the platform and the agent? | Yes, starting at 0.2.0 |
| 5 | Which processors should the images support? You also work on a Mac, and an Apple Silicon Mac runs `amd64` images through emulation. | Start with `amd64`, as `publish-local.ts` does, and add `arm64` if your Mac or a cluster needs it |
| 6 | Should `plan/01-api-in-docker` merge as it is, with step 7 adding the migrations? | Yes. It works for local development, which is its purpose. |
| 7 | Who does what? | **Answered: Claude opens the pull requests, and you review and merge them.** Settings aren't in a pull request, so each settings change still needs your go-ahead, or you make it yourself |

## 11. What was checked, and what wasn't

**Checked:** the files named here, on the commits at the top. On GitHub, read-only: the 5 CI runs with their jobs and logs, the ruleset, merge settings, labels, releases, Actions permissions, secrets (none), and DreamEngine's releases and rulesets. GitHub's documentation, for required checks, caches, runners, packages, billing, tokens and merge queues.

**Not checked:**

- The cause of the Cosign failure. It is inferred from the log and the test's code.
- How long the browser and scaffold tests take. No recorded time was found, and they weren't run.
- Every image, build and workflow described for the future. The times for them are estimates.
- Whether anything is published in the `dreamdevops` organization's registry.
- Whether an older `pg-boss` can run on a queue schema a newer one has upgraded. The upgrade test should cover it before a release updates that library.
- The current inputs of the attestation actions. Read their documentation at step 8.
- How `helm` chooses a version when the connect command gives none, as today. Check at step 9 that a beta chart is never chosen, and consider naming the version in the command.
