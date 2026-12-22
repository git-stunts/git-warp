import { afterEach, assert, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { CompletedObservationReceipt, FoldReading, GitStorage, type OpticAnswer, OpticEdgeReading, PageSize, PageSizeContinuedCoverage, Warp, WarpAddress, WarpAccessDenied } from '../../../index.ts';
import OpticQuery from '../../../src/application/OpticQuery.ts';
import OpticReceipt from '../../../src/domain/api/OpticReceipt.ts';
import OpticObservation from '../../../src/domain/api/OpticObservation.ts';
import PageContinuation from '../../../src/domain/api/PageContinuation.ts';
import MarginReader from '../../../benchmarks/cone-showcase/MarginReader.ts';
import MarginReadError from '../../../benchmarks/cone-showcase/MarginReadError.ts';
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
    assert(result instanceof Margins, 'expected readable margins');
    expect([...result.threads.keys()]).toEqual(['t0']);
    const visible = result.threads.get('t0');
    assert(visible !== undefined);
    expect([...visible].sort()).toEqual(comments.sort());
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

// Oracle: the README read contract (specified): "Each page contains at most 100 edges", and
// the read returns the exact membership. The contract is the bound, not a page size of
// exactly 100: a document with 101 edges cannot fit in one page of at most 100.
it('asks for at most 100 edges per page and reads a document that spans two pages completely', async () => {
  const access = new WitnessAccess(WRITERS);
  const reads = vi.spyOn(access, 'authorizeRead');
  const sizes = vi.spyOn(OpticQuery.prototype, 'page');
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(await repository()), MARGINS_LANE), access);
  try {
    const threads = Array.from({ length: 101 }, (_unused, index) => 't' + String(index));
    retained(await warp.as('alice').execute([
      ...['document:d0', ...threads.flatMap(id => ['thread:' + id, 'comment:c' + id.slice(1)])].map(subject => intent.node.add({ subject })),
      ...threads.flatMap(id => [
        intent.edge.add({ from: 'document:d0', to: 'thread:' + id, label: THREAD_LABEL }),
        intent.edge.add({ from: 'thread:' + id, to: 'comment:c' + id.slice(1), label: COMMENT_LABEL }),
      ]),
    ]));
    const result = await new MarginReader(warp).margins('d0');
    assert(result instanceof Margins, 'expected readable margins');
    const members = [...result.threads].map(([thread, comments]) => thread + '=' + comments.join(','));
    expect(members).toHaveLength(101);
    expect(members.sort()).toEqual(threads.map(id => id + '=c' + id.slice(1)).sort());
    expect(sizes.mock.calls.length).toBeGreaterThan(0);
    expect(sizes.mock.calls.filter(([size]) => size.records > 100)).toEqual([]);
    const documentReads = reads.mock.calls.filter(([request]) => request.subject === 'document:d0');
    expect(documentReads.length).toBeGreaterThan(1);
  } finally {
    await warp.close();
  }
}, 120_000);
it('stops before reading page 101 when the provider keeps issuing continuations', async () => {
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(await repository()), MARGINS_LANE), new WitnessAccess(WRITERS));
  try {
    const pages = vi.spyOn(OpticQuery.prototype, 'read').mockImplementation(() => Promise.resolve(new OpticObservation(
      new CompletedObservationReceipt({
        graph: MARGINS_LANE, observer: 'reader', purpose: 'margins', question: 'edges-around', records: 1,
        coverage: new PageSizeContinuedCoverage({ continuation: new PageContinuation(), pageSize: PageSize.of(1) }),
      }),
    )));
    const exhausted = new MarginReader(warp).margins('d0');
    await expect(exhausted).rejects.toThrow(MarginReadError);
    await expect(exhausted).rejects.toThrow('bounded margins page reserve is exhausted');
    expect(pages).toHaveBeenCalledTimes(100);
  } finally {
    await warp.close();
  }
});

const threadEdge = new OpticEdgeReading({ from: 'document:d0', to: 'thread:t0', label: THREAD_LABEL, present: true });
const wrongTarget = new OpticEdgeReading({ from: 'document:d0', to: 'note:n0', label: THREAD_LABEL, present: true });
const pages: readonly { message: string | null; answers: readonly OpticAnswer[] }[] = [
  { message: null, answers: [new OpticEdgeReading({ ...threadEdge, present: false })] },
  { message: 'expected an edge reading', answers: [new FoldReading(1)] },
  { message: 'unexpected margins target note:n0', answers: [wrongTarget] },
  { message: 'repeated a neighbour identity', answers: [threadEdge, threadEdge] },
];

it.each(pages)('handles a supplied neighbourhood stream with diagnostic $message', async ({ answers, message }) => {
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(await repository()), MARGINS_LANE), new WitnessAccess(WRITERS));
  try {
    const end = new CompletedObservationReceipt({
      graph: MARGINS_LANE, observer: 'reader', purpose: 'margins', question: 'edges-around', records: answers.length,
    });
    vi.spyOn(OpticQuery.prototype, 'read').mockResolvedValue(new OpticObservation(end));
    // The injected page supplies its recorded readings and its terminal receipt.
    vi.spyOn(OpticObservation.prototype, Symbol.asyncIterator).mockImplementation(async function* () {
      for (const answer of answers) { yield await Promise.resolve(answer); }
      return undefined;
    });
    const result = new MarginReader(warp).margins('d0');
    if (message === null) {
      const margins = await result;
      assert(margins instanceof Margins);
      expect(margins.threads.size).toBe(0);
    } else {
      await expect(result).rejects.toThrow(MarginReadError);
      await expect(result).rejects.toThrow(message);
    }
  } finally {
    await warp.close();
  }
});

it('reports the provider status when a nonstandard terminal receipt supplies no failure cause', async () => {
  // Built-in incomplete receipts require a cause. A provider that violates this
  // contract must still produce an unavailable benchmark sample.
  class UnexplainedFailure extends OpticReceipt {
    readonly status = 'failed';
    constructor() {
      super({ graph: MARGINS_LANE, observer: 'reader', purpose: 'margins', question: 'edges-around', records: 0 }, null);
      Object.freeze(this);
    }
  }
  const warp = await Warp.open(WarpAddress.of(GitStorage.at(await repository()), MARGINS_LANE), new WitnessAccess(WRITERS));
  try {
    vi.spyOn(OpticQuery.prototype, 'read').mockResolvedValue(new OpticObservation(new UnexplainedFailure()));
    expect(await new MarginReader(warp).margins('d0')).toEqual(new MarginsUnavailable('reader', 'failed', 'failed'));
  } finally {
    await warp.close();
  }
});
