import type LogFields from '../../domain/types/log/LogFields.ts';
import type PackMaintenanceError from './PackMaintenanceError.ts';
import PackMaintenanceErrorCodes from './PackMaintenanceErrorCodes.ts';
import PackMaintenanceFailure from './PackMaintenanceFailure.ts';

/** The repack completed, but the packs could not be counted after it (#1041). */
export default class PackRecountFailure extends PackMaintenanceFailure {
  readonly #error: PackMaintenanceError;
  readonly #packsBefore: number;

  constructor(facts: { readonly error: PackMaintenanceError; readonly packsBefore: number }) {
    super();
    this.#error = facts.error;
    this.#packsBefore = facts.packsBefore;
    Object.freeze(this);
  }

  override message(): string {
    return 'The repack completed, but the packs could not be counted after it';
  }

  override fields(): LogFields {
    return {
      code: PackMaintenanceErrorCodes.E_PACK_RECOUNT_FAILED, ...this.#error.fields(), packsBefore: this.#packsBefore, packsAfter: null,
    };
  }
}
