import { describe, expect, it, vi } from 'vitest';
import { PolicyInputError } from '../../../../scripts/type-policy/PolicyInputError.ts';
import { readPolicyInput } from '../../../../scripts/type-policy/readPolicyInput.ts';

const PATH = 'contracts/any-fence.json';
const NOT_AN_ERROR = 'EACCES';

describe('readPolicyInput (#1407)', () => {
  it('answers the value that the read gives', async () => {
    expect(await readPolicyInput(PATH, () => 'text')).toBe('text');
  });

  it.each([
    { failure: 'an absent path', thrown: Object.assign(new Error('no such file'), { code: 'ENOENT' }), reason: 'no such file', absent: true },
    { failure: 'another system error', thrown: Object.assign(new Error('denied'), { code: 'EACCES' }), reason: 'denied', absent: false },
    { failure: 'an error without a code', thrown: new SyntaxError('bad JSON'), reason: 'bad JSON', absent: false },
    { failure: 'a thrown value that is not an Error', thrown: NOT_AN_ERROR, reason: 'the thrown value is not an Error', absent: false },
  ])('answers an input error that names the path for $failure', async ({ thrown, reason, absent }) => {
    const failure = await readPolicyInput(PATH, vi.fn().mockRejectedValue(thrown));

    expect(failure).toBeInstanceOf(PolicyInputError);
    expect(failure).toMatchObject({ path: PATH, absent, message: `Failed to load ${PATH}: ${reason}` });
  });
});
