import { collectNodeContent, collectEdgeContent } from '../../helpers/CollectAttachmentTestBytes.ts';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import WarpApp from '../../../scripts/v18-to-v19/engine/WarpApp.ts';
import WarpCore from '../../../scripts/v18-to-v19/engine/WarpCore.ts';

// ── Mock runtime + core ───────────────────────────────────────────────────────

function createMockRuntime() {
  return {
    graphName: 'test-graph',
    writerId: 'writer-1',
    writer: vi.fn(async () => ({ append: vi.fn() })),
    createPatch: vi.fn(async () => ({ addNode: vi.fn(), commit: vi.fn() })),
    patch: vi.fn(async () => 'sha-patch'),
    patchMany: vi.fn(async () => ['sha-1', 'sha-2']),
    syncWith: vi.fn(async () => ({ applied: 0 })),
    worldline: vi.fn(() => ({ nodes: [] })),
    observer: vi.fn(async () => ({ snapshot: {} })),
    translationCost: vi.fn(async () => 42),
    subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })),
    watch: vi.fn(() => ({ unsubscribe: vi.fn() })),
    // Content methods — accessed via callInternalRuntimeMethod prototype chain
    getContentStream: vi.fn(async function* () { yield new Uint8Array([1, 2, 3]); }),
    getContentHandle: vi.fn(async () => 'asset:node'),
    getContentMeta: vi.fn(async () => ({ handle: 'asset:node', mime: 'text/plain', size: 42 })),
    getEdgeContentStream: vi.fn(async function* () { yield new Uint8Array([4, 5, 6]); }),
    getEdgeContentHandle: vi.fn(async () => 'asset:edge'),
    getEdgeContentMeta: vi.fn(async () => ({ handle: 'asset:edge', mime: null, size: 10 })),
  };
}

function createMockCore() {
  return {
    createStrand: vi.fn(async () => ({ strandId: 's1' })),
    getStrand: vi.fn(async () => ({ strandId: 's1' })),
    listStrands: vi.fn(async () => [{ strandId: 's1' }]),
    braidStrand: vi.fn(async () => ({ strandId: 's1' })),
    dropStrand: vi.fn(async () => true),
    createStrandPatch: vi.fn(async () => ({ addNode: vi.fn() })),
    patchStrand: vi.fn(async () => 'sha-strand'),
    queueStrandIntent: vi.fn(async () => ({ intentId: 'i1' })),
    listStrandIntents: vi.fn(async () => [{ intentId: 'i1' }]),
    tickStrand: vi.fn(async () => ({ tickId: 't1' })),
  };
}

