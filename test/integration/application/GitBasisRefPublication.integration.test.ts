import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import Plumbing from '@git-stunts/plumbing';
import GitBasisRefPublication from '../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';

const WRITER = 'refs/warp/events/writers/alice';
const BASIS = 'refs/warp/events/cone/head';
const ARCHIVE = 'refs/warp/events/cone/archive/original';

describe('publish a verified basis', () => {
  it.each(['current', 'advanced', 'new-writer'])('verifies the authoritative writer namespace before changing either basis ref (%s)', async (condition) => {
    const stillCurrent = condition === 'current';
    const directory = await mkdtemp(join(tmpdir(), 'warp-basis-publication-'));
    const plumbing = await Plumbing.createDefault({ cwd: directory });
    const history = new GitTimelineHistoryAdapter({ plumbing });
    try {
      await plumbing.execute({ args: ['init', '--quiet'] });
      const original = await history.writeBlob('original basis');
      const replacement = await history.writeBlob('verified basis');
      const writer = await history.writeBlob('captured writer');
      const currentWriter = condition === 'advanced' ? await history.writeBlob('advanced writer') : writer;
      await history.updateRef(BASIS, original);
      await history.updateRef(WRITER, currentWriter);
      const publication = new GitBasisRefPublication(history);
      const authority = new Map([[WRITER, writer]]);
      const list = history.readRefTargets.bind(history);
      if (condition === 'new-writer') {
        vi.spyOn(history, 'readRefTargets').mockImplementationOnce(async (prefix) => {
          await history.updateRef('refs/warp/events/writers/bob', currentWriter);
          return await list(prefix);
        });
      }
      const operation = publication.publish({
        authority, prefixes: [{ prefix: 'refs/warp/events/writers/', refs: authority }],
        replacements: [{ ref: BASIS, previous: original, verified: replacement, archive: ARCHIVE }],
      });

      if (stillCurrent) {
        await expect(operation).resolves.toBeUndefined();
      } else {
        await expect(operation).rejects.toMatchObject({ code: 'E_REF_IO' });
      }
      expect(await history.readRef(WRITER)).toBe(currentWriter);
      expect(await history.readRef(BASIS)).toBe(stillCurrent ? replacement : original);
      expect(await history.readRef(ARCHIVE)).toBe(stillCurrent ? original : null);
    } finally {
      await history.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
