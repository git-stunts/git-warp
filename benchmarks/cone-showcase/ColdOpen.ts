// Cold open: a fresh Node process opens the Warp and reads one document's margins.
// Usage: node ColdOpen.ts <repository> <document-id>
// Prints the complete framed actual-membership transport after Warp closes.
import '../../scripts/RequireDockerTests.ts';
import process from 'node:process';

import { formatColdOpenResult } from './ColdOpenResultParser.ts';
import { openWarp } from './ScaleRun.ts';
import MarginReader from './MarginReader.ts';
import type { MarginsRead } from './Margins.ts';

const [repository, documentId] = process.argv.slice(2);
if (repository === undefined || documentId === undefined) {
  process.stderr.write('Usage: node ColdOpen.ts <repository> <document-id>\n');
  process.exit(2);
}
const warp = await openWarp(repository);
let margins: MarginsRead;
try {
  margins = await new MarginReader(warp).margins(documentId);
} finally {
  await warp.close();
}
process.stdout.write(formatColdOpenResult(documentId, margins));
