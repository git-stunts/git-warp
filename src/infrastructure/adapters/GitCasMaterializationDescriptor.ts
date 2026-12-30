import DerivedBasisRebuildRequiredError from '../../domain/errors/DerivedBasisRebuildRequiredError.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../domain/services/state/DerivedBasisAdmissionEpoch.ts';
import MaterializationCoordinate from '../../domain/materialization/MaterializationCoordinate.ts';
import MaterializationOwnedReferenceMark from '../../domain/materialization/MaterializationOwnedReferenceMark.ts';
import MaterializationRoot, {
  type MaterializationRootStatus,
} from '../../domain/materialization/MaterializationRoot.ts';
import MaterializationRoots, {
  MATERIALIZATION_ROOT_NAMES,
  type MaterializationRootName,
} from '../../domain/materialization/MaterializationRoots.ts';
import type BundleHandle from '../../domain/storage/BundleHandle.ts';
import WarpError from '../../domain/errors/WarpError.ts';

/**
 * Descriptor schema 8: a removed dot is dead on every element of the node and
 * edge trie roots, as it is in the replay basis (#1120). A schema 7 trie can
 * hold such a dot live. Schema 9: the node lifecycle receipt of the index root
 * carries the tombstoned dot limits of each writer (#1648). A cache entry of
 * an earlier schema is a miss, and a checkpoint of an earlier schema requires
 * a rebuild from patches.
 *
 * The descriptor also records whether the history behind the roots holds an
 * owned graph reference (#1657). Unreleased builds wrote no such mark. A
 * descriptor without it requires a rebuild, under each schema; it is never
 * read as a history without an owned reference.
 */
export const MATERIALIZATION_DESCRIPTOR_SCHEMA_VERSION = 9;
export const MATERIALIZATION_DESCRIPTOR_MAX_BYTES = 1024 * 1024;

const OWNED_REFERENCES_NONE = 'none';
const OWNED_REFERENCES_HELD = 'held';

export type DecodedMaterializationDescriptor = Readonly<{
  coordinate: MaterializationCoordinate;
  stateHash: string | null;
  laneName: string;
  ownedReferences: MaterializationOwnedReferenceMark;
  rootStatuses: ReadonlyMap<MaterializationRootName, MaterializationRootStatus>;
}>;

export function materializationDescriptorData(input: {
  coordinate: MaterializationCoordinate;
  stateHash: string | null;
  laneName: string;
  ownedReferences: MaterializationOwnedReferenceMark;
  roots: MaterializationRoots;
}): object {
  return {
    schemaVersion: MATERIALIZATION_DESCRIPTOR_SCHEMA_VERSION,
    basisAdmissionEpoch: DERIVED_BASIS_ADMISSION_EPOCH,
    laneName: input.laneName,
    stateHash: input.stateHash,
    ownedReferences: input.ownedReferences.holdsOwnedFacts ? OWNED_REFERENCES_HELD : OWNED_REFERENCES_NONE,
    coordinate: materializationCoordinateData(input.coordinate),
    roots: input.roots.entries().map(([name, root]) => [name, root.status]),
  };
}

export function materializationCoordinateData(
  coordinate: MaterializationCoordinate,
): object {
  return {
    ceiling: coordinate.ceiling,
    frontier: coordinate.frontierEntries.map((entry) => [entry.writerId, entry.patchSha]),
  };
}

export function decodeMaterializationDescriptor(
  value: unknown,
  basis: string,
): DecodedMaterializationDescriptor {
  requireRecord(value, 'descriptor');
  if (value['basisAdmissionEpoch'] !== DERIVED_BASIS_ADMISSION_EPOCH) {
    throw new DerivedBasisRebuildRequiredError(basis);
  }
  requireCurrentDescriptorSchema(value['schemaVersion'], basis);
  const coordinateValue = value['coordinate'];
  requireRecord(coordinateValue, 'descriptor.coordinate');
  const stateHash = requireOptionalStateHash(value['stateHash']);
  const rootStatuses = decodeRootStatuses(value['roots']);
  requireReplayBasisHash(stateHash, rootStatuses);
  return Object.freeze({
    laneName: requireNonEmpty(value['laneName'], 'descriptor.laneName'),
    stateHash,
    ownedReferences: decodeOwnedReferences(value['ownedReferences'], basis),
    rootStatuses,
    coordinate: new MaterializationCoordinate({
      frontier: decodeFrontier(coordinateValue['frontier']),
      ceiling: requireCeiling(coordinateValue['ceiling']),
    }),
  });
}

