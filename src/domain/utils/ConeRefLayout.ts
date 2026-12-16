import { requireStrandId } from '../crdt/StrandId.ts';
import ConeRecordError from '../errors/ConeRecordError.ts';
import { REF_PREFIX, validateGraphName } from './RefLayout.ts';

const DERIVATION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;

/**
 * Ref layout of a lane's clone-local cone bases (#1039). Every ref here is
 * derived state, rebuilt from writer chains and never transferred:
 *
 * - refs/warp/<graph>/cone/head
 * - refs/warp/<graph>/cone/retained
 * - refs/warp/<graph>/cone/strands/<id>/base
 * - refs/warp/<graph>/cone/strands/<id>/head
 *
 * @module domain/utils/ConeRefLayout
 */

/** Builds the prefix of all clone-local cone refs belonging to a lane (#1484). */
export function buildLaneConePrefix(graphName: string): string {
  validateGraphName(graphName);
  return `${REF_PREFIX}/${graphName}/cone/`;
}

/**
 * Builds the cone basis head ref path for the given graph (#1039). Like the
 * checkpoint head it is derived, clone-local and never transferred.
 *
 * @example
 * buildConeHeadRef('events');
 * // => 'refs/warp/events/cone/head'
 */
export function buildConeHeadRef(graphName: string): string {
  return `${buildLaneConePrefix(graphName)}head`;
}

/**
 * Builds the ref that keeps this clone's recently captured cone bases
 * reachable (#1039), so a saved Coordinate survives `git gc --prune=now`.
 * Derived, clone-local and never transferred.
 *
 * @example
 * buildConeRetainedRef('events');
 * // => 'refs/warp/events/cone/retained'
 */
export function buildConeRetainedRef(graphName: string): string {
  validateGraphName(graphName);
  return `${REF_PREFIX}/${graphName}/cone/retained`;
}

/** Builds the prefix of all clone-local strand cones for a lane. */
export function buildConeStrandsPrefix(graphName: string): string {
  validateGraphName(graphName);
  return `${REF_PREFIX}/${graphName}/cone/strands/`;
}

/** Builds the prefix of one strand's clone-local cone basis refs (#1039). */
export function buildConeStrandPrefix(graphName: string, strandId: string): string {
  return `${buildConeStrandsPrefix(graphName)}${requireStrandId(strandId)}/`;
}

/** Validates a Git-safe derivation identifier for isolated derivation refs (#1479). */
export function validateDerivationId(derivationId: string): string {
  if (!isValidDerivationId(derivationId)) {
    throw new ConeRecordError('Derivation id must be a Git-safe single ref segment', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { derivationId },
    });
  }
  return derivationId;
}

function isValidDerivationId(value: string): boolean {
  return DERIVATION_ID_PATTERN.test(value)
    && !value.startsWith('.')
    && !value.endsWith('.')
    && !value.includes('..')
    && !value.endsWith('.lock');
}

/** Builds the prefix of all immutable frontier-relative derivation refs for a lane (#1479). */
export function buildConeDerivationsPrefix(graphName: string): string {
  validateGraphName(graphName);
  return `${REF_PREFIX}/${graphName}/cone/derivations/`;
}

/** Builds the immutable derivation ref for a lane and derivation identifier (#1479). */
export function buildConeDerivationRef(graphName: string, derivationId: string): string {
  return `${buildConeDerivationsPrefix(graphName)}${validateDerivationId(derivationId)}`;
}

/** Builds the ref pinning the cone basis a strand was forked from (#1039). */
export function buildConeStrandBaseRef(graphName: string, strandId: string): string {
  return `${buildConeStrandPrefix(graphName, strandId)}base`;
}

/** Builds the ref of a strand's cone basis: its base plus its own patches (#1039). */
export function buildConeStrandHeadRef(graphName: string, strandId: string): string {
  return `${buildConeStrandPrefix(graphName, strandId)}head`;
}
