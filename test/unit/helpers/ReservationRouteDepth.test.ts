import { describe, expect, it } from 'vitest';
import ReservationRouteDepth from '../../helpers/ReservationRouteDepth.ts';

/** Keys and their routes, computed outside Node as `printf 'git-cas/reservation-key/v1\0<key>' | shasum -a 256`. */
const ROUTES = {
  a: ['6f2c40e6346110d4de22fd7fc69a8bf9', 'f06986e8e99bfbff161b34b0fdb3633b860a5b06f3103a4a8d311aa1c7fdd090'],
  b: ['e6c3652d3376b1592a325a717b43db35', '0be5ad027be1534abfccd8dad7326acce9892028de384342f0ee890d2f9846b5'],
  c: ['f0c8d11094e76e5dd515342e58a20060', '0a08e8ac08977f6ad4a8d031c4bdaecb1319c77c474d2216d45bd400871e1d17'],
  d: ['f7b2672005a239c03f628a5096c0dbfe', '0b620f623dff8f8195573667f81283e3bc5026d3188a1dcbc176d9a35b4b70db'],
  e: ['8d605e04ef66b460b649930eea4c3535', 'f0698616ca0d38d8aad074391b71e3c90da71b5e6bde8ac2ed7df9f848d61c56'],
  f: ['f417e56427e47e946468f049007d399b', '0be5ad0125de6b11144f4cacb676dadaf18cbc08c094c70554702c24733e087b'],
} satisfies Record<string, readonly [key: string, route: string]>;

describe('ReservationRouteDepth', () => {
  it('routes a key by the SHA-256 of the git-cas route domain and the key', () => {
    for (const [key, route] of Object.values(ROUTES)) {
      expect(ReservationRouteDepth.route(key)).toBe(route);
    }
  });

  it('places a key one level below the longest route prefix it shares with any indexed key', () => {
    const trie = new ReservationRouteDepth();

    const levels = [ROUTES.a, ROUTES.b, ROUTES.c, ROUTES.d, ROUTES.e, ROUTES.f].map(([key]) => trie.insert(key));

    // a: empty index. b: 0 vs f. c: shares 0 with b. d: shares 0b with b. e: shares f06986 with a, the first key. f: shares 0be5ad0 with b.
    expect(levels).toEqual([1, 1, 2, 3, 7, 8]);
  });
});
