# AGENTS.md

## STOP — READ BEFORE GENERATING TYPESCRIPT

This repository does **not** accept vague, cast-heavy, or boundary-
leaking TypeScript. If a patch compiles but violates the policy,
**the patch is still wrong**.

The policy is binding:

- **Full policy:** [`docs/ANTI_SLUDGE_POLICY.md`](docs/ANTI_SLUDGE_POLICY.md)
- **Decisions:** [`docs/ANTI_SLUDGE_DECISIONS.md`](docs/ANTI_SLUDGE_DECISIONS.md)
- **Foundations:** [`docs/SYSTEMS_STYLE_TYPESCRIPT.md`](docs/SYSTEMS_STYLE_TYPESCRIPT.md)

Rule 0 is binding: **Runtime Truth Wins**. If runtime behavior, types,
tests, and docs disagree, fix the runtime model first and then update the
evidence. Type annotations and docs support runtime truth; they do not
override it.

### Automatic rejection list

A patch must be rejected on sight if it introduces any of the
following in non-adapter code (i.e. anywhere except
`src/infrastructure/adapters/**`):

- `any` (anywhere, including adapters)
- `as any` (anywhere, including adapters)
- `as unknown as` (anywhere)
- `unknown` (outside adapters)
- `Record<string, unknown>` (outside adapters)
- `*Like` placeholder types (`FooLike`, `BarLike`, `ThingLike`, etc.) (anywhere)
- `JSON.parse` / `JSON.stringify` (in `src/domain/**` and `src/ports/**`;
  the Semgrep rules `ts-no-json-parse-in-core` and
  `ts-no-json-stringify-in-core` enforce this scope. Tests and scripts may
  serialize fixtures.)
- `fetch` (outside adapters)
- `process.env` (outside adapters)
- `Date.now()` / `new Date()` / `Date()` / `performance.now()` (in `src/domain/**`)
- `Math.random()` / `crypto.randomUUID()` / `crypto.getRandomValues()` (in `src/domain/**`)
- `setTimeout` / `setInterval` (in `src/domain/**`)
- raw `new Error(...)` / `new TypeError(...)` (in `src/domain/**` — extend `WarpError` instead)
- `@ts-ignore` (anywhere — use `@ts-expect-error`)
- `z.any()` (anywhere)
- Direct `import 'fs'`, `'path'`, `'http'`, `'https'`, `'net'`,
  `'tls'`, `'stream'`, `'child_process'`, `'crypto'`, `'os'`,
  `'buffer'`, `'node:*'` in `src/domain/**` or `src/ports/**` — use a port
- Direct import from `src/infrastructure/**` in `src/domain/**` or `src/ports/**` — use a port

### Quarantine rules

Pre-existing violations live in
`policy/quarantines/0025{A,B,C,D}-*.json` manifests. These are
**temporary, paydown-destined**. They are not a ratchet baseline.

- **Quarantines are rule-scoped.** A file may be quarantined for
  `as unknown as` without receiving a free pass on `*Like`.
- **If you touch a quarantined file**, the
  `quarantine-graduate-check` CI gate fails unless you either:
  1. Remove the file from its quarantine manifest by fixing the
     sludge, OR
  2. Replace the file-level quarantine with narrow **inline**
     suppressions, each referencing a ticket number.
- The check uses `git merge-base <base> HEAD` to compute the
  touched-file set. Never `HEAD~1`.

### Required model

Generate only:

- explicit domain concepts (named classes with validated
  constructors, `Object.freeze`, `instanceof` dispatch)
- runtime-honest TypeScript (types document reality; parsers gate
  untrusted input)
- constructor-injected ports for external capabilities
- domain object construction in core only when it establishes validated
  runtime truth
- boring adapters and sharp core logic
- discriminated unions and explicit result types instead of
  boolean-flag bags
- expected failures as return values, not exceptions

Do **not** generate:

- clever sludge
- "good enough" sludge
- compile-time theater
- construction of infrastructure adapters, host APIs, persistence
  implementations, wall clocks, or entropy sources inside core
- puddle-assembly object construction (`thing.a = ...; if (...) thing.b = ...`)
- `utils.ts`, `helpers.ts`, `misc.ts`, `common.ts` — name the concept

When the boundary shape is unclear, **define a port or a transport
DTO and stop there**. Do not hallucinate fake domain models.

