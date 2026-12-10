import MintId from '../../domain/crdt/MintId.ts';
import { isStrandId } from '../../domain/crdt/StrandId.ts';
import ConeObstructedError from '../../domain/errors/ConeObstructedError.ts';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import type ConeBasis from '../../domain/services/cone/ConeBasis.ts';
import type ConeIngest from '../../domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../domain/services/cone/ConeObstruction.ts';
import { buildConeStrandBaseRef, buildConeStrandHeadRef, buildConeStrandsPrefix } from '../../domain/utils/ConeRefLayout.ts';
import { LOCAL_REF_PREFIX } from '../../domain/utils/LocalRefLayout.ts';
import { parseStrandBlob } from '../../domain/utils/parseStrandBlob.ts';
import { buildStrandBraidsPrefix, buildStrandRef, buildStrandWritersPrefix } from '../../domain/utils/RefLayout.ts';
import type StrandStorePort from '../../ports/StrandStorePort.ts';
import type { BasisReplacement, RefAuthoritySnapshot, VerifiedBasisPublication } from './GitBasisRefPublication.ts';
import type GitConeRecordStoreAdapter from './GitConeRecordStoreAdapter.ts';
import type GitTimelineHistoryAdapter from './GitTimelineHistoryAdapter.ts';

type StrandRebuildRequest = Readonly<{
  lane: string;
  strandId: string;
  ingest: ConeIngest;
  prior: ReadonlyMap<string, string>;
  requireReachable: (frontier: ReadonlyMap<string, string>) => Promise<void>;
}>;

type StrandBasisAuthority = Readonly<{
  guards: Map<string, string>;
  base: Map<string, string>;
  overlays: Map<string, string>;
  prefixes: readonly RefAuthoritySnapshot[];
  lamportCeiling: number | null;
}>;

/** Stages replacements for saved strand cones from the descriptor and retained writer chains. */
export default class GitConeStrandBasisRebuild {
  readonly #history: GitTimelineHistoryAdapter;
  readonly #store: GitConeRecordStoreAdapter;
  readonly #strands: Pick<StrandStorePort, 'readDescriptor'>;

  constructor(options: {
    readonly history: GitTimelineHistoryAdapter;
    readonly store: GitConeRecordStoreAdapter;
    readonly strands: Pick<StrandStorePort, 'readDescriptor'>;
  }) {
    this.#history = options.history;
    this.#store = options.store;
    this.#strands = options.strands;
  }

  async prepare(options: Omit<StrandRebuildRequest, 'strandId' | 'prior'>): Promise<VerifiedBasisPublication> {
    const prefix = buildConeStrandsPrefix(options.lane);
    const prior = await this.#history.readRefTargets(prefix);
    const strandIds = new Set([...prior.keys()].map((ref) => strandIdOf(prefix, ref)));
    const authority = new Map<string, string>();
    const replacements: BasisReplacement[] = [];
    const prefixes: RefAuthoritySnapshot[] = [];
    for (const strandId of strandIds) {
      const result = await this.#prepareStrand({ ...options, prior, strandId });
      result.authority.forEach((sha, ref) => authority.set(ref, sha));
      replacements.push(...result.replacements);
      prefixes.push(...result.prefixes);
    }
    return { authority, replacements, prefixes };
  }

  async #prepareStrand(options: StrandRebuildRequest): Promise<VerifiedBasisPublication> {
    const { lane, strandId, prior, ingest } = options;
    const authority = await this.#captureAuthority(lane, strandId);
    await options.requireReachable(authority.base);
    const bases = await ingest.rebuildStrandFromAuthority({
      baseTips: authority.base, overlayTips: authority.overlays, lamportCeiling: authority.lamportCeiling,
    });
    if (bases instanceof ConeObstruction) {
      throw new ConeObstructedError(lane, bases);
    }
    const archive = `${LOCAL_REF_PREFIX}/${lane}/basis-archive/cone/strands/${strandId}`;
    const replacements: BasisReplacement[] = [];
    for (const { role, ref, basis } of [
      { role: 'base', ref: buildConeStrandBaseRef(lane, strandId), basis: bases.base },
      { role: 'head', ref: buildConeStrandHeadRef(lane, strandId), basis: bases.head },
    ]) {
      replacements.push(await this.#stage({ ref, previous: prior.get(ref) ?? null, basis, archive: `${archive}/${role}` }));
    }
    return { authority: authority.guards, replacements, prefixes: authority.prefixes };
  }

