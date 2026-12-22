import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ErrorCodePolicy from './ErrorCodePolicy.ts';
import ErrorCodePolicyRefusal from './ErrorCodePolicyRefusal.ts';
import { PENDING_LIST } from './SourceTreeErrorCodes.ts';

const GUARD_DIRECTORY = 'scripts/error-codes/';
const GIT_TIMEOUT_MS = 10_000;
const GIT_OUTPUT_BYTES = 1_048_576;
const COMMIT_ID = /^[a-f0-9]{40,64}$/u;

/**
 * Makes the pending list of #265 only shrink: every code it names must already
 * be pending at the branch point. Before the guard exists at the branch point,
 * the list is being introduced and has no basis to grow from. A missing or
 * unreadable history never grants growth.
 */
export default class PendingListHistory {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
    Object.freeze(this);
  }

  check(base: string): readonly string[] {
    const current = this.currentList();
    if (current instanceof ErrorCodePolicyRefusal) {
      return Object.freeze([current.reason]);
    }
    const accepted = this.acceptedList(base);
    if (accepted instanceof ErrorCodePolicyRefusal) {
      return Object.freeze([accepted.reason]);
    }
    return Object.freeze([...current].filter((code) => !accepted.has(code))
      .map((code) => `pending code ${code} is new since the branch point; give it an owner constant instead (#265)`));
  }

  private currentList(): ReadonlySet<string> | ErrorCodePolicyRefusal {
    const path = resolve(this.root, PENDING_LIST);
    return existsSync(path)
      ? ErrorCodePolicy.parseList('pending list', readFileSync(path, 'utf8'))
      : new ErrorCodePolicyRefusal('The pending error-code list is missing');
  }

  /** The list at the branch point; empty growth basis is never assumed. */
  private acceptedList(base: string): ReadonlySet<string> | ErrorCodePolicyRefusal {
    const commit = this.branchPoint(base);
    if (commit instanceof ErrorCodePolicyRefusal) {
      return commit;
    }
    const listing = this.git('ls-tree', '--name-only', commit, '--', PENDING_LIST, GUARD_DIRECTORY);
    if (listing instanceof ErrorCodePolicyRefusal) {
      return listing;
    }
    return this.listAt(commit, listing.split('\n').filter((line) => line !== ''));
  }

  private listAt(commit: string, paths: readonly string[]): ReadonlySet<string> | ErrorCodePolicyRefusal {
    if (paths.includes(PENDING_LIST)) {
      const text = this.git('show', `${commit}:${PENDING_LIST}`);
      return text instanceof ErrorCodePolicyRefusal ? text : ErrorCodePolicy.parseList('pending list at the branch point', text);
    }
    // No guard at the branch point: this change introduces the list.
    return paths.length === 0 ? this.currentList() : new ErrorCodePolicyRefusal('The branch point has the guard but no pending list');
  }

  private branchPoint(base: string): string | ErrorCodePolicyRefusal {
    const shallow = this.git('rev-parse', '--is-shallow-repository');
    if (shallow instanceof ErrorCodePolicyRefusal) {
      return shallow;
    }
    if (shallow.trim() !== 'false') {
      return new ErrorCodePolicyRefusal('Complete history is required for the pending error-code list');
    }
    const branchPoint = this.git('merge-base', '--all', '--', base, 'HEAD');
    if (branchPoint instanceof ErrorCodePolicyRefusal) {
      return branchPoint;
    }
    const commit = branchPoint.trim();
    return COMMIT_ID.test(commit) ? commit : new ErrorCodePolicyRefusal('One unambiguous merge base is required for the pending error-code list');
  }

  private git(command: string, ...arguments_: readonly string[]): string | ErrorCodePolicyRefusal {
    const result = spawnSync('git', [command, ...arguments_], {
      cwd: this.root, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_OUTPUT_BYTES,
    });
    return result.status === 0 ? result.stdout : new ErrorCodePolicyRefusal(`Pending error-code history inspection failed: ${command}`);
  }
}
