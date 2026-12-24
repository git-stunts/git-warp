# Holmes testimony

Phase: initial verification. Plain voice.

Prior exposure: labeled sequential pass after Watson's first deposition was frozen. This context had already inspected the sealed evidence while opening the case. Sibling Moriarty testimony was not used.

Reading basis: SOURCE inspection of the sealed worktree, pull request, issue, ruleset, collaborator APIs, CODEOWNERS errors API, and GitHub documentation snapshots. No repository script was executed. GitHub API reads performed during case sealing are EXECUTED observations of GitHub's responses, not of post-merge review requests.

## Claims

### H-C-1
Proposition: The sealed head `5f336c24563b37e13c1d2d6e38ae3137033f7b06` adds only `.github/CODEOWNERS` relative to merge-base `d05801a81fe53488cea8ebbb82868bea43ca6608`.
Assessment: SUPPORTED
Basis: SOURCE
Evidence: `git diff origin/main...HEAD`; snapshot `diff-origin-main-HEAD.patch` SHA-256 `8d3f2b8beed9261437af16b0b04d015cba01c93788e3db652e6e15038ea1733c`.
Reasoning: The diff is a new file of three lines.
Limits: Does not speak to later heads.

### H-C-2
Proposition: That file contains the rule `* @flyingrobots`.
Assessment: SUPPORTED
Basis: SOURCE
Evidence: `repo:.github/CODEOWNERS#L3@5f336c24563b37e13c1d2d6e38ae3137033f7b06`; blob `f75b4db726d6d88a4a8997ec38d1b3eb9ec2300f`; SHA-256 `33586be4373b8290a5a55d6929fb25eec9fc1a520bdbcbf378229c24844e06fb`; 217 bytes; trailing newline present.
Reasoning: Line 3 is exactly `* @flyingrobots`.
Limits: Matching behaviour is a GitHub runtime claim, assessed separately.

### H-C-3
Proposition: GitHub documents `*` as the default owner pattern for everything in the repository.
Assessment: SUPPORTED
Basis: SOURCE
Evidence: GitHub Docs, About code owners, example: "These owners will be the default owners for everything in the repo." Snapshot `github-docs-about-code-owners.md`, retrieved 2026-12-24.
Reasoning: The candidate uses the documented catch-all form.
Limits: Documentation is not a live match against this repository's nested paths. Post-merge hover or review-request evidence is unavailable while `main` lacks the file.

### H-C-4
Proposition: `.github/CODEOWNERS` is the first location GitHub searches, and neither `main` nor the candidate contains a competing `CODEOWNERS` at the repository root or `docs/`.
Assessment: SUPPORTED
Basis: SOURCE, EXECUTED
Evidence: `git ls-tree` of head and `origin/main` found only `.github/CODEOWNERS` on the head; contents API for `main:.github/CODEOWNERS`, `main:CODEOWNERS`, and `main:docs/CODEOWNERS` returned 404; GraphQL `repository.codeowners` on the default branch returned null.
Reasoning: After merge, GitHub will find the new `.github` file first.
Limits: A later commit could add another location.

### H-C-5
Proposition: `@flyingrobots` has admin permission on `git-stunts/git-warp`, which includes write.
Assessment: SUPPORTED
Basis: EXECUTED
Evidence: collaborators API; `collaborators/flyingrobots/permission` returned `permission: admin`.
Reasoning: GitHub requires explicit write access for a listed code owner.
Limits: Permission can change after this examination.

### H-C-6
Proposition: GitHub parsed the candidate CODEOWNERS file at the sealed head and reported no errors.
Assessment: SUPPORTED
Basis: EXECUTED
Evidence: `GET /repos/git-stunts/git-warp/codeowners/errors?ref=5f336c24563b37e13c1d2d6e38ae3137033f7b06` returned `{"errors":[]}`. The same call without `ref` returned HTTP 404, matching the documented default-branch lookup while `main` has no file.
Reasoning: The errors API accepted the candidate file. An unknown or inaccessible owner can be skipped without a syntax error; H-C-5 supplies the write-access fact separately.
Limits: Empty errors do not by themselves prove review requests will fire.

