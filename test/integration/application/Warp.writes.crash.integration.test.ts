import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { WarpAccessDenied, type Warp } from '../../../index.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { KILL_POINTS, type KillPoint } from '../../helpers/KillingObservationCustody.ts';
import { GRAPH, attemptRefs, disposeWarpFixtures, git, open, repository, tip } from '../../helpers/WarpWriteFixture.ts';
import { runWriteChild, type WriteChildExit } from '../../helpers/WarpWriteChild.ts';
import WholeStateTraps from '../../helpers/WholeStateTraps.ts';
import WriteReceiptSummary from '../../helpers/WriteReceiptSummary.ts';

/**
 * #1077 crash witness. A real child process arms a write and dies by a real SIGKILL at a defined
 * kill point, from a fault hook in its custody port rather than from timing. The parent process
 * then reopens `Warp` with the whole-state traps armed, finds the attempt through `attempts`, and
 * checks that `reconcile` answers what became of the write, the same way on every ask (#1074).
 */
afterEach(async () => {
  await disposeWarpFixtures();
});

const WRITER = 'alice';
/**
 * The kill points of the sequence run, one per child write; `null` lets the write finish.
 * Invariant: whatever the earlier writes left behind, each write's kill point is reconciled as it
 * would be alone, and every armed attempt turns stale once a later write lands. The shortest
 * sequence that covers all 16 adjacent ordered pairs is a de Bruijn sequence of order 2 over
 * {armed, published, settled, none}, with 17 steps (#1341). It holds two armed attempts before
 * a landing and checks both during reconciliation. The seeded run of 50 random points that
 * it replaces held the same 16 pairs, with
 * repeats. The sequence ends on `armed`, so the run also checks an attempt that no later write
 * overtakes, which the seeded run (ending on `none`) did not.
 */
const SEQUENCE: readonly (KillPoint | null)[] = [
  'armed', 'armed', 'published', 'armed', 'settled', 'armed', null, 'published', 'published',
  'settled', 'published', null, 'settled', 'settled', null, null, 'armed',
];
const SEQUENCE_TIMEOUT_MS = 600_000;
const CRASH_TIMEOUT_MS = 120_000;

/** Runs `use` on a freshly opened Warp, with the whole-state traps armed, and closes it. */
async function withTrappedWarp<T>(path: string, use: (warp: Warp) => Promise<T>): Promise<T> {
  const traps = WholeStateTraps.arm();
  const warp = await open(path);
  try {
    const result = await use(warp);
    expect(traps.hits).toEqual([]);
    return result;
  } finally {
    await warp.close();
    traps.disarm();
  }
}

async function attemptsOf(warp: Warp): Promise<readonly string[]> {
  const listed = await warp.as(WRITER).attempts();
  if (listed instanceof WarpAccessDenied) {
    throw new Error(listed.cause);
  }
  return listed;
}

async function reconciled(path: string, attempt: string): Promise<ReturnType<WriteReceiptSummary['plain']>> {
  return await withTrappedWarp(path, async (warp) => WriteReceiptSummary.of(await warp.as(WRITER).reconcile(attempt)).plain());
}

/** The attempt a child named as it died, after checking that a real SIGKILL ended it at that point. */
function killedAttempt(exit: WriteChildExit, point: KillPoint): string {
  expect(exit.signal, exit.describe()).toBe('SIGKILL');
  const killed = exit.killed();
  expect(killed?.point, exit.describe()).toBe(point);
  const attempt = killed?.attempt ?? null;
  if (attempt === null) {
    throw new Error(`The child named no attempt: ${exit.describe()}`);
  }
  return attempt;
}

function chainOf(path: string): readonly string[] {
  return tip(path, WRITER) === null ? [] : git(path, ['rev-list', buildWriterRef(GRAPH, WRITER)]).split('\n');
}

function retainedAt(commit: string | null, attempt: string | null = null) {
  return { kind: 'retained', commit, attempt, detail: null, coordinate: expect.stringMatching(/^warp-observation:1:/u) };
}

function unresolved(attempt: string) {
  return { kind: 'indeterminate', commit: null, attempt, detail: 'publication-unresolved', coordinate: null };
}

const STALE = { kind: 'unpublished', commit: null, attempt: null, detail: 'stale-predecessor', coordinate: null };

