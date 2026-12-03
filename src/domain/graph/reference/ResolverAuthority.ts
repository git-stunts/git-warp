/**
 * Where a graph reference is resolved (#819): the repository that holds the
 * child graph. An authority names a place to read from. It never grants
 * mutation authority over that place.
 */
export default abstract class ResolverAuthority {
  /** A key that is equal for equal authorities and different for different ones. */
  abstract key(): string;

  equals(other: ResolverAuthority): boolean {
    return other.key() === this.key();
  }
}
