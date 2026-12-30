/** The state of the release branch's checkout. */
export default interface ReleaseWorkingTree {
  /** True when the working tree or the index changes `path` against HEAD. */
  changesAgainstHead(path: string): boolean;
}
