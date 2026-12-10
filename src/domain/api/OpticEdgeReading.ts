import OpticError from '../errors/OpticError.ts';
import { freezePlurality, type Plurality } from './PluralityRuntime.ts';

type OpticEdgeReadingFields = {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly present: boolean;
  readonly plurality?: readonly Plurality[];
  /** The traversal depth; omitted or null outside a traversal. */
  readonly depth?: number | null;
};

function requireDepth(depth: number | null): number | null {
  if (depth !== null && (!Number.isSafeInteger(depth) || depth < 1)) {
    throw new OpticError('An edge reading depth must be a positive integer or null');
  }
  return depth;
}

function requirePart(value: string, part: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new OpticError(`An edge reading needs a non-empty ${part}`);
  }
  return value;
}

/**
 * One answer about an edge (#1052, decision D1): whether the edge `from -label-> to` is present,
 * which needs the edge and both endpoints alive. It follows the node reading: presence, plus
 * the concurrency behind it.
 */
export default class OpticEdgeReading {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly present: boolean;
  /** `LifecyclePlurality` when a remove of the edge raced an add. Empty when nothing raced. */
  readonly plurality: readonly Plurality[];
  /**
   * How many steps from a traversal's origin the edge is: the depth of the node whose expansion
   * found it, plus one (#1052, traversal ruling 3). Null for an edge or edges-around reading.
   */
  readonly depth: number | null;

  constructor(fields: OpticEdgeReadingFields) {
    this.from = requirePart(fields.from, 'from node');
    this.to = requirePart(fields.to, 'to node');
    this.label = requirePart(fields.label, 'label');
    if (typeof fields.present !== 'boolean') {
      throw new OpticError('An edge reading present indicator must be a boolean');
    }
    this.present = fields.present;
    this.plurality = freezePlurality(fields.plurality ?? []);
    this.depth = requireDepth(fields.depth ?? null);
    Object.freeze(this);
  }
}
