import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import StorageOwnershipSource from './StorageOwnershipSource.ts';
import StorageOwnershipTriggers from './StorageOwnershipTriggers.ts';
import {
  DOMAIN_STORAGE_ROOTS,
  FORBIDDEN_CAS_MANAGEMENT_IDENTIFIERS,
  FORBIDDEN_DOMAIN_STORAGE_IDENTIFIERS,
  FORBIDDEN_STORAGE_MODULES,
  GIT_PLUMBING_OPENER,
  PASSIVE_PLUMBING_EXPORTS,
  PLUMBING_ROOTS,
  PRODUCTION_ENTRYPOINTS,
  PRODUCTION_ROOTS,
  RAW_GIT_OBJECT_WRITE_COMMANDS,
  REMOVED_PRODUCTION_IDENTIFIERS,
  REMOVED_PRODUCTION_SYMBOLS,
  STORAGE_ADAPTER_ROOT,
} from './storage-ownership-policy.ts';

export function productionTypeScriptFiles(repoRoot: string, relativeRoot: string): string[] {
  return walk(resolve(repoRoot, relativeRoot));
}

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(path));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(path);
    }
  }
  return files;
}

export function forbiddenRemovedReferences(
  file: StorageOwnershipSource
): string[] {
  const { syntax: source, relativePath } = file;
  const violations = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      (REMOVED_PRODUCTION_IDENTIFIERS.has(node.text) || REMOVED_PRODUCTION_SYMBOLS.has(node.text))
    ) {
      violations.add(`${relativePath} uses ${node.text}`);
    }
    const moduleName = importedModuleName(node);
    if (moduleName !== null) {
      const removed = [...REMOVED_PRODUCTION_SYMBOLS].find((symbol) => moduleName.includes(symbol));
      if (removed !== undefined) {
        violations.add(`${relativePath} imports ${removed}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...violations];
}

export function forbiddenDomainStorageReferences(
  file: StorageOwnershipSource
): string[] {
  const { syntax: source, relativePath } = file;
  const violations = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && FORBIDDEN_DOMAIN_STORAGE_IDENTIFIERS.has(node.text)) {
      violations.add(`${relativePath} exposes raw storage capability ${node.text}`);
    }
    const moduleName = importedModuleName(node);
    if (moduleName !== null && FORBIDDEN_STORAGE_MODULES.has(moduleName)) {
      violations.add(`${relativePath} imports forbidden storage module ${moduleName}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...violations];
}

/**
 * Places other than `GIT_PLUMBING_OPENER` that can open plumbing, themselves or through git-cas. Such a
 * plumbing would report the exit code 1 for a process that was killed (#1041).
 */
export function forbiddenPlumbingOpenings(
  file: StorageOwnershipSource
): string[] {
  const { syntax: source, relativePath } = file;
  if (relativePath === GIT_PLUMBING_OPENER) {
    return [];
  }
  const violations = new Set<string>();
  const stores = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (importsPlumbingOpener(node)) {
      violations.add(`${relativePath} imports what opens plumbing; use openGitPlumbing`);
    }
    if (ts.isImportDeclaration(node) && importedModuleName(node) === '@git-stunts/git-cas') {
      for (const { local } of importedValues(node)) {
        stores.add(local);
      }
    }
    if (loadsStore(node) || opensStore(node, stores)) {
      violations.add(`${relativePath} lets git-cas open plumbing; give it openGitPlumbing`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...violations];
}

/** Whether a node brings in, or passes on, a value of plumbing that is not known to open nothing. */
function importsPlumbingOpener(node: ts.Node): boolean {
  if (importedModuleName(node) !== '@git-stunts/plumbing') {
    return false;
  }
  if (ts.isImportDeclaration(node)) {
    return importedValues(node).some(({ imported }) => !PASSIVE_PLUMBING_EXPORTS.has(imported));
  }
  return ts.isCallExpression(node) || (ts.isExportDeclaration(node) && !exportsTypesOnly(node));
}

/** `export type { … }`, or `export { type … }` with `type` on each name. `export *` passes on every value. */
function exportsTypesOnly({ isTypeOnly, exportClause }: ts.ExportDeclaration): boolean {
  return isTypeOnly || (exportClause !== undefined && ts.isNamedExports(exportClause) &&
    exportClause.elements.every((element) => element.isTypeOnly));
}

/** The value bindings of an import. The default and the namespace have the names `default` and `*`. */
function importedValues(node: ts.ImportDeclaration): readonly { readonly imported: string; readonly local: string }[] {
  const clause = node.importClause;
  if (clause === undefined || clause.isTypeOnly) {
    return [];
  }
  const values = clause.name === undefined ? [] : [{ imported: 'default', local: clause.name.text }];
  const bindings = clause.namedBindings;
  if (bindings === undefined) {
    return values;
  }
  if (ts.isNamespaceImport(bindings)) {
    return [...values, { imported: '*', local: bindings.name.text }];
  }
  return [...values, ...bindings.elements.filter((element) => !element.isTypeOnly)
    .map((element) => ({ imported: (element.propertyName ?? element.name).text, local: element.name.text }))];
}

/** `import('@git-stunts/git-cas')`. It is refused whole, because the store can then reach `open` by any name. */
function loadsStore(node: ts.Node): boolean {
  return ts.isCallExpression(node) && importedModuleName(node) === '@git-stunts/git-cas';
}

/** `Store.open`, `Store['open']`, or `namespace.default.open`: git-cas opens plumbing itself there. */
function opensStore(node: ts.Node, stores: ReadonlySet<string>): boolean {
  if (!isMemberAccess(node) || memberName(node) !== 'open') {
    return false;
  }
  const owner = isMemberAccess(node.expression) ? node.expression.expression : node.expression;
  return ts.isIdentifier(owner) && stores.has(owner.text);
}

function isMemberAccess(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/** The name in `owner.name` or `owner['name']`, or `null` when the name is computed. */
function memberName(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): string | null {
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }
  return ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
}

export function forbiddenStorageModulePlacement(
  file: StorageOwnershipSource
): string[] {
  const { syntax: source, relativePath } = file;
  if (relativePath.startsWith(STORAGE_ADAPTER_ROOT)) {
    return [];
  }
  const violations = new Set<string>();
  const visit = (node: ts.Node): void => {
    const moduleName = importedModuleName(node);
    if (moduleName !== null && FORBIDDEN_STORAGE_MODULES.has(moduleName)) {
      violations.add(
        `${relativePath} imports ${moduleName} outside the storage adapter composition root`
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...violations];
}

export function forbiddenCasManagementImplementations(
  file: StorageOwnershipSource
): string[] {
  const { syntax: source, relativePath } = file;
  const violations = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && FORBIDDEN_CAS_MANAGEMENT_IDENTIFIERS.has(node.text)) {
      violations.add(`${relativePath} implements forbidden CAS/cache management ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...violations];
}

export function forbiddenRawGitObjectWrites(
  file: StorageOwnershipSource
): string[] {
  const { syntax: source, relativePath } = file;
  const violations = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      rawGitObjectWriteCommand(node.text) !== null
    ) {
      violations.add(
        `${relativePath} invokes raw Git object writer ${rawGitObjectWriteCommand(node.text)}`
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...violations];
}

function rawGitObjectWriteCommand(value: string): string | null {
  for (const command of RAW_GIT_OBJECT_WRITE_COMMANDS) {
    const token = new RegExp(`(?:^|\\s)${command}(?:\\s|$)`);
    if (token.test(value)) {
      return command;
    }
  }
  return null;
}

export function forbiddenPlumbingReflection(
  file: StorageOwnershipSource
): string[] {
  const { syntax: source, relativePath } = file;
  const violations = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (isReflectGet(node)) {
      const receiver = node.arguments[0];
      if (receiver !== undefined && receiver.getText(source).toLowerCase().includes('plumbing')) {
        violations.add(`${relativePath} reflects over Git plumbing`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...violations];
}

export function findStorageOwnershipViolations(repoRoot: string): string[] {
  // The scan reads each file once and parses only the files whose text can
  // hold a violation (`StorageOwnershipTriggers`); the domain roots lie inside
  // the production roots, so a file is parsed at most once.
  const texts = new Map<string, string>();
  const parsed = new Map<string, StorageOwnershipSource>();
  const read = (path: string): string => {
    const known = texts.get(path);
    if (known !== undefined) {
      return known;
    }
    const text = readFileSync(path, 'utf8');
    texts.set(path, text);
    return text;
  };
  const parse = (path: string): StorageOwnershipSource => {
    const known = parsed.get(path);
    if (known !== undefined) {
      return known;
    }
    const file = StorageOwnershipSource.parse(repoRoot, path, read(path));
    parsed.set(path, file);
    return file;
  };
  const production = StorageOwnershipTriggers.production();
  const domain = StorageOwnershipTriggers.domain();
  const productionFiles = [
    ...PRODUCTION_ROOTS.flatMap((root) => productionTypeScriptFiles(repoRoot, root)),
    ...PRODUCTION_ENTRYPOINTS.map((path) => resolve(repoRoot, path)),
  ].filter((path) => production.selects(read(path))).map(parse);
  const domainFiles = DOMAIN_STORAGE_ROOTS.flatMap((root) =>
    productionTypeScriptFiles(repoRoot, root)
  ).filter((path) => domain.selects(read(path))).map(parse);
  const opening = StorageOwnershipTriggers.plumbing();
  const openingFiles = [
    ...PLUMBING_ROOTS.flatMap((root) => productionTypeScriptFiles(repoRoot, root)),
    ...PRODUCTION_ENTRYPOINTS.map((path) => resolve(repoRoot, path)),
  ].filter((path) => opening.selects(read(path))).map(parse);
  return [
    ...new Set([
      ...openingFiles.flatMap(forbiddenPlumbingOpenings),
      ...productionFiles.flatMap(forbiddenRemovedReferences),
      ...productionFiles.flatMap(forbiddenStorageModulePlacement),
      ...productionFiles.flatMap(forbiddenCasManagementImplementations),
      ...productionFiles.flatMap(forbiddenRawGitObjectWrites),
      ...productionFiles.flatMap(forbiddenPlumbingReflection),
      ...domainFiles.flatMap(forbiddenDomainStorageReferences),
    ]),
  ].sort();
}

function importedModuleName(node: ts.Node): string | null {
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    return node.moduleSpecifier.text;
  }
  if (
    ts.isImportTypeNode(node) &&
    ts.isLiteralTypeNode(node.argument) &&
    ts.isStringLiteral(node.argument.literal)
  ) {
    return node.argument.literal.text;
  }
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const argument = node.arguments[0];
    return argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : null;
  }
  return null;
}

function isReflectGet(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'Reflect' &&
    node.expression.name.text === 'get'
  );
}

function runCli(repoRoot: string): number {
  const violations = findStorageOwnershipViolations(repoRoot);
  if (violations.length === 0) {
    console.log(
      'Storage ownership boundary passed: git-cas owns CAS objects, caches, and page residency.'
    );
    return 0;
  }
  for (const violation of violations) {
    console.error(`::error::${violation}`);
  }
  return 1;
}

const entryPoint = process.argv[1];
if (entryPoint !== undefined && import.meta.url === pathToFileURL(resolve(entryPoint)).href) {
  process.exitCode = runCli(resolve(import.meta.dirname, '..'));
}
