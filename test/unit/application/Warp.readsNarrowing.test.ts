import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import { ObserverIdentity, Optic, OpticContentReading, OpticEdgeReading, OpticReading, PageSize, Purpose, WarpAccessDenied } from '../../../index.ts';
import type { OpticAnswer, OpticObservation } from '../../../index.ts';
import { disposeWarpFixtures, open, repository, retained } from '../../helpers/WarpWriteFixture.ts';

/** #1052, F-5: a consumer narrows each Optic answer with `instanceof` on the root value exports. */
const READER = ObserverIdentity.of('person', 'reader');
const DISPLAY = Purpose.of('tasks', 'display', 1);

afterEach(async () => {
  await disposeWarpFixtures();
});

async function answersOf(observation: OpticObservation): Promise<OpticAnswer[]> {
  const answers: OpticAnswer[] = [];
  for await (const answer of observation) {
    answers.push(answer);
  }
  return answers;
}

/** What a consumer that narrows with `instanceof` reports for one answer. */
function described(answer: OpticAnswer): string {
  if (answer instanceof OpticEdgeReading) {
    return `edge ${answer.from}-${answer.label}->${answer.to} ${String(answer.present)}`;
  }
  if (answer instanceof OpticReading) {
    return `node ${answer.subject}${answer.key === null ? '' : `.${answer.key}`} ${String(answer.present)}`;
  }
  return 'neither';
}

describe('Optic answers narrow with instanceof on the root exports', () => {
  it('exports OpticReading and OpticEdgeReading as runtime classes', () => {
    expect(typeof OpticReading).toBe('function');
    expect(typeof OpticEdgeReading).toBe('function');
  });

  it('narrows node, property, edge and edges-around answers', async () => {
    const warp = await open(await repository());
    retained(await warp.as('alice').execute([
      intent.node.add({ subject: 'task' }),
      intent.node.add({ subject: 'ada' }),
      intent.property.set({ subject: 'task', key: 'title', value: 'ship' }),
      intent.edge.add({ from: 'task', to: 'ada', label: 'assignedTo' }),
    ]));
    const optic = Optic(warp.forObserver(READER)).forPurpose(DISPLAY);

    const answers = [
      ...await answersOf(await optic.node('task').read()),
      ...await answersOf(await optic.node('task').prop('title').read()),
      ...await answersOf(await optic.edge('task', 'ada', 'assignedTo').read()),
      ...await answersOf(await optic.node('task').edgesAround().page(PageSize.of(4)).read()),
    ];

    expect(answers.map(described)).toEqual([
      'node task true',
      'node task.title true',
      'edge task-assignedTo->ada true',
      'edge task-assignedTo->ada true',
    ]);
  });
});

it('narrows an attachment answer and opens its captured bytes', async () => {
  const warp = await open(await repository());
  const writer = warp.as('alice');
  const asset = await writer.stage('hello');
  if (asset instanceof WarpAccessDenied) { throw new Error(asset.cause); }
  retained(await writer.execute([
    intent.node.add({ subject: 'task' }),
    intent.node.attachContent({ subject: 'task', content: asset }),
  ]));
  const query = Optic(warp.forObserver(READER)).forPurpose(DISPLAY);
  expect(() => query.content()).toThrow(/Select a node or edge/);
  const [answer] = await answersOf(await query.node('task').content().read());
  expect(answer).toBeInstanceOf(OpticContentReading);
  if (!(answer instanceof OpticContentReading) || !answer.attachment) { throw new Error('missing attachment'); }
  expect(await answer.attachment.open().receipt).toMatchObject({ status: 'completed', bytes: 5 });
});

it('cancels an outstanding content metadata observation when the Warp closes', async () => {
  const warp = await open(await repository());
  const observation = await Optic(warp.forObserver(READER)).forPurpose(DISPLAY).node('task').content().read();
  await warp.close();
  expect(await observation.receipt).toMatchObject({ status: 'cancelled', records: 0, bytes: 0 });
});
