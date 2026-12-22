/** One place in source that passes an error code as a string literal instead of an owner constant (#265). */
export default class ErrorCodeLiteral {
  readonly file: string;
  readonly line: number;
  readonly code: string;

  constructor(file: string, line: number, code: string) {
    this.file = file;
    this.line = line;
    this.code = code;
    Object.freeze(this);
  }

  where(): string {
    return `${this.file}:${String(this.line)}`;
  }
}
