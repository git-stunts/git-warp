import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ErrorCodePolicy from './ErrorCodePolicy.ts';
import ErrorCodePolicyRefusal from './ErrorCodePolicyRefusal.ts';
import ErrorCodeRetirements from './ErrorCodeRetirements.ts';
import { PENDING_LIST, PINNED_LIST, RETIREMENT_LIST } from './SourceTreeErrorCodes.ts';

const GUARD_DIRECTORY = 'scripts/error-codes/';
const GIT_TIMEOUT_MS = 10_000;
const GIT_OUTPUT_BYTES = 1_048_576;
const COMMIT_ID = /^[a-f0-9]{40,64}$/u;

/**
 * Compares the lists of #265 with their versions at the branch point:
 *
 * - the pending list only shrinks: every code it names was pending there;
 * - a pinned value leaves the pinned list only with a line in the retirement
 *   list, and a retired value is no longer pinned.
 *
 * Before the guard exists at the branch point, this change introduces the
 * lists and the comparison has no basis. A missing or unreadable history never
 * grants a change.
 */
export default class ErrorCodeListHistory {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
    Object.freeze(this);
  }

  check(base: string): readonly string[] {
    const current = this.currentPolicy();
    if (current instanceof ErrorCodePolicyRefusal) {
      return Object.freeze([current.reason]);
    }
    const retirements = this.retirements();
    if (retirements instanceof ErrorCodePolicyRefusal) {
      return Object.freeze([retirements.reason]);
    }
    const accepted = this.acceptedPolicy(base, current);
    return Object.freeze(accepted instanceof ErrorCodePolicyRefusal ? [accepted.reason] : changes(accepted, current, retirements));
  }

  private currentPolicy(): ErrorCodePolicy | ErrorCodePolicyRefusal {
    const pending = this.readCurrent(PENDING_LIST);
    if (pending instanceof ErrorCodePolicyRefusal) {
      return pending;
    }
    const pinned = this.readCurrent(PINNED_LIST);
    return pinned instanceof ErrorCodePolicyRefusal ? pinned : ErrorCodePolicy.parse(pending, pinned);
  }

  private retirements(): ErrorCodeRetirements | ErrorCodePolicyRefusal {
    const text = this.readCurrent(RETIREMENT_LIST);
    return text instanceof ErrorCodePolicyRefusal ? text : ErrorCodeRetirements.parse(text);
  }

  private readCurrent(list: string): string | ErrorCodePolicyRefusal {
    const path = resolve(this.root, list);
    return existsSync(path) ? readFileSync(path, 'utf8') : new ErrorCodePolicyRefusal(`${list} is missing`);
  }

  /** The lists at the branch point; while the guard is being introduced, the current lists. */
  private acceptedPolicy(base: string, current: ErrorCodePolicy): ErrorCodePolicy | ErrorCodePolicyRefusal {
    const commit = this.branchPoint(base);
    if (commit instanceof ErrorCodePolicyRefusal) {
      return commit;
    }
    const listing = this.git('ls-tree', '--name-only', commit, '--', PENDING_LIST, PINNED_LIST, GUARD_DIRECTORY);
    if (listing instanceof ErrorCodePolicyRefusal) {
      return listing;
    }
    return this.basisAt(commit, listing.split('\n').filter((line) => line !== ''), current);
  }

  /** No guard at the branch point: this change introduces the lists, so the current lists are the basis. */
  private basisAt(commit: string, paths: readonly string[], current: ErrorCodePolicy): ErrorCodePolicy | ErrorCodePolicyRefusal {
    if (paths.length === 0) {
      return current;
    }
    return paths.includes(PENDING_LIST) && paths.includes(PINNED_LIST)
      ? this.policyAt(commit)
      : new ErrorCodePolicyRefusal('The branch point has the guard but not both lists');
  }

  private policyAt(commit: string): ErrorCodePolicy | ErrorCodePolicyRefusal {
    const pending = this.git('show', `${commit}:${PENDING_LIST}`);
    if (pending instanceof ErrorCodePolicyRefusal) {
      return pending;
    }
    const pinned = this.git('show', `${commit}:${PINNED_LIST}`);
    if (pinned instanceof ErrorCodePolicyRefusal) {
      return pinned;
    }
    const policy = ErrorCodePolicy.parse(pending, pinned);
    return policy instanceof ErrorCodePolicyRefusal ? new ErrorCodePolicyRefusal(`At the branch point, ${policy.reason}`) : policy;
  }

  private branchPoint(base: string): string | ErrorCodePolicyRefusal {
    const shallow = this.git('rev-parse', '--is-shallow-repository');
    if (shallow instanceof ErrorCodePolicyRefusal) {
      return shallow;
    }
    if (shallow.trim() !== 'false') {
      return new ErrorCodePolicyRefusal('Complete history is required for the error-code lists');
    }
    const branchPoint = this.git('merge-base', '--all', '--', base, 'HEAD');
    if (branchPoint instanceof ErrorCodePolicyRefusal) {
      return branchPoint;
    }
    const commit = branchPoint.trim();
    return COMMIT_ID.test(commit) ? commit : new ErrorCodePolicyRefusal('One unambiguous merge base is required for the error-code lists');
  }

  private git(command: string, ...arguments_: readonly string[]): string | ErrorCodePolicyRefusal {
    const result = spawnSync('git', [command, ...arguments_], {
      cwd: this.root, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_OUTPUT_BYTES,
    });
    return result.status === 0 ? result.stdout : new ErrorCodePolicyRefusal(`Error-code list history inspection failed: ${command}`);
  }
}

/** Every change from the accepted lists that the policy does not allow. */
function changes(accepted: ErrorCodePolicy, current: ErrorCodePolicy, retirements: ErrorCodeRetirements): string[] {
  return [
    ...[...current.pending].filter((code) => !accepted.pending.has(code))
      .map((code) => `pending code ${code} is new since the branch point; give it an owner constant instead (#265)`),
    ...[...accepted.pinned].filter((code) => !current.pinned.has(code) && !retirements.reasons.has(code))
      .map((code) => `pinned value ${code} was removed without a retirement; add "${code} <issue or PR: reason>" to ${RETIREMENT_LIST}`),
    ...[...retirements.reasons.keys()].filter((code) => current.pinned.has(code))
      .map((code) => `retired value ${code} is still pinned; delete it from ${PINNED_LIST}`),
  ];
}
