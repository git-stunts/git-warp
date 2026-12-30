import ObserverProjection from '../services/query/ObserverProjection.ts';
import { requireStrandId } from '../crdt/StrandId.ts';
import EdgeSelection from './EdgeSelection.ts';
import EdgeSelectionQuestion from './EdgeSelectionQuestion.ts';
import EntityInventoryQuestion from './EntityInventoryQuestion.ts';
import NodeSelection from './NodeSelection.ts';
import NodeSelectionQuestion from './NodeSelectionQuestion.ts';
import WarpReadRequestError from '../errors/WarpReadRequestError.ts';
import type { EdgeIntentFields } from './Intent.ts';
import ObserverIdentity from './ObserverIdentity.ts';
import Purpose from './Purpose.ts';
import ReadBudget from './ReadBudget.ts';
import TraversalAperture from './TraversalAperture.ts';

type WarpReadRequestFields = {
  readonly projection?: ObserverProjection | null;
  readonly witnessScope?: 'sequence' | 'fold' | null;
  readonly retention?: 'coordinate' | null;
  readonly strandId?: string | null;
  readonly contentId?: string | null;
  readonly graph: string;
  readonly observer: ObserverIdentity;
  readonly purpose: Purpose;
  readonly question: string;
  readonly subject: string | null;
  readonly key: string | null;
  /** The edge an edge question names; omitted or null for a node question. */
  readonly edge?: EdgeIntentFields | null;
  /** The aperture a traversal question asks; omitted or null for any other question. */
  readonly aperture?: TraversalAperture | null;
  /** What a selection asks each node or edge to show; omitted or null for any other question. */
  readonly selection?: NodeSelection | EdgeSelection | null;
  readonly revision?: string | null;
  readonly budget: ReadBudget | null;
};

function validateIdentifiers(graph: string, question: string): void {
  if (typeof graph !== 'string' || graph.length === 0) {
    throw new WarpReadRequestError('A read request needs a non-empty graph identifier');
  }
  if (typeof question !== 'string' || question.length === 0) {
    throw new WarpReadRequestError('A read request needs a non-empty question identifier');
  }
}

function isNonEmpty(value: string): boolean {
  return typeof value === 'string' && value.length > 0;
}

/** A question names a node (`subject`) or an edge, never both. */
function validateTarget(subject: string | null, edge: EdgeIntentFields | null): void {
  if (edge === null) {
    validateSubject(subject);
    return;
  }
  if (subject !== null) {
    throw new WarpReadRequestError('A read request names a subject or an edge, not both');
  }
  if (![edge.from, edge.to, edge.label].every(isNonEmpty)) {
    throw new WarpReadRequestError('A read request edge needs a non-empty from, to and label');
  }
}

function validateSubject(subject: string | null): void {
  if (subject === null || !isNonEmpty(subject)) {
    throw new WarpReadRequestError('A read request needs a non-empty subject or an edge');
  }
}

function validateKey(key: string | null, edge: EdgeIntentFields | null): void {
  if (key === null) {
    return;
  }
  if (!isNonEmpty(key)) {
    throw new WarpReadRequestError('A read request key must be a non-empty string or null');
  }
  if (edge !== null) {
    throw new WarpReadRequestError('A read request asks no property of an edge');
  }
}

function validateScope(observer: ObserverIdentity, purpose: Purpose, budget: ReadBudget | null): void {
  if (!(observer instanceof ObserverIdentity)) {
    throw new WarpReadRequestError('A read request needs an ObserverIdentity');
  }
  if (!(purpose instanceof Purpose)) {
    throw new WarpReadRequestError('A read request needs a Purpose');
  }
  if (budget !== null && !(budget instanceof ReadBudget)) {
    throw new WarpReadRequestError('A read request budget must be a ReadBudget or null');
  }
}

/** The questions that name no node, edge or property by themselves. */
const GRAPH_WIDE_QUESTIONS: ReadonlySet<string> = new Set([EntityInventoryQuestion.NAME, NodeSelectionQuestion.NAME, EdgeSelectionQuestion.NAME]);

function graphWide(fields: WarpReadRequestFields): boolean {
  return GRAPH_WIDE_QUESTIONS.has(fields.question) || fields.witnessScope === 'sequence' || fields.witnessScope === 'fold';
}

function witnessProjection(fields: WarpReadRequestFields) {
  const scope = fields.witnessScope ?? null;
  const projection = fields.projection ?? null;
  if ((scope === 'fold') !== (projection instanceof ObserverProjection)) {
    throw new WarpReadRequestError('A structural fold must declare its projection to access policy');
  }
  return { scope, projection };
}

function validateFields(fields: WarpReadRequestFields, edge: EdgeIntentFields | null): void {
  validateIdentifiers(fields.graph, fields.question);
  if (graphWide(fields)) {
    if (fields.subject !== null || fields.key !== null || edge !== null) {
      throw new WarpReadRequestError('A graph-wide request names no node, edge or property');
    }
  } else {
    validateTarget(fields.subject, edge);
  }
  validateKey(fields.key, edge);
  validateScope(fields.observer, fields.purpose, fields.budget);
}

const READ_REVISION = /^[0-9a-f]{64}$/u;

function validateRevision(revision: string | null, aperture: TraversalAperture | null): void {
  if (revision !== null && (aperture === null || typeof revision !== 'string' || !READ_REVISION.test(revision))) {
    throw new WarpReadRequestError('A traversal revision needs an aperture and a SHA-256 identity');
  }
}

