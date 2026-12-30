import WarpError from '../errors/WarpError.ts';

export type RuntimeHostPortContractFields<TPort extends object> = {
  /** The open-option name of the port. */
  readonly port: string;
  readonly code: string;
  /** Diagnostic for an absent port. */
  readonly absent: string;
  readonly methods: readonly (keyof TPort & string)[];
};

/** What the runtime boundary requires of one injected port before the runtime uses it. */
export default class RuntimeHostPortContract<TPort extends object> {
  readonly #fields: RuntimeHostPortContractFields<TPort>;

  constructor(fields: RuntimeHostPortContractFields<TPort>) {
    this.#fields = Object.freeze({ ...fields, methods: Object.freeze([...fields.methods]) });
    Object.freeze(this);
  }

  /** Returns the port, or refuses one that is absent or does not implement every method. */
  require(candidate: TPort | null | undefined): TPort {
    const { port, code, absent, methods } = this.#fields;
    if (candidate === null || candidate === undefined) {
      throw new WarpError(absent, code, { context: { port } });
    }
    const missing = methods.filter((method) => typeof candidate[method] !== 'function');
    if (missing.length > 0) {
      throw new WarpError(
        `${port} is malformed at the runtime boundary: it does not implement ${missing.join(', ')}`,
        code,
        { context: { port, missing } },
      );
    }
    return candidate;
  }
}
