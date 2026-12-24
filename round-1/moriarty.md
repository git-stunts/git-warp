# Moriarty testimony

Phase: initial falsification. Plain voice.

Prior exposure: labeled sequential pass. This context had already inspected the sealed evidence while opening the case. Holmes testimony was not used as authority. Watson's first deposition was frozen earlier in the same context.

Execution basis: read-only GitHub API and documentation probes. No write to the subject repository. No project test suite. Isolation is ordinary host process access, not a sandbox. Network use was GitHub HTTPS.

## Attempts

### M-A-1
Hypothesis: `*` matches only repository-root files, leaving nested paths unowned.
Attacked contract: every path has `@flyingrobots` as code owner.
Method: compare the candidate pattern with GitHub's CODEOWNERS example and with gitignore-style commentary.
Oracle: GitHub Docs state that `*` is the default owner for everything in the repo.
Outcome: NOT_REPRODUCED
Finding IDs: none
Artifacts: `evidence/snapshots/github-docs-about-code-owners.md`; candidate line 3.
Limits: no live GitHub match against `src/domain/...` on this repository.

### M-A-2
Hypothesis: `@flyingrobots` lacks write access, so GitHub assigns no owner and the required code-owner rule has nobody to require.
Attacked contract: listed owner is effective.
Method: read collaborator permission.
Oracle: permission must include write.
Outcome: NOT_REPRODUCED
Evidence: `permission: admin`.
Limits: permission snapshot at retrieval time.

### M-A-3
Hypothesis: GitHub reports syntax or owner errors in the candidate file, causing the rule line to be skipped.
Attacked contract: the candidate file loads.
Method: CODEOWNERS errors API with `ref` equal to the sealed head.
Oracle: empty `errors` list.
Outcome: NOT_REPRODUCED
Evidence: `{"errors":[]}`.
Limits: skipped inaccessible owners may not appear as syntax errors; M-A-2 covers access.

### M-A-4
Hypothesis: a CODEOWNERS file in another searched location, or absence of `.github/CODEOWNERS` after merge, would make GitHub ignore the new rule.
Attacked contract: GitHub loads this file.
Method: list CODEOWNERS paths on head and `main`; query default-branch contents and GraphQL `codeowners`.
Oracle: `.github/` wins; `main` currently has none.
Outcome: NOT_REPRODUCED
Limits: future competing files are out of this diff.

### M-A-5
Hypothesis: because the file is only on the pull request head, GitHub already uses it for review requests, or conversely the candidate is inert even after merge.
Attacked contract: base-branch activation.
Method: read requested reviewers on #1574 and #1524; read GitHub Docs on base-branch CODEOWNERS.
Oracle: requests require the file on the base branch.
Outcome: NOT_REPRODUCED as a defect. Current empty review requests match the documented pre-merge state. Post-merge activation remains unobserved.
Finding IDs: none
Limits: landing check, not a candidate syntax failure.

### M-A-6
Hypothesis: `require_code_owner_review` is not actually enabled, so adding CODEOWNERS would only request optional reviews.
Attacked contract: merge requires owner review.
Method: read ruleset `11923042` and default-branch rules.
Oracle: `require_code_owner_review` true and enforcement active.
Outcome: NOT_REPRODUCED
Evidence: both APIs report true.

### M-A-7
Hypothesis: an external contributor can merge without owner review because they have write, admin, or bypass.
Attacked contract: external contributors cannot merge without maintainer code-owner review.
Method: list collaborators and org members; read #1524 author permission.
Oracle: current external author has only read; only `@flyingrobots` is a collaborator.
Outcome: NOT_REPRODUCED for the current collaborator set.
Limits: a future admin or bypass-capable app is outside the current snapshot. App listing APIs were unavailable to this token.

### M-A-8
Hypothesis: admin bypass lets the current external contributor merge without owner review.
Attacked contract: bypass does not extend to current external contributors.
Method: compare bypass actors with collaborator roles.
Oracle: bypass is OrganizationAdmin and repository admin; `@viftode4` is read.
Outcome: NOT_REPRODUCED
Limits: bypass remains available to the maintainer, as the issue records.

### M-A-9
Hypothesis: merge queue can merge a pull request that still lacks code-owner review.
Attacked contract: queue entry requires merge requirements, including required reviews.
Method: GitHub Docs for merge queue and ruleset `merge_queue` plus `pull_request` rules.
Oracle: a user with write access can add a pull request to the queue only after required branch protection checks pass.
Outcome: NOT_REPRODUCED by documentation. No live enqueue was attempted.
Limits: documentation, not a queue experiment.

### M-A-10
Hypothesis: the catch-all does not own `.github/CODEOWNERS` itself, so a later pull request could replace the owner map without owner review.
Attacked contract: the owner file is itself owned.
Method: GitHub Docs recommend owning the CODEOWNERS file; the candidate uses `*`, documented as everything in the repo.
Oracle: if `*` matches every path, it matches `.github/CODEOWNERS`.
Outcome: NOT_REPRODUCED
Limits: same live-match limit as M-A-1.

### M-A-11
Hypothesis: comments or the documentation URL on lines 1-2 are parsed as owners or patterns, invalidating the file.
Attacked contract: comments are ignored.
Method: line inspection; errors API.
Oracle: lines beginning with `#` are comments; errors list empty.
Outcome: NOT_REPRODUCED

### M-A-12
Hypothesis: `required_approving_review_count: 0` means a pull request can still merge with no review after CODEOWNERS lands.
Attacked contract: code-owner review is independently required.
Method: ruleset parameters plus GitHub Docs that code-owner review is a separate requirement from the approving-review count.
Oracle: owned files still need owner approval when the flag is true.
Outcome: NOT_REPRODUCED as a documentation matter. Live post-merge merge refusal was not executed.
Limits: unobserved runtime.

### M-A-13
Hypothesis: draft status of #1574, or of a later pull request, permanently prevents code-owner requests.
Attacked contract: ready-for-review pull requests request owners.
Method: GitHub Docs: code owners are not automatically requested on draft pull requests; they are notified when the pull request is marked ready.
Oracle: draft behaviour is temporary and does not remove the merge requirement after the pull request is ready.
Outcome: NOT_REPRODUCED as a gate failure.
Limits: notification timing only.

### M-A-14
Hypothesis: the default-branch CODEOWNERS errors API returning 404 means the post-merge acceptance check is impossible.
Attacked contract: after merge, the errors API reports no errors.
Method: compare default 404 with head `{"errors":[]}`; REST docs say `ref` defaults to the default branch and 404 means not found.
Oracle: after the file exists on `main`, the default call should find it.
Outcome: NOT_REPRODUCED. Current 404 is the missing-file state.
Limits: post-merge call not executed.

## Findings

No confirmed failure of the candidate file or of the intended post-merge gate was established.

M-F-1: Post-merge review-request and merge-refusal behaviour was not executed. Status: HYPOTHESIS only as an observation gap, not as a product defect. This is a coverage limit.

M-F-2: GitHub App installations and their bypass rights were not listed. Status: coverage limit. Current bypass actors recorded by the ruleset API are OrganizationAdmin and RepositoryRole 5 only.

## Untried vectors

- Opening a scratch repository to watch GitHub request a review.
- Editing ruleset bypass.
- Pushing an invalid CODEOWNERS mutant to this repository.

Those writes were not authorized.
