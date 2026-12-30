import type LogFields from '../../src/domain/types/log/LogFields.ts';
import LoggerPort from '../../src/ports/LoggerPort.ts';

/** One call a logger heard. */
export type HeardLog = { readonly level: 'debug' | 'info' | 'warn' | 'error'; readonly message: string; readonly fields: LogFields };

type CapturingLoggerOptions = {
  readonly fails: boolean;
  /** The fields that each call inherits. */
  readonly base?: LogFields;
  /** Where the calls are kept; a child keeps its calls in its parent's list. */
  readonly heard?: HeardLog[];
};

/** Keeps every call it is given, with its inherited and own fields; `fails` makes each call throw after it is kept. */
export default class CapturingLogger extends LoggerPort {
  readonly heard: HeardLog[];
  readonly #base: LogFields;
  readonly #fails: boolean;

  constructor({ fails, base = {}, heard = [] }: CapturingLoggerOptions = { fails: false }) {
    super();
    this.heard = heard;
    this.#base = base;
    this.#fails = fails;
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

  override child(context: LogFields): CapturingLogger {
    return new CapturingLogger({ fails: this.#fails, base: { ...this.#base, ...context }, heard: this.heard });
  }

  #keep({ level, message, fields }: HeardLog): void {
    this.heard.push({ level, message, fields: { ...this.#base, ...fields } });
    if (this.#fails) {
      throw new Error('the log sink is broken');
    }
  }
}
