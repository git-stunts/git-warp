/** Refusals of the hook installer. */
export default class HookErrorCodes {
  /** The strategy would overwrite a hook, or a part of one, that git-warp did not write or cannot read. */
  static readonly E_HOOK_WOULD_BE_LOST = 'E_HOOK_WOULD_BE_LOST';
}
