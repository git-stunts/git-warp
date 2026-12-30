/**
 * Keeps the pack count of a repository bounded (#1041).
 *
 * A bulk `git fast-import` can leave one more pack, and every Git process searches every
 * pack. An implementation reduces the pack count when it passes a limit, outside the save
 * that wrote the objects.
 */
export default abstract class PackMaintenancePort {
  /**
   * Notes that a save ended. The call returns at once and never throws. Maintenance starts
   * only after the save returned to its caller, and its failure never reaches that caller.
   */
  abstract afterSave(): void;

  /** Waits for the maintenance already noted. It never rejects. */
  abstract settled(): Promise<void>;
}