function validateAperture(aperture: TraversalAperture | null, fields: WarpReadRequestFields): void {
  if (aperture === null) {
    return;
  }
  if (!(aperture instanceof TraversalAperture)) {
    throw new WarpReadRequestError('A read request aperture must be a TraversalAperture or null');
  }
  if (fields.subject !== aperture.origin || fields.key !== null) {
    throw new WarpReadRequestError('A traversal read request names its origin as its subject, and no key');
  }
}

/** A selection and its question come together, so a port that decides on `question` never misses what the elements must show. */
function requestedSelection(fields: WarpReadRequestFields): NodeSelection | EdgeSelection | null {
  const selection = fields.selection ?? null;
  if ((fields.question === NodeSelectionQuestion.NAME) !== (selection instanceof NodeSelection)) {
    throw new WarpReadRequestError('A node selection request, and no other, needs a NodeSelection');
  }
  if ((fields.question === EdgeSelectionQuestion.NAME) !== (selection instanceof EdgeSelection)) {
    throw new WarpReadRequestError('An edge selection request, and no other, needs an EdgeSelection');
  }
  return selection;
}

/**
 * What the access boundary is asked to authorize before cone records or patch payloads are read. For a node,
 * property or edge question it names the exact target, so a port can grant one subject,
 * property or edge and refuse another. An edges-around question (`node.edges-around/v1`)
 * names only its centre node as `subject`; the port does not see each edge or neighbour,
 * and a grant discloses the ID, label and liveness of every neighbour. An edge question
 * (`edge.presence/v1`) discloses whether both endpoints are alive. A traversal question
 * (`node.traverse/v1`) names its origin as `subject` and its whole `aperture`: the origin,
 * `maxDepth`, direction and labels. Its `revision` identifies the exact writer tips captured from ref
 * metadata. Resumed pages present the same revision for authorization. A witness sequence
 * (`witnessScope: 'sequence'`) is authorized once at admission and again for each exact
 * `(subject, key)` target before storage access. A structural fold (`witnessScope: 'fold'`)
 * presents its `projection` at admission and currently requires an unrestricted subject match
 * (`match` equal to `'*'` or containing `'*'`); structurally restricted folds fail closed before
 * storage access (#1442, #1468). A node selection (`node.selection/v1`) names no node: it presents
 * its `selection`, the property keys and the content that each node must show, and a grant
 * discloses the ID of every live node that shows them. An edge selection (`edge.selection/v1`)
 * presents its `selection` in the same way, with the label that each edge must have or null, and a
 * grant discloses the ends and the label of every present edge that meets it. A port decides on `question` as well as on the target.
 */
export default class WarpReadRequest {
  readonly projection: ObserverProjection | null;
  readonly witnessScope: 'sequence' | 'fold' | null;
  readonly retention: 'coordinate' | null;
  /** The issued strand being read, or null for the parent Warp. */
  readonly strandId: string | null;
  readonly contentId: string | null;
  readonly graph: string;
  readonly observer: ObserverIdentity;
  readonly purpose: Purpose;
  /** The versioned question, such as `node.property/v1`. */
  readonly question: string;
  /** The node the question asks about, or null when it asks about an edge. */
  readonly subject: string | null;
  /** The property the question asks about, or null when it asks about a node or an edge itself. */
  readonly key: string | null;
  /** The edge the question asks about, named as a write names it, or null for a node question. */
  readonly edge: Readonly<EdgeIntentFields> | null;
  /** What a traversal question may reach, or null for any other question. */
  readonly aperture: TraversalAperture | null;
  /** What a selection asks each node or edge to show, or null for any other question. Its class says which. */
  readonly selection: NodeSelection | EdgeSelection | null;
  /** Opaque identity of the exact writer frontier authorized for a traversal page. */
  readonly revision: string | null;
  /** The budget the caller asked for, or null to take the observer's default. */
  readonly budget: ReadBudget | null;

  constructor(fields: WarpReadRequestFields) {
    const edge = fields.edge ?? null;
    const aperture = fields.aperture ?? null;
    validateFields(fields, edge);
    validateAperture(aperture, fields);
    const revision = fields.revision ?? null;
    validateRevision(revision, aperture);
    this.contentId = capturedContentId(fields);
    this.strandId = requestStrand(fields.strandId);
    this.retention = requestedRetention(fields.retention);
    const witness = witnessProjection(fields);
    this.witnessScope = witness.scope;
    this.projection = witness.projection;
    this.graph = fields.graph;
    this.observer = fields.observer;
    this.purpose = fields.purpose;
    this.question = fields.question;
    this.subject = fields.subject;
    this.key = fields.key;
    this.edge = edge === null ? null : Object.freeze({ from: edge.from, to: edge.to, label: edge.label });
    this.aperture = aperture;
    this.selection = requestedSelection(fields);
    this.revision = revision;
    this.budget = fields.budget;
    Object.freeze(this);
  }
}

function capturedContentId(fields: WarpReadRequestFields): string | null {
  const id = fields.contentId ?? null;
  if (fields.question === 'content.open/v1' ? !isNonEmpty(id ?? '') : id !== null) {
    throw new WarpReadRequestError('Only a stream open names a captured content identity');
  }
  return id;
}

function requestStrand(id: string | null | undefined): string | null {
  return id === null || id === undefined ? null : requireStrandId(id);
}

function requestedRetention(value: WarpReadRequestFields['retention']): 'coordinate' | null {
  const retention = value ?? null;
  if (retention !== null && retention !== 'coordinate') {
    throw new WarpReadRequestError('Unrecognized read retention request');
  }
  return retention;
}
