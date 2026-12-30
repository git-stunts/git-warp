import { describe, expect, it } from 'vitest';
import {
  findSourceVersionNameViolations,
  SOURCE_VERSION_NAME_EXCEPTIONS,
} from '../../../scripts/source-version-name-policy.ts';

describe('source version-name policy', () => {
  it('rejects versioned active source identifiers', () => {
    const violations = findSourceVersionNameViolations([
      {
        path: 'src/domain/services/Example.ts',
        source: 'export function reduceV5(): void {}',
      },
    ]);

    expect(violations).toEqual([
      {
        path: 'src/domain/services/Example.ts',
        line: 1,
        token: 'reduceV5',
        source: 'export function reduceV5(): void {}',
      },
    ]);
  });

  it('rejects versioned source paths', () => {
    const violations = findSourceVersionNameViolations([
      {
        path: 'src/domain/services/ExampleV5.ts',
        source: 'export function reducePatches(): void {}',
      },
    ]);

    expect(violations).toEqual([
      {
        path: 'src/domain/services/ExampleV5.ts',
        line: 0,
        token: 'src/domain/services/ExampleV5.ts',
        source: 'versioned source path',
      },
    ]);
  });

  it('allows named immutable wire token exceptions', () => {
    const violations = findSourceVersionNameViolations([
      {
        path: 'src/domain/trust/canonical.ts',
        source: "const TRUST_RECORD_ID_DOMAIN = 'git-warp:trust-record:v1\\0';",
      },
      {
        path: 'src/infrastructure/adapters/BunHttpAdapter.ts',
        source: "const family = host.includes(':') ? 'IPv6' : 'IPv4';",
      },
      {
        path: 'src/ports/CommitMessageCodecPort.ts',
        source: "const schema = 'git-cas-asset-patch-v1';",
      },
    ]);

    expect(violations).toEqual([]);
  });

  it('allows the Optic read question wire names, and no other dotted question name', () => {
    const violations = findSourceVersionNameViolations([
      { path: 'src/domain/api/NodeQuestion.ts', source: "const NODE_PRESENCE_QUESTION = 'node.presence/v1';" },
      { path: 'src/domain/api/EdgeQuestion.ts', source: "const EDGE_PRESENCE_QUESTION = 'edge.presence/v1';" },
      { path: 'src/domain/api/EdgesAroundQuestion.ts', source: "const EDGES_AROUND_QUESTION = 'node.edges-around/v1';" },
      { path: 'src/domain/api/TraversalQuestion.ts', source: "const TRAVERSAL_QUESTION = 'node.traverse/v1';" },
      { path: 'src/domain/api/NodeSelectionQuestion.ts', source: "static readonly NAME = 'node.selection/v1';" },
      { path: 'src/domain/api/EdgeSelectionQuestion.ts', source: "static readonly NAME = 'edge.selection/v1';" },
      { path: 'src/domain/api/Example.ts', source: "const QUESTION = 'edge.property/v1';" },
    ]);

    expect(violations.map((violation) => violation.token)).toEqual(['v1']);
    expect(violations[0]?.path).toBe('src/domain/api/Example.ts');
  });

  it('documents every exception with a reason', () => {
    const missingReasons = SOURCE_VERSION_NAME_EXCEPTIONS
      .filter((exception) => exception.reason.length === 0)
      .map((exception) => exception.name);

    expect(missingReasons).toEqual([]);
  });
});
