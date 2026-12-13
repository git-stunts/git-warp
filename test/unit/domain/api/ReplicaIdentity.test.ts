import { describe, expect, it } from 'vitest';
import ReplicaIdentity, {
  MAX_ACTOR_SLUG_LENGTH,
  REPLICA_ID_ENTROPY_BYTES,
  REPLICA_ID_LENGTH,
  REPLICA_SEPARATOR,
  decodeActorSlug,
  encodeActorSlug,
} from '../../../../src/domain/api/ReplicaIdentity.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import { MAX_WRITER_ID_LENGTH, validateWriterId } from '../../../../src/domain/utils/RefLayout.ts';

const VALID_REPLICA = '7f3c92ab4e10d8c3a901b2f45c678901';
const FUZZ_SEED = 0x1452cafe;

/** Mulberry32 deterministic PRNG so seeded fuzz tests replay identically across runs. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

const FUZZ_ALPHABET: readonly string[] = [
  ...'abcdefghijklmnopqrstuvwxyz0123456789',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  '.', '-', '_', ' ', '/', '~', '^', ':', '?', '*', '[', '\\', '@', '{', '}',
  'é', 'λ',
];

function generateActor(next: () => number): string {
  const length = 1 + Math.floor(next() * 10);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    const pick = Math.floor(next() * FUZZ_ALPHABET.length);
    out += FUZZ_ALPHABET[pick] ?? 'a';
  }
  return out;
}

describe('ReplicaIdentity bijective actor slug encoding (#1452)', () => {
  it('locks length constants to MAX_WRITER_ID_LENGTH = 64', () => {
    expect(MAX_WRITER_ID_LENGTH).toBe(64);
    expect(REPLICA_ID_ENTROPY_BYTES).toBe(16);
    expect(REPLICA_ID_LENGTH).toBe(32);
    expect(REPLICA_SEPARATOR).toBe('--');
    expect(MAX_ACTOR_SLUG_LENGTH).toBe(30);
  });

  it('passes safe lowercase alphanumeric actors and interior single dots/hyphens through unchanged', () => {
    expect(encodeActorSlug('james')).toBe('james');
    expect(encodeActorSlug('alice.smith-1')).toBe('alice.smith-1');
    expect(encodeActorSlug('a0.b1-c2')).toBe('a0.b1-c2');
    expect(encodeActorSlug('x'.repeat(MAX_ACTOR_SLUG_LENGTH))).toBe('x'.repeat(MAX_ACTOR_SLUG_LENGTH));
  });

  it.each([
    ['leading dot', '.alice', '_2ealice'],
    ['trailing dot', 'alice.', 'alice_2e'],
    ['consecutive dots', 'a..b', 'a._2eb'],
    ['triple dots', 'a...b', 'a._2e_2eb'],
    ['leading hyphen', '-alice', '_2dalice'],
    ['trailing hyphen', 'alice-', 'alice_2d'],
    ['double hyphen', 'a--b', 'a-_2db'],
    ['underscore', 'a_b', 'a_5fb'],
    ['uppercase', 'Alice', '_41lice'],
    ['space', 'a b', 'a_20b'],
    ['slash', 'team/bot', 'team_2fbot'],
    ['tilde', 'a~1', 'a_7e1'],
    ['git reflog brace', '@{0}', '_40_7b0_7d'],
    ['lock suffix', 'a.lock', 'a.lock'],
    ['special ref chars', ':?*[^\\', '_3a_3f_2a_5b_5e_5c'],
    ['utf-8 multi-byte', 'é', '_c3_a9'],
    ['leading UTF-8 BOM', '\uFEFFa', '_ef_bb_bfa'],
  ])('encodes and round-trips %s (%s -> %s)', (_label, actor, expectedSlug) => {
    const slug = encodeActorSlug(actor);
    expect(slug).toBe(expectedSlug);
    expect(decodeActorSlug(slug)).toBe(actor);
    expect(slug).toMatch(/^[a-z0-9._-]+$/u);
    expect(slug).not.toContain('~');
    expect(slug).not.toContain('..');
    expect(slug).not.toContain('--');
    expect(slug.startsWith('.')).toBe(false);
    expect(slug.endsWith('.')).toBe(false);
    expect(slug.startsWith('-')).toBe(false);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('rejects empty, control-character, lone-surrogate, non-string, and overlong actor names', () => {
    const invalidActors = [
      '',
      '\0',
      'a\nb',
      'a\rb',
      'a\tb',
      'a\x1fb',
      'a\x7fb',
      '\ud800',
      'x'.repeat(MAX_ACTOR_SLUG_LENGTH + 1),
      'A'.repeat(11),
    ];
    for (const actor of invalidActors) {
      expect(() => encodeActorSlug(actor)).toThrow(WarpError);
      try {
        encodeActorSlug(actor);
      } catch (error) {
        expect(error).toBeInstanceOf(WarpError);
        if (error instanceof WarpError) {
          expect(error.code).toBe('E_INVALID_WRITER_ID');
        }
      }
    }
    expect(() => Reflect.apply(encodeActorSlug, undefined, [null])).toThrow(WarpError);
  });

  it('rejects malformed or non-canonical actor slugs on decode', () => {
    const invalidSlugs = [
      '',
      'x'.repeat(MAX_ACTOR_SLUG_LENGTH + 1),
      'Alice',
      'a~b',
      '.a',
      'a.',
      '-a',
      'a-',
      'a..b',
      'a--b',
      '_61',
      '_',
      '_2',
      '_2G',
      '_zz',
      '_00',
      '_ff',
      'a_2eb',
      'a_2db',
    ];
    for (const slug of invalidSlugs) {
      expect(() => decodeActorSlug(slug)).toThrow(expect.objectContaining({ code: 'E_INVALID_WRITER_ID' }));
    }
    expect(() => Reflect.apply(decodeActorSlug, undefined, [123]))
      .toThrow(expect.objectContaining({ code: 'E_INVALID_WRITER_ID' }));
  });

  it('satisfies round-trip and Git-ref invariants across 500 seeded random actors', () => {
    const next = mulberry32(FUZZ_SEED);
    let encodedCount = 0;
    let overlongCount = 0;
    for (let i = 0; i < 500; i += 1) {
      const actor = generateActor(next);
      let slug: string;
      try {
        slug = encodeActorSlug(actor);
      } catch (error) {
        expect(error, `seed=0x${FUZZ_SEED.toString(16)} case=${i} actor=${JSON.stringify(actor)}`).toBeInstanceOf(WarpError);
        if (error instanceof WarpError) {
          expect(error.code).toBe('E_INVALID_WRITER_ID');
        }
        overlongCount += 1;
        continue;
      }
      encodedCount += 1;
      const decoded = decodeActorSlug(slug);
      expect(decoded, `seed=0x${FUZZ_SEED.toString(16)} case=${i} actor=${JSON.stringify(actor)}`).toBe(actor);

      const identity = ReplicaIdentity.create(actor, VALID_REPLICA);
      expect(identity.writer.length).toBeLessThanOrEqual(MAX_WRITER_ID_LENGTH);
      expect(identity.writer).toMatch(/^[a-z0-9._-]+$/u);
      expect(identity.writer).not.toContain('~');
      expect(identity.writer).not.toContain('..');
      expect(identity.writer.startsWith('-')).toBe(false);
      expect(identity.writer.startsWith('.')).toBe(false);
      expect(identity.writer.split(REPLICA_SEPARATOR)).toEqual([slug, VALID_REPLICA]);
      expect(() => validateWriterId(identity.writer)).not.toThrow();
      expect(ReplicaIdentity.parseWriterId(identity.writer)).toEqual(identity);
    }
    expect(encodedCount).toBeGreaterThanOrEqual(400);
    expect(overlongCount).toBeGreaterThanOrEqual(1);
    expect(encodedCount + overlongCount).toBe(500);
  });
});

describe('ReplicaIdentity value object and writer-ID parser (#1452)', () => {
  it('constructs a frozen validated ReplicaIdentity and round-trips through parseWriterId', () => {
    const identity = ReplicaIdentity.create('james', VALID_REPLICA);

    expect(Object.isFrozen(identity)).toBe(true);
    expect(identity.actor).toBe('james');
    expect(identity.replica).toBe(VALID_REPLICA);
    expect(identity.writer).toBe(`james--${VALID_REPLICA}`);
    expect(ReplicaIdentity.encodeActorSlug('james')).toBe('james');
    expect(ReplicaIdentity.decodeActorSlug('james')).toBe('james');
    expect(() => ReplicaIdentity.validateActor('james')).not.toThrow();
    expect(() => ReplicaIdentity.validateReplica(VALID_REPLICA)).not.toThrow();

    const parsed = ReplicaIdentity.parseWriterId(identity.writer);
    expect(parsed).toEqual(identity);
    expect(parsed).toBeInstanceOf(ReplicaIdentity);
  });

  it('rejects invalid replica identifiers with E_INVALID_WRITER_ID', () => {
    const badReplicas = [
      '',
      '7f3c92ab',
      '7f3c92ab4e10d8c3a901b2f45c678901aa',
      '7F3C92AB4E10D8C3A901B2F45C678901',
      'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
    ];
    for (const replica of badReplicas) {
      expect(() => ReplicaIdentity.validateReplica(replica))
        .toThrow(expect.objectContaining({ code: 'E_INVALID_WRITER_ID' }));
      expect(() => ReplicaIdentity.create('james', replica))
        .toThrow(expect.objectContaining({ code: 'E_INVALID_WRITER_ID' }));
    }
    expect(() => Reflect.apply(ReplicaIdentity.validateReplica, ReplicaIdentity, [null]))
      .toThrow(expect.objectContaining({ code: 'E_INVALID_WRITER_ID' }));
  });

  it('returns null from parseWriterId for legacy explicit writer IDs and malformed strings', () => {
    const nonReplicaIds = [
      '',
      'alice',
      'node-1',
      'foo--bar',
      `--${VALID_REPLICA}`,
      `a--b--${VALID_REPLICA}`,
      `_61--${VALID_REPLICA}`,
      `${'x'.repeat(31)}--${VALID_REPLICA}`,
      `alice--${VALID_REPLICA.toUpperCase()}`,
    ];
    for (const writerId of nonReplicaIds) {
      expect(ReplicaIdentity.parseWriterId(writerId)).toBeNull();
    }
    expect(Reflect.apply(ReplicaIdentity.parseWriterId, ReplicaIdentity, [42])).toBeNull();
  });
});
