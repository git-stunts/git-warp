import type { ConeRecord } from '../../src/domain/services/cone/ConeRecord.ts';
import ConeEdgeRecord from '../../src/domain/services/cone/ConeEdgeRecord.ts';
import ConeNodeRecord from '../../src/domain/services/cone/ConeNodeRecord.ts';

/**
 * The record keys of the nodes and edges that share an add with another element of their OR-Set
 * (#1022). A selection that meets the add must decide each of them, so it can open their records.
 */
export default function elementsWithSharedAdds(records: readonly ConeRecord[]): string[] {
  const elements = records.filter((record) => record instanceof ConeNodeRecord || record instanceof ConeEdgeRecord);
  const owners = new Map<string, number>();
  const named = elements.map((record) => ({ key: record.key().toString(), adds: [...record.addDots].map((dot) => `${record.key().family} ${dot}`) }));
  named.flatMap(({ adds }) => adds).forEach((add) => owners.set(add, (owners.get(add) ?? 0) + 1));
  return named.filter(({ adds }) => adds.some((add) => (owners.get(add) ?? 0) > 1)).map(({ key }) => key);
}
