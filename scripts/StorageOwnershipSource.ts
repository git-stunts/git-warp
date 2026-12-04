import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import ts from 'typescript';

/** One TypeScript file, read and parsed once, that every storage ownership check visits. */
export default class StorageOwnershipSource {
  /** The path relative to the repository root, as violations name it. */
  readonly relativePath: string;
  readonly syntax: ts.SourceFile;

  private constructor(relativePath: string, syntax: ts.SourceFile) {
    this.relativePath = relativePath;
    this.syntax = syntax;
    Object.freeze(this);
  }

  /** Parses `sourceText`, or the file at `path` when no text is given. */
  static parse(repoRoot: string, path: string, sourceText = readFileSync(path, 'utf8')): StorageOwnershipSource {
    const syntax = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    return new StorageOwnershipSource(relative(repoRoot, path), syntax);
  }
}
