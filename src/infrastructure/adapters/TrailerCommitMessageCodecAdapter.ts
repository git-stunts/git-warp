import { AssetHandle as GitCasAssetHandle } from '@git-stunts/git-cas';
import { TrailerCodec, TrailerCodecService, type TrailerCodecFacade } from '@git-stunts/trailer-codec';
import z from 'zod';
import CommitMessageCodecPort, {
  type AnchorCommitMessage,
  type CheckpointCommitMessage,
  CHECKPOINT_STORAGE_FORMAT,
  createGitCasPatchStorage,
  type CommitMessageKind,
  type PatchCommitMessage,
  PATCH_STORAGE_SCHEMA_GIT_CAS_CBOR_PATCH,
  PATCH_STORAGE_FORMAT,
} from '../../ports/CommitMessageCodecPort.ts';
import MintId from '../../domain/crdt/MintId.ts';
import MessageCodecError from '../../domain/errors/MessageCodecError.ts';
import AssetHandle from '../../domain/storage/AssetHandle.ts';
import BundleHandle from '../../domain/storage/BundleHandle.ts';
import { validateGraphName } from '../../domain/utils/RefLayout.ts';

export type {
  AnchorCommitMessage,
  CheckpointCommitMessage,
  PatchCommitMessage,
} from '../../ports/CommitMessageCodecPort.ts';

const OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export const TRAILER_KEYS = Object.freeze({
  kind: 'eg-kind',
  graph: 'eg-graph',
  writer: 'eg-writer',
  lamport: 'eg-lamport',
  patchHandle: 'eg-patch-handle',
  stateHash: 'eg-state-hash',
  schema: 'eg-schema',
  checkpointVersion: 'eg-checkpoint',
  basisAdmissionEpoch: 'eg-basis-admission',
  checkpointHandle: 'eg-checkpoint-handle',
  storageVersion: 'eg-storage-version',
  storageSchema: 'eg-storage-schema',
  encrypted: 'eg-encrypted',
  publicationAttempt: 'eg-publication-attempt',
  ownedReferences: 'eg-owned-references',
});

/** The only value of the #1310 owned-references checkpoint trailer. */
const OWNED_REFERENCES_HELD = 'held';