/** Requires a rebuild of an older schema, and refuses a schema that this build does not know. */
function requireCurrentDescriptorSchema(schemaVersion: unknown, basis: string): void {
  if (typeof schemaVersion === 'number' && schemaVersion < MATERIALIZATION_DESCRIPTOR_SCHEMA_VERSION) {
    throw new DerivedBasisRebuildRequiredError(basis);
  }
  if (schemaVersion !== MATERIALIZATION_DESCRIPTOR_SCHEMA_VERSION) {
    throw descriptorError('materialization descriptor schema is unsupported');
  }
}

/** Requires a rebuild of a descriptor without the mark, and refuses a mark that this build does not know. */
function decodeOwnedReferences(value: unknown, basis: string): MaterializationOwnedReferenceMark {
  if (value === undefined) {
    throw new DerivedBasisRebuildRequiredError(basis);
  }
  if (value !== OWNED_REFERENCES_NONE && value !== OWNED_REFERENCES_HELD) {
    throw descriptorError('descriptor contains an invalid owned-reference mark');
  }
  return MaterializationOwnedReferenceMark.of({ held: value === OWNED_REFERENCES_HELD });
}

export function materializationRootsFromDescriptor(
  descriptor: DecodedMaterializationDescriptor,
  retainedRoots: ReadonlyMap<MaterializationRootName, BundleHandle>,
): MaterializationRoots {
  const statuses = descriptor.rootStatuses;
  return new MaterializationRoots({
    adjacency: rootFromMaps(statuses, retainedRoots, 'adjacency'),
    edgeAlive: rootFromMaps(statuses, retainedRoots, 'edge-alive'),
    edgeBirths: rootFromMaps(statuses, retainedRoots, 'edge-births'),
    frontier: rootFromMaps(statuses, retainedRoots, 'frontier'),
    nodeAlive: rootFromMaps(statuses, retainedRoots, 'node-alive'),
    properties: rootFromMaps(statuses, retainedRoots, 'properties'),
    provenanceSupport: rootFromMaps(statuses, retainedRoots, 'provenance-support'),
    replayBasis: rootFromMaps(statuses, retainedRoots, 'replay-basis'),
    roaringIndexes: rootFromMaps(statuses, retainedRoots, 'roaring-indexes'),
  });
}

function decodeFrontier(value: unknown): Map<string, string> {
  if (!Array.isArray(value)) {
    throw descriptorError('descriptor.coordinate.frontier must be an array');
  }
  const frontier = new Map<string, string>();
  for (const entry of value) {
    const [writerId, patchSha] = decodeFrontierEntry(entry);
    if (frontier.has(writerId)) {
      throw descriptorError('descriptor coordinate contains a duplicate frontier writer');
    }
    frontier.set(writerId, patchSha);
  }
  return frontier;
}

function decodeFrontierEntry(value: unknown): readonly [string, string] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw descriptorError('descriptor coordinate contains an invalid frontier entry');
  }
  return Object.freeze([
    requireNonEmpty(arrayValue(value, 0), 'descriptor frontier writerId'),
    requireNonEmpty(arrayValue(value, 1), 'descriptor frontier patchSha'),
  ]);
}

