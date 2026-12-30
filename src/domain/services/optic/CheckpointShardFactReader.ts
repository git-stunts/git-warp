import type { PropValue } from '../../types/PropValue.ts';
import computeShardKey from '../../utils/shardKey.ts';
import IndexError from '../../errors/IndexError.ts';
import PersistenceError from '../../errors/PersistenceError.ts';
import QueryError from '../../errors/QueryError.ts';
import RoaringShardRejectedError from '../../errors/RoaringShardRejectedError.ts';
import LogicalIndexReader from '../index/LogicalIndexReader.ts';
import PropertyIndexReader from '../index/PropertyIndexReader.ts';
import {
  decodeNodeLifecycleReceipt,
  decodeNodeLifecycleShard,
  NODE_LIFECYCLE_RECEIPT_PATH,
  nodeLifecycleShardPath,
} from '../index/NodeLifecycleShardReader.ts';
import { decodeHiddenEdgeShard, hiddenEdgeShardPath } from '../index/HiddenEdgeShardReader.ts';
import type { HiddenEdgeRecord } from '../../artifacts/HiddenEdgeRecord.ts';
import type { NodeLifecycleReceipt } from '../../artifacts/NodeLifecycleReceipt.ts';
import type { NodeLifecycleRecord } from '../../artifacts/NodeLifecycleRecord.ts';
import type NodeLiveDots from '../../artifacts/NodeLiveDots.ts';
import type TombstonedDotLimits from '../../artifacts/TombstonedDotLimits.ts';
import type CodecValue from '../../types/codec/CodecValue.ts';
import CheckpointNeighborhoodPageReader, {
  type CheckpointShardNeighborhoodPage,
  type CheckpointShardNeighborhoodReadOptions,
} from './CheckpointNeighborhoodPageReader.ts';
import type { CheckpointTailIndexBasis } from './CheckpointTailBasisLoader.ts';
import type CheckpointTailOpticSource from './CheckpointTailOpticSource.ts';
import type { ReadIdentityIndexShard } from './ReadIdentity.ts';
import type AssetHandle from '../../storage/AssetHandle.ts';
import type BundleHandle from '../../storage/BundleHandle.ts';
import { collectAsyncIterable } from '../../utils/streamUtils.ts';
import { INDEX_SHARD_LIMITS } from '../../materialization/IndexShardLimits.ts';
import { materializationPropertyShardPath } from '../../materialization/MaterializationPropertyProfile.ts';

export type {
  CheckpointShardNeighborhoodPage,
  CheckpointShardNeighborhoodReadOptions,
} from './CheckpointNeighborhoodPageReader.ts';

/**
 * A node's lifecycle record at the checkpoint, with the checkpoint node
 * tombstones that decide a tail add of the node, or `unwitnessed` when the
 * basis does not carry records. `floatingTombstones` joins the receipt's
 * tombstones that no entry holds with the tombstoned dots of the node's own
 * record. `tombstonedDotLimits` tells which other dots a tail add of the node
 * can carry that are tombstoned under another node (#1648); it is null when
 * the receipt has an earlier schema, and then any dot can be. `liveDots` holds
 * the dots that keep the node live; it is null when no record stores them.
 */
export type CheckpointNodeLifecycleRecord =
  | Readonly<{
      kind: 'witnessed';
      record: NodeLifecycleRecord | null;
      floatingTombstones: ReadonlySet<string>;
      tombstonedDotLimits: TombstonedDotLimits | null;
      liveDots: NodeLiveDots | null;
    }>
  | Readonly<{ kind: 'unwitnessed' }>;

const UNWITNESSED_NODE_LIFECYCLE: CheckpointNodeLifecycleRecord = Object.freeze({ kind: 'unwitnessed' });

const INDEX_SHARD_MISSING_CODE = 'E_INDEX_SHARD_MISSING';
const INDEX_SHARD_MALFORMED_CODE = 'E_INDEX_SHARD_MALFORMED';
const CHECKPOINT_SHARD_UNAVAILABLE_CAUSE = 'checkpoint-shard-unavailable';
const CHECKPOINT_SHARD_INVALID_CAUSE = 'checkpoint-shard-invalid';

type CheckpointShardIdentityCandidate = {
  readonly path: string;
  readonly oid: string | undefined;
};

type CheckpointShardReadFailureContext = {
  readonly graphName: string;
  readonly path: string;
  readonly oid: string;
};

