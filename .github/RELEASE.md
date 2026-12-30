# Release process

This file is the repo-specific release runbook for `@git-stunts/git-warp`. It implements the Continuum Release Contract using the release profile in `.continuum/release.yml`.

End-user learning material belongs in `README.md`, `ARCHITECTURE.md`, `docs/topics/`, and `docs/operations/`. Release procedure belongs here.

## Continuum Release Contract

A release is valid only when:

1. It has a reason. Planned releases require a thesis before implementation scope becomes active.
2. It has a bucket. Version-targeted work uses a GitHub Milestone, not version labels.
3. It has honest scope. Must-ship, may-slip, and explicitly-not-included work are recorded.
4. It has one source commit. The release tag points at the exact reviewed `main` commit.
5. It has an immutable public tag. Public tags are not moved; bad releases are fixed by patching forward.
6. It has synchronized metadata. All declared version sources agree.
7. It has updated signposts. Changelog, front-door docs, architecture, operations, and maintainer docs change when their truth changes.
8. It passes executable gates. Release rules live in scripts and workflows, not only prose.
9. It publishes from the tag. Registry artifacts are produced from tagged source with actor and provenance requirements satisfied.
10. It is verified after publication. Registry or deploy visibility and smoke checks are recorded.
11. It leaves evidence. Tag, commit, workflow run, artifact, and verification evidence are captured.
12. It creates learning. Every planned release ends with a retrospective and fallout issues.

## Repo Release Profile

Repo-specific release facts live in `.continuum/release.yml`:

- version sources;
- tag, release branch, and milestone formats;
- required docs and signposts;
- local validation commands;
- registry packages and verification commands;
- workflow names;
- publish actor requirements.

Do not duplicate those facts into new prose when automation can read the profile. Change the profile when the repo-specific mechanics change, then update this runbook only when the human procedure changes.

## Release State Machine

Releases move through a standard lifecycle:

1. `planned`: milestone exists with a thesis, scope, and goalposts.
2. `active`: every `status:active` issue has an open PR or a live git-locks lease.
3. `release-prep`: a `release/vX.Y.Z` branch and a normal PR that references the release goalpost exist.
4. `merged`: the release-prep PR has landed on `main`.
5. `tagged`: the immutable `vX.Y.Z` tag points at the reviewed `main` commit.
6. `published`: registries accepted or already contain the artifact.
7. `verified`: public visibility and smoke checks passed.
8. `retrospectived`: evidence, lessons, and fallout issues are recorded.
9. `closed`: the milestone is closed and the next release is planned.

For this repo, the default flow is branch -> PR -> merge -> automated tag -> manual registry publish:

