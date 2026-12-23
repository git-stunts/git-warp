import type EdgePostingBranch from '../../retained/EdgePostingBranch.ts';
import type EdgePostingBucket from '../../retained/EdgePostingBucket.ts';

/** A node of an edge posting list: a fork or a bucket of edges (#1437). */
export type ConeEdgePostingRecord = EdgePostingBranch | EdgePostingBucket;
