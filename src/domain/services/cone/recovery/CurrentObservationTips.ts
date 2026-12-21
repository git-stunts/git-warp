import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConeFrontier from '../ConeFrontier.ts';

/** Writers whose tip in `tips` differs from `frontier`, sorted by writer ID (#1484). */
export function writersBehind(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): Array<readonly [string, string]> {
  return [...tips]
    .filter(([writerId, tipSha]) => foldedSha(frontier, writerId) !== tipSha)
    .sort(([left], [right]) => compareStrings(left, right));
}

/** True iff `frontier` covers the exact same writer set and tip SHAs as `tips`. */
export function frontierMatchesTips(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): boolean {
  const entries = frontier.entries();
  return entries.length === tips.size
    && entries.every(([writer, position]) => tips.get(writer) === position.sha);
}

/** True iff two writer-tip maps contain the exact same writers and tip SHAs. */
export function sameTips(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) { return false; }
  for (const [writer, sha] of left) {
    if (right.get(writer) !== sha) { return false; }
  }
  return true;
}

/** First writer in sorted order present in `frontier` yet absent from `tips`, or null. */
export function firstMissingFrontierWriter(frontier: ConeFrontier | undefined, tips: ReadonlyMap<string, string>): string | null {
  if (frontier === undefined) { return null; }
  const missing = frontier.entries().find(([writerId]) => !tips.has(writerId));
  return missing === undefined ? null : missing[0];
}

/** First writer in sorted order present in `before` yet absent from `after`, or null. */
export function firstMissingTipWriter(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string | null {
  return [...before.keys()].filter((writerId) => !after.has(writerId)).sort(compareStrings)[0] ?? null;
}

/** First writer in sorted order present in `observed` yet absent from `tips`, or null. */
export function firstMissingObservedWriter(observed: ReadonlySet<string>, tips: ReadonlyMap<string, string>): string | null {
  return [...observed].filter((writerId) => !tips.has(writerId)).sort(compareStrings)[0] ?? null;
}

/** The last folded patch SHA of `writerId` in `frontier`, or null when absent. */
export function foldedSha(frontier: ConeFrontier, writerId: string): string | null {
  const position = frontier.position(writerId);
  return position === null ? null : position.sha;
}
