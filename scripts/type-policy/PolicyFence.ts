import { z } from 'zod';

import { PolicyInputError } from './PolicyInputError.ts';
import { readPolicyInput } from './readPolicyInput.ts';

const fenceDocumentSchema = z.object({ wildcardCount: z.number().int().nonnegative() });

/** The validated wildcard ratchet ceiling from `contracts/any-fence.json`. */
export class PolicyFence {
  readonly wildcardCount: number;

  private constructor(wildcardCount: number) {
    this.wildcardCount = wildcardCount;
    Object.freeze(this);
  }

  static async parse(path: string, text: string): Promise<PolicyFence> {
    const document = await readPolicyInput(path, () => fenceDocumentSchema.safeParse(JSON.parse(text)));
    if (document instanceof PolicyInputError) {
      throw document;
    }
    if (!document.success) {
      throw new PolicyInputError(path, '"wildcardCount" must be a finite, nonnegative integer');
    }
    return new PolicyFence(document.data.wildcardCount);
  }
}
