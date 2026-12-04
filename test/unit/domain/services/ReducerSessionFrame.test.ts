import { describe, expect, it } from 'vitest';

import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import { LWWRegister } from '../../../../src/domain/crdt/LWW.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import TrieGeometry from '../../../../src/domain/orset/trie/TrieGeometry.ts';
import StateSession from '../../../../src/domain/orset/session/StateSession.ts';
import PatchError from '../../../../src/domain/errors/PatchError.ts';
import { encodePropKey } from '../../../../src/domain/services/KeyCodec.ts';
import cborCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { InMemoryTrieStore } from '../../../helpers/trieHelpers.ts';
import ReferenceState from '../../../../src/domain/graph/reference/ReferenceState.ts';
import { live } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, seeded, SLOT_NAME, writer, written } from '../graph/reference/referenceAttachHarness.ts';

const GEOMETRY = TrieGeometry.default16way();

async function openSession(): Promise<StateSession> {
  return await StateSession.open({
    nodeAliveRootOid: null,
    edgeAliveRootOid: null,
    store: new InMemoryTrieStore(),
    codec: cborCodec,
    geometry: GEOMETRY,
  });
}

async function loadFrame() {
  const { ReducerSessionFrame } = await import(
    '../../../../src/domain/services/JoinReducerSession.ts'
  );
  return ReducerSessionFrame;
}

type ReducerSessionFrameFields = Readonly<{
  session: StateSession;
  prop: Map<string, LWWRegister<string>>;
  observedFrontier: VersionVector;
  edgeBirthEvent: Map<string, never>;
}>;

function wellFormedFields(session: StateSession) {
  return {
    session,
    prop: new Map<string, LWWRegister<string>>(),
    observedFrontier: VersionVector.empty(),
    edgeBirthEvent: new Map<string, never>(),
  };
}