type BoundCheckpointShard =
  | Readonly<{ kind: 'asset'; handle: AssetHandle }>
  | Readonly<{ kind: 'bundle'; root: BundleHandle }>;

/** Hidden edge records by node, and the most edges that one of them lists. */
export type KnownHiddenEdges = Readonly<{ records: ReadonlyMap<string, HiddenEdgeRecord>; limit: number }>;

export default class CheckpointShardFactReader {
  private readonly _source: CheckpointTailOpticSource;

  constructor(options: { readonly source: CheckpointTailOpticSource }) {
    this._source = options.source;
    Object.freeze(this);
  }

  async readNodeAlive(
    basis: CheckpointTailIndexBasis,
    nodeId: string,
  ): Promise<boolean> {
    const path = this._metaPath(nodeId);
    const token = basis.manifest.livenessRoots.get(path);
    if (token === undefined) {
      return false;
    }
    const shard = requireBoundShard(basis, path, token);
    try {
      const reader = new LogicalIndexReader({ indexStore: this._source._indexStore });
      if (shard.kind === 'asset') {
        await reader.loadFromHandles({ [path]: shard.handle });
      } else {
        await reader.loadFromStorePaths(shard.root, [path]);
      }
      return reader.toLogicalIndex().isAlive(nodeId);
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      const context = { graphName: this._source.graphName, path, oid: token };
      return rethrowLogicalShardReadFailure(error, context);
    }
  }

  async readProperty(
    basis: CheckpointTailIndexBasis,
    nodeId: string,
    propertyKey: string,
  ): Promise<PropValue | undefined> {
    const path = this._propertyPath(basis, nodeId);
    const token = basis.manifest.propertyRoots.get(path);
    if (token === undefined) {
      return undefined;
    }
    const shard = requireBoundShard(basis, path, token);
    const reader = new PropertyIndexReader({ indexStore: this._source._indexStore });
    if (shard.kind === 'asset') {
      reader.setupHandles({ [path]: shard.handle });
    } else {
      reader.setupRoot(shard.root);
    }
    try {
      return await reader.getProperty(nodeId, propertyKey);
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      const context = { graphName: this._source.graphName, path, oid: token };
      return rethrowPropertyShardReadFailure(error, context);
    }
  }

  async readNeighborhood(
    basis: CheckpointTailIndexBasis,
    options: CheckpointShardNeighborhoodReadOptions,
  ): Promise<CheckpointShardNeighborhoodPage> {
    const neighborhoodReader = new CheckpointNeighborhoodPageReader({
      source: this._source,
      readShard: async (path, token) => await readBoundShard({
        graphName: this._source.graphName,
        indexStore: this._source._indexStore,
        path,
        shard: requireBoundShard(basis, path, token),
      }),
    });
    try {
      return await neighborhoodReader.read(basis, options);
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      const context = firstShardFailureContext(this._source.graphName);
      return rethrowLogicalShardReadFailure(error, context);
    }
  }

  /**
   * The checkpoint's lifecycle record for one node. An index root without
   * the node lifecycle receipt was written without the records, so the read
   * is unwitnessed. With the receipt, which must match the root's record
   * shards, a missing shard or entry means the node had no lifecycle record
   * and no register that was not stale.
   */
  async readNodeLifecycle(
    basis: CheckpointTailIndexBasis,
    nodeId: string,
  ): Promise<CheckpointNodeLifecycleRecord> {
    const lifecycleOf = await this._nodeLifecycleReader(basis);
    return await lifecycleOf(nodeId);
  }

  /** The lifecycle records of several nodes. Each shard is read once. */
  async readNodeLifecycles(
    basis: CheckpointTailIndexBasis,
    nodeIds: Iterable<string>,
  ): Promise<ReadonlyMap<string, CheckpointNodeLifecycleRecord>> {
    const lifecycleOf = await this._nodeLifecycleReader(basis);
    const lifecycles = new Map<string, CheckpointNodeLifecycleRecord>();
    for (const nodeId of nodeIds) {
      lifecycles.set(nodeId, await lifecycleOf(nodeId));
    }
    return lifecycles;
  }

