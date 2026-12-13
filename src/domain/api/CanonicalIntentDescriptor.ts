import type { PropValue } from '../types/PropValue.ts';
import type { INTENT_SCHEMA_V1, UnsetMarker } from './UnsetMarker.ts';

export type CanonicalNodeCreateDescriptor = Readonly<{
  readonly schema: typeof INTENT_SCHEMA_V1;
  readonly kind: 'node.create';
  readonly id: string;
  readonly props?: Readonly<Record<string, PropValue>>;
}>;

export type CanonicalNodePutDescriptor = Readonly<{
  readonly schema: typeof INTENT_SCHEMA_V1;
  readonly kind: 'node.put';
  readonly id: string;
  readonly props: Readonly<Record<string, PropValue>>;
}>;

export type CanonicalNodePatchDescriptor = Readonly<{
  readonly schema: typeof INTENT_SCHEMA_V1;
  readonly kind: 'node.patch';
  readonly id: string;
  readonly props: Readonly<Record<string, PropValue | UnsetMarker>>;
}>;

export type CanonicalNodeRemoveDescriptor = Readonly<{
  readonly schema: typeof INTENT_SCHEMA_V1;
  readonly kind: 'node.remove';
  readonly id: string;
}>;

export type CanonicalEdgeLinkDescriptor = Readonly<{
  readonly schema: typeof INTENT_SCHEMA_V1;
  readonly kind: 'edge.link';
  readonly from: string;
  readonly label: string;
  readonly to: string;
}>;

export type CanonicalEdgeUnlinkDescriptor = Readonly<{
  readonly schema: typeof INTENT_SCHEMA_V1;
  readonly kind: 'edge.unlink';
  readonly from: string;
  readonly label: string;
  readonly to: string;
}>;

export type CanonicalIntentDescriptor =
  | CanonicalNodeCreateDescriptor
  | CanonicalNodePutDescriptor
  | CanonicalNodePatchDescriptor
  | CanonicalNodeRemoveDescriptor
  | CanonicalEdgeLinkDescriptor
  | CanonicalEdgeUnlinkDescriptor;

export type CanonicalIntentKind = CanonicalIntentDescriptor['kind'];
