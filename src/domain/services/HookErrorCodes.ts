/** Refusals of the hook installer. */
export default class HookErrorCodes {
  /** The strategy would switch on a hook of another owner that Git does not run. */
  static readonly E_HOOK_NOT_EXECUTABLE = 'E_HOOK_NOT_EXECUTABLE';
  /** The strategy would overwrite a hook, or a part of one, that git-warp did not write or cannot read. */
  static readonly E_HOOK_WOULD_BE_LOST = 'E_HOOK_WOULD_BE_LOST';
}
