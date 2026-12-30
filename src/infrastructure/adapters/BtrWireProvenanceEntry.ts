import type { GraphReferenceWire } from '../../domain/graph/reference/GraphReferenceWireBoundary.ts';

type BtrWireContext = {
  readonly [writerId: string]: number;
};

type BtrWireDot = {
  readonly writerId: string;
  readonly counter: number;
};

/** One event of a previous-version link (#1334). */
type BtrWireEvent = {
  readonly lamport: number;
  readonly writerId: string;
  readonly patchSha: string;
  readonly opIndex: number;
};

type BtrWireOperation =
  | {
    readonly type: 'NodeAdd';
    readonly node: string;
    readonly dot: BtrWireDot;
  }
  | {
    readonly type: 'NodeRemove';
    readonly node: string;
    readonly observedDots: readonly string[];
  }
  | {
    readonly type: 'EdgeAdd';
    readonly from: string;
    readonly to: string;
    readonly label: string;
    readonly dot: BtrWireDot;
  }
  | {
    readonly type: 'EdgeRemove';
    readonly from: string;
    readonly to: string;
    readonly label: string;
    readonly observedDots: readonly string[];
  }
  | {
    readonly type: 'PropSet';
    readonly node: string;
    readonly key: string;
    readonly value: unknown;
    readonly previous?: readonly BtrWireEvent[];
  }
  | {
    readonly type: 'NodePropSet';
    readonly node: string;
    readonly key: string;
    readonly value: unknown;
    readonly previous?: readonly BtrWireEvent[];
  }
  | {
    readonly type: 'EdgePropSet';
    readonly from: string;
    readonly to: string;
    readonly label: string;
    readonly key: string;
    readonly value: unknown;
    readonly previous?: readonly BtrWireEvent[];
  }
  | {
    readonly type: 'PropertyClear';
    readonly node: string;
    readonly key: string;
    readonly previous?: readonly BtrWireEvent[];
  }
  | {
    readonly type: 'BlobValue';
    readonly node: string;
    readonly oid: string;
  }
  | {
    readonly type: 'ReferenceAttach';
    readonly graph: string;
    readonly owner: readonly string[];
    readonly slot: string;
    readonly reference: GraphReferenceWire;
    readonly observed: readonly string[];
    readonly dots: readonly BtrWireDot[];
  };

type BtrWireEntityAdmissionOrigin =
  | {
      readonly kind: 'allocated';
      readonly namespace: string;
      readonly allocationDot: BtrWireDot;
    }
  | {
      readonly kind: 'supplied-subject' | 'legacy-unrecorded';
      readonly namespace: null;
      readonly allocationDot: null;
    };

type BtrWireEntityAdmissionBoundary = {
  readonly operationIndex: number;
  readonly operationCount: number;
  readonly origin: BtrWireEntityAdmissionOrigin;
};

type BtrCanonicalPatch = {
  readonly schema: 2 | 3;
  readonly writer: string;
  readonly lamport: number;
  readonly context: BtrWireContext;
  readonly ops: readonly BtrWireOperation[];
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  readonly entityAdmissions?: readonly BtrWireEntityAdmissionBoundary[];
};

type BtrWireProvenanceEntry = {
  readonly patch: BtrCanonicalPatch;
  readonly sha: string;
};

export type {
  BtrCanonicalPatch,
  BtrWireContext,
  BtrWireDot,
  BtrWireEntityAdmissionBoundary,
  BtrWireEntityAdmissionOrigin,
  BtrWireEvent,
  BtrWireOperation,
  BtrWireProvenanceEntry,
};