describe('a write process killed by SIGKILL after its attempt arms', () => {
  it('leaves an armed attempt that answers unresolved until the writer moves on, then unpublished, on every ask', { timeout: CRASH_TIMEOUT_MS }, async () => {
    const path = await repository();
    const attempt = killedAttempt(await runWriteChild({ path, writer: WRITER, kill: 'armed', subjects: ['doc'] }), 'armed');

    expect(tip(path, WRITER)).toBeNull();
    expect(await withTrappedWarp(path, attemptsOf)).toContain(attempt);
    expect(await reconciled(path, attempt)).toEqual(unresolved(attempt));
    expect(await reconciled(path, attempt)).toEqual(unresolved(attempt));
    expect(attemptRefs(path)).toHaveLength(1);

    // The writer's next patch shows the killed attempt can no longer land.
    const next = await withTrappedWarp(path, async (warp) => WriteReceiptSummary.of(await warp.as(WRITER).execute(intent.node.add({ subject: 'next' }))).plain());
    expect(next).toEqual(retainedAt(tip(path, WRITER)));
    expect(await reconciled(path, attempt)).toEqual(STALE);
    expect(await reconciled(path, attempt)).toEqual(STALE);
    expect(attemptRefs(path)).toEqual([]);
    expect(chainOf(path)).toHaveLength(1);
  });

  it.each(['published', 'settled'] as const)('recovers a write killed at %s as retained at the commit that landed, on every ask', { timeout: CRASH_TIMEOUT_MS }, async (point) => {
    const path = await repository();
    const attempt = killedAttempt(await runWriteChild({ path, writer: WRITER, kill: point, subjects: ['doc'] }), point);
    const landed = tip(path, WRITER);

    expect(landed).not.toBeNull();
    expect(await withTrappedWarp(path, attemptsOf)).toContain(attempt);
    const first = await reconciled(path, attempt);
    expect(first).toEqual(retainedAt(landed));
    expect(await reconciled(path, attempt)).toEqual(first);
    expect(attemptRefs(path)).toEqual([]);
    expect(chainOf(path)).toEqual([landed]);
  });
});

/** What the parent expects of one stress write, from its kill point. */
type StressStep = { readonly index: number; readonly point: KillPoint | null };

/** Each ordered pair of consecutive kill points in `points`, named once. */
function consecutivePairs(points: readonly (KillPoint | null)[]): ReadonlySet<string> {
  return new Set(points.slice(1).map((point, index) => `${points[index] ?? 'none'}>${point ?? 'none'}`));
}

async function verifySequence(points: readonly (KillPoint | null)[]): Promise<void> {
  const steps: StressStep[] = points.map((point, index) => ({ index, point }));
  const path = await repository();
  const landed: string[] = [];
  let armed: string[] = [];

  for (const { index, point } of steps) {
    const exit = await runWriteChild({ path, writer: WRITER, kill: point, subjects: [`stress:${String(index)}`] });
    if (point === null) {
      expect(exit.code, exit.describe()).toBe(0);
      const [receipt] = exit.receipts();
      expect(receipt?.kind, exit.describe()).toBe('retained');
      expect(receipt?.commit).toBe(tip(path, WRITER));
      expect(exit.events.at(-1)?.hits).toEqual([]);
      landed.push(receipt?.commit ?? '');
    } else if (point === 'armed') {
      const attempt = killedAttempt(exit, point);
      expect(await reconciled(path, attempt)).toEqual(unresolved(attempt));
      armed.push(attempt);
      continue;
    } else {
      const attempt = killedAttempt(exit, point);
      const recovered = await reconciled(path, attempt);
      expect(recovered).toEqual(retainedAt(tip(path, WRITER)));
      landed.push(recovered.commit ?? '');
    }
    // A write landed, so every attempt armed before it can no longer land.
    for (const attempt of armed) {
      expect(await reconciled(path, attempt)).toEqual(STALE);
    }
    armed = [];
  }

  expect([...chainOf(path)].reverse()).toEqual(landed);
  expect(new Set(landed).size).toBe(landed.length);
  expect(attemptRefs(path)).toHaveLength(armed.length);
  for (const attempt of armed) {
    expect(await reconciled(path, attempt)).toEqual(unresolved(attempt));
  }
}

describe('kill points in every order across child-process writes', () => {
  it('takes each ordered pair of kill points once', () => {
    const choices = [...KILL_POINTS, null];
    const expected = choices.flatMap((first) => choices.map((second) => `${first ?? 'none'}>${second ?? 'none'}`));

    expect([...consecutivePairs(SEQUENCE)].sort()).toEqual(expected.sort());
    expect(SEQUENCE).toHaveLength(expected.length + 1);
    expect(SEQUENCE.at(-1)).toBe('armed');
  });

  it(`reconciles every attempt of ${String(SEQUENCE.length)} child writes killed in that order`, { timeout: SEQUENCE_TIMEOUT_MS }, async () => {
    await verifySequence(SEQUENCE);
  });

  it('makes all three armed attempts stale after the next publication', { timeout: CRASH_TIMEOUT_MS }, async () => {
    await verifySequence(['armed', 'armed', 'armed', 'published']);
  });
});
