import type Coordinate from '../../api/Coordinate.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import ConeFrontier from '../cone/ConeFrontier.ts';
import type VerifiedDerivationRecord from '../cone/recovery/VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from '../cone/recovery/WitnessedFrontierDerivation.ts';

/** Discriminated target locating a pinned historical basis without fallback replay (#1484). */
export type HistoricalReadTarget =
  | Readonly<{ readonly kind: 'coordinate'; readonly coordinate: Coordinate | string }>
  | Readonly<{ readonly kind: 'revision'; readonly revision: string }>
  | Readonly<{ readonly kind: 'derivation'; readonly derivationId: string }>
  | Readonly<{
    readonly kind: 'verified';
    readonly derivation: VerifiedDerivationRecord | WitnessedFrontierDerivation;
    readonly expectedFrontier?: ConeFrontier | ReadonlyMap<string, string>;
  }>;

/** Snapshots a caller-supplied target and any mutable frontier map once before async authorization (#1484). */
export function snapshotHistoricalTarget(target: HistoricalReadTarget): HistoricalReadTarget {
  if (target.kind === 'coordinate') {
    return Object.freeze({ kind: 'coordinate', coordinate: target.coordinate });
  }
  if (target.kind === 'revision') {
    return Object.freeze({ kind: 'revision', revision: target.revision });
  }
  if (target.kind === 'derivation') {
    return Object.freeze({ kind: 'derivation', derivationId: target.derivationId });
  }
  return snapshotVerifiedTarget(target);
}

function snapshotVerifiedTarget(
  target: Extract<HistoricalReadTarget, { readonly kind: 'verified' }>,
): Extract<HistoricalReadTarget, { readonly kind: 'verified' }> {
  const expected = target.expectedFrontier;
  if (expected === undefined) {
    return Object.freeze({ kind: 'verified', derivation: target.derivation });
  }
  const snapshot = expected instanceof ConeFrontier ? expected : new Map(expected.entries());
  return Object.freeze({ kind: 'verified', derivation: target.derivation, expectedFrontier: snapshot });
}

/** Deterministic session-binding key capturing every security-relevant field of a historical target (#1484). */
export function canonicalHistoricalTargetKey(target: HistoricalReadTarget): string {
  if (target.kind === 'coordinate') {
    const raw = typeof target.coordinate === 'string' ? target.coordinate : target.coordinate.toString();
    return `coordinate:${raw}`;
  }
  if (target.kind === 'revision') {
    return `revision:${target.revision}`;
  }
  if (target.kind === 'derivation') {
    return `derivation:${target.derivationId}`;
  }
  return canonicalVerifiedTargetKey(target.derivation, target.expectedFrontier);
}

function canonicalVerifiedTargetKey(
  derivation: VerifiedDerivationRecord | WitnessedFrontierDerivation,
  expectedFrontier?: ConeFrontier | ReadonlyMap<string, string>,
): string {
  const record = derivation instanceof WitnessedFrontierDerivation ? derivation.derivation : derivation;
  const derivationId = record.derivationId ?? '';
  return [
    'verified',
    framePart(record.lane),
    framePart(record.revision),
    framePart(derivationId),
    framePart(record.admissionLaw),
    framePart(record.derivationLaw),
    framePart(record.root.isEmpty() ? '' : record.root.revision()),
    canonicalRecordFrontierKey(record.frontier),
    framePart(record.ownedReferences.holdsOwnedFacts ? 'held' : 'none'),
    canonicalFrontierKey(expectedFrontier),
  ].join(':');
}

function canonicalRecordFrontierKey(frontier: ConeFrontier): string {
  const entries = frontier.entries().map(
    ([writer, pos]) => `${framePart(writer)}=${framePart(pos.sha)}@${framePart(String(pos.lamport))}`,
  );
  return `frontier:${entries.join(',')}`;
}

function canonicalFrontierKey(expected?: ConeFrontier | ReadonlyMap<string, string>): string {
  if (expected === undefined) {
    return 'none';
  }
  const pairs = expected instanceof ConeFrontier
    ? expected.entries().map(([writer, pos]) => `${framePart(writer)}=${framePart(pos.sha)}`)
    : [...expected.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([writer, sha]) => `${framePart(writer)}=${framePart(sha)}`);
  return `set:${pairs.join(',')}`;
}

function framePart(value: string): string {
  return `${value.length}:${value}`;
}
