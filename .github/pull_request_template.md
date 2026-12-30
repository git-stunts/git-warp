## Summary

<!-- 1-3 bullet points describing the change -->

## Issue

<!-- Required: reference at least one same-repository GitHub Issue, e.g. Fixes #123 or Refs #123. Pull request references do not satisfy this gate. -->

## Changelog

<!--
Replace this comment. Write one line for each entry, "<Section>: <text>", or the single line "none".
Do not edit CHANGELOG.md: the release task generates it from this section.
Sections: `Release notes`, `Compatibility`, `Breaking`, `Added`, `Changed`, `Deprecated`, `Removed`,
`Fixed`, `Performance`, `Security`, `Packaging`, `Documentation`.
Example: "Fixed: A page no longer repeats an edge ([#123](https://github.com/git-stunts/git-warp/issues/123))."
-->

## Test plan

<!-- How was this tested? Name the tests. Do not copy coverage tables or package sizes: CI is the record. -->

## ADR checks

- [ ] This PR does **not** implement ADR 2 without satisfying ADR 3
- [ ] If this PR touches persisted op formats, I linked the ADR 3 readiness issue
- [ ] If this PR touches wire compatibility, I confirmed canonical-only ops are still rejected on the wire pre-cutover
- [ ] If this PR touches schema constants, I confirmed patch and checkpoint namespaces remain distinct
