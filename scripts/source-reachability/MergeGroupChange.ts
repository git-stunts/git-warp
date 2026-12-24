const COMMIT_ID = /^[0-9a-f]{40}$/u;

/**
 * A change in the merge queue: the merge group whose head commit is `headSha`. The group
 * holds its own queue entry and every entry ahead of it.
 */
export default class MergeGroupChange {
  readonly headSha: string;

  constructor(headSha: string) {
    if (!COMMIT_ID.test(headSha)) throw new RangeError(`Merge group head must be a full commit id: ${headSha}`);
    this.headSha = headSha;
    Object.freeze(this);
  }
}
