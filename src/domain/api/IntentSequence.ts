import WarpError from '../errors/WarpError.ts';
import AtomicDescriptorByteBudgetReader from './AtomicDescriptorByteBudgetReader.ts';
export { MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES } from './AtomicDescriptorByteBudgetReader.ts';
import Intent, { type IntentDescriptor, type IntentKind } from './Intent.ts';
import { hasCanonicalSchemaField } from './CanonicalIntentDescriptor.ts';

export const MAX_ATOMIC_WRITE_INTENTS = 50_000;

export type AtomicIntentArray = readonly [Intent, ...Intent[]];
export type WriteIntentMember = Intent | IntentDescriptor;
export type WriteIntentInput = WriteIntentMember | readonly WriteIntentMember[];
export type NormalizedWriteIntentInput<TInput extends WriteIntentInput> =
  TInput extends WriteIntentMember ? Intent : AtomicIntentArray;

export type AtomicIntentDescriptor = Readonly<{
  readonly kind: 'intent.sequence';
  readonly intents: readonly IntentDescriptor[];
}>;

export type WriteIntentDescriptor = IntentDescriptor | AtomicIntentDescriptor;

type NormalizedIntentSequence = Readonly<{
  readonly atomic: boolean;
  readonly descriptor: WriteIntentDescriptor;
  readonly input: Intent | AtomicIntentArray;
  readonly intents: AtomicIntentArray;
}>;

const normalizedSequences = new WeakMap<object, IntentSequence>();

/** One validated write request that will lower into exactly one patch. */
export default class IntentSequence {
  readonly #atomic: boolean;
  readonly #descriptor: WriteIntentDescriptor;
  readonly #input: Intent | AtomicIntentArray;
  readonly #intents: AtomicIntentArray;

  private constructor(input: WriteIntentInput) {
    const normalized = normalizeIntentSequence(input);
    this.#atomic = normalized.atomic;
    this.#descriptor = normalized.descriptor;
    this.#input = normalized.input;
    this.#intents = normalized.intents;
    Object.freeze(this);
  }

  static from(input: WriteIntentInput): IntentSequence {
    if (typeof input === 'object' && input !== null) {
      const known = normalizedSequences.get(input);
      if (known !== undefined) {
        return known;
      }
    }
    const sequence = new IntentSequence(input);
    normalizedSequences.set(sequence.input, sequence);
    return sequence;
  }

  /**
   * Normalizes a new write and holds it to the descriptor ceiling. An atomic array is measured
   * when it is built; a single Intent is measured here, exactly as an array of one. Every write
   * ingress calls this. {@link IntentSequence.from} does not measure a single Intent, because it
   * also rebuilds the retained patches of a draft, and one stored before this ceiling must rebuild.
   * A retained `createNode` or `putNode` of several operations rebuilds as an array, which is measured.
   */
  static admit(input: WriteIntentInput, budget = new AtomicDescriptorByteBudgetReader()): IntentSequence {
    const sequence = IntentSequence.from(input);
    if (!sequence.atomic) {
      atomicDescriptor(sequence.intents, budget);
    }
    return sequence;
  }

  /** Copies and freezes array inputs while preserving their normalized public type. */
  static snapshot<TInput extends WriteIntentInput>(
    input: TInput,
  ): NormalizedWriteIntentInput<TInput>;
  static snapshot(input: WriteIntentInput): Intent | AtomicIntentArray {
    return IntentSequence.from(input).input;
  }

  get atomic(): boolean {
    return this.#atomic;
  }

  get descriptor(): WriteIntentDescriptor {
    return this.#descriptor;
  }

  get input(): Intent | AtomicIntentArray {
    return this.#input;
  }

  get intents(): AtomicIntentArray {
    return this.#intents;
  }

  get kinds(): readonly IntentKind[] {
    return Object.freeze(this.#intents.map(({ kind }) => kind));
  }
}

function isWriteIntentArray(input: WriteIntentInput): input is readonly WriteIntentMember[] {
  return Array.isArray(input);
}

function normalizeIntentSequence(input: WriteIntentInput): NormalizedIntentSequence {
  if (isWriteIntentArray(input)) {
    return normalizeAtomicIntentArray(input);
  }
  if (input instanceof Intent || hasCanonicalSchemaField(input)) {
    const admitted = Intent.from(input);
    const intents = freezeIntentArray(admitted, []);
    return Object.freeze({
      atomic: false,
      descriptor: admitted.descriptor,
      input: admitted,
      intents,
    });
  }
  throw new WarpError(
    'Intent sequence requires an Intent or a non-empty Intent array',
    'E_INTENT_SEQUENCE_INPUT',
  );
}

function normalizeAtomicIntentArray(input: readonly WriteIntentMember[]): NormalizedIntentSequence {
  requireAtomicIntentCardinality(input);
  const first = requireIntent(input[0], 0);
  const intents = freezeIntentArray(first, input.slice(1));
  const descriptor = atomicDescriptor(intents);
  return Object.freeze({ atomic: true, descriptor, input: intents, intents });
}

function requireAtomicIntentCardinality(input: readonly WriteIntentMember[]): void {
  if (input.length === 0) {
    throw new WarpError(
      'Atomic intent array must contain at least one Intent',
      'E_INTENT_SEQUENCE_EMPTY',
    );
  }
  if (input.length > MAX_ATOMIC_WRITE_INTENTS) {
    throw new WarpError(
      `Atomic intent array exceeds ${String(MAX_ATOMIC_WRITE_INTENTS)} Intents`,
      'E_INTENT_SEQUENCE_CARDINALITY',
    );
  }
}

function freezeIntentArray(first: Intent, remaining: readonly WriteIntentMember[]): AtomicIntentArray {
  const intents: [Intent, ...Intent[]] = [requireIntent(first, 0)];
  for (const [offset, candidate] of remaining.entries()) {
    intents.push(requireIntent(candidate, offset + 1));
  }
  return Object.freeze(intents);
}

function requireIntent(candidate: WriteIntentMember | undefined, index: number): Intent {
  if (candidate instanceof Intent) {
    return candidate;
  }
  if (candidate !== undefined && hasCanonicalSchemaField(candidate)) {
    return Intent.from(candidate);
  }
  throw new WarpError(
    `Atomic intent array member ${String(index)} is not an Intent`,
    'E_INTENT_SEQUENCE_MEMBER',
  );
}

function atomicDescriptor(
  intents: AtomicIntentArray,
  budget = new AtomicDescriptorByteBudgetReader(),
): AtomicIntentDescriptor {
  const descriptors: IntentDescriptor[] = [];
  for (const intent of intents) {
    const descriptor = intent.descriptorWithinAtomicBudget(budget);
    budget.include(descriptor);
    descriptors.push(descriptor);
  }
  return Object.freeze({
    kind: 'intent.sequence',
    intents: Object.freeze(descriptors),
  });
}