function decodeRootStatuses(
  value: unknown,
): ReadonlyMap<MaterializationRootName, MaterializationRootStatus> {
  if (!Array.isArray(value)) {
    throw descriptorError('descriptor.roots must be an array');
  }
  const statuses = new Map<MaterializationRootName, MaterializationRootStatus>();
  for (const entry of value) {
    const [name, status] = decodeRootStatusEntry(entry);
    if (statuses.has(name)) {
      throw descriptorError(`descriptor has duplicate ${name} root status`);
    }
    statuses.set(name, status);
  }
  for (const name of MATERIALIZATION_ROOT_NAMES) {
    requireRootStatus(statuses, name);
  }
  requireAvailableRoot(statuses);
  return statuses;
}

function requireAvailableRoot(
  statuses: ReadonlyMap<MaterializationRootName, MaterializationRootStatus>,
): void {
  if ([...statuses.values()].every((status) => status === 'unavailable')) {
    throw descriptorError('descriptor must provide at least one materialization root');
  }
}

function requireReplayBasisHash(
  stateHash: string | null,
  statuses: ReadonlyMap<MaterializationRootName, MaterializationRootStatus>,
): void {
  if (stateHash === null && statuses.get('replay-basis') === 'retained') {
    throw descriptorError('partial materialization cannot retain a replay basis');
  }
}

function decodeRootStatusEntry(
  value: unknown,
): readonly [MaterializationRootName, MaterializationRootStatus] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw descriptorError('descriptor contains an invalid root status entry');
  }
  const name = decodeRootStatusName(arrayValue(value, 0));
  return Object.freeze([name, decodeRootStatus(arrayValue(value, 1), name)]);
}

function decodeRootStatusName(value: unknown): MaterializationRootName {
  if (typeof value !== 'string') {
    throw descriptorError('descriptor contains an unknown root status name');
  }
  const name = MATERIALIZATION_ROOT_NAMES.find((candidate) => candidate === value);
  if (name === undefined) {
    throw descriptorError('descriptor contains an unknown root status name');
  }
  return name;
}

function decodeRootStatus(
  value: unknown,
  name: MaterializationRootName,
): MaterializationRootStatus {
  if (value !== 'retained' && value !== 'empty' && value !== 'unavailable') {
    throw descriptorError(`descriptor contains an invalid ${name} root status`);
  }
  return value;
}

function rootFromMaps(
  statuses: ReadonlyMap<MaterializationRootName, MaterializationRootStatus>,
  roots: ReadonlyMap<MaterializationRootName, BundleHandle>,
  name: MaterializationRootName,
): MaterializationRoot {
  const status = requireRootStatus(statuses, name);
  const retained = roots.get(name);
  if (status === 'retained') {
    if (retained === undefined) {
      throw descriptorError(`materialization bundle has no ${name} root bundle`);
    }
    return MaterializationRoot.retained(retained);
  }
  if (retained !== undefined) {
    throw descriptorError(`materialization bundle has an unexpected ${name} root bundle`);
  }
  return status === 'empty'
    ? MaterializationRoot.empty()
    : MaterializationRoot.unavailable();
}

function requireRootStatus(
  statuses: ReadonlyMap<MaterializationRootName, MaterializationRootStatus>,
  name: MaterializationRootName,
): MaterializationRootStatus {
  const status = statuses.get(name);
  if (status === undefined) {
    throw descriptorError(`descriptor has no ${name} root status`);
  }
  return status;
}

function requireCeiling(value: unknown): number | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw descriptorError('descriptor coordinate ceiling is invalid');
  }
  return value;
}

function requireRecord(
  value: unknown,
  field: string,
): asserts value is Record<string, unknown> {
  if (!isDescriptorRecord(value)) {
    throw descriptorError(`${field} must be an object`);
  }
}

function isDescriptorRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw descriptorError(`${field} must be a non-empty string`);
  }
  return value;
}

function requireOptionalStateHash(value: unknown): string | null {
  return value === null ? null : requireNonEmpty(value, 'descriptor.stateHash');
}

function arrayValue(values: readonly unknown[], index: number): unknown {
  return values[index];
}

function descriptorError(message: string): WarpError {
  return new WarpError(`Materialization storage ${message}`, 'E_MATERIALIZATION_STORAGE');
}
