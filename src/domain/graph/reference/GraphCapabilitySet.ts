import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import GraphCapabilityToken from './GraphCapabilityToken.ts';

const MAX_TOKENS = 64;

/**
 * The capability tokens that a graph reference needs, or that a reading
 * holds as its grant (#819). The set keeps its tokens in code-unit order,
 * so one set has one encoding. Duplicates are refused, not merged.
 */
export default class GraphCapabilitySet {
  static readonly MAX_TOKENS = MAX_TOKENS;
  static readonly EMPTY: GraphCapabilitySet = new GraphCapabilitySet([]);

  readonly #tokens: readonly string[];

  constructor(tokens: readonly GraphCapabilityToken[]) {
    this.#tokens = Object.freeze(requireTokens(tokens));
    Object.freeze(this);
  }

  /** The set of the named tokens. */
  static of(tokens: readonly string[]): GraphCapabilitySet {
    return new GraphCapabilitySet(tokens.map((token) => new GraphCapabilityToken(token)));
  }

  /** The token names, in code-unit order. */
  tokens(): readonly string[] {
    return this.#tokens;
  }

  isEmpty(): boolean {
    return this.#tokens.length === 0;
  }

  /** The tokens of this set that `grant` does not hold. */
  missingFrom(grant: GraphCapabilitySet): GraphCapabilitySet {
    const held = new Set(grant.#tokens);
    const missing = this.#tokens.filter((token) => !held.has(token));
    return new GraphCapabilitySet(missing.map((token) => new GraphCapabilityToken(token)));
  }

  equals(other: GraphCapabilitySet): boolean {
    return other.#tokens.length === this.#tokens.length && other.#tokens.every((token, index) => token === this.#tokens[index]);
  }
}

/** The sorted names of `tokens`; refuses non-tokens, duplicates and oversized sets. */
function requireTokens(tokens: readonly GraphCapabilityToken[]): string[] {
  const valid = Array.isArray(tokens) && tokens.length <= MAX_TOKENS
    && tokens.every((token) => token instanceof GraphCapabilityToken);
  if (!valid) {
    throw new GraphReferenceError('A capability set holds at most 64 capability tokens', 'E_GRAPH_REFERENCE_INVALID');
  }
  const names = tokens.map((token) => token.toString()).sort(compareStrings);
  if (names.some((name, index) => index > 0 && name === names[index - 1])) {
    throw new GraphReferenceError('A capability set must not repeat a token', 'E_GRAPH_REFERENCE_INVALID', { context: { tokens: names } });
  }
  return names;
}
