import ConeBasis from '../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisWitness from '../../src/domain/services/cone/ConeBasisWitness.ts';
import type ConeFrontier from '../../src/domain/services/cone/ConeFrontier.ts';
import ConeOwnedReferenceMark from '../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import type ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';

/**
 * A `ConeBasis` for a fixture that assembles a root and a frontier by hand
 * instead of folding patches (#1511). It holds `ConeBasisWitness.empty()`: a
 * valid witness with no watermarks and no pending claims. Use it where the
 * test does not read the witness. A test that extends or assesses the witness
 * takes its basis from a fold (`ConeIngest`, `FrontierDerivationService`), or
 * passes the witness to `new ConeBasis` itself.
 */
export default function coneBasisFixture(
  root: ConeRoot,
  frontier: ConeFrontier,
  ownedReferences: ConeOwnedReferenceMark = ConeOwnedReferenceMark.NONE,
): ConeBasis {
  return new ConeBasis({ root, frontier, ownedReferences, witness: ConeBasisWitness.empty() });
}
