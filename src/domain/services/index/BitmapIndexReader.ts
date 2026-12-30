import { INDEX_SHARD_LIMITS } from '../../materialization/IndexShardLimits.ts';
import { MAX_BUFFERED_ARTIFACT_BYTES } from '../../storage/BufferedArtifactLimit.ts';
import IndexError from '../../errors/IndexError.ts';
import ShardCorruptionError from '../../errors/ShardCorruptionError.ts';
import ShardLoadError from '../../errors/ShardLoadError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import { getRoaringBitmap32, type RoaringBitmapSubset } from '../../utils/roaring.ts';
import { requireCodec } from '../codec/CodecRequirement.ts';
import type IndexStorePort from '../../../ports/IndexStorePort.ts';
import type LoggerPort from '../../../ports/LoggerPort.ts';
import type CodecPort from '../../../ports/CodecPort.ts';
import AssetHandle from '../../storage/AssetHandle.ts';
import { collectAsyncIterable } from '../../utils/streamUtils.ts';

type LoadedShard = Record<string, number> | Record<string, Uint8Array>;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isPlainLoadedShard(value: LoadedShard | null | undefined): value is LoadedShard {
  return value !== null
    && value !== undefined
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

/** The index of the first bitmap that holds `id`, or -1 when none does. */
function firstBitmapHolding(bitmaps: readonly RoaringBitmapSubset[], id: number): number {
  return bitmaps.findIndex((bitmap) => bitmap.has(id));
}

/** Orders matched shas by the first bitmap that holds each id, then by id, as the bitmaps list them. */
function orderedByFirstBitmap(
  matches: ReadonlyArray<readonly [number, string]>,
  bitmaps: readonly RoaringBitmapSubset[],
): string[] {
  return matches
    .map(([id, sha]) => ({ id, sha, first: firstBitmapHolding(bitmaps, id) }))
    .sort((left, right) => left.first - right.first || left.id - right.id)
    .map(({ sha }) => sha);
}

function isMetaShardPath(path: string): boolean {
  return /^meta_[0-9a-f]{2}(?:\.chunk-\d{6})?\.cbor$/.test(path);
}

function isChunkedVariant(path: string, basePath: string): boolean {
  const base = basePath.endsWith('.cbor') ? basePath.slice(0, -5) : basePath;
  return path.startsWith(`${base}.chunk-`) && path.endsWith('.cbor');
}

/**
 * Service for querying a loaded bitmap index.
 *
 * Provides O(1) lookups for parent/child relationships by lazily loading
 * sharded CBOR bitmap data from storage. Reusable shard residency belongs to
 * the concrete index store; this reader retains only opaque shard handles.
 *
 * Shard format: plain CBOR (no envelopes). git-cas handles integrity
 * at the storage layer.
 *
 * @example
 * const reader = new BitmapIndexReader({ indexStore, codec });
 * reader.setup(shardHandles);
 * const parents = await reader.getParents('abc123...');
 */
export default class BitmapIndexReader {
  private readonly indexStore: IndexStorePort;
  private readonly strict: boolean;
  private readonly logger: LoggerPort;
  private readonly _codec: CodecPort | null;
  private shardHandles: Map<string, AssetHandle>;

  constructor(options: {
    indexStore: IndexStorePort;
    strict?: boolean;
    logger?: LoggerPort;
    codec?: CodecPort;
  }) {
    const { indexStore, strict = true, logger = nullLogger, codec } = options;
    BitmapIndexReader._assertStorage(indexStore);
    this.indexStore = indexStore;
    this.strict = strict;
    this.logger = logger;
    this._codec = codec ?? null;
    this.shardHandles = new Map();
  }

  private static _assertStorage(indexStore: IndexStorePort | null | undefined): void {
    if (indexStore === null || indexStore === undefined) {
      throw new IndexError('BitmapIndexReader requires a storage adapter', {
        code: 'E_INDEX_STORAGE_REQUIRED',
      });
    }
  }

  /**
   * Configures the reader with opaque shard handles for lazy loading.
   */
  setup(shardHandles: Readonly<Record<string, AssetHandle>>): void {
    const validEntries: Array<[string, AssetHandle]> = [];
    for (const [path, handle] of Object.entries(shardHandles)) {
      if (handle instanceof AssetHandle) {
        validEntries.push([path, handle]);
      } else if (this.strict) {
        throw new ShardCorruptionError('Invalid shard handle', {
          shardPath: path,
          oid: String(handle),
          reason: 'invalid_handle',
        });
      } else {
        this.logger.warn('Skipping shard with invalid handle', {
          operation: 'setup',
          shardPath: path,
          oid: String(handle),
          reason: 'invalid_handle',
        });
      }
    }
    this.shardHandles = new Map(validEntries);
  }

  /**
   * Looks up the numeric ID for a SHA.
   */
  async lookupId(sha: string): Promise<number | undefined> {
    const prefix = sha.substring(0, 2);
    const path = `meta_${prefix}.cbor`;
    for (const actualPath of this._resolveShardPaths(path)) {
      const idMap = await this._getOrLoadShard(actualPath) as Record<string, number>;
      const id = idMap[sha];
      if (typeof id === 'number') {
        return id;
      }
    }
    return undefined;
  }

  /**
   * Gets parent SHAs for a node (O(1) via reverse bitmap).
   */
  async getParents(sha: string): Promise<string[]> {
    return await this._getEdges(sha, 'rev');
  }

  /**
   * Gets child SHAs for a node (O(1) via forward bitmap).
   */
  async getChildren(sha: string): Promise<string[]> {
    return await this._getEdges(sha, 'fwd');
  }

  private async _getEdges(sha: string, type: string): Promise<string[]> {
    const prefix = sha.substring(0, 2);
    const shardPath = `shards_${type}_${prefix}.cbor`;
    const neighbourBitmaps: RoaringBitmapSubset[] = [];
    for (const actualPath of this._resolveShardPaths(shardPath)) {
      const bitmap = await this._loadNeighbourBitmap(actualPath, sha);
      if (bitmap !== null) {
        neighbourBitmaps.push(bitmap);
      }
    }
    return await this._resolveNeighborShas(neighbourBitmaps);
  }

  /** The neighbour bitmap that one edge shard stores for `sha`, or null when it stores none. */
  private async _loadNeighbourBitmap(shardPath: string, sha: string): Promise<RoaringBitmapSubset | null> {
    const shard = await this._getOrLoadShard(shardPath) as Record<string, Uint8Array>;
    const bitmapBytes = shard[sha];
    if (bitmapBytes === undefined || bitmapBytes === null) {
      return null;
    }
    if (!(bitmapBytes instanceof Uint8Array)) {
      this._handleInvalidBitmapValue(shardPath, sha);
      return null;
    }
    return bitmapBytes.length === 0 ? null : this._deserializeBitmap(bitmapBytes, shardPath);
  }

  private _deserializeBitmap(bitmapBytes: Uint8Array, shardPath: string): RoaringBitmapSubset | null {
    try {
      return getRoaringBitmap32().deserialize(bitmapBytes, true);
    } catch (err) {
      const handle = this.shardHandles.get(shardPath)?.toString();
      const shardOid = isNonEmptyString(handle) ? handle : shardPath;
      const corruptionError = new ShardCorruptionError('Failed to deserialize bitmap', {
        shardPath,
        oid: shardOid,
        reason: 'bitmap_deserialize_error',
        context: { originalError: err instanceof Error ? err.message : String(err) },
      });
      if (this.strict) {
        throw corruptionError;
      }
      this.logger.warn('Bitmap deserialization failed', {
        operation: 'deserializeBitmap',
        shardPath,
        oid: shardOid,
      });
      return null;
    }
  }

  /**
   * Resolves neighbour shas by testing each node of the meta shards, which
   * this reader scans anyway, for membership in the neighbour bitmaps. No
   * bitmap is expanded, so memory grows with the neighbours found, never
   * with a bitmap's cardinality. The order is the order that expanding the
   * bitmaps gave: by the first bitmap that holds an id, then by id.
   */
  private async _resolveNeighborShas(neighbourBitmaps: readonly RoaringBitmapSubset[]): Promise<string[]> {
    const matches = new Map<number, string>();
    for (const [path] of this.shardHandles) {
      if (!isMetaShardPath(path)) {
        continue;
      }
      const shard = await this._getOrLoadShard(path) as Record<string, number>;
      for (const [sha, id] of Object.entries(shard)) {
        if (typeof id === 'number' && firstBitmapHolding(neighbourBitmaps, id) >= 0) {
          matches.set(id, sha);
        }
      }
    }
    return orderedByFirstBitmap([...matches], neighbourBitmaps);
  }

  private async _getOrLoadShard(path: string): Promise<LoadedShard> {
    const handle = this.shardHandles.get(path);
    if (handle === undefined) {
      return {};
    }
    const buffer = await this._loadShardBuffer(path, handle);
    return this._decodeShard(buffer, path, handle.toString());
  }

  private _resolveShardPaths(basePath: string): string[] {
    const exact = this.shardHandles.has(basePath) ? [basePath] : [];
    const chunked = Array.from(this.shardHandles.keys())
      .filter((path) => isChunkedVariant(path, basePath))
      .sort();
    return [...exact, ...chunked];
  }

  private _decodeShard(buffer: Uint8Array, path: string, oid: string): LoadedShard {
    // Outside the try: a missing codec is a configuration error, not corruption.
    const codec = requireCodec(this._codec, 'BitmapIndexReader');
    try {
      const data = codec.decodeWithin<LoadedShard>(buffer, INDEX_SHARD_LIMITS);
      if (!isPlainLoadedShard(data)) {
        return this._handleInvalidShardShape(path, oid, 'shard_not_object');
      }
      return data;
    } catch (err) {
      return this._handleDecodeError(err, path, oid);
    }
  }

  private _handleDecodeError(err: unknown, path: string, oid: string): LoadedShard { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
    const corruptionError = new ShardCorruptionError('Failed to decode shard', {
      shardPath: path,
      oid,
      reason: 'decode_error',
      context: { originalError: err instanceof Error ? err.message : String(err) },
    });
    if (this.strict) {
      throw corruptionError;
    }
    this.logger.warn('Shard decode failed', {
      operation: 'loadShard',
      shardPath: path,
      oid,
    });
    return {};
  }

  private _handleInvalidShardShape(path: string, oid: string, reason: string): LoadedShard {
    const corruptionError = new ShardCorruptionError('Invalid shard shape', {
      shardPath: path,
      oid,
      reason,
    });
    if (this.strict) {
      throw corruptionError;
    }
    this.logger.warn('Shard shape invalid', {
      operation: 'loadShard',
      shardPath: path,
      oid,
      reason,
    });
    return {};
  }

  private _handleInvalidBitmapValue(path: string, sha: string): void {
    const handle = this.shardHandles.get(path)?.toString();
    const shardOid = isNonEmptyString(handle) ? handle : path;
    const corruptionError = new ShardCorruptionError('Invalid bitmap value', {
      shardPath: path,
      oid: shardOid,
      reason: 'bitmap_value_not_bytes',
      context: { sha },
    });
    if (this.strict) {
      throw corruptionError;
    }
    this.logger.warn('Bitmap value invalid', {
      operation: 'deserializeBitmap',
      shardPath: path,
      oid: shardOid,
      reason: 'bitmap_value_not_bytes',
      sha,
    });
  }

  private async _loadShardBuffer(path: string, handle: AssetHandle): Promise<Uint8Array> {
    try {
      return await collectAsyncIterable(this.indexStore.openShard(handle), MAX_BUFFERED_ARTIFACT_BYTES);
    } catch (cause) {
      const errorCause = cause instanceof Error
        ? cause
        : new IndexError('Shard storage threw a non-error value', {
            code: 'E_INDEX_STORAGE_THROWABLE',
            context: { value: String(cause) },
          });
      throw new ShardLoadError('Failed to load shard from storage', {
        shardPath: path,
        oid: handle.toString(),
        cause: errorCause,
      });
    }
  }
}
