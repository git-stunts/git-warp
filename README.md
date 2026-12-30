---
title: git-warp
summary: Introduces git-warp, a Git-native runtime for shared causal history, with quick links to installation, core concepts, and public documentation.
type: explanation
visibility: public
created: 2026-01-07T19:47:00-08:00
---

<div align="center">
  <img alt="git-warp" src="https://github.com/user-attachments/assets/355c82d9-88f1-4477-b9dd-5d8d855598ec" />
<p><strong>Write intents. Observe lanes. Keep receipts.</strong></p>
<p><strong>A runtime for shared causal history.</strong></p>
<p>Offline-first, multi-writer, deterministic, and built for provenance-aware applications.</p>
</div>

<p align="center">
<a href="https://github.com/git-stunts/git-warp/actions/workflows/ci.yml">
<img alt="CI" src="https://github.com/git-stunts/git-warp/actions/workflows/ci.yml/badge.svg" />
</a>
<a href="https://opensource.org/licenses/Apache-2.0">
<img alt="License" src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" />
</a>
<a href="https://www.npmjs.com/package/@git-stunts%2Fgit-warp">
<img alt="npm version" src="https://badge.fury.io/js/%40git-stunts%2Fgit-warp.svg" />
</a>
</p>

`git-warp` is a runtime for storing and observing **causal history**. Its current durable storage substrate is Git.

