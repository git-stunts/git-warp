# Source-backed reference

This page is generated from source code. Do not edit the inventories by hand;
run `node scripts/check-source-backed-reference.ts --write` after changing a
public API export, CLI command, package entrypoint, or public error class.

## Package entrypoints

| Surface | Name | Target | Source |
| --- | --- | --- | --- |
| npm bin | `git-warp` | `./bin/git-warp` | `package.json#L23` |
| npm bin | `git-warp-v18-to-v19` | `./dist/scripts/v18-to-v19/migrate.js` | `package.json#L24` |
| npm bin | `git-warp-v20-to-v21` | `./dist/scripts/v20-to-v21/migrate.js` | `package.json#L25` |
| npm export | `.` | `types=./dist/index.d.ts; import=./dist/index.js; default=./dist/index.js` | `package.json#L28` |
| npm export | `./advanced` | `types=./dist/advanced.d.ts; import=./dist/advanced.js; default=./dist/advanced.js` | `package.json#L33` |
| npm export | `./diagnostics` | `types=./dist/diagnostics.d.ts; import=./dist/diagnostics.js; default=./dist/diagnostics.js` | `package.json#L38` |
| npm export | `./charts` | `types=./dist/charts.d.ts; import=./dist/charts.js; default=./dist/charts.js` | `package.json#L43` |
| npm export | `./testing` | `types=./dist/testing.d.ts; import=./dist/testing.js; default=./dist/testing.js` | `package.json#L48` |
| npm export | `./package.json` | `./package.json` | `package.json#L53` |
| JSR export | `.` | `./index.ts` | `jsr.json#L8` |
| JSR export | `./advanced` | `./advanced.ts` | `jsr.json#L9` |
| JSR export | `./diagnostics` | `./diagnostics.ts` | `jsr.json#L10` |
| JSR export | `./charts` | `./charts.ts` | `jsr.json#L11` |
| JSR export | `./testing` | `./testing.ts` | `jsr.json#L12` |

## Root API export surface

First-use product API: the `Warp` write and bounded `Optic` read surface with its receipts beside the legacy `Runtime` value, plus Lane, Intent, Observer, Observation, Reading, and Receipt types.

### Value exports

Source: `index.ts`. Count: 35.

```text
BudgetExhaustedObservationReceipt @ index.ts#L33
CancelledObservationReceipt @ index.ts#L30
CompleteCoverage @ index.ts#L39
CompletedObservationReceipt @ index.ts#L29
ContinuedCoverage @ index.ts#L40
Coordinate @ index.ts#L51
FailedObservationReceipt @ index.ts#L32
GitStorage @ index.ts#L45
GrantLimitedContinuedCoverage @ index.ts#L42
GraphReference @ index.ts#L69
IndeterminateWriteReceipt @ index.ts#L55
LiveGraphReference @ index.ts#L71
LoggerPort @ index.ts#L56
ObserverIdentity @ index.ts#L22
Optic @ index.ts#L19
OpticEdgeReading @ index.ts#L36
OpticReading @ index.ts#L35
OpticReceipt @ index.ts#L27
OwnedGraphReference @ index.ts#L70
PageSize @ index.ts#L38
PageSizeContinuedCoverage @ index.ts#L41
Purpose @ index.ts#L23
ReadBudget @ index.ts#L24
ReferenceSlotPlurality @ index.ts#L72
RefusedObservationReceipt @ index.ts#L31
RetainedWriteReceipt @ index.ts#L52
Runtime @ index.ts#L15
UnpublishedWriteReceipt @ index.ts#L54
UnretainedWriteReceipt @ index.ts#L53
Warp @ index.ts#L16
WarpAccessDenied @ index.ts#L49
WarpAccessPort @ index.ts#L46
WarpAddress @ index.ts#L18
WarpReadGrant @ index.ts#L25
WarpWriteGrant @ index.ts#L47
```

### Type exports

Source: `index.ts`. Count: 50.

```text
AuthoredWarp @ index.ts#L17
ContentAttachment @ index.ts#L101
ContentMetadataInput @ index.ts#L74
ContentOwnerDescriptor @ index.ts#L102
EntityAdmission @ index.ts#L90
EntityAdmissionInitialProperties @ index.ts#L91
EntityAdmissionInventoryCertificate @ index.ts#L97
EntityAdmissionOccurrenceReference @ index.ts#L92
EntityAdmissionOrdering @ index.ts#L93
EntityAdmissionOriginReading @ index.ts#L94
EntityAdmissionRepresentationReference @ index.ts#L95
Evidence @ index.ts#L66
EvidenceHandle @ index.ts#L66
Intent @ index.ts#L67
Lane @ index.ts#L73
LogFields @ index.ts#L58
LogFieldValue @ index.ts#L59
Observation @ index.ts#L76
ObservationReceipt @ index.ts#L77
ObservationStatus @ index.ts#L78
ObservedWarp @ index.ts#L21
Observer @ index.ts#L79
ObserverCardinality @ index.ts#L80
OpticAnswer @ index.ts#L37
OpticObservation @ index.ts#L34
OpticQuery @ index.ts#L20
OpticReceiptStatus @ index.ts#L28
PageContinuation @ index.ts#L43
ReadAccounting @ index.ts#L44
Reading @ index.ts#L81
ReadingCoordinate @ index.ts#L83
ReadingValue @ index.ts#L84
Receipt @ index.ts#L98
RepairHint @ index.ts#L99
RuntimeOpenOptions @ index.ts#L65
StagedContent @ index.ts#L75
SupportReport @ index.ts#L85
Tick @ index.ts#L88
WarpOpenOptions @ index.ts#L57
WarpReadRequest @ index.ts#L26
WarpWriteBudget @ index.ts#L48
WarpWriteRequest @ index.ts#L50
WitnessReference @ index.ts#L86
WriteAdmission @ index.ts#L61
WriteAdmissionKind @ index.ts#L61
WriteIntentInput @ index.ts#L68
WriteOccurrence @ index.ts#L62
WritePublication @ index.ts#L63
WriteRace @ index.ts#L64
WriteReceipt @ index.ts#L60
```

