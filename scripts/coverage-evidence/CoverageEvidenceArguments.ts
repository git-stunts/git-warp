// SPDX-License-Identifier: Apache-2.0

import CoverageArtifactRequest from './CoverageArtifactRequest.ts';

const DECIMAL = /^\d+$/u;
const OPTIONS = Object.freeze(['--head', '--pr']);

/** Reads `--head <sha> [--pr <number>]`; any other argument is refused with `usage`. */
export default function parseCoverageEvidenceArguments(argv: readonly string[], usage: string): CoverageArtifactRequest {
  const values = optionValues(argv, usage);
  const head = values.get('--head');
  if (head === undefined) throw new Error(usage);
  const pullRequest = values.get('--pr');
  if (pullRequest === undefined) return new CoverageArtifactRequest({ head });
  if (!DECIMAL.test(pullRequest)) throw new Error('coverage-artifact: invalid pull request number');
  return new CoverageArtifactRequest({ head, pullRequest: Number(pullRequest) });
}

/** Each `--name value` pair; an unknown, repeated, or valueless option is refused. */
function optionValues(argv: readonly string[], usage: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const [name = '', value] = argv.slice(index, index + 2);
    if (value === undefined || !isNewOption(name, values)) throw new Error(usage);
    values.set(name, value);
  }
  return values;
}

function isNewOption(name: string, values: ReadonlyMap<string, string>): boolean {
  return OPTIONS.includes(name) && !values.has(name);
}
