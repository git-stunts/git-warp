/**
 * Scale-verification lane (#1341, `npm run test:scale`): the frontier anchor boundedness
 * witness (#1197, D2) close to `frontierBytes`, where scale is the claim. The integration
 * suite checks the same invariant at 64 and 4,096 heads
 * (test/integration/infrastructure/adapters/ObservationFrontierAnchors.integration.test.ts).
 *
 * Invariant: when the last of 70,000 writer heads changes, retaining the new frontier adds the same
 * 3 commits as at 64 heads: one leaf anchor, one branch anchor and the attempt's carrier.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { WARP_SUPPORT_LIMITS } from '../../src/application/WarpWriteComposition.ts';
import FixtureHeads from '../helpers/FixtureHeads.ts';
import { commitsAddedByOneChangedHead } from '../helpers/FrontierAnchorRetention.ts';
import ObservationCustodyFixture from '../helpers/ObservationCustodyFixture.ts';

const fixture = new ObservationCustodyFixture();
const fixtureHeads = new FixtureHeads();
const SCALE_WRITERS = 70_000;
const CASE_TIMEOUT_MS = 600_000;
/** Removing a repository of 70,000 heads and their anchors outlasts the default hook timeout on a slow runner. */
const CLEANUP_TIMEOUT_MS = 300_000;

afterEach(async () => {
  await fixture.dispose();
}, CLEANUP_TIMEOUT_MS);

describe('frontier anchors bound what one changed head costs at scale (#1197, D2)', () => {
  it(`adds the same 3 commits when the last of ${String(SCALE_WRITERS)} writer heads changes`, async () => {
    const path = await fixture.repository('sha1');
    const opened = await fixture.open(path, { limit: 8, limits: WARP_SUPPORT_LIMITS });

    expect(await commitsAddedByOneChangedHead(opened, path, fixtureHeads, SCALE_WRITERS)).toBe(3);
  }, CASE_TIMEOUT_MS);
});
