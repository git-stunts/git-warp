import type {
  GitCatFileSession,
  GitFastImportSession,
  GitMktreeSession,
  GitUpdateRefSession,
} from '@git-stunts/plumbing';
import type { GitPlumbing } from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';

/** Session-capable plumbing surface required to preserve production process topology. */
export type PerformanceGitPlumbing = GitPlumbing &
  Readonly<{
    openCatFileSession(): Promise<GitCatFileSession>;
    openFastImportSession(): Promise<GitFastImportSession>;
    openMktreeSession(): Promise<GitMktreeSession>;
    openUpdateRefSession(): Promise<GitUpdateRefSession>;
  }>;

const SESSION_OPENERS = ['openCatFileSession', 'openFastImportSession', 'openMktreeSession', 'openUpdateRefSession'];

/** The same plumbing, once it is shown to open every session that the performance runtime counts. */
export function requireSessions(plumbing: GitPlumbing): PerformanceGitPlumbing {
  if (!opensSessions(plumbing)) {
    throw new Error('The performance runtime needs plumbing that opens Git sessions');
  }
  return plumbing;
}

function opensSessions(plumbing: GitPlumbing): plumbing is PerformanceGitPlumbing {
  return SESSION_OPENERS.every((name) => name in plumbing);
}

export type PerformanceCatFileSession = GitCatFileSession;
export type PerformanceFastImportSession = GitFastImportSession;
export type PerformanceMktreeSession = GitMktreeSession;
export type PerformanceUpdateRefSession = GitUpdateRefSession;
