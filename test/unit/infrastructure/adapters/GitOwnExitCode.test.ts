import { describe, expect, it, vi } from 'vitest';
import type {
  CollectableStream,
  GitPlumbing,
  GitProcessEnd,
} from '../../../../src/infrastructure/adapters/gitErrorClassification.ts';
import { attachOwnExitCodes } from '../../../../src/infrastructure/adapters/GitOwnExitCode.ts';

function stream(finished?: Promise<GitProcessEnd>): CollectableStream {
  return {
    async *[Symbol.asyncIterator]() {},
    collect: vi.fn().mockResolvedValue(''),
    ...(finished === undefined ? {} : { finished }),
  };
}

/** How plumbing with the exit codes attached says that the process ended. */
async function reported(end: GitProcessEnd): Promise<GitProcessEnd | undefined> {
  const plumbing = attachOwnExitCodes(plumbingWith(stream(Promise.resolve(end))));
  return await (await plumbing.executeStream({ args: ['status'] })).finished;
}

function plumbingWith(opened: CollectableStream): GitPlumbing {
  return {
    emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    execute: vi.fn().mockResolvedValue(''),
    executeStream: vi.fn(async () => await Promise.resolve(opened)),
  };
}

/** Plumbing whose `executeWithStatus()` reads its own `executeStream()`, as the package does. */
function statusPlumbing(ends: Readonly<Record<string, GitProcessEnd>>): GitPlumbing {
  return {
    ...plumbingWith(stream()),
    executeStream: async ({ args }) => {
      const end = ends[args.join(' ')];
      return await Promise.resolve(stream(end === undefined ? undefined : Promise.resolve(end)));
    },
    async executeWithStatus({ args, maxBytes }) {
      const end = await (await this.executeStream({ args })).finished;
      return { stdout: `${args.join(' ')} ${String(maxBytes)}`, status: end?.code ?? 0 };
    },
  };
}

describe('attachOwnExitCodes (#1041)', () => {
  it.each<[string, GitProcessEnd]>([
    ['a deadline', { code: 1, stderr: 'partial', signal: 'SIGKILL', timedOut: true }],
    ['a deadline that came as the process ended', { code: 1, stderr: '', signal: null, timedOut: true }],
    ['a signal', { code: 1, stderr: '', signal: 'SIGTERM', timedOut: false }],
    ['a failed start', { code: 1, stderr: 'spawn git ENOENT', signal: null, timedOut: false, error: new Error('spawn git ENOENT') }],
  ])('reports no exit code for a process ended by %s, and keeps the other facts', async (_name, end) => {
    expect(await reported(end)).toEqual({ ...end, code: null });
  });

  it.each([0, 1, 128])('keeps the exit code %i that Git gave', async (code) => {
    const end = { code, stderr: 'text', signal: null, timedOut: false };

    expect(await reported(end)).toBe(end);
  });

  it('keeps an end that names no signal and no deadline', async () => {
    expect(await reported({ code: 1 })).toEqual({ code: 1 });
  });

  it('passes the options on, and returns a stream without an end as it is', async () => {
    const opened = stream();
    const plumbing = plumbingWith(opened);
    const base = plumbing.executeStream;
    const options = { args: ['status'], timeout: 5 };

    expect(await attachOwnExitCodes(plumbing).executeStream(options)).toBe(opened);
    expect(base).toHaveBeenCalledWith(options);
  });

  it('returns the status of a call while the process of another call was killed (#1650)', async () => {
    const plumbing = attachOwnExitCodes(statusPlumbing({
      killed: { code: 1, stderr: 'partial', signal: 'SIGKILL', timedOut: false },
      ended: { code: 1, stderr: '', signal: null, timedOut: false },
    }));

    const [killed, ended] = await Promise.allSettled([
      plumbing.executeWithStatus?.({ args: ['killed'] }),
      plumbing.executeWithStatus?.({ args: ['ended'], maxBytes: 5 }),
    ]);

    expect(killed).toMatchObject({ status: 'rejected', reason: { details: { args: ['killed'], code: null, stderr: 'partial' } } });
    expect(ended).toEqual({ status: 'fulfilled', value: { stdout: 'ended 5', status: 1 } });
  });

  it('returns the status of a stream without an end', async () => {
    const plumbing = attachOwnExitCodes(statusPlumbing({}));

    expect(await plumbing.executeWithStatus?.({ args: ['open'] })).toMatchObject({ status: 0 });
  });

  it('adds no executeWithStatus to plumbing that has none (#1650)', () => {
    expect(attachOwnExitCodes(plumbingWith(stream())).executeWithStatus).toBeUndefined();
  });
});
