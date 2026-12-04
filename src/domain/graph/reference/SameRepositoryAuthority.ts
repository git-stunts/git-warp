import ResolverAuthority from './ResolverAuthority.ts';

const SAME_REPOSITORY_KEY = '';

/** The repository that holds the parent graph. Every owned reference resolves here (#819). */
export default class SameRepositoryAuthority extends ResolverAuthority {
  static readonly INSTANCE: SameRepositoryAuthority = new SameRepositoryAuthority();

  private constructor() {
    super();
    Object.freeze(this);
  }

  override key(): string {
    return SAME_REPOSITORY_KEY;
  }
}
