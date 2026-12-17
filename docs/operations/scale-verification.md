---
title: Scale verification
summary: Guides maintainers through running the scale verification suite in Docker to validate invariants that only falsify at high write or graph counts.
type: how-to
visibility: public
created: 2026-12-04T15:34:17-08:00
---

# Scale verification

Pull request CI tests each invariant at the smallest scale that can falsify it. Some invariants are about scale itself: a cost that must not grow with the writer count, or a limit that only production values reach. Their full-scale witnesses run in a separate lane, so that they keep their guarantee without slowing every pull request ([#1341](https://github.com/git-stunts/git-warp/issues/1341)).

## Run the lane

```bash
npm run test:scale
```

The command runs every test under `test/scale/` in the COPY-based Docker image, with one worker. It needs no flag or setting. Pull request CI selects unit and integration tests and the coverage inventory without selecting `test/scale/`. The lane check covers the CI wiring. An unfiltered Vitest watch also discovers scale tests.

The `Scale verification` workflow (`.github/workflows/scale.yml`) runs the lane every day at 05:17 UTC on the default branch. Once the workflow is available on the default branch, select **Run workflow** on GitHub and choose the branch to test. With the CLI, replace `BRANCH` with that branch:

```bash
gh workflow run scale.yml --ref BRANCH
```

Before merging a change to a covered invariant, run the lane on the candidate branch. Use the local Docker command until the workflow is available on GitHub. Pull request CI does not run the scale lane.

## Witnesses in the lane

| Witness | Invariant | Pull request CI checks |
| --- | --- | --- |
| `test/scale/ObservationFrontierAnchors.scale.test.ts` | When the last of 70,000 writer heads changes, retaining the frontier adds 3 commits: one leaf anchor, one branch anchor and the carrier (#1197, D2). | The same invariant at 64 and 4,096 heads. |
| `test/scale/IndexShardNodeLifecycleCeiling.scale.test.ts` | The encoder accepts a lifecycle shard of 117,646 removed-node records within its 2,000,000-item limit and refuses one with 117,647 records. The accepted encoding is 18,411,322 bytes and exceeds the writer’s separate 16 MiB limit. | The same edge at an injected item limit that fits one record. |

## Add a witness

Add a scale witness only when scale is part of the invariant. First add a pull request test at the smallest scale that can falsify the same invariant, usually with the limit injected. Then put the full-scale case in `test/scale/` with a name that ends in `.scale.test.ts`. State the invariant and name the small-scale test in the file header, and add a row to the table above.

A scale witness that fails is a defect like any other test failure. Open an issue, and do not lower the scale to make the lane pass.