  /** Reads the receipt once, and each shard once, for all the nodes that the caller asks for. */
  private async _nodeLifecycleReader(
    basis: CheckpointTailIndexBasis,
  ): Promise<(nodeId: string) => Promise<CheckpointNodeLifecycleRecord>> {
    const receiptToken = basis.manifest.livenessRoots.get(NODE_LIFECYCLE_RECEIPT_PATH);
    if (receiptToken === undefined) {
      return async () => await Promise.resolve(UNWITNESSED_NODE_LIFECYCLE);
    }
    const receipt = await this._requireNodeLifecycleReceipt(basis, receiptToken);
    const shards = new Map<string, ReadonlyMap<string, NodeLifecycleRecord>>();
    return async (nodeId) => {
      const path = nodeLifecycleShardPath(nodeId);
      let shard = shards.get(path);
      if (shard === undefined) {
        shard = await this._nodeLifecycleShardAt(basis, path);
        shards.set(path, shard);
      }
      return witnessedLifecycle(receipt, shard.get(nodeId) ?? null);
    };
  }

  /**
   * The checkpoint's hidden edges of the given nodes, and the shards that hold
   * them (#1663). `known` is null when the receipt is missing or does not give
   * the hidden edge limit: then the checkpoint does not know them. Otherwise an
   * absent node without a record has no hidden edge.
   */
  async readHiddenEdges(basis: CheckpointTailIndexBasis, nodeIds: Iterable<string>): Promise<Readonly<{
    known: KnownHiddenEdges | null;
    shards: readonly ReadIdentityIndexShard[];
  }>> {
    const receiptToken = basis.manifest.livenessRoots.get(NODE_LIFECYCLE_RECEIPT_PATH);
    const limit = receiptToken === undefined ? null : (await this._requireNodeLifecycleReceipt(basis, receiptToken)).hiddenEdgeLimit;
    if (limit === null) {
      return { known: null, shards: [] };
    }
    const nodes = [...nodeIds];
    const shards = shardIdentities([...new Set([NODE_LIFECYCLE_RECEIPT_PATH, ...nodes.map(hiddenEdgeShardPath)])]
      .map((path) => ({ path, oid: basis.manifest.livenessRoots.get(path) })));
    const records = new Map<string, HiddenEdgeRecord>();
    for (const { path, oid } of shards.slice(1)) {
      const shard = await this._decodeLivenessMember(basis, { path, token: oid }, (decoded) => decodeHiddenEdgeShard(decoded, path));
      recordsOf(shard, nodes).forEach((record) => records.set(record.nodeId, record));
    }
    return { known: { records, limit }, shards };
  }

  nodeLifecycleShardIdentities(
    basis: CheckpointTailIndexBasis,
    nodeId: string,
  ): readonly ReadIdentityIndexShard[] {
    const path = nodeLifecycleShardPath(nodeId);
    return shardIdentities([
      { path: NODE_LIFECYCLE_RECEIPT_PATH, oid: basis.manifest.livenessRoots.get(NODE_LIFECYCLE_RECEIPT_PATH) },
      { path, oid: basis.manifest.livenessRoots.get(path) },
    ]);
  }

  nodeLivenessShardIdentities(
    basis: CheckpointTailIndexBasis,
    nodeId: string,
  ): readonly ReadIdentityIndexShard[] {
    const path = this._metaPath(nodeId);
    return shardIdentities([{ path, oid: basis.manifest.livenessRoots.get(path) }]);
  }

  propertyShardIdentities(
    basis: CheckpointTailIndexBasis,
    nodeId: string,
  ): readonly ReadIdentityIndexShard[] {
    const path = this._propertyPath(basis, nodeId);
    return shardIdentities([{ path, oid: basis.manifest.propertyRoots.get(path) }]);
  }

  private async _nodeLifecycleShardAt(
    basis: CheckpointTailIndexBasis,
    path: string,
  ): Promise<ReadonlyMap<string, NodeLifecycleRecord>> {
    const token = basis.manifest.livenessRoots.get(path);
    return token === undefined ? new Map() : await this._readNodeLifecycleShard(basis, path, token);
  }

  private async _readNodeLifecycleShard(
    basis: CheckpointTailIndexBasis,
    path: string,
    token: string,
  ): Promise<ReadonlyMap<string, NodeLifecycleRecord>> {
    return await this._decodeLivenessMember(basis, { path, token }, (decoded) => decodeNodeLifecycleShard(decoded, path));
  }

  private async _requireNodeLifecycleReceipt(
    basis: CheckpointTailIndexBasis,
    token: string,
  ): Promise<NodeLifecycleReceipt> {
    const memberPaths = basis.manifest.livenessRoots.paths();
    return await this._decodeLivenessMember(
      basis,
      { path: NODE_LIFECYCLE_RECEIPT_PATH, token },
      (decoded) => decodeNodeLifecycleReceipt(decoded, memberPaths),
    );
  }

