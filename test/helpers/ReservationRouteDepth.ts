import { createHash } from 'node:crypto';

/** git-cas hashes each reservation key under this domain to get its 64-digit route (`ReservationKey.route`). */
const ROUTE_DOMAIN = 'git-cas/reservation-key/v1\0';

/**
 * An oracle for the git-cas reservation index, a path-compressed hexadecimal
 * trie over key routes: each record sits at the shortest route prefix that it
 * shares with no other record. A new key therefore lands one level below the
 * longest prefix its route shares with an indexed key, and every index update
 * of that key rewrites one tree per level on its path, from the root down.
 */
export default class ReservationRouteDepth {
  readonly #routes: string[] = [];

  /** The route git-cas gives `key`. */
  static route(key: string): string {
    return createHash('sha256').update(`${ROUTE_DOMAIN}${key}`).digest('hex');
  }

  /** Indexes `key` and returns its trie depth: the trees on its path, the root included. */
  insert(key: string): number {
    const route = ReservationRouteDepth.route(key);
    const shared = this.#routes.reduce((longest, other) => Math.max(longest, sharedPrefix(route, other)), 0);
    this.#routes.push(route);
    return shared + 1;
  }
}

function sharedPrefix(left: string, right: string): number {
  let length = 0;
  while (length < left.length && left[length] === right[length]) {
    length++;
  }
  return length;
}
