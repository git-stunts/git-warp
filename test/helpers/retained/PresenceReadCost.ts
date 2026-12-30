/** What one presence selection read, counted by the reason of each read. */
export type PresenceReadCostFields = {
  /** Directory records that the selection opened, the two roots included. */
  readonly directoryVisits: number;
  /** Presence blocks at marked positions that exist. */
  readonly blockHits: number;
  /** Marked positions where another key has a block and this one has none. */
  readonly blockMisses: number;
  /** Liveness blocks that a node selection intersected with. */
  readonly liveBlocks: number;
  readonly addressPages: number;
  /** Endpoint node records that an edge selection checked before it opened an edge. */
  readonly endpointChecks: number;
  /** Unique owner records opened. */
  readonly payloads: number;
  /** Encoded bytes of the owner records. */
  readonly payloadBytes: number;
};

/** The recorded cost of one presence selection (#1293). */
export default class PresenceReadCost {
  readonly fields: PresenceReadCostFields;

  constructor(fields: PresenceReadCostFields) {
    this.fields = Object.freeze({ ...fields });
    Object.freeze(this);
  }
}
