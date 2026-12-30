/**
 * Verify helpers for MaterializedViewService.
 *
 * Provides deterministic sampling and adjacency-based ground-truth
 * comparison to confirm that a LogicalIndex is consistent with WarpState.
 *
 * @module domain/services/MaterializedViewVerifier
 */

import { decodeEdgeKey } from './KeyCodec.ts';
import { drawEntropy } from '../utils/EntropyDraw.ts';
import type WarpState from './state/WarpState.ts';
import type { EdgeLookupDirection, LogicalIndex } from './index/logicalIndexHelpers.ts';
import type RandomPort from '../../ports/RandomPort.ts';

// ── Public types ──────────────────────────────────────────────────────────────

export interface VerifyError {
  nodeId: string;
  direction: string;
  expected: string[];
  actual: string[];
}

export interface VerifyResult {
  passed: number;
  failed: number;
  errors: VerifyError[];
  seed: number;
}

// ── Internal types ────────────────────────────────────────────────────────────

interface AdjacencyEntry {
  neighborId: string;
  label: string;
}

type AdjacencyMap = Map<string, AdjacencyEntry[]>;

interface GroundTruth {
  outgoing: AdjacencyMap;
  incoming: AdjacencyMap;
}

// ── PRNG ──────────────────────────────────────────────────────────────────────

/**
 * Mulberry32 PRNG — deterministic 32-bit generator from a seed.
 *
 * mulberry32 is a fast 32-bit PRNG by Tommy Ettinger. The magic constants
 * (0x6D2B79F5, shifts 15/13/16) are part of the published algorithm.
 * See: https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
 */
