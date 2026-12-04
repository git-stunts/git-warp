import GraphReferenceError from '../../errors/GraphReferenceError.ts';

const FIELD_SEPARATOR = '\x00';

/**
 * The identity of one structural ownership fact (#819, #1200). Two facts that
 * pin the same manifest under the same slot are still two attachments; the
 * identity keeps them apart, and storage identity cannot stand in for it.
 */
export default class ReferenceAttachmentId {
  readonly #value: string;

  constructor(value: string) {
    if (typeof value !== 'string' || value.length === 0 || value.includes(FIELD_SEPARATOR)) {
      throw new GraphReferenceError('A reference attachment id must be a non-empty string without NUL bytes', 'E_GRAPH_REFERENCE_INVALID', {
        context: { attachment: value },
      });
    }
    this.#value = value;
    Object.freeze(this);
  }

  equals(other: ReferenceAttachmentId): boolean {
    return other.#value === this.#value;
  }

  toString(): string {
    return this.#value;
  }
}
