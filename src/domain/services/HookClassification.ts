const DELIMITER_START_PREFIX = '# --- @git-stunts/git-warp post-merge hook';
const VERSION_MARKER_PREFIX = '# warp-hook-version:';
export const VERSION_PLACEHOLDER = '__WARP_HOOK_VERSION__';

export type HookKind = 'none' | 'ours' | 'foreign';

export interface HookClassification {
  kind: HookKind;
  version?: string;
  appended?: boolean;
}

/**
 * Classifies an existing hook file's content.
 *
 * Determines whether the hook is absent, ours (with version), or foreign (third-party).
 *
 * @param content - File content or null if missing
 * @returns Classification result
 */
export function classifyExistingHook(content: string | null | undefined): HookClassification {
  if (content === null || content === undefined || content.trim() === '') {
    return { kind: 'none' };
  }

  const versionMatch = extractVersion(content);
  if (versionMatch !== null) {
    const appended = content.includes(DELIMITER_START_PREFIX);
    return { kind: 'ours', version: versionMatch, appended };
  }

  return { kind: 'foreign' };
}

/**
 * Extracts the warp hook version from a hook file's content.
 *
 * @param content - File content to search
 * @returns The version string, or null if not found
 */
function extractVersion(content: string): string | null {
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith(VERSION_MARKER_PREFIX)) {
      const version = trimmed.slice(VERSION_MARKER_PREFIX.length).trim();
      if (version.length > 0 && version !== VERSION_PLACEHOLDER) {
        return version;
      }
    }
  }
  return null;
}
