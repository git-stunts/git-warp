import type ErrorCodeConstant from './ErrorCodeConstant.ts';
import type ErrorCodeLiteral from './ErrorCodeLiteral.ts';
import type ErrorCodePolicy from './ErrorCodePolicy.ts';
import type ErrorCodeSourceScan from './ErrorCodeSourceScan.ts';

/** Every error code literal and owner constant in `src/`, checked against the adoption policy (#265). */
export default class ErrorCodeCensus {
  readonly literals: readonly ErrorCodeLiteral[];
  readonly constants: readonly ErrorCodeConstant[];
  readonly values: ReadonlySet<string>;

  constructor(scans: readonly ErrorCodeSourceScan[]) {
    this.literals = Object.freeze(scans.flatMap((scan) => scan.literals));
    this.constants = Object.freeze(scans.flatMap((scan) => scan.constants));
    this.values = new Set(scans.flatMap((scan) => scan.values));
    Object.freeze(this);
  }

  /** The lexical census: every `E_` code value in `src/` tokens, sorted. The pinned list must equal it. */
  pinnedValues(): readonly string[] {
    return sorted(this.values);
  }

  /** Codes that `src/` still passes as literals, sorted. */
  literalCodes(): readonly string[] {
    return sorted(new Set(this.literals.map(({ code }) => code)));
  }

  /**
   * Each literal code with the error classes that throw it, as `CODE<TAB>A,B`
   * (`?` when the code is passed to some other call). A family adopts the codes
   * that only its class throws.
   */
  throwerLines(): readonly string[] {
    const throwers = new Map<string, Set<string>>();
    for (const { code, thrower } of this.literals) {
      throwers.set(code, (throwers.get(code) ?? new Set<string>()).add(thrower === '' ? '?' : thrower));
    }
    // A tab sorts before every code character, so sorting the lines sorts them by code.
    return sorted(new Set([...throwers].map(([code, names]) => `${code}\t${sorted(names).join(',')}`)));
  }

  /** Every way the source breaks the policy; empty when it holds. */
  violations(policy: ErrorCodePolicy): readonly string[] {
    return Object.freeze([
      ...this.#unpendingLiterals(policy),
      ...this.#stalePending(policy),
      ...this.#sharedOwners(),
      ...this.#valueDrift(policy),
    ]);
  }

  #unpendingLiterals(policy: ErrorCodePolicy): string[] {
    const owners = this.#owners();
    return this.literals.filter(({ code }) => !policy.pending.has(code)).map((literal) => {
      const owner = owners.get(literal.code)?.[0];
      return owner === undefined
        ? `${literal.where()}: code ${literal.code} is a literal and has no owner constant; add one on its error class or family code class`
        : `${literal.where()}: code ${literal.code} is a literal; use ${owner.owner}.${owner.name}`;
    });
  }

  #stalePending(policy: ErrorCodePolicy): string[] {
    const literal = new Set(this.literals.map(({ code }) => code));
    const owned = new Set(this.constants.map(({ code }) => code));
    return sorted(policy.pending).flatMap((code) => [
      ...(literal.has(code) ? [] : [`pending code ${code} has no literal site; delete it from the pending list`]),
      ...(owned.has(code) ? [`pending code ${code} has an owner constant; adopt its literal sites and delete it from the pending list`] : []),
    ]);
  }

  #sharedOwners(): string[] {
    return [...this.#owners()].filter(([, owners]) => owners.length > 1).map(([code, owners]) =>
      `code ${code} has ${String(owners.length)} owners: ${owners.map(({ owner, name }) => `${owner}.${name}`).join(', ')}`);
  }

  #valueDrift(policy: ErrorCodePolicy): string[] {
    return [
      ...sorted(this.values).filter((code) => !policy.pinned.has(code)).map((code) => `value ${code} is in src/ but not pinned; codes keep their values (#265)`),
      ...sorted(policy.pinned).filter((code) => !this.values.has(code)).map((code) => `pinned value ${code} is no longer in src/; retire it on purpose in the retirement list`),
    ];
  }

  #owners(): Map<string, ErrorCodeConstant[]> {
    const owners = new Map<string, ErrorCodeConstant[]>();
    for (const constant of this.constants) {
      owners.set(constant.code, [...(owners.get(constant.code) ?? []), constant]);
    }
    return owners;
  }
}

/** The default string sort compares UTF-16 code units, so the lists do not depend on the host locale. */
function sorted(codes: ReadonlySet<string>): readonly string[] {
  return Object.freeze([...codes].sort());
}
