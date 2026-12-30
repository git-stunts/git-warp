import type LogFields from '../../domain/types/log/LogFields.ts';

/**
 * One stage of pack maintenance that failed (#1041). Each subclass is a stage, and says only what
 * git-warp knows there. None says that the packs are unchanged, because git-warp cannot know it.
 */
export default abstract class PackMaintenanceFailure {
  /** The warning that the logger gets. */
  abstract message(): string;

  /** The facts known at this stage. The `code` field tells which warning it is. */
  abstract fields(): LogFields;
}
