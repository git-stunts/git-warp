import AcceptedCborBlob from './AcceptedCborBlob.ts';
import type CborBlobClassifier from './CborBlobClassifier.ts';
import CborCensusRefusal from './CborCensusRefusal.ts';
import type FixtureBlobSet from './FixtureBlobSet.ts';
import RefusedCborBlob from './RefusedCborBlob.ts';

const SHA256 = /^[0-9a-f]{64}$/u;
const OBJECT_ID = /^[0-9a-f]{40}$/u;
const OBJECT_ID_LENGTH = 40;
const OBJECT_LINE = /^[0-9a-f]{40} (?:accepted|refused (.+))$/u;
const BUNDLE_LINE = 'bundle-sha256 ';
const BASELINE_LINE = 'baseline-commit ';
const HEADER = '# CBOR census: what the codec at the baseline commit did with each blob of the bundle.';

type CensusObject = AcceptedCborBlob | RefusedCborBlob;

/**
 * The expected disposition of every blob in one fixture bundle, recorded at a
 * pinned baseline commit. `verify` compares a candidate codec with it.
 */
export default class CborFixtureCensus {
  readonly bundleSha256: string;
  readonly baselineCommit: string;
  readonly objects: readonly CensusObject[];

  private constructor(bundleSha256: string, baselineCommit: string, objects: readonly CensusObject[]) {
    this.bundleSha256 = bundleSha256;
    this.baselineCommit = baselineCommit;
    this.objects = Object.freeze([...objects].sort((left, right) => compareCodeUnits(left.oid, right.oid)));
    Object.freeze(this);
  }

  /** Classifies every blob of a bundle at the baseline commit. */
  static record(baselineCommit: string, blobs: FixtureBlobSet, classifier: CborBlobClassifier): CborFixtureCensus {
    const objects = blobs.oids.map((oid) => classifier.classify(oid, blobs.read(oid)));
    return new CborFixtureCensus(blobs.bundleSha256, baselineCommit, objects);
  }

  static parse(text: string): CborFixtureCensus | CborCensusRefusal {
    const lines = text.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
    const header = parseHeader(lines[0], lines[1]);
    if (header instanceof CborCensusRefusal) {
      return header;
    }
    const objects = parseObjects(lines.slice(2));
    if (objects instanceof CborCensusRefusal) {
      return objects;
    }
    return new CborFixtureCensus(header[0], header[1], objects);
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

  /** Every difference between this census and a candidate codec over the bundle's blobs. */
  verify(blobs: FixtureBlobSet, classifier: CborBlobClassifier): readonly string[] {
    const listed = new Set(this.objects.map((object) => object.oid));
    return Object.freeze([
      ...(blobs.bundleSha256 === this.bundleSha256
        ? []
        : [`bundle sha256 ${blobs.bundleSha256} is not the census bundle ${this.bundleSha256}`]),
      ...(this.objects.some((object) => object instanceof AcceptedCborBlob) ? [] : ['census accepts no object']),
      ...blobs.oids.filter((oid) => !listed.has(oid)).map((oid) => `bundle blob ${oid} is not in the census`),
      ...this.objectFailures(blobs, classifier),
    ]);
  }

  private objectFailures(blobs: FixtureBlobSet, classifier: CborBlobClassifier): string[] {
    const present = new Set(blobs.oids);
    const failures: string[] = [];
    for (const expected of this.objects) {
      const drift = present.has(expected.oid)
        ? describeDrift(expected, classifier.classify(expected.oid, blobs.read(expected.oid)))
        : `census object ${expected.oid} is missing from the bundle`;
      if (drift !== null) {
        failures.push(drift);
      }
    }
    return failures;
  }
}

function valueAfter(line: string | undefined, prefix: string): string {
  return line?.startsWith(prefix) === true ? line.slice(prefix.length) : '';
}

function parseHeader(first: string | undefined, second: string | undefined): readonly [string, string] | CborCensusRefusal {
  const bundle = valueAfter(first, BUNDLE_LINE);
  const baseline = valueAfter(second, BASELINE_LINE);
  return SHA256.test(bundle) && OBJECT_ID.test(baseline)
    ? [bundle, baseline]
    : new CborCensusRefusal('census must start with bundle-sha256 and baseline-commit lines');
}

function parseObjects(lines: readonly string[]): CensusObject[] | CborCensusRefusal {
  const objects: CensusObject[] = [];
  for (const line of lines) {
    const object = parseObject(line);
    if (object instanceof CborCensusRefusal) {
      return object;
    }
    objects.push(object);
  }
  return new Set(objects.map((object) => object.oid)).size === objects.length
    ? objects
    : new CborCensusRefusal('census lists an object id twice');
}

function parseObject(line: string): CensusObject | CborCensusRefusal {
  const match = OBJECT_LINE.exec(line);
  if (match === null) {
    return new CborCensusRefusal(`census line is not '<object id> accepted' or '<object id> refused <reason>': ${line}`);
  }
  const oid = line.slice(0, OBJECT_ID_LENGTH);
  const reason = match[1];
  return reason === undefined ? new AcceptedCborBlob(oid, false) : new RefusedCborBlob(oid, reason);
}

function describeDrift(expected: CensusObject, actual: CensusObject): string | null {
  if (expected instanceof AcceptedCborBlob) {
    return actual instanceof RefusedCborBlob ? `accepted object ${expected.oid} is now refused: ${actual.reason}` : null;
  }
  if (actual instanceof AcceptedCborBlob) {
    return `refused object ${expected.oid} is now accepted`;
  }
  return actual.reason === expected.reason
    ? null
    : `refused object ${expected.oid} changed its reason from ${expected.reason} to ${actual.reason}`;
}

/** Orders object ids by UTF-16 code unit, independent of the host locale. */
function compareCodeUnits(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}
