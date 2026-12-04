import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { KillPoint } from './KillingObservationCustody.ts';

const CHILD_PATH = new URL('../fixtures/warp-write-child.ts', import.meta.url).pathname;

/** One JSON line a write child printed. Fields a given event does not carry are null. */
export class WriteChildEvent {
  readonly event: string;
  readonly subject: string | null;
  readonly kind: string | null;
  readonly commit: string | null;
  readonly attempt: string | null;
  readonly detail: string | null;
  readonly coordinate: string | null;
  readonly point: string | null;
  readonly hits: readonly string[];

  constructor(line: string) {
    const parsed: { readonly [field: string]: string | readonly string[] | null } = JSON.parse(line);
    const text = (field: string): string | null => {
      const value = parsed[field];
      return typeof value === 'string' ? value : null;
    };
    const event = text('event');
    if (event === null) {
      throw new Error(`A write child printed a line with no event: ${line}`);
    }
    this.event = event;
    this.subject = text('subject');
    this.kind = text('kind');
    this.commit = text('commit');
    this.attempt = text('attempt');
    this.detail = text('detail');
    this.coordinate = text('coordinate');
    this.point = text('point');
    const hits = parsed['hits'];
    this.hits = Array.isArray(hits) ? hits.filter((hit): hit is string => typeof hit === 'string') : [];
    Object.freeze(this);
  }
}

/** How a write child ended: its exit code or signal, every event it printed, and its stderr. */
export class WriteChildExit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly events: readonly WriteChildEvent[];
  readonly stderr: string;

  constructor(fields: { readonly code: number | null; readonly signal: string | null; readonly events: readonly WriteChildEvent[]; readonly stderr: string }) {
    this.code = fields.code;
    this.signal = fields.signal;
    this.events = Object.freeze([...fields.events]);
    this.stderr = fields.stderr;
    Object.freeze(this);
  }

  /** The receipts it printed, in write order. */
  receipts(): readonly WriteChildEvent[] {
    return this.events.filter(({ event }) => event === 'receipt');
  }

  /** Its `killed` event, or null when it was not killed at a hook. */
  killed(): WriteChildEvent | null {
    return this.events.find(({ event }) => event === 'killed') ?? null;
  }

  /** What a failed witness prints, so the cause is in the test output. */
  describe(): string {
    return `code=${String(this.code)} signal=${String(this.signal)} events=${String(this.events.length)} stderr=${this.stderr.slice(-2000)}`;
  }
}

/** What a write child does: its writer, its kill point or null, whether it waits on a barrier, and its subjects. */
export type WriteChildPlan = {
  readonly path: string;
  readonly writer: string;
  readonly kill: KillPoint | null;
  readonly barrier: boolean;
  readonly subjects: readonly string[];
};

/** A started write child: `ready` resolves once it swept and waits, `release` passes its barrier, `exit` resolves when it ends. */
export class RunningWriteChild {
  readonly ready: Promise<void>;
  readonly exit: Promise<WriteChildExit>;
  readonly #process: ChildProcess;

  constructor(plan: WriteChildPlan) {
    this.#process = spawn(process.execPath, [
      CHILD_PATH, plan.path, plan.writer, plan.kill ?? 'none', plan.barrier ? 'barrier' : 'no', ...plan.subjects,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    const events: WriteChildEvent[] = [];
    let stderr = '';
    let readied: () => void = () => { /* replaced below */ };
    this.ready = new Promise((resolve) => { readied = resolve; });
    this.#process.stderr?.setEncoding('utf8');
    this.#process.stderr?.on('data', (chunk: string) => { stderr += chunk; });
    const lines = createInterface({ input: this.#readable() });
    lines.on('line', (line) => {
      const event = new WriteChildEvent(line);
      events.push(event);
      if (event.event === 'ready') {
        readied();
      }
    });
    this.exit = new Promise((resolve, reject) => {
      this.#process.on('error', reject);
      this.#process.on('close', (code, signal) => {
        readied();
        resolve(new WriteChildExit({ code, signal, events, stderr }));
      });
    });
  }

  release(): void {
    this.#process.stdin?.end('go\n');
  }

  #readable(): NonNullable<ChildProcess['stdout']> {
    const stdout = this.#process.stdout;
    if (stdout === null) {
      throw new Error('A write child has no stdout');
    }
    return stdout;
  }
}

/** Runs one write child with no barrier and waits for it to end. */
export async function runWriteChild(plan: Omit<WriteChildPlan, 'barrier'>): Promise<WriteChildExit> {
  const child = new RunningWriteChild({ ...plan, barrier: false });
  child.release();
  return await child.exit;
}

/** Starts every plan, waits until each one is ready, then releases them together. */
export async function runTogether(plans: readonly Omit<WriteChildPlan, 'barrier'>[]): Promise<readonly WriteChildExit[]> {
  const children = plans.map((plan) => new RunningWriteChild({ ...plan, barrier: true }));
  await Promise.all(children.map(async ({ ready }) => await ready));
  for (const child of children) {
    child.release();
  }
  return await Promise.all(children.map(async ({ exit }) => await exit));
}
