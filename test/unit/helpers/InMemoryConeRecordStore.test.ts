import { afterEach, describe, expect, it, vi } from 'vitest';
import RetainedGraphError from '../../../src/domain/errors/RetainedGraphError.ts';
import { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryRoot from '../../../src/domain/retained/SelectionDirectoryRoot.ts';
import ConeRecordCborCodec from '../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';
import { leafChunks } from '../../helpers/selectionLeafChunks.ts';

// The in-memory store applies the Git store's decode-bound check (#1292). It
// skips only records whose geometry the CBOR layout cannot encode; any other
// encoding failure is a test defect and must surface.

const record = new SelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'node', ends: leafChunks(1, 'boundary') });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InMemoryConeRecordStore.recordOverBound (#1292)', () => {
  it('finds a small record within the decode bound', () => {
    expect(new InMemoryConeRecordStore().recordOverBound(record)).toBeNull();
  });

  it('gives no bound for a record of a geometry that the CBOR layout cannot encode', () => {
    vi.spyOn(ConeRecordCborCodec.prototype, 'overBound').mockImplementation(() => {
      throw new RetainedGraphError('geometry 2', 'E_RETAINED_GEOMETRY_UNSUPPORTED');
    });
    expect(new InMemoryConeRecordStore().recordOverBound(record)).toBeNull();
  });

  it('rethrows another retained-graph refusal', () => {
    vi.spyOn(ConeRecordCborCodec.prototype, 'overBound').mockImplementation(() => {
      throw new RetainedGraphError('page invalid', 'E_RETAINED_PAGE_INVALID');
    });
    expect(() => new InMemoryConeRecordStore().recordOverBound(record)).toThrow(expect.objectContaining({ code: 'E_RETAINED_PAGE_INVALID' }));
  });

  it('rethrows an error that is not a retained-graph refusal', () => {
    vi.spyOn(ConeRecordCborCodec.prototype, 'overBound').mockImplementation(() => {
      throw new RangeError('codec defect');
    });
    expect(() => new InMemoryConeRecordStore().recordOverBound(record)).toThrow(RangeError);
  });
});
