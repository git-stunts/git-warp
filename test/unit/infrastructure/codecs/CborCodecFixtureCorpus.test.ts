import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import defaultCodec, { DEFAULT_DECODE_BOUND } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import {
  CBOR_TAG_CONTENT_REFUSED_REASON,
  CBOR_TAG_REFUSED_REASON,
} from '../../../../src/infrastructure/adapters/BoundedCborValidation.ts';
import AcceptedCborBlob from '../../../../scripts/cbor-census/AcceptedCborBlob.ts';
import CborBlobClassifier from '../../../../scripts/cbor-census/CborBlobClassifier.ts';
import CborCensusRefusal from '../../../../scripts/cbor-census/CborCensusRefusal.ts';
import CborFixtureCensus from '../../../../scripts/cbor-census/CborFixtureCensus.ts';
import FixtureBundleRepository from '../../../../scripts/cbor-census/FixtureBundleRepository.ts';
import RefusedCborBlob from '../../../../scripts/cbor-census/RefusedCborBlob.ts';
import v19Manifest from '../../../../fixtures/v19/pre-worldline/manifest.json' with { type: 'json' };
import v20Manifest from '../../../../fixtures/v20/late-writes/manifest.json' with { type: 'json' };

type FixtureManifest = Readonly<{ bundlePath: string; bundleSha256: string }>;

const CORPORA: ReadonlyArray<readonly [string, string, FixtureManifest, { holdsBytes: boolean }]> = [
  ['v19 pre-worldline', resolve('fixtures/v19/pre-worldline'), v19Manifest, { holdsBytes: true }],
  ['v20 late-writes', resolve('fixtures/v20/late-writes'), v20Manifest, { holdsBytes: false }],
];
const TAG_REASONS = new Set([CBOR_TAG_REFUSED_REASON, CBOR_TAG_CONTENT_REFUSED_REASON]);
const CANDIDATE = new CborBlobClassifier(defaultCodec, DEFAULT_DECODE_BOUND);
const restored: FixtureBundleRepository[] = [];

function censusOf(directory: string): CborFixtureCensus {
  const census = CborFixtureCensus.parse(readFileSync(join(directory, 'cbor-census.txt'), 'utf8'));
  if (census instanceof CborCensusRefusal) { throw new TypeError(census.reason); }
  return census;
}

describe('CborCodec over the released fixture corpora', () => {
  afterAll(() => {
    for (const repository of restored) { repository.dispose(); }
  });

  // Oracle: the census records, at a pinned baseline commit, which blobs of the
  // bundle the codec accepted and why it refused the others (Git blobs need not
  // be CBOR). Every accepted object must still decode, by object id; every
  // refused object must keep its reason; and the bundle must hold exactly the
  // census objects.
  it.each(CORPORA)('keeps the baseline disposition of every blob in %s', (name, directory, manifest, { holdsBytes }) => {
    const census = censusOf(directory);
    const repository = FixtureBundleRepository.restore(join(directory, manifest.bundlePath));
    restored.push(repository);

    expect(census.bundleSha256).toBe(manifest.bundleSha256);
    const failures = census.verify(repository.bundleSha256, repository.blobIds(), (oid) => repository.read(oid), CANDIDATE);
    expect(failures.map((failure) => `${name}: ${failure}`)).toEqual([]);

    const refused = census.objects.filter((object) => object instanceof RefusedCborBlob);
    expect(refused.filter((object) => TAG_REASONS.has(object.reason))).toEqual([]);
    const accepted = census.objects.filter((object) => object instanceof AcceptedCborBlob);
    const decoded = accepted.map((object) => CANDIDATE.classify(object.oid, repository.read(object.oid)));
    expect(decoded.some((object) => object instanceof AcceptedCborBlob && object.holdsBytes)).toBe(holdsBytes);
  });
});