## Advanced export surface

Bounded formal reads and runtime-backed construction for generated SDK infrastructure.

### Value exports

Source: `advanced.ts`. Count: 11.

```text
captureCoordinate @ advanced.ts#L9
Coordinate @ advanced.ts#L10
createEdgeContentObserver @ advanced.ts#L35
createEntityAdmissionInventoryObserver @ advanced.ts#L18
createManyObserver @ advanced.ts#L15
createNodeContentObserver @ advanced.ts#L35
createObserver @ advanced.ts#L16
intent @ advanced.ts#L12
Optic @ advanced.ts#L11
reading @ advanced.ts#L13
requireEntityAdmissionInventoryCertificate @ advanced.ts#L19
```

### Type exports

Source: `advanced.ts`. Count: 10.

```text
NeighborhoodOpticCompleteness @ advanced.ts#L23
NeighborhoodOpticEdge @ advanced.ts#L24
NeighborhoodOpticReadDirection @ advanced.ts#L25
NeighborhoodOpticReadOptions @ advanced.ts#L21
ReadIdentityFrontierEntry @ advanced.ts#L29
ReadIdentityIndexShard @ advanced.ts#L30
ReadIdentityOptions @ advanced.ts#L31
ReadIdentityTailWitness @ advanced.ts#L32
WarpWorldlineCoordinateFrontierEntry @ advanced.ts#L20
Witness @ advanced.ts#L28
```

## Diagnostics export surface

Operator inspection helpers that consume public receipt handles.

### Value exports

Source: `diagnostics.ts`. Count: 1.

```text
inspectReceipt @ diagnostics.ts#L30
```

### Type exports

Source: `diagnostics.ts`. Count: 2.

```text
ReceiptInspection @ diagnostics.ts#L19
ReceiptSubstrateInspection @ diagnostics.ts#L14
```

## Charts export surface

Bounded graph-shaped derived Observers and Reading values.

### Value exports

Source: `charts.ts`. Count: 3.

```text
graph @ charts.ts#L9
GraphNeighborhoodChart @ charts.ts#L10
GraphNeighborhoodEdge @ charts.ts#L11
```

### Type exports

Source: `charts.ts`. Count: 4.

```text
GraphChartObservers @ charts.ts#L13
GraphNeighborhoodChartOptions @ charts.ts#L16
GraphNeighborhoodEdgeOptions @ charts.ts#L17
GraphNeighborhoodOptions @ charts.ts#L14
```

## Testing export surface

Disposable real-Git Runtime harnesses for consumer tests.

### Value exports

Source: `testing.ts`. Count: 4.

```text
createRuntimeHarness @ testing.ts#L17
createRuntimeHarnessWithHost @ testing.ts#L23
overrideWarpComposition @ testing.ts#L29
SelectionDirectoryLayout @ testing.ts#L32
```

### Type exports

Source: `testing.ts`. Count: 4.

```text
RuntimeHarness @ testing.ts#L25
RuntimeHarnessHost @ testing.ts#L26
RuntimeHarnessOptions @ testing.ts#L27
WarpCompositionOverrideOptions @ testing.ts#L30
```

## CLI command registry

| Command | Handler | Source |
| --- | --- | --- |
| `observe` | `handleObserve` | `bin/cli/commands/registry.ts#L34` |
| `receipt` | `handleReceipt` | `bin/cli/commands/registry.ts#L35` |
| `doctor` | `handleDoctor` | `bin/cli/commands/registry.ts#L36` |
| `repair` | `handleRepair` | `bin/cli/commands/registry.ts#L37` |
| `audit` | `handleAudit` | `bin/cli/commands/registry.ts#L38` |
| `mcp` | `handleMcp` | `bin/cli/commands/registry.ts#L39` |

Structured CLI errors retain `{ error: { code, message, cause? } }`.
Additive `typedCode`, bounded `causes`, and `truncated` fields preserve typed
diagnostics without dumping raw metadata. The CLI failure codec owns encoding.

Source: `src/infrastructure/adapters/CliFailureCodecAdapter.ts#L37`.

## Public error classes

The v19 package root does not export error constructors.
