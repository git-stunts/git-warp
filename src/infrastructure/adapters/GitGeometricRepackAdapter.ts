import { setImmediate } from 'node:timers/promises';
import { CommandRetryPolicy } from '@git-stunts/plumbing';
import nullLogger from '../../domain/utils/nullLogger.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import PackMaintenancePort from '../../ports/PackMaintenancePort.ts';
import type { GitPlumbing } from './gitErrorClassification.ts';
import { PACK_COUNT_THRESHOLD, type default as GitPackDirectory } from './GitPackDirectory.ts';
import PackMaintenanceError from './PackMaintenanceError.ts';
import type PackMaintenanceFailure from './PackMaintenanceFailure.ts';
import PackPreflightFailure from './PackPreflightFailure.ts';
import PackRecountFailure from './PackRecountFailure.ts';
import PackRepackFailure from './PackRepackFailure.ts';

/** The only repack form `@git-stunts/plumbing` allows (#1100). */
const REPACK = Object.freeze(['repack', '--geometric=2', '-d']);

/** Plumbing stops the repack process after 30 minutes. Its default for a command is 120 seconds. */
const REPACK_TIME_LIMIT_MS = 1_800_000;

/**
 * One attempt: a repack changes the repository, so git-warp never runs it again after an error.
 * There is no retry budget, because no second attempt exists: {@link REPACK_TIME_LIMIT_MS} is the
 * only time limit of the repack.
 */
const RUN_ONCE = Object.freeze(new CommandRetryPolicy({ maxAttempts: 1, totalTimeout: 0 }));

/**
 * Runs `git repack --geometric=2 -d` when a save leaves more than
 * {@link PACK_COUNT_THRESHOLD} packs (#1041).
 *
 * The repack rolls the small packs up into one new pack and keeps every object of them,
 * unreachable objects too. Git deletes an old pack only after the new pack is in place, so a
 * repack that stops early loses no object. Saves that end while maintenance runs
 * share one more count after it. One process runs at most one repack of a repository at a
 * time; separate processes are not coordinated, and Git keeps their repacks safe.
 *
 * A failure is a {@link PackMaintenanceFailure} of the stage that it stopped: before the repack,
 * in the repack command, or in the count after it. The logger gets one warning for each run.
 *
 * A repack can leave more packs than the threshold: it failed, or the packs are marked
 * `.keep`. The next repack then waits for another threshold of new packs, so that a
 * repository which cannot be repacked does not pay for a repack after every save. When the
 * count after the repack is not known, the wait starts from the count before it. A later count at
 * or below the threshold ends the wait.
 */
export default class GitGeometricRepackAdapter extends PackMaintenancePort {
  /** The pack directories that this process is repacking now. */
  static readonly #repacking = new Set<string>();

  readonly #plumbing: Pick<GitPlumbing, 'execute'>;
  readonly #packs: Pick<GitPackDirectory, 'path' | 'count'>;
  readonly #logger: LoggerPort;
  readonly #saveReturned: () => Promise<void>;
  #limit = PACK_COUNT_THRESHOLD;
  #noted = false;
  #running: Promise<void> | null = null;

  constructor(options: {
    readonly plumbing: Pick<GitPlumbing, 'execute'>;
    readonly packs: Pick<GitPackDirectory, 'path' | 'count'>;
    readonly logger?: LoggerPort | undefined;
    /** Settles once the save that was just noted has returned to its caller. */
    readonly saveReturned?: () => Promise<void>;
  }) {
    super();
    this.#plumbing = options.plumbing;
    this.#packs = options.packs;
    this.#logger = options.logger ?? nullLogger;
    // The event loop runs every promise callback, the save's return included, before an immediate.
    this.#saveReturned = options.saveReturned ?? (async () => { await setImmediate(); });
  }

  override afterSave(): void {
    this.#noted = true;
    this.#running ??= this.#run();
  }

  override async settled(): Promise<void> {
    await this.#running;
  }

  async #run(): Promise<void> {
    while (this.#noted) {
      await this.#saveReturned();
      this.#noted = false;
      const failure = await this.#maintain();
      if (failure !== null) {
        this.#logger.warn(failure.message(), failure.fields());
      }
    }
    this.#running = null;
  }

  async #maintain(): Promise<PackMaintenanceFailure | null> {
    const found = await attempted(async () => ({ directory: await this.#packs.path(), packsBefore: await this.#packs.count() }));
    if (found instanceof PackMaintenanceError) {
      return new PackPreflightFailure(found);
    }
    const { directory, packsBefore } = found;
    if (packsBefore <= PACK_COUNT_THRESHOLD) {
      this.#limit = PACK_COUNT_THRESHOLD;
      return null;
    }
    if (packsBefore <= this.#limit || GitGeometricRepackAdapter.#repacking.has(directory)) {
      return null;
    }
    return await this.#repacked(directory, packsBefore);
  }

  /** Runs the repack and counts again. A failed count never hides how the command ended. */
  async #repacked(directory: string, packsBefore: number): Promise<PackMaintenanceFailure | null> {
    const command = await attempted(async () => await this.#repack(directory));
    const after = await attempted(async () => await this.#packs.count());
    this.#limit = limitAfterRepack(after instanceof PackMaintenanceError ? packsBefore : after);
    if (command instanceof PackMaintenanceError) {
      return new PackRepackFailure({ command, packsBefore, after });
    }
    return after instanceof PackMaintenanceError ? new PackRecountFailure({ error: after, packsBefore }) : null;
  }

  /** However the command ends, a later repack of the directory can start. */
  async #repack(directory: string): Promise<string> {
    GitGeometricRepackAdapter.#repacking.add(directory);
    try {
      return await this.#plumbing.execute({ args: [...REPACK], retryPolicy: RUN_ONCE, timeout: REPACK_TIME_LIMIT_MS });
    } finally {
      GitGeometricRepackAdapter.#repacking.delete(directory);
    }
  }
}

/** The result of a step, or what its failure said. It never rejects. */
async function attempted<T>(step: () => Promise<T>): Promise<T | PackMaintenanceError> {
  try {
    return await step();
  } catch (error) {
    return new PackMaintenanceError(error);
  }
}

/** The pack count the next repack must pass, given the packs that the last one left. */
function limitAfterRepack(left: number): number {
  return left <= PACK_COUNT_THRESHOLD ? PACK_COUNT_THRESHOLD : left + PACK_COUNT_THRESHOLD;
}
