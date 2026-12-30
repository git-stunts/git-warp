import { textDecode } from '../utils/bytes.ts';
import { classifyExistingHook, type HookKind } from './HookClassification.ts';

/** The two marker lines around the part that git-warp owns. An end marker with other text on its line is damaged. */
const MARKERS = /^# --- (?:@git-stunts\/git-warp post-merge hook.*$|end @git-stunts\/git-warp ---(?=[ \t]*$))/gmu;
/** From a start marker to the next end marker. */
const PARTS = /^# --- @git-stunts\/git-warp post-merge hook.*$[\s\S]*?^# --- end @git-stunts\/git-warp ---(?=[ \t]*$)/gmu;
const VERSION_LINES = /^[ \t]*# warp-hook-version:/gmu;

/**
 * The hook file that an installer found. Another owner can have written all of it or a part, so its bytes are
 * kept, and it has text only when the text gives the same bytes back (#1658).
 */
export default class ExistingHook {
  readonly bytes: Uint8Array;
  /** `none` also stands for a file with only white space. */
  readonly kind: HookKind;
  /** The text of the hook, or `null` for a compiled hook or another encoding than UTF-8. */
  readonly text: string | null;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.kind = classifyExistingHook(textDecode(bytes)).kind;
    this.text = exactText(bytes);
    Object.freeze(this);
  }

  /** The text with `body` after it. Every byte of the hook stays. */
  static append(text: string, body: string): string {
    return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}\n${body}`;
  }

  /**
   * The text with `stamped`'s own part in place of each part of git-warp. The rest stays as it is. The answer is
   * `null` when the markers do not show which part git-warp owns.
   */
  static upgrade(text: string, stamped: string): string | null {
    const [replacement] = ownedParts(stamped);
    if (replacement === undefined || ownedParts(text).length === 0) {
      return null;
    }
    return text.replaceAll(PARTS, () => replacement);
  }
}

/**
 * The parts of git-warp, or none when the markers are damaged: a marker is left over or has no partner, or a
 * part does not have exactly one version line, as when the markers between two parts are gone.
 */
function ownedParts(text: string): readonly string[] {
  const parts = text.match(PARTS) ?? [];
  const paired = text.match(MARKERS)?.length === 2 * parts.length;
  return paired && parts.every((part) => part.match(VERSION_LINES)?.length === 1) ? parts : [];
}

function exactText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) {
    return null;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}
