// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';

/** The memory accounting of the container's own cgroup (version 2). */
const CONTAINER_MEMORY = '/sys/fs/cgroup/memory.stat';
/** Memory that the kernel cannot take back: the page cache (`file`) is not in the list. */
const HELD_FIELDS = Object.freeze(['anon', 'kernel', 'shmem']);
const SAMPLE_INTERVAL_MS = 1000;
const GIBIBYTE = 1024 ** 3;

/** The largest memory that the processes of the test container held, from one sample each second. */
export default class PeakMemory {
  readonly #path: string;
  readonly #timer: NodeJS.Timeout;
  #bytes = 0;

  private constructor(path: string) {
    this.#path = path;
    this.sample();
    this.#timer = setInterval(() => { this.sample(); }, SAMPLE_INTERVAL_MS);
    this.#timer.unref();
  }

  static start(path: string = CONTAINER_MEMORY): PeakMemory {
    return new PeakMemory(path);
  }

  /** The bytes that a `memory.stat` text counts as held, or a refusal of an unknown format. */
  static heldBytes(stat: string): number {
    const fields = new Map(stat.split('\n').map((line) => {
      const [name = '', bytes = ''] = line.split(' ');
      return [name, bytes];
    }));
    return HELD_FIELDS.reduce((sum, name) => {
      const bytes = fields.get(name);
      if (bytes === undefined || !/^\d+$/u.test(bytes)) throw new Error(`peak-memory: memory.stat holds no ${name} size`);
      return sum + Number(bytes);
    }, 0);
  }

  sample(): void {
    this.#bytes = Math.max(this.#bytes, PeakMemory.heldBytes(readFileSync(this.#path, 'utf8')));
  }

  /** Ends the sampling and names the peak and its share of the memory of the machine. */
  stop(machineBytes: number = totalmem()): string {
    clearInterval(this.#timer);
    this.sample();
    const share = Math.round((100 * this.#bytes) / machineBytes);
    return `test-memory: peak ${(this.#bytes / GIBIBYTE).toFixed(2)} GiB of ${(machineBytes / GIBIBYTE).toFixed(2)} GiB (${String(share)}%)`;
  }
}
