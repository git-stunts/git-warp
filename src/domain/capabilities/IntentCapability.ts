/**
 * Unmaterialized intent capability for declarative machine work admission.
 */

import type { IntentAdmissionReceipt } from '../admission/IntentAdmissionReceipt.ts';
import type { WarpIntentDescriptor } from '../types/WarpIntentDescriptor.ts';

/** The coordinate that owns a queue of intents: the strand, not the writer that queued them. */
export type QueuedIntentOwner = Readonly<{ strandId: string }>;

export default abstract class IntentCapability {
  /** Admit an unmaterialized intent descriptor directly to the worldline. */
  abstract admitIntent(_descriptor: WarpIntentDescriptor): Promise<IntentAdmissionReceipt>;

  /** Queue an intent for a speculative strand. */
  abstract queueIntent(
    _strandId: string,
    _descriptor: WarpIntentDescriptor,
  ): Promise<IntentAdmissionReceipt>;

  /**
   * List the unmaterialized intents that `queueIntent` queued on one strand.
   *
   * Queues belong to strands. A writer identifier does not select a queue.
   */
  abstract getStrandQueuedIntents(_owner: QueuedIntentOwner): Promise<WarpIntentDescriptor[]>;
}
