import GraphReferenceError from '../../errors/GraphReferenceError.ts';

const TOKEN_PATTERN = /^[a-z0-9][a-z0-9._:/-]*$/u;

/**
 * One capability that a reading must hold before it may resolve a graph
 * reference (#819). A token is an opaque, lower-case name; a reading's grant
 * holds tokens, and a reference lists the tokens it needs.
 */
export default class GraphCapabilityToken {
  static readonly MAX_LENGTH = 128;

  readonly #value: string;

  constructor(value: string) {
    this.#value = requireToken(value);
    Object.freeze(this);
  }

  toString(): string {
    return this.#value;
  }
}

function requireToken(value: string): string {
  const valid = typeof value === 'string' && value.length <= GraphCapabilityToken.MAX_LENGTH && TOKEN_PATTERN.test(value);
  if (!valid) {
    throw new GraphReferenceError('Capability token must be 1 to 128 characters of [a-z0-9._:/-], starting with a letter or digit', 'E_GRAPH_REFERENCE_INVALID', {
      context: { token: value },
    });
  }
  return value;
}
