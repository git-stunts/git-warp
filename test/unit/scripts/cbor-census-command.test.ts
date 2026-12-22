import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';

import { describe, expect, it } from 'vitest';

import MessageCodecError from '../../../src/domain/errors/MessageCodecError.ts';
import CodecPort from '../../../src/ports/CodecPort.ts';
import { DEFAULT_DECODE_BOUND } from '../../../src/infrastructure/codecs/CborCodec.ts';
import CborBlobClassifier from '../../../scripts/cbor-census/CborBlobClassifier.ts';
import runCborCensusCommand from '../../../scripts/cbor-census/CborCensusCommand.ts';
import RefusedCborBlob from '../../../scripts/cbor-census/RefusedCborBlob.ts';

const BUNDLE = 'fixtures/v20/late-writes/v20-late-writes.bundle';
const CENSUS = readFileSync('fixtures/v20/late-writes/cbor-census.txt', 'utf8');
const BASELINE = /^baseline-commit ([0-9a-f]{40})$/mu.exec(CENSUS)?.[1] ?? '';
const ENTRY = 'scripts/cbor-census/generate-cbor-census.ts';

/** A codec whose every decode throws the given error. */
class RefusingCodec extends CodecPort {
  private readonly failure: Error;

  constructor(failure: Error) {
    super();
    this.failure = failure;
  }

  override encode(): Uint8Array {
    return new Uint8Array();
  }

  override decode<TDecoded>(): TDecoded {
    throw this.failure;
  }

  override decodeWithin<TDecoded>(): TDecoded {
    throw this.failure;
  }
}

describe('CBOR census command', () => {
  it('reproduces the checked-in v20 late-writes census at its baseline commit', () => {
    expect(BASELINE).toMatch(/^[0-9a-f]{40}$/u);
    const result = runCborCensusCommand([BUNDLE, BASELINE]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toBe(CENSUS);
  });

  it.each([
    ['no arguments', []],
    ['no baseline commit', [BUNDLE]],
    ['a baseline that is not an object id', [BUNDLE, 'main']],
  ])('prints the usage and exits 2 with %s', (_label, argv) => {
    const result = runCborCensusCommand(argv);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/^usage: generate-cbor-census\.ts/u);
  });

  it('writes the census to stdout from the script entry', () => {
    const stdout = execFileSync(process.execPath, [ENTRY, BUNDLE, BASELINE], { encoding: 'utf8' });

    expect(stdout).toBe(CENSUS);
  });
});

describe('CBOR blob classifier', () => {
  it('records the error code of a codec refusal that has no reason', () => {
    const classifier = new CborBlobClassifier(new RefusingCodec(new MessageCodecError('no reason')), DEFAULT_DECODE_BOUND);

    expect(classifier.classify('1'.repeat(40), new Uint8Array([0]))).toEqual(
      new RefusedCborBlob('1'.repeat(40), 'MESSAGE_CODEC_ERROR'),
    );
  });

  it('does not catch an error that is not a codec refusal', () => {
    const classifier = new CborBlobClassifier(new RefusingCodec(new RangeError('codec bug')), DEFAULT_DECODE_BOUND);

    expect(() => classifier.classify('1'.repeat(40), new Uint8Array([0]))).toThrow(RangeError);
  });
});