---

## Session Start

- Think usage is agent-specific:
  - Claude agents use `claude-think`.
  - Gemini agents use `gemini-think`.
  - Other agents should avoid using think for now.
- Treat Think as memory and coordination, not as repo truth. Anchor claims to files, commands, commits, or tests.

## Git Safety

- NEVER amend commits. Make a new commit instead.
- NEVER rebase.
- NEVER force any git operation.
- NEVER use destructive cleanup or history rewrite commands like `git reset --hard`, `git clean -f`, `git checkout .`, or `git restore .`.
- This repo stores graph data as Git commits; rewriting history can destroy user data.
- NEVER use hard-coded full (absolute) filesystem paths in source code. They
  expose machine-specific information and break portability. Use relative paths
  or resolve required locations at runtime through the appropriate boundary.
- NEVER publish machine-local absolute paths. This applies to tracked files,
  generated evidence, PR and issue bodies, comments, and reviews. Use
  repository-relative paths, `~`, `$HOME`, or an explicit placeholder such as
  `<HOME>`.
- At the end of each turn, stage only the specific files written in that turn. Do not use `git add -A` by default.
- If you wrote files in the turn, commit them in that turn. Do not leave your own edits staged but uncommitted.
- Cycle-start draft pull requests are allowed and expected. After the design
  doc commit is pushed, open a draft PR that references the issue, label the
  issue `status:active`, and keep the PR draft until playback, acceptance
  evidence, closeout, and validation make the branch ready to merge into `main`.

## Process

- GitHub Issues are the live work tracker. Local backlog files, deleted design
  packets, and deleted retrospectives are historical evidence in Git history
  unless a current issue links to them.
- Prefer small, precise GitHub Issues over leaving useful discoveries only in
  chat.
- Current public documentation lives in root `README.md`, root
  `ARCHITECTURE.md`, `CHANGELOG.md`, `docs/topics/`, and
  `docs/operations/`. Root `ROADMAP.md` is the compiled milestone view:
  its generated block is compiled from GitHub, and GitHub is correct when the
  two differ. Release process instructions live in
  `.github/RELEASE.md`. Do not revive `docs/ROADMAP.md`,
  `docs/BEARING.md`, `docs/VISION.md`, design packets, retro packets, or
  archive directories; use GitHub Issues, release evidence, and topic pages for
  current status.
- Zero tolerance for brokenness: if you encounter an error or warning in your path, fix it or surface it explicitly.
- Issue labels are query indexes, not prose decoration. Every open issue must
  carry exactly one label from each live axis:

  - `type:*` answers what kind of work it is. Use exactly one of
    `type:bug`, `type:debt`, `type:feature`, `type:docs`, `type:release`,
    `type:goalpost`, `type:story`, or `type:maintenance`.
  - `priority:*` answers when it should be handled. Use exactly one of
    `priority:asap`, `priority:next`, or `priority:later`.
  - `status:*` answers workflow state. Use exactly one of
    `status:available`, `status:blocked`, `status:active`, or
    `status:parked`. `status:available` is the neutral state for open work
    that is neither blocked nor actively being worked. `status:blocked`
    means blocked by something outside the dependency graph (an external
    party, a decision, an outage); write the reason in the issue body.
    Dependency blocking is computed from the frontmatter `.blocked_by`
    edges and is never labeled: an issue that waits only on other issues
    stays `status:available`. `status:parked` means work was started and
    stopped, and its branch is pushed to `origin`, so anyone can resume it
    rather than restart it. A local-only worktree does not make work parked.
    Set the label from the actual work state, not from one signal: no open
    pull request does not make an issue available, and a pushed branch does
    not make it parked. Implementation can be active before its pull request
    opens, and a goalpost is active while its children are. Use ownership,
    recent activity, and dependencies to decide.
    Taskalisk does not read labels. It reads `.status` (`active`, `parked`,
    or `blocked`) in the issue frontmatter, so set both when the state
    changes.
  - GitHub Milestones own release targeting. Do not create release-target
    labels for new work.

- Legacy planning labels are migration-only. Do not add `lane:bad-code`,
  `lane:cool-ideas`, `lane:release`, `lane:v*`, `release-home:v*`,
  `feature:*`, `legend:*`, `area:*`, `domain:*`, `blocked`, or
  `work-in-progress` to new issues unless a cleanup cycle is deliberately
  migrating or removing them. Before a label family is deleted, record each
  label's name, color, description, and every assignment (issues and pull
  requests, open and closed) in a GitHub issue, and update every workflow,
  script, template, and document that reads it. #1245 holds the `domain:*`
  and `area:*` records.
