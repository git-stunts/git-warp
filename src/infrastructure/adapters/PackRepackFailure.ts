import type LogFields from '../../domain/types/log/LogFields.ts';
import PackMaintenanceError from './PackMaintenanceError.ts';
import PackMaintenanceErrorCodes from './PackMaintenanceErrorCodes.ts';
import PackMaintenanceFailure from './PackMaintenanceFailure.ts';

/**
 * The repack command ended with an error, so what it did to the packs is not certain (#1041). The
 * error of the command is the primary fact. A count that also failed is told beside it, as `recount`.
 */
export default class PackRepackFailure extends PackMaintenanceFailure {
  readonly #command: PackMaintenanceError;
  readonly #packsBefore: number;
  readonly #after: number | PackMaintenanceError;

  constructor(facts: {
    readonly command: PackMaintenanceError;
    readonly packsBefore: number;
    /** The count after the command, or why there is none. */
    readonly after: number | PackMaintenanceError;
  }) {
    super();
    this.#command = facts.command;
    this.#packsBefore = facts.packsBefore;
    this.#after = facts.after;
    Object.freeze(this);
  }

  override message(): string {
    return this.#command.deadline
      ? 'The repack command passed a deadline: it may have completed, or may still run'
      : 'The repack command ended with an error, and what it did to the packs is not certain';
  }

  override fields(): LogFields {
    const code = this.#command.deadline ? PackMaintenanceErrorCodes.E_PACK_REPACK_DEADLINE : PackMaintenanceErrorCodes.E_PACK_REPACK_UNCERTAIN;
    const known = { code, ...this.#command.fields(), packsBefore: this.#packsBefore };
    return this.#after instanceof PackMaintenanceError
      ? { ...known, packsAfter: null, recount: this.#after.fields() }
      : { ...known, packsAfter: this.#after };
  }
}
