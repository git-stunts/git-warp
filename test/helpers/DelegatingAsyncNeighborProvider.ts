import NeighborProviderPort, {
  type Direction,
  type NeighborEdge,
  type NeighborOptions,
} from '../../src/ports/NeighborProviderPort.ts';

/**
 * Reports async-local latency over another provider, so traversal takes its
 * memoized path. Every query argument reaches the wrapped provider.
 */
export default class DelegatingAsyncNeighborProvider extends NeighborProviderPort {
  readonly #inner: NeighborProviderPort;

  constructor(inner: NeighborProviderPort) {
    super();
    this.#inner = inner;
  }

  getNeighbors(nodeId: string, direction: Direction, options?: NeighborOptions): Promise<NeighborEdge[]> {
    return this.#inner.getNeighbors(nodeId, direction, options);
  }

  hasNode(nodeId: string): Promise<boolean> {
    return this.#inner.hasNode(nodeId);
  }
}
