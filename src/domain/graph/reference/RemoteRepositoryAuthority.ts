import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import ResolverAuthority from './ResolverAuthority.ts';

/** Printable ASCII without spaces: a remote name or a repository URL. */
const LOCATOR_PATTERN = /^[\x21-\x7e]+$/u;

/**
 * Another repository, named by an opaque locator such as a remote name or a
 * repository URL (#819). Only live references use it. The domain does not
 * interpret the locator; a resolver adapter does.
 */
export default class RemoteRepositoryAuthority extends ResolverAuthority {
  static readonly MAX_LENGTH = 2048;

  readonly locator: string;

  constructor(locator: string) {
    super();
    this.locator = requireLocator(locator);
    Object.freeze(this);
  }

  override key(): string {
    return this.locator;
  }
}

function requireLocator(locator: string): string {
  const valid = typeof locator === 'string' && locator.length <= RemoteRepositoryAuthority.MAX_LENGTH && LOCATOR_PATTERN.test(locator);
  if (!valid) {
    throw new GraphReferenceError('Repository locator must be 1 to 2048 printable ASCII characters without spaces', 'E_GRAPH_REFERENCE_INVALID', {
      context: { locator },
    });
  }
  return locator;
}
