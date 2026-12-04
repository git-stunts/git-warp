import type CommandRunner from '../../../../scripts/coverage-evidence/CommandRunner.ts';

/**
 * A `CommandRunner` that records each command line and answers it with `respond`. The
 * coverage evidence adapter tests use it to check the exact `gh` and `git` arguments.
 */
export default class FakeCommandRunner implements CommandRunner {
  readonly calls: string[] = [];
  private readonly respond: (line: string) => string;

  constructor(respond: (line: string) => string) {
    this.respond = respond;
  }

  text(command: string, args: readonly string[]): string {
    const line = [command, ...args].join(' ');
    this.calls.push(line);
    return this.respond(line);
  }

  bytes(command: string, args: readonly string[]): Uint8Array {
    return new TextEncoder().encode(this.text(command, args));
  }
}