function mulberry32(seed: number): () => number {
  let t = (seed | 0) + 0x6D2B79F5;
  return () => {
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A rate of 1 or more names every node, so the verification can also look for extra ones. */
function isFullCoverage(sampleRate: number): boolean {
  return sampleRate >= 1;
}

/**
 * Selects a deterministic sample of nodes using a seeded PRNG.
 *
 * @param allNodes - All candidate node IDs.
 * @param sampleRate - Fraction of nodes to select (>0 and <=1).
 * @param seed - PRNG seed for determinism.
 */
function sampleNodes(allNodes: string[], sampleRate: number, seed: number): string[] {
  if (isFullCoverage(sampleRate)) {
    return allNodes;
  }
  if (sampleRate <= 0 || allNodes.length === 0) {
    return [];
  }
  const rng = mulberry32(seed);
  const sampled = allNodes.filter(() => rng() < sampleRate);
  // When the initial sample is empty (e.g., graph has fewer nodes than
  // sample size), fall back to using all available nodes.
  if (sampled.length === 0) {
    sampled.push(allNodes[Math.floor(rng() * allNodes.length)] as string);
  }
  return sampled;
}

// ── Ground-truth adjacency ────────────────────────────────────────────────────

function pushAdjacencyEntry(map: AdjacencyMap, key: string, entry: AdjacencyEntry): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(entry);
}

/**
 * Builds adjacency maps from state for ground-truth verification.
 */
function buildGroundTruthAdjacency(state: WarpState): GroundTruth {
  const outgoing: AdjacencyMap = new Map();
  const incoming: AdjacencyMap = new Map();

  for (const edgeKey of state.edgeAlive.elements()) {
    const { from, to, label } = decodeEdgeKey(edgeKey);
    if (!state.nodeAlive.contains(from) || !state.nodeAlive.contains(to)) {
      continue;
    }
    pushAdjacencyEntry(outgoing, from, { neighborId: to, label });
    pushAdjacencyEntry(incoming, to, { neighborId: from, label });
  }

  return { outgoing, incoming };
}

// ── Comparison helpers ────────────────────────────────────────────────────────

/**
 * Canonicalizes neighbor edges into deterministic, label-aware signatures.
 */
function canonicalizeNeighborSignatures(edges: AdjacencyEntry[]): string[] {
  const byNeighbor = new Map<string, string[]>();
  for (const { neighborId, label } of edges) {
    let labels = byNeighbor.get(neighborId);
    if (!labels) {
      labels = [];
      byNeighbor.set(neighborId, labels);
    }
    labels.push(label);
  }
  const signatures: string[] = [];
  for (const [neighborId, labels] of byNeighbor) {
    signatures.push(JSON.stringify([neighborId, labels.slice().sort()])); // nosemgrep: ts-no-json-stringify-in-core -- 0025B
  }
  signatures.sort();
  return signatures;
}

/**
 * Compares bitmap index neighbors against ground-truth adjacency for one node.
 */
function compareNodeDirection(params: {
  nodeId: string;
  direction: EdgeLookupDirection;
  logicalIndex: LogicalIndex;
  truthMap: AdjacencyMap;
}): VerifyError | null {
  const { nodeId, direction, logicalIndex, truthMap } = params;
  const bitmapEdges = logicalIndex.getEdges(nodeId, direction);
  const actual = canonicalizeNeighborSignatures(bitmapEdges);
  const expected = canonicalizeNeighborSignatures(truthMap.get(nodeId) ?? []);

  if (actual.length !== expected.length) {
    return { nodeId, direction, expected, actual };
  }
  for (let i = 0; i < actual.length; i++) {
    if (actual[i] !== expected[i]) {
      return { nodeId, direction, expected, actual };
    }
  }
  return null;
}

interface VerifyCtx {
  truth: GroundTruth;
  acc: { passed: number; errors: VerifyError[] };
}

const VERIFIED_DIRECTIONS: readonly EdgeLookupDirection[] = Object.freeze(['out', 'in']);

function verifyOneNode(nodeId: string, logicalIndex: LogicalIndex, ctx: VerifyCtx): void {
  if (!logicalIndex.isAlive(nodeId)) {
    ctx.acc.errors.push({ nodeId, direction: 'alive', expected: ['true'], actual: ['false'] });
    return;
  }
  for (const direction of VERIFIED_DIRECTIONS) {
    const truthMap = direction === 'out' ? ctx.truth.outgoing : ctx.truth.incoming;
    const err = compareNodeDirection({ nodeId, direction, logicalIndex, truthMap });
    if (err) {
      ctx.acc.errors.push(err);
    } else {
      ctx.acc.passed++;
    }
  }
}

function verifySampledNodes(sampled: string[], logicalIndex: LogicalIndex, ctx: VerifyCtx): void {
  for (const nodeId of sampled) {
    verifyOneNode(nodeId, logicalIndex, ctx);
  }
}

/** Reports each node that the index holds alive and the state does not, in ascending id order. */
function verifyNoExtraNodes(state: WarpState, logicalIndex: LogicalIndex, ctx: VerifyCtx): void {
  const extra: string[] = [];
  for (const nodeId of logicalIndex.aliveNodeIds()) {
    if (!state.nodeAlive.contains(nodeId)) {
      extra.push(nodeId);
    }
  }
  for (const nodeId of extra.sort()) {
    ctx.acc.errors.push({ nodeId, direction: 'alive', expected: ['false'], actual: ['true'] });
  }
}

// ── Injected-entropy seed ─────────────────────────────────────────────────

const SEED_ENTROPY_BYTES = 4;

/** Derives a 31-bit unsigned sampling seed from injected entropy. */
function entropySeed(random: RandomPort): number {
  const buf = drawEntropy(random, SEED_ENTROPY_BYTES);
  return ((buf[0]! << 24) | (buf[1]! << 16) | (buf[2]! << 8) | buf[3]!) >>> 1;
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface VerifyIndexParams {
  state: WarpState;
  logicalIndex: LogicalIndex;
  /** Entropy for the sampling seed; drawn only when `options.seed` is absent. */
  random: RandomPort;
  options?: { seed?: number; sampleRate?: number };
}

/**
 * Verifies index integrity against the state.
 *
 * Each checked node must be alive in the index, and its neighbors in both
 * directions must match the adjacency of the state. `sampleRate` (default 0.1)
 * sets the coverage:
 * - 1 or more checks every live node of the state, and reports each node that
 *   only the index holds alive.
 * - Less than 1 checks a sample of the live nodes of the state, and at least
 *   one node when the rate is above 0. It never reports an extra node. The
 *   same seed selects the same nodes.
 *
 * `passed` counts matching node directions. Each entry of `errors` is one
 * discrepancy; direction `alive` means that the state (`expected`) and the
 * index (`actual`) disagree about the node itself.
 */
export function verifyIndex({ state, logicalIndex, random, options = {} }: VerifyIndexParams): VerifyResult {
  const seed = options.seed ?? entropySeed(random);
  const sampleRate = options.sampleRate ?? 0.1;
  const allNodes = [...state.nodeAlive.elements()].sort();
  const sampled = sampleNodes(allNodes, sampleRate, seed);
  const acc: VerifyCtx['acc'] = { passed: 0, errors: [] };
  const ctx: VerifyCtx = { truth: buildGroundTruthAdjacency(state), acc };

  verifySampledNodes(sampled, logicalIndex, ctx);
  if (isFullCoverage(sampleRate)) {
    verifyNoExtraNodes(state, logicalIndex, ctx);
  }
  const { passed, errors } = acc;
  return { passed, failed: errors.length, errors, seed };
}
