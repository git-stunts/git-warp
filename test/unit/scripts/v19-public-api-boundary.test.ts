import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = new URL('../../../', import.meta.url);

const ROOT_VALUE_EXPORTS = [
  'BudgetExhaustedObservationReceipt',
  'CancelledObservationReceipt',
  'CompleteCoverage',
  'CompletedObservationReceipt',
  'ContinuedCoverage',
  'Coordinate',
  'EdgeLabelFilter',
  'EntityAdmission',
  'FoldReading',
  'StructuralObserver',
  'FailedObservationReceipt',
  'GitStorage',
  'GrantLimitedContinuedCoverage',
  'GraphReference',
  'IndeterminateWriteReceipt',
  'LiveGraphReference',
  'LoggerPort',
  'ObserverIdentity',
  'Optic',
  'OpticContentReading',
  'OpticEdgeReading',
  'OpticReading',
  'OpticReceipt',
  'OwnedGraphReference',
  'PageSize',
  'PageSizeContinuedCoverage',
  'Purpose',
  'ReadBudget',
  'ReferenceSlotPlurality',
  'RefusedObservationReceipt',
  'ReplicaIdentity',
  'RetainedWriteReceipt',
  'RetentionStoreOpenError',
  'Runtime',
  'TraversalAperture',
  'TraversalDirection',
  'UnpublishedWriteReceipt',
  'UnretainedWriteReceipt',
  'Warp',
  'WarpAccessDenied',
  'WarpAccessPort',
  'WarpAddress',
  'WarpObstructionError',
  'WarpReadGrant',
  'WarpTraversalReadGrant',
  'WarpWriteGrant',
  'WriteHistoryCorruptError',
  'WriteHistoryUnavailableError',
] as const;

const ROOT_TYPE_EXPORTS = [
  'AuthoredWarp',
  'CanonicalIntentDescriptor',
  'ContentMetadataInput',
  'Evidence',
  'EvidenceHandle',
  'EdgeSelection',
  'EdgeSelectionCriteria',
  'EntityAdmissionInitialProperties',
  'EntityAdmissionInventoryCertificate',
  'EntityAdmissionOccurrenceReference',
  'EntityAdmissionOrdering',
  'EntityAdmissionOriginReading',
  'EntityAdmissionRepresentationReference',
  'Intent',
  'Lane',
  'LogFields',
  'NodeSelection',
  'NodeSelectionCriteria',
  'LogFieldValue',
  'Observation',
  'ObservationStatus',
  'Observer',
  'ObserverCardinality',
  'Reading',
  'ReadingCoordinate',
  'ReadingValue',
  'Receipt',
  'RepairHint',
  'RuntimeOpenOptions',
  'StagedContent',
  'ContentAttachment',
  'ContentOwnerDescriptor',
  'SupportReport',
  'ObservedStrand',
  'ObservedWarp',
  'Strand',
  'OpticAnswer',
  'OpticObservation',
  'OpticQuery',
  'OpticReceiptStatus',
  'PageContinuation',
  'PublicationStatus',
  'ReadAccounting',
  'TraversalBounds',
  'UnsetMarker',
  'WarpLocalOptions',
  'WarpOpenOptions',
  'WarpReadRequest',
  'WarpWriteBudget',
  'WarpWriteRequest',
  'WriteAdmission',
  'WriteAdmissionKind',
  'WriteOccurrence',
  'WritePublication',
  'WriteRace',
  'Tick',
  'WitnessReference',
  'WitnessTrace',
  'WriteIntentInput',
  'WriteReceipt',
] as const;

type ModuleSurface = {
  readonly starExports: readonly string[];
  readonly typeExports: readonly string[];
  readonly valueExports: readonly string[];
};

function moduleSurface(relativePath = 'index.ts', source?: string): ModuleSurface {
  const sourceFile =
    source === undefined ? sourceFileFor(relativePath) : parseSourceFile(relativePath, source);
  const starExports: string[] = [];
  const typeExports: string[] = [];
  const valueExports: string[] = [];

  for (const statement of sourceFile.statements) {
    if (!ts.isExportDeclaration(statement)) {
      collectExportedDeclaration(statement, typeExports, valueExports);
      continue;
    }
    if (statement.exportClause === undefined) {
      starExports.push(statement.moduleSpecifier?.getText(sourceFile) ?? '<local>');
      continue;
    }
    if (ts.isNamespaceExport(statement.exportClause)) {
      starExports.push(statement.moduleSpecifier?.getText(sourceFile) ?? '<local>');
      continue;
    }
    if (!ts.isNamedExports(statement.exportClause)) {
      continue;
    }
    for (const element of statement.exportClause.elements) {
      const target = statement.isTypeOnly || element.isTypeOnly ? typeExports : valueExports;
      target.push(element.name.text);
    }
  }

  return {
    starExports: sorted(starExports),
    typeExports: sorted(typeExports),
    valueExports: sorted(valueExports),
  };
}

function sourceFileFor(relativePath: string): ts.SourceFile {
  const source = readFileSync(new URL(relativePath, REPO_ROOT), 'utf8');
  return parseSourceFile(relativePath, source);
}

function parseSourceFile(relativePath: string, source: string): ts.SourceFile {
  return ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function importedModules(relativePath: string): readonly string[] {
  return sourceFileFor(relativePath).statements.flatMap((statement) =>
    ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier.text]
      : []
  );
}

function exportedFunctionCalls(
  relativePath: string,
  functionName: string,
  calledIdentifier: string
): boolean {
  const declaration = sourceFileFor(relativePath).statements.find(
    (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === functionName
  );
  if (declaration === undefined) {
    return false;
  }
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      found ||= node.expression.text === calledIdentifier;
    }
    if (!found) {
      ts.forEachChild(node, visit);
    }
  };
  visit(declaration);
  return found;
}

