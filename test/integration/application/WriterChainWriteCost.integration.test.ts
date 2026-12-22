import { afterAll, beforeAll, expect, it } from 'vitest';
import { gitProcesses } from '../../helpers/GitProcessCount.ts';
import * as fixture from '../../helpers/WarpWriteFixture.ts';
import * as seeds from '../../helpers/WriterChainSeed.ts';

/**
 * The Git processes one write starts for each writer chain the clone holds (#1331). PR #1330
 * lowered the writer limit of WriterFrontierOverflow to 2, where the fixed cost of a write
 * hides its cost for each chain. This test measures one write by an existing writer at
 * {@link FEW} and at {@link MANY} writer chains, every chain folded and checkpointed, and
 * bounds the slope between them. The writer limit is raised through the `/testing` override,
 * so both writes are admitted.
 *
 * Measured on main at `821199547` (Docker): 208 processes at 1 chain, 310 at 64 and 525 at
 * 256. The first chains past one add a one-time step of about 33 processes, so the slope is
 * measured from {@link FEW} = 64, above that step: (525 - 310) / 192 = 1.12 per chain. A write
 * that read each writer's head three times would add about 3 per chain.
 */
const FEW = 64;
const MANY = 256;
const OVERRIDES = { writers: 2 * MANY };
const WRITER = seeds.EXISTING_WRITER;
/** At most 1.5 Git processes for each added writer chain: one head read each, and some slack. */
const MAX_PROCESSES_PER_CHAIN = 1.5;
/**
 * At least one Git process for each added writer chain: the write reads each writer's head.
 * A counter that saw only some Git starts would report a smaller slope.
 */
const MIN_PROCESSES_PER_CHAIN = 1;
/**
 * The fixed cost of one write is 208 Git processes at one chain. A counter that saw only some
 * Git starts would report less than this floor at {@link FEW} chains.
 */
const FIXED_COST_FLOOR = 200;
const SEED_TIMEOUT_MS = 120_000;
const CLEANUP_TIMEOUT_MS = 30_000;

const measured = new Map<number, Readonly<{ processes: number; outcome: string }>>();

/** One write by the existing writer on a copy of a seed with `chains` writer chains. */
async function measureOneWrite(chains: number): Promise<void> {
  const seed = await seeds.seedRepository(seeds.poolOf(chains - 1), OVERRIDES);
  const path = await seeds.copyOf(seed);
  let outcome = '';
  const processes = await gitProcesses(async () => {
    outcome = await seeds.writeOnce(path, WRITER, `measured-at-${String(chains)}`, OVERRIDES);
  });
  measured.set(chains, Object.freeze({ processes, outcome }));
}

/** The measurement at `chains`; the beforeAll hook took it. */
function at(chains: number): Readonly<{ processes: number; outcome: string }> {
  const result = measured.get(chains);
  if (result === undefined) {
    throw new Error(`No write was measured at ${String(chains)} writer chains`);
  }
  return result;
}

beforeAll(async () => {
  await measureOneWrite(FEW);
  await measureOneWrite(MANY);
}, SEED_TIMEOUT_MS);

afterAll(async () => {
  await fixture.disposeWarpFixtures();
  await seeds.disposeWriterChainSeeds();
}, CLEANUP_TIMEOUT_MS);

it('admits and retains both measured writes', () => {
  expect([at(FEW).outcome, at(MANY).outcome]).toEqual(['retained', 'retained']);
});

it(`starts at most ${String(MAX_PROCESSES_PER_CHAIN)} Git processes for each added writer chain`, () => {
  const added = at(MANY).processes - at(FEW).processes;
  expect(added, `Git processes added by ${String(MANY - FEW)} writer chains`).toBeLessThanOrEqual(MAX_PROCESSES_PER_CHAIN * (MANY - FEW));
});

it('counts every Git process the write starts', () => {
  const added = at(MANY).processes - at(FEW).processes;
  expect(at(FEW).processes, `Git processes for one write at ${String(FEW)} writer chains`).toBeGreaterThanOrEqual(FIXED_COST_FLOOR);
  expect(added, `Git processes added by ${String(MANY - FEW)} writer chains`).toBeGreaterThanOrEqual(MIN_PROCESSES_PER_CHAIN * (MANY - FEW));
});
