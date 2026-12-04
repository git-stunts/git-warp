import { describe, expect, it } from 'vitest';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import RetainedGraphError from '../../../../../src/domain/errors/RetainedGraphError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../../../../src/domain/retained/OrdinalAddressPage.ts';
import OrdinalGeometry from '../../../../../src/domain/retained/OrdinalGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeDotPage from '../../../../../src/domain/services/cone/ConeDotPage.ts';
import ConeSelectionMembership from '../../../../../src/domain/services/cone/ConeSelectionMembership.ts';

/** #816 S2 / #1052: an address refusal is a corrupt index; any other failure is a defect and keeps its identity. */
const ORDINAL = new GraphOrdinal({ kind: 'edge', writerId: 'alice', counter: 3 });
const OUT_OF_H = SelectionIndex.adjacency('out', 'h');
const EMPTY = ConeDotPage.empty('edge', 'alice', 0);
const DEFECT = new TypeError('defect in the address lookup');

/** An address page whose lookup fails with a defect, not with a `RetainedGraphError`. */
class DefectiveAddressPage extends OrdinalAddressPage {
  override owners(): readonly [string, ...string[]] {
    throw DEFECT;
  }
}

describe('ConeSelectionMembership.incidentOwners', () => {
  it('turns an address refusal into E_CONE_RECORD_CORRUPT, with the refusal as its cause', () => {
    const page = new OrdinalAddressPage(OrdinalGeometry.dotPages(), EMPTY);

    let caught: Error | null = null;
    try {
      ConeSelectionMembership.incidentOwners(page, ORDINAL, OUT_OF_H);
    } catch (error) {
      caught = error instanceof Error ? error : null;
    }

    expect(caught).toBeInstanceOf(ConeRecordError);
    expect(caught instanceof ConeRecordError ? caught.code : null).toBe('E_CONE_RECORD_CORRUPT');
    expect(caught?.cause).toBeInstanceOf(RetainedGraphError);
  });

  it('rethrows a failure that is not a RetainedGraphError unchanged, so a defect is not reported as a corrupt store', () => {
    const page = new DefectiveAddressPage(OrdinalGeometry.dotPages(), EMPTY);

    let caught: Error | null = null;
    try {
      ConeSelectionMembership.incidentOwners(page, ORDINAL, OUT_OF_H);
    } catch (error) {
      caught = error instanceof Error ? error : null;
    }

    expect(caught).toBe(DEFECT);
  });
});
