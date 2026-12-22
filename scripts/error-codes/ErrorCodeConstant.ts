/** An error code owned as a frozen static constant of an error class or a per-family code class (#265). */
export default class ErrorCodeConstant {
  readonly file: string;
  readonly owner: string;
  readonly name: string;
  readonly code: string;

  constructor(fields: { readonly file: string; readonly owner: string; readonly name: string; readonly code: string }) {
    this.file = fields.file;
    this.owner = fields.owner;
    this.name = fields.name;
    this.code = fields.code;
    Object.freeze(this);
  }
}
