import { describe, expect, it } from 'vitest';
import ConeRecordError from '../../../../src/domain/errors/ConeRecordError.ts';
import EdgePostingAddress from '../../../../src/domain/retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../../../src/domain/retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../../../src/domain/retained/EdgePostingBucket.ts';
import EdgePostingChange from '../../../../src/domain/retained/EdgePostingChange.ts';
import EdgePostingEntry from '../../../../src/domain/retained/EdgePostingEntry.ts';
import EdgePostingList from '../../../../src/domain/retained/EdgePostingList.ts';
import EdgePostingRoute from '../../../../src/domain/retained/EdgePostingRoute.ts';
import SelectionDirectoryLayout from '../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import { encodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import { compareStrings } from '../../../../src/domain/utils/StringComparison.ts';

const LAYOUT = SelectionDirectoryLayout.CURRENT;
const OUT_A_LINKS = new EdgePostingList({ direction: 'out', subject: 'a', label: 'links' });
const OUT_A = new EdgePostingList({ direction: 'out', subject: 'a', label: null });
const IN_A = new EdgePostingList({ direction: 'in', subject: 'a', label: null });
const IN_A_LINKS = new EdgePostingList({ direction: 'in', subject: 'a', label: 'links' });
const live = (edgeKey: string): EdgePostingEntry => new EdgePostingEntry({ edgeKey, live: true });
const dead = (edgeKey: string): EdgePostingEntry => new EdgePostingEntry({ edgeKey, live: false });
const corrupt = { code: 'E_CONE_RECORD_CORRUPT' };

/** Node ids that stress the order: prefixes of one another, a high BMP unit, a surrogate pair and a lone surrogate. */
const OTHERS = ['b', 'bb', 'b\u0001', 'c', 'B', '\uffff', '\ud83d\ude00', '\ud83d', 'z'.repeat(40)];
const LABELS = ['links', 'link', 'linksx', 'm'];

