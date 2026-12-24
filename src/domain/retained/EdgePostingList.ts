import ConeRecordError from '../errors/ConeRecordError.ts';
import type { ConeDirection } from '../services/cone/ConeRecordKey.ts';
import { decodeEdgeKey, encodeEdgeKey, FIELD_SEPARATOR } from '../services/KeyCodec.ts';

/** Constructor fields of an edge posting list. */
export type EdgePostingListFields = {
  readonly direction: ConeDirection;
  readonly subject: string;
  /** The label of every listed edge, or null for the list of every label. */
  readonly label: string | null;
};

const HEX_UNIT_WIDTH = 4;

/**
 * One edge posting list of the record trie (#1437): the edges that have the
 * subject node as `from` (`out`) or as `to` (`in`), either with one label or
 * with any label. A list holds only edges of its own direction, subject and
 * label, so a read of one list opens no record that another list owns.
 */
export default class EdgePostingList {
  readonly direction: ConeDirection;
  readonly subject: string;
  readonly label: string | null;

  constructor(fields: EdgePostingListFields) {
    if (!isDirection(fields.direction)) {
      throw invalid('An edge posting list needs the direction out or in');
    }
    if (!isIdentity(fields.subject) || !isLabelScope(fields.label)) {
      throw invalid('An edge posting list needs a subject, and a label or null, without the field separator');
    }
    this.direction = fields.direction;
    this.subject = fields.subject;
    this.label = fields.label;
    Object.freeze(this);
  }

  /** The four lists that hold `edgeKey`: with and without its label, at its `from` node and at its `to` node. */
  static holding(edgeKey: string): readonly EdgePostingList[] {
    const { from, to, label } = decodeEdgeKey(edgeKey);
    return Object.freeze([
      new EdgePostingList({ direction: 'out', subject: from, label }),
      new EdgePostingList({ direction: 'out', subject: from, label: null }),
      new EdgePostingList({ direction: 'in', subject: to, label }),
      new EdgePostingList({ direction: 'in', subject: to, label: null }),
    ]);
  }

  /** True when this list holds the edge `edgeKey`. */
  holds(edgeKey: string): boolean {
    const edge = canonicalEdge(edgeKey);
    return edge !== null && subjectOf(this.direction, edge) === this.subject && (this.label === null || this.label === edge.label);
  }

  /**
   * The part of a held edge key that differs inside this list: the other
   * node, then the label when the list holds every label. Two tails compare
   * as their edge keys do.
   */
  tail(edgeKey: string): string {
    if (!this.holds(edgeKey)) {
      throw invalid('An edge posting list does not hold this edge');
    }
    const { from, to, label } = decodeEdgeKey(edgeKey);
    const other = this.direction === 'out' ? to : from;
    return this.label === null ? `${other}${FIELD_SEPARATOR}${label}` : other;
  }

  /**
   * Where `edgeKey`, an edge at this list's subject in its direction, lies in the order of this
   * list: the key of the edge to the same other node that this list would hold. A list of one
   * label does not hold an edge with another label, but a walk of it can still resume after one.
   */
  positionOf(edgeKey: string): string {
    const edge = canonicalEdge(edgeKey);
    if (edge === null || subjectOf(this.direction, edge) !== this.subject) {
      throw invalid('An edge posting list has no position for an edge at another subject');
    }
    const other = this.direction === 'out' ? edge.to : edge.from;
    return edgeKeyAt(this.direction, this.subject, { other, label: this.label ?? edge.label });
  }

  /** The edge key that has `tail` in this list. */
  edgeKeyOf(tail: string): string {
    const parts = this.#tailParts(tail);
    const [other, label] = parts;
    if (parts.length !== 2 || other === undefined || label === undefined || !parts.every(isIdentity)) {
      throw invalid('An edge posting tail does not name an edge of its list');
    }
    return edgeKeyAt(this.direction, this.subject, { other, label });
  }

  #tailParts(tail: string): readonly string[] {
    return this.label === null ? tail.split(FIELD_SEPARATOR) : [tail, this.label];
  }

  /**
   * The identity a record key routes on. It uses the exact UTF-16 code units
   * of the subject and the label, so two different strings never give one
   * identity, also when one has a lone surrogate.
   */
  identity(): string {
    const scope = this.label === null ? ['all'] : ['label', codeUnits(this.label)];
    return [this.direction, codeUnits(this.subject), ...scope].join(FIELD_SEPARATOR);
  }

  equals(other: EdgePostingList): boolean {
    return other.direction === this.direction && other.subject === this.subject && other.label === this.label;
  }
}

type DecodedEdge = ReturnType<typeof decodeEdgeKey>;

function isDirection(value: string): boolean {
  return value === 'out' || value === 'in';
}

function isLabelScope(label: string | null): boolean {
  return label === null || isIdentity(label);
}

/** The fields of `edgeKey` when it is the one encoding of an edge, else null. */
function canonicalEdge(edgeKey: string): DecodedEdge | null {
  const edge = decodeEdgeKey(edgeKey);
  const fields = [edge.from, edge.to, edge.label];
  return edgeKey === encodeEdgeKey(edge.from, edge.to, edge.label) && fields.every(isIdentity) ? edge : null;
}

function edgeKeyAt(direction: ConeDirection, subject: string, rest: { readonly other: string; readonly label: string }): string {
  return direction === 'out' ? encodeEdgeKey(subject, rest.other, rest.label) : encodeEdgeKey(rest.other, subject, rest.label);
}

function subjectOf(direction: ConeDirection, edge: DecodedEdge): string {
  return direction === 'out' ? edge.from : edge.to;
}

function isIdentity(value: string): boolean {
  return typeof value === 'string' && value.length > 0 && !value.includes(FIELD_SEPARATOR);
}

function codeUnits(text: string): string {
  return Array.from({ length: text.length }, (_unit, position) => text.charCodeAt(position).toString(16).padStart(HEX_UNIT_WIDTH, '0')).join('');
}

function invalid(message: string): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT' });
}
