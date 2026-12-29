/** A changelog input that the release tooling refuses. The message names the pull request, tag or file to correct. */
export default class ReleaseChangelogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReleaseChangelogError';
  }
}
