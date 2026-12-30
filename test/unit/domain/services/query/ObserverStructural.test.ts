import { describe, expect, it } from 'vitest';

import Observer, {
  type ObserverBacking,
  type ObserverConfig,
} from '../../../../../src/domain/services/query/Observer.ts';
import ObserverBasis from '../../../../../src/domain/services/query/ObserverBasis.ts';
import ObserverPlan from '../../../../../src/domain/services/query/ObserverPlan.ts';
import type { WorldlineSource } from '../../../../../src/domain/capabilities/QueryCapability.ts';

type ObserverCall = {
  readonly name: string;
  readonly config: ObserverConfig;
  readonly source: WorldlineSource;
};

class StructuralObserverBacking implements ObserverBacking {
  readonly seekCalls: ObserverCall[] = [];

  hasNode(nodeId: string): Promise<boolean> {
    return Promise.resolve(nodeId === 'task:a' || nodeId === 'task:c');
  }

  getNodes(): Promise<string[]> {
    return Promise.resolve(['task:a', 'note:b', 'task:c']);
  }

  getNodeProps(nodeId: string): Promise<{ readonly [key: string]: string } | null> {
    if (nodeId === 'task:a') {
      return Promise.resolve({ status: 'open', owner: 'ada', secret: 'hidden' });
    }
    if (nodeId === 'task:c') {
      return Promise.resolve({ status: 'done' });
    }
    return Promise.resolve(null);
  }

  getEdges(): Promise<Array<{
    readonly from: string;
    readonly to: string;
    readonly label: string;
    readonly props: { readonly [key: string]: string };
  }>> {
    return Promise.resolve([
      { from: 'task:a', to: 'task:c', label: 'blocks', props: { status: 'active' } },
      { from: 'task:a', to: 'note:b', label: 'mentions', props: { status: 'ignored' } },
    ]);
  }

  observer(
    name: string,
    config: ObserverConfig,
    options: { source: WorldlineSource },
  ): Promise<Observer> {
    this.seekCalls.push({ name, config, source: options.source });
    return Promise.resolve(new Observer({
      name,
      config,
      graph: this,
      source: options.source,
    }));
  }
}

describe('Observer structural surface', () => {
  it('exposes a native basis and preserves it through seek()', async () => {
    const backing = new StructuralObserverBacking();
    const observer = new Observer({
      name: 'structural',
      config: {
        match: 'task:*',
        expose: ['status'],
        basis: ['status', 'owner'],
      },
      graph: backing,
    });

    expect(observer.basis).toBeInstanceOf(ObserverBasis);
    expect(observer.basis.distinctions).toEqual(['status', 'owner']);
    expect(Object.isFrozen(observer.basis)).toBe(true);

    await observer.seek();

    expect(backing.seekCalls).toEqual([
      {
        name: 'structural',
        config: {
          match: 'task:*',
          expose: ['status'],
          basis: ['status', 'owner'],
        },
        source: { kind: 'live' },
      },
    ]);
  });

  it('describes its question as a frozen observer plan', () => {
    const observer = new Observer({
      name: 'structural',
      config: {
        match: 'task:*',
        expose: ['status'],
        basis: ['status', 'owner'],
      },
      graph: new StructuralObserverBacking(),
    });

    const plan = observer.plan();

    expect(plan).toBeInstanceOf(ObserverPlan);
    expect(plan.name).toBe('structural');
    expect(plan.source).toEqual({ kind: 'live' });
    expect(plan.toConfig()).toEqual({
      match: 'task:*',
      expose: ['status'],
      basis: ['status', 'owner'],
    });
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.expose)).toBe(true);
  });

  it('exposes no fold that enumerates the whole visible state', () => {
    // A structural fold must stream over a budgeted cone source through
    // witness(observer) (#1052). It must not collect every visible node first.
    const prototype: object = Observer.prototype;

    expect(Object.hasOwn(prototype, 'accumulate')).toBe(false);
    expect(Object.hasOwn(prototype, 'emit')).toBe(false);
    expect(Object.hasOwn(prototype, 'readingEnvelope')).toBe(false);
  });

  it('rejects invalid basis distinctions at construction time', () => {
    expect(() => new Observer({
      name: 'invalid',
      config: { match: '*', basis: ['status', ''] },
      graph: new StructuralObserverBacking(),
    })).toThrow('observer basis distinction must be non-empty');
  });

  it('rejects invalid observer plans', () => {
    const basis = new ObserverBasis(['status']);

    expect(() => new ObserverPlan({
      name: '',
      match: '*',
      basis,
      source: { kind: 'live' },
    })).toThrow('observer plan field must be a non-empty string');

    expect(() => new ObserverPlan({
      name: 'invalid',
      match: [],
      basis,
      source: { kind: 'live' },
    })).toThrow('observer plan match must be a non-empty string or non-empty string array');

    expect(() => new ObserverPlan({
      name: 'invalid',
      match: '',
      basis,
      source: { kind: 'live' },
    })).toThrow('observer plan match must be a non-empty string or non-empty string array');
  });
});
