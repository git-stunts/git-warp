/** One place in source that passes an error code as a string literal instead of an owner constant (#265). */
export default class ErrorCodeLiteral {
  readonly file: string;
  readonly line: number;
  readonly code: string;
  /** The error class that throws it: the constructed class, or the class whose `super` call passes it; empty when unknown. */
  readonly thrower: string;

  constructor(fields: { readonly file: string; readonly line: number; readonly code: string; readonly thrower: string }) {
    this.file = fields.file;
    this.line = fields.line;
    this.code = fields.code;
    this.thrower = fields.thrower;
    Object.freeze(this);
  }

  where(): string {
    return `${this.file}:${String(this.line)}`;
  }
}
