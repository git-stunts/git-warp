import { describe, expect, it, vi } from 'vitest';
import AtomicDescriptorByteBudgetReader, {
  MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES,
} from '../../../src/domain/api/AtomicDescriptorByteBudgetReader.ts';
import DraftTimeline from '../../../src/domain/api/DraftTimeline.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import IntentSequence from '../../../src/domain/api/IntentSequence.ts';
import { applyIntentSequenceToPatch, intentSequenceFromPatch } from '../../../src/domain/api/IntentSequenceRuntime.ts';
import Timeline from '../../../src/domain/api/Timeline.ts';
import WarpWriteGrant from '../../../src/domain/api/WarpWriteGrant.ts';
import ConeWriteExecutor from '../../../src/domain/services/write/ConeWriteExecutor.ts';
import { canonicalStringify } from '../../../src/domain/utils/canonicalStringify.ts';
import WarpAccessPort from '../../../src/ports/WarpAccessPort.ts';
import { createPatchBuilder } from './services/PatchBuilderTestHarness.ts';

const SIZE_REFUSAL = { code: 'E_INTENT_SEQUENCE_SIZE' };

function title(value: string): Intent {
  return Intent.setProperty({ subject: 'n', key: 'p', value });
}

/** The canonical bytes of an atomic array of one, measured by the encoder and not by the reader under test. */
function bytesAsArrayOfOne(intent: Intent): number {
  return new TextEncoder().encode(canonicalStringify({ kind: 'intent.sequence', intents: [intent.descriptor] })).byteLength;
}

/** Grants four times the ceiling, so only the ceiling can refuse. */
class WideGrantAccess extends WarpAccessPort {
  override authorizeWrite(): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({
      authority: 'test:wide',
      budget: { records: 64, bytes: 4 * MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES, work: 50_000 },
    }));
  }
}

describe('the descriptor ceiling on a single intent (#1322)', () => {
  it('measures one intent as an atomic array of one: admits the exact limit and refuses one byte less', () => {
    const single = title('é"x');
    const bytes = bytesAsArrayOfOne(single);
    expect(bytes).toBeLessThan(128);

    expect(IntentSequence.admit(single, new AtomicDescriptorByteBudgetReader(bytes)).input).toBe(single);
    expect(() => IntentSequence.admit(single, new AtomicDescriptorByteBudgetReader(bytes - 1)))
      .toThrowError(expect.objectContaining({ ...SIZE_REFUSAL, message: `Intent descriptor exceeds ${String(bytes - 1)} bytes` }));
  });

  it('keeps an admitted single intent singular, with its own descriptor', () => {
    const single = title('x');
    const admitted = IntentSequence.admit(single);
    expect(admitted.atomic).toBe(false);
    expect(admitted.descriptor).toEqual(single.descriptor);
  });

  it('admits an atomic array, which its construction has already measured', () => {
    const members = [title('x'), title('y')];
    expect(IntentSequence.admit(members).intents).toEqual(members);
  });

  it('refuses every charge when the limit is not a number', () => {
    expect(() => IntentSequence.admit(title('x'), new AtomicDescriptorByteBudgetReader(Number.NaN)))
      .toThrowError(expect.objectContaining(SIZE_REFUSAL));
  });
});

// Each route takes no limit, so these use one intent over the shipped ceiling.
describe('the write ingress refuses one intent over the ceiling before anything runs (#1322)', () => {
  const oversized = title('x'.repeat(MAX_ATOMIC_WRITE_DESCRIPTOR_BYTES));

  it('Warp.execute refuses it under a grant four times the ceiling, without opening the write path', async () => {
    const path = vi.fn().mockRejectedValue(new Error('the write path opened'));
    const executor = new ConeWriteExecutor({ graph: 'g', access: new WideGrantAccess(), path });

    await expect(executor.execute('alice', oversized)).rejects.toMatchObject(SIZE_REFUSAL);
    expect(path).not.toHaveBeenCalled();
    // The control: the same grant lets a small intent through to the write path.
    await expect(executor.execute('alice', title('x'))).rejects.toThrow('the write path opened');
  });

  it('Timeline.write refuses it without calling the writer', async () => {
    const writeIntent = vi.fn();

    await expect(new Timeline({ name: 'events', writer: 'alice', writeIntent }).write(oversized)).rejects.toMatchObject(SIZE_REFUSAL);
    expect(writeIntent).not.toHaveBeenCalled();
  });

  it('DraftTimeline.write refuses it without calling the draft writer', async () => {
    const writeDraft = vi.fn();
    const draft = new DraftTimeline({ name: 'draft', timeline: 'events', writer: 'alice', writeDraft });

    await expect(draft.write(oversized)).rejects.toMatchObject(SIZE_REFUSAL);
    expect(writeDraft).not.toHaveBeenCalled();
  });

  it('still rebuilds and replays a retained patch that holds it', () => {
    const builder = createPatchBuilder({ graphName: 'g', writerId: 'alice' });
    applyIntentSequenceToPatch(IntentSequence.from(oversized), builder);
    const retained = builder.build();

    const recovered = intentSequenceFromPatch(retained);
    const replay = createPatchBuilder({ graphName: 'g', writerId: 'alice' });
    applyIntentSequenceToPatch(recovered, replay);

    expect(recovered.atomic).toBe(false);
    expect(replay.build().ops).toEqual(retained.ops);
  });
});
