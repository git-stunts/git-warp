import { resolve } from 'node:path';

import defaultCodec, { DEFAULT_DECODE_BOUND } from '../../src/infrastructure/codecs/CborCodec.ts';
import CborBlobClassifier from './CborBlobClassifier.ts';
import CborCensusCommandResult from './CborCensusCommandResult.ts';
import CborFixtureCensus from './CborFixtureCensus.ts';
import FixtureBundleRepository from './FixtureBundleRepository.ts';

const USAGE = 'usage: generate-cbor-census.ts <bundle> <baseline commit>\n';
const OBJECT_ID = /^[0-9a-f]{40}$/u;
const USAGE_EXIT_CODE = 2;

/** Prints the CBOR census of one fixture bundle at a named baseline commit. */
export default function runCborCensusCommand(argv: readonly string[]): CborCensusCommandResult {
  const [bundle, baselineCommit] = argv;
  if (bundle === undefined || baselineCommit === undefined || !OBJECT_ID.test(baselineCommit)) {
    return new CborCensusCommandResult(USAGE_EXIT_CODE, '', USAGE);
  }
  const repository = FixtureBundleRepository.restore(resolve(bundle));
  try {
    const classifier = new CborBlobClassifier(defaultCodec, DEFAULT_DECODE_BOUND);
    const census = CborFixtureCensus.record(baselineCommit, repository.blobs(), classifier);
    return new CborCensusCommandResult(0, census.format(), '');
  } finally {
    repository.dispose();
  }
}