const graphNameSchema = z.string().superRefine((value, ctx) => {
  try {
    validateGraphName(value);
  } catch (error) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

/** A patch writer is a mint id: a bare lane writer or `@w.<writer>@s.<strand-id>` (#1014). */
const mintIdSchema = z.string().superRefine((value, ctx) => {
  try {
    MintId.decode(value);
  } catch (error) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

const oidSchema = z.string().regex(OID_PATTERN, {
  message: 'must be a 40 or 64 character hex string',
});

const sha256Schema = z.string().regex(SHA256_PATTERN, {
  message: 'must be a 64 character hex string',
});

const positiveIntegerSchema = z.number().superRefine((value, ctx) => {
  if (!Number.isInteger(value) || value <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'must be a positive integer',
    });
  }
});

const decodedMessageSchema = z.object({
  trailers: z.record(z.string(), z.string()),
});

const gitCasStorageSchema = z.object({
  strategy: z.literal('git-cas-asset'),
  version: z.literal(PATCH_STORAGE_FORMAT),
  schema: z.literal(PATCH_STORAGE_SCHEMA_GIT_CAS_CBOR_PATCH),
  encrypted: z.boolean(),
});

const patchCommitMessageBaseSchema = z.object({
  kind: z.literal('patch'),
  graph: graphNameSchema,
  writer: mintIdSchema,
  lamport: positiveIntegerSchema,
  schema: positiveIntegerSchema,
});

const patchCommitMessageSchema = patchCommitMessageBaseSchema.extend({
  patchHandle: z.string().min(1),
  storage: gitCasStorageSchema,
  publicationAttempt: z.string().min(1).optional(),
});

const checkpointCommitMessageSchema = z.object({
  kind: z.literal('checkpoint'),
  graph: graphNameSchema,
  stateHash: sha256Schema,
  schema: positiveIntegerSchema,
  checkpointVersion: z.literal(CHECKPOINT_STORAGE_FORMAT),
  basisAdmissionEpoch: z.string().min(1).optional(),
  bundleHandle: z.string().min(1),
  ownedReferences: z.literal(OWNED_REFERENCES_HELD).optional(),
});

const anchorCommitMessageSchema = z.object({
  kind: z.literal('anchor'),
  graph: graphNameSchema,
  schema: positiveIntegerSchema,
});

export type EncodePatchCompatParams = {
  graph: string;
  writer: string;
  lamport: number;
  patchOid: string;
  schema?: number;
  encrypted?: boolean;
};

export type DecodePatchCompatMessage = PatchCommitMessage & { encrypted: boolean };

export type EncodeCheckpointCompatParams = {
  graph: string;
  stateHash: string;
  bundleHandle: string;
  schema?: number;
};

export type EncodeAnchorCompatParams = {
  graph: string;
  schema?: number;
};

function messageCodecError(message: string): MessageCodecError {
  return new MessageCodecError(message, { code: 'E_MESSAGE_CODEC' });
}

function publicationAttemptOf(trailers: Record<string, string>): { publicationAttempt?: string } {
  const value = trailers[TRAILER_KEYS.publicationAttempt];
  return value === undefined ? {} : { publicationAttempt: value };
}

/**
 * The #1310 owned-references mark of a checkpoint commit. An absent trailer
 * leaves the property out; the schema refuses any value other than `held`.
 */
function ownedReferencesOf(trailers: Record<string, string>): { ownedReferences?: string } {
  const value = trailers[TRAILER_KEYS.ownedReferences];
  return value === undefined ? {} : { ownedReferences: value };
}

function requireTrailer(trailers: Record<string, string>, key: string): string {
  const value = trailers[key];
  if (value === undefined || value === '') {
    throw messageCodecError(`missing required trailer ${key}`);
  }
  return value;
}

function parsePositiveIntegerTrailer(trailers: Record<string, string>, key: string): number {
  const raw = requireTrailer(trailers, key);
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw messageCodecError(`${key} must be a positive integer`);
  }
  return Number(raw);
}

function parseSha256Trailer(trailers: Record<string, string>, key: string, fieldName: string): string {
  const raw = requireTrailer(trailers, key);
  const parsed = sha256Schema.safeParse(raw);
  if (!parsed.success) {
    throw messageCodecError(`Invalid ${fieldName}: ${parsed.error.issues[0]?.message ?? 'invalid SHA-256 value'}`);
  }
  return parsed.data;
}

function parsePatchStorageRoute(
  trailers: Record<string, string>,
): ReturnType<typeof createGitCasPatchStorage> {
  if (
    trailers[TRAILER_KEYS.storageVersion] !== PATCH_STORAGE_FORMAT
    || trailers[TRAILER_KEYS.storageSchema] !== PATCH_STORAGE_SCHEMA_GIT_CAS_CBOR_PATCH
  ) {
    throw messageCodecError('patch commit requires current git-cas asset storage trailers');
  }
  const encrypted = trailers[TRAILER_KEYS.encrypted];
  if (encrypted !== undefined && encrypted !== 'true') {
    throw messageCodecError(`${TRAILER_KEYS.encrypted} must be 'true' when present`);
  }
  return createGitCasPatchStorage({ encrypted: encrypted === 'true' });
}

export class TrailerCommitMessageCodecAdapter extends CommitMessageCodecPort {
  private readonly _codec: TrailerCodecFacade;

  constructor() {
    super();
    this._codec = new TrailerCodec({ service: new TrailerCodecService() });
  }

  override encodePatch(message: PatchCommitMessage): string {
    const serializable = { ...message, patchHandle: message.patchHandle.toString() };
    const parsed = patchCommitMessageSchema.safeParse(serializable);
    if (!parsed.success) {
      throw messageCodecError(parsed.error.issues[0]?.message ?? 'invalid patch commit message');
    }
    const trailers: Record<string, string> = {
      [TRAILER_KEYS.kind]: 'patch',
      [TRAILER_KEYS.graph]: parsed.data.graph,
      [TRAILER_KEYS.writer]: parsed.data.writer,
      [TRAILER_KEYS.lamport]: String(parsed.data.lamport),
      [TRAILER_KEYS.schema]: String(parsed.data.schema),
      [TRAILER_KEYS.patchHandle]: parsed.data.patchHandle,
      [TRAILER_KEYS.storageVersion]: parsed.data.storage.version,
      [TRAILER_KEYS.storageSchema]: parsed.data.storage.schema,
    };
    if (parsed.data.storage.encrypted) {
      trailers[TRAILER_KEYS.encrypted] = 'true';
    }
    if (parsed.data.publicationAttempt !== undefined) {
      trailers[TRAILER_KEYS.publicationAttempt] = parsed.data.publicationAttempt;
    }
    return this._codec.encode({
      title: 'warp:patch',
      trailers,
    });
  }

  override decodePatch(message: string): PatchCommitMessage {
    const {trailers} = decodedMessageSchema.parse(this._codec.decode(message));
    if (trailers[TRAILER_KEYS.kind] !== 'patch') {
      throw messageCodecError(`${TRAILER_KEYS.kind} must be 'patch'`);
    }
    const storage = parsePatchStorageRoute(trailers);
    const candidate = {
      kind: 'patch' as const,
      graph: requireTrailer(trailers, TRAILER_KEYS.graph),
      writer: requireTrailer(trailers, TRAILER_KEYS.writer),
      lamport: parsePositiveIntegerTrailer(trailers, TRAILER_KEYS.lamport),
      patchHandle: requireTrailer(trailers, TRAILER_KEYS.patchHandle),
      schema: parsePositiveIntegerTrailer(trailers, TRAILER_KEYS.schema),
      storage,
      ...publicationAttemptOf(trailers),
    };
    const parsed = patchCommitMessageSchema.safeParse(candidate);
    if (!parsed.success) {
      throw messageCodecError(parsed.error.issues[0]?.message ?? 'invalid patch commit message');
    }
    return { ...parsed.data, patchHandle: new AssetHandle(parsed.data.patchHandle) };
  }

  override encodeCheckpoint(message: CheckpointCommitMessage): string {
    const parsed = checkpointCommitMessageSchema.safeParse({
      ...message,
      bundleHandle: message.bundleHandle instanceof BundleHandle
        ? message.bundleHandle.toString()
        : message.bundleHandle,
    });
    if (!parsed.success) {
      throw messageCodecError(parsed.error.issues[0]?.message ?? 'invalid checkpoint commit message');
    }
    const trailers: Record<string, string> = {
      [TRAILER_KEYS.kind]: 'checkpoint',
      [TRAILER_KEYS.graph]: parsed.data.graph,
      [TRAILER_KEYS.stateHash]: parsed.data.stateHash,
      [TRAILER_KEYS.schema]: String(parsed.data.schema),
      [TRAILER_KEYS.checkpointVersion]: parsed.data.checkpointVersion,
      [TRAILER_KEYS.checkpointHandle]: parsed.data.bundleHandle,
    };
    if (parsed.data.basisAdmissionEpoch !== undefined) {
      trailers[TRAILER_KEYS.basisAdmissionEpoch] = parsed.data.basisAdmissionEpoch;
    }
    if (parsed.data.ownedReferences !== undefined) {
      trailers[TRAILER_KEYS.ownedReferences] = parsed.data.ownedReferences;
    }
    return this._codec.encode({ title: 'warp:checkpoint', trailers });
  }

  override decodeCheckpoint(message: string): CheckpointCommitMessage {
    const {trailers} = decodedMessageSchema.parse(this._codec.decode(message));
    if (trailers[TRAILER_KEYS.kind] !== 'checkpoint') {
      throw messageCodecError(`${TRAILER_KEYS.kind} must be 'checkpoint'`);
    }
    const parsed = checkpointCommitMessageSchema.safeParse({
      kind: 'checkpoint',
      graph: requireTrailer(trailers, TRAILER_KEYS.graph),
      stateHash: parseSha256Trailer(trailers, TRAILER_KEYS.stateHash, 'stateHash'),
      schema: parsePositiveIntegerTrailer(trailers, TRAILER_KEYS.schema),
      checkpointVersion: trailers[TRAILER_KEYS.checkpointVersion] ?? null,
      basisAdmissionEpoch: trailers[TRAILER_KEYS.basisAdmissionEpoch],
      bundleHandle: trailers[TRAILER_KEYS.checkpointHandle] ?? null,
      ...ownedReferencesOf(trailers),
    });
    if (!parsed.success) {
      throw messageCodecError(parsed.error.issues[0]?.message ?? 'invalid checkpoint commit message');
    }
    const { ownedReferences, basisAdmissionEpoch, ...fields } = parsed.data;
    return {
      ...fields,
      bundleHandle: new BundleHandle(parsed.data.bundleHandle),
      ...(basisAdmissionEpoch === undefined ? {} : { basisAdmissionEpoch }),
      ...(ownedReferences === undefined ? {} : { ownedReferences }),
    };
  }

  override encodeAnchor(message: AnchorCommitMessage): string {
    const parsed = anchorCommitMessageSchema.safeParse(message);
    if (!parsed.success) {
      throw messageCodecError(parsed.error.issues[0]?.message ?? 'invalid anchor commit message');
    }
    return this._codec.encode({
      title: 'warp:anchor',
      trailers: {
        [TRAILER_KEYS.kind]: 'anchor',
        [TRAILER_KEYS.graph]: parsed.data.graph,
        [TRAILER_KEYS.schema]: String(parsed.data.schema),
      },
    });
  }

  override decodeAnchor(message: string): AnchorCommitMessage {
    const {trailers} = decodedMessageSchema.parse(this._codec.decode(message));
    if (trailers[TRAILER_KEYS.kind] !== 'anchor') {
      throw messageCodecError(`${TRAILER_KEYS.kind} must be 'anchor'`);
    }
    const parsed = anchorCommitMessageSchema.safeParse({
      kind: 'anchor',
      graph: requireTrailer(trailers, TRAILER_KEYS.graph),
      schema: parsePositiveIntegerTrailer(trailers, TRAILER_KEYS.schema),
    });
    if (!parsed.success) {
      throw messageCodecError(parsed.error.issues[0]?.message ?? 'invalid anchor commit message');
    }
    return parsed.data;
  }

  override detectKind(message: string): CommitMessageKind | null {
    try {
      const {trailers} = decodedMessageSchema.parse(this._codec.decode(message));
      const kind = trailers[TRAILER_KEYS.kind];
      if (kind === 'patch' || kind === 'checkpoint' || kind === 'anchor' || kind === 'audit') {
        return kind;
      }
      return null;
    } catch {
      return null;
    }
  }
}

export const DEFAULT_COMMIT_MESSAGE_CODEC = new TrailerCommitMessageCodecAdapter();

export function encodePatchMessage(params: EncodePatchCompatParams): string {
  const oid = oidSchema.parse(params.patchOid);
  const hashAlgorithm = oid.length === 64 ? 'sha256' : 'sha1';
  return DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
    kind: 'patch',
    graph: params.graph,
    writer: params.writer,
    lamport: params.lamport,
    patchHandle: new AssetHandle(new GitCasAssetHandle({
      codec: 'cbor',
      hashAlgorithm,
      oid,
    }).toString()),
    schema: params.schema ?? 2,
    storage: createGitCasPatchStorage({ encrypted: params.encrypted === true }),
  });
}

