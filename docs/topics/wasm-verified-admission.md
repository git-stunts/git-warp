---
title: Wasm-verified admission port (WasmVerifiedAdmissionPort)
summary: Documents the WasmVerifiedAdmissionPort compatibility boundary between external WebAssembly lowerers and WarpWorldline admission.
type: reference
visibility: public
created: 2026-06-28T09:46:08-07:00
---

# Wasm-verified admission port (`WasmVerifiedAdmissionPort`)

`WasmVerifiedAdmissionPort` is a compatibility boundary between external WebAssembly lowerers (such as Edict's `xyph-target-lowerer.wasm`) and `WarpWorldline`. The current implementation provides a narrow trusted-module gate; it is not cryptographic report authentication.

```mermaid
flowchart TD
    subgraph WasmPlugin [External Wasm Lowerer]
        P1[Canonical CBOR Intent] -->|Admit Request| A1[WasmVerifiedAdmissionPort]
        P2[Verifier Report Claim] -->|Evidence| A1
    end

    subgraph GitWarpAdmission [Git-Warp Admission Portal]
        A1 -->|Check Configured Verifier Policy| V1[WasmVerifiedAdmissionService]
        V1 -->|Validates Precommit Guards| W1[WarpWorldline]
        W1 -->|Journal Extended| O1[IntentAdmissionReceipt: Derived]
        W1 -->|Gate Failed| O2[IntentAdmissionReceipt: Obstruction]
    end
```

## Architectural contract

The `WasmVerifiedAdmissionPort` abstract class defines the contract for admitting Wasm-lowered intents accompanied by verifier report claims:

### 1. `admitWasmIntent()`

Accepts a `WarpIntentDescriptor` and a `WasmVerifierReport`. The caller that composes the compatibility service must supply a `verifierPolicy` with one `trustedWasmDigest`. The service has no built-in trust anchor and no default policy, and it refuses composition with a blank digest (`E_VALIDATION`). It requires `report.verified` and an exact match between `report.wasmDigest` and the configured digest. It does not independently verify a signature over `reportDigest`; callers must not interpret this boundary as cryptographic report authentication.

### 2. Guard and obstruction handling

When the trusted-module checks pass, the service forwards the descriptor to `WarpWorldline.admitIntent()`. A journal append returns a witnessed `derived` receipt. A failed precommit guard, missing bounded basis, or exhausted tail-read budget returns the controller's witnessed `obstruction` unchanged.

An unverified report, or a module digest that the configured policy does not trust, never reaches `WarpWorldline.admitIntent()`. It produces an `invalid-derivation` obstruction bound to the exact current descriptor-journal basis. The witness records the supplied report, verification status, module references, required trusted evidence, failed condition, and `with-evidence` retry disposition. Runtime failures remain outside this four-way causal classification.

## See also

- [Supported outcome settlement](supported-outcome-settlement.md)