Instead of treating a graph as one big in-memory object, `git-warp` treats history as the source of truth. Reads are bounded views over that history, and writes are appended as patches. It is one runtime in the [Continuum](https://github.com/flyingrobots/continuum) stack ([more below](#continuum)).

If that sounds abstract, the short version is:

- You can work **offline**.
- Multiple writers can contribute **without central coordination**.
- Concurrent histories are **classified deterministically** before settlement.
- Every value keeps **provenance**.
- Reads are designed to stay **bounded**, not accidentally materialize everything.

## What it does

`git-warp` provides a causal history substrate and read/runtime layer for intent-oriented applications.

It lets you:

- Write intents into a shared causal log.
- Observe the latest visible state through bounded lane observers.
- Read historical ticks without rewriting history.
- Use observers and apertures to control what a reader can see.
- Keep provenance attached to values and outcomes.
- Sync through normal Git transport.

## Latest release: v20.0.0

`v20.0.0` provides bounded allocation and admission work, restored node and edge byte attachments, and a breaking node-property lifecycle interpretation.

The Runtime, Lane, Intent, Observer, Observation, Reading and Receipt grammar remains. Stage attachment bytes through a Lane, publish supported ordered intents, then observe metadata and open cancellable streams. Byte assets do not establish recursive graph ownership or a new indexed storage format.

Upgrade all readers and writers together. Node removals now retain a node-wide LWW clear independently of surviving concurrent membership; old clients are not fenced and can interpret identical history differently. Preserve old receipts and hashes with their original interpreter, and rebuild derived checkpoints from patches. See [v20 upgrade guidance](https://github.com/git-stunts/git-warp/blob/v20.0.0/docs/migrations/v19/README.md#upgrade-v19-to-v20). Authoritative Git history is unchanged by this interpretation upgrade.

An omitted `checkpointPolicy` still defaults to `{ every: 64 }`; `null` opts out. The Entity surface and its inventory remain an **unofficial, unstable** preview. New inline binary properties and atomic writes have explicit refusal budgets; attachments use the streaming asset path instead of oversized inline values.

Retained v18 state still requires the safe v18-to-v19 migration before opening. The [v19.1.0 architecture and performance witness](https://github.com/git-stunts/git-warp/blob/7b43e330cefd1c15584e2262c4fac571e5893709/docs/topics/v19-1-performance-architecture-witness.md) records that historical release, not new v20 measurements. Current changes and compatibility are recorded in [CHANGELOG.md](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/CHANGELOG.md).

## Quick install

### Native application use

Use Node.js 22 or newer and make Git available on `PATH`. Install the published package in your application, then check its local CLI:

```bash
node --version
git --version
npm install @git-stunts/git-warp
npx --no-install git-warp --help
```

The package is ESM. Import `Runtime` from `@git-stunts/git-warp`; advanced builders have the supported `@git-stunts/git-warp/advanced` export. A registry install supplies the published version, not unreleased capabilities described by a newer source checkout. Before opening retained v18 data, follow the migration requirement below.

### Docker from source

For a disposable CLI environment built from a checkout, install Docker and Git:

```bash
git clone https://github.com/git-stunts/git-warp.git
cd git-warp
docker build --file docker/Dockerfile.node22-slim --tag git-warp:local .
docker run --rm --init git-warp:local git-warp --help
```

The image copies source and creates its own Git repository; these commands do not mount a host repository. This runs checkout code, not a published image or a registry-release verification. Data created in the disposable container is removed with it; use the native application path for your persistent repository.

### Contributor setup and tests

Source development uses a current Node.js 22 release (at least 22.18), npm 10, Git and Docker. The source scripts depend on Node's [default TypeScript execution](https://nodejs.org/en/blog/release/v22.18.0). In your clone:

```bash
npm ci
npm run test:local
```

`npm ci` runs the source `prepare` script, which installs the reviewed trailer-codec declarations after validating package identity, version and payload content, then sets up Git hooks. Failed declaration writes never publish partial declarations; repeats preserve identical declarations and refuse conflicting files. Cleanup failures are reported, while a complete file already published remains usable on retry. Hook setup can change the enclosing repository's local `core.hooksPath` to `scripts/hooks`; linked worktrees share that local setting. It preserves existing custom/global/worktree overrides and migrates recognized legacy local paths. Run it only in the intended source clone, not from an installed dependency inside an application repository. Package use does not require manually running `npm run setup:hooks`.

Contributor tests, benchmarks, smoke tests and coverage execute in COPY-based Docker containers. The npm test commands arrange this isolation; do not invoke test runners directly on the host or mount host Git repositories into test containers. For installed-package acceptance from source, run `bash scripts/run-in-docker.sh bash scripts/smoke-packed-artifact.sh`.

The COPY-based runner stages its build context from Git's indexed paths using working-tree bytes. Stage new files before testing them; unstaged edits to tracked files are included. Untracked files and locally excluded logs are omitted. A failed Git inventory or a symlinked parent directory refuses the run before Docker starts. Direct Compose invocations retain their own contexts.

For a run with no network at all, use the hermetic service. It mounts no host path, and its image build fails if any repository in the image has a Git remote:

```bash
docker compose -f docker/docker-compose.hermetic.yml run --build --rm test \
  npx vitest run test/unit/scripts/docker-source-context.test.ts
```

Its default context is the checkout root, filtered only by `.dockerignore`. Set `GIT_WARP_DOCKER_CONTEXT` to a copy of the tracked files to leave untracked files out of the image as well.

## v19 First-Use API

Application code enters through one production composition root. Wesley-generated domain modules provide the validated intents and observers for an application.

> [!IMPORTANT]
> A repository with retained v18 state must be migrated before a newer version opens it. This package does not have that tool. Stop every v18 writer, back up the repository, and run the tool of the published `v20.0.0` package:
>
> <!-- v18-to-v19-cli: example promote literal -->
> ```bash
> npm exec --package=@git-stunts/git-warp@20.0.0 -- git-warp-v18-to-v19 \
>   --repo /path/to/repository \
>   --graph <graph-name>
> ```
>
> The command discovers graph namespaces, previews capacity and mutations, and asks for confirmation before completing its scratch proof and guarded promotion in one pass. Use `--dry-run` only for a disposable rehearsal; a later migration must repeat that work. The runtime fails closed with `E_SUBSTRATE_MIGRATION_REQUIRED` until promotion succeeds. Then migrate the graph to v21. Keep the additive recovery refs until application reads, writes, and backups are independently verified. A repository of v16 or v17 takes the same path. See [Start from an older version](docs/migrations/v21/README.md#start-from-an-older-version).

```typescript
import { GitStorage, RetainedWriteReceipt, Runtime, Warp, WarpAddress } from '@git-stunts/git-warp';
import { users } from './generated/users.generated.js';
import { access } from './access.js'; // your WarpAccessPort

const warp = await Warp.open(WarpAddress.of(GitStorage.root(), 'events'), access);
const write = await warp.as('agent-1').execute(
  users.intents.assignRole({
    subject: 'user:alice',
    role: 'admin',
  })
);
if (!(write instanceof RetainedWriteReceipt)) {
  throw new Error(`write was not retained: ${write.constructor.name}`);
}
await warp.close();

// Optic reads answer node and property questions (#1052).
// Generated Observers still read through Runtime.
const runtime = await Runtime.open({ at: '.', writer: 'agent-1' });
const events = await runtime.lane('events');
const observation = events.observe(users.observers.roleOf({ subject: 'user:alice' }));

for await (const reading of observation) {
  console.log(reading.value);
}

const observeReceipt = await observation.receipt;
if (observeReceipt.status !== 'completed') {
  console.error(observeReceipt.reason, observeReceipt.repairHints);
}

await runtime.close();
```

`Runtime.close()` releases local resources only. It does not delete lanes, rewrite history, or change retention anchors.

The v18 graph-first API is not exported in v19. Migrate uses of `openWarpWorldline()`, `openWarpGraph()`, `WarpApp`, `WarpCore`, `GitGraphAdapter`, patch builders, and graph operation creators before upgrading.

### Bounded Reads

The v19 public API names reusable bounded questions as observers. Formal coordinate and optic access lives under `advanced`; receipt inspection lives under `diagnostics`. Support-plan and host machinery stay behind the runtime.

- An **observer** is a reusable bounded execution plan.
- An **observation** is one execution that streams readings and leaves a receipt.
- A **reading** is one bounded value emitted by an observation.
- An **optic** is the formal execution shape used by expert and proof-oriented surfaces.
- A **coordinate** is formal evidence position; first-use code should see `tick` and receipt handles before coordinate machinery.
- Missing support should produce an honest receipt status, not a silent whole-history materialization.

Prepare a missing bounded basis with `git warp repair --lane <name> --action materialization`. Inspect the local Runtime boundary with `git warp doctor --lane <name>`; physical cache repair remains owned by git-cas.

<details>
<summary><h4>For the Nerds™: Optics</h4></summary>

> In category theory, an **optic** from a whole $(S, T)$ to a part $(A, B)$ is an element of a coend — an existential package over a _residual_ object $M$:
>
> $$\mathrm{Optic}\big((S,T),\,(A,B)\big) \;=\; \int^{M} \mathcal{C}\!\left(S,\; M \otimes A\right) \times \mathcal{C}\!\left(M \otimes B,\; T\right)$$
>
> That is a focus $S \to M \otimes A$ paired with a put-back $M \otimes B \to T$, where $M$ — everything you _didn't_ look at — is sealed inside the existential and never named.
>
> git-warp's read model is the read-only half. The whole $S$ is a **coordinate** (a reading over causal history); the part $A$ is the bounded question (`.node()`, `.prop()`, a traversal); the residual $M$ is the rest of history you deliberately do not materialize. The **bounded support rule** is that $M$ made small and explicit, and `prepareOpticBasis()` is the witness that a lawful factorization $S \to M \otimes A$ exists at the chosen coordinate. No witness ⇒ `E_OPTIC_NO_BOUNDED_BASIS`: the runtime refuses the read rather than collapsing $M$ back into the whole graph.
>
> And `.node("user:alice").prop("role")` is literal **optic composition** — composing optics tensors their residuals ($M_1 \otimes M_2$), so a chained read stays bounded by construction.

</details>

### Bounded reads in practice

The root API executes bounded observers and reports the support actually used through readings and receipts. The removed `openWarpGraph()` and `openWarpWorldline()` paths are migration source material, not a second application API.

See the [v19 API vocabulary checkpoint](https://github.com/git-stunts/git-warp/tree/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/api), the [v19 migration guide](docs/migrations/v19/), and [Optic reads](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/optic-reads.md) for the model.

## Core ideas

git-warp's concepts span how history is **written**, **positioned**, **read**, **accelerated**, **proven**, and **persisted**. The map marks runtime posture directly. Status markers: no mark = **shipped** runtime truth, `~` = **transition** (the noun exists but is narrower than its canonical meaning), `*` = **target** (intended architecture, not yet a first-class runtime concept).

```mermaid
mindmap
  root((git-warp))
    Write
      Patch
      Worldline ~
      Live strand ~
      Braid *
    Position
      Coordinate ~
      Frontier ~
      Ceiling
      Tick ~
    Read
      ProjectionHandle
      Observer ~
      Aperture ~
      Optic ~
      Optic basis
    Support
      Bounded support rule ~
      Causal index ~
      Support fragment ~
      Materialization plan *
    Prove
      Witness *
      TickReceipt
      GraphDiff ~
      Suffix admission shell ~
    Persist
      Snapshot
      State cache
      Checkpoint ~
```

| Concept                              | Status     | One-line meaning                                                                                                                     |
| ------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Patch**                            | shipped    | An appended claim about a bounded causal site; never rewritten.                                                                      |
| **Worldline**                        | transition | The named causal history a writer commits to and readers observe.                                                                    |
| **Live strand**                      | transition | A strand over a live parent basis plus its own owned overlay divergence.                                                             |
| **Braid**                            | target     | A composition of lanes; common-basis braid validation is not yet shipped.                                                            |
| **Coordinate**                       | transition | A comparable read point: a causal basis plus a ceiling.                                                                              |
| **Frontier**                         | transition | The causal basis — which history has been observed (writer tips / version vectors).                                                  |
| **Ceiling**                          | shipped    | The upper replay boundary on a coordinate or lane.                                                                                   |
| **Tick**                             | transition | One atomic admitted history step on a lane.                                                                                          |
| **ProjectionHandle**                 | shipped    | A pinned read handle returned by `live()` and `seek()`.                                                                              |
| **Observer**                         | transition | A read surface that answers a question through an aperture.                                                                          |
| **Aperture**                         | transition | The `{ match, expose, redact }` policy bounding what an observer sees.                                                               |
| **Optic**                            | transition | A first-class runtime read-intent noun used by fluent optic reads; native Continuum transport remains future work.                   |
| **Optic basis**                      | shipped    | Verified bounded evidence (`prepareOpticBasis()`) that an optic read is answerable without full materialization.                     |
| **Bounded support rule**             | transition | The smallest causally sufficient support set to answer an optic honestly.                                                            |
| **Causal index**                     | transition | A rebuildable acceleration structure that finds support without whole-graph discovery.                                               |
| **Support fragment**                 | transition | A cached partial materialization keyed by support and coordinate (cache storage pending).                                            |
| **Materialization plan**             | target     | The plan deciding receipts vs. indexes vs. fragments vs. replay vs. full state.                                                      |
| **Witness**                          | target     | Minimal information sufficient to justify a local change result.                                                                     |
| **TickReceipt**                      | shipped    | The operational envelope recording what happened for one admitted step.                                                              |
| **GraphDiff**                        | transition | A first-class "what changed between these coordinates?" result.                                                                      |
| **Witnessed suffix admission shell** | transition | Observer-readable import/export envelope for a transported suffix; live Echo/git-warp network exchange remains Continuum stack work. |
| **WarpStateSnapshot**                | shipped    | A persisted materialized graph state at a coordinate.                                                                                |
| **WarpStateCache**                   | shipped    | The owning system for persisted and in-memory snapshot reuse.                                                                        |
| **Checkpoint**                       | transition | A pinned snapshot protected from ordinary eviction.                                                                                  |

The topic pages own the current explanations for these nouns. Exact API, CLI, schema, and error inventories should be generated or coverage-checked rather than maintained as long-form prose; see the generated [source-backed reference](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/reference.md).

> `Optic` is now a reified runtime noun for the public read path. The fluent API lowers into a frozen `Optic` value before execution; see [Optic reads](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/optic-reads.md).

## How it works

### Deterministic and offline-first

Writers can make independent changes without a central coordinator. Admission first classifies how their histories meet: direct extension, lawful plurality, exclusive conflict, or obstruction. For the same admitted patch set and law, deterministic reducers produce the same visible result.

<details>
<summary><h4>For the Nerds™ — CRDT join is a domain law</h4></summary>

> When a domain defines a **join-semilattice** $(L, \sqcup)$, its lawful settlement reducer has a least upper bound for each pair in that domain. The join remains idempotent, commutative, and associative:
>
> $$x \sqcup x = x \qquad x \sqcup y = y \sqcup x \qquad (x \sqcup y) \sqcup z = x \sqcup (y \sqcup z)$$
>
> Those laws allow that domain to reconcile independently delivered updates:
>
> - **commutativity** ⇒ writers can apply each other's patches in any order,
> - **associativity** ⇒ they can batch them however the network delivers them,
> - **idempotence** ⇒ re-delivering the same patch is harmless.
>
> Git-warp does not require every pair of concurrent histories to have such a join. It first classifies admission as **derived**, **plural**, **conflict**, or **obstruction**. A settlement law may use a CRDT join for lawful plural histories; another law may preserve plurality or require explicit conflict resolution. Automatic merge is a policy with algebraic obligations, not a universal property of all causal history.

</details>

### Append-only

History is never rewritten. New claims are appended to Git refs under `refs/warp/...`.

### Provenance-aware

Every visible value traces back to the patch that produced it.

### Bounded reads

The runtime is designed so reads stay scoped. It avoids the “just materialize the whole graph” footgun.

<details>
<summary><h4>For the Nerds™ — A causal cone is a down-set</h4></summary>

> History is a **poset** $(H, \preceq)$ under causal precedence (Git's parent edges give the Hasse diagram). A **coordinate** picks a _consistent cut_: a down-closed set, i.e. a **down-set / order ideal**
>
> $$\downarrow\! C \;=\; \{\, x \in H \mid x \preceq c \text{ for some } c \in C \,\}.$$
>
> A **frontier** is that cut's boundary — an **antichain** of writer tips, the maximal elements of the ideal.
>
> A read's **causal cone** $D(v) = {\downarrow}\{v\}$ is the down-set generated by $v$: everything that could have influenced it, and nothing that couldn't. Well-foundedness alone does not make that cone finite. A bounded read exists when the runtime establishes finite causal support through its optic basis. The **bounded support rule** is the claim "this optic's answer factors through that finite support in $D(v)$, so materializing the rest of $H \setminus D(v)$ is unnecessary."

</details>

### Holographic history

History keeps per-entity provenance, so a single node's backward causal cone can be reconstructed and replayed on its own: `provenance.materializeSlice(nodeId)` loads only the cone's patches, never the whole graph. This slice path is currently classified as a **diagnostic** read, not a first-use application API.

The broader worldline-wide direction is still narrower than the doctrine: live strands and support fragments have runtime footholds, but support-fragment cache storage, plan-driven fragment execution, and full holographic worldline reads are not first-use shipped paths. See [Runtime posture](#runtime-posture), [Optic reads](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/optic-reads.md), and [Strands](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/strands.md).

## API surface

Applications write through the root `Warp` value and read node presence and properties through `Optic(warp.forObserver(observer))`. Generated Observers keep the `Runtime` read path until the rest of [#1052](https://github.com/git-stunts/git-warp/issues/1052) lands ([#1048](https://github.com/git-stunts/git-warp/issues/1048)). Generated SDKs provide domain-specific intents and observers; lanes stream readings and leave receipts. The v18 `openWarpWorldline()` and `openWarpGraph()` package entry points are removed. Operator code uses explicit diagnostic APIs instead of a graph-first compatibility bag.

## Architectural moments

Internally, the runtime still has four architectural moments:

| Moment     | Capabilities                           | What it does                                           |
| ---------- | -------------------------------------- | ------------------------------------------------------ |
| Commitment | `patches`, `strands`, `comparison`     | Admits claims into frontier-relative truth             |
| Folding    | `checkpoint`                           | Re-expresses admitted history as operational artifacts |
| Revelation | `query`, `subscriptions`, `provenance` | Exposes admitted truth under bounded rights            |
| Governance | `sync`                                 | Transports and admits remote suffixes                  |

Deprecated migration code may still encounter the old graph-first names for these moments. Do not introduce those names in new root-level application code.

## Why Git

Git and WARP fit together because both are:

- append-only in spirit.
- content-addressed.
- distributed and multi-writer.
- history-preserving.

Each writer appends patch commits under `refs/warp/<graph>/writers/<writerId>`. The refs stay outside normal branch history, so graph history stays separate from your checked-out source tree. Patch commits may carry patch and content trees; the isolation comes from refs and Git plumbing, not from pretending every data commit is empty. Sync uses normal `git push` and `git fetch` over the WARP refs.

<details>
<summary><h4>For the Nerds™ — Git as a Merkle DAG, patches as a free monoid</h4></summary>

> Git's object store is a **Merkle DAG**: every object is named by the hash of its content, so a commit's id transitively fixes its entire history. That gives **structural sharing** (equal subhistories are stored once — hash-consing) and **tamper-evidence** for free: change one byte upstream and every downstream id changes.
>
> `git-warp` leans on two consequences. First, each writer's chain at `refs/warp/<graph>/writers/<writerId>` is the **free monoid** $(W^{*},\, \cdot,\, \varepsilon)$ on that writer's claims $W$ — append-only concatenation $\cdot$, empty history $\varepsilon$ as identity, no rewriting. Second, the commits live on WARP refs rather than source-tree refs, so graph history rides Git's transport and dedup without touching your working tree. Admission and settlement law live one layer above this; Git supplies the verifiable spine.

</details>

## Continuum

`git-warp` is one runtime in the [Continuum](https://github.com/flyingrobots/continuum) stack. Continuum is **not** a runtime, database, or storage engine — it is the shared **boundary protocol** that lets independent runtimes, apps, debuggers, and agents exchange _witnessed history_ instead of copying one database or scraping UIs.

Continuum's model shift is the same one git-warp is built on:

> The graph is a coordinate chart over witnessed causal history. History is the territory; state is a policy-relative materialized view; files are readings; writes are intents; admission is witnessed.

Its shared vocabulary is **Intent → Admission → Witness → Reading**:

- **Intent** — "I want to do this" (a submitted patch).
- **Admission** — the runtime decides whether it can happen.
- **Witness** — evidence for the decision (receipts, provenance).
- **Reading** — one lawful view of the resulting history (worldlines, optics, observers).

In the stack, **git-warp and Echo own runtime truth**, while Continuum owns the boundary language and proof posture that lets those runtimes cooperate across the network.

## When to use it

| Use case                                  | Fit                             |
| ----------------------------------------- | ------------------------------- |
| Offline-first multi-writer causal history | Strong                          |
| Agent/tool substrate with causal history  | Strong                          |
| Graph-shaped views under explicit law     | Strong                          |
| Speculative lanes for what-if exploration | Strong                          |
| High-throughput real-time execution       | Use Echo instead                |
| General-purpose OLTP                      | Use Postgres                    |
| Full-text search / analytics              | Use purpose-built engines       |
| Time-travel debugging UI                  | Use warp-ttd on top of git-warp |

## Runtime posture

The v19 migration guide records removed graph-first names, worldline reads, coordinates, reified optics, and observer apertures for migration context. They are not package-level application paths. `GitWarpWitnessedSuffixAdmissionShell` is a transition runtime envelope, not proof of live network exchange. Native Continuum witnesshood, remote optic transport, common-basis braid validation, live Echo/git-warp suffix exchange, support-fragment cache storage, and plan-driven fragment execution remain outside the first-use shipped path unless their own docs say otherwise.

## Documentation

- [Topics](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/README.md) — task-oriented documentation map
- [v19 API reflection](https://github.com/git-stunts/git-warp/tree/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/api) — current public API direction
- [v19 migration guide](docs/migrations/v19/) — graph-first API replacement
- [Optic reads](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/optic-reads.md) — bounded read-model context
- [Strands](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/strands.md), [Sync](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/sync.md), and [CLI](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/cli.md) — runtime and operator paths
- [Git substrate](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/git-substrate.md), [Content and CAS](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/content-and-cas.md), and [Continuum boundary](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/continuum-boundary.md) — substrate and boundary explanations
- [Operations](https://github.com/git-stunts/git-warp/tree/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/operations) and [Troubleshooting](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/troubleshooting.md) — maintenance and recovery workflows
- [Architecture](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/ARCHITECTURE.md) — hexagonal layers and admission kernel

---

## FAQ

### What is `git-warp`, really?

A Git-native causal history runtime. It stores graph-shaped data as an append-only log of patches in Git refs, then provides safe, bounded reads over that history.

It is deliberately "weird": optimized for offline-first, multi-writer, provenance-first use cases rather than high-throughput OLTP.

### How does it differ from a normal CRDT or graph database?

It is a causal-history runtime that can host CRDT reducers where the domain law admits an automatic join. It adds bounded reads, explicit admission, provenance, plurality, conflict, and obstruction rather than assuming every concurrent pair must merge.

Git supplies durable transport and content addressing. Optics and coordinates keep reads scoped instead of materializing the entire graph.

### What does the data model look like?

**Nodes**, **properties**, and **directed edges** identified by stable string IDs. Changes are additive patches that are never rewritten. See [Getting started](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/getting-started.md).

### Can multiple people/agents write at the same time?

Yes — independently, even fully offline. Admission classifies concurrent histories deterministically. Non-interfering histories may remain plural or be settled by a domain law; exclusive conflicts require resolution, and obstructions do not enter history. No global lock is required.

### How do I install and set it up?

Start with [Quick install](#quick-install) for native package use, a disposable Docker CLI, and isolated contributor tests. Full application setup: [Getting started](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/getting-started.md).

### How does syncing work?

Standard Git (`push`/`fetch`/`pull`). Patches live under `refs/warp/...`.

### How are reads secured/filtered?

**Observers** + **Apertures** with `{ match, expose, redact }` policies for different views over the same history.

### Is it production ready?

Check [CHANGELOG.md](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/CHANGELOG.md), the topic docs, and the package registry for release and surface status. The README does not carry live release gates.

### What about performance and scale?

The exact merged-main v19 release gate measured its representative migrated-v18 retained scan at 31.1–32.1% lower wall time, 20.0–21.3% lower operation CPU, and 46.6% fewer Git commands than v18.2.1. A separate 256 MiB logical Observer stream completes under a 64 MiB old-space cap. These are bounded workload contracts, not a claim that every repository or query has the same speedup. For high-frequency real-time execution, use **[Echo](https://github.com/flyingrobots/echo)**.

### How does it relate to Echo and Continuum?

- **`git-warp`**: Offline-first/Git-native ("the weird one").
- **[Echo](https://github.com/flyingrobots/echo)**: Primary high-throughput runtime.
- **[Continuum](https://github.com/flyingrobots/continuum)**: Boundary protocol for witnessed history exchange.

### Do I have to understand category theory/optics?

No. The fluent API is practical; theory is optional.

### What if I have existing data?

Migration tools and diagnostic surfaces exist. See [Operations](https://github.com/git-stunts/git-warp/tree/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/operations) and [Git substrate](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/git-substrate.md).

### Can I use it with my existing Git repository?

Yes. Graph history lives under WARP refs such as `refs/warp/<graph>/writers/<writerId>`, separate from branch refs and the checked-out worktree.

### Where can I get help?

[docs/topics/](https://github.com/git-stunts/git-warp/blob/530b1b5eac0320dafc99132669c1657e7fbe4272/docs/topics/README.md), [Issues](https://github.com/git-stunts/git-warp/issues).

---

## License

[Apache-2.0](./LICENSE) Copyright © 2026 James Ross • [FlyingRobots](https://github.com/flyingrobots)

---

<p align="center">
<sub>Built by <a href="https://github.com/flyingrobots">FLYING ROBOTS</a></sub>
</p>

### Unreleased lifecycle compatibility

The next major lifecycle contract separates observed-remove node membership from node-wide LWW property clearing. A qualifying removal permanently hides registers ordered before its clear EventId, including unobserved concurrent writes; adding the node asserts membership without restoring cleared contents. Readings and observation receipts identify `observed-remove/node-lww-clear`. Upgrade interpreters together and rebuild derived checkpoints from patches; identical Git history does not imply identical readings across this change. Property reclamation retains clear and membership evidence; neither GC nor checkpoint creation retires membership tombstones. Total metadata remains unbounded. Reopened public writers automatically capture a bounded journal observation for node removal and restore their persisted addition counter. Requests outside the bounded profile refuse without whole-graph fallback.
