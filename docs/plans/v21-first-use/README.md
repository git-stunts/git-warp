---
title: v21.0.0 executable first-use specifications
subtitle: Consumer smoke test and nine capability specifications for the v21 release gate
summary: Describes the harness invariants, isolation rules, and acceptance matrix for the ten executable v21.0.0 first-use specification files blocking release #1253.
type: reference
audience: git-warp maintainers, API implementers and CI engineers
visibility: public
status: draft
version: 1.0.0-draft
authors: [James Ross, ChatGPT 6.3 Astra, Gemini 4 Carbon]
created: 2026-12-12T07:35:00-08:00
related: [../v21-first-use-contract.md, git-stunts/git-warp#1048, git-stunts/git-warp#1055, git-stunts/git-warp#1253]
---

# v21.0.0 executable first-use specifications

> [!IMPORTANT]
> Status: **Phase 1 executable specification suite; not yet wired to runtime code on `main` (`2bb4c63ad`).** Every file under `examples/` targets the locked API in [`v21-first-use-contract.md`](../v21-first-use-contract.md) and fails until Phase 2 substrate work lands.

## 1. Suite layout and isolation

The specification suite separates the zero-prerequisite consumer smoke test (`00`) from the eight core capability tests (`01`–`08`) and isolates the optional Wesley integration (`09-wesley.ts`) so Wesley or Rust can never silently become a prerequisite for core users.

| File | Category | Capabilities verified |
| --- | --- | --- |
| [`examples/00-consumer-smoke/hello.mjs`](./examples/00-consumer-smoke/hello.mjs) | Consumer acceptance | Fresh `git init` (unborn `HEAD`, no global Git config), packed tarball install, `Warp.openLocal('tasks')`, `putNode`, `link`, `patchNode`, live `.get()`, historical `warp.at(planned.after)`, incoming edges, clean worktree & Git-safe replica refs |
| [`examples/01-hello.mjs`](./examples/01-hello.mjs) | Core workflow | `warp.id('task')` intra-batch linking, `createNode`, `putNode` replacement, `patchNode` with `Intent.unset()`, `unlink`, `nodes({ prefix, limit })`, `before`/`after` reads, `.get()` vs `.read()` parity, snapshot `.receipt` |
| [`examples/02-offline-writers.mjs`](./examples/02-offline-writers.mjs) | Multi-clone sync | Two independent clones + linked worktree all calling `warp.as('james')`, distinct persistent replica refs, explicit `+refs/warp/tasks/writers/*` refspec fetch, deterministic convergence |
| [`examples/03-plurality.mjs`](./examples/03-plurality.mjs) | Plurality | Concurrent register writes & remove-vs-edit races, `task.hasPlurality`, `prop('status').plurality()` (`RegisterPlurality`), `node(id).plurality()` (`Page<RegisterPlurality \| LifecyclePlurality>`), `overflow` vs `next` separation |
| [`examples/04-time-travel.mjs`](./examples/04-time-travel.mjs) | Historical cuts & retention | Multi-step `before`/`after` chain, `Coordinate.parse()` round-trip, `warp.pin()` / `warp.unpin()`, FIFO eviction returning `'unavailable-coordinate'` (never `null`), survival of pinned coordinates across `git gc --prune=now` |
| [`examples/05-strands.mjs`](./examples/05-strands.mjs) | Speculative work | `warp.fork('experiment-1', { from })`, isolated strand writes and reads leaving mainline unchanged, `draft.settle()` returning mainline `before`/`after` coordinates |
| [`examples/06-bounded-reads.mjs`](./examples/06-bounded-reads.mjs) | Bounded execution | `.select()` projection, cursor pagination (`limit`, `after: page.next`), tight `ReadBudget` returning `'budget-exhausted'` on `.read()` and throwing `WarpObstructionError` on `.get()`, zero whole-graph fallback |
| [`examples/07-access-control.mjs`](./examples/07-access-control.mjs) | Policy boundary | `Warp.open({ storage, graph, access })` with `@git-stunts/git-warp/policy`, `forObserver(id, { purpose, budget })`, read/write denial (`publicationStatus: 'unpublished'`), three-state `tryCommit()` + `reconcile()` |
| [`examples/08-validation.ts`](./examples/08-validation.ts) | Schema decoding | Zero-codegen TypeScript `{ parse }` validation via `.decode(TaskSchema)` narrowing `props` statically and returning `'validation-failed'` obstructions on schema drift |
| [`examples/09-wesley.ts`](./examples/09-wesley.ts) | Isolated Wesley integration | Structural acceptance of canonical `IntentDescriptor` (`schema: 'git-warp.intent/v1'`) emitted by a generated Wesley module without `instanceof` coupling or Wesley/Rust prerequisites for `00`–`08` |

_Table 1.1. The ten executable specification files defining the `v21.0.0` first-use acceptance gate._

Each file uses only Node.js built-ins and `@git-stunts/git-warp` public entry points so it runs unmodified inside an external packed-tarball consumer directory.

## 2. Phase 3 packed-artifact CI harness invariants

When Phase 3 promotes these specifications into the release gate blocking [#1253](https://github.com/git-stunts/git-warp/issues/1253), the Docker CI runner MUST execute them against the packed npm tarball (`npm pack`) in a clean directory outside the repository checkout under the following invariants:

1. **Zero external toolchains for `00`–`08`:** No `cargo`, `rustc`, or `wesley-cli` binary exists on `PATH`, and no code generation runs before execution.
2. **Hermetic fresh Git environment:** Every disposable repository is created with `git init`, starts with an unborn `HEAD`, has no `package.json`, and executes with `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`.
3. **Zero working-tree mutation:** Before and after graph operations, `HEAD` remains unborn (or unchanged where explicitly committed) and `git status --porcelain` remains empty.
4. **No private imports or workspace leakage:** Only published exports from `@git-stunts/git-warp`, `@git-stunts/git-warp/policy`, `@git-stunts/git-warp/advanced`, and `@git-stunts/git-warp/diagnostics` are imported; no relative repository imports are permitted.
5. **Whole-state materialization trap armed:** The harness verifies zero fallback to full-graph materialization across every read in `00`–`09`.
6. **Node 22 compatibility:** `00`–`07` execute cleanly as plain `.mjs` on every advertised Node 22 release without experimental flags; `08` and `09` execute under Node 22.18+ type-stripping and `tsc --strict`.
7. **README single-sourcing:** The 30-second snippet in root `README.md` is extracted or diff-checked directly against [`examples/00-consumer-smoke/hello.mjs`](./examples/00-consumer-smoke/hello.mjs).

These seven harness invariants turn developer experience into a non-regressing CI contract.

## 3. Colophon

This harness specification was drafted on 2026-12-12 by Gemini 4 Carbon from the rulings approved by James Ross and ChatGPT 6.3 Astra, and is pending human review.
