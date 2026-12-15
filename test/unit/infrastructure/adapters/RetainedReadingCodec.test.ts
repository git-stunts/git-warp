import { AssetHandle } from '@git-stunts/git-cas';
import ContentAttachment from '../../../../src/domain/api/ContentAttachment.ts';
import ContentOwner from '../../../../src/domain/api/ContentOwner.ts';
import ConcurrentValue from '../../../../src/domain/api/ConcurrentValue.ts';
import FoldReading from '../../../../src/domain/api/FoldReading.ts';
import EntityAdmission from '../../../../src/domain/api/EntityAdmission.ts';
import LifecyclePlurality from '../../../../src/domain/api/LifecyclePlurality.ts';
import OpticContentReading from '../../../../src/domain/api/OpticContentReading.ts';
import OpticEdgeReading from '../../../../src/domain/api/OpticEdgeReading.ts';
import RegisterPlurality from '../../../../src/domain/api/RegisterPlurality.ts';
import EntityAdmissionOrigin from '../../../../src/domain/types/EntityAdmissionOrigin.ts';
import ObservationDependency from '../../../../src/domain/services/custody/ObservationDependency.ts';
import { expect, it, vi } from 'vitest';
import type OpticObservation from '../../../../src/domain/api/OpticObservation.ts';
import OpticReading from '../../../../src/domain/api/OpticReading.ts';
import ImmutableBytes from '../../../../src/domain/services/snapshot/ImmutableBytes.ts';
import { getDefaultRuntimeHostNodePorts } from '../../../../src/application/RuntimeHostNodeDefaults.ts';
import RetainedReadingCodec from '../../../../src/infrastructure/adapters/RetainedReadingCodec.ts';

it('retains the projected fold bytes through its codec', () => {
  const codec = getDefaultRuntimeHostNodePorts().codec;
  const retained = new RetainedReadingCodec(codec);
  const bytes = new Uint8Array([2, 4, 8]);
  expect(codec.decode(retained.encode(new FoldReading(new ImmutableBytes(bytes))))).toEqual({ value: bytes });
});

it('retains nested binary values distinctly from records of numbered keys', () => {
  const codec = getDefaultRuntimeHostNodePorts().codec;
  const retained = new RetainedReadingCodec(codec);
  const bytes = new Uint8Array([0, 254]);
  const value = { binary: [new ImmutableBytes(bytes)], record: { '0': 0, '1': 254 } };
  const reading = new OpticReading({ subject: 'doc', key: 'data', present: true, value });
  expect(codec.decode(retained.encode(reading))).toMatchObject({
    value: { binary: [bytes], record: { '0': 0, '1': 254 } },
  });
});


it('retains register contenders, lifecycle conflicts and admission properties', () => {
  const codec = getDefaultRuntimeHostNodePorts().codec;
  const retained = new RetainedReadingCodec(codec);
  const bytes = new Uint8Array([2, 6]);
  const lifecycle = new LifecyclePlurality({ element: { kind: 'node', subject: 'doc' },
    removedBy: ['alice'], editedBy: ['bob'], overflow: 0, causality: 'observed' });
  const register = new RegisterPlurality({ subject: 'doc', key: 'data', overflow: 0, causality: 'observed',
    winner: new ConcurrentValue({ writer: 'alice', value: bytes }),
    siblings: [new ConcurrentValue({ writer: 'bob', value: [bytes] })] });
  const reading = new OpticReading({ subject: 'doc', key: 'data', present: true, value: new ImmutableBytes(bytes), plurality: [lifecycle, register] });
  expect(codec.decode(retained.encode(reading))).toMatchObject({
    value: bytes, plurality: [{ removedBy: ['alice'] }, { winner: { value: bytes }, siblings: [{ value: [bytes] }] }],
  });
  const entity = new EntityAdmission({ occurrenceId: 'one', orderingKey: 'first', subject: 'doc',
    origin: EntityAdmissionOrigin.suppliedSubject(), properties: { data: bytes } });
  expect(codec.decode(retained.encode(entity))).toMatchObject({ initialProperties: { data: bytes }, representation: { subject: 'doc' } });
  const edge = new OpticEdgeReading({ from: 'doc', to: 'other', label: 'links', present: true });
  expect(codec.decode(retained.encode(edge))).toMatchObject({ from: 'doc', to: 'other', label: 'links', present: true });
  expect(retained.dependencies(edge)).toEqual([]);
});

it('pins only the captured attachment tree and retains absent content distinctly', () => {
  const codec = getDefaultRuntimeHostNodePorts().codec;
  const retained = new RetainedReadingCodec(codec);
  const owner = new ContentOwner({ kind: 'node', subject: 'doc' });
  const oid = 'a'.repeat(40);
  const id = new AssetHandle({ codec: 'cbor', oid }).toString();
  const open = vi.fn<() => OpticObservation<Uint8Array>>();
  const attachment = new ContentAttachment({ id, mime: 'text/plain', size: 5, owner: owner.descriptor, open });
  const present = new OpticContentReading(owner, attachment, []);
  const absent = new OpticContentReading(owner, null, []);
  expect(codec.decode(retained.encode(present))).toMatchObject({ attachment: { id, size: 5 }, owner: owner.descriptor });
  expect(retained.dependencies(present)).toEqual([new ObservationDependency('tree', oid)]);
  expect(codec.decode(retained.encode(absent))).toMatchObject({ attachment: null, owner: owner.descriptor });
  expect(retained.dependencies(absent)).toEqual([]);
  expect(open).not.toHaveBeenCalled();
});
