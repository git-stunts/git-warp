/** The part of the Node process that an error-code command writes to: the real `process`, or a test double. */
export default interface CommandProcess {
  readonly stdout: { write(text: string): boolean };
  readonly stderr: { write(text: string): boolean };
  exitCode?: number | string | null | undefined;
}
