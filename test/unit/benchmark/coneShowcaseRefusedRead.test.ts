import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { afterEach, assert, describe, expect, it, vi } from 'vitest';

import parseColdOpenResult from '../../../benchmarks/cone-showcase/ColdOpenResultParser.ts';
import GitProcessCount from '../../../benchmarks/cone-showcase/GitProcessCount.ts';
import MarginCorpus, { WRITERS } from '../../../benchmarks/cone-showcase/MarginCorpus.ts';
import MarginReader from '../../../benchmarks/cone-showcase/MarginReader.ts';
import { Margins, MarginsUnavailable, type MarginsRead } from '../../../benchmarks/cone-showcase/Margins.ts';
import ReadCheck from '../../../benchmarks/cone-showcase/ReadCheck.ts';
import { initRepository, openWarp, readOutcome } from '../../../benchmarks/cone-showcase/ScaleRun.ts';
import WitnessSample from '../../../benchmarks/cone-showcase/WitnessSample.ts';
import { WITNESS_PLAN } from '../../../benchmarks/cone-showcase/WitnessWorkload.ts';
import writeResult from '../../../benchmarks/cone-showcase/WriteResult.ts';

const COLD_OPEN = fileURLToPath(new URL('../../../benchmarks/cone-showcase/ColdOpen.ts', import.meta.url));
const CHILD_TIMEOUT_MS = 60_000;
const OBSTRUCTED = new MarginsUnavailable('cone-showcase.document-threads', 'obstructed', 'missing_bounded_basis');

function readCheckLine(read: MarginsRead, corpus: MarginCorpus): string {
  const sample = new WitnessSample({
    sequence: 0, phase: 'margins', operation: 'read-margins', documentId: 'd0', subjectId: 'd0',
    count: new GitProcessCount([]), outcome: readOutcome(read, 'd0', corpus),
  });
  return new ReadCheck(200, [sample], WITNESS_PLAN).line();
}

/** The thread and comment identities of a readable margins result, in a canonical order. */
function membershipOf(read: MarginsRead): readonly string[] {
  assert(read instanceof Margins, 'expected readable margins');
  return [...read.threads].map(([thread, comments]) => thread + '=' + [...comments].sort().join(',')).sort();
}

describe('cone-showcase refused reads', () => {
  // Oracle: the README read contract (specified): an unavailable read is never verified.
  it('classifies a refused read as incomplete, and only a corpus match as verified', () => {
    const corpus = new MarginCorpus(1);
    expect(readOutcome(OBSTRUCTED, 'd0', corpus)).toEqual({ status: 'incomplete', detail: 'obstructed: missing_bounded_basis', membership: OBSTRUCTED });
    expect(readOutcome(new Margins('d0', new Map([['t0', ['c0']]])), 'd0', corpus).status).toBe('verified');
    expect(readOutcome(new Margins('d0', new Map()), 'd0', corpus).status).toBe('mismatch');
    expect(readCheckLine(OBSTRUCTED, corpus)).toBe('read-check\t200\tunchecked\t0/35\tobstructed%3A%20missing_bounded_basis=1,missing-sample=34');
  });

  it('verifies the same Warp-written margins warm and in a fresh process', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'cone-refused-read-'));
    try {
      const repository = join(scratch, 'repo');
      const corpus = new MarginCorpus(1);
      initRepository(repository);
      const warp = await openWarp(repository);
      try {
        const writer = WRITERS[0] ?? 'alice';
        expect(writeResult(await warp.as(writer).execute(corpus.documentIntents()))).toBe('retained');
        const intents = corpus.openings(0).flatMap((action) => action.intents);
        expect(writeResult(await warp.as(writer).execute(intents))).toBe('retained');
      } finally {
        await warp.close();
      }
      const reader = await openWarp(repository);
      let warm: MarginsRead;
      try {
        warm = await new MarginReader(reader).margins('d0');
      } finally {
        await reader.close();
      }
      const cold = parseColdOpenResult(execFileSync(process.execPath, [COLD_OPEN, repository, 'd0'], {
        encoding: 'utf8', timeout: CHILD_TIMEOUT_MS,
      }), 'd0');
      expect(readOutcome(warm, 'd0', corpus).status).toBe('verified');
      expect(readOutcome(cold, 'd0', corpus).status).toBe('verified');
      expect(cold).toEqual(warm);
      // toEqual sees only documentId: Margins keeps its membership in a private field.
      expect(membershipOf(cold)).toEqual(membershipOf(warm));
      expect(membershipOf(warm)).toHaveLength(corpus.threadsOf('d0').length);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, CHILD_TIMEOUT_MS * 2);
});

describe('cold-open command', () => {
  const originalArguments = process.argv;
  afterEach(() => { process.argv = originalArguments; });

  it.each([[], ['repository']])('rejects incomplete command arguments before opening storage', async (...args: string[]) => {
    vi.resetModules();
    process.argv = [process.execPath, COLD_OPEN, ...args];
    const stopped = new Error('captured CLI exit');
    using exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw stopped; });
    using stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await expect(import('../../../benchmarks/cone-showcase/ColdOpen.ts')).rejects.toBe(stopped);
    expect(exit).toHaveBeenCalledWith(2);
    expect(stderr).toHaveBeenCalledWith('Usage: node ColdOpen.ts <repository> <document-id>\n');
  });

  it('writes one framed empty result for a missing document in a real repository', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'cone-cold-command-'));
    try {
      vi.resetModules();
      initRepository(scratch);
      process.argv = [process.execPath, COLD_OPEN, scratch, 'd0'];
      using stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      await import('../../../benchmarks/cone-showcase/ColdOpen.ts');
      expect(stdout).toHaveBeenCalledWith('cone-margins-v1\tcompleted\td0\nend\td0\t0\t0\n');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