describe('ReducerSessionFrame construction', () => {
  it('accepts well-formed fields and freezes the result', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();

    const frame = new ReducerSessionFrame(wellFormedFields(session));

    expect(Object.isFrozen(frame)).toBe(true);
    expect(frame.session).toBe(session);
    expect(frame.propSize()).toBe(0);
  });

  it('rejects a session that is not a StateSession', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    // deliberate runtime-boundary fixture: session is not a StateSession
    const fields = { ...wellFormedFields(session), session: { addNode: () => undefined } };

    // @ts-expect-error deliberate runtime-boundary fixture
    expect(() => new ReducerSessionFrame(fields)).toThrow(PatchError);
    // @ts-expect-error deliberate runtime-boundary fixture
    expect(() => new ReducerSessionFrame(fields)).toThrow(/requires a StateSession/u);
  });

  it('rejects a prop container that is not a Map', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    // deliberate runtime-boundary fixture: prop is not a Map
    const fields = { ...wellFormedFields(session), prop: Object.create(null) };

    expect(() => new ReducerSessionFrame(fields)).toThrow(/requires a prop Map/u);
  });

  it('rejects an observed frontier that is a plain Map rather than a VersionVector', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    // deliberate runtime-boundary fixture: frontier is a plain Map
    const fields = { ...wellFormedFields(session), observedFrontier: new Map() };

    // @ts-expect-error deliberate runtime-boundary fixture
    expect(() => new ReducerSessionFrame(fields)).toThrow(/requires a VersionVector/u);
  });

  it('rejects an edge birth container that is not a Map', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    // deliberate runtime-boundary fixture: edgeBirthEvent is not a Map
    const fields = { ...wellFormedFields(session), edgeBirthEvent: [] };

    // @ts-expect-error deliberate runtime-boundary fixture
    expect(() => new ReducerSessionFrame(fields)).toThrow(/requires an edgeBirthEvent Map/u);
  });

  it('holds no floating tombstones when none are given (#1153)', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();

    const frame = new ReducerSessionFrame(wellFormedFields(session));

    expect({ nodes: [...frame.floatingTombstones.nodeDots()], edges: [...frame.floatingTombstones.edgeDots()] })
      .toEqual({ nodes: [], edges: [] });
  });

  it('rejects floating tombstones that are not FloatingTombstones (#1153)', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    // deliberate runtime-boundary fixture: a plain set is not FloatingTombstones
    const fields = { ...wellFormedFields(session), floatingTombstones: new Set(['zed:1']) };

    // @ts-expect-error deliberate runtime-boundary fixture
    expect(() => new ReducerSessionFrame(fields)).toThrow(/requires FloatingTombstones/u);
  });

  it('holds no graph references when none are given, and keeps the ones it is given (#819)', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    const references = ReferenceState.empty();

    expect(new ReducerSessionFrame(wellFormedFields(session)).references.isEmpty).toBe(true);
    expect(new ReducerSessionFrame({ ...wellFormedFields(session), references }).references).toBe(references);
  });

  it('rejects graph references that are not a ReferenceState (#819)', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    const fields = { ...wellFormedFields(session), references: { facts: () => [] } };

    // @ts-expect-error deliberate runtime-boundary fixture
    expect(() => new ReducerSessionFrame(fields)).toThrow(/requires a ReferenceState/u);
  });

  it('joins the graph references of two frames (#819)', async () => {
    const { ReducerSessionFrame, joinFrames } = await import('../../../../src/domain/services/JoinReducerSession.ts');
    const seed = seeded(['user:alice', 'user:bob']);
    const left = apply(seed, written(writer('bob', seed).attachReference(node('user:alice'), SLOT_NAME, live('team/left'))));
    const right = apply(seed, written(writer('carol', seed).attachReference(node('user:bob'), SLOT_NAME, live('team/right'))));

    const joined = await joinFrames(
      new ReducerSessionFrame({ ...wellFormedFields(await openSession()), references: left.references }),
      new ReducerSessionFrame({ ...wellFormedFields(await openSession()), references: right.references }),
    );

    expect(joined.references.liveRegisters().map((register) => register.reference.graph.toString())).toEqual(['team/left', 'team/right']);
  });
});

describe('ReducerSessionFrame property accessors', () => {
  it('reads back a seeded property register by its encoded key', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    const key = encodePropKey('node:one', 'title');
    const register = new LWWRegister(
      new EventId(1, 'writer-a', 'aaaa', 0),
      'first',
    );

    const frame = new ReducerSessionFrame({
      ...wellFormedFields(session),
      prop: new Map([[key, register]]),
    });

    expect(frame.propSize()).toBe(1);
    expect(frame.hasProp(key)).toBe(true);
    expect(frame.getEncodedProp(key)?.value).toBe('first');
  });

  it('reports absence for a key that was never seeded', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    const frame = new ReducerSessionFrame(wellFormedFields(session));

    expect(frame.hasProp(encodePropKey('node:missing', 'title'))).toBe(false);
    expect(frame.getEncodedProp(encodePropKey('node:missing', 'title'))).toBeUndefined();
  });

  it('carries an observed frontier through unchanged', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    const frontier = VersionVector.from(new Map([['writer-a', 7]]));

    const frame = new ReducerSessionFrame({
      ...wellFormedFields(session),
      observedFrontier: frontier,
    });

    expect(frame.observedFrontier).toBe(frontier);
  });

  it('keeps a seeded edge birth event addressable', async () => {
    const ReducerSessionFrame = await loadFrame();
    const session = await openSession();
    const born = { lamport: 4, writerId: 'writer-b', patchSha: 'patch-b', opIndex: 2 };

    const frame = new ReducerSessionFrame({
      ...wellFormedFields(session),
      edgeBirthEvent: new Map([['edge:key', born]]),
    });

    expect(frame.edgeBirthEvent.get('edge:key')).toStrictEqual(born);
    expect(new Dot('writer-b', 1).writerId).toBe('writer-b');
  });
});
