/** The `code` field of each pack maintenance warning (#1041). A log filter can depend on these values. */
export default class PackMaintenanceErrorCodes {
  /** The packs could not be counted, so no repack started. */
  static readonly E_PACK_PREFLIGHT_FAILED = 'E_PACK_PREFLIGHT_FAILED';
  /** The repack command ended with an error. */
  static readonly E_PACK_REPACK_UNCERTAIN = 'E_PACK_REPACK_UNCERTAIN';
  /** The repack command passed a deadline. */
  static readonly E_PACK_REPACK_DEADLINE = 'E_PACK_REPACK_DEADLINE';
  /** The repack completed, and the count after it failed. */
  static readonly E_PACK_RECOUNT_FAILED = 'E_PACK_RECOUNT_FAILED';
}