function collectExportedDeclaration(
  statement: ts.Statement,
  typeExports: string[],
  valueExports: string[]
): void {
  if (!hasExportModifier(statement)) {
    return;
  }
  if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
    typeExports.push(statement.name.text);
    return;
  }
  if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement)) &&
    statement.name !== undefined
  ) {
    valueExports.push(statement.name.text);
    return;
  }
  if (ts.isVariableStatement(statement)) {
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) {
        valueExports.push(declaration.name.text);
      }
    }
  }
}

function hasExportModifier(statement: ts.Statement): boolean {
  return (
    ts.canHaveModifiers(statement) &&
    ts
      .getModifiers(statement)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true
  );
}

function packageExportNames(relativePath: string): string[] {
  const value: unknown = JSON.parse(readFileSync(new URL(relativePath, REPO_ROOT), 'utf8'));
  if (!isRecord(value) || !isRecord(value['exports'])) {
    throw new Error(`${relativePath} must contain an exports object`);
  }
  return sorted(Object.keys(value['exports']));
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort();
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

describe('v19 public API boundary', () => {
  it('exports exactly the listed application values from the package root', () => {
    const surface = moduleSurface();
    expect(surface.starExports).toEqual([]);
    expect(surface.valueExports).toEqual(sorted(ROOT_VALUE_EXPORTS));
  });

  it('classifies namespace re-exports as forbidden star exports', () => {
    const surface = moduleSurface('namespace-export.ts', "export * as graph from './graph.ts';");

    expect(surface.starExports).toEqual(["'./graph.ts'"]);
  });

  it('locks the package-root companion types to an explicit contract', () => {
    expect(moduleSurface().typeExports).toEqual(sorted(ROOT_TYPE_EXPORTS));
  });

  it('keeps the advanced subpath limited to bounded reads and SDK construction', () => {
    const surface = moduleSurface('advanced.ts');
    expect(surface.starExports).toEqual([]);
    expect(surface.valueExports).toEqual(
      sorted([
        'Coordinate',
        'Optic',
        'captureCoordinate',
        'createEntityAdmissionInventoryObserver',
        'createNodeContentObserver',
        'createEdgeContentObserver',
        'createManyObserver',
        'createObserver',
        'intent',
        'reading',
        'requireEntityAdmissionInventoryCertificate',
      ])
    );
    expect(surface.typeExports).toEqual(
      sorted([
        'NeighborhoodOpticCompleteness',
        'NeighborhoodOpticEdge',
        'NeighborhoodOpticReadDirection',
        'NeighborhoodOpticReadOptions',
        'ReadIdentityFrontierEntry',
        'ReadIdentityIndexShard',
        'ReadIdentityOptions',
        'ReadIdentityTailWitness',
        'WarpWorldlineCoordinateFrontierEntry',
        'Witness',
      ])
    );
  });

  it('keeps diagnostics usable from public receipt handles', () => {
    const surface = moduleSurface('diagnostics.ts');
    expect(surface.starExports).toEqual([]);
    expect(surface.valueExports).toEqual(['inspectReceipt']);
    expect(surface.typeExports).toEqual(
      sorted(['ReceiptInspection', 'ReceiptSubstrateInspection'])
    );
  });

  it('keeps charts limited to bounded derived observers', () => {
    const surface = moduleSurface('charts.ts');
    expect(surface.starExports).toEqual([]);
    expect(surface.valueExports).toEqual(
      sorted(['GraphNeighborhoodChart', 'GraphNeighborhoodEdge', 'graph'])
    );
    expect(surface.typeExports).toEqual(
      sorted([
        'GraphChartObservers',
        'GraphNeighborhoodChartOptions',
        'GraphNeighborhoodEdgeOptions',
        'GraphNeighborhoodOptions',
      ])
    );
  });

  it('keeps testing limited to the Runtime harness and the composition override', () => {
    const surface = moduleSurface('testing.ts');
    expect(surface.starExports).toEqual([]);
    expect(surface.valueExports).toEqual(
      sorted(['createRuntimeHarness', 'createRuntimeHarnessWithHost', 'overrideWarpComposition'])
    );
    expect(surface.typeExports).toEqual(
      sorted(['RuntimeHarness', 'RuntimeHarnessHost', 'RuntimeHarnessOptions', 'WarpCompositionOverrideOptions'])
    );
  });

  it('publishes only the supported v19 subpaths', () => {
    expect(packageExportNames('package.json')).toEqual([
      '.',
      './advanced',
      './charts',
      './diagnostics',
      './package.json',
      './testing',
    ]);
    expect(packageExportNames('jsr.json')).toEqual([
      '.',
      './advanced',
      './charts',
      './diagnostics',
      './testing',
    ]);
  });

  it('owns production composition without installing ambient ports', () => {
    const defaultsModule = './RuntimeHostNodeDefaults.ts';
    expect(importedModules('index.ts')).not.toContain(defaultsModule);
    expect(importedModules('src/application/Runtime.ts')).toEqual(
      expect.arrayContaining(['./GitStorage.ts', './openWarp.ts'])
    );
    expect(importedModules('src/application/openWarp.ts')).toContain(defaultsModule);
    expect(
      exportedFunctionCalls(
        'src/application/openWarp.ts',
        'openWarp',
        'getDefaultRuntimeHostNodePorts'
      )
    ).toBe(true);
    expect(
      exportedFunctionCalls(
        'src/application/openWarp.ts',
        'openWarp',
        'installDefaultRuntimeHostNodePorts'
      )
    ).toBe(false);
  });
});
