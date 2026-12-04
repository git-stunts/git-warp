import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import IndeterminateWriteReceipt from '../../../src/domain/api/IndeterminateWriteReceipt.ts';
import RivalSettlementCustody from '../../helpers/RivalSettlementCustody.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';

/** A fixed composition clock: no write here may depend on host time. */
const CLOCK = (): number => 1_000;

afterEach(async () => {
  await fixture.disposeWarpFixtures();
});

describe('RivalSettlementCustody (#1074)', () => {
  it('settles a rival core first, so a write it wraps meets a real settlement conflict and keeps its commit', async () => {
    const path = await fixture.repository();
    const warp = await fixture.open(path, { clock: CLOCK, wrapCustody: (custody) => new RivalSettlementCustody(custody, 'mallory') });

    const receipt = await warp.as('alice').execute(intent.node.add({ subject: 'n' }));

    expect(receipt).toBeInstanceOf(IndeterminateWriteReceipt);
    const answer = receipt instanceof IndeterminateWriteReceipt ? { requirement: receipt.requirement, commit: receipt.publication?.toString() ?? null } : null;
    expect(answer).toEqual({ requirement: 'retention-unavailable', commit: fixture.tip(path, 'alice') });
  });

  it('leaves a write retained without it, so the conflict is the rival\'s', async () => {
    const warp = await fixture.open(await fixture.repository(), { clock: CLOCK });

    expect(fixture.retained(await warp.as('alice').execute(intent.node.add({ subject: 'n' }))).writer).toBe('alice');
  });
});
