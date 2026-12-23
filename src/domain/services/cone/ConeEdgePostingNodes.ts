import ConeRecordError from '../../errors/ConeRecordError.ts';
import type EdgePostingAddress from '../../retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../retained/EdgePostingBucket.ts';
import type { ConeEdgePostingRecord } from './ConeEdgePostingRecord.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';

/** The posting node stored at `address`, or null when none is stored. */
export function readPostingNode(snapshot: ConeRecordSnapshot, address: EdgePostingAddress): ConeEdgePostingRecord | null {
  const record = snapshot.get(address.key());
  if (record === null) {
    return null;
  }
  if (record instanceof EdgePostingBranch || record instanceof EdgePostingBucket) {
    return record;
  }
  throw corruptPostingNode('Edge posting key names a different kind of record', address);
}

/** The posting node a fork names at `address`, which must hold the counts the fork gives it. */
export function requirePostingNode(
  snapshot: ConeRecordSnapshot, address: EdgePostingAddress, expected: { readonly entries: number; readonly live: number },
): ConeEdgePostingRecord {
  const record = readPostingNode(snapshot, address);
  if (record === null) {
    throw corruptPostingNode('Edge posting branch names a child whose record is absent', address);
  }
  if (record.entryCount !== expected.entries || record.liveCount !== expected.live) {
    throw corruptPostingNode('Edge posting child counts differ from its branch', address);
  }
  return record;
}

/** The refusal of a posting node that disagrees with its list. */
export function corruptPostingNode(message: string, address: EdgePostingAddress): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT', context: { key: address.key().toString() } });
}
