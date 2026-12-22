// Prints the CBOR census of one fixture bundle. Run it in Docker on the
// baseline commit and pass that commit's id:
//
//   bash scripts/run-in-docker.sh node scripts/cbor-census/generate-cbor-census.ts \
//     fixtures/v19/pre-worldline/v19-pre-worldline.bundle <baseline commit> \
//     > fixtures/v19/pre-worldline/cbor-census.txt
import { resolve } from 'node:path';
import process from 'node:process';
import defaultCodec, { DEFAULT_DECODE_BOUND } from '../../src/infrastructure/codecs/CborCodec.ts';
import CborBlobClassifier from './CborBlobClassifier.ts';
import CborFixtureCensus from './CborFixtureCensus.ts';
import FixtureBundleRepository from './FixtureBundleRepository.ts';

const [bundleArgument, baselineCommit] = process.argv.slice(2);
if (bundleArgument === undefined || baselineCommit === undefined) {
  process.stderr.write('usage: generate-cbor-census.ts <bundle> <baseline commit>\n');
  process.exit(2);
}
const repository = FixtureBundleRepository.restore(resolve(bundleArgument));
try {
  const census = CborFixtureCensus.record(
    repository.bundleSha256,
    baselineCommit,
    repository.blobIds(),
    (oid) => repository.read(oid),
    new CborBlobClassifier(defaultCodec, DEFAULT_DECODE_BOUND),
  );
  process.stdout.write(census.format());
} finally {
  repository.dispose();
}
