import type LoggerPort from '../../../ports/LoggerPort.ts';
import type RetainedWriteCoreMismatchError from '../../errors/RetainedWriteCoreMismatchError.ts';
import { buildWriteAttemptRef } from '../../utils/WriteAttemptRefLayout.ts';

const PAGE_COUNT = '`count` covers only the refs that this sweep read; the clone can hold more';
const UNSUPPORTED = `The recovery sweep skipped write-attempt refs in a layout this build does not read. Only for a retired layout (version 1), delete each ref with \`git update-ref -d <ref>\`; that abandons the answer of its attempt. Keep a ref that a newer git-warp wrote, and finish its attempt with that build. ${PAGE_COUNT}`;
const MISMATCHED = `The recovery sweep met write-attempt records that do not match the receipt core custody retained for them. They are altered or corrupt: keep their refs and report this. ${PAGE_COUNT}`;

/**
 * Tells the logger what a recovery sweep can only leave as it is (#1107): refs in a layout this
 * build does not read, and records custody's retained core contradicts. Each is told once however
 * often its recovery sweeps, and names no more refs than one sweep's page holds.
 */
export default class WriteSweepReport {
  readonly #graph: string;
  readonly #logger: LoggerPort;
  #unsupportedTold = false;
  #mismatchedTold = false;

  constructor(fields: { readonly graph: string; readonly logger: LoggerPort }) {
    this.#graph = fields.graph;
    this.#logger = fields.logger;
    Object.freeze(this);
  }

  unsupported(refs: readonly string[]): void {
    if (refs.length === 0 || this.#unsupportedTold) {
      return;
    }
    this.#unsupportedTold = true;
    this.#logger.warn(UNSUPPORTED, { graph: this.#graph, code: 'E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED', count: refs.length, refs });
  }

  mismatched(refusals: readonly RetainedWriteCoreMismatchError[]): void {
    const [first] = refusals;
    if (first === undefined || this.#mismatchedTold) {
      return;
    }
    this.#mismatchedTold = true;
    const refs = refusals.map(({ attempt }) => buildWriteAttemptRef(this.#graph, attempt));
    this.#logger.warn(MISMATCHED, { graph: this.#graph, code: first.code, count: refs.length, refs });
  }
}