  async #stage({ ref, previous, basis, archive }: {
    readonly ref: string;
    readonly previous: string | null;
    readonly basis: ConeBasis;
    readonly archive: string;
  }): Promise<BasisReplacement> {
    const verified = await this.#store.prepareRebuiltBasis(basis);
    return { ref, previous, verified, archive: `${archive}/${previous ?? 'none'}` };
  }

  async #captureAuthority(lane: string, strandId: string): Promise<StrandBasisAuthority> {
    const descriptorRef = buildStrandRef(lane, strandId);
    const revision = await this.#history.readRef(descriptorRef);
    const bytes = await this.#strands.readDescriptor(lane, strandId);
    if (bytes === null || revision === null || await this.#history.readRef(descriptorRef) !== revision) {
      throw strandObstruction(strandId, 'Strand descriptor is missing or changed during capture');
    }
    const descriptor = readPinnedDescriptor({ lane, strandId, bytes });
    const { guards, overlays, prefixes } = await this.#captureOverlays(lane, strandId);
    guards.set(descriptorRef, revision);
    return { guards, overlays, prefixes, base: new Map(Object.entries(descriptor.frontier)), lamportCeiling: descriptor.lamportCeiling ?? null };
  }

  async #captureOverlays(lane: string, strandId: string): Promise<Pick<StrandBasisAuthority, 'guards' | 'overlays' | 'prefixes'>> {
    const writersPrefix = buildStrandWritersPrefix(lane, strandId);
    const braidsPrefix = buildStrandBraidsPrefix(lane, strandId);
    const [writers, braids] = await Promise.all([
      this.#history.readRefTargets(writersPrefix), this.#history.readRefTargets(braidsPrefix),
    ]);
    const overlays = new Map<string, string>();
    for (const [ref, tip] of writers) {
      const mint = MintId.strand(ref.slice(writersPrefix.length), strandId);
      addOverlay(overlays, { mint, tip, strandId });
    }
    for (const [ref, tip] of braids) {
      const mint = braidMint(ref.slice(braidsPrefix.length), strandId);
      addOverlay(overlays, { mint, tip, strandId });
    }
    return { guards: new Map([...writers, ...braids]), overlays,
      prefixes: [{ prefix: writersPrefix, refs: writers }, { prefix: braidsPrefix, refs: braids }] };
  }
}

function readPinnedDescriptor({ lane, strandId, bytes }: {
  readonly lane: string;
  readonly strandId: string;
  readonly bytes: Uint8Array;
}) {
  const descriptor = parseStrandBlob(bytes, `strand '${strandId}'`);
  if (descriptor.graphName !== lane || descriptor.strandId !== strandId) {
    throw strandObstruction(strandId, 'Strand descriptor identity does not match its ref');
  }
  return descriptor.baseObservation;
}

function strandIdOf(prefix: string, ref: string): string {
  const separator = ref.lastIndexOf('/');
  const strandId = ref.slice(prefix.length, separator);
  const role = ref.slice(separator + 1);
  if (!isStrandId(strandId) || (role !== 'base' && role !== 'head')) {
    throw strandObstruction(strandId, 'Unexpected saved strand basis ref');
  }
  return strandId;
}

function braidMint(suffix: string, strandId: string): MintId {
  const [support, writer, ...rest] = suffix.split('/');
  if (support === undefined || writer === undefined || rest.length !== 0) {
    throw strandObstruction(strandId, 'Invalid pinned braid ref');
  }
  return MintId.strand(writer, support);
}

function addOverlay(overlays: Map<string, string>, { mint, tip, strandId }: {
  readonly mint: MintId;
  readonly tip: string;
  readonly strandId: string;
}): void {
  const writer = mint.encode();
  const saved = overlays.get(writer);
  if (saved !== undefined && saved !== tip) {
    throw strandObstruction(strandId, 'One strand writer has two captured tips');
  }
  overlays.set(writer, tip);
}

function strandObstruction(strandId: string, message: string): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_REBUILD_FRONTIER', context: { strandId } });
}
