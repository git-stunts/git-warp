import { collectNodeContent, collectEdgeContent } from '../../helpers/CollectAttachmentTestBytes.ts';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import WarpCore from '../../../scripts/v18-to-v19/engine/WarpCore.ts';
import CryptoPort from '../../../src/ports/CryptoPort.ts';
import { LIVE_LENS } from '../../../src/domain/types/ExternalizationPolicy.ts';
import type { EffectPipeline } from '../../../src/domain/services/EffectPipeline.ts';

// ── Mock structural core surface that WarpCore._adopt() can wrap ────────────

/**
 * Build a mock core surface where content methods live on the product object
 * itself. This ensures WarpCore adopts an explicit structural surface instead
 * of relying on prototype walking.
 */
function createMockCoreSurfaceForAdopt() {
  let effectPipeline: EffectPipeline | null = null;
  const crypto = new TestCryptoPort();
  return {
    getContentStream: vi.fn(async () => (async function* () { yield new Uint8Array([1, 2, 3]); })()),
    getContentHandle: vi.fn(async () => 'asset:node'),
    getContentMeta: vi.fn(async () => ({ handle: 'asset:node', mime: 'text/plain', size: 42 })),
    getEdgeContentStream: vi.fn(async () => (async function* () { yield new Uint8Array([4, 5, 6]); })()),
    getEdgeContentHandle: vi.fn(async () => 'asset:edge'),
    getEdgeContentMeta: vi.fn(async () => ({ handle: 'asset:edge', mime: null, size: 10 })),
    get _effectPipeline() {
      return effectPipeline;
    },
    set _effectPipeline(pipeline: EffectPipeline | null) {
      effectPipeline = pipeline;
    },
    get _crypto() {
      return crypto;
    },
  };
}

class TestCryptoPort extends CryptoPort {
  async hash(): Promise<string> {
    return 'hash';
  }

  async hmac(): Promise<Uint8Array> {
    return new Uint8Array([1]);
  }

  timingSafeEqual(): boolean {
    return true;
  }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('WarpCore', () => {
  // ── _adopt ──────────────────────────────────────────────────────────────

  describe('_adopt', () => {
    it('returns the same instance if already a WarpCore', () => {
      const core = WarpCore._adopt(createMockCoreSurfaceForAdopt());
      expect(core).toBeInstanceOf(WarpCore);

      const readopted = WarpCore._adopt(core);
      expect(readopted).toBe(core);
    });

    it('sets prototype to WarpCore.prototype for a structural core surface', () => {
      const surface = createMockCoreSurfaceForAdopt();
      expect(surface).not.toBeInstanceOf(WarpCore);

      const core = WarpCore._adopt(surface);

      expect(core).toBeInstanceOf(WarpCore);
      expect(core).toBe(surface);
    });

    it('throws when surface adoption cannot install the WarpCore prototype', () => {
      const surface = createMockCoreSurfaceForAdopt();
      const setPrototypeOf = vi.spyOn(Object, 'setPrototypeOf').mockImplementation((value) => value);

      expect(() => WarpCore._adopt(surface)).toThrow('failed to adopt runtime as WarpCore');

      setPrototypeOf.mockRestore();
    });
  });

  // ── Content attachment reads (node) ─────────────────────────────────────

  describe('content methods (node)', () => {
        let core;
    let surface;

    beforeEach(() => {
      surface = createMockCoreSurfaceForAdopt();
      core = WarpCore._adopt(surface);
    });

    it('getContent delegates to the adopted surface method', async () => {
      const result = await collectNodeContent(core, 'node:1');

      expect(surface.getContentStream).toHaveBeenCalledWith('node:1');
      expect(result).toEqual(new Uint8Array([1, 2, 3]));
    });

    it('getContent returns null when content is absent', async () => {
      surface.getContentStream.mockResolvedValue(null);

      const result = await collectNodeContent(core, 'missing');
      expect(result).toBeNull();
    });

    it('getContentStream delegates to the adopted surface method', async () => {
      const result = await core.getContentStream('node:1');

      expect(surface.getContentStream).toHaveBeenCalledWith('node:1');
      expect(result).toBeDefined();
    });

    it('getContentHandle delegates to the adopted surface method', async () => {
      const result = await core.getContentHandle('node:1');

      expect(surface.getContentHandle).toHaveBeenCalledWith('node:1');
      expect(result).toBe('asset:node');
    });

    it('getContentMeta delegates to the adopted surface method', async () => {
      const result = await core.getContentMeta('node:1');

      expect(surface.getContentMeta).toHaveBeenCalledWith('node:1');
      expect(result).toEqual({ handle: 'asset:node', mime: 'text/plain', size: 42 });
    });
  });

  // ── Content attachment reads (edge) ─────────────────────────────────────

  describe('content methods (edge)', () => {
        let core;
    let surface;

    beforeEach(() => {
      surface = createMockCoreSurfaceForAdopt();
      core = WarpCore._adopt(surface);
    });

    it('getEdgeContent delegates to the adopted surface method', async () => {
      const result = await collectEdgeContent(core, { from: 'a', to: 'b', label: 'knows' });

      expect(surface.getEdgeContentStream).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toEqual(new Uint8Array([4, 5, 6]));
    });

    it('getEdgeContentStream delegates to the adopted surface method', async () => {
      const result = await core.getEdgeContentStream('a', 'b', 'knows');

      expect(surface.getEdgeContentStream).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toBeDefined();
    });

    it('getEdgeContentHandle delegates to the adopted surface method', async () => {
      const result = await core.getEdgeContentHandle('a', 'b', 'knows');

      expect(surface.getEdgeContentHandle).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toBe('asset:edge');
    });

    it('getEdgeContentMeta delegates to the adopted surface method', async () => {
      const result = await core.getEdgeContentMeta('a', 'b', 'knows');

      expect(surface.getEdgeContentMeta).toHaveBeenCalledWith('a', 'b', 'knows');
      expect(result).toEqual({ handle: 'asset:edge', mime: null, size: 10 });
    });
  });

  // ── Effect pipeline accessors ───────────────────────────────────────────

  describe('effect pipeline', () => {
    it('effectPipeline getter returns null when no pipeline configured', () => {
      const core = WarpCore._adopt(createMockCoreSurfaceForAdopt());
      expect(core.effectPipeline).toBeNull();
    });

    it('effectEmissions returns empty array when no pipeline', () => {
      const core = WarpCore._adopt(createMockCoreSurfaceForAdopt());
      expect(core.effectEmissions).toEqual([]);
    });

    it('deliveryObservations returns empty array when no pipeline', () => {
      const core = WarpCore._adopt(createMockCoreSurfaceForAdopt());
      expect(core.deliveryObservations).toEqual([]);
    });

    it('externalizationPolicy returns null when no pipeline', () => {
      const core = WarpCore._adopt(createMockCoreSurfaceForAdopt());
      expect(core.externalizationPolicy).toBeNull();
    });

    it('externalizationPolicy setter is no-op when no pipeline', () => {
      const core = WarpCore._adopt(createMockCoreSurfaceForAdopt());
      core.externalizationPolicy = LIVE_LENS;
      expect(core.externalizationPolicy).toBeNull();
    });
  });
});
