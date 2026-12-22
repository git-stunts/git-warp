// Prints the CBOR census of one fixture bundle. Run it in Docker on the
// baseline commit and pass that commit's id:
//
//   bash scripts/run-in-docker.sh node scripts/cbor-census/generate-cbor-census.ts \
//     fixtures/v19/pre-worldline/v19-pre-worldline.bundle <baseline commit> \
//     > fixtures/v19/pre-worldline/cbor-census.txt
import process from 'node:process';

import runCborCensusCommand from './CborCensusCommand.ts';

const result = runCborCensusCommand(process.argv.slice(2));
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.exitCode;