- Canonical replacements:

  | Legacy label | Replacement |
  | --- | --- |
  | `lane:bad-code` | `type:debt` |
  | `lane:cool-ideas` | `priority:later` plus the appropriate `type:*` |
  | `lane:up-next` | `priority:next` |
  | `lane:asap` | `priority:asap` |
  | `lane:release` | `type:release` |
  | `blocked` | `status:blocked` |
  | `work-in-progress` | `status:active` |
  | no legacy workflow label | `status:available` |
  | `release-home:vX.Y.Z` / `lane:vX.Y.Z` | GitHub Milestone `vX.Y.Z` |
  | `feature:*` / `legend:*` / `area:*` / `domain:*` | No label; write the subsystem and doctrine in the body |

- `.coderabbit.yaml` stops CodeRabbit from applying issue labels and review
  labels, so issue labels stay under human control. It does not override
  `reviews.slop_detection`, which labels a PR only when a setting names a
  label.

- Release gates must count GitHub Issues by the simplified labels and
  milestones. Missing required labels or milestones are gate failures, never
  proof that the count is zero.
- End every turn that changed the work state with the compact progress footer.
  A change is a commit, a push, a PR state change, a merge, a review decision,
  or a filed or closed issue. A turn that only reports that work is still
  running does not need the footer:

  ```text
  ═══ ⋆★⋆ Progress Report ⋆★⋆ ═══

  <goalpost name>
  <progress bar> <percent> (<done>/<total> slices)

  - [x] <completed slice>
  - [ ] <open slice>

  ⎇ <branch> +<ahead>/-<behind>
  <pr-icon> <pr-status>
  ```

  Compute `+<ahead>/-<behind>` against the active merge target, normally
  `origin/main`, using local refs unless the turn already fetched. Keep the PR
  line compact:

  - `🚫 none` when no PR exists.
  - `📤 [#N](url)` when a PR is open.
  - `📝 [#N](url)` when a PR is draft.
  - `🏁 [#N](url)` when a PR was merged.
  - `🐇 [#N](url)` when waiting for Code Rabbit.
  - `🧪 [#N](url)` when CI is not finished yet.

## Issue and Task Plan House Format

- GitHub is the source of truth for planning. An issue is the task plan; there
  is no local task-file state. The Taskalisk skill
  (`<skill>/scripts/taskalisk.py`) compiles the plan from the issues on
  every run and keeps no state of its own.
