import type CommandProcess from '../../scripts/error-codes/CommandProcess.ts';
import RecordingStream from './RecordingStream.ts';

/** A test double for the process an error-code command writes to: it keeps the text and the exit code. */
export default class RecordingProcess implements CommandProcess {
  exitCode: number | string | null | undefined = undefined;
  readonly stdout = new RecordingStream();
  readonly stderr = new RecordingStream();

  record(): { readonly exitCode: number | string | null | undefined; readonly stdout: string; readonly stderr: string } {
    return { exitCode: this.exitCode, stdout: this.stdout.text, stderr: this.stderr.text };
  }
}