describe('EdgePostingList (#1437)', () => {
  it('names the four lists that hold an edge, and no other list holds it', () => {
    const edgeKey = encodeEdgeKey('a', 'b', 'links');
    const lists = EdgePostingList.holding(edgeKey);

    expect(lists.map((list) => [list.direction, list.subject, list.label])).toEqual([
      ['out', 'a', 'links'], ['out', 'a', null], ['in', 'b', 'links'], ['in', 'b', null],
    ]);
    expect(lists.every((list) => list.holds(edgeKey))).toBe(true);
    expect(new EdgePostingList({ direction: 'out', subject: 'b', label: null }).holds(edgeKey)).toBe(false);
    expect(new EdgePostingList({ direction: 'in', subject: 'a', label: null }).holds(edgeKey)).toBe(false);
    expect(new EdgePostingList({ direction: 'out', subject: 'a', label: 'other' }).holds(edgeKey)).toBe(false);
  });

  it('names four distinct lists for a self-loop', () => {
    const identities = EdgePostingList.holding(encodeEdgeKey('a', 'a', 'links')).map((list) => list.identity());
    expect(new Set(identities).size).toBe(4);
  });

  it('holds only a well-formed edge key', () => {
    expect(OUT_A.holds('a\0b')).toBe(false);
    expect(OUT_A.holds('a\0b\0links\0more')).toBe(false);
    expect(OUT_A.holds('a\0\0links')).toBe(false);
    expect(OUT_A.holds('a\0b\0')).toBe(false);
    expect(IN_A.holds('\0a\0links')).toBe(false);
  });

  it('gives each held edge a tail that names it again', () => {
    for (const list of [OUT_A_LINKS, OUT_A, IN_A, IN_A_LINKS]) {
      for (const other of OTHERS) {
        const edgeKey = list.direction === 'out' ? encodeEdgeKey('a', other, 'links') : encodeEdgeKey(other, 'a', 'links');
        expect(list.edgeKeyOf(list.tail(edgeKey))).toBe(edgeKey);
      }
    }
    expect(OUT_A_LINKS.tail(encodeEdgeKey('a', 'b', 'links'))).toBe('b');
    expect(OUT_A.tail(encodeEdgeKey('a', 'b', 'links'))).toBe('b\0links');
  });

  it('refuses a tail of an edge it does not hold and a tail that names no edge', () => {
    expect(() => OUT_A.tail(encodeEdgeKey('b', 'a', 'links'))).toThrow(expect.objectContaining(corrupt));
    expect(() => OUT_A.edgeKeyOf('b')).toThrow(expect.objectContaining(corrupt));
    expect(() => OUT_A.edgeKeyOf('b\0links\0more')).toThrow(expect.objectContaining(corrupt));
    expect(() => OUT_A.edgeKeyOf('\0links')).toThrow(expect.objectContaining(corrupt));
    expect(() => OUT_A_LINKS.edgeKeyOf('b\0links')).toThrow(expect.objectContaining(corrupt));
    expect(() => OUT_A_LINKS.edgeKeyOf('')).toThrow(expect.objectContaining(corrupt));
  });

  it('refuses a list without a valid direction, subject or label', () => {
    // @ts-expect-error -- a direction that is neither out nor in must reach runtime validation.
    expect(() => new EdgePostingList({ direction: 'both', subject: 'a', label: null })).toThrow(ConeRecordError);
    expect(() => new EdgePostingList({ direction: 'out', subject: '', label: null })).toThrow(ConeRecordError);
    expect(() => new EdgePostingList({ direction: 'out', subject: 'a\0b', label: null })).toThrow(ConeRecordError);
    expect(() => new EdgePostingList({ direction: 'out', subject: 'a', label: '' })).toThrow(ConeRecordError);
    expect(() => new EdgePostingList({ direction: 'out', subject: 'a', label: 'x\0y' })).toThrow(ConeRecordError);
  });

  it('keeps the identities of different lists apart, also for a lone surrogate', () => {
    const lists = [
      OUT_A, IN_A, OUT_A_LINKS, IN_A_LINKS,
      new EdgePostingList({ direction: 'out', subject: 'all', label: null }),
      new EdgePostingList({ direction: 'out', subject: 'a', label: 'all' }),
      new EdgePostingList({ direction: 'out', subject: '\ud83d', label: null }),
      new EdgePostingList({ direction: 'out', subject: '\ufffd', label: null }),
    ];
    expect(new Set(lists.map((list) => list.identity())).size).toBe(lists.length);
    expect(new Set(lists.map((list) => EdgePostingAddress.root(list, LAYOUT).key().toString())).size).toBe(lists.length);
    expect(OUT_A.equals(new EdgePostingList({ direction: 'out', subject: 'a', label: null }))).toBe(true);
    expect(OUT_A.equals(OUT_A_LINKS)).toBe(false);
    expect(OUT_A.equals(IN_A)).toBe(false);
    expect(OUT_A.equals(new EdgePostingList({ direction: 'out', subject: 'b', label: null }))).toBe(false);
  });
});

describe('EdgePostingRoute (#1437)', () => {
  it.each([
    ['out with every label', OUT_A, (other: string, label: string) => encodeEdgeKey('a', other, label), LABELS],
    ['in with every label', IN_A, (other: string, label: string) => encodeEdgeKey(other, 'a', label), LABELS],
    ['out with one label', OUT_A_LINKS, (other: string, label: string) => encodeEdgeKey('a', other, label), ['links']],
    ['in with one label', IN_A_LINKS, (other: string, label: string) => encodeEdgeKey(other, 'a', label), ['links']],
  ] as const)('orders the routes of a list %s as compareStrings orders its edge keys', (_name, list, keyOf, labels) => {
    const keys = OTHERS.flatMap((other) => labels.map((label) => keyOf(other, label)));
    const byKey = [...keys].sort(compareStrings);
    const byRoute = [...keys].sort((left, right) => compareStrings(EdgePostingRoute.of(list, left).digits, EdgePostingRoute.of(list, right).digits));

    expect(byRoute).toEqual(byKey);
  });

  it('gives no edge a route that starts another edge route', () => {
    const routes = OTHERS.flatMap((other) => LABELS.map((label) => EdgePostingRoute.of(OUT_A, encodeEdgeKey('a', other, label))));
    for (const route of routes) {
      expect(routes.filter((other) => other.startsWith(route.digits))).toEqual([route]);
    }
    expect(routes.every((route) => /^[0-3]+$/u.test(route.digits) && Object.isFrozen(route))).toBe(true);
  });

  it('refuses digits that are not one complete route', () => {
    const { digits } = EdgePostingRoute.of(OUT_A_LINKS, encodeEdgeKey('a', 'b', 'links'));
    const refused = ['', '4', 'x', digits.slice(0, -1), digits.slice(0, -9), `${digits}${digits}`, '000000000000000001'];
    for (const candidate of refused) {
      expect(() => new EdgePostingRoute(candidate), candidate).toThrow(expect.objectContaining(corrupt));
    }
    // @ts-expect-error -- a route read from an untyped caller is refused at run time.
    expect(() => new EdgePostingRoute(12)).toThrow(expect.objectContaining(corrupt));
    expect(new EdgePostingRoute(digits).digits).toBe(digits);
  });

  it('gives the digit at a depth, the prefix it shares with a path, and refuses a depth past its end', () => {
    const route = EdgePostingRoute.of(OUT_A_LINKS, encodeEdgeKey('a', 'b', 'links'));
    const other = EdgePostingRoute.of(OUT_A_LINKS, encodeEdgeKey('a', 'c', 'links'));
    const shared = route.sharedPrefix(other.digits, 0);

    expect(route.digits.startsWith(shared) && other.digits.startsWith(shared)).toBe(true);
    expect(route.digitAt(shared.length)).not.toBe(other.digitAt(shared.length));
    expect(route.sharedPrefix(route.digits, 3)).toBe(route.digits);
    expect([...route.digits].map((_digit, depth) => route.digitAt(depth)).join('')).toBe(route.digits);
    expect(() => route.digitAt(route.digits.length)).toThrow(expect.objectContaining(corrupt));
  });
});

