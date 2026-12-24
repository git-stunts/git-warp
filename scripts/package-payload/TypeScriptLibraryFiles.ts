import { basename, dirname, resolve } from 'node:path';
import ts from 'typescript';

/** `lib.d.ts` and every `lib.<name>.d.ts` file that TypeScript ships. */
const LIBRARY_FILE_NAME = /^lib(?:\.[\w-]+)*\.d\.ts$/u;

/**
 * TypeScript's own library files: the `lib*.d.ts` files in the compiler's
 * library directory. A `no-default-lib` directive does not make a file one of
 * them, and neither does a place in that directory alone: `typescript.d.ts`
 * and `tsserverlibrary.d.ts` are compiler API declarations, not the library.
 */
export default class TypeScriptLibraryFiles {
  private readonly directory: string;

  constructor(options: ts.CompilerOptions) {
    this.directory = resolve(dirname(ts.getDefaultLibFilePath(options)));
    Object.freeze(this);
  }

  contains(source: ts.SourceFile): boolean {
    return resolve(dirname(source.fileName)) === this.directory
      && LIBRARY_FILE_NAME.test(basename(source.fileName));
  }
}