function createRuntimeBackedCore() {
  return {
    ...createMockRuntime(),
    ...createMockCore(),
  };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('WarpApp delegation', () => {
    let app;
    let mockRuntime;
    let mockCore;

  beforeEach(() => {
    mockRuntime = createMockRuntime();
    mockCore = createMockCore();

    // Construct WarpApp with a mock core that also acts as the app surface
    app = new WarpApp((mockCore));
    // Override _surface() to return our mock app surface (which has all the methods)
    app._surface = () => mockRuntime;
    // Override core() to return our mock core
    app.core = () => mockCore;
  });

  describe('runtime surface', () => {
    it('open() wraps WarpCore.open()', async () => {
      const runtimeBackedCore = createRuntimeBackedCore();
      const open = vi.spyOn(WarpCore, 'open').mockResolvedValue((runtimeBackedCore as any));

      const opened = await WarpApp.open({ graphName: 'g', writerId: 'w', persistence: ({} as any) });

      expect(open).toHaveBeenCalledWith({ graphName: 'g', writerId: 'w', persistence: {} });
      expect(opened).toBeInstanceOf(WarpApp);
      expect(opened.core()).toBe(runtimeBackedCore);

      open.mockRestore();
    });

    it('graphName and writerId read through the capability-backed core surface', () => {
      const runtimeBackedCore = createRuntimeBackedCore();
      const runtimeBackedApp = new WarpApp((runtimeBackedCore as any));

      expect(runtimeBackedApp.graphName).toBe('test-graph');
      expect(runtimeBackedApp.writerId).toBe('writer-1');
      expect(runtimeBackedApp.core()).toBe(runtimeBackedCore);
      expect(runtimeBackedApp._surface()).toBe(runtimeBackedCore);
    });

    it('throws when the wrapped core is not runtime-backed', () => {
      const runtimeBackedApp = new WarpApp((createMockCore() as any));

      expect(() => runtimeBackedApp._surface()).toThrow('WarpApp requires a capability-backed WarpCore surface');
    });
  });

  // ── Patch building & writing ────────────────────────────────────────────

  describe('writer', () => {
    it('delegates to the app surface writer()', async () => {
      const result = await app.writer('custom-writer');

      expect(mockRuntime.writer).toHaveBeenCalledWith('custom-writer');
      expect(result).toEqual({ append: expect.any(Function) });
    });

    it('passes undefined when no writerId', async () => {
      await app.writer();

      expect(mockRuntime.writer).toHaveBeenCalledWith(undefined);
    });
  });

  describe('createPatch', () => {
    it('delegates to the app surface createPatch()', async () => {
      const result = await app.createPatch();

      expect(mockRuntime.createPatch).toHaveBeenCalledWith();
      expect(result).toEqual({ addNode: expect.any(Function), commit: expect.any(Function) });
    });
  });

  describe('patch', () => {
    it('delegates to the app surface patch()', async () => {
      const buildFn = vi.fn();
      const result = await app.patch(buildFn);

      expect(mockRuntime.patch).toHaveBeenCalledWith(buildFn);
      expect(result).toBe('sha-patch');
    });
  });

  describe('patchMany', () => {
    it('delegates to the app surface patchMany()', async () => {
      const build1 = vi.fn();
      const build2 = vi.fn();
      const result = await app.patchMany(build1, build2);

      expect(mockRuntime.patchMany).toHaveBeenCalledWith(build1, build2);
      expect(result).toEqual(['sha-1', 'sha-2']);
    });
  });

  describe('syncWith', () => {
    it('delegates string remotes directly', async () => {
      const result = await app.syncWith('https://example.test/warp', { timeoutMs: 50 });

      expect(mockRuntime.syncWith).toHaveBeenCalledWith('https://example.test/warp', { timeoutMs: 50 });
      expect(result).toEqual({ applied: 0 });
    });

    it('unwraps WarpApp remotes to their runtime surface', async () => {
      const remoteRuntime = createRuntimeBackedCore();
      const remoteApp = new WarpApp((remoteRuntime as any));

      await app.syncWith(remoteApp, ({ retries: 2 } as any));

      expect(mockRuntime.syncWith).toHaveBeenCalledWith(remoteRuntime, { retries: 2 });
    });

    it('passes runtime-backed WarpCore remotes through directly', async () => {
      const remoteCore = createRuntimeBackedCore();

      await app.syncWith((remoteCore));

      expect(mockRuntime.syncWith).toHaveBeenCalledWith(remoteCore, undefined);
    });

    it('rejects non-capability-backed WarpCore peers', async () => {
      await expect(app.syncWith((createMockCore() as any))).rejects.toThrow('capability-backed WarpCore peer');
    });
  });

  // ── Querying ────────────────────────────────────────────────────────────

  describe('worldline', () => {
    it('delegates to the app surface worldline()', () => {
      const opts = ({ ceiling: 5 } as any);
      const result = app.worldline(opts);

      expect(mockRuntime.worldline).toHaveBeenCalledWith(opts);
      expect(result).toEqual({ nodes: [] });
    });
  });

  describe('observer', () => {
    it('delegates with (name, config, options) overload', async () => {
      const config = ({ nodes: '*' } as any);
      const opts = ({ ceiling: 5 } as any);
      await app.observer('obs-name', config, opts);

      expect(mockRuntime.observer).toHaveBeenCalledWith('obs-name', config, opts);
    });

    it('delegates with (config, options) overload', async () => {
      const config = ({ nodes: '*' } as any);
      const opts = ({ ceiling: 5 } as any);
      await app.observer(config, opts);

      expect(mockRuntime.observer).toHaveBeenCalledWith(config, opts);
    });
  });

  describe('translationCost', () => {
    it('delegates to the app surface translationCost()', async () => {
      const configA = ({ nodes: 'a' } as any);
      const configB = ({ nodes: 'b' } as any);
      const result = await app.translationCost(configA, configB);

      expect(mockRuntime.translationCost).toHaveBeenCalledWith(configA, configB);
      expect(result).toBe(42);
    });
  });

  describe('subscribe', () => {
    it('delegates to the app surface subscribe()', () => {
      const opts = { onChange: vi.fn() };
      const result = app.subscribe(opts);

      expect(mockRuntime.subscribe).toHaveBeenCalledWith(opts);
      expect(result).toEqual({ unsubscribe: expect.any(Function) });
    });
  });

  describe('watch', () => {
    it('delegates to the app surface watch()', () => {
      const result = app.watch('user:*', { onChange: vi.fn() });

      expect(mockRuntime.watch).toHaveBeenCalledWith('user:*', { onChange: expect.any(Function) });
      expect(result).toEqual({ unsubscribe: expect.any(Function) });
    });
  });

  // ── Content attachment reads (node) ─────────────────────────────────────

  describe('getContent', () => {
    it('delegates to runtime getContent via callInternalRuntimeMethod', async () => {
      const result = await collectNodeContent(app, 'node:1');

      expect(mockRuntime.getContentStream).toHaveBeenCalledWith('node:1');
      expect(result).toEqual(new Uint8Array([1, 2, 3]));
    });
  });

  describe('getContentStream', () => {
    it('delegates to runtime getContentStream', async () => {
      const result = await app.getContentStream('node:1');

      expect(mockRuntime.getContentStream).toHaveBeenCalledWith('node:1');
      expect(result).toBeDefined();
    });
  });

  describe('getContentHandle', () => {
    it('delegates to runtime getContentHandle', async () => {
      const result = await app.getContentHandle('node:1');

      expect(mockRuntime.getContentHandle).toHaveBeenCalledWith('node:1');
      expect(result).toBe('asset:node');
    });
  });

  describe('getContentMeta', () => {
    it('delegates to runtime getContentMeta', async () => {
      const result = await app.getContentMeta('node:1');

      expect(mockRuntime.getContentMeta).toHaveBeenCalledWith('node:1');
      expect(result).toEqual({ handle: 'asset:node', mime: 'text/plain', size: 42 });
    });
  });

  // ── Content attachment reads (edge) ─────────────────────────────────────

  describe('getEdgeContent', () => {
    it('delegates to runtime getEdgeContent', async () => {
      const result = await collectEdgeContent(app, { from: 'a', to: 'b', label: 'knows' });

      expect(mockRuntime.getEdgeContentStream).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toEqual(new Uint8Array([4, 5, 6]));
    });
  });

  describe('getEdgeContentStream', () => {
    it('delegates to runtime getEdgeContentStream', async () => {
      const result = await app.getEdgeContentStream('a', 'b', 'knows');

      expect(mockRuntime.getEdgeContentStream).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toBeDefined();
    });
  });

  describe('getEdgeContentHandle', () => {
    it('delegates to runtime getEdgeContentHandle', async () => {
      const result = await app.getEdgeContentHandle('a', 'b', 'knows');

      expect(mockRuntime.getEdgeContentHandle).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toBe('asset:edge');
    });
  });

  describe('getEdgeContentMeta', () => {
    it('delegates to runtime getEdgeContentMeta', async () => {
      const result = await app.getEdgeContentMeta('a', 'b', 'knows');

      expect(mockRuntime.getEdgeContentMeta).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toEqual({ handle: 'asset:edge', mime: null, size: 10 });
    });
  });

  // ── Strand delegation ───────────────────────────────────────────────────

  describe('createStrand', () => {
    it('delegates to core().createStrand()', async () => {
      const opts = { strandId: 'alpha' };
      const result = await app.createStrand(opts);

      expect(mockCore.createStrand).toHaveBeenCalledWith(opts);
      expect(result).toEqual({ strandId: 's1' });
    });
  });

  describe('getStrand', () => {
    it('delegates to core().getStrand()', async () => {
      const result = await app.getStrand('s1');

      expect(mockCore.getStrand).toHaveBeenCalledWith('s1');
      expect(result).toEqual({ strandId: 's1' });
    });
  });

  describe('listStrands', () => {
    it('delegates to core().listStrands()', async () => {
      const result = await app.listStrands();

      expect(mockCore.listStrands).toHaveBeenCalledWith();
      expect(result).toEqual([{ strandId: 's1' }]);
    });
  });

  describe('braidStrand', () => {
    it('delegates to core().braidStrand()', async () => {
      const opts = { writable: false };
      const result = await app.braidStrand('s1', opts);

      expect(mockCore.braidStrand).toHaveBeenCalledWith('s1', opts);
      expect(result).toEqual({ strandId: 's1' });
    });
  });

  describe('dropStrand', () => {
    it('delegates to core().dropStrand()', async () => {
      const result = await app.dropStrand('s1');

      expect(mockCore.dropStrand).toHaveBeenCalledWith('s1');
      expect(result).toBe(true);
    });
  });

  describe('createStrandPatch', () => {
    it('delegates to core().createStrandPatch()', async () => {
      const result = await app.createStrandPatch('s1');

      expect(mockCore.createStrandPatch).toHaveBeenCalledWith('s1');
      expect(result).toEqual({ addNode: expect.any(Function) });
    });
  });

  describe('patchStrand', () => {
    it('delegates to core().patchStrand()', async () => {
      const buildFn = vi.fn();
      const result = await app.patchStrand('s1', buildFn);

      expect(mockCore.patchStrand).toHaveBeenCalledWith('s1', buildFn);
      expect(result).toBe('sha-strand');
    });
  });

  describe('queueStrandIntent', () => {
    it('delegates to core().queueStrandIntent()', async () => {
      const buildFn = vi.fn();
      const result = await app.queueStrandIntent('s1', buildFn);

      expect(mockCore.queueStrandIntent).toHaveBeenCalledWith('s1', buildFn);
      expect(result).toEqual({ intentId: 'i1' });
    });
  });

  describe('listStrandIntents', () => {
    it('delegates to core().listStrandIntents()', async () => {
      const result = await app.listStrandIntents('s1');

      expect(mockCore.listStrandIntents).toHaveBeenCalledWith('s1');
      expect(result).toEqual([{ intentId: 'i1' }]);
    });
  });

  describe('tickStrand', () => {
    it('delegates to core().tickStrand()', async () => {
      const result = await app.tickStrand('s1');

      expect(mockCore.tickStrand).toHaveBeenCalledWith('s1');
      expect(result).toEqual({ tickId: 't1' });
    });
  });
});
