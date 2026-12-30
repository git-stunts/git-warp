import type LogFields from '../../src/domain/types/log/LogFields.ts';
import LoggerPort from '../../src/ports/LoggerPort.ts';

/** One call a logger heard. */
export type HeardLog = { readonly level: 'debug' | 'info' | 'warn' | 'error'; readonly message: string; readonly fields: LogFields };

/** Keeps every call it is given, with its fields; `fails` makes each call throw after it is kept. */
export default class CapturingLogger extends LoggerPort {
  readonly heard: HeardLog[] = [];
  readonly #fails: boolean;

  constructor(options: { readonly fails: boolean } = { fails: false }) {
    super();
    this.#fails = options.fails;
  }

  /** The message and the fields of each warning. */
  get warnings(): ReadonlyArray<readonly [string, LogFields]> {
    return this.heard.filter((log) => log.level === 'warn').map((log) => [log.message, log.fields]);
  }

  override debug(message: string, fields: LogFields = {}): void {
    this.#keep({ level: 'debug', message, fields });
  }

  override info(message: string, fields: LogFields = {}): void {
    this.#keep({ level: 'info', message, fields });
  }

  override warn(message: string, fields: LogFields = {}): void {
    this.#keep({ level: 'warn', message, fields });
  }

  override error(message: string, fields: LogFields = {}): void {
    this.#keep({ level: 'error', message, fields });
  }

  override child(): LoggerPort {
    return this;
  }

  #keep(log: HeardLog): void {
    this.heard.push(log);
    if (this.#fails) {
      throw new Error('the log sink is broken');
    }
  }
}
