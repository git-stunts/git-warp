import NodeRaceElement from '../../api/NodeRaceElement.ts';
import type { RaceElement } from '../../api/RaceElement.ts';
import type WriteRace from '../../api/WriteRace.ts';
import { canonicalStringify, type CanonicalJsonValue } from '../../utils/canonicalStringify.ts';
import { textEncode } from '../../utils/bytes.ts';
import ObservationReceiptCore from '../custody/ObservationReceiptCore.ts';
import type WriteAttemptRecord from './WriteAttemptRecord.ts';

/**
 * 2: binds `races` (#1072). A version-1 core, which only clones built from `main` before #1072
 * can hold, binds no races: it is unsupported, and a reader refuses it and never reads its
 * missing races as `[]`.
 */
const WRITE_CORE_VERSION = 2;

type CoreFields = { readonly [field: string]: CanonicalJsonValue };

/**
 * The canonical core of a write that published `commit`, reproducible from its record on any retry.
 * It binds the races the write was admitted with, in the order `canonicalWriteRaces` defines; a `derived`
 * write binds `races: []`.
 */
export function publishedWriteCore(graph: string, record: WriteAttemptRecord, commit: string): ObservationReceiptCore {
  return coreOf('published', {
    ...premiseFields(graph, record), commit, admission: record.admission, races: record.races.map(raceFields),
    occurrences: record.occurrences.map(({ intentIndex, subject }) => ({ intentIndex, subject })),
  });
}

/**
 * The canonical core of an armed write whose one publication definitely did not happen. An
 * unpublished core has no admission outcome, so it binds no `races` field at all.
 */
export function failedWriteCore(graph: string, record: WriteAttemptRecord, cause: string): ObservationReceiptCore {
  return coreOf('unpublished', { ...premiseFields(graph, record), cause });
}

function premiseFields(graph: string, record: WriteAttemptRecord): CoreFields {
  const { intents, writerId, predecessor } = record.premise;
  return { version: WRITE_CORE_VERSION, graph, writer: writerId, predecessor, intents: intents.hex };
}

function raceFields({ kind, subject, key, element, writers, overflow, causality }: WriteRace): CoreFields {
  return { kind, subject, key, element: elementFields(element), writers, overflow, causality };
}

function elementFields(element: RaceElement | null): CanonicalJsonValue {
  if (element === null) {
    return null;
  }
  if (element instanceof NodeRaceElement) {
    return { kind: 'node', subject: element.subject };
  }
  return { kind: 'edge', from: element.from, to: element.to, label: element.label };
}

function coreOf(variant: string, outcome: CoreFields): ObservationReceiptCore {
  return new ObservationReceiptCore({ family: 'write', variant, outcome: textEncode(canonicalStringify(outcome)) });
}