describe('EdgePostingChange (#1437)', () => {
  const edgeKey = encodeEdgeKey('a', 'b', 'links');

  it('names whether the list held the edge before the fold and whether the edge is alive after it', () => {
    const first = new EdgePostingChange({ edgeKey, prior: 'unlisted', liveness: 'live' });
    const removed = new EdgePostingChange({ edgeKey, prior: 'listed', liveness: 'dead' });

    expect([first.wasListed, first.live, removed.wasListed, removed.live]).toEqual([false, true, true, false]);
    expect(Object.isFrozen(first)).toBe(true);
  });

  it('refuses a change with no edge key, or with another prior state or liveness', () => {
    expect(() => new EdgePostingChange({ edgeKey: '', prior: 'listed', liveness: 'live' })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- an edge key read from an untyped caller is refused at run time.
    expect(() => new EdgePostingChange({ edgeKey: 7, prior: 'listed', liveness: 'live' })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- a boolean is not a prior state.
    expect(() => new EdgePostingChange({ edgeKey, prior: true, liveness: 'live' })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- a boolean is not a liveness.
    expect(() => new EdgePostingChange({ edgeKey, prior: 'listed', liveness: false })).toThrow(expect.objectContaining(corrupt));
  });
});

describe('EdgePostingAddress (#1437)', () => {
  it('keys every node of a list apart by list, capacity and path', () => {
    const root = EdgePostingAddress.root(OUT_A, LAYOUT);
    const keys = [
      root, root.child(0), root.child(3), root.at('0123'),
      EdgePostingAddress.root(OUT_A, new SelectionDirectoryLayout(2)), EdgePostingAddress.root(IN_A, LAYOUT),
    ].map((address) => address.key());

    expect(new Set(keys.map((key) => key.toString())).size).toBe(keys.length);
    expect(keys.every((key) => key.family === 'posting')).toBe(true);
    expect(root.child(2).path).toBe('2');
    expect(root.at('0123').list).toBe(OUT_A);
  });

  it('refuses an address without a list, with digits outside the radix or with an unsupported capacity', () => {
    // @ts-expect-error -- a list that is not an EdgePostingList must reach runtime validation.
    expect(() => new EdgePostingAddress({ list: {}, capacity: 32, path: '' })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingAddress({ list: OUT_A, capacity: 32, path: '04' })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- a path that is not a string must reach runtime validation.
    expect(() => new EdgePostingAddress({ list: OUT_A, capacity: 32, path: 7 })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingAddress({ list: OUT_A, capacity: 33, path: '' })).toThrow(expect.objectContaining(corrupt));
  });
});

describe('EdgePostingEntry, EdgePostingBucket and EdgePostingBranch (#1437)', () => {
  const root = EdgePostingAddress.root(OUT_A, new SelectionDirectoryLayout(2));
  const ab = encodeEdgeKey('a', 'b', 'links');
  const ac = encodeEdgeKey('a', 'c', 'links');

  it('refuses an entry without an edge key or liveness', () => {
    expect(() => new EdgePostingEntry({ edgeKey: '', live: true })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- a liveness that is not a boolean must reach runtime validation.
    expect(() => new EdgePostingEntry({ edgeKey: ab, live: 1 })).toThrow(expect.objectContaining(corrupt));
    expect(live(ab).equals(live(ab))).toBe(true);
    expect(live(ab).equals(dead(ab))).toBe(false);
    expect(live(ab).equals(live(ac))).toBe(false);
  });

  it('counts the edges and the live edges of a bucket', () => {
    const bucket = new EdgePostingBucket(root, [live(ab), dead(ac)]);

    expect([bucket.entryCount, bucket.liveCount]).toEqual([2, 1]);
    expect(bucket.key().equals(root.key())).toBe(true);
    expect(bucket.equals(new EdgePostingBucket(root, [live(ab), dead(ac)]))).toBe(true);
    expect(bucket.equals(new EdgePostingBucket(root, [live(ab), live(ac)]))).toBe(false);
    expect(bucket.equals(new EdgePostingBucket(root, [live(ab)]))).toBe(false);
  });

  it('refuses a bucket that is empty, over capacity, out of order, of another list or off its path', () => {
    const offPath = root.at(EdgePostingRoute.of(OUT_A, ac).digits.slice(0, 9));
    expect(() => new EdgePostingBucket(root, [])).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBucket(root, [live(ab), live(ac), live(encodeEdgeKey('a', 'd', 'links'))])).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBucket(root, [live(ac), live(ab)])).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBucket(root, [live(ab), live(ab)])).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBucket(root, [live(encodeEdgeKey('x', 'b', 'links'))])).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- a plain object is not an EdgePostingEntry: the method is missing.
    expect(() => new EdgePostingBucket(root, [{ edgeKey: ab, live: true }])).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBucket(offPath, [live(ab)])).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- an address that is not an EdgePostingAddress must reach runtime validation.
    expect(() => new EdgePostingBucket({}, [live(ab)])).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- entries that are not an array must reach runtime validation.
    expect(() => new EdgePostingBucket(root, 'ab')).toThrow(expect.objectContaining(corrupt));
  });

  it('counts the slots of a branch and names its occupied digits in route order', () => {
    const branch = new EdgePostingBranch({ address: root.child(1), prefix: '1022', entries: [0, 3, 0, 5], live: [0, 1, 0, 5] });

    expect([branch.entryCount, branch.liveCount]).toEqual([8, 6]);
    expect(branch.fork.path).toBe('1022');
    expect(branch.digits()).toEqual([1, 3]);
    expect([branch.has(0), branch.has(1), branch.entriesAt(3), branch.liveAt(1), branch.entriesAt(9), branch.liveAt(9)]).toEqual([false, true, 5, 1, 0, 0]);
    expect(branch.key().equals(root.child(1).key())).toBe(true);
  });

  it('refuses a branch off its address, with one occupied slot or with counts that cannot hold', () => {
    const address = root.child(1);
    const fields = { address, prefix: '10', entries: [1, 1, 0, 0], live: [0, 1, 0, 0] };
    expect(new EdgePostingBranch(fields).entryCount).toBe(2);
    // @ts-expect-error -- an address that is not an EdgePostingAddress must reach runtime validation.
    expect(() => new EdgePostingBranch({ ...fields, address: {} })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, prefix: '20' })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- a prefix that is not a string must reach runtime validation.
    expect(() => new EdgePostingBranch({ ...fields, prefix: 1 })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, entries: [2, 0, 0, 0], live: [0, 0, 0, 0] })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, entries: [1, 1, 0], live: [0, 1, 0] })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, live: [0, 1, 0] })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, live: [2, 1, 0, 0] })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, entries: [1, -1, 1, 0] })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, entries: [1, 1.5, 0, 0] })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, live: [0, -1, 0, 0] })).toThrow(expect.objectContaining(corrupt));
    expect(() => new EdgePostingBranch({ ...fields, entries: [Number.MAX_SAFE_INTEGER, 1, 0, 0] })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- edge counts that are not an array must reach runtime validation.
    expect(() => new EdgePostingBranch({ ...fields, entries: 'x' })).toThrow(expect.objectContaining(corrupt));
    // @ts-expect-error -- live counts that are not an array must reach runtime validation.
    expect(() => new EdgePostingBranch({ ...fields, live: 'x' })).toThrow(expect.objectContaining(corrupt));
  });
});
