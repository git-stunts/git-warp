import { afterEach, expect, it, vi } from 'vitest';
import NpmRegistryProbeDecoder from '../../../../src/infrastructure/adapters/NpmRegistryProbeDecoder.ts';

const decoder = new NpmRegistryProbeDecoder();
afterEach(() => vi.restoreAllMocks());

it('reads only a JSON string as the registry version', () => {
  expect(decoder.version('"19.1.0"')).toBe('19.1.0');
  expect(decoder.version('19')).toBeUndefined();
  expect(decoder.version('npm error code E404')).toBeUndefined();
});

it('accepts only a structured dist-tag map', () => {
  expect(decoder.distTags('{"dist-tags":{"next":"20.0.0-rc.1"}}')).toEqual({ next: '20.0.0-rc.1' });
  expect(decoder.distTags('{"dist-tags":{}}')).toEqual({});
  expect(decoder.distTags('{}')).toBeUndefined();
  expect(decoder.distTags('')).toBeUndefined();
  expect(decoder.distTags('["20.0.0-rc.1"]')).toBeUndefined();
  expect(decoder.distTags('{"dist-tags":{"next":20}}')).toBeUndefined();
});

it.each([
  ['{"error":{"code":"E404"}}', true],
  ['{"error":{"code":"E500","summary":"E404 occurred upstream"}}', false],
  ['"E404"', false],
  ['{"code":"E404"}', false],
  ['npm error code E404', false],
])('classifies the structured error %s', (text, missing) => {
  expect(decoder.isMissingPackage(text)).toBe(missing);
});

it('does not swallow unexpected decoder failures', () => {
  const failure = new Error('unexpected decoder failure');
  vi.spyOn(JSON, 'parse').mockImplementationOnce(() => { throw failure; });
  expect(() => decoder.version('"19.1.0"')).toThrow(failure);
});
