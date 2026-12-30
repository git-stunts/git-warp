/** The last published package that has the migration tool for an older repository. */
const OLDER_MIGRATION_PACKAGE = '@git-stunts/git-warp@20.0.0';

/** Tells the owner of an older repository which published command to run first. This package has no such tool. */
export const OLDER_REPOSITORY_MIGRATION =
  `This package has no tool for a repository that is this old. Run the published one: npm exec --package=${OLDER_MIGRATION_PACKAGE} -- `
  + 'git-warp-v18-to-v19 --repo <path> --graph <name>. Then run git-warp-v20-to-v21 --repo <path> from this package. '
  + 'The migration guide in docs/migrations gives each step.';
