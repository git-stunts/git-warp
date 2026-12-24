# Reconciliation notes

These notes are front-office adjudication after frozen testimony. They are not investigator testimony.

## ID mapping

| Global | Local | Mechanism |
| --- | --- | --- |
| F-1 | H-F-1, W-F-1 | Pull request summary says an external pull request can merge without maintainer review, while current external users have only read permission. |
| C-1 | H-C-1 | Diff adds only `.github/CODEOWNERS`. |
| C-2 | H-C-2 | File contains `* @flyingrobots`. |
| C-3 | H-C-3, M-A-1 | GitHub documents `*` as owner of everything. |
| C-4 | H-C-4, M-A-4 | `.github/CODEOWNERS` is the file GitHub will load. |
| C-5 | H-C-5, M-A-2 | `@flyingrobots` has admin/write. |
| C-6 | H-C-6, M-A-3, M-A-11 | Candidate file parses with no CODEOWNERS errors. |
| C-7 | H-C-7, M-A-6 | Ruleset requires code-owner review. |
| C-8 | H-C-8, M-A-5 | Gate activates only after the file is on `main`. |
| C-9 | H-C-9, M-A-7, M-A-8 | Current external contributor has read permission and no bypass. |
| C-10 | H-C-10 | Ruleset bypass remains for org admin and repository admin. |
| C-11 | H-C-11, M-A-10, M-A-12 | After merge, documented GitHub behaviour treats `@flyingrobots` as owner of every path and requires that review unless bypassed. |
| C-12 | H-C-12, M-A-9 | A non-bypassing actor cannot merge without that owner review, including through the merge queue, on the documented contract. |

## Finding adjudication

F-1 is CONFIRMED as wording imprecision. Severity INFORMATIONAL. The issue background states the actual gap: merge does not require maintainer review when other rules pass. No reader wrong-action was shown. Adverse-consequence rule: FOLLOW_UP, not REQUIRED_REPAIR. Optional PR-body clarification is not required for this decision.

No other finding is opened. Moriarty's M-F-1 and M-F-2 are coverage limits, not product findings.

## Disagreement

None remaining. Watson noted the summary wording; Holmes recorded the same imprecision; Moriarty did not treat it as a gate failure.

## Proposed decision before check

READY for the recorded scope, with visible coverage limits: post-merge review requests were not observed; CI was not assessed; GitHub App bypass was not enumerated.