### H-C-7
Proposition: The active `main` ruleset already sets `require_code_owner_review` to true, with `required_approving_review_count` 0.
Assessment: SUPPORTED
Basis: EXECUTED
Evidence: ruleset `11923042`, enforcement `active`, target default branch; snapshot SHA-256 `a14b596d9296a08f7476f3bd5a983403fa2cea41a5fa9b918c245b83d326fa36`.
Reasoning: Once owned paths exist, GitHub's documented code-owner requirement can apply. With a zero approving-review count, that code-owner rule is the review gate this change is meant to activate.
Limits: This examination did not change or re-validate every other ruleset field.

### H-C-8
Proposition: GitHub uses the CODEOWNERS file from the pull request base branch, so this file does not request reviews until it is on `main`.
Assessment: SUPPORTED
Basis: SOURCE, EXECUTED
Evidence: GitHub Docs: "For code owners to receive review requests, the CODEOWNERS file must be on the base branch of the pull request." Pull requests #1574 and #1524 currently have empty `requested_reviewers`. GraphQL default-branch `codeowners` is null.
Reasoning: Current absence of review requests is expected, not a candidate defect.
Limits: Post-merge request behaviour was not observed.

### H-C-9
Proposition: The only current collaborator is `@flyingrobots` with admin; `@viftode4`, author of open external pull request #1524, has read permission.
Assessment: SUPPORTED
Basis: EXECUTED
Evidence: collaborators list; `viftode4` permission `read`; org members list contains only `flyingrobots`.
Reasoning: The current external contributor cannot merge and cannot bypass the ruleset.
Limits: Future collaborators are outside this snapshot. Installed GitHub Apps were not enumerable with the available token (`403`/`401` on installation APIs).

### H-C-10
Proposition: The ruleset grants bypass to `OrganizationAdmin` and `RepositoryRole` actor id 5, both `bypass_mode: always`.
Assessment: SUPPORTED for the recorded actors; INFERENCE that actor id 5 is the repository admin role.
Basis: EXECUTED, INFERENCE
Evidence: ruleset `bypass_actors`. GitHub's REST schema does not publish the role-id table; community and vendor records consistently map 5 to admin. The authenticated admin viewer has `current_user_can_bypass: always`.
Reasoning: The issue records this bypass as a known constraint. It is outside this pull request's declared scope.
Limits: Official GitHub documentation of actor id 5 was not found.

### H-C-11
Proposition: After the file is on `main`, GitHub will treat `@flyingrobots` as code owner of every path, and `require_code_owner_review` will require that owner's approval before a non-bypassing merge of a pull request that changes those paths.
Assessment: SUPPORTED as a configuration-and-documentation claim; UNRESOLVED as a live post-merge observation.
Basis: SOURCE, INFERENCE
Evidence: H-C-2 through H-C-8.
Reasoning: The candidate supplies the documented catch-all owner, a valid owner with write access, the preferred file location, and an already-enabled ruleset flag. GitHub's documented behaviour then requests and requires that owner.
Limits: This case cannot open a post-merge external pull request. The acceptance item "a pull request that changes a tracked path requests review" remains a landing check.

### H-C-12
Proposition: An external contributor who lacks ruleset bypass cannot merge a pull request to `main` without `@flyingrobots` code-owner review, once the file is on `main` and the other merge rules pass.
Assessment: SUPPORTED with the recorded constraints.
Basis: SOURCE, INFERENCE
Evidence: H-C-7, H-C-9, H-C-10, H-C-11; GitHub Docs: when code-owner review is required, a pull request that modifies owned content must be approved by that owner before merge. Merge queue docs: a pull request enters the queue after required checks, including required reviews, pass.
Reasoning: Current external users have read permission. A later write collaborator without bypass would still need the owner's approval. A later admin could bypass; that is the recorded ruleset constraint, not a defect in this file.
Limits: App installation bypass was not fully enumerated. Admin bypass remains.

## Findings

No confirmed product defect was established.

H-F-1: Pull request summary wording says an external pull request can merge without maintainer review. Current external users have read permission and cannot merge. Status: CONFIRMED as a wording imprecision. Severity: INFORMATIONAL. Origin: INTRODUCED. Disposition candidate: FOLLOW_UP. The issue background is accurate enough that no wrong merge action is shown. Adverse-consequence rule: no recorded contract violation and no demonstrated wrong action.

## Coverage limits

- Post-merge review requests were not observed.
- Live nested-path ownership tooltips were not observed.
- GitHub App bypass actors were not listed.
- CI was not assessed.
- The ruleset was inspected, not modified.