export function decodePatchMessage(message: string): DecodePatchCompatMessage {
  const decoded = DEFAULT_COMMIT_MESSAGE_CODEC.decodePatch(message);
  return {
    ...decoded,
    encrypted: decoded.storage.encrypted,
  };
}

export function encodeCheckpointMessage(params: EncodeCheckpointCompatParams): string {
  return DEFAULT_COMMIT_MESSAGE_CODEC.encodeCheckpoint({
    kind: 'checkpoint',
    graph: params.graph,
    stateHash: params.stateHash,
    schema: params.schema ?? 2,
    checkpointVersion: CHECKPOINT_STORAGE_FORMAT,
    bundleHandle: new BundleHandle(params.bundleHandle),
  });
}

export function decodeCheckpointMessage(message: string): CheckpointCommitMessage {
  return DEFAULT_COMMIT_MESSAGE_CODEC.decodeCheckpoint(message);
}

export function encodeAnchorMessage(params: EncodeAnchorCompatParams): string {
  return DEFAULT_COMMIT_MESSAGE_CODEC.encodeAnchor({
    kind: 'anchor',
    graph: params.graph,
    schema: params.schema ?? 2,
  });
}

export function decodeAnchorMessage(message: string): AnchorCommitMessage {
  return DEFAULT_COMMIT_MESSAGE_CODEC.decodeAnchor(message);
}

export function detectMessageKind(message: string): CommitMessageKind | null {
  return DEFAULT_COMMIT_MESSAGE_CODEC.detectKind(message);
}
