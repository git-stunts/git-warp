import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { WARP_WRITER_LIMIT } from '../../../src/application/WarpWriteComposition.ts';
import WarpAccessDenied from '../../../src/domain/api/WarpAccessDenied.ts';
import type WarpWriteGrant from '../../../src/domain/api/WarpWriteGrant.ts';
import WriterFrontierLimit from '../../../src/domain/services/write/WriterFrontierLimit.ts';
import GitWritePublicationHistoryAdapter from '../../../src/infrastructure/adapters/GitWritePublicationHistoryAdapter.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';

/** A fixed composition clock: no write here may depend on host time. */
const CLOCK = (): number => 1_000;

afterEach(async () => {
  vi.restoreAllMocks();
  await fixture.disposeWarpFixtures();
});

describe('Warp write composition (#1075)', () => {
  it('checks every write against the 4,096-writer frontier limit', async () => {
    const refusal = vi.spyOn(WriterFrontierLimit.prototype, 'refusal');
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    expect(refusal).toHaveBeenCalledWith('alice', expect.anything());
    expect(refusal.mock.contexts.map((limit) => limit instanceof WriterFrontierLimit && limit.writers))
      .toEqual([WARP_WRITER_LIMIT]);
  });

  it('proves a publication through the Git publication history adapter', async () => {
    const getNodeInfo = vi.spyOn(GitWritePublicationHistoryAdapter.prototype, 'getNodeInfo');
    const path = await fixture.repository();
    const warp = await fixture.open(path, { clock: CLOCK });

    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    expect(getNodeInfo).toHaveBeenCalledWith(fixture.tip(path, 'alice'));
  });
});

/** An access port that answers writes with a value that is neither a grant nor a denial. */
class NonGrantAccess extends fixture.TestAccess {
  override authorizeWrite(): Promise<WarpWriteGrant | WarpAccessDenied> {
    // @ts-expect-error A JavaScript access port can return a value that is neither a grant nor a denial.
    return Promise.resolve({ notAGrant: true });
  }
}

describe('Warp write attempts and staging by grant (#1074)', () => {
  it('lists the attempts a writer can reconcile, and only that writer\'s', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });
    fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' })));

    const listed = await warp.as('alice').attempts();

    expect(listed).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/u)]);
    const [attempt = ''] = Array.isArray(listed) ? listed : [];
    expect(fixture.retained(await warp.as('alice').reconcile(attempt)).writer).toBe('alice');
    expect(await warp.as('bob').attempts()).toEqual([]);
  });

  it('gives a denied writer its denial and nothing of any attempt', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, new fixture.TestAccess(['mallory']));

    expect(await warp.as('mallory').attempts()).toEqual(new WarpAccessDenied('this writer may not write'));
    expect(await warp.as('mallory').reconcile('0'.repeat(32))).toBeNull();
    expect(await warp.as('mallory').stage('text')).toEqual(new WarpAccessDenied('this writer may not write'));
  });

  it('refuses to stage content larger than the grant budget', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });

    expect(await warp.as('alice').stage('x'.repeat(1024 * 1024 + 1))).toEqual(new WarpAccessDenied('budget-exhausted'));
  });

  it('treats an access answer that is not a grant as a denial', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK }, new NonGrantAccess());

    expect(await warp.as('alice').attempts()).toEqual(new WarpAccessDenied('the access boundary gave no grant'));
  });
});
