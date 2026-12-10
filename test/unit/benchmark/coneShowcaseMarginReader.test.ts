import { afterEach, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { GitStorage, Warp, WarpAddress, WarpAccessDenied } from '../../../index.ts';
import MarginReader from '../../../benchmarks/cone-showcase/MarginReader.ts';
import { COMMENT_LABEL, MARGINS_LANE, THREAD_LABEL, WRITERS } from '../../../benchmarks/cone-showcase/MarginCorpus.ts';
import { Margins, MarginsUnavailable } from '../../../benchmarks/cone-showcase/Margins.ts';
import WitnessAccess from '../../../benchmarks/cone-showcase/WitnessAccess.ts';
import { disposeWarpFixtures, repository, retained } from '../../helpers/WarpWriteFixture.ts';

afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

it('resumes the neighbourhood receipt and filters incoming and unrelated edges', async () => {
  const access = new WitnessAccess(WRITERS);
  const authorize = access.authorizeRead.bind(access);
  const reads = vi.spyOn(access, 'authorizeRead');
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(await repository()), MARGINS_LANE), access);
  try {
    const comments = Array.from({ length: 101 }, (_unused, index) => 'c' + String(index));
    retained(await warp.as('alice').execute([
      ...['document:d0', 'thread:t0', ...comments.map(id => 'comment:' + id)].map(subject => intent.node.add({ subject })),
      intent.edge.add({ from: 'document:d0', to: 'thread:t0', label: THREAD_LABEL }),
      intent.edge.add({ from: 'thread:t0', to: 'document:d0', label: 'unrelated' }),
      ...comments.map(id => intent.edge.add({ from: 'thread:t0', to: 'comment:' + id, label: COMMENT_LABEL })),
    ]));
    const result = await new MarginReader(warp).margins('d0');
    expect(result).toBeInstanceOf(Margins);
    if (!(result instanceof Margins)) throw new TypeError('expected readable margins');
    expect([...result.threads.keys()]).toEqual(['t0']);
    expect([...(result.threads.get('t0') ?? [])].sort()).toEqual(comments.sort());
    expect(reads.mock.calls.map(([request]) => request.subject)).toEqual(['document:d0', 'thread:t0', 'thread:t0']);
    reads.mockClear();
    reads.mockImplementationOnce(authorize)
      .mockImplementationOnce(authorize)
      .mockResolvedValueOnce(new WarpAccessDenied('page permission revoked'));
    expect(await new MarginReader(warp).margins('d0'))
      .toEqual(new MarginsUnavailable('benchmark:cone-showcase', 'refused', 'access-denied: page permission revoked'));
  } finally {
    await warp.close();
  }
}, 120_000);
