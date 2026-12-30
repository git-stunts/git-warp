import type LogFields from '../../domain/types/log/LogFields.ts';
import type PackMaintenanceError from './PackMaintenanceError.ts';
import PackMaintenanceErrorCodes from './PackMaintenanceErrorCodes.ts';
import PackMaintenanceFailure from './PackMaintenanceFailure.ts';

/** The pack directory or the count before the repack could not be read, so no repack started (#1041). */
export default class PackPreflightFailure extends PackMaintenanceFailure {
  readonly #error: PackMaintenanceError;

  constructor(error: PackMaintenanceError) {
    super();
    this.#error = error;
    Object.freeze(this);
  }

  override message(): string {
    return 'Pack maintenance started no repack: the packs could not be counted';
  }

  override fields(): LogFields {
    return { code: PackMaintenanceErrorCodes.E_PACK_PREFLIGHT_FAILED, ...this.#error.fields() };
  }
}
