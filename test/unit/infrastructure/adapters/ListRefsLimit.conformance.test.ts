import { describe, expect, it, vi } from 'vitest';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import GitTimelineHistoryAdapter from '../../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import type { ListRefsOptions } from '../../../../src/ports/RefPort.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

const PREFIX = 'refs/warp/g/writers/';
const REFS = [`${PREFIX}a`, `${PREFIX}b`, `${PREFIX}c`];
const OID = 'a'.repeat(40);

type ListRefs = (options?: ListRefsOptions) => Promise<string[]>;

const REJECTED_LIMITS = [
  { label: 'NaN', limit: Number.NaN },
  { label: 'Infinity', limit: Number.POSITIVE_INFINITY },
  { label: 'a negative number', limit: -1 },
  { label: 'a fraction', limit: 1.5 },
  { label: 'a number above the maximum', limit: 10_000_001 },
  { label: 'a numeric string', limit: '2' },
  { label: 'an empty string', limit: '' },
  { label: 'null', limit: null },
];

/** A Git-backed adapter over a scripted `for-each-ref` that honours `--count`. */
function openGit() {
  const execute = vi.fn(async ({ args }: { args: string[] }) => {
    const count = args.find((arg) => arg.startsWith('--count='));
    const bound = count === undefined ? REFS.length : Number(count.slice('--count='.length));
    return `${REFS.slice(0, bound).join('\n')}\n`;
  });
  const adapter = new GitTimelineHistoryAdapter({
    plumbing: {
      emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      execute,
      executeStream: vi.fn(),
    },
  });
  const list: ListRefs = async (options) => await adapter.listRefs(PREFIX, options);
  return { list, execute };
}

async function openInMemory() {
  const adapter = new InMemoryGraphAdapter();
  for (const ref of REFS) {
    await adapter.updateRef(ref, OID);
  }
  const list: ListRefs = async (options) => await adapter.listRefs(PREFIX, options);
  return { list };
}

/** Builds options holding a limit the port type forbids, as an untyped caller can. */
function untypedLimit(limit: number | string | null): ListRefsOptions {
  const options: ListRefsOptions = {};
  Object.assign(options, { limit });
  return options;
}

describe.each([
  { name: 'GitTimelineHistoryAdapter', open: async () => openGit() },
  { name: 'InMemoryGraphAdapter', open: openInMemory },
])('$name listRefs limit contract', ({ open }) => {
  it.each([
    { label: 'no options', options: undefined, expected: REFS },
    { label: 'no limit', options: {}, expected: REFS },
    { label: 'limit 0', options: { limit: 0 }, expected: REFS },
    { label: 'limit 2', options: { limit: 2 }, expected: REFS.slice(0, 2) },
    { label: 'the largest supported limit', options: { limit: 10_000_000 }, expected: REFS },
  ])('lists with $label', async ({ options, expected }) => {
    const { list } = await open();

    await expect(list(options)).resolves.toEqual(expected);
  });

  it.each(REJECTED_LIMITS)('rejects $label', async ({ limit }) => {
    const { list } = await open();

    await expect(list(untypedLimit(limit))).rejects.toBeInstanceOf(AdapterValidationError);
  });
});

describe('GitTimelineHistoryAdapter listRefs invalid bound', () => {
  it.each(REJECTED_LIMITS)('refuses $label before it invokes Git', async ({ limit }) => {
    const { list, execute } = openGit();

    await expect(list(untypedLimit(limit))).rejects.toBeInstanceOf(AdapterValidationError);
    expect(execute).not.toHaveBeenCalled();
  });
});
