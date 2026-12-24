/** A test double for a text stream: it keeps every chunk written to it. */
export default class RecordingStream {
  text = '';

  write(chunk: string): boolean {
    this.text += chunk;
    return true;
  }
}
