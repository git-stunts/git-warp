import type CryptoPort from '../../../ports/CryptoPort.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConeFrontier from './ConeFrontier.ts';

const DIGEST = /^[0-9a-f]{64}$/u;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;
const DIGEST_DOMAIN = 'git-warp/captured-cone-frontier';

/** One traversal's metadata: a seed revision and the exact writer tips authorized for this read. */
export default class CapturedConeBasis {
  readonly identity: string;
  readonly seedRevision: string | null;
  readonly #tips: ReadonlyMap<string, string>;

  private constructor(fields: { readonly identity: string; readonly seedRevision: string | null; readonly tips: ReadonlyMap<string, string> }) {
    if (!DIGEST.test(fields.identity)) {
      throw new ConeRecordError('A captured cone basis needs a SHA-256 identity');
    }
    this.identity = fields.identity;
    this.seedRevision = fields.seedRevision;
    this.#tips = new Map(fields.tips);
    Object.freeze(this);
  }

  static async of(
    crypto: CryptoPort,
    graph: string,
    snapshot: { readonly seedRevision: string | null; readonly tips: ReadonlyMap<string, string> },
  ): Promise<CapturedConeBasis> {
    const entries = [...snapshot.tips].sort(([left], [right]) => compareStrings(left, right));
    if (snapshot.seedRevision !== null && !OBJECT_ID.test(snapshot.seedRevision)) {
      throw new ConeRecordError('A captured cone seed needs a full Git object identity');
    }
    if (entries.some(([, oid]) => !OBJECT_ID.test(oid))) {
      throw new ConeRecordError('Captured writer tips need full Git object identities');
    }
    const data = [DIGEST_DOMAIN, framed(graph), ...entries.map(([writer, tip]) => framed(writer) + framed(tip))].join('\n');
    return new CapturedConeBasis({ identity: await crypto.hash('sha256', data), seedRevision: snapshot.seedRevision, tips: new Map(entries) });
  }

  writerTips(): ReadonlyMap<string, string> {
    return new Map(this.#tips);
  }

  matches(frontier: ConeFrontier): boolean {
    const entries = frontier.entries();
    return entries.length === this.#tips.size && entries.every(([writer, position]) => this.#tips.get(writer) === position.sha);
  }
}

function framed(value: string): string {
  return `${value.length}:${value}`;
}
