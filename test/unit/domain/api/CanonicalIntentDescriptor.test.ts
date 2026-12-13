import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import Intent, { type IntentDescriptor } from '../../../../src/domain/api/Intent.ts';
import type { CanonicalIntentDescriptor } from '../../../../src/domain/api/CanonicalIntentDescriptor.ts';
import IntentSequence from '../../../../src/domain/api/IntentSequence.ts';
import { CANONICAL_INTENT_SCHEMA, UNSET_MARKER, isUnsetMarker } from '../../../../src/domain/api/UnsetMarker.ts';
import { normalizeCanonicalDescriptor } from '../../../../src/domain/api/CanonicalIntentDescriptor.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';

function nullPrototypeCopy<T extends object>(source: T): T {
  const copy = Object.create(null);
  for (const [key, value] of Object.entries(source)) {
    Object.defineProperty(copy, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

describe('CanonicalIntentDescriptor (#1451)', () => {
  it('emits frozen git-warp.intent/v1 descriptors from all seven canonical Intent factories', () => {
    const created = Intent.createNode('task:1', { z: 2, a: 1 });
    const createdEmpty = Intent.createNode('task:empty');
    const put = Intent.putNode('task:1', { title: 'Spec', note: null });
    const patched = Intent.patchNode('task:1', { status: 'active', assignee: Intent.unset(), note: null });
    const removed = Intent.removeNode('task:1');
    const linked = Intent.link('task:2', 'depends-on', 'task:1');
    const unlinked = Intent.unlink('task:2', 'depends-on', 'task:1');

    expect(created.toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.create',
      id: 'task:1',
      props: { a: 1, z: 2 },
    });
    expect(Object.keys(
      (created.toDescriptor() as Extract<CanonicalIntentDescriptor, { readonly kind: 'node.create' }>).props ?? {},
    )).toEqual(['a', 'z']);
    expect(Object.getPrototypeOf(
      (created.toDescriptor() as Extract<CanonicalIntentDescriptor, { readonly kind: 'node.create' }>).props,
    )).toBeNull();
    expect(Object.isFrozen(created.toDescriptor())).toBe(true);

    expect(createdEmpty.toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.create',
      id: 'task:empty',
    });
    expect(put.toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.put',
      id: 'task:1',
      props: { note: null, title: 'Spec' },
    });
    expect(patched.toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.patch',
      id: 'task:1',
      props: { assignee: UNSET_MARKER, note: null, status: 'active' },
    });
    expect(removed.toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.remove',
      id: 'task:1',
    });
    expect(linked.toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'edge.link',
      from: 'task:2',
      label: 'depends-on',
      to: 'task:1',
    });
    expect(unlinked.toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'edge.unlink',
      from: 'task:2',
      label: 'depends-on',
      to: 'task:1',
    });
    expect(created.toJSON()).toEqual(created.toDescriptor());
  });

  it('admits plain JSON-cloned, structuredCloned, and null-prototype git-warp.intent/v1 descriptors without instanceof', () => {
    const samples: readonly Intent[] = [
      Intent.createNode('task:1', { title: 'Hello', count: 3, active: true, note: null }),
      Intent.createNode('task:bare'),
      Intent.putNode('task:1', { title: 'Replaced' }),
      Intent.patchNode('task:1', { assignee: Intent.unset(), note: null, status: 'done' }),
      Intent.removeNode('task:1'),
      Intent.link('task:2', 'depends-on', 'task:1'),
      Intent.unlink('task:2', 'depends-on', 'task:1'),
    ];

    for (const sample of samples) {
      const jsonCloned: IntentDescriptor = JSON.parse(JSON.stringify(sample));
      const structured = globalThis.structuredClone(sample.toDescriptor());
      const nullProto = nullPrototypeCopy(structured);

      expect(jsonCloned instanceof Intent).toBe(false);
      expect(Object.getPrototypeOf(nullProto)).toBeNull();

      const fromJson = Intent.from(jsonCloned);
      const fromStructured = Intent.from(structured);
      const fromNullProto = Intent.from(nullProto);

      expect(fromJson.toDescriptor()).toEqual(sample.toDescriptor());
      expect(fromStructured.toDescriptor()).toEqual(sample.toDescriptor());
      expect(fromNullProto.toDescriptor()).toEqual(sample.toDescriptor());

      const seqSingle = IntentSequence.from(jsonCloned);
      expect(seqSingle.atomic).toBe(false);
      expect(seqSingle.descriptor).toEqual(sample.toDescriptor());

      const seqBatch = IntentSequence.from([jsonCloned, structured, nullProto]);
      expect(seqBatch.atomic).toBe(true);
      expect(seqBatch.intents).toHaveLength(3);
    }
  });

  it('recognizes UnsetMarker structurally across clones and rejects extra keys', () => {
    const cloned = JSON.parse(JSON.stringify(Intent.unset()));
    const nullProto = nullPrototypeCopy(globalThis.structuredClone(Intent.unset()));

    expect(isUnsetMarker(Intent.unset())).toBe(true);
    expect(isUnsetMarker(cloned)).toBe(true);
    expect(isUnsetMarker(nullProto)).toBe(true);
    expect(isUnsetMarker({ schema: CANONICAL_INTENT_SCHEMA, kind: 'property.unset', extra: true })).toBe(false);
    expect(isUnsetMarker(null)).toBe(false);
    expect(isUnsetMarker(undefined)).toBe(false);
    expect(isUnsetMarker({ schema: 'git-warp.intent/v2', kind: 'property.unset' })).toBe(false);
  });

  it('accepts empty property objects on createNode, putNode, and patchNode and defends Uint8Array copies', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const created = Intent.createNode('task:bytes', { raw: bytes });
    bytes[0] = 99;
    const desc = created.toDescriptor() as Extract<CanonicalIntentDescriptor, { readonly kind: 'node.create' }>;
    expect(desc.props?.['raw']).toEqual(new Uint8Array([1, 2, 3]));

    expect(Intent.createNode('task:empty-props', {}).toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.create',
      id: 'task:empty-props',
      props: {},
    });
    expect(Intent.putNode('task:empty-put', {}).toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.put',
      id: 'task:empty-put',
      props: {},
    });
    expect(Intent.patchNode('task:empty-patch', {}).toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.patch',
      id: 'task:empty-patch',
      props: {},
    });
  });

  it('refuses Intent.unset() inside node.create and node.put while allowing null in all three', () => {
    expect(() => Intent.createNode('task:1', {
      bad: Intent.unset(),
    })).toThrowError(expect.objectContaining({ code: 'E_INTENT_VALUE' }));

    expect(() => Intent.putNode('task:1', {
      bad: Intent.unset(),
    })).toThrowError(expect.objectContaining({ code: 'E_INTENT_VALUE' }));

    const clonedCreateWithUnset = {
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.create',
      id: 'task:1',
      props: { bad: { schema: CANONICAL_INTENT_SCHEMA, kind: 'property.unset' } },
    };
    expect(() => Intent.from(
      // @ts-expect-error Exercise runtime guard on plain descriptor
      clonedCreateWithUnset,
    )).toThrowError(expect.objectContaining({ code: 'E_INTENT_VALUE' }));

    expect(Intent.createNode('task:null', { note: null }).toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.create',
      id: 'task:null',
      props: { note: null },
    });
    expect(Intent.putNode('task:null', { note: null }).toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.put',
      id: 'task:null',
      props: { note: null },
    });
    expect(Intent.patchNode('task:null', { note: null }).toDescriptor()).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.patch',
      id: 'task:null',
      props: { note: null },
    });
  });

  it('refuses unknown schema versions, unknown kinds, missing fields, empty IDs, and extra top-level keys with typed WarpError', () => {
    const cases: readonly { readonly name: string; readonly input: object; readonly expectedCode: string }[] = [
      {
        name: 'unknown schema version',
        input: { schema: 'git-warp.intent/v2', kind: 'node.remove', id: 'task:1' },
        expectedCode: 'E_INTENT_SCHEMA',
      },
      {
        name: 'non-string schema',
        input: { schema: 1, kind: 'node.remove', id: 'task:1' },
        expectedCode: 'E_INTENT_SCHEMA',
      },
      {
        name: 'unknown canonical kind',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.explode', id: 'task:1' },
        expectedCode: 'E_INTENT_KIND',
      },
      {
        name: 'extra top-level key on node.remove',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.remove', id: 'task:1', extra: 1 },
        expectedCode: 'E_INTENT_DESCRIPTOR',
      },
      {
        name: 'extra top-level key on edge.link',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'edge.link', from: 'a', label: 'l', to: 'b', weight: 2 },
        expectedCode: 'E_INTENT_DESCRIPTOR',
      },
      {
        name: 'missing props on node.put',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.put', id: 'task:1' },
        expectedCode: 'E_INTENT_FIELDS',
      },
      {
        name: 'missing props on node.patch',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.patch', id: 'task:1' },
        expectedCode: 'E_INTENT_FIELDS',
      },
      {
        name: 'empty node id',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.create', id: '' },
        expectedCode: 'E_INTENT_FIELDS',
      },
      {
        name: 'empty edge label',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'edge.link', from: 'a', label: '', to: 'b' },
        expectedCode: 'E_INTENT_FIELDS',
      },
      {
        name: 'empty property key',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.put', id: 'a', props: { '': 'bad' } },
        expectedCode: 'E_INTENT_FIELDS',
      },
      {
        name: 'array props instead of object',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.put', id: 'a', props: [] },
        expectedCode: 'E_INTENT_FIELDS',
      },
      {
        name: 'non-PropValue function in node.put',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.put', id: 'a', props: { bad: () => 'nope' } },
        expectedCode: 'E_INTENT_VALUE',
      },
      {
        name: 'non-PropValue function in node.patch',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.patch', id: 'a', props: { bad: () => 'nope' } },
        expectedCode: 'E_INTENT_VALUE',
      },
      {
        name: 'symbol property key on descriptor',
        input: { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.remove', id: 'a', [Symbol('s')]: 1 },
        expectedCode: 'E_INTENT_DESCRIPTOR',
      },
    ];

    // @ts-expect-error Exercise runtime null check on raw descriptor boundary
    expect(() => normalizeCanonicalDescriptor(null)).toThrow(expect.objectContaining({ code: 'E_INTENT_DESCRIPTOR' }));

    for (const testCase of cases) {
      let caught: WarpError | null = null;
      try {
        // @ts-expect-error Exercise runtime validation boundary
        Intent.from(testCase.input);
      } catch (error) {
        if (error instanceof WarpError) {
          caught = error;
        } else {
          throw error;
        }
      }
      expect(caught, testCase.name).toBeInstanceOf(WarpError);
      expect(caught?.code, testCase.name).toBe(testCase.expectedCode);

      let seqCaught: WarpError | null = null;
      try {
        // @ts-expect-error Exercise runtime validation boundary
        IntentSequence.from(testCase.input);
      } catch (error) {
        if (error instanceof WarpError) {
          seqCaught = error;
        } else {
          throw error;
        }
      }
      expect(seqCaught, `IntentSequence: ${testCase.name}`).toBeInstanceOf(WarpError);
      expect(seqCaught?.code, `IntentSequence: ${testCase.name}`).toBe(testCase.expectedCode);
    }
  });

  it('fuzzes random descriptor payloads with a fixed seed so only schema-valid descriptors pass', () => {
    const SEED = 14512026;
    const VALID_KINDS = new Set([
      'node.create',
      'node.put',
      'node.patch',
      'node.remove',
      'edge.link',
      'edge.unlink',
    ]);
    const nonEmptyStr = fc.string({ minLength: 1, maxLength: 8 });
    const validPropValue = fc.oneof(
      fc.string({ maxLength: 8 }),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
    );
    const maybeUnset = fc.oneof(validPropValue, fc.constant(UNSET_MARKER));
    const cleanPropBag = fc.dictionary(nonEmptyStr, validPropValue, { maxKeys: 3 });
    const patchPropBag = fc.dictionary(nonEmptyStr, maybeUnset, { maxKeys: 3 });

    const validCanonical = fc.oneof(
      fc.record({ schema: fc.constant(CANONICAL_INTENT_SCHEMA), kind: fc.constant('node.create'), id: nonEmptyStr }),
      fc.record({ schema: fc.constant(CANONICAL_INTENT_SCHEMA), kind: fc.constant('node.create'), id: nonEmptyStr, props: cleanPropBag }),
      fc.record({ schema: fc.constant(CANONICAL_INTENT_SCHEMA), kind: fc.constant('node.put'), id: nonEmptyStr, props: cleanPropBag }),
      fc.record({ schema: fc.constant(CANONICAL_INTENT_SCHEMA), kind: fc.constant('node.patch'), id: nonEmptyStr, props: patchPropBag }),
      fc.record({ schema: fc.constant(CANONICAL_INTENT_SCHEMA), kind: fc.constant('node.remove'), id: nonEmptyStr }),
      fc.record({ schema: fc.constant(CANONICAL_INTENT_SCHEMA), kind: fc.constant('edge.link'), from: nonEmptyStr, label: nonEmptyStr, to: nonEmptyStr }),
      fc.record({ schema: fc.constant(CANONICAL_INTENT_SCHEMA), kind: fc.constant('edge.unlink'), from: nonEmptyStr, label: nonEmptyStr, to: nonEmptyStr }),
    );
    const arbitraryMalformed = fc.record(
      {
        schema: fc.oneof(fc.constant(CANONICAL_INTENT_SCHEMA), fc.constant('git-warp.intent/v2'), fc.string(), fc.integer()),
        kind: fc.oneof(
          fc.constant('node.create'),
          fc.constant('node.put'),
          fc.constant('node.patch'),
          fc.constant('node.remove'),
          fc.constant('edge.link'),
          fc.constant('edge.unlink'),
          fc.constant('node.unknown'),
          fc.integer(),
        ),
        id: fc.oneof(fc.string({ maxLength: 8 }), fc.integer()),
        from: fc.oneof(fc.string({ maxLength: 8 }), fc.integer()),
        label: fc.oneof(fc.string({ maxLength: 8 }), fc.integer()),
        to: fc.oneof(fc.string({ maxLength: 8 }), fc.integer()),
        props: fc.oneof(patchPropBag, fc.constant(null), fc.array(fc.string()), fc.string()),
        extra: fc.oneof(fc.string(), fc.integer()),
      },
      { requiredKeys: ['schema'] },
    );
    const arbitraryPayload: fc.Arbitrary<Record<string, unknown>> = fc.oneof(validCanonical, arbitraryMalformed);

    const expectedValid = (payload: Record<string, unknown>): boolean => {
      if (payload['schema'] !== CANONICAL_INTENT_SCHEMA) { return false; }
      const kind = payload['kind'];
      if (typeof kind !== 'string' || !VALID_KINDS.has(kind)) { return false; }
      const keys = Object.keys(payload);
      const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
      const isPlainProps = (v: unknown, allowUnset: boolean): boolean => {
        if (v === null || typeof v !== 'object' || Array.isArray(v)) { return false; }
        for (const [k, entry] of Object.entries(v)) {
          if (k.length === 0) { return false; }
          if (isUnsetMarker(entry)) {
            if (!allowUnset) { return false; }
          } else if (entry !== null && typeof entry !== 'string' && typeof entry !== 'number' && typeof entry !== 'boolean') {
            return false;
          }
        }
        return true;
      };

      if (kind === 'node.remove') {
        return keys.length === 3 && isNonEmptyStr(payload['id']);
      }
      if (kind === 'edge.link' || kind === 'edge.unlink') {
        return keys.length === 5
          && isNonEmptyStr(payload['from'])
          && isNonEmptyStr(payload['label'])
          && isNonEmptyStr(payload['to']);
      }
      if (kind === 'node.create') {
        const hasProps = Object.hasOwn(payload, 'props');
        const expectedLen = hasProps ? 4 : 3;
        if (keys.length !== expectedLen || !isNonEmptyStr(payload['id'])) { return false; }
        return !hasProps || payload['props'] === undefined || isPlainProps(payload['props'], false);
      }
      if (kind === 'node.put') {
        return keys.length === 4 && isNonEmptyStr(payload['id']) && isPlainProps(payload['props'], false);
      }
      return keys.length === 4 && isNonEmptyStr(payload['id']) && isPlainProps(payload['props'], true);
    };

    let validWitnesses = 0;
    let invalidWitnesses = 0;
    try {
      fc.assert(
        fc.property(arbitraryPayload, (payload) => {
          const shouldPass = expectedValid(payload);
          if (shouldPass) {
            validWitnesses += 1;
          } else {
            invalidWitnesses += 1;
          }
          let passed = false;
          try {
            // @ts-expect-error Fuzz arbitrary runtime inputs
            const intent = Intent.from(payload);
            expect(intent.toDescriptor()).toBeDefined();
            passed = true;
          } catch (error) {
            expect(error).toBeInstanceOf(WarpError);
          }
          expect(passed).toBe(shouldPass);
        }),
        { seed: SEED, numRuns: 200 },
      );
      expect(validWitnesses).toBeGreaterThan(20);
      expect(invalidWitnesses).toBeGreaterThan(20);
    } catch (error) {
      throw new Error(`Descriptor fuzz failed (replay with seed=${String(SEED)}): ${String(error)}`, { cause: error });
    }
  });
});
