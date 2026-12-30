import ts from 'typescript';
import PackagePayloadError from './PackagePayloadError.ts';
import type { BoundName } from './ReachableDeclarations.ts';
import type ReachableDeclarations from './ReachableDeclarations.ts';

/**
 * The text of a private declaration file with only what a consumer reaches.
 * It drops each unreached statement and bound name, and each doc block that no
 * editor shows: one on an import or re-export, and one that another doc block
 * follows (a file header). Every other byte stays as the compiler emitted it.
 */
export default class ReachableDeclarationText {
  private readonly source: ts.SourceFile;
  private readonly reachable: ReachableDeclarations;

  constructor(source: ts.SourceFile, reachable: ReachableDeclarations) {
    this.source = source;
    this.reachable = reachable;
    Object.freeze(this);
  }

  toString(): string {
    let text = '';
    let position = 0;
    for (const statement of this.source.statements) {
      const docs = this.docBlocks(statement);
      const start = statement.getStart(this.source);
      text += this.source.text.slice(position, docs[0]?.pos ?? start);
      const kept = this.statementText(statement);
      text += kept === '' ? '' : `${this.shownDoc(statement, docs)}${kept}\n`;
      position = this.afterLine(statement.end);
    }
    return text + this.source.text.slice(position);
  }

  private docBlocks(statement: ts.Statement): ts.CommentRange[] {
    return (ts.getLeadingCommentRanges(this.source.text, statement.pos) ?? [])
      .filter((range) => this.source.text.startsWith('/**', range.pos));
  }

  private shownDoc(statement: ts.Statement, docs: readonly ts.CommentRange[]): string {
    const shown = isModuleLink(statement) ? undefined : docs.at(-1);
    return shown === undefined ? '' : `${this.source.text.slice(shown.pos, shown.end)}\n`;
  }

  private afterLine(end: number): number {
    return this.source.text.startsWith('\n', end) ? end + 1 : end;
  }

  private statementText(statement: ts.Statement): string {
    if (ts.isImportDeclaration(statement)) {
      return this.importText(statement);
    }
    if (ts.isExportDeclaration(statement)) {
      return this.exportText(statement);
    }
    refuseAugmentation(statement);
    return this.reachable.hasStatement(statement) ? statement.getText(this.source) : '';
  }

  private importText(statement: ts.ImportDeclaration): string {
    const clause = statement.importClause;
    if (clause === undefined) {
      return statement.getText(this.source);
    }
    const named = this.namedText(importSpecifiers(clause));
    const names = [this.defaultText(clause), named].filter((name) => name !== '');
    const keyword = clause.isTypeOnly ? 'import type' : 'import';
    return names.length === 0 ? '' : `${keyword} ${names.join(', ')} from ${statement.moduleSpecifier.getText(this.source)};`;
  }

  private defaultText(clause: ts.ImportClause): string {
    return clause.name !== undefined && this.reachable.hasName(clause) ? clause.name.text : '';
  }

  private exportText(statement: ts.ExportDeclaration): string {
    const elements = exportSpecifiers(statement);
    if (elements.length === 0) {
      return statement.getText(this.source);
    }
    const named = this.namedText(elements);
    const keyword = statement.isTypeOnly ? 'export type' : 'export';
    return named === '' ? '' : `${keyword} ${named}${this.fromText(statement)};`;
  }

  private fromText(statement: ts.ExportDeclaration): string {
    return statement.moduleSpecifier === undefined ? '' : ` from ${statement.moduleSpecifier.getText(this.source)}`;
  }

  private namedText(names: readonly BoundName[]): string {
    const kept = names.filter((name) => this.reachable.hasName(name)).map((name) => name.getText(this.source));
    return kept.length === 0 ? '' : `{ ${kept.join(', ')} }`;
  }
}

function importSpecifiers(clause: ts.ImportClause): readonly ts.ImportSpecifier[] {
  const bindings = clause.namedBindings;
  return bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : [];
}

function exportSpecifiers(statement: ts.ExportDeclaration): readonly ts.ExportSpecifier[] {
  const clause = statement.exportClause;
  if (clause === undefined || !ts.isNamedExports(clause)) {
    throw new PackagePayloadError('a star export in a public declaration is not supported; refusing to prune');
  }
  return clause.elements;
}

/** An augmentation changes types that are declared elsewhere, so no reached name leads to it. */
function refuseAugmentation(statement: ts.Statement): void {
  if (ts.isModuleDeclaration(statement) && ((statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0 || ts.isStringLiteral(statement.name))) {
    throw new PackagePayloadError('a global or module augmentation in a public declaration is not supported; refusing to prune');
  }
}

function isModuleLink(statement: ts.Statement): boolean {
  return ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement);
}
