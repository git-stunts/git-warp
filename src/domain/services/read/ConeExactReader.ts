import OpticQuestionError from '../../errors/OpticQuestionError.ts';
import readingByteSize from './ReadingByteSize.ts';
import WitnessPropertyQuestion from '../../api/WitnessPropertyQuestion.ts';
import ContentQuestion from '../../api/ContentQuestion.ts';
import type { OpticAnswer } from '../../api/OpticAnswer.ts';
import { readConeContent, type OpenCapturedContent } from './ConeContentReader.ts';
import EdgeQuestion from '../../api/EdgeQuestion.ts';
import NodePropertyQuestion from '../../api/NodePropertyQuestion.ts';
import NodeQuestion from '../../api/NodeQuestion.ts';
import OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type OpticQuestion from '../../api/OpticQuestion.ts';
import OpticReading from '../../api/OpticReading.ts';
import type { OpticValue } from '../../api/OpticValue.ts';
import type { Plurality } from '../../api/Plurality.ts';
import { encodeEdgeKey } from '../KeyCodec.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey from '../cone/ConeRecordKey.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { createStateReader } from '../state/StateReader.ts';
import { edgeVisible } from '../state/StateSerializer.ts';

/** The question kinds that one exact read answers with exactly one reading. */
export type ExactQuestion = WitnessPropertyQuestion | ContentQuestion | NodeQuestion | NodePropertyQuestion | EdgeQuestion;

const NODE_RECORDS = 1;

/**
 * Answers the questions whose reading is exactly one record lookup away (#1052): node
 * presence, a node property and edge presence. Each reads only the records its answer needs,
 * in one batch, under the read's fixed basis.
 */
export default class ConeExactReader {
  /** Whether a question is one this reader answers. */
  static answers(question: OpticQuestion): question is ExactQuestion {
    return question instanceof WitnessPropertyQuestion || question instanceof ContentQuestion || question instanceof NodeQuestion || question instanceof NodePropertyQuestion || question instanceof EdgeQuestion;
  }

  /** The records the answer reads: the node's record, or the edge's record and its endpoints'. */
  static cost(question: ExactQuestion): number {
    if (question instanceof ContentQuestion) { return ConeExactReader.cost(question.owner); }
    if (question instanceof EdgeQuestion) {
      return endpointIds(question).length + 1;
    }
    return NODE_RECORDS;
  }

  /** A decoder may inspect its trace only when that trace fits the observer's grant. */
  static projectedAnswer(question: ExactQuestion, trace: OpticAnswer, availableBytes: number): OpticAnswer | null {
    if (!(question instanceof WitnessPropertyQuestion)) { return trace; }
    if (!(trace instanceof OpticReading)) { throw new OpticQuestionError('Expected a property trace'); }
    return readingByteSize(trace) > availableBytes ? null : question.project(trace);
  }

  static async answer(question: ExactQuestion, scope: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis; readonly openContent: OpenCapturedContent }): Promise<OpticAnswer> {
    if (question instanceof ContentQuestion) { return await readConeContent(question, scope); }
    if (question instanceof EdgeQuestion) {
      return await edgeReading(question, scope);
    }
    if (question instanceof NodePropertyQuestion || question instanceof WitnessPropertyQuestion) {
      return await nodeReading(question.subject, question.key, scope);
    }
    return await nodeReading(question.subject, null, scope);
  }
}

function endpointIds(question: EdgeQuestion): string[] {
  return question.from === question.to ? [question.from] : [question.from, question.to];
}

async function edgeReading(question: EdgeQuestion, scope: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }): Promise<OpticEdgeReading> {
  const { from, to, label } = question;
  const edgeKey = encodeEdgeKey(from, to, label);
  const endpoints = endpointIds(question);
  const snapshot = await scope.cone.reader.records(scope.basis.root, [
    ...endpoints.map((id) => ConeRecordKey.forNode(id)), ConeRecordKey.forEdge(edgeKey),
  ]);
  const edge = snapshot.edge(edgeKey);
  const state = hydrateConeState(endpoints.map((id) => snapshot.node(id)), [edge]);
  return new OpticEdgeReading({ from, to, label, present: edgeVisible(state, edgeKey), plurality: raced([ConePluralityReader.edge(edge)]) });
}

export async function nodeReading(subject: string, key: string | null, scope: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis }): Promise<OpticReading> {
  const record = await scope.cone.reader.node(scope.basis.root, subject);
  const state = createStateReader(hydrateConeState([record], []));
  const alive = state.hasNode(subject);
  if (key === null) {
    return new OpticReading({ subject, key: null, present: alive, value: null, plurality: raced([ConePluralityReader.node(record)]) });
  }
  const props = alive ? state.getNodeProps(subject) : null;
  const plurality = raced([ConePluralityReader.register(record, key), ConePluralityReader.node(record)]);
  return propertyReading({ subject, key, props, plurality });
}

function propertyReading(answer: {
  readonly subject: string;
  readonly key: string;
  readonly props: Readonly<Record<string, OpticValue>> | null;
  readonly plurality: readonly Plurality[];
}): OpticReading {
  const { subject, key, props, plurality } = answer;
  const present = props !== null && Object.hasOwn(props, key);
  const value = present ? (props[key] ?? null) : null;
  return new OpticReading({ subject, key, present, value, plurality });
}

/** The pluralities that hold; the reader answers null for an element nothing raced. */
function raced(candidates: ReadonlyArray<Plurality | null>): Plurality[] {
  return candidates.filter((candidate) => candidate !== null);
}
