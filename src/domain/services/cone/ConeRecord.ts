import type ConeAdmissionRecord from './ConeAdmissionRecord.ts';
import type ConeAdmissionTally from './ConeAdmissionTally.ts';
import type ConeUnprovenAdmissionRecord from './ConeUnprovenAdmissionRecord.ts';
import type ConeDotPage from './ConeDotPage.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import type ConeReferenceRecord from './ConeReferenceRecord.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import type SelectionDirectoryBranch from '../../retained/SelectionDirectoryBranch.ts';
import type SelectionDirectoryBucket from '../../retained/SelectionDirectoryBucket.ts';
import type EdgePostingBranch from '../../retained/EdgePostingBranch.ts';
import type EdgePostingBucket from '../../retained/EdgePostingBucket.ts';

/**
 * One record of a cone record trie. Each member is a runtime-backed class
 * that knows its own `key()`; storage and folds dispatch with `instanceof`.
 */
export type ConeRecord =
  | ConeNodeRecord
  | ConeEdgeRecord
  | ConeReferenceRecord
  | ConeDotPage
  | ConeAdmissionTally
  | ConeAdmissionRecord
  | ConeUnprovenAdmissionRecord
  | OrdinalBitmapBlock
  | SelectionDirectoryBranch
  | SelectionDirectoryBucket
  | EdgePostingBranch
  | EdgePostingBucket;
