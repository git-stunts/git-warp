import { execFileSync, spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const validator = fileURLToPath(new URL('../../../scripts/validate-mermaid.ts', import.meta.url));
const probe = fileURLToPath(new URL('../../fixtures/mermaid-browser-probe.mjs', import.meta.url));

// Chromium launch and the real render are not the contract. Under host load
// (up to three concurrent heavy jobs) they get a generous bound of their own.
const RENDER_PHASE_BOUND_MS = 120000;
// The contract: the validator exits after its 10 s browser-shutdown deadline
// and its 1 s reclamation deadline. Timed from the probe marker, which the
// probe writes when the worker starts to close the browser.
const SHUTDOWN_PHASE_BOUND_MS = 30000;
const TEST_BOUND_MS = RENDER_PHASE_BOUND_MS + SHUTDOWN_PHASE_BOUND_MS + 20000;
const MARKER_NAME = 'browser-probe';
const COMPLETE_MARKER = /^\d+\n\d+$/u;
const EXPIRED = Symbol('expired');

/** Settles with the work's value, or with EXPIRED when the bound passes first. */
function within<T>(milliseconds: number, work: Promise<T>): Promise<T | typeof EXPIRED> {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line no-restricted-syntax -- process bound: stops waiting for one phase of a hung validator child process
    const timer = setTimeout(() => { resolve(EXPIRED); }, milliseconds);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: Error) => { clearTimeout(timer); reject(error); },
    );
  });
}

it('fails a real render with stalled browser close within its cleanup deadline', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mermaid-shutdown-test-'));
  const marker = join(directory, MARKER_NAME);
  await writeFile(join(directory, 'input.md'), '```mermaid\ngraph TD\nA --> B\n```\n');
  // The validator reads only Markdown that Git tracks (#1305).
  execFileSync('git', ['init', '--quiet'], { cwd: directory, stdio: 'pipe' });
  execFileSync('git', ['add', 'input.md'], { cwd: directory, stdio: 'pipe' });
  const watcher = watch(directory);
  const rendered = new Promise<true>((resolve) => {
    watcher.on('change', (_event, name) => {
      if (String(name) !== MARKER_NAME) { return; }
      void readFile(marker, 'utf8').then((text) => {
        if (COMPLETE_MARKER.test(text)) { resolve(true); }
      }, () => { /* Not written yet; a later event reads it again. */ });
    });
  });
  const child = spawn(process.execPath, ['--import', probe, validator], {
    cwd: directory, detached: true,
    env: { ...process.env, TMPDIR: directory, MERMAID_BROWSER_PROBE: marker, MERMAID_BROWSER_PROBE_MODE: 'close-stall' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise<number | null>((resolve) => { child.once('close', resolve); });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });
  try {
    const renderPhase = await within(RENDER_PHASE_BOUND_MS, Promise.race([rendered, closed]));
    watcher.close();
    expect(renderPhase, `launch and render phase must finish within ${String(RENDER_PHASE_BOUND_MS)} ms\nvalidator output: ${JSON.stringify(output)}`).not.toBe(EXPIRED);
    const result = await within(SHUTDOWN_PHASE_BOUND_MS, closed);
    expect(result, `shutdown phase must end within ${String(SHUTDOWN_PHASE_BOUND_MS)} ms of the render finishing\nvalidator output: ${JSON.stringify(output)}`).not.toBe(EXPIRED);
    const [pid, diagrams] = (await readFile(marker, 'utf8')).split('\n').map(Number);
    expect(diagrams).toBe(1); // Real rendering completed; files alone cannot pass.
    expect(result, 'validator must exit after its browser-shutdown deadline').not.toBeNull();
    expect(result).not.toBe(0);
    expect(output).toContain('Mermaid browser shutdown timed out');
    expect(output).not.toContain('Mermaid render valid:');
    expect(() => process.kill(pid ?? 0, 0)).toThrow();
  } finally {
    watcher.close();
    const pid = Number((await readFile(marker, 'utf8').catch(() => '')).split('\n')[0]);
    for (const owned of [pid, child.pid]) {
      if (owned !== undefined && owned > 0) {
        try { process.kill(-owned, 'SIGKILL'); } catch { /* Already reclaimed. */ }
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
}, TEST_BOUND_MS);