  private async _decodeLivenessMember<T>(
    basis: CheckpointTailIndexBasis,
    { path, token }: Readonly<{ path: string; token: string }>,
    decode: (decoded: CodecValue) => T,
  ): Promise<T> {
    const bytes = await readBoundShard({
      graphName: this._source.graphName,
      indexStore: this._source._indexStore,
      path,
      shard: requireBoundShard(basis, path, token),
    });
    try {
      return decode(this._source._codec.decodeWithin<CodecValue>(bytes, INDEX_SHARD_LIMITS));
    } catch (error) {
      if (!(error instanceof Error)) {
        throw error;
      }
      return rethrowLogicalShardReadFailure(error, { graphName: this._source.graphName, path, oid: token });
    }
  }

  private _metaPath(nodeId: string): string {
    return `meta_${computeShardKey(nodeId)}.cbor`;
  }

  private _propertyPath(basis: CheckpointTailIndexBasis, nodeId: string): string {
    return basis.propertyRoot === null
      ? `props_${computeShardKey(nodeId)}.cbor`
      : materializationPropertyShardPath(nodeId);
  }

}

function recordsOf(shard: ReadonlyMap<string, HiddenEdgeRecord>, nodeIds: readonly string[]): readonly HiddenEdgeRecord[] {
  return nodeIds.map((nodeId) => shard.get(nodeId)).filter((record) => record !== undefined);
}

function witnessedLifecycle(
  receipt: NodeLifecycleReceipt,
  record: NodeLifecycleRecord | null,
): CheckpointNodeLifecycleRecord {
  return Object.freeze({
    kind: 'witnessed',
    record,
    floatingTombstones: nodeTombstones(receipt, record),
    tombstonedDotLimits: receipt.tombstonedDotLimits,
    liveDots: record?.liveDots ?? null,
  });
}

function rethrowLogicalShardReadFailure(
  error: Error,
  context: CheckpointShardReadFailureContext,
): never {
  const failure = checkpointLogicalShardReadFailure(error, context);
  if (failure !== null) {
    throw failure;
  }
  throw error;
}

function rethrowPropertyShardReadFailure(
  error: Error,
  context: CheckpointShardReadFailureContext,
): never {
  const failure = checkpointShardReadFailure(error, context);
  if (failure !== null) {
    throw failure;
  }
  throw error;
}

function requireBoundShard(
  basis: CheckpointTailIndexBasis,
  path: string,
  manifestToken: string,
): BoundCheckpointShard {
  const handle = basis.indexHandles[path] ?? basis.propHandles[path];
  if (handle !== undefined) {
    return requireAssetBinding(path, manifestToken, handle);
  }
  return requireBundleBinding(basis, path, manifestToken);
}

function requireAssetBinding(
  path: string,
  manifestToken: string,
  handle: AssetHandle,
): BoundCheckpointShard {
  if (handle.toString() !== manifestToken) {
    throwShardIdentityMismatch(path, manifestToken, handle.toString());
  }
  return Object.freeze({ kind: 'asset', handle });
}

function requireBundleBinding(
  basis: CheckpointTailIndexBasis,
  path: string,
  manifestToken: string,
): BoundCheckpointShard {
  const reference = basis.indexReferences[path] ?? basis.propReferences[path];
  if (reference === undefined) {
    throwShardIdentityMismatch(path, manifestToken, null);
  }
  if (reference.token !== manifestToken) {
    throwShardIdentityMismatch(path, manifestToken, reference.token);
  }
  return Object.freeze({
    kind: 'bundle',
    root: requireBundleRoot(basis, path, manifestToken),
  });
}

function requireBundleRoot(
  basis: CheckpointTailIndexBasis,
  path: string,
  manifestToken: string,
): BundleHandle {
  const root = basis.indexReferences[path] === undefined
    ? basis.propertyRoot
    : basis.indexRoot;
  if (root === null) {
    throwShardIdentityMismatch(path, manifestToken, null);
  }
  return root;
}

function throwShardIdentityMismatch(
  path: string,
  manifestToken: string,
  basisToken: string | null,
): never {
  throw new QueryError('Checkpoint shard identity does not match its bounded basis.', {
    code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
    context: {
      reason: CHECKPOINT_SHARD_INVALID_CAUSE,
      path,
      manifestHandle: manifestToken,
      basisHandle: basisToken,
    },
  });
}

