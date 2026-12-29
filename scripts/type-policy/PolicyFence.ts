import { z } from 'zod';

import { PolicyInputError } from './PolicyInputError.ts';

const fenceDocumentSchema = z.object({ wildcardCount: z.number().int().nonnegative() });

/** The validated wildcard ratchet ceiling from `contracts/any-fence.json`. */
export class PolicyFence {
  readonly wildcardCount: number;

  private constructor(wildcardCount: number) {
    this.wildcardCount = wildcardCount;
    Object.freeze(this);
  }

  static parse(path: string, text: string): PolicyFence {
    let document;
    try {
      document = fenceDocumentSchema.safeParse(JSON.parse(text));
    } catch (cause) {
      throw PolicyInputError.fromCause(path, cause instanceof Error ? cause : null);
    }
    if (!document.success) {
      throw new PolicyInputError(path, '"wildcardCount" must be a finite, nonnegative integer');
    }
    return new PolicyFence(document.data.wildcardCount);
  }
}
