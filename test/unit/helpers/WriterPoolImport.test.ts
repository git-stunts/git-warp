import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '../../helpers/WarpWriteFixture.ts';
import * as seeds from '../../helpers/WriterChainSeed.ts';
import { PoolChainPattern } from '../../helpers/WriterPoolImport.ts';

/**
 * The writer ID contract of a pool import (#1241): the pattern chain names its writer
 * once in each writer field and nowhere else, or the import refuses the pattern.
 * `WriterPoolImport.integration.test.ts` compares the imported chains with the journal's.
 */
const TEMPLATE = 'pool-0001';
/** The manifest's CBOR key `algorithm` holds this ID, so it occurs outside the writer fields. */
const COLLIDING = 'a';
let repository: string;

beforeAll(async () => {
  repository = await seeds.scratchDirectory('writer-pool-pattern-test-');
  git(repository, ['init', '--quiet']);
  await seeds.appendChains(repository, [TEMPLATE, COLLIDING]);
});

afterAll(async () => {
  await seeds.disposeWriterChainSeeds();
});

describe('the template writer ID of a pool import (#1241)', () => {
  it('accepts a chain that names its writer in the writer fields only', () => {
    const pattern = new PoolChainPattern(repository, seeds.poolWriter(TEMPLATE));

    expect(pattern.commands(seeds.poolWriter('pool-0002')).includes(TEMPLATE)).toBe(false);
  });

  it('refuses a chain that does not name its writer, and says where', () => {
    const stranger = { ...seeds.poolWriter(TEMPLATE), writer: 'stranger' };

    expect(() => new PoolChainPattern(repository, stranger))
      .toThrow('The pattern chain does not name its writer "stranger" in the commit message, the manifest');
  });

  it('refuses a writer ID that also occurs outside the writer fields, and says where', () => {
    expect(() => new PoolChainPattern(repository, seeds.poolWriter(COLLIDING)))
      .toThrow(/template writer ID "a" occurs outside the writer fields, in .*the manifest.*: an import would change those bytes too/);
  });

  it('imports nothing for an empty pool', async () => {
    const before = seeds.writerTips(repository);

    await seeds.appendPool(repository, []);

    expect(seeds.writerTips(repository)).toEqual(before);
  });
});
