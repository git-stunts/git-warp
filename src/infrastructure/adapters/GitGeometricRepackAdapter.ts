import { setImmediate } from 'node:timers/promises';
import nullLogger from '../../domain/utils/nullLogger.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import PackMaintenancePort from '../../ports/PackMaintenancePort.ts';
import type { GitError, GitPlumbing } from './gitErrorClassification.ts';
import { PACK_COUNT_THRESHOLD, type default as GitPackDirectory } from './GitPackDirectory.ts';

/** The only repack form `@git-stunts/plumbing` allows (#1100). */
const REPACK = Object.freeze(['repack', '--geometric=2', '-d']);

/** An error does not say what Git did: plumbing also refuses a repack that Git finished after 30 s. */
const ENDED_WITH_ERROR = 'Pack maintenance ended with an error';

/** The most UTF-16 code units of Git's stderr that a warning carries: the last ones, where Git says why it stopped. */
const STDERR_LIMIT = 2_000;
/** The second half of a character that the limit cut in two. */
const LEADING_LOW_SURROGATE = /^[\uDC00-\uDFFF]/;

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
 * Plumbing reports a repack that takes more than 30 s as an error, also when Git finished it, and
 * stops one at 120 s. The warning therefore gives the pack count before and after the repack.
 *
 * A repack can leave more packs than the threshold: it failed, or the packs are marked
 * `.keep`. The next repack then waits for another threshold of new packs, so that a
 * repository which cannot be repacked does not pay for a repack after every save.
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
      try {
        await this.#maintain();
      } catch (error) {
        this.#logger.warn(ENDED_WITH_ERROR, failureOf(error));
      }
    }
    this.#running = null;
  }

  async #maintain(): Promise<void> {
    const directory = await this.#packs.path();
    const count = await this.#packs.count();
    if (count <= PACK_COUNT_THRESHOLD) {
      this.#limit = PACK_COUNT_THRESHOLD;
      return;
    }
    if (count <= this.#limit || GitGeometricRepackAdapter.#repacking.has(directory)) {
      return;
    }
    const failure = await this.#repack(directory);
    let packsAfter: number | null = null;
    try {
      packsAfter = await this.#packs.count();
      this.#limit = limitAfterRepack(packsAfter);
    } finally {
      if (failure !== null) {
        this.#logger.warn(ENDED_WITH_ERROR, { ...failure, packsBefore: count, packsAfter });
      }
    }
  }

  /** Runs the repack, and returns how it failed or null. */
  async #repack(directory: string): Promise<MaintenanceFailure | null> {
    GitGeometricRepackAdapter.#repacking.add(directory);
    try {
      await this.#plumbing.execute({ args: [...REPACK] });
      return null;
    } catch (error) {
      return failureOf(error);
    } finally {
      GitGeometricRepackAdapter.#repacking.delete(directory);
    }
  }
}

type MaintenanceFailure = Readonly<{ reason: string; stderr?: string }>;

function failureOf(error: unknown): MaintenanceFailure {
  if (!(error instanceof Error)) {
    return { reason: String(error) };
  }
  const { message, details }: GitError = error;
  const stderr = (details?.stderr ?? '').trim();
  return stderr === '' ? { reason: message } : { reason: message, stderr: stderr.slice(-STDERR_LIMIT).replace(LEADING_LOW_SURROGATE, '') };
}

/** The pack count the next repack must pass, given the packs that the last one left. */
function limitAfterRepack(left: number): number {
  return left <= PACK_COUNT_THRESHOLD ? PACK_COUNT_THRESHOLD : left + PACK_COUNT_THRESHOLD;
}
