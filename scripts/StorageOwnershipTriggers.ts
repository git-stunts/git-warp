import {
  FORBIDDEN_CAS_MANAGEMENT_IDENTIFIERS,
  FORBIDDEN_DOMAIN_STORAGE_IDENTIFIERS,
  FORBIDDEN_STORAGE_MODULES,
  RAW_GIT_OBJECT_WRITE_COMMANDS,
  REMOVED_PRODUCTION_IDENTIFIERS,
  REMOVED_PRODUCTION_SYMBOLS,
} from './storage-ownership-policy.ts';

/** The receiver of the reflection check: `Reflect.get(...)`. */
const REFLECTION_TOKEN = 'Reflect';
/**
 * A backslash starts an escape. An escape in an identifier, a string or a
 * template can spell a policy token that the raw text does not hold.
 */
const ESCAPE_TOKEN = '\\';

/**
 * The tokens that a storage ownership check can report. Every check matches
 * an identifier, a module name, a string, or the `Reflect` receiver, and each
 * of them holds its token in the raw text unless an escape spells it. So text
 * that holds no token and no backslash cannot violate the policy, and the scan
 * does not need to parse it.
 */
export default class StorageOwnershipTriggers {
  private readonly tokens: readonly string[];

  private constructor(tokens: ReadonlySet<string>) {
    this.tokens = Object.freeze([...tokens, ESCAPE_TOKEN]);
    Object.freeze(this);
  }

  /** The tokens of every check that visits the production roots. */
  static production(): StorageOwnershipTriggers {
    return new StorageOwnershipTriggers(new Set([
      ...REMOVED_PRODUCTION_SYMBOLS,
      ...REMOVED_PRODUCTION_IDENTIFIERS,
      ...FORBIDDEN_STORAGE_MODULES,
      ...FORBIDDEN_CAS_MANAGEMENT_IDENTIFIERS,
      ...RAW_GIT_OBJECT_WRITE_COMMANDS,
      REFLECTION_TOKEN,
    ]));
  }

  /** The tokens of the check that visits only the domain storage roots. */
  static domain(): StorageOwnershipTriggers {
    return new StorageOwnershipTriggers(new Set([
      ...FORBIDDEN_DOMAIN_STORAGE_IDENTIFIERS,
      ...FORBIDDEN_STORAGE_MODULES,
    ]));
  }

  /** The tokens of the check that finds a second place that opens plumbing. */
  static plumbing(): StorageOwnershipTriggers {
    return new StorageOwnershipTriggers(FORBIDDEN_STORAGE_MODULES);
  }

  /** Whether `text` can hold a violation, so the scan must parse it. */
  selects(text: string): boolean {
    return this.tokens.some((token) => text.includes(token));
  }
}