async function readBoundShard(options: {
  readonly graphName: string;
  readonly indexStore: CheckpointTailOpticSource['_indexStore'];
  readonly path: string;
  readonly shard: BoundCheckpointShard;
}): Promise<Uint8Array> {
  try {
    return await collectAsyncIterable(openBoundShard(options), INDEX_SHARD_LIMITS.maxBytes);
  } catch (error) {
    const failure = error instanceof Error
      ? checkpointLogicalShardReadFailure(error, {
        graphName: options.graphName,
        path: options.path,
        oid: boundShardToken(options.shard),
      })
      : null;
    if (failure !== null) {
      throw failure;
    }
    throw error;
  }
}

function openBoundShard(options: {
  readonly indexStore: CheckpointTailOpticSource['_indexStore'];
  readonly path: string;
  readonly shard: BoundCheckpointShard;
}): AsyncIterable<Uint8Array> {
  return options.shard.kind === 'asset'
    ? options.indexStore.openShard(options.shard.handle)
    : options.indexStore.openShardAt(options.shard.root, options.path, {
      maxBytes: INDEX_SHARD_LIMITS.maxBytes,
    });
}

function boundShardToken(shard: BoundCheckpointShard): string {
  return shard.kind === 'asset' ? shard.handle.toString() : shard.root.toString();
}

function firstShardFailureContext(
  graphName: string,
): CheckpointShardReadFailureContext {
  return { graphName, path: 'checkpoint-neighborhood-index', oid: 'decoded-shards' };
}

function shardIdentities(
  shards: readonly CheckpointShardIdentityCandidate[],
): readonly ReadIdentityIndexShard[] {
  const identities: ReadIdentityIndexShard[] = [];
  for (const shard of shards) {
    if (shard.oid !== undefined) {
      identities.push(Object.freeze({ path: shard.path, oid: shard.oid }));
    }
  }
  return Object.freeze(identities);
}

function checkpointShardReadFailure(
  error: Error,
  context: CheckpointShardReadFailureContext,
): QueryError | null {
  const reason = checkpointShardFailureReason(error);
  if (reason === null) {
    return null;
  }
  return checkpointShardReadFailureForReason(reason, context);
}

function checkpointLogicalShardReadFailure(
  error: Error,
  context: CheckpointShardReadFailureContext,
): QueryError | null {
  const failure = checkpointShardReadFailure(error, context);
  if (failure !== null) {
    return failure;
  }
  if (error instanceof TypeError) {
    return checkpointShardReadFailureForReason(CHECKPOINT_SHARD_INVALID_CAUSE, context);
  }
  if (error instanceof RoaringShardRejectedError) {
    return invalidBitmapShardFailure(error, context);
  }
  return null;
}

/** A checkpoint shard whose bitmap the shard boundary refuses is an invalid checkpoint shard. */
function invalidBitmapShardFailure(
  rejection: RoaringShardRejectedError,
  context: CheckpointShardReadFailureContext,
): QueryError {
  const failure = checkpointShardReadFailureForReason(CHECKPOINT_SHARD_INVALID_CAUSE, context);
  failure.cause = rejection;
  return failure;
}

function checkpointShardReadFailureForReason(
  reason: string,
  context: CheckpointShardReadFailureContext,
): QueryError {
  return new QueryError('No bounded checkpoint-tail shard is available.', {
    code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
    context: {
      graphName: context.graphName,
      reason,
      path: context.path,
      oid: context.oid,
    },
  });
}

function checkpointShardFailureReason(error: Error): string | null {
  if (error instanceof IndexError) {
    return indexShardFailureReason(error);
  }
  if (error instanceof PersistenceError && error.code === PersistenceError.E_MISSING_OBJECT) {
    return CHECKPOINT_SHARD_UNAVAILABLE_CAUSE;
  }
  return null;
}

function indexShardFailureReason(error: IndexError): string | null {
  if (error.code === INDEX_SHARD_MISSING_CODE) {
    return CHECKPOINT_SHARD_UNAVAILABLE_CAUSE;
  }
  if (error.code === INDEX_SHARD_MALFORMED_CODE) {
    return CHECKPOINT_SHARD_INVALID_CAUSE;
  }
  return null;
}

/** The receipt's tombstones that no entry holds, with the tombstoned dots that the node's entry holds. */
function nodeTombstones(receipt: NodeLifecycleReceipt, record: NodeLifecycleRecord | null): ReadonlySet<string> {
  return new Set([...receipt.floatingTombstones, ...(record?.tombstonedDots ?? [])]);
}
