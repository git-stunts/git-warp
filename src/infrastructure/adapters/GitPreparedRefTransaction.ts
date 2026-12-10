import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import type { GitCommandSession, GitPlumbing } from './gitErrorClassification.ts';
import { completeWithCleanup } from './OperationCleanup.ts';

const REF_TRANSACTION_TIMEOUT_MS = 30_000;

/** Checks authority after Git has acquired the ref locks and before it publishes. */
export default async function runPreparedGitRefTransaction(options: {
  readonly plumbing: Pick<GitPlumbing, 'openSession'>;
  readonly commands: readonly string[];
  readonly verifyAuthority: () => Promise<void>;
}): Promise<void> {
  if (options.plumbing.openSession === undefined) {
    throw new AdapterValidationError('Verified rebuild requires duplex Git ref transactions');
  }
  const session = await options.plumbing.openSession({
    args: ['update-ref', '--no-deref', '--stdin'], timeout: REF_TRANSACTION_TIMEOUT_MS,
  });
  const lines = createInterface({ input: Readable.from(session.stdout), crlfDelay: Infinity });
  const responses = lines[Symbol.asyncIterator]();
  await completeWithCleanup(async () => {
    await session.write(['start', ...options.commands, 'prepare', ''].join('\n'));
    await requireAcknowledgement(responses, 'start');
    await requireAcknowledgement(responses, 'prepare');
    await options.verifyAuthority();
    await session.write('commit\n');
    await requireAcknowledgement(responses, 'commit');
  }, async () => {
    try { await closeSession(session); } finally { lines.close(); }
  }, 'ref transaction and Git session closure both failed');
}

async function closeSession(session: GitCommandSession): Promise<void> {
  await session.closeInput();
  const result = await session.finished;
  if (result.code !== 0) {
    throw new AdapterValidationError('Git could not complete the prepared ref transaction', { context: { stderr: result.stderr } });
  }
}

async function requireAcknowledgement(responses: AsyncIterator<string>, phase: string): Promise<void> {
  const next = await responses.next();
  if (next.done === true || next.value !== `${phase}: ok`) {
    throw new AdapterValidationError(`Git did not acknowledge ref transaction ${phase}`);
  }
}
