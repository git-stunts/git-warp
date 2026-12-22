import AcceptedCborBlob from './AcceptedCborBlob.ts';
import type CborBlobClassifier from './CborBlobClassifier.ts';
import CborCensusRefusal from './CborCensusRefusal.ts';
import RefusedCborBlob from './RefusedCborBlob.ts';

const SHA256 = /^[0-9a-f]{64}$/u;
const OBJECT_ID = /^[0-9a-f]{40}$/u;
const BUNDLE_LINE = 'bundle-sha256 ';
const BASELINE_LINE = 'baseline-commit ';
const HEADER = '# CBOR census: what the codec at the baseline commit did with each blob of the bundle.';

/** Reads one blob of the restored bundle by its object id. */
export type FixtureBlobReader = (oid: string) => Uint8Array;

/**
 * The expected disposition of every blob in one fixture bundle, recorded at a
 * pinned baseline commit. `verify` compares a candidate codec with it.
 */
export default class CborFixtureCensus {
  readonly bundleSha256: string;
  readonly baselineCommit: string;
  readonly objects: ReadonlyArray<AcceptedCborBlob | RefusedCborBlob>;

  private constructor(
    bundleSha256: string,
    baselineCommit: string,
    objects: ReadonlyArray<AcceptedCborBlob | RefusedCborBlob>,
  ) {
    this.bundleSha256 = bundleSha256;
    this.baselineCommit = baselineCommit;
    this.objects = Object.freeze([...objects].sort((left, right) => left.oid.localeCompare(right.oid)));
    Object.freeze(this);
  }

  /** Classifies every blob of a restored bundle at the baseline commit. */
  static record(
    bundleSha256: string,
    baselineCommit: string,
    oids: readonly string[],
    read: FixtureBlobReader,
    classifier: CborBlobClassifier,
  ): CborFixtureCensus {
    return new CborFixtureCensus(bundleSha256, baselineCommit, oids.map((oid) => classifier.classify(oid, read(oid))));
  }

  static parse(text: string): CborFixtureCensus | CborCensusRefusal {
    const lines = text.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    const bundle = lines[0]?.startsWith(BUNDLE_LINE) === true ? lines[0].slice(BUNDLE_LINE.length) : '';
    const baseline = lines[1]?.startsWith(BASELINE_LINE) === true ? lines[1].slice(BASELINE_LINE.length) : '';
    if (!SHA256.test(bundle) || !OBJECT_ID.test(baseline)) {
      return new CborCensusRefusal('census must start with bundle-sha256 and baseline-commit lines');
    }
    const objects: Array<AcceptedCborBlob | RefusedCborBlob> = [];
    for (const line of lines.slice(2)) {
      const object = parseObject(line);
      if (object instanceof CborCensusRefusal) {
        return object;
      }
      objects.push(object);
    }
    if (new Set(objects.map((object) => object.oid)).size !== objects.length) {
      return new CborCensusRefusal('census lists an object id twice');
    }
    return new CborFixtureCensus(bundle, baseline, objects);
  }

  format(): string {
    return [
      HEADER,
      `${BUNDLE_LINE}${this.bundleSha256}`,
      `${BASELINE_LINE}${this.baselineCommit}`,
      ...this.objects.map((object) => object.line()),
      '',
    ].join('\n');
  }

  /** Every difference between this census and a candidate codec over the restored bundle. */
  verify(
    bundleSha256: string,
    oids: readonly string[],
    read: FixtureBlobReader,
    classifier: CborBlobClassifier,
  ): readonly string[] {
    const failures: string[] = [];
    if (bundleSha256 !== this.bundleSha256) {
      failures.push(`bundle sha256 ${bundleSha256} is not the census bundle ${this.bundleSha256}`);
    }
    const present = new Set(oids);
    const listed = new Set(this.objects.map((object) => object.oid));
    if (!this.objects.some((object) => object instanceof AcceptedCborBlob)) {
      failures.push('census accepts no object');
    }
    for (const oid of oids.filter((candidate) => !listed.has(candidate)).sort()) {
      failures.push(`bundle blob ${oid} is not in the census`);
    }
    for (const expected of this.objects) {
      if (!present.has(expected.oid)) {
        failures.push(`census object ${expected.oid} is missing from the bundle`);
        continue;
      }
      const drift = describeDrift(expected, classifier.classify(expected.oid, read(expected.oid)));
      if (drift !== null) {
        failures.push(drift);
      }
    }
    return Object.freeze(failures);
  }
}

function parseObject(line: string): AcceptedCborBlob | RefusedCborBlob | CborCensusRefusal {
  const [oid = '', disposition = '', ...reason] = line.split(' ');
  if (!OBJECT_ID.test(oid)) {
    return new CborCensusRefusal(`census line has no object id: ${line}`);
  }
  if (disposition === 'accepted' && reason.length === 0) {
    return new AcceptedCborBlob(oid, false);
  }
  if (disposition === 'refused' && reason.length > 0) {
    return new RefusedCborBlob(oid, reason.join(' '));
  }
  return new CborCensusRefusal(`census line has no valid disposition: ${line}`);
}

function describeDrift(
  expected: AcceptedCborBlob | RefusedCborBlob,
  actual: AcceptedCborBlob | RefusedCborBlob,
): string | null {
  if (expected instanceof AcceptedCborBlob) {
    return actual instanceof RefusedCborBlob
      ? `accepted object ${expected.oid} is now refused: ${actual.reason}`
      : null;
  }
  if (actual instanceof AcceptedCborBlob) {
    return `refused object ${expected.oid} is now accepted`;
  }
  return actual.reason === expected.reason
    ? null
    : `refused object ${expected.oid} changed its reason from ${expected.reason} to ${actual.reason}`;
}
