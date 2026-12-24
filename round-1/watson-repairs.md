# Watson recall

Phase: recall. Plain voice.

Prior exposure: same context as the first deposition. The first deposition remains frozen in `WATSON_FIRST.md`. Holmes and Moriarty testimony and the provisional adjudication were read for this recall.

## Affected audiences

Maintainer: after merge, approve external pull requests or use the recorded admin bypass. Own pull requests still cannot be self-approved. Nothing in the candidate file requires a further edit for that reader to know the next action, because the issue Risks section already states the constraint.

External contributor: after merge, expect a review request to `@flyingrobots`. Current read permission already prevents self-merge. No change is required from this reader for the candidate to land.

Reviewer: the post-merge test-plan items remain landing checks. They are not missing candidate work.

## Repair menu

W-R-1 / F-1: Optional clarification of the pull request summary so it says merge currently does not require a maintainer approving review, rather than that an external pull request can merge. Audience: reviewer. Type: PR_BODY. Disposition: FOLLOW_UP. Scope: FOLLOW_UP. Validation: PROPOSED. Not required: INFORMATIONAL wording, no demonstrated wrong action.

No REQUIRED_REPAIR is proposed.

## Probe triage

| Probe | Destination | Rationale |
| --- | --- | --- |
| M-A-1 nested `*` match | ARCHIVE | Documentation check; a repository unit test cannot oracle GitHub's matcher. Live match waits until the file is on `main`. |
| M-A-2 owner write access | ARCHIVE | API snapshot. |
| M-A-3 CODEOWNERS errors on head | ARCHIVE | API snapshot. The pull request test plan already names the post-merge errors call. |
| M-A-4 competing CODEOWNERS locations | ARCHIVE | Tree and API inspection. |
| M-A-5 base-branch activation | ARCHIVE | Expected pre-merge state. |
| M-A-6 ruleset flag | ARCHIVE | API snapshot. |
| M-A-7 current external merge rights | ARCHIVE | Permission snapshot. |
| M-A-8 bypass versus current external user | ARCHIVE | Ruleset and permission snapshot. |
| M-A-9 merge queue | ARCHIVE | Documentation only; a live enqueue was not authorized. |
| M-A-10 ownership of the CODEOWNERS file | ARCHIVE | Same matcher question as M-A-1. |
| M-A-11 comment lines | ARCHIVE | Parse check. |
| M-A-12 zero approving-review count | ARCHIVE | Ruleset and docs. |
| M-A-13 draft review requests | ARCHIVE | Docs. |
| M-A-14 default-branch errors 404 | ARCHIVE | Expected missing-file state. |

No probe is promoted to a maintained test in this repository. GitHub ruleset behaviour is outside the package test suite. The existing pull request test plan already records the post-merge operator checks.

## Nothing-to-do check

Each audience can tell the current and post-merge actions from the issue, the candidate file, and the author comment. The optional summary clarification is not required for that.
