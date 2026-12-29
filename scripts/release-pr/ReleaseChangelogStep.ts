/** The changelog generation that runs before a release pull request is composed. */
export default interface ReleaseChangelogStep {
  /** Brings the release section of `CHANGELOG.md` up to date for `tag` and returns a one-line report. */
  generate(tag: string): string;
}
