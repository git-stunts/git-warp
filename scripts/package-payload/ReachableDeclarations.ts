import ts from 'typescript';
import PackagePayloadError from './PackagePayloadError.ts';

/** One name that an import or re-export statement binds. */
export type BoundName = ts.ImportClause | ts.ImportSpecifier | ts.ExportSpecifier;

/**
 * The declarations that a consumer can reach by name or by type from the public
 * entrypoints: each exported name, each declaration that the text of a reached
 * declaration or a link in its doc blocks names, and each import or re-export on the way. The emitted
 * declaration of a private member has no type, so it reaches nothing.
 */
export default class ReachableDeclarations {
  private readonly checker: ts.TypeChecker;
  private readonly files: ReadonlySet<ts.SourceFile>;
  private readonly symbols = new Set<ts.Symbol>();
  private readonly statements = new Set<ts.Node>();
  private readonly names = new Set<ts.Node>();

  /** Reaches from `roots`; a declaration outside `files` belongs to a dependency and is not followed. */
  constructor(checker: ts.TypeChecker, roots: readonly ts.SourceFile[], files: readonly ts.SourceFile[]) {
    this.checker = checker;
    this.files = new Set(files);
    for (const root of roots) {
      this.exportsOf(root).forEach((symbol) => this.symbols.add(symbol));
    }
    // A Set visits the members that are added while the loop runs.
    for (const symbol of this.symbols) {
      this.packageDeclarations(symbol).forEach((declaration) => this.reach(declaration));
    }
    Object.freeze(this);
  }

  hasStatement(statement: ts.Statement): boolean {
    return this.statements.has(statement);
  }

  hasName(name: BoundName): boolean {
    return this.names.has(name);
  }

  private packageDeclarations(symbol: ts.Symbol): ts.Declaration[] {
    return (symbol.declarations ?? []).filter((declaration) => this.files.has(declaration.getSourceFile()));
  }

  private reach(declaration: ts.Declaration): void {
    if (isBoundName(declaration)) {
      this.names.add(declaration);
      this.follow(this.targetOf(declaration));
      return;
    }
    const statement = enclosingStatement(declaration);
    if (!this.statements.has(statement)) {
      this.statements.add(statement);
      this.followNames(statement);
    }
  }

  private follow(symbol: ts.Symbol | undefined): void {
    if (symbol !== undefined) {
      this.symbols.add(symbol);
    }
  }

  private followNames(node: ts.Node): void {
    if (ts.isImportTypeNode(node)) {
      throw new PackagePayloadError('an import type in a public declaration is not supported; refusing to prune');
    }
    if (ts.isIdentifier(node)) {
      this.follow(this.checker.getSymbolAtLocation(node));
    }
    ts.forEachChild(node, (child) => { this.followNames(child); });
    ts.getJSDocCommentsAndTags(node).forEach((doc) => { this.followLinks(doc); });
  }

  /** An editor shows a `{@link Name}` as a link only when the package declares the name. */
  private followLinks(node: ts.Node): void {
    if (ts.isJSDocLink(node) && node.name !== undefined) {
      this.followNames(node.name);
    }
    ts.forEachChild(node, (child) => { this.followLinks(child); });
  }

  /** The symbol that a bound name stands for, one step along its chain of re-exports. */
  private targetOf(name: BoundName): ts.Symbol | undefined {
    const specifier = moduleSpecifierOf(name);
    if (specifier === undefined) {
      return ts.isExportSpecifier(name) ? this.checker.getExportSpecifierLocalTargetSymbol(name) : undefined;
    }
    const exported = ts.isImportClause(name) ? 'default' : (name.propertyName ?? name.name).text;
    return this.exportsOf(specifier).find((symbol) => symbol.name === exported);
  }

  private exportsOf(module: ts.Node): ts.Symbol[] {
    const symbol = this.checker.getSymbolAtLocation(module);
    return symbol === undefined ? [] : this.checker.getExportsOfModule(symbol);
  }
}

function isBoundName(node: ts.Node): node is BoundName {
  if (ts.isNamespaceImport(node) || ts.isNamespaceExport(node)) {
    throw new PackagePayloadError('a namespace import in a public declaration is not supported; refusing to prune');
  }
  return ts.isImportClause(node) || ts.isImportSpecifier(node) || ts.isExportSpecifier(node);
}

function moduleSpecifierOf(name: BoundName): ts.Expression | undefined {
  if (ts.isImportClause(name)) {
    return name.parent.moduleSpecifier;
  }
  return ts.isImportSpecifier(name) ? name.parent.parent.parent.moduleSpecifier : name.parent.parent.moduleSpecifier;
}

function enclosingStatement(declaration: ts.Declaration): ts.Node {
  let node: ts.Node = declaration;
  while (!ts.isSourceFile(node.parent)) {
    node = node.parent;
  }
  return node;
}