1. Create a release-prep branch named `release/vX.Y.Z`.
2. Prepare release content on that branch, and generate the changelog section from the merged pull requests (see [Changelog](#changelog)).
3. Open a normal PR to `main` with the body that the release-PR helper writes (see [Release PR](#release-pr)); do not open a draft PR for release prep.
4. Merge the PR after review and green CI.
5. The `Main Push Release Branch Check` workflow runs on the merge commit, proves the commit came from a release-prep PR, runs final preflight, creates the `vX.Y.Z` tag at that exact commit, and prints the manual publish command.
6. A maintainer whose GitHub account is a JSR `@git-stunts` scope member manually dispatches the `Release` workflow for that tag.
7. The `Release` workflow checks out the tag, verifies publishability, publishes npm and JSR, and creates or updates the GitHub Release. The notes open with the tag's `CHANGELOG.md` synopsis: its intro plus any Release notes, Compatibility, Breaking, Upgrade or Migration subsections, with repository links pinned to the tag. A link to the full changelog and the registry summary follow, and GitHub's generated PR history comes last as evidence. A rerun recomposes the notes from `CHANGELOG.md` and keeps the generated history, so it never drops the synopsis (`scripts/release-notes/ComposeReleaseNotes.ts`).

Do not move existing public tags. If the wrong commit was released, cut the next patch version from `main`.

## Release Types

### Planned Release

Planned minor and major releases require a milestone thesis, scoped issues, goalposts, full validation, publication evidence, and a full retrospective.

### Patch Release

Patch releases require a short patch thesis, a generated changelog section, validation, publication evidence, and at least a lightweight retrospective in the release tracking issue.

Patch milestones are parking lots for maintenance opportunities, not feature trains. A patch milestone becomes active only when it has a patch thesis and at least one must-ship fix.

### Emergency Release

Emergency releases may begin from a private or abbreviated tracking issue. They must complete the missing planning, evidence, and retrospective record immediately after publication.

### Security Release

Security releases may use private advisory tracking before publication. Public release notes must avoid exploit-enabling detail until disclosure is approved.

### Prerelease

Prereleases use SemVer prerelease versions and non-`latest` dist-tags. They must not update stable latest-release signposts unless promoted.

## Version Selection

Use `PATCH` for compatible bug fixes, docs corrections that accompany behavior already present, packaging fixes, and non-breaking operational improvements.

Use `MINOR` for new compatible capabilities, new public commands, new supported workflows, or meaningful user-facing enhancements.

Use `MAJOR` for breaking public API, CLI, runtime behavior, storage format, config format, migration burden, or support boundary changes.

Prereleases use `X.Y.Z-alpha.N`, `X.Y.Z-beta.N`, or `X.Y.Z-rc.N` and must not publish to the stable dist-tag.

For `git-warp`, breaking changes include exported API or type removals, package entrypoint changes, CLI flag or output incompatibilities, structured error code changes, storage or WARP ref format incompatibilities, and runtime support boundary changes.

## Dist-Tag Policy

- Alpha prereleases publish to `alpha`.
- Beta prereleases publish to `beta`.
- Release candidates publish to `next`.
- The release workflow must print the intended dist-tag before publication.

A stable SemVer release publishes to `latest` **only when it is at or above the version the registry currently serves as `latest`**. A stable tag does not claim `latest` by virtue of being stable. `latest` is what a bare `npm install @git-stunts/git-warp` resolves to, so a maintenance release of an older major that took it would move every new install backwards.

| Tag relative to the published `latest` | npm dist-tag        |
| -------------------------------------- | ------------------- |
| at or above it                          | `latest`            |
| below it                                | `maintenance-vX`    |
| package not yet published               | `latest`            |
| registry unreadable                     | **release refuses** |

The GitHub release follows the npm dist-tag. The `github_release` job creates a `maintenance-vX` release, and any other release whose dist-tag is not `latest`, with `--latest=false`, so a maintenance release does not take GitHub's Latest badge. A stable release on the `latest` dist-tag is created with `--latest`. A rerun that edits an existing release does not change the badge. `test/unit/scripts/release-latest-badge.test.ts` runs the step with a stub `gh` and checks these flags.

The maintenance tag is `maintenance-v16`, not `v16` or `16.x`. Both of those parse as the semver range `>=16.0.0 <17.0.0-0`, so `npm install …@v16` would resolve as a range and shadow the dist-tag instead of reading it.

The release refuses rather than guessing when the registry cannot be read. Defaulting to `latest` mispublishes a back-release; defaulting to a maintenance tag silently fails to promote a real one. Neither is recoverable once published, and a failed release is cheap by comparison. A genuine first publish is distinguished by `E404`, where there is nothing to demote.

Release verification must check the **dist-tag**, not only that the version resolves:

```bash
npm view @git-stunts/git-warp dist-tags --json
```

`latest` must still point at the current line. A published version cannot be withdrawn, so a mispublished `latest` is repaired forward with `npm dist-tag add`, and only after it has already misled consumers.

## Maintenance Releases

`main` carries one line. When an older major still needs correctness fixes — because a consumer cannot cross a major to pick them up — that line gets a maintenance branch and releases from it.

A release normally comes from a commit already on `main`. A maintenance line cannot satisfy that by construction: `main` holds a newer version and cannot carry an older line's bump. The **shape** of the rule carries over, not the branch name — merge to the line's trunk first, tag that trunk, never tag a PR head or a local-only commit:

1. Branch `maintenance/<major>.x` from the line's last release tag. This is the line's trunk; treat it as `main` is treated for the current line.
2. Land fixes on it by PR, reviewed as normal.
3. Branch `release/vX.Y.Z` from that trunk, and bump the version metadata together with whatever release bookkeeping that line pins.
4. PR that into `maintenance/<major>.x`, **not** into `main`. A maintenance branch cannot merge to `main` and will show as conflicting; that is expected.
5. Merge, then tag `vX.Y.Z` on `maintenance/<major>.x` and push the tag.
6. Verify the version *and* the dist-tag from the registry, as above.

Fixes that apply to both lines land on `main` first, then get backported. A backport PR opened against `main` for review purposes only must be closed rather than merged, and say so in its description.

The [changelog generator](#changelog) serves `main` only: it refuses a branch that does not contain `origin/main`, which a maintenance branch never does. Write the dated section of a maintenance release by hand on its release-prep branch. CI Gate 4m runs only for PRs to `main`, so it does not refuse that change.

## Release Thesis

Every planned, versioned release must have a thesis before implementation work starts against that milestone.

The thesis is one short paragraph that answers:

- why the release exists;
- what capability boundary moves;
- who benefits;
- what outcome they should see;
- what is explicitly out of scope.

Put the thesis in the GitHub Milestone description or in a linked tracking issue before marking release issues `status:active`.

Use GitHub Milestones for version buckets. Do not create version labels for release targeting. Labels remain query axes: `type:*`, `priority:*`, and `status:*`. `lock:*` labels are not an axis, and Taskalisk does not read them: a task's git-locks keys are `.holds` in its issue frontmatter ([task plan house format](../docs/plans/README.md#task-plan-house-format)).

## Scope Reconciliation

Before opening a release-prep PR, reconcile the milestone:

- close completed issues;
- move slipped issues to the next correct milestone;
- mark intentional cuts with rationale;
- confirm must-ship scope is complete;
- confirm may-slip scope has either shipped or moved;
- confirm explicitly-not-included scope did not sneak in;
- confirm prior release milestones have no unresolved work;
- confirm no `priority:asap` issue blocks the release.

Allowed open items in the target milestone before tagging are limited to approved release-operations issues, such as the release tracking issue. Everything else must be closed, moved, or cut.

## Release Prep Checklist

Before opening the release-prep PR, update every artifact whose truth changes when diffing the previous public tag against the release branch.

Required metadata comes from `.continuum/release.yml`. For the current profile, that includes:

- `package.json` version;
- `package-lock.json` root package version;
- `jsr.json` version;
- private workspace package versions in `packages/*/package.json`.

Raise the version before you publish or hand out a package of `main`. Step 1 of the [v21 migration guide](../docs/migrations/v21/README.md#start-from-an-older-version) runs `git-warp-v18-to-v19` of `@git-stunts/git-warp@20.0.0`. In a project that has a package with the version 20.0.0 installed, npm starts that package and not the published one, and this command only prints the message that v21 removed the tool.

Required release signposts:

- `CHANGELOG.md` gets a dated `## [X.Y.Z] - YYYY-MM-DD` section from the generator (see [Changelog](#changelog)).
- `README.md` updates the latest-release section when the current version or front-door positioning changes.
- `ARCHITECTURE.md` updates release posture when architecture, boundaries, ports, adapters, storage, or read model posture changes.
- `docs/topics/README.md` updates the current-release summary when the learning shelf changed.
- Topic docs under `docs/topics/` are updated when user-facing runtime truths changed.
- `docs/operations/README.md` is updated when operator workflows changed.
- `.github/CONTRIBUTING.md`, `AGENTS.md`, `.continuum/release.yml`, or this file are updated when contributor or maintainer process changed.

Diff review:

```bash
git fetch origin --tags
git diff --stat vPREVIOUS..HEAD
git diff --name-status vPREVIOUS..HEAD
git log --oneline vPREVIOUS..HEAD
```

Use that diff to decide which signposts need edits. Do not rely on version bumping alone.

### Changelog

Only the release PR changes `CHANGELOG.md`. Every other PR puts its entries in the `## Changelog` section of its body ([contributor guide](CONTRIBUTING.md#changelog-entries)), and CI Gate 4m fails it when it changes the file. On the release-prep branch, after the version bump, merge `main` and generate the section:

```bash
git fetch origin --tags
git merge origin/main
VERSION=$(node -p "require('./package.json').version")
node scripts/release-changelog/GenerateReleaseChangelog.ts --tag "v$VERSION"
```

The generator reads the pull requests whose merge commit is on this branch and not in the previous release tag. The next release starts at the new tag, so an entry that is not in the section at the tag is lost. For that reason the generator refuses a branch that does not contain the local `origin/main`, and names the merge to make. It does not fetch, so run `git fetch origin` first. It needs `gh` with read access to the repository. It moves the text under `## [Unreleased]` into the dated section, and adds each pull request entry under the heading of its section. The date is today in UTC, or the value of `--date YYYY-MM-DD`. Released sections do not change: the generator refuses a tag that exists.

- When an entry names an unknown section or has another form, the generator names the pull request, writes nothing, and exits with status 1. Correct the body of that pull request and run it again.
- The generator lists the pull requests that have no `## Changelog` section. It adds nothing for them: before #1232, a pull request wrote its entry by hand under `## [Unreleased]`, and that text moves into the dated section as it is. Read the list, and add a section to the body only of a pull request whose entry is missing from the file, or that merged after the last commit that changed `CHANGELOG.md`. A section for an entry that the file already holds in other words gives a second entry.
- You can write an introduction and `### Release notes` prose in the dated section by hand. A second run keeps that text and the date, and adds only the entries that the section does not hold. It looks for an entry under the headings of the entry's own section, so keep a generated entry there.
- To change the words of a generated entry, or to remove it, change the body of its pull request and the section. A change to the section only comes back as a second entry at the next run.

Review the section, commit it, and push it before you open the release PR.

#### When the pre-tag changelog check fails

Other PRs can merge between the last generator run and the merge of the release PR. The final preflight, which runs on `main` before the tag is created, therefore checks the section again (`REL-DOC-CHANGELOG-COMPLETE` in `scripts/release-guard.sh`, which runs `scripts/release-changelog/CheckReleaseChangelog.ts`). It creates no tag, and names each PR that has an entry that the section does not hold, and each PR without a `## Changelog` section that merged after the last commit that changed `CHANGELOG.md`. Do not create the tag by hand to get past it. A PR without the section that merged before that commit counts as accounted for, because the generator listed it for the release author; the check prints how many PRs it accepted by this rule, and their numbers.

1. For each PR that has no `## Changelog` section, or that the check refuses because of a malformed line, correct its body. Write its entries, or `none`.
2. Merge `origin/main` into the `release/vX.Y.Z` branch, and run the generator again.
3. If `CHANGELOG.md` changed, commit and push it, and open and merge another release PR from that branch. The `Main Push Release Branch Check` workflow then runs on the new merge commit.
4. If `CHANGELOG.md` did not change, rerun the failed workflow run. When `main` has moved since that run, the rerun fails the exact `origin/main` match: run `npm run release:preflight` on the current `main` instead, and use the manual fallback that it prints when it passes.

## Local and PR Validation

Run the branch-local release guard before pushing when possible:

```bash
npm run release:prep
```

CI also runs release-prep validation on PRs. The PR preview comment reports the package version and npm dist-tag that will be used if the release branch merges and the main-push release branch check creates the tag.

## Release PR

Open the release-prep PR with a body from the release-PR helper, `scripts/release-pr/ComposeReleasePullRequest.ts`. The required `PR Issue Reference` check (`.github/workflows/pr-issue-reference.yml`) runs when the PR opens. It fails unless the PR title or body references an issue in this repository. The helper writes a reference to the release goalpost into the body, so the check passes the first time.

Before it writes the body, the helper runs the [changelog generator](#changelog) again. When the branch does not contain the local `origin/main`, the helper writes no body and exits with status 1: merge `origin/main` and run the command again. When `CHANGELOG.md` differs from the last commit after the run, the helper also writes no body and exits with status 1: review, commit and push the file, and run the command again. The helper cannot see a PR that merges after it runs; the [pre-tag check](#when-the-pre-tag-changelog-check-fails) finds that one.

The goalpost is the issue in this repository that tracks the release, such as the release tracking issue. The helper does not check the number, so first confirm that the number is an open issue and not a pull request:

```bash
GOALPOST="${GOALPOST:?set GOALPOST to the goalpost issue number}"
gh api "repos/git-stunts/git-warp/issues/$GOALPOST" \
  --jq 'if .pull_request then "pull request" else "\(.state) issue" end'
```

It must print `open issue`. It prints `closed issue` for a closed issue and `pull request` for a pull request; do not use those numbers. For a number that does not exist, `gh` fails with `HTTP 404`. Then open the PR from the release-prep branch:

```bash
GOALPOST="${GOALPOST:?set GOALPOST to the goalpost issue number}"
git fetch origin
VERSION=$(node -p "require('./package.json').version")
body=$(node scripts/release-pr/ComposeReleasePullRequest.ts --tag "v$VERSION" --goalpost "$GOALPOST") &&
  gh pr create --base main --head "release/v$VERSION" --title "Release v$VERSION" --body "$body"
```

For `--tag v21.0.0 --goalpost 804`, the helper writes this body:

```markdown
## Summary

- Prepare the `v21.0.0` release from `release/v21.0.0`.

## Issue

Goalpost: #804

The goalpost stays open until the registry verification and the retrospective are recorded.

## Changelog

none

## Test plan

- `npm run release:prep`
```

The helper requires the exact issue number, such as `804`. When `--goalpost` is missing, or its value has another form, such as `#804` or `GH-804`, the helper writes no body and exits with status 1. The `&&` then stops `gh pr create`. The helper writes the bare `#804` form, which GitHub and the hosted check resolve in this repository. The body has no closing keyword such as `Closes`, so the merge does not close the goalpost. The goalpost stays open until the registry verification and the retrospective are recorded.

Replace the summary after the PR opens, and keep the `## Issue` and `## Changelog` sections. Each edit of the PR body runs the check again.

`test/unit/scripts/release-pull-request.test.ts` runs the hosted check's own script, read from the workflow file, against the generated body. The local test therefore accepts the same reference forms as the hosted check: `#123`, `GH-123`, `git-stunts/git-warp#123` and `https://github.com/git-stunts/git-warp/issues/123`. The test runs only that script. It refuses a workflow with a YAML error, and it checks the policy job `require-issue-reference`: the names of the job's settings, the names of its one step's settings, that step's `shell` and `env` values, and the shell wrapper of the step's run block (`set -euo pipefail` and the `node <<'NODE'` heredoc, with no other line). A change to those, such as a job `if`, a second step, `NODE_OPTIONS` in the `env`, or another shell command, fails the local test until the test models it. The test does not refuse a change to the Node program inside the heredoc: it runs the changed program against its test cases, so such a change fails the test only when it changes a tested outcome. The test does not check other setting values, such as the value of `runs-on`, the top-level keys of the workflow, such as `on` and `permissions`, or any other job.

## Automatic Tagging

The `Main Push Release Branch Check` workflow runs on pushes to `main`. It only proceeds when the pushed commit is associated with a merged release-prep PR. The PR must come from a `release/vX.Y.Z` branch.

The workflow:

- reads the version from `package.json`;
- derives `vX.Y.Z`;
- skips if the tag already exists;
- runs `npm run release:preflight` from the aligned `main` commit;
- creates an annotated tag at that commit;
- prints the manual `release.yml` dispatch command.

GitHub does not reliably start another workflow from a tag push made with the default `GITHUB_TOKEN`. JSR also treats workflows dispatched by `github-actions[bot]` differently from workflows dispatched by a GitHub user who is a JSR scope member. For now, the main-push release branch check stops after tag creation. A maintainer dispatches the release workflow manually so JSR OIDC publishing runs under a scope-member actor.

## Manual Registry Publication

After the main-push release branch check creates `vX.Y.Z`, a maintainer whose GitHub account is a JSR `@git-stunts` scope member must dispatch the release workflow:

```bash
gh workflow run release.yml --ref vX.Y.Z -f tag=vX.Y.Z
```

The release workflow checks out the input tag and fails unless the checked-out commit equals the tag commit. Dispatching from the tag keeps the workflow definition and release source aligned.

Watch the run:

```bash
gh run list --workflow release.yml --limit 5
gh run watch <RUN_ID> --exit-status --interval 30
```

Verify both registries:

```bash
npm view @git-stunts/git-warp@X.Y.Z version --registry=https://registry.npmjs.org
npm view @jsr/git-stunts__git-warp@X.Y.Z version --registry=https://npm.jsr.io
```

Do not move the tag if either registry fails. Fix the registry-specific problem and rerun the release workflow or the failed job.

## Workspace publication

The same release tag supplies the version for the root and every workspace package. The release guard checks both public and private workspace manifests. Preflight dry-runs npm pack for each public workspace and checks its compressed size, unpacked size, and entry count for the prepared files. The dry-run skips npm lifecycle scripts, so it does not measure files a workspace might generate later during publication. A manifest with `"private": true` stays out of the npm publication and pack steps. The root and public workspaces cannot require a private workspace through `dependencies` or mandatory `peerDependencies`, including through an npm alias. Optional overrides, peers marked optional in `peerDependenciesMeta`, and development dependencies are outside this refusal.

The workflow publishes public workspaces in dependency order: `warp-orset`, `warp-kernel`, then `warp-adapters`. Before enabling a workspace for npm, set up its [trusted publisher](https://docs.npmjs.com/trusted-publishers) for the `release.yml` workflow in the `npm` environment. The workflow applies the npm dist-tag policy to each workspace's registry tag map. A verified map without `latest` permits the first stable release. Unreadable or malformed registry data stops the release. The workflow checks that the exact workspace version resolves before it advances. Root npm publication waits for all the workspace versions. JSR publication covers the root package.

Before publication, the packed consumer checks install the root tarball along with real tarballs for any required same-tag public workspace dependencies. They verify that the packed manifests retain the required dependencies and that the clean consumer resolves those exact versions from the local archives. An exact npm alias uses the same archive under its declared install name. The installed root API and generated SDK checks then run against that consumer. A root package without workspace dependencies uses the standard root tarball install. The post-publication closure verifies the registry artifacts in its own clean consumer.

If a workspace publish or registry check fails, correct the registry configuration or wait for registry visibility and rerun the same tag. The workflow skips exact versions already visible on npm and verifies each remaining workspace before the root publishes. If the tag packages the wrong artifact, fix forward in a new tag.

## Release Gates

`scripts/release-guard.sh` is the executable release law. It enforces:

- SemVer tag format with leading `v`;
- metadata lockstep across npm, JSR, lockfile, and all workspace packages;
- clean worktree;
- exact `origin/main` match for final/tag stages;
- dated changelog entry;
- in the final stage, a dated changelog section that accounts for every merged PR in the tag;
- release profile and consolidated documentation topology;
- zero open `priority:asap` issues;
- zero open non-release-operation issues in the target release milestone;
- zero open issues in prior release milestones.

`scripts/release-preflight.sh` wraps the guard with lint, Markdown, link, type, coverage, npm pack, JSR dry-run, packed-artifact smoke, and the full locked runtime/development dependency audit.

Release preflight owns validation and runs each expensive gate once. Its declaration-surface check builds `dist`; validation-only `npm pack` calls then use `--ignore-scripts`, and the packed-artifact smoke consumes that prepared output. A maintainer's standalone `npm pack` or `npm publish` still runs the package `prepack` lifecycle as a separate safety boundary.

JSR validation and publication run through `scripts/run-jsr-publish.sh`. The npm wrapper is locked to `jsr@0.14.3`, and publication workflows install its expected Deno `v2.6.7` before invoking the proof. The wrapper makes at most three attempts for named transport or bootstrap failures such as resets and timeouts. Package validation failures do not match that classifier and return after their first attempt.

## Idempotency

Release workflows must be safe to rerun for an existing public tag.

A rerun may:

- verify an already-published registry artifact;
- publish to a registry that has not yet received the version;
- update the GitHub Release notes for the same tag;
- re-run post-publish verification.

A rerun must not:

- move the tag;
- rebuild a different artifact for the same version;
- overwrite an existing registry version with different contents;
- silently change the intended dist-tag.

## Failure Handling

### Tag Created, npm Publish Failed

Do not move the tag. Fix the npm-specific issue and rerun the release workflow for the same tag.

### npm Published, JSR Failed

Do not move the tag. Fix the JSR-specific issue and rerun the release workflow for the same tag from a JSR scope-member maintainer account.

### Registry Published Bad Package

Do not move the tag. Deprecate, yank, or annotate the registry artifact only when registry policy and maintainer judgment allow it. Cut the next patch release from `main`.

### GitHub Release Notes Are Wrong

Update the GitHub Release for the same tag. Do not retag. If the synopsis is wrong, edit the release by hand, and correct the version's `CHANGELOG.md` section in the next release PR, the only PR that changes the file. A workflow rerun recomposes the synopsis from the tagged `CHANGELOG.md`, so it cannot pick up a later fix.

### Wrong Commit Tagged But Not Published

If a tag has not left the repo boundary and no public consumers can observe it, maintainers may delete and recreate it only under a documented private-recovery decision. Once public, patch forward.

### Credentials or Provenance Failure

Stop publication, rotate or fix identity, then rerun from the same tag.

## Release Evidence

### Registry-backed closure contract

The `Verify public registry closure` job implements [#866](https://github.com/git-stunts/git-warp/issues/866) after the registry publish and GitHub Release jobs. It runs even when a publication job failed, so a partial publication cannot finish with an unqualified green workflow.

The verifier reads the immutable tag and its reviewed source commit, then independently observes the exact version in npm and JSR. It checks npm `gitHead` against that commit and the publishing workflow commit, retains both registries' integrity values, and records npm provenance availability, the observed dist-tag, and the GitHub Release identity.

Registry propagation has a finite retry budget and each external command has a timeout. A visible version with conflicting identity is a failure, not a reason to retry or publish again. Existing versions can be verified again without changing tags, dist-tags, registry artifacts, or release notes. An older immutable release may remain valid after its dist-tag advances; the receipt must distinguish exact-version visibility from current dist-tag ownership.

Consumer verification installs the exact public npm version in an owned, COPY-based Docker image without checkout, Git, dependency or daemon-socket mounts. Only the guard, consumer and budget scripts, their Dockerfile and reduced exact-version registry metadata enter the build context. Host tokens and npm configuration are not forwarded. Direct host consumer execution refuses before package installation, signatures, imports or CLI execution. The copied consumer proves the supported root import, the private-storage export firewall, installed CLI startup, and the resolved git-cas and Plumbing versions. Registry signature and attestation checking must run where npm supports it; a failed check must never become an unqualified success.

The job leaves a small JSON closure receipt and uploads it even on failure, alongside the sibling `.consumer` directory containing preparation, execution and exported consumer logs. Missing, malformed or incomplete consumer receipts, failed evidence export or failed cleanup cannot report verified closure. Only a receipt whose required checks all succeeded reports `verified`. The JSR archive is downloaded and hashed against its advertised SHA-512 integrity; the npm installation's lockfile must match npm's advertised integrity. npm verifies registry signatures and provenance attestations.

The same read-only check can rehearse or re-verify an existing release:

```bash
bash scripts/verify-published-release.sh \
  --tag v19.1.0 \
  --commit 20a9b7f76d07195de0782f0852102434bdd200d3 \
  --run-id 32825544033 \
  --dist-tag latest \
  --output /tmp/git-warp-release-closure.json
```

It requires Bash, Node/npm with `npm audit signatures` support, Git, `gh`, `jq`, GNU `timeout`, `curl`, OpenSSL and a working Docker daemon. GitHub access is read-only. The checkout must contain the immutable tag; only metadata observations run on the host. Installation and installed code execute in the same copied container boundary used by release CI. Add `--require-dist-tag` when verifying a new publication. Historical reruns record the current dist-tag owner without claiming that the old version is still latest.

The verifier has a 720-second aggregate work budget. Each command and propagation delay is capped by the remaining budget. Image preparation consumes that same budget; the consumer inherits only the time left after preparation. Commands allow at most five additional seconds to terminate, and owned consumer cleanup and evidence collection share a five-second grace rather than resetting work time. Cancellation stops the owned client and container before evidence export; an unavailable Docker daemon can prevent cleanup, which remains a failure. the 15-minute job ceiling leaves headroom for setup and receipt upload. The receipt records the budget limit and whether it was exhausted.

Within that aggregate budget, exact-version registry visibility has a shared 300-second window covering both npm and JSR, polled every ten seconds with 180-second command limits. npm can accept a publication and still answer 404 for that exact version for over a minute, so the window, not a fixed attempt count, normally ends polling. It still leaves more than half of the aggregate budget for consumer verification. Only availability failures retry: not-found (`E404`), transport errors (resets, timeouts, DNS, `E429`, `E5xx`) and command timeouts. Any other lookup failure, such as `E401` or `E403`, fails immediately, and a visible version with the wrong identity or integrity never retries.

The receipt's `visibility` object records the window and, per registry, the attempts, elapsed seconds and last classified failure (`not-found`, `transport`, `timeout` or `rejected`). It never records credentials. A closed window is a failed verification, never a partial success. After the version becomes visible, recover by rerunning only the verification job or this command; do not move the tag or republish the immutable version.

Diagnostic overrides are `GIT_WARP_CLOSURE_VISIBILITY_SECONDS` (0–480), `GIT_WARP_CLOSURE_ATTEMPTS` (1–60, a per-registry ceiling, default 60), `GIT_WARP_CLOSURE_DELAY_SECONDS` (0–30), and `GIT_WARP_CLOSURE_COMMAND_TIMEOUT_SECONDS` (1–180). `GIT_WARP_CLOSURE_TOTAL_TIMEOUT_SECONDS` may reduce the aggregate budget (1–720). Consumer installation and verification commands retain 180-second ceilings, further capped by their remaining aggregate budget. Signature and attestation verification precedes execution of the imported package and installed CLI. Run the adversarial contract suite with `bash scripts/run-in-docker.sh bats test/bats/release-closure.bats`.

The contract suite is medium-sized: it owns scratch state and controls GitHub and registry command responses while executing real Node imports, CLI processes, hashing, and OS timeouts. Its specified oracle is this release contract. The command fixtures reject unexpected operations and constrain copied inputs, container resource limits and evidence exports. Their Docker transport runs inside the test container; it does not establish daemon, npm or GitHub conformance. A real public-registry rehearsal supplies separate integration evidence. That deliberately non-hermetic verification controls versions, source identity, integrity, and a finite propagation budget; it cannot make registry availability deterministic.

At assertion authoring or material change, run:

```bash
bash scripts/run-in-docker.sh --export-file .ratchet/release-calibration.json -- \
  bash scripts/release-closure/calibrate.sh .ratchet/release-calibration.json
```

Calibration first requires the ordinary suite to pass. It then applies named contract violations to disposable copies and requires the corresponding test to fail at its stated assertion. Setup failures, missing selected tests, syntax errors, and outer watchdog expiries do not count. The JSON receipt retains each named experiment and failure output. This is selective falsification evidence, not a mutation score or a proof that all possible bugs are detected. The command deadline test additionally distinguishes the verifier's own timeout from its independent outer watchdog.

Record release evidence in the release tracking issue or retrospective:

- tag name and commit SHA;
- GitHub Release URL;
- GitHub Actions release run URL;
- package version;
- npm package URL or `npm view` output;
- JSR package URL or verification output;
- npm pack artifact summary;
- provenance or attestation status, when available;
- smoke install, CLI, or import result;
- changelog entry link.

The release is not done when publication succeeds. The release is done when visibility and usability are verified.

## Post-Release Retrospective

Run a retrospective immediately after the release tag, GitHub Release, registry publication, and visibility checks are complete. Do not start the next planned release train until the retrospective exists.

Use this structure:

```text
# Release retrospective: vX.Y.Z

## Released
## Not released
## Plan vs actual
## Evidence
- tag:
- commit:
- release run:
- registry evidence:
- smoke evidence:
## Went well
## Improve next time
## Fallout issues
## Next release recommendation
```

The retrospective must record:

- what was released, including user-facing behavior, runtime/API changes, docs, release tooling, dependency changes, and registry evidence;
- what did not get released, including planned items moved forward, blocked items, intentional cuts, and accidental omissions;
- plan-versus-actual scope, including what shipped, slipped, expanded, or changed direction and why;
- three to five things that went well and why they are repeatable;
- three to five things to improve and the concrete mitigation for each;
- fallout GitHub Issues for bad code, cool ideas, process gaps, missing docs, release automation gaps, or follow-up validation.

Every fallout issue must explain why it matters, cite the evidence that proved it, name the release bucket when it belongs to one, and define what done looks like. Apply exactly one label from each live issue axis and use milestones for release targeting.

## Next-Release Planning

After the retrospective, prep the next release deliberately:

1. Close the completed release milestone when all scoped issues are closed.
2. Keep empty patch milestones only as patch buckets; do not treat an empty patch milestone as the next feature train.
3. Triage open GitHub Issues into milestones and label axes.
4. Choose the next versioned milestone and write or refresh its thesis.
5. Define must-ship, may-slip, and explicitly-not-included scope.
6. Break the milestone into two to five goalposts with acceptance evidence.
7. Promote the first goalpost's issues to `priority:next`.
8. Mark issues `status:active` only when work starts; every `status:active` issue has an open PR or a live git-locks lease.
9. Update release signposts only where the new thesis changes public or maintainer truth.

No release-prep PR should be opened for a planned version whose milestone lacks a thesis.

## Manual Fallback

Manual tagging is allowed only when the main-push release branch check cannot run. Do not use manual tagging to bypass failed gates.

From clean, fetched, aligned `main`:

```bash
npm run release:preflight
git tag -a vX.Y.Z -m "release: vX.Y.Z"
git push origin vX.Y.Z
```

If one registry publish fails after the tag exists, rerun the `Release` workflow manually with the existing tag from a maintainer account that satisfies registry identity requirements. Do not move the tag.