- A modeled issue starts with an `issue-dag/2` frontmatter block: the first
  fenced `yaml` block of the body, with only blank lines before it. It holds
  `.dag: issue-dag/2`, `.id` (the issue's own `owner/repo#N`), and `.kind`
  (`task` or `container`). A task also holds `.type` (`feature`, `bug`,
  `decision`, `research`, `investigation`, `spike`, or `task`; debt, docs,
  and maintenance work use `task`) and `.blocked_by` (`[]` for none); a
  container holds `.children` instead. `.holds`, `.meters`,
  `.status`, and `.size_hours` are optional. Every reference is
  `owner/repo#N`; a bare `#N` is invalid. An unknown key that starts with `.`
  fails the run. The schema is `references/frontmatter-model.md` in the
  Taskalisk skill. An open issue without frontmatter is unmodeled: Taskalisk
  lists it and leaves it out of the graph.
- New GitHub issues use one of the seven typed templates in
  `.github/ISSUE_TEMPLATE/`: Feature, Bug, Decision, Investigation,
  Research, Spike, or Task. They are copies of the canonical Taskalisk
  templates (`templates/issue/` in the Taskalisk skill); only `.id` and the
  `labels:` header are specific to this repository. Change a template's body
  in the canonical copy, then copy it here. Blank issues are disabled. Use the
  web chooser or `gh issue create --template "<Name>"`. Each template starts
  with a frontmatter skeleton whose `.id` is `git-stunts/git-warp#NEW`. After
  GitHub numbers the issue, change `.id` to the issue's own reference; until
  then Taskalisk refuses the block, and every run that includes the issue
  fails. Keep the frontmatter block first, then the six required sections in
  this order: `## Outcome`, `## Scope`, `## Out of scope`, `## Prerequisites`,
  `## Safe intermediate state`, and `## Acceptance`. The template's other
  sections follow them. `taskalisk doctor` checks the required headings.
  Write "none" or "not applicable, because X" instead of padding a section.
  Write in ASD-STE100 Simplified Technical English.
- The ADR 2 readiness review form (`adr-2-readiness-review.yml`) is the one
  sanctioned non-house form. Its issues have no frontmatter, so Taskalisk
  lists them as unmodeled.
- Each template presets `priority:later` and `status:available`; the
  Feature and Bug templates also preset their `type:*`. `priority:later` is a
  placeholder, not a triage result: the filer must correct it. Also add the
  `type:*` label where the template could not preset it, and assign the GitHub
  Milestone.
- Dependencies live only in the frontmatter. *A blocks B* means that B's
  `.blocked_by` names A: A must be closed (for code work, merged on `main`)
  before B is correct. Containers never block and are never blocked. Labels,
  milestones, body sections, shared files, and GitHub issue relationships do
  not create edges. GitHub's native "blocked by" relationships are an
  optional mirror for the GitHub interface: `taskalisk.py --from-github
  --compare-relationships` reports drift, and the frontmatter wins. Record a
  discovered prerequisite with `taskalisk.py --from-github --add-edge
  "owner/repo#A->owner/repo#B" --reason "<why>"`: it rewrites B's
  `.blocked_by` line, and it restores B's old body if the edge makes a cycle.
  Under the skill's "Propose, then apply" rule, an agent runs a Taskalisk
  write only after the person who asked for the work approves the exact edit.
- Resources sit beside the graph, in the frontmatter. `.holds` lists the
  git-locks keys that a task holds for its whole duration; a trailing `/`
  claims a subtree, so `docs/` conflicts with `docs/plans/`. `.meters` lists
  semaphore slots as `name` or `name*N`. Declare a resource only when other
  tasks contend for it for the whole task: the same worktree, the same Docker
  container or worker, a device, or a system-wide resource with exclusive
  access. Separate worktrees need no repository path locks. Short commands
  take their git-locks keys when they run, and those keys do not go in
  `.holds`. There is no default resource, and Taskalisk does not read
  `lock:*` labels. Take `host/*` keys in the workstation store that every
  repository on the host shares (set `GIT_LOCKS_STORE` to it); take
  repository paths such as `docs/` and `scripts/` in this repository's
  default store.
- `ROADMAP.md` is a rendered view. Its hand-written part is the executive
  summary. The block between the generated markers is the output of
  `taskalisk.py --from-github --emit-roadmap`: graph health, the ranked Open
  Frontier, a conflict-free git-locks batch, task checklists, the reduced
  dependency diagram, and edge accounting. In this mode Taskalisk does not
  filter by milestone, so the block covers every open modeled issue in this
  repository and the issues that their frontmatter references. Wave numbers,
  unlock lists, and status are computed on every run, never hand-maintained.
  Regenerate the block after tracker changes; never edit it by hand. The
  block has no branch audit: for worktrees, branches, and open PRs, run the
  inventory mode (`taskalisk.py --repo .`). Full format:
  [`docs/plans/README.md`](docs/plans/README.md#task-plan-house-format).

## Delegated Agents

These rules apply to every agent that a session dispatches. Briefs add the task;
they do not repeat these rules.

- Never run `rm` or `rmdir` on the host yourself. Put scratch data in the session
  scratchpad or inside containers. Report leftover files and worktrees; do not
  delete them. The orchestrating session removes a leftover worktree (`unlink`
  its `node_modules` link, then `git worktree unlock` if locked and `git
  worktree remove`, never `--force`) when it is inactive, it holds no
  local change other than its `node_modules` link, and its work is in
  `origin/main`. The work is in `origin/main` when one of these is true:
  1. The branch's pull request is merged, its base is `main`, and the branch
     tip is its head commit (`gh pr view <N> --json
     state,baseRefName,headRefOid`).
  2. `git cherry origin/main <branch>` lists no `+` commit, and `git log
     --merges origin/main..<branch>` lists no merge commit. `git cherry`
     skips merge commits, so a conflict resolution can hide in one.

  `git cherry` alone also misses a squash merge of more than one commit; use
  the first test for that branch. It keeps an active or uncertain worktree, reports why,
  and reports each removal. The report is a record, not a request for
  approval. Repository tooling that cleans up its own temporary files (for
  example `scripts/run-in-docker.sh` and the Git hooks) is allowed.
- Link `node_modules` in a worktree with a relative symlink to the main
  checkout's `node_modules`, for example `ln -s ../git-warp/node_modules
  node_modules` for a worktree next to the main checkout. The path lint refuses
  an absolute link.
- The host has no `timeout` command. Bound each run inside the container.
- Implementing and reviewing agents do not hold delegated decision authority.
  At a Decision card, a design fork the issue does not settle, or a format or
  compatibility question, stop and report the options with evidence. The
  orchestrating session or the maintainer decides and records it on GitHub.
  A recorded maintainer ruling authorizes its whole execution path:
  implementation, routine test corrections, review fixes, verification, and
  the release or cleanup action it names. Escalate only a new material
  decision; do not ask again for a choice that is already recorded.
- Delegated decision authority does not confer authority to waive, weaken,
  suspend, or amend governing policy unless that authority is explicitly
  delegated. These are three different authorities:
  1. Authority to make decisions within a policy.
  2. Authority to make exceptions to that policy.
  3. Authority to amend the policy itself.

  A delegation of the first does not include the other two. This applies to
  each holder of delegated decision authority, the orchestrating session
  included. A governing policy is a rule or a gate in this file, in a policy
  document that this file names, or in a recorded maintainer ruling. When the
  fast path is an exception to a policy (for example a waived gate, a lowered
  threshold, or a skipped check), do one of these:
  1. Make the repair that conforms to the policy.
  2. Stop and ask the maintainer for the exception by name: the policy, the
     exception, and its scope.

  The maintainer grants an exception or an amendment, unless the maintainer
  explicitly delegated that authority by name. The grant is recorded on GitHub. Do not
  record a ruling that grants one to yourself, and do not treat an offer to
  record one as a delegation.
- Before you push for review, run `git fetch origin`. If `origin/main` has
  commits that the branch does not contain, merge it into the branch with a
  merge commit. If `origin/main` is already an ancestor, no merge is needed.
  Report any conflicts and how you resolved them.
- Locks follow the maintainer's global rule (`~/.claude/CLAUDE.md`, "Shared
  resources"). Locks protect scoped assets only. Work in your own isolated
  worktree needs no lock. Take a lock when you share a worktree or a Docker
  container with other agents, or when you use a shared resource that has
  exclusive access or a capacity. `host/heavy-work` is for long, machine-scale
  campaigns (multi-hour fuzz, benchmark or soak runs), not for a bounded check
  in a per-run container. Take `.git/` for worktree creation, moves and removal.
  Commits, fetches and merges in your own worktree need no lock.

### Scope and review size

- A defect found while a PR is under review gets its own issue when it is
  outside the scope that the PR's linked issue declares. If the PR has no
  linked issue, or the issue declares no scope, the PR's diff is the scope.
  Fix valid review findings inside that scope in the PR. A defect that the PR's
  change introduces is inside that scope, also when an untouched file shows it
  (see "Refactor Gates"). For a defect outside
  that scope, open a new issue that links back to the PR review thread, then
  post this comment on the PR and continue the review: "Out of scope. Posted a
  new issue as a follow-up <link>." If a new issue's fix
  needs a design choice, a time-boxed Spike measures the options first. Do not
  widen the PR under review until the design is measured and decided.
- Size the review to the risk. A docs-only or test-only PR needs a Baker Street
  triage case. A PR that changes runtime semantics, persistence, the wire
  format, the public surface, or security needs a standard case. A PR that
  changes only tooling, CI, or scripts needs a focused case. The merge gate
  requires a current case decision READY and green CI for the exact head to be
  merged. After new commits, reassess the case and record which head it covers.
- A review approval carries to a new head when the new commits only merge
  `main` without a conflict resolution: the change against the merge base is
  the same (`git diff $(git merge-base origin/main <head>) <head>` has the same
  `git patch-id --stable` at both heads). Record the carry in a PR comment that
  names both heads and the patch id. Only CI must rerun. Any other new commit
  needs a new review of the new head.
- `main` uses a GitHub merge queue (#1231): up to five pull requests build
  and merge together, by merge commit, once each head is green
  (`HEADGREEN`). The CI and link-check workflows run on `merge_group`. Add a
  ready pull request to the queue with GitHub's `enqueuePullRequest`
  mutation. It needs no auto-merge setting:

  ```sh
  gh api graphql -F id="$(gh pr view <N> --json id --jq .id)" \
    -f query='mutation($id: ID!) { enqueuePullRequest(input: {pullRequestId: $id}) { mergeQueueEntry { position } } }'
  ```

  A queued change merges only after its queue run passes. Do not change the
  repository's auto-merge setting to make `gh pr merge` work: GitHub's
  auto-merge setting does not apply to branches that require a merge queue.

## Engineering Doctrine

- Read [`docs/ANTI_SLUDGE_POLICY.md`](docs/ANTI_SLUDGE_POLICY.md) and `docs/SYSTEMS_STYLE_TYPESCRIPT.md` (SSTS) before making design-level changes.
- Prefer one file per class, type, or object. If a file accumulates peer concepts, split it.
- Runtime truth wins. If something has invariants, identity, or behavior, it should exist as a runtime-backed type.
- Validate at boundaries and constructors. Constructors establish invariants and do no I/O.
- Dependency injection is mandatory for external capabilities. Core may
  construct domain objects, but not adapters, host services, persistence
  implementations, wall clocks, or entropy sources.
- Encoding and decoding stay in adapters, codec ports, or explicitly named
  boundary reader modules. Core behavior branches on validated domain
  objects, not raw decoded shapes.
- Drift is a code smell. When multiple downstream artifacts would otherwise
  hand-maintain the same boundary shape, define the shape once in GraphQL and
  generate the codecs, DTOs, fixtures, or other derived artifacts that would
  drift. Generated artifacts belong at adapter/boundary surfaces; domain code
  still receives validated runtime nouns.
- Prefer `instanceof` dispatch over tag switching.
- No `any`. No `unknown` outside adapters. No `as` assertions. No `enum`.
- `interface` is for ports only. Domain concepts are classes.
- No boolean trap parameters. Use named option objects or separate methods.
- No magic strings or numbers when a named constant should exist.
- Hexagonal architecture is mandatory. `src/domain/` does not import host APIs or Node-specific globals.
- Wall clock is banned from `src/domain/`. Time must enter through a port or parameter.
- Domain bytes are `Uint8Array`; `Buffer` stays in infrastructure adapters.
- One class or concept per file; never split a cohesive module into arbitrary `*.part1.ts` / `*.part2.ts` files to satisfy a line count.
- No sludge. Do not leave helper corridors, fake shape trust, or transitional duplication behind at the end of a slice.

## Refactor Gates

- The refactor gate applies to touched code and architectural inconsistencies introduced by the change, including those manifested in untouched files. Pre-existing, unrelated debt does not expand the PR's scope.
  - An inconsistency that the change introduces is inside the PR's scope, also
    when the file that shows it is not in the diff or in the issue's Scope
    list. Examples are a caller that now disagrees with a changed contract and
    a duplicate path that the change leaves behind. Repair it in the PR, and
    apply the scorecard to it.
  - Pre-existing, unrelated debt that the work or the review finds gets its
    own issue ("Scope and review size"). Do not repair it in the PR.
  - This rule does not change the unit of each check below. The coverage rule
    counts touched lines. The scorecard counts touched files. A touched
    quarantined file follows "Quarantine rules".
  - The gate is governing policy. A waiver of it is an exception, and delegated
    decision authority does not include it ("Delegated Agents").
- For any refactor slice, touched code must reach `100%` test coverage before the slice is considered done.
  - A file counts as touched if its diff adds or changes a line that is not an
    import or a comment, or deletes a branch, guard, call, or export that
    remaining code depended on. A file that only loses unused code, or only
    changes imports or comments, does not count.
  - Measure with the CI coverage report of the exact head. The
    `coverage-threshold` job runs the unit suite, plus the few integration
    files that `scripts/RunCoverageTests.ts` names, and uploads
    `coverage/clover.xml`, `coverage/coverage-summary.json` and
    `coverage/measured-commit.txt` as the artifact `coverage-<head SHA>`. After
    CI finishes on the head, run
    `npm run coverage:touched -- --head <full SHA> --pr <N>` on the host. It
    downloads that artifact, maps each touched line from `git diff -U0` against
    the merge base onto `clover.xml`, and prints the per-file table for the PR
    body. It refuses, and never falls back to another head's report, when the
    artifact is missing or expired, names another SHA, records another measured
    commit, or comes from a `coverage-threshold` job that did not succeed. If
    the job is still running, wait. If it failed, fix the failure (a threshold
    failure included) and push, or rerun the job when the failure was flaky.
    The refusals are listed in `docs/operations/coverage.md`. A local full `npm run test:coverage` is not required.
    Targeted per-file coverage runs in Docker stay allowed for quick checks,
    but they are not gate evidence for the default report. Coverage that only
    the full integration suite gives does not count. List each counted file
    and its numbers in the PR body. The table maps added and changed lines
    only. For each deleted branch, guard, call, or export that remaining code
    depended on, also map the surviving lines that it guarded or fed, even when
    the same file or PR adds other lines, and name the test that shows their
    behavior after the deletion. These lines count as touched; they do not go
    to a debt issue.
  - The default report includes `src/**/*.ts`, but excludes `src/ports/**/*.ts`
    and `src/**/*.d.ts`. Scripts and tests are outside its include pattern.
    List excluded touched files and their evidence in the PR body. For executable
    code, including runtime code in ports, scripts or test support, use a
    separate Docker coverage report from the same unit harness with explicit
    include and exclude patterns. Map its touched lines and record its command
    and report path. Vitest excludes registered setup files even when coverage
    patterns include them. For this separate report, replace each affected
    setup-file registration with a wrapper that imports the original file;
    preserve setup order and behavior, include the original file in coverage,
    and verify that its executable lines appear in the report. Registered test
    files are also excluded. To measure one, make a temporary byte-identical
    copy beside it with a name outside the test include patterns. Select only
    a temporary registered test wrapper that imports that copy. Include the
    copy in coverage, verify its executable lines, and map them back by line
    number and source hash. Preserve relative imports, setup, test selection,
    and behavior; this method is invalid if the changed file identity changes
    behavior. Otherwise move executable helpers to an ordinary module and
    measure that module. Remove temporary copies and wrappers after the run.
    The Docker image holds only tracked files, so pass each temporary wrapper,
    copy, and config to `scripts/run-in-docker.sh` with `--import-file`.
    Register a setup-file wrapper in a separate temporary Vitest config passed
    with `--config`; never edit `vitest.config.ts` for these reports.
    Do not change the ratchet for these reports. For declarations with no
    executable lines, record coverage as not applicable and cite the relevant
    type checks. For test assertions, also record the intended behavior,
    diagnostic assertion failure and passing run. This oracle evidence does
    not replace executable-line coverage, and assertion execution does not
    prove its oracle. Full-integration-only coverage still does not count.
    Missing instrumentation leaves the coverage gate unmet.
  - The gate covers touched lines. Older uncovered lines in a counted file go to
    a debt issue, not into the slice.
- Run an SSJS scorecard on every slice. Until an automated scorecard exists, use a manual checklist and require all green on touched files:
  - runtime-backed forms for new concepts
  - boundary validation stays at boundaries
  - behavior lives on the owning type/module
  - no message parsing for behaviorally significant branching
  - no ambient time or ambient entropy in domain code
  - no fake shape trust or cast-cosplay
- End each substantial slice with a funny progress report that explains what mess we got ourselves into, what mess we got ourselves out of, and what comes next. Battle report style is optional.

## Repo Context

- `@git-stunts/git-warp` is a multi-writer graph database stored on top of Git.
- Graph data lives under WARP refs outside source-tree refs; graph commits may
  carry patch, checkpoint, receipt, or content trees.
- Writers append independent patch chains; materialization deterministically merges them through CRDTs.

## Tests and Coverage

- All tests and benchmarks must execute inside Docker, including targeted runs,
  smoke tests, BATS, Deno, coverage, and performance witnesses. Never set an
  environment flag to bypass isolation. Use the COPY-based Docker images; do
  not mount host repositories or Git directories into test containers.
- `npm test` and test/benchmark scripts route through `scripts/run-in-docker.sh`.
  Direct Vitest invocations are guarded before test modules load.
- Any test that relies on time must use a fake clock: an injected clock or
  Vitest fake timers. Never use `Date.now()`, `new Date()`,
  `performance.now()`, or real timer waits in a time-dependent test; they
  make tests nondeterministic. A process timeout that only bounds a run is
  allowed.

- Useful commands:
  - `npm run test:local`
  - `npm run coverage:touched -- --head <full SHA> --pr <N>`
  - `npm run lint`
  - `npm run typecheck`
- Full coverage runs on CI, in the `coverage-threshold` job, for every change
  that is not docs-only. Do not run a full `npm run test:coverage` locally to
  get gate evidence; read the CI artifact of the exact head with
  `npm run coverage:touched`. A targeted run of a few files in Docker is
  allowed for a quick check.
- Coverage ratchet policy:
  - Only `npm run test:coverage` and `npm run coverage:ratchet-from-ci` are
    allowed to update coverage thresholds.
  - `npm run coverage:ratchet-from-ci -- --head <full SHA>` raises the line
    threshold from the `coverage-summary.json` of that head's CI artifact,
    with the rule of `npm run test:coverage`: one reporting step below the
    measurement, never lower. It refuses unless the checkout is at that head,
    `vitest.config.ts` has no local changes, and the head's
    `coverage-threshold` job succeeded. Raising the ratchet is optional. The
    PR author runs it on the PR branch after `coverage-threshold` succeeds on
    the head, and commits the change as a new commit. That commit is a new
    head, so the touched-line table must come from the new head's artifact.
  - Targeted or ad hoc coverage runs must not rewrite `vitest.config.ts`.
- Critical multi-writer regression suite: `test/unit/domain/WarpGraph.noCoordination.test.js`.
- Package payload: the limits in `scripts/package-payload/PackagePayloadPolicy.ts`
  (unpacked bytes, packed bytes, and entry count) are a budget that every PR
  shares. Before you open a PR, run
  `bash scripts/run-in-docker.sh npm run check:package-payload` and state the
  deltas in the PR body. PR CI fails over the limit (the packed-consumer
  step of `type-firewall-docker`, the BATS cases in the
  `test-attachment-bats` lane of `test-node (22)`, and `preflight` on release PRs). Do not raise the limit. A PR that does not fit
  waits for headroom or frees bytes itself.
- CI test plan: a pull request whose every changed path is a document
  (Markdown outside `test/`, anything under `docs/` or `.github/ISSUE_TEMPLATE/`,
  `LICENSE`, `NOTICE`) skips the integration, BATS, Bun, Deno, and coverage
  jobs and runs only the unit tests that name a changed document
  (`scripts/ci/CiTestPlan.ts`). Pushes to `main`, tags, and merge-queue runs
  always run every job. The four `coverage-shard` jobs run the unit suite
  once per change, and `coverage-threshold` merges their reports. PR jobs
  measure the pull request head. Merge-queue jobs measure the queue head.
  A docs-only PR runs its selected units in `test-docs-units`. A document
  that a non-unit test source names, or an empty change, gets the full plan.

## Release Hygiene

- Follow `.github/RELEASE.md`. Use `scripts/release-preflight.sh`,
  `scripts/release-guard.sh`, `.continuum/release.yml`, package metadata,
  `CHANGELOG.md`, and release evidence generated by the current release task.
  Do not maintain a separate hand-written release dashboard. Root
  `ROADMAP.md` is not one: its generated block is compiled from GitHub, and
  its hand-written part is limited to the executive summary.
- Immediately after a release, run the post-release retrospective described in
  `.github/RELEASE.md` before starting the next planned release train.
- Every planned, versioned release must have a thesis in its GitHub Milestone
  description or a linked tracking issue before implementation work is marked
  `status:active`.
- Use GitHub Milestones, not version labels, to bucket work into release
  versions. Labels remain query axes only.
- Releases require matching versions in `package.json`, `package-lock.json`,
  `jsr.json`, and private workspace package metadata.
- A pull request puts its changelog entry in the `## Changelog` section of its
  body and does not edit `CHANGELOG.md`. Write one line for each entry,
  `<Section>: <text>`, or the single line `none`. The section names are in
  [`.github/CONTRIBUTING.md`](.github/CONTRIBUTING.md#changelog-entries). Only the
  release pull request changes the file: the release task generates the dated
  section from the merged pull requests.
- Update the README latest-release section, architecture posture, topic docs,
  and operator docs when the diff since the previous tag changes their truth.
